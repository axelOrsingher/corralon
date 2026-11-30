import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { Font } from "@react-pdf/renderer";

import { hyphenateForPdf } from "./text";

/**
 * Fonts of every PDF (DECISIONES 61): Noto Sans regular and bold (SIL Open Font License,
 * src/server/pdf/fonts/OFL.txt), embedded in the file. The standard Helvetica only has WinAnsi
 * (Latin-1) and prints "Kovačević" or "Łukasz" as garbage; Noto Sans covers Latin (with
 * every extension), Greek and Cyrillic. Characters it still lacks (emoji, CJK...) are replaced
 * with "?" by `sanitizePdfText` before drawing, instead of leaving random glyphs.
 */
export const PDF_FONT_FAMILY = "NotoSans";

export const PDF_FONT_FILES = {
  regular: "NotoSans-Regular.ttf",
  bold: "NotoSans-Bold.ttf",
} as const;

/**
 * Where the font files are. `new URL(..., import.meta.url)` makes the bundler trace and emit
 * the file: Turbopack copies it to `.next/server/assets/<name>.<hash>.ttf` (listed in the
 * route's `.nft.json`) and turns the URL into a protocol-less one whose pathname is
 * `/server/assets/...`, relative to the build folder; under Vitest / tsx it is a `file:` URL of
 * the source file. The source folder (from the working directory) is the last fallback.
 */
function fontFileCandidates(): Record<keyof typeof PDF_FONT_FILES, string[]> {
  const fromUrl = (url: URL): string[] => {
    try {
      if (url.protocol === "file:") return [fileURLToPath(url)];
      const pathname = decodeURIComponent(url.pathname);
      return pathname.startsWith("/") ? [path.join(process.cwd(), ".next", pathname)] : [];
    } catch {
      return [];
    }
  };
  const fromSource = (file: string) => path.join(process.cwd(), "src", "server", "pdf", "fonts", file);
  return {
    regular: [
      ...fromUrl(new URL("./fonts/NotoSans-Regular.ttf", import.meta.url)),
      fromSource(PDF_FONT_FILES.regular),
    ],
    bold: [
      ...fromUrl(new URL("./fonts/NotoSans-Bold.ttf", import.meta.url)),
      fromSource(PDF_FONT_FILES.bold),
    ],
  };
}

/** Absolute paths of the font files; throws (with every place it looked) when one is missing. */
export function resolvePdfFontPaths(): Record<keyof typeof PDF_FONT_FILES, string> {
  const candidates = fontFileCandidates();
  const pick = (key: keyof typeof PDF_FONT_FILES): string => {
    const found = candidates[key].find((candidate) => existsSync(candidate));
    if (found === undefined) {
      throw new Error(`PDF font ${PDF_FONT_FILES[key]} not found in: ${candidates[key].join(", ")}`);
    }
    return found;
  };
  return { regular: pick("regular"), bold: pick("bold") };
}

// ---------------------------------------------------------------------------
// Glyph coverage (TrueType `cmap`, formats 4 and 12)
// ---------------------------------------------------------------------------

