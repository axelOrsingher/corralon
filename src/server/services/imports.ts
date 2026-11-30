import { createHash } from "node:crypto";

import { and, asc, desc, eq, isNotNull, ne, sql } from "drizzle-orm";

import { isGenericCustomer } from "@/domain/customer";
import { DomainError } from "@/domain/errors";
import {
  type ColumnMapping,
  computeDiff,
  type CustomerDiffRow,
  type DiffStatus,
  type DiffSummary,
  type ExistingCustomer,
  type FieldKey,
  type ImportDiff,
  type ImportExistingByKind,
  ImportError,
  IMPORT_KINDS,
  type ImportKind,
  type ImportRowError,
  importFields,
  isMappingValid,
  type NormalizedRow,
  normalizeRows,
  type ResolvedArticle,
  suggestMapping,
  suggestOptions,
} from "@/domain/import";
import { type CsvDelimiter, type ParsedFile, type ParsedSheet, parseFile } from "@/domain/import/parse-file";
import { cleanText, normalizeText } from "@/domain/import/text";
import {
  type DecimalSeparator,
  detectDecimalSeparator,
  toDecimal,
  tryParseLocalizedDecimal,
} from "@/domain/money";
import { normalizeName } from "@/domain/text";
import { t } from "@/i18n/es";
import { isUniqueViolation } from "@/server/db/errors";
import {
  accountBalances,
  accountMovements,
  articles,
  auditLog,
  categories,
  currentStock,
  customers,
  documentItems,
  documents,
  pendingStockpile,
  priceListImports,
  priceLists,
  stockMovements,
  stockpileMovements,
  suppliers,
  units,
  users,
} from "@/server/db/schema";
import type { Db } from "@/server/db/types";

import { ARTICLE_CODE_UNIQUE_CONSTRAINT, MAX_CODE_LENGTH, MAX_DESCRIPTION_LENGTH } from "./articles";
import { type Actor, writeAudit } from "./audit";
import { assertSupplierExists } from "./catalog";
import { applyArticleCosts } from "./pricing";

/**
 * Admin importer (T09, DECISIONES 17, 41 and 47). Drives the pure engine of
 * `src/domain/import` against the database:
 *
 *   inspectImportFile -> previewImport (loadExisting + normalize + diff) -> applyImport
 *
 * `applyImport` never trusts a diff sent by a client: it parses the file again and recomputes
 * normalize + diff inside the transaction that writes, with the affected rows locked, and
 * refuses (`import_preview_stale`) when the result is not the one the user saw.
 */

/** Rows per INSERT, far below the 65535-parameter limit of the Postgres protocol. */
const WRITE_CHUNK = 500;
/** Distinct non-empty values shown per column in the mapping screen. */
const SAMPLE_VALUES = 5;

function chunk<T>(rows: readonly T[], size = WRITE_CHUNK): T[][] {
  const chunks: T[][] = [];
  for (let start = 0; start < rows.length; start += size) chunks.push(rows.slice(start, start + size));
  return chunks;
}

// ---------------------------------------------------------------------------
// File inspection (mapping screen)
// ---------------------------------------------------------------------------

export interface ImportFileInput {
  name: string;
  bytes: Uint8Array;
}

export interface SheetChoice {
  /** Index in `ParsedFile.sheets`; out of range or absent = the default sheet. */
  sheetIndex?: number;
  /** Row number (1-based) of the header row, when the detection got it wrong. */
  headerRow?: number;
  /** csv only. */
  delimiter?: CsvDelimiter;
}

/** "A", "B", ..., "Z", "AA": the column letter Excel shows. */
export function columnLetter(index: number): string {
  let letter = "";
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) {
    letter = String.fromCharCode(65 + ((n - 1) % 26)) + letter;
  }
  return letter;
}

export interface InspectedColumn {
  index: number;
  letter: string;
  header: string;
  /** First distinct non-empty values, as text. */
  samples: string[];
  /**
   * The column has numbers written as text whose decimal separator cannot be decided ("1.250"
   * everywhere, or a mix): if it is mapped to a numeric field the user has to say which it is.
   */
  ambiguousDecimal: boolean;
}

export interface ImportFileInspection {
  format: ParsedFile["format"];
  delimiter: CsvDelimiter | null;
  sheets: { name: string; hidden: boolean; rowCount: number }[];
  sheetIndex: number;
  sheetName: string;
  headerRowNumber: number;
  rowCount: number;
  columns: InspectedColumn[];
  suggestedMapping: Record<string, number>;
  /** Null = the title of the cost column says nothing about VAT (or there is no cost column). */
  suggestedCostsIncludeVat: boolean | null;
}

/** "(1.234,56)" -> "1.234,56": the separator question looks at the inner number. */
const PARENTHESISED = /^\(\s*([^()]*?)\s*\)$/;

function inspectColumn(sheet: ParsedSheet, index: number): InspectedColumn {
  const samples: string[] = [];
  const texts: string[] = [];
  sheet.rows.forEach((row, rowIndex) => {
    const text = cleanText(row[index] ?? "");
    if (text === "") return;
    if (samples.length < SAMPLE_VALUES && !samples.includes(text)) samples.push(text);
    if (sheet.numeric[rowIndex]?.[index] !== true) texts.push(PARENTHESISED.exec(text)?.[1] ?? text);
  });
  // Same rule `normalizeRows` applies to a numeric column (DECISIONES 31).
  const needsSeparator = texts.some(
    (text) => /[.,]/.test(text) && tryParseLocalizedDecimal(text) !== null,
  );
  return {
    index,
    letter: columnLetter(index),
    header: sheet.headers[index] ?? "",
    samples,
    ambiguousDecimal: needsSeparator && detectDecimalSeparator(texts) === null,
  };
}

