import { inflateSync } from "node:zlib";

/**
 * Tests only: a minimal reader for the PDFs `@react-pdf/renderer` writes (pdfkit underneath,
 * Flate-compressed content streams). Embedded fonts (Noto Sans, DECISIONES 61) are read through
 * their `ToUnicode` CMap; standard fonts (Helvetica) through WinAnsi. Enough to assert that some
 * strings are on a page; not a general PDF parser.
 */

/** WinAnsi bytes that differ from Latin-1 and appear in our texts. */
const WIN_ANSI_EXTRAS: Record<number, string> = { 0x96: "–", 0x97: "—", 0x95: "•", 0x80: "€" };

function decodeWinAnsi(hex: string): string {
  let text = "";
  for (let i = 0; i + 1 < hex.length; i += 2) {
    const code = parseInt(hex.slice(i, i + 2), 16);
    text += WIN_ANSI_EXTRAS[code] ?? String.fromCharCode(code);
  }
  return text;
}

interface PdfObject {
  /** The object's dictionary (or whole body when it has none), as Latin-1 text. */
  dictionary: string;
  /** Inflated stream, as Latin-1 text; null when the object has no (readable) stream. */
  stream: string | null;
}

/** The dictionary that starts at `start` (at "<<"), nested dictionaries included. */
function dictionaryAt(text: string, start: number): string {
  let depth = 0;
  for (let i = start; i < text.length - 1; i += 1) {
    if (text[i] === "<" && text[i + 1] === "<") {
      depth += 1;
      i += 1;
    } else if (text[i] === ">" && text[i + 1] === ">") {
      depth -= 1;
      i += 1;
      if (depth === 0) return text.slice(start, i + 1);
    }
  }
  return text.slice(start);
}

/** Every `N 0 obj` of the file, by number. */
function readObjects(pdf: Uint8Array): Map<number, PdfObject> {
  const buffer = Buffer.from(pdf);
  const latin = buffer.toString("latin1");
  const objects = new Map<number, PdfObject>();
  const pattern = /(\d+) 0 obj\s*/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(latin)) !== null) {
    const number = Number(match[1]);
    const bodyStart = match.index + match[0].length;
    if (!latin.startsWith("<<", bodyStart)) {
      const end = latin.indexOf("endobj", bodyStart);
      objects.set(number, { dictionary: latin.slice(bodyStart, end), stream: null });
      continue;
    }
    const dictionary = dictionaryAt(latin, bodyStart);
    let stream: string | null = null;
    const after = bodyStart + dictionary.length;
    const streamHeader = /^\s*stream\r?\n/.exec(latin.slice(after, after + 20));
    const length = /\/Length (\d+)/.exec(dictionary);
    if (streamHeader !== null && length !== null) {
      // pdfkit writes the length directly: no scanning binary data for "endstream".
      const start = after + streamHeader[0].length;
      const end = start + Number(length[1]);
      pattern.lastIndex = end;
      if (!dictionary.includes("/Subtype /Image")) {
        const raw = buffer.subarray(start, end);
        try {
          stream = dictionary.includes("/FlateDecode")
            ? inflateSync(raw).toString("latin1")
            : raw.toString("latin1");
        } catch {
          stream = null;
        }
      }
    }
    objects.set(number, { dictionary, stream });
  }
  return objects;
}

/** Glyph id (hex) -> text, from a ToUnicode CMap (`bfchar` and `bfrange`, as pdfkit writes). */
function parseToUnicode(cmap: string): Map<string, string> {
  const map = new Map<string, string>();
  const utf16 = (spaced: string) => {
    // A ligature maps to several units, written with spaces: "<0066 0069>" is "fi".
    const hex = spaced.replace(/\s+/g, "");
    const units: number[] = [];
    for (let i = 0; i + 3 < hex.length; i += 4) units.push(parseInt(hex.slice(i, i + 4), 16));
    return String.fromCharCode(...units);
  };
  for (const block of cmap.matchAll(/beginbfchar([^]*?)endbfchar/g)) {
    for (const entry of block[1]!.matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F\s]+)>/g)) {
      map.set(entry[1]!.toLowerCase(), utf16(entry[2]!));
    }
  }
  for (const block of cmap.matchAll(/beginbfrange([^]*?)endbfrange/g)) {
    const entries = block[1]!.matchAll(
      /<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>\s*(?:\[((?:\s*<[0-9a-fA-F\s]+>)*)\s*\]|<([0-9a-fA-F]+)>)/g,
    );
    for (const entry of entries) {
      const width = entry[1]!.length;
      const start = parseInt(entry[1]!, 16);
      const end = parseInt(entry[2]!, 16);
      const key = (code: number) => code.toString(16).padStart(width, "0");
      if (entry[3] !== undefined) {
        const targets = [...entry[3].matchAll(/<([0-9a-fA-F\s]+)>/g)].map((m) => m[1]!);
        targets.forEach((target, index) => map.set(key(start + index), utf16(target)));
      } else {
        const first = parseInt(entry[4]!, 16);
        for (let code = start; code <= end; code += 1) {
          map.set(key(code), String.fromCharCode(first + (code - start)));
        }
      }
    }
  }
  return map;
}

