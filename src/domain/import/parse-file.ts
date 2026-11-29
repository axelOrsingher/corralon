import { Decimal } from "decimal.js";
import ExcelJS from "exceljs";
import Papa from "papaparse";

import { countKnownHeaders } from "./mapping";
import { cleanText } from "./text";
import { ImportError } from "./types";
import { InflatedSizeExceeded, prescanXlsx } from "./xlsx-prescan";

/**
 * Reads an .xlsx or .csv file into plain text tables. No business rule lives here: the
 * result goes to `suggestMapping` and `normalizeRows`.
 *
 * This module pulls in exceljs, papaparse and node:zlib: import it from server code only
 * (`@/domain/import/parse-file`), it is not re-exported by the folder's index.
 */

/** Data rows (below the header) a sheet may have. */
export const MAX_IMPORT_ROWS = 20_000;
/** Columns a header row may span (up to its last non-empty title). */
export const MAX_IMPORT_COLUMNS = 200;
/** Refused before parsing anything. */
export const MAX_IMPORT_FILE_BYTES = 15 * 1024 * 1024;
/** Rows inspected to find the header row. */
const HEADER_SCAN_ROWS = 30;

export type CsvDelimiter = ";" | "," | "\t";
/** Order breaks ties: `;` is what Argentine Excel writes. */
const CSV_DELIMITERS: readonly CsvDelimiter[] = [";", "\t", ","];

export interface ParsedSheet {
  name: string;
  /** Hidden in Excel (hidden or very hidden). Still listed, never the default sheet. */
  hidden: boolean;
  /**
   * Titles of the header row, trimmed, up to the last non-empty title: a column without
   * title after it is cut, a stray value far to the right does not widen the table.
   * Empty string for a column without title before it.
   */
  headers: string[];
  /** Data rows below the header, every one as wide as `headers`. Empty rows are dropped. */
  rows: string[][];
  /**
   * Same shape as `rows`: true where the cell was a numeric Excel cell, so its text is already
   * a canonical decimal ("1.25" is one and a quarter) and must not go through the localized
   * parser (DECISIONES 31). Always false for csv.
   *
   * Excel error cells (#DIV/0!, #N/A...) come in `rows` as their error text with `false`
   * here; `normalizeRows` turns them into a `cell_error`.
   */
  numeric: boolean[][];
  /** Row number in the file (1-based) of the header row. */
  headerRowNumber: number;
  /** Row number in the file (1-based) of every entry of `rows`. */
  rowNumbers: number[];
}

export interface ParsedFile {
  format: "xlsx" | "csv";
  /** Sheets with content, in file order. A csv has one. */
  sheets: ParsedSheet[];
  /** Index in `sheets` of the sheet to offer first: the first one that is not hidden. */
  defaultSheetIndex: number;
  /** csv only. */
  delimiter?: CsvDelimiter;
  /** csv only. */
  encoding?: "utf-8" | "utf-16le" | "windows-1252";
}

export interface ParseFileOptions {
  /** Defaults to `MAX_IMPORT_ROWS`. */
  maxRows?: number;
  /** Row number in the file (1-based) of the header row, when the detection got it wrong. */
  headerRow?: number;
  /** csv delimiter, when the detection got it wrong. */
  delimiter?: CsvDelimiter;
}

interface RawCell {
  text: string;
  numeric: boolean;
}

interface RawRow {
  number: number;
  /** Dense up to the last non-blank cell, never wider than `MAX_IMPORT_COLUMNS`. */
  cells: RawCell[];
  /** 1-based column of the last non-blank cell, even beyond `MAX_IMPORT_COLUMNS`. */
  lastColumn: number;
}

const EMPTY_CELL: RawCell = { text: "", numeric: false };

/** Collects the non-blank cells of one row without ever allocating past the column cap. */
class RowBuilder {
  private readonly cells: RawCell[] = [];
  private lastColumn = 0;

  constructor(private readonly number: number) {}

  /** `column` is 1-based. */
  set(column: number, cell: RawCell): void {
    if (isBlank(cell)) return;
    this.lastColumn = Math.max(this.lastColumn, column);
    if (column > MAX_IMPORT_COLUMNS) return;
    while (this.cells.length < column - 1) this.cells.push(EMPTY_CELL);
    this.cells[column - 1] = cell;
  }

  build(): RawRow | null {
    if (this.lastColumn === 0) return null;
    return { number: this.number, cells: this.cells, lastColumn: this.lastColumn };
  }
}

// ---------------------------------------------------------------------------
// Header detection and sheet assembly
// ---------------------------------------------------------------------------

function isBlank(cell: RawCell | undefined): boolean {
  return cell === undefined || cell.text.trim() === "";
}

function looksNumeric(cell: RawCell): boolean {
  return cell.numeric || /^[-+$%\s\d.,()]*\d[-+$%\s\d.,()]*$/.test(cell.text);
}