async function readSheet(
  file: ImportFileInput,
  choice: SheetChoice,
): Promise<{ parsed: ParsedFile; sheet: ParsedSheet; sheetIndex: number }> {
  const parsed = await parseFile(file.bytes, file.name, {
    headerRow: choice.headerRow,
    delimiter: choice.delimiter,
  });
  const requested = choice.sheetIndex;
  const sheetIndex =
    requested !== undefined && requested >= 0 && requested < parsed.sheets.length
      ? requested
      : parsed.defaultSheetIndex;
  const sheet = parsed.sheets[sheetIndex];
  if (sheet === undefined) throw new ImportError("empty_file");
  return { parsed, sheet, sheetIndex };
}

/** Reads the file and proposes a mapping. Writes nothing, reads no database. */
export async function inspectImportFile(
  kind: ImportKind,
  file: ImportFileInput,
  choice: SheetChoice = {},
): Promise<ImportFileInspection> {
  const { parsed, sheet, sheetIndex } = await readSheet(file, choice);
  const suggestedMapping = suggestMapping(kind, sheet.headers) as Record<string, number>;
  return {
    format: parsed.format,
    delimiter: parsed.delimiter ?? null,
    sheets: parsed.sheets.map((candidate) => ({
      name: candidate.name,
      hidden: candidate.hidden,
      rowCount: candidate.rows.length,
    })),
    sheetIndex,
    sheetName: sheet.name,
    headerRowNumber: sheet.headerRowNumber,
    rowCount: sheet.rows.length,
    columns: sheet.headers.map((_, index) => inspectColumn(sheet, index)),
    suggestedMapping,
    suggestedCostsIncludeVat: suggestOptions(kind, sheet.headers).costsIncludeVat,
  };
}

// ---------------------------------------------------------------------------
// Existing data
// ---------------------------------------------------------------------------

/**
 * Awaits Drizzle queries one after the other. Query builders only run when awaited, so this
 * keeps them sequential: inside a transaction they share one connection, and node-postgres
 * does not allow concurrent queries on one client (`Promise.all` would).
 */
async function sequential<T extends readonly unknown[]>(
  queries: readonly [...{ [I in keyof T]: PromiseLike<T[I]> }],
): Promise<T> {
  const results: unknown[] = [];
  for (const query of queries) results.push(await query);
  return results as unknown as T;
}

export interface LoadExistingParams {
  /** Supplier price lists: the supplier chosen in the UI. */
  supplierId?: number | null;
}

/**
 * The plain `existing` input of `computeDiff` for a kind, read from the database. Balances,
 * stock and pending stockpile come from the views (sums of movements), never from a stored
 * number. Ordered by id, so the same database state always yields the same diff.
 */
