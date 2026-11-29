import type { TranslationKey } from "@/i18n/es";

import type { CustomerDocType, VatCondition, VatRate } from "../types";

// ---------------------------------------------------------------------------
// Kinds
// ---------------------------------------------------------------------------

/**
 * What a file can load. Opening balances (DECISIONES 17) are three separate kinds:
 * customer account balance, stock and pending stockpile.
 */
export const IMPORT_KINDS = [
  "articles",
  "supplier_price_list",
  "customers",
  "opening_account_balances",
  "opening_stock",
  "opening_stockpile",
] as const;
export type ImportKind = (typeof IMPORT_KINDS)[number];

export const OPENING_BALANCE_KINDS = [
  "opening_account_balances",
  "opening_stock",
  "opening_stockpile",
] as const satisfies readonly ImportKind[];
export type OpeningBalanceKind = (typeof OPENING_BALANCE_KINDS)[number];

/** Unit codes of docs/MODELO-DATOS.md (`units.code`). */
export const UNIT_CODES = ["u", "bag", "m3", "m2", "m", "kg", "bar", "l"] as const;
export type UnitCode = (typeof UNIT_CODES)[number];

// ---------------------------------------------------------------------------
// Field specs
// ---------------------------------------------------------------------------

export type ImportFieldType =
  | "text"
  /** Cost without VAT, numeric(14,2): more decimals are rounded and flagged, not rejected. */
  | "cost"
  /** Signed amount, numeric(14,2). */
  | "amount"
  /** Quantity, numeric(14,3). */
  | "quantity"
  | "vat_rate"
  | "unit"
  | "vat_condition"
  | "doc_type"
  | "doc_number"
  | "email";

export const NUMERIC_FIELD_TYPES = ["cost", "amount", "quantity"] as const;

export interface ImportFieldSpec {
  key: string;
  /** Spanish label: column title in templates and in the mapping screen. */
  labelKey: TranslationKey;
  /** Spanish explanation of the column and its accepted values (templates' notes sheet). */
  helpKey: TranslationKey;
  required: boolean;
  type: ImportFieldType;
  /** Header names that map to this field. Compared after `normalizeText`. */
  aliases: readonly string[];
}

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

/** Problems of the file or of the column mapping as a whole: nothing can be imported. */
export const IMPORT_ERROR_CODES = [
  "unsupported_file_type",
  "legacy_xls_file",
  "file_too_large",
  "unreadable_file",
  "empty_file",
  "too_many_rows",
  "too_many_columns",
  "invalid_mapping",
] as const;
export type ImportErrorCode = (typeof IMPORT_ERROR_CODES)[number];

/** Message params are ready to show (numbers already formatted for es-AR where it matters). */
export type ImportMessageParams = Record<string, string | number>;

/** Thrown by `parseFile`, `normalizeRows` and `buildTemplate`. Message: `importErrorKey(code)`. */
export class ImportError extends Error {
  readonly code: ImportErrorCode;
  readonly params: ImportMessageParams;

  constructor(code: ImportErrorCode, params: ImportMessageParams = {}) {
    super(code);
    this.name = "ImportError";
    this.code = code;
    this.params = params;
  }
}

export function isImportError(error: unknown): error is ImportError {
  return error instanceof ImportError;
}

/**
 * Problems of one row. The first group comes from `normalizeRows`, the second from
 * `computeDiff`, the last one from the server-side checks of the importer.
 */
export const IMPORT_ROW_ERROR_CODES = [
  "required",
  "cell_error",
  "code_looks_like_scientific_notation",
  "invalid_number",
  "ambiguous_decimal_separator",
  "negative_not_allowed",
  "too_many_decimals",
  "number_out_of_range",
  "unsupported_vat_rate",
  "invalid_unit",
  "invalid_vat_condition",
  "invalid_doc_type",
  "invalid_doc_number",
  "invalid_cuit",
  "invalid_dni",
  "invalid_email",
  "missing_article_key",
  "duplicate_in_file",
  "article_not_found",
  "ambiguous_article",
  "customer_not_found",
  "ambiguous_customer",
  "price_list_not_found",
  "vat_condition_required",
  "cuit_required",
  // A name in the file matches more than one existing record after normalization.
  "ambiguous_supplier",
  "ambiguous_category",
  "ambiguous_price_list",
  // Opening balance whose target already has real operations (not opening movements).
  "has_operations",
  // Added by the server (T09, `src/server/services/imports.ts`) with rules that depend on the
  // database: column lengths of `articles`, the generic customer.
  "text_too_long",
  "generic_customer_protected",
] as const;
export type ImportRowErrorCode = (typeof IMPORT_ROW_ERROR_CODES)[number];