function titlesOf(row: RawRow): string[] {
  return row.cells.filter((cell) => !isBlank(cell) && !looksNumeric(cell)).map((cell) => cell.text);
}

/**
 * Index of the header row among the non-empty rows. Supplier lists usually carry a title
 * block first (company name, date, "Lista de precios"), so the first row is not assumed:
 * 1. the row, among the first ones, whose titles name the most distinct known fields (at
 *    least two; the same title repeated counts once);
 * 2. otherwise the first row made only of texts that is about as wide as the table;
 * 3. otherwise the first row.
 */
function detectHeaderIndex(rows: readonly RawRow[]): number {
  const window = rows.slice(0, HEADER_SCAN_ROWS);

  let best = -1;
  let bestHits = 1;
  window.forEach((row, index) => {
    const hits = countKnownHeaders(titlesOf(row));
    if (hits > bestHits) {
      best = index;
      bestHits = hits;
    }
  });
  if (best >= 0) return best;

  const widths = window.map((row) => row.cells.filter((cell) => !isBlank(cell)).length);
  const tableWidth = Math.max(...widths);
  const structural = window.findIndex((row, index) => {
    const filled = row.cells.filter((cell) => !isBlank(cell));
    return (
      (widths[index] ?? 0) >= Math.max(2, Math.ceil(tableWidth * 0.6)) &&
      filled.every((cell) => !looksNumeric(cell))
    );
  });
  return Math.max(structural, 0);
}

function buildSheet(
  name: string,
  hidden: boolean,
  rows: readonly RawRow[],
  options: ParseFileOptions,
): ParsedSheet | null {
  if (rows.length === 0) return null;

  let headerIndex = -1;
  if (options.headerRow !== undefined) {
    headerIndex = rows.findIndex((row) => row.number === options.headerRow);
  }
  if (headerIndex < 0) headerIndex = detectHeaderIndex(rows);

  const header = rows[headerIndex];
  if (header === undefined) return null;
  const data = rows.slice(headerIndex + 1);

  const maxRows = options.maxRows ?? MAX_IMPORT_ROWS;
  if (data.length > maxRows) {
    throw new ImportError("too_many_rows", { max: maxRows, sheet: name });
  }
  if (header.lastColumn > MAX_IMPORT_COLUMNS) {
    throw new ImportError("too_many_columns", {
      max: MAX_IMPORT_COLUMNS,
      count: header.lastColumn,
      sheet: name,
    });
  }

  // The table ends at the last column with a title.
  const width = header.lastColumn;
  const headers: string[] = [];
  for (let column = 0; column < width; column += 1) {
    headers.push(cleanText(header.cells[column]?.text ?? ""));
  }

  const texts: string[][] = [];
  const numeric: boolean[][] = [];
  const rowNumbers: number[] = [];
  for (const row of data) {
    if (!row.cells.slice(0, width).some((cell) => !isBlank(cell))) continue;
    const textRow: string[] = [];
    const numericRow: boolean[] = [];
    for (let column = 0; column < width; column += 1) {
      const cell = row.cells[column] ?? EMPTY_CELL;
      textRow.push(cell.text);
      numericRow.push(cell.numeric);
    }
    texts.push(textRow);
    numeric.push(numericRow);
    rowNumbers.push(row.number);
  }

  return {
    name,
    hidden,
    headers,
    rows: texts,
    numeric,
    headerRowNumber: header.number,
    rowNumbers,
  };
}

function defaultSheetIndex(sheets: readonly ParsedSheet[]): number {
  return Math.max(
    sheets.findIndex((sheet) => !sheet.hidden),
    0,
  );
}

/** Rows above the header that may be skipped before the data rows start counting. */
function headerAllowance(options: ParseFileOptions): number {
  return Math.max(HEADER_SCAN_ROWS, options.headerRow ?? 0);
}

// ---------------------------------------------------------------------------
// xlsx
// ---------------------------------------------------------------------------

/**
 * Canonical decimal string of a numeric Excel cell. Excel shows 15 significant digits, the
 * rest is binary noise (0.1 + 0.2), so it is cut there. Never in exponential notation.
 */
function numberToCanonical(value: number): string {
  if (!Number.isFinite(value)) return "";
  return new Decimal(value.toPrecision(15)).toFixed();
}

/** "000000", "00000": the format Excel uses to show codes with leading zeros. */
const ZERO_PADDING_FORMAT = /^0+$/;

/** Text of an Excel error value, the same way Excel writes it ("#DIV/0!", "#N/A"). */
function errorCell(error: string | undefined): RawCell {
  return { text: error !== undefined && error.trim() !== "" ? error : "#ERROR", numeric: false };
}