export async function loadExisting<K extends ImportKind>(
  db: Db,
  kind: K,
  params?: LoadExistingParams,
): Promise<ImportExistingByKind[K]>;
export async function loadExisting(
  db: Db,
  kind: ImportKind,
  params: LoadExistingParams = {},
): Promise<ImportExistingByKind[ImportKind]> {
  switch (kind) {
    case "articles": {
      const [rows, categoryRows, supplierRows] = await sequential([
        db
          .select({
            id: articles.id,
            code: articles.code,
            description: articles.description,
            categoryId: articles.categoryId,
            category: categories.name,
            unit: units.code,
            supplierId: articles.supplierId,
            supplier: suppliers.legalName,
            supplierCode: articles.supplierCode,
            vatRate: articles.vatRate,
            cost: articles.cost,
          })
          .from(articles)
          .innerJoin(units, eq(units.id, articles.unitId))
          .leftJoin(categories, eq(categories.id, articles.categoryId))
          .leftJoin(suppliers, eq(suppliers.id, articles.supplierId))
          .orderBy(asc(articles.id)),
        db
          .select({ id: categories.id, name: categories.name })
          .from(categories)
          .orderBy(asc(categories.id)),
        db
          .select({ id: suppliers.id, name: suppliers.legalName })
          .from(suppliers)
          .orderBy(asc(suppliers.id)),
      ]);
      return {
        articles: rows,
        categories: categoryRows,
        suppliers: supplierRows,
      } satisfies ImportExistingByKind["articles"];
    }
    case "supplier_price_list": {
      if (params.supplierId == null) throw new DomainError("import_supplier_required");
      await assertSupplierExists(db, params.supplierId);
      const rows = await db
        .select({
          id: articles.id,
          code: articles.code,
          description: articles.description,
          supplierId: articles.supplierId,
          supplier: suppliers.legalName,
          supplierCode: articles.supplierCode,
          vatRate: articles.vatRate,
          cost: articles.cost,
        })
        .from(articles)
        .leftJoin(suppliers, eq(suppliers.id, articles.supplierId))
        .orderBy(asc(articles.id));
      return {
        supplierId: params.supplierId,
        articles: rows,
      } satisfies ImportExistingByKind["supplier_price_list"];
    }
    case "customers": {
      const [rows, lists] = await sequential([
        db
          .select({
            id: customers.id,
            legalName: customers.legalName,
            docType: customers.docType,
            docNumber: customers.docNumber,
            vatCondition: customers.vatCondition,
            address: customers.address,
            phone: customers.phone,
            email: customers.email,
            priceListId: customers.priceListId,
            priceList: priceLists.name,
          })
          .from(customers)
          .leftJoin(priceLists, eq(priceLists.id, customers.priceListId))
          .orderBy(asc(customers.id)),
        db
          .select({ id: priceLists.id, name: priceLists.name })
          .from(priceLists)
          .orderBy(asc(priceLists.id)),
      ]);
      return {
        customers: rows,
        priceLists: lists,
      } satisfies ImportExistingByKind["customers"];
    }
    case "opening_account_balances": {
      // Movements with a document are real operations (invoices, receipts, credit notes).
      const rows = await db
        .select({
          id: customers.id,
          docNumber: customers.docNumber,
          balance: accountBalances.balance,
          hasOperations: sql<boolean>`exists (select 1 from ${accountMovements} where ${accountMovements.customerId} = ${customers.id} and ${accountMovements.documentId} is not null)`,
        })
        .from(customers)
        .innerJoin(accountBalances, eq(accountBalances.customerId, customers.id))
        .orderBy(asc(customers.id));
      return {
        customers: rows.map((row) => ({ ...row, hasOperations: row.hasOperations === true })),
      } satisfies ImportExistingByKind["opening_account_balances"];
    }
    case "opening_stock": {
      const rows = await db
        .select({
          id: articles.id,
          code: articles.code,
          stock: currentStock.quantity,
          hasOperations: sql<boolean>`exists (select 1 from ${stockMovements} where ${stockMovements.articleId} = ${articles.id} and ${stockMovements.reason} <> 'opening')`,
        })
        .from(articles)
        .innerJoin(currentStock, eq(currentStock.articleId, articles.id))
        .orderBy(asc(articles.id));
      return {
        articles: rows.map((row) => ({ ...row, hasOperations: row.hasOperations === true })),
      } satisfies ImportExistingByKind["opening_stock"];
    }
    case "opening_stockpile": {
      const [customerRows, articleRows, pending, withOperations] = await sequential([
        db
          .select({ id: customers.id, docNumber: customers.docNumber })
          .from(customers)
          .orderBy(asc(customers.id)),
        db
          .select({ id: articles.id, code: articles.code })
          .from(articles)
          .orderBy(asc(articles.id)),
        // What the customer can withdraw now (DECISIONES 70): the pool minus what stockpile credit
        // notes awaiting CAE will revert, so a replacement never lets one of them take the
        // balance below zero when it is authorized. The pairs with operations are locked by
        // `lockForImport` (every customer row FOR UPDATE, which also blocks the stockpile
        // services' FOR NO KEY UPDATE; imports take no document lock, so no lock cycle).
        db
          .select({
            customerId: pendingStockpile.customerId,
            articleId: pendingStockpile.articleId,
            quantity: sql<string>`(${pendingStockpile.quantity} - coalesce((
              select sum(i.quantity) from ${documentItems} i
              join ${documents} d on d.id = i.document_id
              where d.customer_id = ${pendingStockpile.customerId} and i.article_id = ${pendingStockpile.articleId}
                and d.type = 'credit_note' and d.is_stockpile and d.status = 'pending_cae'
            ), 0))::numeric(18, 3)::text`,
          })
          .from(pendingStockpile)
          .orderBy(asc(pendingStockpile.customerId), asc(pendingStockpile.articleId)),
        db
          .selectDistinct({
            customerId: stockpileMovements.customerId,
            articleId: stockpileMovements.articleId,
          })
          .from(stockpileMovements)
          .where(isNotNull(stockpileMovements.documentId))
          .orderBy(asc(stockpileMovements.customerId), asc(stockpileMovements.articleId)),
      ]);
      return {
        customers: customerRows,
        articles: articleRows,
        pending,
        withOperations,
      } satisfies ImportExistingByKind["opening_stockpile"];
    }
  }
}

// ---------------------------------------------------------------------------
// Server-side rules on top of the engine
// ---------------------------------------------------------------------------

function rowError(code: ImportRowError["code"], field: string | null, params = {}): ImportRowError {
  return { code, field, params };
}

/**
 * Article rules that depend on the database, applied to the normalized rows before the diff:
 * the lengths `articles.ts` accepts and units that exist in `units`.
 */
export function checkArticleRows(
  rows: readonly NormalizedRow<"articles">[],
  unitCodes: ReadonlySet<string>,
): NormalizedRow<"articles">[] {
  return rows.map((row) => {
    if (!row.ok) return row;
    const { record } = row;
    const errors: ImportRowError[] = [];
    if (record.code.length > MAX_CODE_LENGTH) {
      errors.push(rowError("text_too_long", "code", { max: MAX_CODE_LENGTH }));
    }
    if (record.description.length > MAX_DESCRIPTION_LENGTH) {
      errors.push(rowError("text_too_long", "description", { max: MAX_DESCRIPTION_LENGTH }));
    }
    if (record.unit !== null && !unitCodes.has(record.unit)) {
      errors.push(rowError("invalid_unit", "unit", { value: record.unit }));
    }
    return errors.length > 0 ? { rowNumber: row.rowNumber, ok: false, errors } : row;
  });
}

/** The counts of a summary for rows whose status changed after `computeDiff`. */
function recount(rows: readonly { status: DiffStatus; warnings: unknown[] }[], summary: DiffSummary) {
  const count = (status: DiffStatus) => rows.filter((row) => row.status === status).length;
  return {
    ...summary,
    total: rows.length,
    new: count("new"),
    changed: count("changed"),
    unchanged: count("unchanged"),
    error: count("error"),
    unmatched: count("unmatched"),
    withWarnings: rows.filter((row) => row.warnings.length > 0).length,
  };
}

/**
 * The generic customer keeps its name and VAT condition (DECISIONES 38): a row that would
 * change them becomes an error. Its contact data and price list may change.
 */
export function protectGenericCustomer(
  diff: ImportDiff<"customers">,
  existing: readonly ExistingCustomer[],
): ImportDiff<"customers"> {
  const generic = existing.find(isGenericCustomer);
  if (generic === undefined) return diff;
  let touched = false;
  const rows = diff.rows.map((row): CustomerDiffRow => {
    if (row.customerId !== generic.id || row.after === null) return row;
    if (isGenericCustomer(row.after) && row.after.vatCondition === generic.vatCondition) return row;
    touched = true;
    return {
      ...row,
      status: "error",
      errors: [rowError("generic_customer_protected", "legal_name")],
      changes: [],
      customerId: null,
      after: null,
    };
  });
  return touched ? { ...diff, rows, summary: recount(rows, diff.summary) } : diff;
}

