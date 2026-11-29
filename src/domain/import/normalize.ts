import {
  type Decimal,
  type DecimalSeparator,
  MONEY_DECIMALS,
  QUANTITY_DECIMALS,
  detectDecimalSeparator,
  formatDecimal,
  toDecimal,
  toMoneyString,
  toQuantityString,
  tryParseLocalizedDecimal,
} from "../money";
import { isValidCuit, normalizeCuit, normalizeDni } from "../tax-id";
import { roundUnitPrice } from "../totals";
import type { CustomerDocType } from "../types";
import { type FieldKey, importFields } from "./fields";
import { type ColumnMapping, isMappingValid } from "./mapping";
import { cleanText, codeKey, normalizeText } from "./text";
import {
  type ArticleImportRecord,
  type CustomerImportRecord,
  ImportError,
  type ImportKind,
  type ImportMessageParams,
  type ImportRecordByKind,
  type ImportRowError,
  type ImportRowErrorCode,
  type ImportRowWarning,
  NUMERIC_FIELD_TYPES,
  type NormalizedRow,
  type OpeningAccountBalanceRecord,
  type OpeningStockRecord,
  type OpeningStockpileRecord,
  type SupplierPriceImportRecord,
} from "./types";
import { parseDocType, parseUnit, parseVatCondition, parseVatRate } from "./vocabulary";

/** Largest value a numeric(14,2) / numeric(14,3) column holds, taken with margin. */
const MAX_ABSOLUTE_VALUE = "99999999999";

/** The part of a `ParsedSheet` that `normalizeRows` reads. */
export interface ImportSheetData {
  rows: readonly (readonly string[])[];
  /** True where the cell is a numeric Excel cell (canonical decimal). Absent = all text. */
  numeric?: readonly (readonly boolean[])[];
  /** Row number in the file of every row. Absent = position + 2 (header on row 1). */
  rowNumbers?: readonly number[];
}

export interface NormalizeOptions<K extends ImportKind = ImportKind> {
  /**
   * Costs in the file include VAT (kinds with a cost column). The record then keeps the cost
   * as written and `computeDiff` takes the VAT out with the article's rate.
   */
  costsIncludeVat?: boolean;
  /**
   * Decimal separator of a numeric column, by field key. Overrides the detection; needed when
   * `needsDecimalSeparator` lists the field.
   */
  decimalSeparators?: Partial<Record<FieldKey<K>, DecimalSeparator>>;
}

export interface NumericColumnInfo<K extends ImportKind = ImportKind> {
  field: FieldKey<K>;
  /** What `detectDecimalSeparator` found in the text cells of the column. */
  detected: DecimalSeparator | null;
  /** What was used: the override if given, else the detection. */
  used: DecimalSeparator | null;
  /** No separator could be decided and some cell needs one: ask the user. */
  ambiguous: boolean;
}

export interface NormalizeResult<K extends ImportKind = ImportKind> {
  kind: K;
  rows: NormalizedRow<K>[];
  /** One entry per mapped numeric field (cost, amount, quantity). */
  numericColumns: NumericColumnInfo<K>[];
  /**
   * Fields whose decimal separator is ambiguous. Their cells with a "." or "," are errors
   * (`ambiguous_decimal_separator`) until the call is repeated with `decimalSeparators`.
   */
  needsDecimalSeparator: FieldKey<K>[];
  /** Rows left out for being empty, or section titles of a supplier list (no code, no cost). */
  skippedRows: number;
}

interface Cell {
  text: string;
  numeric: boolean;
}

/** Placeholder some lists use for "no value". */
const NO_VALUE = /^-+$/;

/**
 * What Excel shows in a cell whose formula failed, in English and Spanish Excel. An .xlsx
 * error cell arrives as this text (`parseFile`), and a csv exported from Excel writes it
 * literally. "#ERROR" is what `parseFile` uses when the file does not say which error.
 */
const EXCEL_ERROR_TEXTS = new Set([
  "#NULL!",
  "#DIV/0!",
  "#VALUE!",
  "#REF!",
  "#NAME?",
  "#NUM!",
  "#N/A",
  "#GETTING_DATA",
  "#SPILL!",
  "#CALC!",
  "#FIELD!",
  "#BLOCKED!",
  "#CONNECT!",
  "#BUSY!",
  "#UNKNOWN!",
  "#EXTERNAL!",
  "#PYTHON!",
  "#ERROR",
  "#¡NULO!",
  "#¡DIV/0!",
  "#¡VALOR!",
  "#¡REF!",
  "#¿NOMBRE?",
  "#¡NUM!",
  "#N/D",
  "#¡DESBORDAMIENTO!",
  "#¡CALC!",
  "#OBTENIENDO_DATOS",
  "#¡CAMPO!",
  "#¡BLOQUEADO!",
  "#¡CONECTAR!",
  "#¡OCUPADO!",
  "#¡DESCONOCIDO!",
]);