function cellToRaw(value: ExcelJS.CellValue | undefined, numFmt?: string): RawCell {
  if (value === null || value === undefined) return EMPTY_CELL;
  if (typeof value === "number") {
    const text = numberToCanonical(value);
    if (text === "") return EMPTY_CELL;
    // A code shown with leading zeros keeps them: 123 with format 000000 is "000123".
    if (numFmt !== undefined && ZERO_PADDING_FORMAT.test(numFmt) && /^\d+$/.test(text)) {
      return { text: text.padStart(numFmt.length, "0"), numeric: true };
    }
    return { text, numeric: true };
  }
  if (typeof value === "string") return { text: value, numeric: false };
  if (typeof value === "boolean") return { text: value ? "TRUE" : "FALSE", numeric: false };
  if (value instanceof Date) {
    return {
      text: Number.isNaN(value.getTime()) ? "" : value.toISOString().slice(0, 10),
      numeric: false,
    };
  }
  if ("richText" in value) {
    return { text: value.richText.map((part) => part.text).join(""), numeric: false };
  }
  if ("error" in value) return errorCell(value.error);
  // Formula cells: what counts is the value Excel last calculated.
  if ("result" in value) {
    return cellToRaw(value.result as ExcelJS.CellValue | undefined, numFmt);
  }
  if ("formula" in value || "sharedFormula" in value) return EMPTY_CELL;
  if ("text" in value) return cellToRaw(value.text as ExcelJS.CellValue | undefined, numFmt);
  return EMPTY_CELL;
}

function readWorksheet(worksheet: ExcelJS.Worksheet): RawRow[] {
  const rows: RawRow[] = [];
  worksheet.eachRow({ includeEmpty: false }, (row, rowNumber) => {
    const builder = new RowBuilder(rowNumber);
    row.eachCell({ includeEmpty: false }, (cell, columnNumber) => {
      // Only the top-left cell of a merged range carries the value; the rest read as empty.
      if (cell.type === ExcelJS.ValueType.Merge) return;
      builder.set(columnNumber, cellToRaw(cell.value, cell.numFmt));
    });
    const built = builder.build();
    if (built !== null) rows.push(built);
  });
  return rows;
}

async function parseXlsx(bytes: Uint8Array, options: ParseFileOptions): Promise<ParsedFile> {
  const maxRows = options.maxRows ?? MAX_IMPORT_ROWS;

  // Before exceljs materializes anything: no sheet may go far over the row cap.
  try {
    const prescan = await prescanXlsx(bytes, maxRows + headerAllowance(options));
    const tooLong = prescan.ok ? prescan.sheets.find((sheet) => sheet.overLimit) : undefined;
    if (tooLong !== undefined) {
      throw new ImportError("too_many_rows", { max: maxRows, sheet: tooLong.name });
    }
  } catch (error) {
    if (error instanceof InflatedSizeExceeded) {
      throw new ImportError("file_too_large", { maxMb: MAX_IMPORT_FILE_BYTES / (1024 * 1024) });
    }
    throw error;
  }

  const workbook = new ExcelJS.Workbook();
  try {
    // exceljs types ask for a Node Buffer; it accepts any byte array (it hands it to JSZip).
    await workbook.xlsx.load(bytes as unknown as Parameters<typeof workbook.xlsx.load>[0]);
  } catch {
    throw new ImportError("unreadable_file");
  }

  const sheets: ParsedSheet[] = [];
  for (const worksheet of workbook.worksheets) {
    const hidden = worksheet.state === "hidden" || worksheet.state === "veryHidden";
    const sheet = buildSheet(worksheet.name, hidden, readWorksheet(worksheet), options);
    if (sheet !== null) sheets.push(sheet);
  }

  if (sheets.length === 0) throw new ImportError("empty_file");
  return { format: "xlsx", sheets, defaultSheetIndex: defaultSheetIndex(sheets) };
}

// ---------------------------------------------------------------------------
// csv
// ---------------------------------------------------------------------------

function startsWith(bytes: Uint8Array, prefix: readonly number[]): boolean {
  return prefix.every((byte, index) => bytes[index] === byte);
}

/**
 * UTF-8 (with or without BOM) when the bytes are valid UTF-8; otherwise Windows-1252, what
 * Excel and most Argentine systems write when they export "CSV" (a superset of Latin-1).
 * UTF-16 LE with BOM is Excel's "Unicode text".
 */
function decodeText(bytes: Uint8Array): { text: string; encoding: NonNullable<ParsedFile["encoding"]> } {
  if (startsWith(bytes, [0xff, 0xfe])) {
    return { text: new TextDecoder("utf-16le").decode(bytes.subarray(2)), encoding: "utf-16le" };
  }
  const body = startsWith(bytes, [0xef, 0xbb, 0xbf]) ? bytes.subarray(3) : bytes;
  try {
    return { text: new TextDecoder("utf-8", { fatal: true }).decode(body), encoding: "utf-8" };
  } catch {
    return { text: new TextDecoder("windows-1252").decode(body), encoding: "windows-1252" };
  }
}