// ---------------------------------------------------------------------------
// Preview
// ---------------------------------------------------------------------------

export interface ImportOptions<K extends ImportKind = ImportKind> {
  /** Kinds with a cost column, when it is mapped: required, never assumed. */
  costsIncludeVat?: boolean | null;
  /** Decimal separator of numeric columns, by field key. */
  decimalSeparators?: Partial<Record<FieldKey<K>, DecimalSeparator>>;
  /** Supplier price lists: required. */
  supplierId?: number | null;
  /**
   * Opening balances: replace balances that already have operations (off by default; see
   * `ComputeDiffOptions`). Part of the fingerprint.
   */
  replaceBalancesWithOperations?: boolean;
}

export interface ImportRequest<K extends ImportKind = ImportKind> {
  kind: K;
  file: ImportFileInput;
  sheet: SheetChoice;
  mapping: ColumnMapping<K>;
  options: ImportOptions<K>;
}

export interface ImportPreview<K extends ImportKind = ImportKind> {
  diff: ImportDiff<K>;
  /** SHA-256 of the request and of the diff; `applyImport` takes it back. */
  fingerprint: string;
  /** The sheet the rows come from (raw cells, to show them in the preview). */
  sheet: ParsedSheet;
  /** The mapping used, to find the raw cells of a field. */
  mapping: ColumnMapping<K>;
  /** Numeric fields whose separator could not be decided: ask before confirming. */
  needsDecimalSeparator: string[];
  /** Empty rows and section titles left out by `normalizeRows`. */
  skippedRows: number;
}

/** Whether the kind's cost column is mapped (only kinds with a cost have one). */
function mapsCost(kind: ImportKind, mapping: ColumnMapping): boolean {
  const cost = importFields(kind).find((spec) => spec.type === "cost");
  return cost !== undefined && (mapping as Record<string, number | undefined>)[cost.key] !== undefined;
}

function assertRequest(request: ImportRequest, sheet: ParsedSheet): void {
  const columns = Object.values(request.mapping as Record<string, number | undefined>);
  const outOfRange = columns.some(
    (column) => column !== undefined && (column < 0 || column >= sheet.headers.length),
  );
  if (outOfRange || !isMappingValid(request.kind, request.mapping)) {
    throw new ImportError("invalid_mapping");
  }
  if (request.kind === "supplier_price_list" && request.options.supplierId == null) {
    throw new DomainError("import_supplier_required");
  }
  if (mapsCost(request.kind, request.mapping) && typeof request.options.costsIncludeVat !== "boolean") {
    throw new DomainError("import_vat_question_required");
  }
}

function fingerprintOf(request: ImportRequest, sheet: ParsedSheet, diff: ImportDiff): string {
  const mapping = Object.entries(request.mapping as Record<string, number>).sort(([a], [b]) =>
    a.localeCompare(b),
  );
  const separators = Object.entries(request.options.decimalSeparators ?? {}).sort(([a], [b]) =>
    a.localeCompare(b),
  );
  return createHash("sha256")
    .update(
      JSON.stringify({
        kind: request.kind,
        sheet: [sheet.name, sheet.headerRowNumber],
        mapping,
        costsIncludeVat: request.options.costsIncludeVat ?? null,
        separators,
        supplierId: request.options.supplierId ?? null,
        replaceBalancesWithOperations: request.options.replaceBalancesWithOperations === true,
        diff,
      }),
    )
    .digest("hex");
}

/** normalize + load + diff for an already parsed sheet. Pure apart from the database reads. */
async function computeImport<K extends ImportKind>(
  db: Db,
  request: ImportRequest<K>,
  sheet: ParsedSheet,
): Promise<Omit<ImportPreview<K>, "sheet" | "mapping">> {
  assertRequest(request, sheet);
  const normalized = normalizeRows(request.kind, sheet, request.mapping, {
    costsIncludeVat: request.options.costsIncludeVat === true,
    decimalSeparators: request.options.decimalSeparators,
  });
  const existing = await loadExisting(db, request.kind, { supplierId: request.options.supplierId });

  let diff: ImportDiff;
  if (request.kind === "articles") {
    const unitRows = await db.select({ code: units.code }).from(units);
    const rows = checkArticleRows(
      normalized.rows as NormalizedRow<"articles">[],
      new Set(unitRows.map((unit) => unit.code)),
    );
    diff = computeDiff("articles", rows, existing as ImportExistingByKind["articles"]);
  } else if (request.kind === "customers") {
    const existingCustomers = existing as ImportExistingByKind["customers"];
    diff = protectGenericCustomer(
      computeDiff("customers", normalized.rows as NormalizedRow<"customers">[], existingCustomers),
      existingCustomers.customers,
    );
  } else {
    diff = computeDiff(request.kind, normalized.rows, existing, {
      replaceBalancesWithOperations: request.options.replaceBalancesWithOperations === true,
    });
  }

  return {
    diff: diff as ImportDiff<K>,
    fingerprint: fingerprintOf(request, sheet, diff),
    needsDecimalSeparator: normalized.needsDecimalSeparator as string[],
    skippedRows: normalized.skippedRows,
  };
}

/** What confirming would do. Writes nothing. */
export async function previewImport<K extends ImportKind>(
  db: Db,
  request: ImportRequest<K>,
): Promise<ImportPreview<K>> {
  const { sheet } = await readSheet(request.file, request.sheet);
  return { ...(await computeImport(db, request, sheet)), sheet, mapping: request.mapping };
}