export function isExcelErrorText(text: string): boolean {
  return EXCEL_ERROR_TEXTS.has(cleanText(text).toUpperCase());
}

/**
 * A number Excel abbreviated when it turned a long code (an EAN, a CUIT) into text:
 * "7,79E+12", "1.23E+11". The digits that were cut are lost.
 */
const SCIENTIFIC_NOTATION = /^[-+]?\d+(?:[.,]\d+)?e[+-]?\d+$/i;

/** "(1.234,56)": the accounting way of writing a negative amount. */
const PARENTHESISED = /^\(\s*([^()]*?)\s*\)$/;

class RowReader {
  readonly errors: ImportRowError[] = [];
  readonly warnings: ImportRowWarning[] = [];
  /** Fields whose cell holds an Excel error: already reported, never "missing". */
  private readonly failedCells = new Set<string>();

  constructor(
    private readonly row: readonly string[],
    private readonly numericRow: readonly boolean[] | undefined,
    private readonly mapping: Readonly<Record<string, number | undefined>>,
    private readonly separators: Readonly<Record<string, DecimalSeparator | null>>,
  ) {}

  error(code: ImportRowErrorCode, field: string | null, params: ImportMessageParams = {}): void {
    this.errors.push({ code, field, params });
  }

  private raw(field: string): Cell | null {
    const column = this.mapping[field];
    if (column === undefined) return null;
    const text = cleanText(this.row[column] ?? "");
    if (text === "") return null;
    return { text, numeric: this.numericRow?.[column] === true };
  }

  /** The cell of a field; null when empty or when it holds an Excel error (then reported). */
  cell(field: string): Cell | null {
    const cell = this.raw(field);
    if (cell === null || cell.numeric || !isExcelErrorText(cell.text)) return cell;
    if (!this.failedCells.has(field)) {
      this.failedCells.add(field);
      this.error("cell_error", field, { value: cell.text });
    }
    return null;
  }

  /** Records `required` unless the cell already failed with an Excel error. */
  private missing(field: string): void {
    if (!this.failedCells.has(field)) this.error("required", field);
  }

  isEmpty(fields: readonly string[]): boolean {
    return fields.every((field) => this.raw(field) === null);
  }

  text(field: string): string | null {
    return this.cell(field)?.text ?? null;
  }

  requiredText(field: string): string | null {
    const text = this.text(field);
    if (text === null) this.missing(field);
    return text;
  }

  /**
   * An article or supplier code. Undefined = error recorded (a code Excel turned into
   * scientific notation cannot be trusted: its last digits are gone).
   */
  code(field: string, required: boolean): string | null | undefined {
    const text = required ? this.requiredText(field) : this.text(field);
    if (text === null) return required ? undefined : null;
    if (SCIENTIFIC_NOTATION.test(text)) {
      this.error("code_looks_like_scientific_notation", field, { value: text });
      return undefined;
    }
    return text;
  }

  /** A value of a closed vocabulary (unit, VAT condition...). Undefined = error recorded. */
  word<V>(
    field: string,
    parse: (text: string) => V | null,
    errorCode: ImportRowErrorCode,
  ): V | null | undefined {
    const text = this.text(field);
    if (text === null) return null;
    const value = parse(text);
    if (value === null) {
      this.error(errorCode, field, { value: text });
      return undefined;
    }
    return value;
  }