/** Code points a TrueType font has a glyph for (its `cmap` table). */
export function cmapCodePoints(font: Uint8Array): Set<number> {
  const view = new DataView(font.buffer, font.byteOffset, font.byteLength);
  const numTables = view.getUint16(4);
  let cmapOffset = -1;
  for (let i = 0; i < numTables; i += 1) {
    const record = 12 + i * 16;
    const tag = String.fromCharCode(
      view.getUint8(record),
      view.getUint8(record + 1),
      view.getUint8(record + 2),
      view.getUint8(record + 3),
    );
    if (tag === "cmap") cmapOffset = view.getUint32(record + 8);
  }
  if (cmapOffset < 0) throw new Error("Font without cmap table");

  const subtables: { platform: number; encoding: number; offset: number }[] = [];
  const count = view.getUint16(cmapOffset + 2);
  for (let i = 0; i < count; i += 1) {
    const record = cmapOffset + 4 + i * 8;
    subtables.push({
      platform: view.getUint16(record),
      encoding: view.getUint16(record + 2),
      offset: cmapOffset + view.getUint32(record + 4),
    });
  }
  const points = new Set<number>();
  const full = subtables.find(
    (s) => view.getUint16(s.offset) === 12 && (s.platform === 3 || s.platform === 0),
  );
  if (full !== undefined) {
    const groups = view.getUint32(full.offset + 12);
    for (let g = 0; g < groups; g += 1) {
      const group = full.offset + 16 + g * 12;
      const start = view.getUint32(group);
      const end = view.getUint32(group + 4);
      const glyph = view.getUint32(group + 8);
      for (let c = start; c <= end; c += 1) if (glyph + (c - start) !== 0) points.add(c);
    }
    return points;
  }
  const bmp = subtables.find(
    (s) => view.getUint16(s.offset) === 4 && (s.platform === 3 || s.platform === 0),
  );
  if (bmp === undefined) throw new Error("Font without a Unicode cmap (format 4 or 12)");
  const base = bmp.offset;
  const segments = view.getUint16(base + 6) / 2;
  const endCodes = base + 14;
  const startCodes = endCodes + segments * 2 + 2;
  const deltas = startCodes + segments * 2;
  const rangeOffsets = deltas + segments * 2;
  for (let s = 0; s < segments; s += 1) {
    const end = view.getUint16(endCodes + s * 2);
    const start = view.getUint16(startCodes + s * 2);
    const delta = view.getInt16(deltas + s * 2);
    const rangeOffsetAt = rangeOffsets + s * 2;
    const rangeOffset = view.getUint16(rangeOffsetAt);
    for (let c = start; c <= end && c !== 0xffff; c += 1) {
      let glyph: number;
      if (rangeOffset === 0) {
        glyph = (c + delta) & 0xffff;
      } else {
        const raw = view.getUint16(rangeOffsetAt + rangeOffset + (c - start) * 2);
        glyph = raw === 0 ? 0 : (raw + delta) & 0xffff;
      }
      if (glyph !== 0) points.add(c);
    }
  }
  return points;
}

// ---------------------------------------------------------------------------
// Registration and text cleanup
// ---------------------------------------------------------------------------

let coverage: Set<number> | null = null;
let registered = false;

/**
 * Registers the PDF font family and the hyphenation callback with react-pdf (once per
 * process) and loads the glyph coverage. Every layout calls it before rendering.
 */
export function registerPdfFonts(): void {
  if (registered) return;
  const paths = resolvePdfFontPaths();
  coverage = cmapCodePoints(readFileSync(paths.regular));
  Font.register({
    family: PDF_FONT_FAMILY,
    fonts: [
      { src: paths.regular, fontWeight: 400 },
      { src: paths.bold, fontWeight: 700 },
    ],
  });
  Font.registerHyphenationCallback(hyphenateForPdf);
  registered = true;
}

/** Shown in place of a character the font has no glyph for. */
export const MISSING_GLYPH_REPLACEMENT = "?";

const graphemes = new Intl.Segmenter("es", { granularity: "grapheme" });

/** Zero-width joiners and variation selectors: part of an emoji, never drawn on their own. */
function isInvisible(codePoint: number): boolean {
  return (
    codePoint === 0x200d ||
    (codePoint >= 0xfe00 && codePoint <= 0xfe0f) ||
    (codePoint >= 0xe0100 && codePoint <= 0xe01ef)
  );
}

/**
 * Text ready for the PDF font: NFC (a "c" plus combining caron becomes "č"), tabs as spaces,
 * other control characters removed (line breaks kept) and every character (grapheme) the font
 * has no glyph for replaced with one "?" ("👍🏽" -> "?", not two boxes).
 */
export function sanitizePdfText(text: string): string {
  registerPdfFonts();
  const covered = coverage!;
  let result = "";
  for (const { segment } of graphemes.segment(text.normalize("NFC"))) {
    if (segment === "\n" || segment === "\r\n") {
      result += "\n";
      continue;
    }
    if (segment === "\t") {
      result += " ";
      continue;
    }
    const points = [...segment].map((char) => char.codePointAt(0)!);
    if (points.every((point) => point < 0x20 || point === 0x7f || (point >= 0x80 && point < 0xa0))) {
      continue;
    }
    const visible = points.filter((point) => !isInvisible(point));
    if (visible.length === 0) continue;
    result += visible.every((point) => covered.has(point))
      ? String.fromCodePoint(...visible)
      : MISSING_GLYPH_REPLACEMENT;
  }
  return result;
}