// ---------------------------------------------------------------------------
// Apply
// ---------------------------------------------------------------------------

export interface ApplyImportOptions {
  /** The fingerprint of the preview the user confirmed. */
  fingerprint: string;
  /** With rows in error, write nothing (`import_has_errors`) instead of skipping them. */
  abortOnErrors?: boolean;
}

export interface ImportApplyResult {
  kind: ImportKind;
  summary: Omit<DiffSummary, "missingFromFile">;
  /** Rows of the file that were written (new + changed). */
  applied: number;
  /** Rows with errors that were skipped. */
  skipped: number;
  /** `price_history` rows written. */
  historyRows: number;
  /** Movements inserted (opening balances). */
  movements: number;
  /** Supplier price lists: the `price_list_imports` row. */
  priceListImportId: number | null;
  supplierId: number | null;
}

interface WriteStats {
  historyRows: number;
  movements: number;
  priceListImportId: number | null;
  /** Opening balances: ids of the movements inserted. */
  movementIds?: number[];
}

/** Entity of the import's own audit row (one per confirmed import, DECISIONES 47). */
export const IMPORT_AUDIT_ENTITY = "imports";
const IMPORT_AUDIT_ACTION = "import";

/**
 * Serializes imports and locks the rows the kind reads, in id order, before the existing data
 * is loaded: nothing moves between the recomputed diff and the writes.
 */
async function lockForImport(tx: Db, kind: ImportKind): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext('imports'))`);
  if (kind === "articles" || kind === "supplier_price_list" || kind === "opening_stock") {
    await tx.select({ id: articles.id }).from(articles).orderBy(asc(articles.id)).for("update");
  } else {
    await tx.select({ id: customers.id }).from(customers).orderBy(asc(customers.id)).for("update");
  }
}

type AuditRow = typeof auditLog.$inferInsert;

async function insertAudit(tx: Db, rows: readonly AuditRow[]): Promise<void> {
  for (const part of chunk(rows)) await tx.insert(auditLog).values(part);
}

function changesAsAudit(changes: readonly { field: string; old: string | null; new: string | null }[]) {
  return Object.fromEntries(changes.map((change) => [change.field, { from: change.old, to: change.new }]));
}

/**
 * The id to write for a category / supplier of a resolved article: the one the diff found,
 * or the one just created for a name the diff registered as new.
 */
function refId(
  id: number | null,
  name: string | null,
  created: ReadonlyMap<string, number>,
  missing: "category_not_found" | "supplier_not_found",
): number | null {
  if (id !== null) return id;
  if (name === null) return null;
  const createdId = created.get(normalizeText(name));
  if (createdId === undefined) throw new DomainError(missing);
  return createdId;
}

function vatRateColumn(vatRate: string): string {
  return toDecimal(vatRate).toFixed(2);
}

async function writeArticles(tx: Db, diff: ImportDiff<"articles">, actor: Actor): Promise<WriteStats> {
  const unitIds = new Map(
    (await tx.select({ id: units.id, code: units.code }).from(units)).map((unit) => [unit.code, unit.id]),
  );
  const unitId = (code: string) => {
    const id = unitIds.get(code);
    if (id === undefined) throw new DomainError("unit_not_found");
    return id;
  };

  // The diff resolved every existing name to its id. What is left are the categories and
  // suppliers it registered as new: create them and key them by the same normalization the
  // diff used for them (unique by construction).
  const createdCategories = new Map<string, number>();
  for (const name of diff.summary.newCategories) {
    const [created] = await tx.insert(categories).values({ name }).returning({ id: categories.id });
    if (created === undefined) throw new Error("Category insert returned no row.");
    createdCategories.set(normalizeText(name), created.id);
  }
  const createdSuppliers = new Map<string, number>();
  const audit: AuditRow[] = [];
  for (const name of diff.summary.newSuppliers) {
    const legalName = normalizeName(name);
    const [created] = await tx.insert(suppliers).values({ legalName }).returning({ id: suppliers.id });
    if (created === undefined) throw new Error("Supplier insert returned no row.");
    createdSuppliers.set(normalizeText(name), created.id);
    audit.push({
      userId: actor.userId,
      entity: "suppliers",
      entityId: created.id,
      action: "create",
      data: { legalName, source: "import" },
    });
  }
  const categoryId = (after: ResolvedArticle) =>
    refId(after.categoryId, after.category, createdCategories, "category_not_found");
  const supplierId = (after: ResolvedArticle) =>
    refId(after.supplierId, after.supplier, createdSuppliers, "supplier_not_found");

  const costUpdates: { articleId: number; oldCost: string | null; newCost: string }[] = [];

  const created = diff.rows.filter((row) => row.status === "new" && row.after !== null);
  for (const part of chunk(created)) {
    const values = part.map((row) => {
      const after = row.after!;
      return {
        code: after.code.trim(),
        description: normalizeName(after.description),
        unitId: unitId(after.unit),
        categoryId: categoryId(after),
        supplierId: supplierId(after),
        supplierCode: after.supplierCode,
        vatRate: vatRateColumn(after.vatRate),
        cost: after.cost,
      };
    });
    const inserted = await tx.insert(articles).values(values).returning({ id: articles.id });
    inserted.forEach((row, index) => {
      const value = values[index]!;
      costUpdates.push({ articleId: row.id, oldCost: null, newCost: value.cost });
      audit.push({
        userId: actor.userId,
        entity: "articles",
        entityId: row.id,
        action: "create",
        data: { ...value, source: "import" },
      });
    });
  }

  for (const row of diff.rows) {
    if (row.status !== "changed" || row.articleId === null || row.after === null) continue;
    const after = row.after;
    // Only the fields that change.
    const patch: Partial<typeof articles.$inferInsert> = {};
    for (const change of row.changes) {
      switch (change.field) {
        case "description":
          patch.description = normalizeName(after.description);
          break;
        case "category":
          patch.categoryId = categoryId(after);
          break;
        case "unit":
          patch.unitId = unitId(after.unit);
          break;
        case "supplier":
          patch.supplierId = supplierId(after);
          break;
        case "supplier_code":
          patch.supplierCode = after.supplierCode;
          break;
        case "vat_rate":
          patch.vatRate = vatRateColumn(after.vatRate);
          break;
        case "cost":
          costUpdates.push({
            articleId: row.articleId,
            oldCost: change.old,
            newCost: after.cost,
          });
          break;
      }
    }
    // The cost is written by the pricing service, with its history and the margin lists.
    if (Object.keys(patch).length > 0) {
      await tx.update(articles).set(patch).where(eq(articles.id, row.articleId));
    }
    audit.push({
      userId: actor.userId,
      entity: "articles",
      entityId: row.articleId,
      action: "update",
      data: { changes: changesAsAudit(row.changes), source: "import" },
    });
  }

  const historyIds = await applyArticleCosts(tx, costUpdates, actor, "import");
  await insertAudit(tx, audit);
  return { historyRows: historyIds.length, movements: 0, priceListImportId: null };
}

async function writeSupplierPriceList(
  tx: Db,
  diff: ImportDiff<"supplier_price_list">,
  supplierId: number,
  fileName: string,
  actor: Actor,
): Promise<WriteStats> {
  const updates = diff.rows
    .filter((row) => row.status === "changed" && row.articleId !== null && row.newCost !== null)
    .map((row) => ({ articleId: row.articleId!, oldCost: row.oldCost, newCost: row.newCost! }));
  const historyIds = await applyArticleCosts(tx, updates, actor, "import");
  const [record] = await tx
    .insert(priceListImports)
    .values({ supplierId, fileName, rowCount: diff.summary.total, userId: actor.userId })
    .returning({ id: priceListImports.id });
  if (record === undefined) throw new Error("price_list_imports insert returned no row.");
  return { historyRows: historyIds.length, movements: 0, priceListImportId: record.id };
}

/** Same guard as `customers.ts`: no two customers with one document, even under concurrency. */
async function assertDocNumberIsFree(tx: Db, docNumber: string, exceptId: number | null) {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`customers.doc_number:${docNumber}`}))`);
  const [other] = await tx
    .select({ legalName: customers.legalName })
    .from(customers)
    .where(
      and(eq(customers.docNumber, docNumber), exceptId === null ? undefined : ne(customers.id, exceptId)),
    )
    .limit(1);
  if (other) throw new DomainError("duplicate_doc_number", { name: other.legalName });
}

