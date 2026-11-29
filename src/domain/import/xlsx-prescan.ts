import { StringDecoder } from "node:string_decoder";
import { Readable } from "node:stream";
import { createInflateRaw } from "node:zlib";

/**
 * Cheap look inside an .xlsx before exceljs loads it. exceljs builds the whole workbook in
 * memory, so a 300.000-row sheet (or a zip bomb) would be fully materialized before the row
 * cap could be checked. This reads the zip directory by hand and inflates every sheet as a
 * stream, counting the rows that hold a value, and stops as soon as a sheet goes over the
 * limit. Nothing is kept but counters.
 *
 * Server only (node:zlib). Used by `parseFile`.
 */

interface ZipEntry {
  name: string;
  method: number;
  compressedSize: number;
  localHeaderOffset: number;
}

export interface PrescannedSheet {
  /** Sheet name as Excel shows it, or the part name when workbook.xml could not be read. */
  name: string;
  /** Rows that have at least one cell with a value, counted until `limit` was exceeded. */
  rowsWithValues: number;
  /** True when the count stopped because it went over the limit. */
  overLimit: boolean;
}

export type PrescanResult =
  | { ok: true; sheets: PrescannedSheet[] }
  /** The zip directory could not be read by hand: let exceljs decide (zip64, odd writers). */
  | { ok: false };

/** Decompressed bytes allowed across every sheet before giving up (a zip bomb guard). */
export const MAX_XLSX_INFLATED_BYTES = 256 * 1024 * 1024;

export class InflatedSizeExceeded extends Error {
  constructor() {
    super("inflated size exceeded");
    this.name = "InflatedSizeExceeded";
  }
}

const EOCD_SIGNATURE = 0x06054b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const LOCAL_SIGNATURE = 0x04034b50;

function readEntries(bytes: Uint8Array): ZipEntry[] | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const minEocd = Math.max(0, bytes.byteLength - 22 - 0xffff);
  let eocd = -1;
  for (let offset = bytes.byteLength - 22; offset >= minEocd; offset -= 1) {
    if (view.getUint32(offset, true) === EOCD_SIGNATURE) {
      eocd = offset;
      break;
    }
  }
  if (eocd < 0) return null;

  const count = view.getUint16(eocd + 10, true);
  let offset = view.getUint32(eocd + 16, true);
  if (count === 0xffff || offset === 0xffffffff) return null; // zip64

  const decoder = new TextDecoder("utf-8");
  const entries: ZipEntry[] = [];
  for (let index = 0; index < count; index += 1) {
    if (offset + 46 > bytes.byteLength || view.getUint32(offset, true) !== CENTRAL_SIGNATURE) {
      return null;
    }
    const method = view.getUint16(offset + 10, true);
    const compressedSize = view.getUint32(offset + 20, true);
    const nameLength = view.getUint16(offset + 28, true);
    const extraLength = view.getUint16(offset + 30, true);
    const commentLength = view.getUint16(offset + 32, true);
    const localHeaderOffset = view.getUint32(offset + 42, true);
    const name = decoder.decode(bytes.subarray(offset + 46, offset + 46 + nameLength));
    entries.push({ name, method, compressedSize, localHeaderOffset });
    offset += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

function compressedData(bytes: Uint8Array, entry: ZipEntry): Uint8Array | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const header = entry.localHeaderOffset;
  if (header + 30 > bytes.byteLength || view.getUint32(header, true) !== LOCAL_SIGNATURE) {
    return null;
  }
  const start = header + 30 + view.getUint16(header + 26, true) + view.getUint16(header + 28, true);
  const end = start + entry.compressedSize;
  if (end > bytes.byteLength) return null;
  return bytes.subarray(start, end);
}

/** Streams the decompressed text of an entry, chunk by chunk. */
async function* entryText(
  bytes: Uint8Array,
  entry: ZipEntry,
  budget: { remaining: number },
): AsyncGenerator<string> {
  const data = compressedData(bytes, entry);
  if (data === null) throw new Error("bad entry");
  const decoder = new StringDecoder("utf8");
  if (entry.method === 0) {
    budget.remaining -= data.byteLength;
    if (budget.remaining < 0) throw new InflatedSizeExceeded();
    yield decoder.write(Buffer.from(data.buffer, data.byteOffset, data.byteLength));
    yield decoder.end();
    return;
  }
  if (entry.method !== 8) throw new Error("unsupported compression");
  const inflate = Readable.from([Buffer.from(data.buffer, data.byteOffset, data.byteLength)]).pipe(
    createInflateRaw(),
  );
  try {
    for await (const chunk of inflate as AsyncIterable<Buffer>) {
      budget.remaining -= chunk.byteLength;
      if (budget.remaining < 0) throw new InflatedSizeExceeded();
      yield decoder.write(chunk);
    }
    yield decoder.end();
  } finally {
    inflate.destroy();
  }
}

async function wholeText(bytes: Uint8Array, entry: ZipEntry, budget: { remaining: number }) {
  let text = "";
  for await (const chunk of entryText(bytes, entry, budget)) text += chunk;
  return text;
}