export interface ImportRowError {
  code: ImportRowErrorCode;
  /** Field key of the kind, or null when the problem is of the row as a whole. */
  field: string | null;
  params: ImportMessageParams;
}

/** Things the user should see in the preview but that do not stop the row. */
export const IMPORT_ROW_WARNING_CODES = [
  "cost_rounded",
  "article_of_other_supplier",
  "possible_duplicate_customer",
  "similar_name_exists",
  "replaces_operations",
] as const;
export type ImportRowWarningCode = (typeof IMPORT_ROW_WARNING_CODES)[number];

export interface ImportRowWarning {
  code: ImportRowWarningCode;
  field: string | null;
  params: ImportMessageParams;
}

export function importErrorKey<C extends ImportErrorCode>(code: C): TranslationKey {
  return `import.errors.${code}` satisfies TranslationKey;
}

export function importRowErrorKey<C extends ImportRowErrorCode>(code: C): TranslationKey {
  return `import.rowErrors.${code}` satisfies TranslationKey;
}

export function importRowWarningKey<C extends ImportRowWarningCode>(code: C): TranslationKey {
  return `import.rowWarnings.${code}` satisfies TranslationKey;
}

// ---------------------------------------------------------------------------
// Normalized records (output of `normalizeRows`)
// ---------------------------------------------------------------------------

/**
 * In every record `null` means "the file does not say": on an existing row the value is left
 * as it is, on a new row `computeDiff` applies the default.
 */
export interface ArticleImportRecord {
  code: string;
  description: string;
  /** Category name as written in the file. */
  category: string | null;
  unit: UnitCode | null;
  /** Supplier name as written in the file. */
  supplier: string | null;
  supplierCode: string | null;
  vatRate: VatRate | null;
  /**
   * Canonical decimal. Without VAT and with 2 decimals when `costIncludesVat` is false;
   * exactly as in the file when true (`computeDiff` takes the VAT out, it knows the rate).
   */
  cost: string | null;
  costIncludesVat: boolean;
}

export interface SupplierPriceImportRecord {
  /** The supplier's own code for the article. At least one of the two codes is present. */
  supplierCode: string | null;
  /** Our article code. */
  code: string | null;
  /** Informative only: never written to the article. */
  description: string | null;
  /** Same convention as `ArticleImportRecord.cost`. */
  cost: string;
  costIncludesVat: boolean;
}

export interface CustomerImportRecord {
  legalName: string;
  docType: CustomerDocType | null;
  /** Digits only. */
  docNumber: string | null;
  vatCondition: VatCondition | null;
  address: string | null;
  phone: string | null;
  email: string | null;
  /** Price list name as written in the file. */
  priceList: string | null;
}

export interface OpeningAccountBalanceRecord {
  /** Customer CUIT or DNI, digits only. */
  docNumber: string;
  /** Balance the customer must end up with, 2 decimals. Positive = the customer owes. */
  amount: string;
}

export interface OpeningStockRecord {
  code: string;
  /** Stock the article must end up with, 3 decimals. May be negative. */
  quantity: string;
}

export interface OpeningStockpileRecord {
  docNumber: string;
  code: string;
  /** Pending quantity the customer must end up with, 3 decimals, not negative. */
  quantity: string;
}

export interface ImportRecordByKind {
  articles: ArticleImportRecord;
  supplier_price_list: SupplierPriceImportRecord;
  customers: CustomerImportRecord;
  opening_account_balances: OpeningAccountBalanceRecord;
  opening_stock: OpeningStockRecord;
  opening_stockpile: OpeningStockpileRecord;
}

export type NormalizedRow<K extends ImportKind = ImportKind> =
  | {
      /** Row number in the file (1-based, as Excel shows it). */
      rowNumber: number;
      ok: true;
      record: ImportRecordByKind[K];
      warnings: ImportRowWarning[];
    }
  | { rowNumber: number; ok: false; errors: ImportRowError[] };