async function writeCustomers(tx: Db, diff: ImportDiff<"customers">, actor: Actor): Promise<WriteStats> {
  // The price list id comes resolved from the diff (`names.ts`), never looked up by name here.
  const audit: AuditRow[] = [];

  const created = diff.rows.filter((row) => row.status === "new" && row.after !== null);
  for (const row of created) {
    if (row.after!.docNumber !== null) await assertDocNumberIsFree(tx, row.after!.docNumber, null);
  }
  for (const part of chunk(created)) {
    const values = part.map((row) => {
      const after = row.after!;
      return {
        legalName: normalizeName(after.legalName),
        docType: after.docType,
        docNumber: after.docNumber,
        vatCondition: after.vatCondition,
        address: after.address,
        phone: after.phone,
        email: after.email,
        priceListId: after.priceListId,
      };
    });
    const inserted = await tx.insert(customers).values(values).returning({ id: customers.id });
    inserted.forEach((row, index) => {
      audit.push({
        userId: actor.userId,
        entity: "customers",
        entityId: row.id,
        action: "create",
        data: { ...values[index], source: "import" },
      });
    });
  }

  for (const row of diff.rows) {
    if (row.status !== "changed" || row.customerId === null || row.after === null) continue;
    const after = row.after;
    const patch: Partial<typeof customers.$inferInsert> = {};
    for (const change of row.changes) {
      switch (change.field) {
        case "legal_name":
          patch.legalName = normalizeName(after.legalName);
          break;
        case "doc_type":
          patch.docType = after.docType;
          break;
        case "doc_number":
          if (after.docNumber !== null) await assertDocNumberIsFree(tx, after.docNumber, row.customerId);
          patch.docNumber = after.docNumber;
          break;
        case "vat_condition":
          patch.vatCondition = after.vatCondition;
          break;
        case "address":
          patch.address = after.address;
          break;
        case "phone":
          patch.phone = after.phone;
          break;
        case "email":
          patch.email = after.email;
          break;
        case "price_list":
          patch.priceListId = after.priceListId;
          break;
      }
    }
    if (Object.keys(patch).length > 0) {
      await tx.update(customers).set(patch).where(eq(customers.id, row.customerId));
    }
    audit.push({
      userId: actor.userId,
      entity: "customers",
      entityId: row.customerId,
      action: "update",
      data: { changes: changesAsAudit(row.changes), source: "import" },
    });
  }

  await insertAudit(tx, audit);
  return { historyRows: 0, movements: 0, priceListImportId: null };
}

/** Rows whose balance moves: one `opening` movement each, equal to the delta. */
function movingRows<R extends { status: DiffStatus; delta: string | null }>(rows: readonly R[]) {
  return rows.filter(
    (row): row is R & { delta: string } =>
      (row.status === "new" || row.status === "changed") && row.delta !== null,
  );
}