  /**
   * Number of a cell. Null = empty, undefined = error recorded.
   * Numeric Excel cells are already canonical. Text goes through the localized parser with the
   * separator decided for the whole column, never with the single-value heuristic (DECISIONES 31).
   */
  decimal(
    field: string,
    required: boolean,
    { parentheses = false }: { parentheses?: boolean } = {},
  ): Decimal | null | undefined {
    const cell = this.cell(field);
    if (cell === null || NO_VALUE.test(cell.text)) {
      if (required) {
        if (cell === null) this.missing(field);
        else this.error("required", field);
        return undefined;
      }
      return null;
    }
    if (cell.numeric) return toDecimal(cell.text);

    // "(1.234,56)" is -1234.56 where negatives are expected; the inner text must be positive.
    let text = cell.text;
    let negate = false;
    const enclosed = parentheses ? PARENTHESISED.exec(text) : null;
    if (enclosed !== null) {
      text = enclosed[1] ?? "";
      negate = true;
      if (/^[-+]/.test(text)) {
        this.error("invalid_number", field, { value: cell.text });
        return undefined;
      }
    }

    let separator: DecimalSeparator | null = ",";
    if (/[.,]/.test(text)) {
      separator = this.separators[field] ?? null;
      if (separator === null) {
        const readable =
          tryParseLocalizedDecimal(text, { decimalSeparator: "," }) !== null ||
          tryParseLocalizedDecimal(text, { decimalSeparator: "." }) !== null;
        this.error(readable ? "ambiguous_decimal_separator" : "invalid_number", field, {
          value: cell.text,
        });
        return undefined;
      }
    }
    const parsed = tryParseLocalizedDecimal(text, { decimalSeparator: separator });
    if (parsed === null) {
      this.error("invalid_number", field, { value: cell.text });
      return undefined;
    }
    return negate ? parsed.negated() : parsed;
  }

  private inRange(field: string, value: Decimal): boolean {
    if (value.abs().greaterThan(MAX_ABSOLUTE_VALUE)) {
      this.error("number_out_of_range", field);
      return false;
    }
    return true;
  }

  /**
   * Cost: not negative. With more than 2 decimals it is rounded half-up and flagged
   * (DECISIONES 33), unless it includes VAT: then it is kept exact for `computeDiff`.
   */
  cost(field: string, required: boolean, includesVat: boolean): string | null | undefined {
    const value = this.decimal(field, required);
    if (value === null || value === undefined) return value;
    if (value.isNegative()) {
      this.error("negative_not_allowed", field);
      return undefined;
    }
    if (!this.inRange(field, value)) return undefined;
    if (includesVat) return value.toFixed();
    if (value.decimalPlaces() > MONEY_DECIMALS) {
      const rounded = roundUnitPrice(value);
      this.warnings.push({
        code: "cost_rounded",
        field,
        // Both in the es-AR format: "1.234,567" -> "1.234,57".
        params: {
          from: formatDecimal(value, value.decimalPlaces()),
          to: formatDecimal(rounded, MONEY_DECIMALS),
        },
      });
      return rounded;
    }
    return toMoneyString(value);
  }

  /** Amount or quantity that has to fit its column: more decimals than it stores is an error. */
  exact(
    field: string,
    decimals: number,
    { allowNegative, parentheses = false }: { allowNegative: boolean; parentheses?: boolean },
  ): string | undefined {
    const value = this.decimal(field, true, { parentheses });
    if (value === null || value === undefined) return undefined;
    if (!allowNegative && value.isNegative()) {
      this.error("negative_not_allowed", field);
      return undefined;
    }
    if (value.decimalPlaces() > decimals) {
      this.error("too_many_decimals", field, { max: decimals });
      return undefined;
    }
    if (!this.inRange(field, value)) return undefined;
    return decimals === MONEY_DECIMALS ? toMoneyString(value) : toQuantityString(value);
  }

  /** CUIT or DNI as stored (digits only). `docType` null = decide by the number of digits. */
  docNumber(
    field: string,
    docType: CustomerDocType | null,
    required: boolean,
  ): { type: CustomerDocType; number: string } | null | undefined {
    const text = required ? this.requiredText(field) : this.text(field);
    if (text === null) return required ? undefined : null;
    if (SCIENTIFIC_NOTATION.test(text)) {
      this.error("code_looks_like_scientific_notation", field, { value: text });
      return undefined;
    }

    const type = docType ?? (text.replace(/\D/g, "").length === 11 ? "cuit" : "dni");
    if (type === "cuit") {
      const digits = normalizeCuit(text);
      if (digits === null || !isValidCuit(digits)) {
        this.error("invalid_cuit", field, { value: text });
        return undefined;
      }
      return { type, number: digits };
    }
    const digits = normalizeDni(text);
    if (digits === null) {
      // Without a stated type, a number that is neither 11 nor 7-8 digits is just "not a document".
      this.error(docType === null ? "invalid_doc_number" : "invalid_dni", field, { value: text });
      return undefined;
    }
    return { type, number: digits };
  }
}

interface Normalized<R> {
  record: R | null;
  /** Keys that must not repeat inside the file. */
  keys: string[];
  skip?: boolean;
}

interface Context {
  costsIncludeVat: boolean;
}