interface PdfFont {
  /** Glyph id (hex) -> text; null for standard fonts (WinAnsi bytes). */
  glyphs: Map<string, string> | null;
  /** Glyph id -> advance width (1/1000 em), from the CID font's `/W`; empty when unknown. */
  widths: Map<number, number>;
}

/** `/W [0 [600 500] 10 20 300]`: per-glyph widths of a CID font. */
function parseWidths(dictionary: string): Map<number, number> {
  const widths = new Map<number, number>();
  const array = /\/W\s*\[((?:[^\[\]]|\[[^\]]*\])*)\]/.exec(dictionary);
  if (array === null) return widths;
  const tokens = array[1]!.match(/\[[^\]]*\]|[\d.]+/g) ?? [];
  for (let i = 0; i < tokens.length; ) {
    const first = Number(tokens[i]);
    const next = tokens[i + 1] ?? "";
    if (next.startsWith("[")) {
      next.slice(1, -1).trim().split(/\s+/).filter(Boolean).forEach((w, k) => widths.set(first + k, Number(w)));
      i += 2;
    } else {
      const last = Number(next);
      const width = Number(tokens[i + 2]);
      for (let g = first; g <= last; g += 1) widths.set(g, width);
      i += 3;
    }
  }
  return widths;
}

/** Font resource name (`F1`) -> its glyph map (ToUnicode CMap) and widths. */
function fontMaps(objects: Map<number, PdfObject>): Map<string, PdfFont> {
  const fonts = new Map<string, PdfFont>();
  for (const object of objects.values()) {
    for (const resources of object.dictionary.matchAll(/\/Font\s*<<([^]*?)>>/g)) {
      for (const ref of resources[1]!.matchAll(/\/([\w.+-]+)\s+(\d+)\s+0\s+R/g)) {
        if (fonts.has(ref[1]!)) continue;
        const font = objects.get(Number(ref[2]));
        const toUnicode = font && /\/ToUnicode\s+(\d+)\s+0\s+R/.exec(font.dictionary);
        const cmap = toUnicode ? objects.get(Number(toUnicode[1]))?.stream : null;
        const descendant = font && /\/DescendantFonts\s*\[\s*(\d+)\s+0\s+R/.exec(font.dictionary);
        const cid = descendant ? objects.get(Number(descendant[1])) : undefined;
        fonts.set(ref[1]!, {
          glyphs: cmap ? parseToUnicode(cmap) : null,
          widths: cid ? parseWidths(cid.dictionary) : new Map(),
        });
      }
    }
  }
  return fonts;
}

/** Content streams of the pages, in page order. */
function pageContents(objects: Map<number, PdfObject>): string[] {
  const pages: number[] = [];
  const root = [...objects.values()].find((object) => /\/Type\s*\/Pages\b/.test(object.dictionary));
  const kids = root && /\/Kids\s*\[([^\]]*)\]/.exec(root.dictionary);
  if (kids) {
    for (const ref of kids[1]!.matchAll(/(\d+)\s+0\s+R/g)) pages.push(Number(ref[1]));
  }
  const contents: string[] = [];
  for (const page of pages) {
    const dictionary = objects.get(page)?.dictionary ?? "";
    const refs = /\/Contents\s*(?:\[([^\]]*)\]|(\d+)\s+0\s+R)/.exec(dictionary);
    if (refs === null) continue;
    const numbers =
      refs[2] !== undefined
        ? [Number(refs[2])]
        : [...refs[1]!.matchAll(/(\d+)\s+0\s+R/g)].map((m) => Number(m[1]));
    for (const number of numbers) {
      const stream = objects.get(number)?.stream;
      if (stream) contents.push(stream);
    }
  }
  return contents;
}

function decodeHex(hex: string, glyphs: Map<string, string> | null): string {
  if (glyphs === null) return decodeWinAnsi(hex);
  const width = glyphs.size > 0 ? [...glyphs.keys()][0]!.length : 4;
  let text = "";
  for (let i = 0; i + width - 1 < hex.length; i += width) {
    text += glyphs.get(hex.slice(i, i + width).toLowerCase()) ?? "�";
  }
  return text;
}