/**
 * One `opening` movement per moving row. The ids of the inserted movements go to the import's
 * audit row, so "who loaded this balance" can be answered from a movement (DECISIONES 47).
 */
async function writeOpening(tx: Db, diff: ImportDiff, kind: ImportKind): Promise<WriteStats> {
  const movementIds: number[] = [];
  if (kind === "opening_account_balances") {
    const rows = movingRows((diff as ImportDiff<"opening_account_balances">).rows);
    for (const part of chunk(rows)) {
      const inserted = await tx
        .insert(accountMovements)
        .values(part.map((row) => ({ customerId: row.customerId!, amount: row.delta, documentId: null })))
        .returning({ id: accountMovements.id });
      movementIds.push(...inserted.map((movement) => movement.id));
    }
  } else if (kind === "opening_stock") {
    const rows = movingRows((diff as ImportDiff<"opening_stock">).rows);
    for (const part of chunk(rows)) {
      const inserted = await tx
        .insert(stockMovements)
        .values(
          part.map((row) => ({
            articleId: row.articleId!,
            quantity: row.delta,
            documentId: null,
            reason: "opening" as const,
          })),
        )
        .returning({ id: stockMovements.id });
      movementIds.push(...inserted.map((movement) => movement.id));
    }
  } else if (kind === "opening_stockpile") {
    const rows = movingRows((diff as ImportDiff<"opening_stockpile">).rows);
    for (const part of chunk(rows)) {
      const inserted = await tx
        .insert(stockpileMovements)
        .values(
          part.map((row) => ({
            customerId: row.customerId!,
            articleId: row.articleId!,
            quantity: row.delta,
            documentId: null,
          })),
        )
        .returning({ id: stockpileMovements.id });
      movementIds.push(...inserted.map((movement) => movement.id));
    }
  }
  return { historyRows: 0, movements: movementIds.length, priceListImportId: null, movementIds };
}

/** Movement table each opening balance kind writes, as recorded in the audit row. */
const MOVEMENT_TABLE: Partial<Record<ImportKind, string>> = {
  opening_account_balances: "account_movements",
  opening_stock: "stock_movements",
  opening_stockpile: "stockpile_movements",
};

/** "Key (lower(code))=(cem001) already exists." -> "cem001". */
function conflictingValue(error: unknown): string | null {
  let current = error;
  for (let depth = 0; current instanceof Error && depth < 5; depth += 1) {
    const { detail } = current as { detail?: unknown };
    if (typeof detail === "string") {
      const match = /\)=\((.*)\) already exists/.exec(detail);
      if (match?.[1] !== undefined) return match[1];
    }
    current = current.cause;
  }
  return null;
}

/**
 * Known unique violations of an import's writes become domain errors with a message for the
 * user instead of a raw server error. Today only the article code: another user can create an
 * article with a code of the file between the recomputed diff and the insert (inserts are not
 * stopped by the import's row locks). Anything else is returned as is.
 */
export function translateImportWriteError(error: unknown, fallbackCodes: readonly string[] = []): unknown {
  if (isUniqueViolation(error, ARTICLE_CODE_UNIQUE_CONSTRAINT)) {
    return new DomainError("article_code_taken", {
      code: conflictingValue(error) ?? fallbackCodes.slice(0, 5).join(", "),
    });
  }
  return error;
}

/**
 * Confirms an import. Everything happens in ONE transaction: the file is parsed again, the
 * rows the kind reads are locked, normalize + diff are recomputed from the database, and the
 * fingerprint must match the confirmed preview (`import_preview_stale` otherwise: data changed,
 * or the same preview was already applied). Rows with errors are skipped unless
 * `abortOnErrors` (then `import_has_errors` and nothing is written). Unmatched rows of a
 * supplier list are ignored. Always writes one audit row for the import (and, for a supplier
 * list, one `price_list_imports` row), even when no row changes (DECISIONES 47).
 */
export async function applyImport<K extends ImportKind>(
  db: Db,
  request: ImportRequest<K>,
  actor: Actor,
  options: ApplyImportOptions,
): Promise<ImportApplyResult> {
  // Parsing is pure and can take seconds on a big file: it runs before the locks are taken.
  const { sheet } = await readSheet(request.file, request.sheet);

  return db.transaction(async (tx) => {
    await lockForImport(tx, request.kind);
    const computed = await computeImport(tx, request, sheet);
    if (computed.fingerprint !== options.fingerprint) throw new DomainError("import_preview_stale");

    const [pending] = computed.needsDecimalSeparator;
    if (pending !== undefined) {
      const spec = importFields(request.kind).find((field) => field.key === pending);
      throw new DomainError("import_decimal_separator_required", {
        field: spec === undefined ? pending : t(spec.labelKey),
      });
    }
    const diff = computed.diff as ImportDiff;
    if (options.abortOnErrors === true && diff.summary.error > 0) {
      throw new DomainError("import_has_errors", { count: diff.summary.error });
    }

    let stats: WriteStats;
    try {
      switch (request.kind) {
        case "articles":
          stats = await writeArticles(tx, diff as ImportDiff<"articles">, actor);
          break;
        case "supplier_price_list":
          stats = await writeSupplierPriceList(
            tx,
            diff as ImportDiff<"supplier_price_list">,
            request.options.supplierId!,
            request.file.name,
            actor,
          );
          break;
        case "customers":
          stats = await writeCustomers(tx, diff as ImportDiff<"customers">, actor);
          break;
        default:
          stats = await writeOpening(tx, diff, request.kind);
      }
    } catch (error) {
      // Rethrowing rolls the transaction back; known conflicts get a message for the user.
      const newCodes =
        request.kind === "articles"
          ? (diff as ImportDiff<"articles">).rows.flatMap((row) =>
              row.status === "new" && row.after !== null ? [row.after.code] : [],
            )
          : [];
      throw translateImportWriteError(error, newCodes);
    }

    const { missingFromFile, ...summary } = diff.summary;
    const result: ImportApplyResult = {
      kind: request.kind,
      summary,
      applied: summary.new + summary.changed,
      skipped: summary.error,
      historyRows: stats.historyRows,
      movements: stats.movements,
      priceListImportId: stats.priceListImportId,
      supplierId: request.kind === "supplier_price_list" ? (request.options.supplierId ?? null) : null,
    };
    await writeAudit(tx, actor, {
      entity: IMPORT_AUDIT_ENTITY,
      // The import has no row of its own except a supplier list's `price_list_imports`.
      entityId: stats.priceListImportId ?? 0,
      action: IMPORT_AUDIT_ACTION,
      data: {
        kind: request.kind,
        fileName: request.file.name,
        sheet: sheet.name,
        supplierId: result.supplierId,
        total: summary.total,
        new: summary.new,
        changed: summary.changed,
        unchanged: summary.unchanged,
        error: summary.error,
        unmatched: summary.unmatched,
        skippedRows: computed.skippedRows,
        missingFromFile: missingFromFile.length,
        newCategories: summary.newCategories,
        newSuppliers: summary.newSuppliers,
        historyRows: stats.historyRows,
        movements: stats.movements,
        ...(MOVEMENT_TABLE[request.kind] === undefined
          ? {}
          : {
              movementTable: MOVEMENT_TABLE[request.kind],
              movementIds: stats.movementIds ?? [],
              withOperations: summary.withOperations,
              replaceBalancesWithOperations: request.options.replaceBalancesWithOperations === true,
            }),
        ...(summary.similarNames.length > 0 ? { similarNames: summary.similarNames } : {}),
      },
    });
    return result;
  });
}