function normalizeArticle(r: RowReader, context: Context): Normalized<ArticleImportRecord> {
  const code = r.code("code", true);
  const description = r.requiredText("description");
  const unit = r.word("unit", parseUnit, "invalid_unit");
  const vatRate = r.word("vat_rate", parseVatRate, "unsupported_vat_rate");
  const cost = r.cost("cost", false, context.costsIncludeVat);
  const supplierCode = r.code("supplier_code", false);
  const category = r.text("category");
  const supplier = r.text("supplier");
  const keys = typeof code === "string" ? [`code:${codeKey(code)}`] : [];
  if (
    typeof code !== "string" ||
    description === null ||
    unit === undefined ||
    vatRate === undefined ||
    cost === undefined ||
    supplierCode === undefined
  ) {
    return { record: null, keys };
  }
  return {
    keys,
    record: {
      code,
      description,
      category,
      unit,
      supplier,
      supplierCode,
      vatRate,
      cost,
      costIncludesVat: context.costsIncludeVat,
    },
  };
}

function normalizeSupplierPrice(
  r: RowReader,
  context: Context,
): Normalized<SupplierPriceImportRecord> {
  // Section titles ("CEMENTOS", "HIERROS") have a description but neither code nor price.
  if (r.isEmpty(["supplier_code", "code", "cost"])) return { record: null, keys: [], skip: true };

  const supplierCode = r.code("supplier_code", false);
  const code = r.code("code", false);
  if (supplierCode === null && code === null) r.error("missing_article_key", null);
  const cost = r.cost("cost", true, context.costsIncludeVat);

  const keys: string[] = [];
  // Codes are matched without case: "ac-1020" and "AC-1020" are the same article.
  if (typeof supplierCode === "string") keys.push(`supplier_code:${codeKey(supplierCode)}`);
  if (typeof code === "string") keys.push(`code:${codeKey(code)}`);

  if (
    cost === undefined ||
    cost === null ||
    supplierCode === undefined ||
    code === undefined ||
    (supplierCode === null && code === null)
  ) {
    return { record: null, keys };
  }
  return {
    keys,
    record: {
      supplierCode,
      code,
      description: r.text("description"),
      cost,
      costIncludesVat: context.costsIncludeVat,
    },
  };
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function normalizeCustomer(r: RowReader): Normalized<CustomerImportRecord> {
  const legalName = r.requiredText("legal_name");
  const docType = r.word("doc_type", parseDocType, "invalid_doc_type");
  const doc = docType === undefined ? undefined : r.docNumber("doc_number", docType, false);
  const vatCondition = r.word("vat_condition", parseVatCondition, "invalid_vat_condition");
  const email = r.text("email");
  if (email !== null && !EMAIL.test(email)) r.error("invalid_email", "email", { value: email });

  const keys: string[] = [];
  if (doc) keys.push(`doc:${doc.number}`);
  else if (doc === null && legalName !== null) keys.push(`name:${normalizeText(legalName)}`);

  if (legalName === null || doc === undefined || vatCondition === undefined || r.errors.length > 0) {
    return { record: null, keys };
  }
  return {
    keys,
    record: {
      legalName,
      docType: doc?.type ?? null,
      docNumber: doc?.number ?? null,
      vatCondition,
      address: r.text("address"),
      phone: r.text("phone"),
      email,
      priceList: r.text("price_list"),
    },
  };
}

function normalizeOpeningAccountBalance(r: RowReader): Normalized<OpeningAccountBalanceRecord> {
  const doc = r.docNumber("doc_number", null, true);
  const amount = r.exact("amount", MONEY_DECIMALS, { allowNegative: true, parentheses: true });
  const keys = doc ? [`doc:${doc.number}`] : [];
  if (!doc || amount === undefined) return { record: null, keys };
  return { keys, record: { docNumber: doc.number, amount } };
}

function normalizeOpeningStock(r: RowReader): Normalized<OpeningStockRecord> {
  const code = r.code("code", true);
  const quantity = r.exact("quantity", QUANTITY_DECIMALS, { allowNegative: true });
  const keys = typeof code === "string" ? [`code:${codeKey(code)}`] : [];
  if (typeof code !== "string" || quantity === undefined) return { record: null, keys };
  return { keys, record: { code, quantity } };
}

function normalizeOpeningStockpile(r: RowReader): Normalized<OpeningStockpileRecord> {
  const doc = r.docNumber("doc_number", null, true);
  const code = r.code("code", true);
  const quantity = r.exact("quantity", QUANTITY_DECIMALS, { allowNegative: false });
  const keys = doc && typeof code === "string" ? [`pair:${doc.number}|${codeKey(code)}`] : [];
  if (!doc || typeof code !== "string" || quantity === undefined) return { record: null, keys };
  return { keys, record: { docNumber: doc.number, code, quantity } };
}

const NORMALIZERS: {
  [K in ImportKind]: (reader: RowReader, context: Context) => Normalized<ImportRecordByKind[K]>;
} = {
  articles: normalizeArticle,
  supplier_price_list: normalizeSupplierPrice,
  customers: normalizeCustomer,
  opening_account_balances: normalizeOpeningAccountBalance,
  opening_stock: normalizeOpeningStock,
  opening_stockpile: normalizeOpeningStockpile,
};

/**
 * Validates and types every row of a sheet according to the column mapping.
 *
 * - Each row comes back either as a record (`ok: true`, maybe with warnings) or with its
 *   list of errors (`ok: false`). Nothing throws for a bad row.
 * - Numbers: the decimal separator is decided once per column (`detectDecimalSeparator` over
 *   its text cells) or taken from `options.decimalSeparators`; see `needsDecimalSeparator`.
 * - A key repeated inside the file (article code, supplier code, customer document...) is an
 *   error (`duplicate_in_file`) on every row after the first.
 *
 * Throws `ImportError("invalid_mapping")` when the mapping lacks a required field or maps two
 * fields to one column (check first with `validateMapping`).
 */
export function normalizeRows<K extends ImportKind>(
  kind: K,
  sheet: ImportSheetData,
  mapping: ColumnMapping<K>,
  options: NormalizeOptions<K> = {},
): NormalizeResult<K> {
  if (!isMappingValid(kind, mapping)) throw new ImportError("invalid_mapping");

  const columns = mapping as Readonly<Record<string, number | undefined>>;
  const overrides = (options.decimalSeparators ?? {}) as Readonly<
    Record<string, DecimalSeparator | undefined>
  >;
  const fields = importFields(kind);
  const mappedFields = fields.map((spec) => spec.key).filter((key) => columns[key] !== undefined);

  // Decimal separator of every numeric column, decided over the whole column.
  const separators: Record<string, DecimalSeparator | null> = {};
  const numericColumns: NumericColumnInfo<K>[] = [];
  for (const spec of fields) {
    const column = columns[spec.key];
    if (column === undefined) continue;
    if (!(NUMERIC_FIELD_TYPES as readonly string[]).includes(spec.type)) continue;

    const samples: string[] = [];
    sheet.rows.forEach((row, index) => {
      if (sheet.numeric?.[index]?.[column] === true) return;
      let text = cleanText(row[column] ?? "");
      // Amounts accept "(1.234,56)" as a negative: the separator is in the inner text.
      if (spec.type === "amount") text = PARENTHESISED.exec(text)?.[1] ?? text;
      if (text !== "") samples.push(text);
    });
    const detected = detectDecimalSeparator(samples);
    const used = overrides[spec.key] ?? detected;
    const needsOne = samples.some(
      (text) => /[.,]/.test(text) && tryParseLocalizedDecimal(text) !== null,
    );
    separators[spec.key] = used;
    numericColumns.push({
      field: spec.key as FieldKey<K>,
      detected,
      used,
      ambiguous: used === null && needsOne,
    });
  }

  const normalize = NORMALIZERS[kind] as (
    reader: RowReader,
    context: Context,
  ) => Normalized<ImportRecordByKind[K]>;
  const context: Context = { costsIncludeVat: options.costsIncludeVat === true };

  const rows: NormalizedRow<K>[] = [];
  const firstRowByKey = new Map<string, number>();
  let skippedRows = 0;

  sheet.rows.forEach((row, index) => {
    const rowNumber = sheet.rowNumbers?.[index] ?? index + 2;
    const reader = new RowReader(row, sheet.numeric?.[index], columns, separators);
    if (reader.isEmpty(mappedFields)) {
      skippedRows += 1;
      return;
    }
    const { record, keys, skip } = normalize(reader, context);
    if (skip === true) {
      skippedRows += 1;
      return;
    }

    const firstRow = keys
      .map((key) => firstRowByKey.get(key))
      .find((found) => found !== undefined);
    if (firstRow !== undefined) {
      reader.error("duplicate_in_file", null, { row: firstRow });
    } else {
      for (const key of keys) firstRowByKey.set(key, rowNumber);
    }

    if (record === null || reader.errors.length > 0) {
      rows.push({ rowNumber, ok: false, errors: reader.errors });
    } else {
      rows.push({ rowNumber, ok: true, record, warnings: reader.warnings });
    }
  });

  return {
    kind,
    rows,
    numericColumns,
    needsDecimalSeparator: numericColumns
      .filter((column) => column.ambiguous)
      .map((column) => column.field),
    skippedRows,
  };
}