function decodeXml(text: string): string {
  return text.replace(/&(amp|lt|gt|quot|apos|#\d+|#x[0-9a-f]+);/gi, (match, name: string) => {
    switch (name.toLowerCase()) {
      case "amp":
        return "&";
      case "lt":
        return "<";
      case "gt":
        return ">";
      case "quot":
        return '"';
      case "apos":
        return "'";
      default: {
        const code = name[1] === "x" || name[1] === "X" ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
        return Number.isFinite(code) ? String.fromCodePoint(code) : match;
      }
    }
  });
}

function attribute(tag: string, name: string): string | null {
  const match = new RegExp(`(?:^|\\s)(?:[\\w.-]+:)?${name}\\s*=\\s*("([^"]*)"|'([^']*)')`).exec(tag);
  if (match === null) return null;
  return decodeXml(match[2] ?? match[3] ?? "");
}

/** Sheet part path -> sheet name, from xl/workbook.xml and its rels. Empty map if unreadable. */
async function sheetNames(
  bytes: Uint8Array,
  byName: Map<string, ZipEntry>,
  budget: { remaining: number },
): Promise<Map<string, string>> {
  const names = new Map<string, string>();
  const workbook = byName.get("xl/workbook.xml");
  const rels = byName.get("xl/_rels/workbook.xml.rels");
  if (workbook === undefined || rels === undefined) return names;

  const targets = new Map<string, string>();
  for (const [tag] of (await wholeText(bytes, rels, budget)).matchAll(/<(?:[\w.-]+:)?Relationship\b[^>]*>/g)) {
    const id = attribute(tag, "Id");
    const target = attribute(tag, "Target");
    if (id === null || target === null) continue;
    targets.set(id, target.startsWith("/") ? target.slice(1) : `xl/${target}`);
  }
  for (const [tag] of (await wholeText(bytes, workbook, budget)).matchAll(/<(?:[\w.-]+:)?sheet\b[^>]*>/g)) {
    const name = attribute(tag, "name");
    const id = attribute(tag, "id");
    const target = id === null ? undefined : targets.get(id);
    if (name !== null && target !== undefined) names.set(target, name);
  }
  return names;
}

const TAG = /<(\/?)(?:[A-Za-z_][\w.-]*:)?(row|v|is)(?=[\s/>])([^>]*)>/g;

/**
 * Counts the rows of a sheet part that have at least one value (`<v>` or an inline string),
 * stopping when the count goes over `limit`. Styled empty rows do not count.
 */
async function countRows(
  bytes: Uint8Array,
  entry: ZipEntry,
  limit: number,
  budget: { remaining: number },
): Promise<{ rows: number; overLimit: boolean }> {
  let rows = 0;
  let inRow = false;
  let hasValue = false;
  let carry = "";
  for await (const chunk of entryText(bytes, entry, budget)) {
    let text = carry + chunk;
    const lastOpen = text.lastIndexOf("<");
    if (lastOpen >= 0 && text.indexOf(">", lastOpen) < 0) {
      carry = text.slice(lastOpen);
      text = text.slice(0, lastOpen);
    } else {
      carry = "";
    }
    TAG.lastIndex = 0;
    for (let match = TAG.exec(text); match !== null; match = TAG.exec(text)) {
      const [, closing, name, rest = ""] = match;
      if (name === "row") {
        if (closing === "/") {
          if (inRow && hasValue) rows += 1;
          inRow = false;
        } else if (!rest.trimEnd().endsWith("/")) {
          inRow = true;
          hasValue = false;
        }
      } else if (closing !== "/" && inRow) {
        hasValue = true;
      }
      if (rows > limit) return { rows, overLimit: true };
    }
  }
  return { rows, overLimit: false };
}

/**
 * Counts the rows with values of every worksheet, stopping each one at `limit + 1`.
 * Throws `InflatedSizeExceeded` when the sheets decompress to more than
 * `MAX_XLSX_INFLATED_BYTES`.
 */
export async function prescanXlsx(bytes: Uint8Array, limit: number): Promise<PrescanResult> {
  const entries = readEntries(bytes);
  if (entries === null) return { ok: false };
  const byName = new Map(entries.map((entry) => [entry.name, entry]));
  const budget = { remaining: MAX_XLSX_INFLATED_BYTES };

  try {
    const names = await sheetNames(bytes, byName, budget);
    const sheets: PrescannedSheet[] = [];
    for (const entry of entries) {
      if (!/^xl\/worksheets\/[^/]+\.xml$/.test(entry.name)) continue;
      const { rows, overLimit } = await countRows(bytes, entry, limit, budget);
      const name = names.get(entry.name) ?? entry.name.replace(/^.*\/|\.xml$/g, "");
      sheets.push({ name, rowsWithValues: rows, overLimit });
      if (overLimit) break;
    }
    return { ok: true, sheets };
  } catch (error) {
    if (error instanceof InflatedSizeExceeded) throw error;
    return { ok: false };
  }
}