// ---------------------------------------------------------------------------
// History
// ---------------------------------------------------------------------------

export interface ImportHistoryEntry {
  /** "audit:<id>" or "price_list:<id>". */
  key: string;
  date: Date;
  userName: string | null;
  kind: ImportKind;
  fileName: string;
  /** Supplier price lists. */
  supplierName: string | null;
  total: number;
  /** Null for supplier lists loaded before the importer (seed): only the row count is known. */
  counts: { new: number; changed: number; unchanged: number; error: number; unmatched: number } | null;
}

const KIND_SET = new Set<string>(IMPORT_KINDS);

function auditData(data: unknown) {
  const value = (data ?? {}) as Record<string, unknown>;
  const number = (key: string) => (typeof value[key] === "number" ? (value[key] as number) : 0);
  return {
    kind: typeof value.kind === "string" && KIND_SET.has(value.kind) ? (value.kind as ImportKind) : null,
    fileName: typeof value.fileName === "string" ? value.fileName : "",
    total: number("total"),
    counts: {
      new: number("new"),
      changed: number("changed"),
      unchanged: number("unchanged"),
      error: number("error"),
      unmatched: number("unmatched"),
    },
  };
}

const isImportAudit = and(
  eq(auditLog.entity, IMPORT_AUDIT_ENTITY),
  eq(auditLog.action, IMPORT_AUDIT_ACTION),
);

/**
 * Past imports, newest first: every import confirmed in the importer (its audit row) plus the
 * supplier lists recorded in `price_list_imports` without one (the ones the seed loads).
 */
export async function listImportHistory(db: Db, limit = 50): Promise<ImportHistoryEntry[]> {
  const [auditRows, listRows] = await Promise.all([
    db
      .select({
        id: auditLog.id,
        date: auditLog.createdAt,
        userName: users.name,
        data: auditLog.data,
        supplierName: suppliers.legalName,
      })
      .from(auditLog)
      .leftJoin(users, eq(users.id, auditLog.userId))
      // Only a supplier list's audit row points at a `price_list_imports` row (the rest use 0).
      .leftJoin(priceListImports, eq(priceListImports.id, auditLog.entityId))
      .leftJoin(suppliers, eq(suppliers.id, priceListImports.supplierId))
      .where(isImportAudit)
      .orderBy(desc(auditLog.createdAt), desc(auditLog.id))
      .limit(limit),
    db
      .select({
        id: priceListImports.id,
        date: priceListImports.appliedAt,
        userName: users.name,
        fileName: priceListImports.fileName,
        rowCount: priceListImports.rowCount,
        supplierName: suppliers.legalName,
      })
      .from(priceListImports)
      .innerJoin(users, eq(users.id, priceListImports.userId))
      .innerJoin(suppliers, eq(suppliers.id, priceListImports.supplierId))
      .where(
        sql`not exists (select 1 from ${auditLog} where ${isImportAudit} and ${auditLog.entityId} = ${priceListImports.id})`,
      )
      .orderBy(desc(priceListImports.appliedAt), desc(priceListImports.id))
      .limit(limit),
  ]);

  const entries: ImportHistoryEntry[] = [];
  for (const row of auditRows) {
    const data = auditData(row.data);
    if (data.kind === null) continue;
    entries.push({
      key: `audit:${row.id}`,
      date: row.date,
      userName: row.userName,
      kind: data.kind,
      fileName: data.fileName,
      supplierName: data.kind === "supplier_price_list" ? row.supplierName : null,
      total: data.total,
      counts: data.counts,
    });
  }
  for (const row of listRows) {
    entries.push({
      key: `price_list:${row.id}`,
      date: row.date,
      userName: row.userName,
      kind: "supplier_price_list",
      fileName: row.fileName,
      supplierName: row.supplierName,
      total: row.rowCount,
      counts: null,
    });
  }
  return entries
    .sort((a, b) => b.date.getTime() - a.date.getTime() || b.key.localeCompare(a.key))
    .slice(0, limit);
}