/**
 * How regular a table the delimiter makes of the first rows: the share of rows that have the
 * most common width (wider than one column), plus one when the header row has that same
 * width. Counting columns would reward a `,` that also splits descriptions ("Hierro 8mm,
 * barra 12m") and decimal commas; consistency does not.
 */
function delimiterScore(text: string, delimiter: CsvDelimiter): number {
  const { data } = Papa.parse<string[]>(text, { delimiter, preview: 50, skipEmptyLines: "greedy" });
  if (data.length === 0) return 0;

  const counts = new Map<number, number>();
  for (const row of data) {
    if (row.length > 1) counts.set(row.length, (counts.get(row.length) ?? 0) + 1);
  }
  let modal = 0;
  let modalCount = 0;
  for (const [width, count] of counts) {
    if (count > modalCount || (count === modalCount && width > modal)) {
      modal = width;
      modalCount = count;
    }
  }
  if (modal === 0) return 0;

  const headerIndex = Math.max(
    data.findIndex((row) => countKnownHeaders(row) >= 2),
    0,
  );
  const headerMatches = data[headerIndex]?.length === modal;
  return modalCount / data.length + (headerMatches ? 1 : 0);
}

function detectDelimiter(text: string): CsvDelimiter {
  let best: CsvDelimiter = ";";
  let bestScore = 0;
  for (const delimiter of CSV_DELIMITERS) {
    const score = delimiterScore(text, delimiter);
    if (score > bestScore) {
      best = delimiter;
      bestScore = score;
    }
  }
  return best;
}

function parseCsv(bytes: Uint8Array, fileName: string, options: ParseFileOptions): ParsedFile {
  const { text, encoding } = decodeText(bytes);
  if (text.trim() === "") throw new ImportError("empty_file");

  const delimiter = options.delimiter ?? detectDelimiter(text);
  const { data } = Papa.parse<string[]>(text, { delimiter, skipEmptyLines: false });

  const name = fileName.replace(/\.[^.]+$/, "");
  const maxRows = options.maxRows ?? MAX_IMPORT_ROWS;
  const rows: RawRow[] = [];
  data.forEach((cells, index) => {
    const builder = new RowBuilder(index + 1);
    cells.forEach((cell, column) => builder.set(column + 1, { text: cell, numeric: false }));
    const built = builder.build();
    if (built !== null) rows.push(built);
  });
  if (rows.length > maxRows + headerAllowance(options)) {
    throw new ImportError("too_many_rows", { max: maxRows, sheet: name });
  }

  const sheet = buildSheet(name, false, rows, options);
  if (sheet === null) throw new ImportError("empty_file");
  return { format: "csv", sheets: [sheet], defaultSheetIndex: 0, delimiter, encoding };
}

// ---------------------------------------------------------------------------

function extensionOf(fileName: string): string {
  const match = /\.([^.\\/]+)$/.exec(fileName.trim());
  return match?.[1]?.toLowerCase() ?? "";
}

/**
 * Reads the file into sheets of raw text.
 *
 * - .xlsx: every sheet with content (hidden ones flagged); numeric cells come as canonical
 *   decimal strings and are marked in `numeric` (a "000000" format keeps the leading zeros),
 *   text cells come as they are, formulas as their last calculated value, error cells as
 *   their error text, merged ranges only in their top-left cell.
 * - .csv / .txt / .tsv: delimiter `;`, `,` or tab detected; UTF-8 (with or without BOM),
 *   UTF-16 LE or Windows-1252; quoted fields.
 *
 * The header row is detected (title blocks above it are skipped) and can be forced with
 * `headerRow`. Throws `ImportError`: `unsupported_file_type`, `legacy_xls_file`,
 * `file_too_large`, `unreadable_file`, `empty_file`, `too_many_rows`, `too_many_columns`.
 * The row cap of an .xlsx is checked before the workbook is loaded.
 */
export async function parseFile(
  bytes: Uint8Array,
  fileName: string,
  options: ParseFileOptions = {},
): Promise<ParsedFile> {
  const extension = extensionOf(fileName);
  if (extension === "xls") throw new ImportError("legacy_xls_file");
  if (!["xlsx", "csv", "txt", "tsv"].includes(extension)) {
    throw new ImportError("unsupported_file_type", { extension });
  }
  if (bytes.byteLength > MAX_IMPORT_FILE_BYTES) {
    throw new ImportError("file_too_large", { maxMb: MAX_IMPORT_FILE_BYTES / (1024 * 1024) });
  }
  if (bytes.byteLength === 0) throw new ImportError("empty_file");

  return extension === "xlsx" ? parseXlsx(bytes, options) : parseCsv(bytes, fileName, options);
}
