import type { CsvDelimiter, DiffStatus, ImportKind } from "@/domain/import";
import type { DecimalSeparator } from "@/domain/money";

/** What the browser gets back from the importer's server actions. Plain, serializable data. */

export interface InspectionView {
  fileName: string;
  format: "xlsx" | "csv";
  delimiter: CsvDelimiter | null;
  sheets: { name: string; hidden: boolean; rowCount: number }[];
  sheetIndex: number;
  sheetName: string;
  headerRowNumber: number;
  rowCount: number;
  columns: {
    index: number;
    letter: string;
    header: string;
    samples: string[];
    ambiguousDecimal: boolean;
  }[];
  suggestedMapping: Record<string, number>;
  suggestedCostsIncludeVat: boolean | null;
}

export interface PreviewChangeView {
  label: string;
  old: string | null;
  new: string | null;
}

export interface PreviewRowView {
  rowNumber: number;
  status: DiffStatus;
  /** Identifying cells of the row (code, document), as in the file. */
  key: string;
  /** Description or name. */
  label: string;
  changes: PreviewChangeView[];
  /** Cost change in percent, or the delta of an opening balance, formatted. */
  variation: string | null;
  errors: string[];
  warnings: string[];
}

export interface PreviewView {
  kind: ImportKind;
  fingerprint: string;
  summary: {
    total: number;
    new: number;
    changed: number;
    unchanged: number;
    error: number;
    unmatched: number;
    withWarnings: number;
    skippedRows: number;
    /** Formatted ("+8 %"), or null. */
    averageCostChangePct: string | null;
    newCategories: string[];
    newSuppliers: string[];
    /** Names to create that look like existing ones. */
    similarNames: { field: "category" | "supplier"; name: string; existing: string[] }[];
    /** Opening balances: rows whose balance already has operations and would move. */
    withOperations: number;
    /** Whether this preview was computed replacing balances with operations. */
    replaceWithOperations: boolean;
  };
  /** At most `PREVIEW_ROWS_PER_STATUS` rows of each status, in file order. */
  rows: PreviewRowView[];
  missingFromFile: { code: string; description: string; supplierCode: string | null }[];
  missingTotal: number;
  /** Numeric fields whose decimal separator still has to be chosen. */
  needsDecimalSeparator: string[];
}

export interface ImportParams {
  kind: ImportKind;
  sheetIndex?: number;
  headerRow?: number;
  delimiter?: CsvDelimiter;
  mapping?: Record<string, number>;
  costsIncludeVat?: boolean | null;
  decimalSeparators?: Record<string, DecimalSeparator>;
  supplierId?: number | null;
  fingerprint?: string;
  abortOnErrors?: boolean;
  /** Opening balances: replace balances that already have operations. */
  replaceWithOperations?: boolean;
}

export interface ApplyView {
  kind: ImportKind;
  applied: number;
  unchanged: number;
  skipped: number;
  unmatched: number;
  historyRows: number;
  movements: number;
  supplierId: number | null;
}