type Matrix = [number, number, number, number, number, number];

/** `m` then `n` (PDF order: a point goes through `m` first). */
function multiply(m: Matrix, n: Matrix): Matrix {
  return [
    m[0] * n[0] + m[1] * n[2],
    m[0] * n[1] + m[1] * n[3],
    m[2] * n[0] + m[3] * n[2],
    m[2] * n[1] + m[3] * n[3],
    m[4] * n[0] + m[5] * n[2] + n[4],
    m[4] * n[1] + m[5] * n[3] + n[5],
  ];
}

/**
 * Text of each page stream, in drawing order: one line per run of text, so a cell's text (one
 * line of it, when it wraps) is together but the table is not laid out. With an embedded font
 * react-pdf writes a line in several runs (it splits by script: "28 " and "días"); a run that
 * starts where the previous one ended, on the same baseline, is joined to it.
 */
export function extractPdfText(pdf: Uint8Array): string {
  const objects = readObjects(pdf);
  const fonts = fontMaps(objects);
  const lines: string[] = [];
  for (const stream of pageContents(objects)) {
    let font: PdfFont | null = null;
    let size = 0;
    let ctm: Matrix = [1, 0, 0, 1, 0, 0];
    let tm: Matrix = [1, 0, 0, 1, 0, 0];
    const stack: Matrix[] = [];
    /** Where the last run ended (null: unknown, never join). */
    let end: { x: number; y: number } | null = null;
    const operators =
      /((?:-?[\d.]+\s+){6})(cm|Tm)(?!\w)|(?<![\w<])([qQ])(?![\w>])|\/([\w.+-]+)\s+([\d.]+)\s+Tf|\[((?:<[0-9a-fA-F]*>|[^\]])*)\]\s*TJ|<([0-9a-fA-F]*)>\s*Tj/g;
    let match: RegExpExecArray | null;
    while ((match = operators.exec(stream)) !== null) {
      if (match[2] !== undefined) {
        const values = match[1]!.trim().split(/\s+/).map(Number) as Matrix;
        if (match[2] === "cm") ctm = multiply(values, ctm);
        else tm = values;
        continue;
      }
      if (match[3] === "q") {
        stack.push(ctm);
        continue;
      }
      if (match[3] === "Q") {
        ctm = stack.pop() ?? ctm;
        continue;
      }
      if (match[4] !== undefined) {
        font = fonts.get(match[4]) ?? null;
        size = Number(match[5]);
        continue;
      }
      const glyphs = font?.glyphs ?? null;
      // [<hex> adjustment <hex> ...] TJ, or <hex> Tj.
      const pieces =
        match[6] !== undefined
          ? [...match[6].matchAll(/<([0-9a-fA-F]*)>|(-?[\d.]+)/g)]
          : [[`<${match[7]}>`, match[7]!, undefined] as unknown as RegExpMatchArray];
      let text = "";
      let advance = 0;
      let measurable = font !== null && font.widths.size > 0;
      for (const piece of pieces) {
        if (piece[1] !== undefined) {
          text += decodeHex(piece[1], glyphs);
          for (let i = 0; i + 3 < piece[1].length; i += 4) {
            const width = font?.widths.get(parseInt(piece[1].slice(i, i + 4), 16));
            if (width === undefined) measurable = false;
            else advance += width;
          }
        } else if (piece[2] !== undefined) {
          advance -= Number(piece[2]);
        }
      }
      const origin = multiply(tm, ctm);
      const x = origin[4];
      const y = origin[5];
      const joins =
        end !== null && lines.length > 0 && Math.abs(end.y - y) < 0.5 && Math.abs(end.x - x) < 0.5;
      if (joins) lines[lines.length - 1] += text;
      else lines.push(text);
      end = measurable ? { x: x + (advance / 1000) * size * origin[0], y } : null;
    }
  }
  return lines.join("\n");
}

/** Number of pages (`/Type /Page` objects). */
export function pdfPageCount(pdf: Uint8Array): number {
  return (Buffer.from(pdf).toString("latin1").match(/\/Type\s*\/Page\b(?!s)/g) ?? []).length;
}

/** Font names embedded in the file (`/BaseFont /ABCDEF+NotoSans-Bold` -> "NotoSans-Bold"). */
export function pdfFontNames(pdf: Uint8Array): string[] {
  const names = new Set<string>();
  for (const match of Buffer.from(pdf).toString("latin1").matchAll(/\/BaseFont\s*\/(?:[A-Z]{6}\+)?([\w.-]+)/g)) {
    names.add(match[1]!);
  }
  return [...names].sort();
}
