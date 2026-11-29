import {
  type Decimal,
  ZERO,
  subtract,
  toDecimal,
  toMoneyString,
  toQuantityString,
} from "../money";
import { vatConditionRequiresCuit } from "../customer";
import { normalizeVatRate, roundUnitPrice } from "../totals";
import type { CustomerDocType, VatCondition, VatRate } from "../types";
import { type NameLookup, type NamedEntity, NameIndex } from "./names";
import { codeKey, normalizeText } from "./text";
import type {
  ImportKind,
  ImportMessageParams,
  ImportRowError,
  ImportRowErrorCode,
  ImportRowWarning,
  ImportRowWarningCode,
  NormalizedRow,
  SupplierPriceImportRecord,
  UnitCode,
} from "./types";

/**
 * Compares the normalized rows of a file with what the database already has. Pure: the
 * caller loads the existing data and passes it in as plain objects (numerics as the strings
 * Postgres returns), and later applies the result in one transaction.
 *
 * Importing the same file twice yields every row `unchanged` the second time.
 */

// ---------------------------------------------------------------------------
// Existing data (input)
// ---------------------------------------------------------------------------

export interface ExistingArticle {
  id: number;
  code: string;
  description: string;
  categoryId: number | null;
  /** Category name. */
  category: string | null;
  /** Unit code (`units.code`). */
  unit: string;
  supplierId: number | null;
  /** Supplier legal name. */
  supplier: string | null;
  supplierCode: string | null;
  vatRate: string;
  /** Cost without VAT. */
  cost: string;
}

export interface ExistingCustomer {
  id: number;
  legalName: string;
  docType: CustomerDocType | null;
  docNumber: string | null;
  vatCondition: VatCondition;
  address: string | null;
  phone: string | null;
  email: string | null;
  priceListId: number | null;
  /** Price list name; null = the default list. */
  priceList: string | null;
}

export interface ImportExistingByKind {
  articles: {
    articles: readonly ExistingArticle[];
    /**
     * Every category and supplier (supplier legal name as `name`): the file's names resolve to
     * these ids, and the ones not found are created.
     */
    categories: readonly NamedEntity[];
    suppliers: readonly NamedEntity[];
  };
  supplier_price_list: {
    /** The supplier chosen in the UI. */
    supplierId: number;
    /** Every article (not only the supplier's: a row may match by our code). */
    articles: readonly Pick<
      ExistingArticle,
      "id" | "code" | "description" | "supplierId" | "supplier" | "supplierCode" | "vatRate" | "cost"
    >[];
  };
  customers: {
    customers: readonly ExistingCustomer[];
    priceLists: readonly NamedEntity[];
  };
  /**
   * Opening balances: `hasOperations` = the balance has movements other than opening ones
   * (account: with a document; stock: reason other than `opening`). Replacing such a balance
   * would silently undo real operations (DECISIONES 47).
   */
  opening_account_balances: {
    /** `balance` from the `account_balances` view. */
    customers: readonly {
      id: number;
      docNumber: string | null;
      balance: string;
      hasOperations: boolean;
    }[];
  };
  opening_stock: {
    /** `stock` from the `current_stock` view. */
    articles: readonly { id: number; code: string; stock: string; hasOperations: boolean }[];
  };
  opening_stockpile: {
    customers: readonly { id: number; docNumber: string | null }[];
    articles: readonly { id: number; code: string }[];
    /** Rows of the `pending_stockpile` view. A missing pair counts as 0. */
    pending: readonly { customerId: number; articleId: number; quantity: string }[];
    /** Customer-article pairs with stockpile movements that have a document. */
    withOperations: readonly { customerId: number; articleId: number }[];
  };
}

export interface ComputeDiffOptions {
  /**
   * Opening balances: apply the delta even when the balance already has operations (a warning
   * instead of the `has_operations` error). Off by default.
   */
  replaceBalancesWithOperations?: boolean;
}

// ---------------------------------------------------------------------------
// Result (output)
// ---------------------------------------------------------------------------

/**
 * `unmatched` only happens in supplier price lists: a row whose codes are not of any article
 * of ours. It is not an error (suppliers list far more than a shop sells) and it is ignored.
 */
export type DiffStatus = "new" | "changed" | "unchanged" | "error" | "unmatched";

export interface FieldChange {
  /** Field key of the kind ("cost", "vat_rate", "legal_name"...). */
  field: string;
  old: string | null;
  new: string | null;
}

interface DiffRowBase {
  rowNumber: number;
  status: DiffStatus;
  errors: ImportRowError[];
  warnings: ImportRowWarning[];
  /** Only for `changed` rows. */
  changes: FieldChange[];
}

/**
 * The article as it has to end up: what the file says over what exists, or over the defaults.
 * `categoryId` / `supplierId` are the ids to write; null with a non-null name = one the import
 * creates (it is in `summary.newCategories` / `newSuppliers`).
 */
export interface ResolvedArticle {
  code: string;
  description: string;
  categoryId: number | null;
  category: string | null;
  unit: string;
  supplierId: number | null;
  supplier: string | null;
  supplierCode: string | null;
  vatRate: VatRate;
  /** Without VAT, 2 decimals. */
  cost: string;
}

export interface ArticleDiffRow extends DiffRowBase {
  /** Null for a new article or an error. */
  articleId: number | null;
  /** Null for an error. */
  after: ResolvedArticle | null;
  /** Percentage change of the cost when it changes ("12.50"); null if the old cost is 0. */
  costChangePct: string | null;
}

export interface SupplierPriceDiffRow extends DiffRowBase {
  record: SupplierPriceImportRecord | null;
  articleId: number | null;
  articleCode: string | null;
  articleDescription: string | null;
  matchedBy: "supplier_code" | "code" | null;
  /** Current cost of the matched article. */
  oldCost: string | null;
  /** Cost to store: without VAT, 2 decimals. */
  newCost: string | null;
  /** ((new - old) / old) x 100, 2 decimals; null when unchanged, unmatched or old cost is 0. */
  costChangePct: string | null;
}

export interface ResolvedCustomer {
  legalName: string;
  docType: CustomerDocType | null;
  docNumber: string | null;
  vatCondition: VatCondition;
  address: string | null;
  phone: string | null;
  email: string | null;
  /** Id of an existing price list; null = the default list. */
  priceListId: number | null;
  priceList: string | null;
}

export interface CustomerDiffRow extends DiffRowBase {
  customerId: number | null;
  after: ResolvedCustomer | null;
}

/**
 * Opening balances: the file states the balance to end up with (`target`). The movement to
 * insert is `delta` = target - current, so the balance stays a sum of movements and a second
 * import of the same file inserts nothing. `new` = there was nothing (current is 0).
 *
 * The file states the FINAL balance and replaces the current one: it is meant for the initial
 * load. A row whose balance already has operations and would move is an error
 * (`has_operations`) unless `replaceBalancesWithOperations` is on.
 */
interface OpeningDiffRowBase extends DiffRowBase {
  current: string | null;
  target: string | null;
  delta: string | null;
  /** The balance has operations and the row would move it (error, or warning with override). */
  replacesOperations: boolean;
}

export interface OpeningAccountBalanceDiffRow extends OpeningDiffRowBase {
  customerId: number | null;
}

export interface OpeningStockDiffRow extends OpeningDiffRowBase {
  articleId: number | null;
}

export interface OpeningStockpileDiffRow extends OpeningDiffRowBase {
  customerId: number | null;
  articleId: number | null;
}

export interface ImportDiffRowByKind {
  articles: ArticleDiffRow;
  supplier_price_list: SupplierPriceDiffRow;
  customers: CustomerDiffRow;
  opening_account_balances: OpeningAccountBalanceDiffRow;
  opening_stock: OpeningStockDiffRow;
  opening_stockpile: OpeningStockpileDiffRow;
}

export interface MissingArticle {
  articleId: number;
  code: string;
  description: string;
  supplierCode: string | null;
}

export interface DiffSummary {
  total: number;
  new: number;
  changed: number;
  unchanged: number;
  error: number;
  /** Supplier price lists: rows that are not of any article of ours. */
  unmatched: number;
  /** Rows with at least one warning. */
  withWarnings: number;
  /** Mean of `costChangePct` over the rows whose cost changes ("8.75"); null if there is none. */
  averageCostChangePct: string | null;
  /**
   * Supplier price lists, informative only: articles of the chosen supplier that the file
   * does not bring (discontinued, or the code changed). Nothing is done to them.
   */
  missingFromFile: MissingArticle[];
  /** Articles: categories and suppliers named in the file that do not exist yet. */
  newCategories: string[];
  newSuppliers: string[];
  /** Articles: names to create that look like existing ones (`similar_name_exists`). */
  similarNames: SimilarName[];
  /** Opening balances: rows whose balance already has operations and would move. */
  withOperations: number;
}

export interface SimilarName {
  field: "category" | "supplier";
  /** The name the import would create. */
  name: string;
  /** Existing names it looks like. */
  existing: string[];
}

export interface ImportDiff<K extends ImportKind = ImportKind> {
  kind: K;
  rows: ImportDiffRowByKind[K][];
  summary: DiffSummary;
}

/** What a new article gets for the columns the file does not bring. */
export const NEW_ARTICLE_DEFAULTS = {
  unit: "u",
  vatRate: "21",
  cost: "0.00",
} as const satisfies { unit: UnitCode; vatRate: VatRate; cost: string };

/** A new customer without VAT condition and without CUIT is a final consumer. */
export const NEW_CUSTOMER_DEFAULT_VAT_CONDITION: VatCondition = "final_consumer";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function rowError(
  code: ImportRowErrorCode,
  field: string | null,
  params: ImportMessageParams = {},
): ImportRowError {
  return { code, field, params };
}

function base(
  row: NormalizedRow,
  status: DiffStatus,
  extra: { errors?: ImportRowError[]; changes?: FieldChange[]; warnings?: ImportRowWarning[] } = {},
): DiffRowBase {
  return {
    rowNumber: row.rowNumber,
    status,
    errors: extra.errors ?? (row.ok ? [] : row.errors),
    warnings: [...(row.ok ? row.warnings : []), ...(extra.warnings ?? [])],
    changes: extra.changes ?? [],
  };
}

function rowWarning(
  code: ImportRowWarningCode,
  field: string | null,
  params: ImportMessageParams = {},
): ImportRowWarning {
  return { code, field, params };
}

/** Error of a code that more than one existing article has (they differ only in case). */
function ambiguousArticle(field: string, articles: readonly { code: string }[]): ImportRowError {
  return rowError("ambiguous_article", field, {
    codes: articles.map((article) => article.code).join(", "),
  });
}

/** Articles by `codeKey` of their code: a lookup returns every article with that code. */
function byArticleCode<T extends { code: string }>(articles: readonly T[]): Map<string, T[]> {
  return groupBy(articles, (article) => codeKey(article.code));
}

function pushChange(
  changes: FieldChange[],
  field: string,
  oldValue: string | null,
  newValue: string | null,
): void {
  if (oldValue !== newValue) changes.push({ field, old: oldValue, new: newValue });
}

/** Cost without VAT, rounded to the 2 decimals the column stores. */
function netCost(cost: string, includesVat: boolean, vatRate: VatRate): string {
  if (!includesVat) return roundUnitPrice(cost);
  return roundUnitPrice(toDecimal(cost).dividedBy(toDecimal(vatRate).dividedBy(100).plus(1)));
}

function percentageChange(oldValue: string, newValue: string): Decimal | null {
  const before = toDecimal(oldValue);
  if (before.isZero()) return null;
  return subtract(newValue, before).dividedBy(before).times(100);
}

class CostChanges {
  private total: Decimal = ZERO;
  private count = 0;

  /** Returns the percentage as stored in the row. */
  add(oldCost: string, newCost: string): string | null {
    const pct = percentageChange(oldCost, newCost);
    if (pct === null) return null;
    const rounded = toMoneyString(pct);
    this.total = this.total.plus(rounded);
    this.count += 1;
    return rounded;
  }

  average(): string | null {
    return this.count === 0 ? null : toMoneyString(this.total.dividedBy(this.count));
  }
}

/** What a row's category / supplier / price list resolves to. */
interface ResolvedRef {
  id: number | null;
  name: string;
  isNew: boolean;
}

const AMBIGUOUS_CODE = {
  category: "ambiguous_category",
  supplier: "ambiguous_supplier",
  price_list: "ambiguous_price_list",
} as const satisfies Record<string, ImportRowErrorCode>;

/** A lookup as the row uses it: the reference, or the row error of an ambiguous name. */
function refOf(
  lookup: NameLookup,
  field: keyof typeof AMBIGUOUS_CODE,
  value: string,
): { ref: ResolvedRef; error?: undefined } | { ref?: undefined; error: ImportRowError } {
  switch (lookup.status) {
    case "found":
      return { ref: { id: lookup.id, name: lookup.name, isNew: false } };
    case "new":
      return { ref: { id: null, name: lookup.name, isNew: true } };
    case "ambiguous":
      return {
        error: rowError(AMBIGUOUS_CODE[field], field, { value, names: lookup.names.join(", ") }),
      };
  }
}

/** Index by a key that may repeat: `get` tells apart "none", "one" and "several". */
function groupBy<T>(items: readonly T[], keyOf: (item: T) => string | null): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const key = keyOf(item);
    if (key === null || key === "") continue;
    groups.set(key, [...(groups.get(key) ?? []), item]);
  }
  return groups;
}

function summarize(
  rows: readonly DiffRowBase[],
  extra: Partial<DiffSummary> = {},
): DiffSummary {
  const count = (status: DiffStatus) => rows.filter((row) => row.status === status).length;
  return {
    total: rows.length,
    new: count("new"),
    changed: count("changed"),
    unchanged: count("unchanged"),
    error: count("error"),
    unmatched: count("unmatched"),
    withWarnings: rows.filter((row) => row.warnings.length > 0).length,
    averageCostChangePct: null,
    missingFromFile: [],
    newCategories: [],
    newSuppliers: [],
    similarNames: [],
    withOperations: 0,
    ...extra,
  };
}

// ---------------------------------------------------------------------------
// Articles
// ---------------------------------------------------------------------------

function diffArticles(
  rows: readonly NormalizedRow<"articles">[],
  existing: ImportExistingByKind["articles"],
): ImportDiff<"articles"> {
  const byCode = byArticleCode(existing.articles);
  const categories = new NameIndex(existing.categories);
  const suppliers = new NameIndex(existing.suppliers);
  const costChanges = new CostChanges();

  const result = rows.map((row): ArticleDiffRow => {
    if (!row.ok) return { ...base(row, "error"), articleId: null, after: null, costChangePct: null };
    const { record } = row;
    // Codes compare without case: "cem001" in the file is the existing "CEM001".
    const matches = byCode.get(codeKey(record.code)) ?? [];
    if (matches.length > 1) {
      const errors = [ambiguousArticle("code", matches)];
      return { ...base(row, "error", { errors }), articleId: null, after: null, costChangePct: null };
    }
    const current = matches[0];

    // Ambiguous names first: a row in error must not register a category or supplier to create.
    const errors: ImportRowError[] = [];
    const references = [
      { index: categories, field: "category", value: record.category },
      { index: suppliers, field: "supplier", value: record.supplier },
    ] as const;
    for (const { index, field, value } of references) {
      const found = value === null ? null : index.find(value);
      if (value !== null && found?.status === "ambiguous") {
        errors.push(refOf(found, field, value).error!);
      }
    }
    if (errors.length > 0) {
      return { ...base(row, "error", { errors }), articleId: null, after: null, costChangePct: null };
    }
    const warnings: ImportRowWarning[] = [];
    const [category, supplier] = references.map(({ index, field, value }): ResolvedRef | null => {
      if (value === null) return null;
      const { ref } = refOf(index.resolve(value), field, value);
      const similar = ref!.isNew ? index.similarTo(ref!.name) : [];
      if (similar.length > 0) {
        warnings.push(
          rowWarning("similar_name_exists", field, { name: ref!.name, existing: similar.join(", ") }),
        );
      }
      return ref!;
    }) as [ResolvedRef | null, ResolvedRef | null];
    const vatRate =
      record.vatRate ??
      (current ? normalizeVatRate(current.vatRate) : NEW_ARTICLE_DEFAULTS.vatRate);
    const cost =
      record.cost === null ? null : netCost(record.cost, record.costIncludesVat, vatRate);

    if (current === undefined) {
      const after: ResolvedArticle = {
        code: record.code,
        description: record.description,
        categoryId: category?.id ?? null,
        category: category?.name ?? null,
        unit: record.unit ?? NEW_ARTICLE_DEFAULTS.unit,
        supplierId: supplier?.id ?? null,
        supplier: supplier?.name ?? null,
        supplierCode: record.supplierCode,
        vatRate,
        cost: cost ?? NEW_ARTICLE_DEFAULTS.cost,
      };
      return { ...base(row, "new", { warnings }), articleId: null, after, costChangePct: null };
    }

    const currentVatRate = normalizeVatRate(current.vatRate);
    const currentCost = toMoneyString(current.cost);
    // The same supplier code written in another case is not a change.
    const sameSupplierCode =
      record.supplierCode !== null &&
      current.supplierCode !== null &&
      codeKey(record.supplierCode) === codeKey(current.supplierCode);
    const after: ResolvedArticle = {
      code: current.code,
      description: record.description,
      categoryId: category === null ? current.categoryId : category.id,
      category: category === null ? current.category : category.name,
      unit: record.unit ?? current.unit,
      supplierId: supplier === null ? current.supplierId : supplier.id,
      supplier: supplier === null ? current.supplier : supplier.name,
      supplierCode: sameSupplierCode
        ? current.supplierCode
        : (record.supplierCode ?? current.supplierCode),
      vatRate,
      cost: cost ?? currentCost,
    };

    const changes: FieldChange[] = [];
    pushChange(changes, "description", current.description, after.description);
    // Category and supplier change when the id does (or a new one is created), never by name.
    if (category !== null && (category.isNew || category.id !== current.categoryId)) {
      changes.push({ field: "category", old: current.category, new: after.category });
    }
    pushChange(changes, "unit", current.unit, after.unit);
    if (supplier !== null && (supplier.isNew || supplier.id !== current.supplierId)) {
      changes.push({ field: "supplier", old: current.supplier, new: after.supplier });
    }
    pushChange(changes, "supplier_code", current.supplierCode, after.supplierCode);
    pushChange(changes, "vat_rate", currentVatRate, after.vatRate);
    pushChange(changes, "cost", currentCost, after.cost);

    const costChangePct =
      currentCost === after.cost ? null : costChanges.add(currentCost, after.cost);
    return {
      ...base(row, changes.length > 0 ? "changed" : "unchanged", { changes, warnings }),
      articleId: current.id,
      after,
      costChangePct,
    };
  });

  const similarNames: SimilarName[] = [
    ...categories.added.map((name) => ({
      field: "category" as const,
      name,
      existing: categories.similarTo(name),
    })),
    ...suppliers.added.map((name) => ({
      field: "supplier" as const,
      name,
      existing: suppliers.similarTo(name),
    })),
  ].filter((entry) => entry.existing.length > 0);

  return {
    kind: "articles",
    rows: result,
    summary: summarize(result, {
      averageCostChangePct: costChanges.average(),
      newCategories: categories.added,
      newSuppliers: suppliers.added,
      similarNames,
    }),
  };
}

// ---------------------------------------------------------------------------
// Supplier price list
// ---------------------------------------------------------------------------

function diffSupplierPriceList(
  rows: readonly NormalizedRow<"supplier_price_list">[],
  existing: ImportExistingByKind["supplier_price_list"],
): ImportDiff<"supplier_price_list"> {
  const ofSupplier = existing.articles.filter(
    (article) => article.supplierId === existing.supplierId,
  );
  // Same rule as the duplicate check of `normalizeRows`: codes ignore case and spaces.
  const bySupplierCode = groupBy(ofSupplier, (article) =>
    article.supplierCode === null ? null : codeKey(article.supplierCode),
  );
  const byCode = byArticleCode(existing.articles);
  const rowByArticle = new Map<number, number>();
  const costChanges = new CostChanges();

  const empty = {
    record: null,
    articleId: null,
    articleCode: null,
    articleDescription: null,
    matchedBy: null,
    oldCost: null,
    newCost: null,
    costChangePct: null,
  } as const;

  const result = rows.map((row): SupplierPriceDiffRow => {
    if (!row.ok) return { ...base(row, "error"), ...empty };
    const { record } = row;

    // First the supplier's code within the chosen supplier, then our own code.
    let article: (typeof existing.articles)[number] | undefined;
    let matchedBy: SupplierPriceDiffRow["matchedBy"] = null;
    const warnings: ImportRowWarning[] = [];
    const bySupplier =
      record.supplierCode === null ? [] : (bySupplierCode.get(codeKey(record.supplierCode)) ?? []);
    if (bySupplier.length > 1) {
      const errors = [ambiguousArticle("supplier_code", bySupplier)];
      return { ...base(row, "error", { errors }), ...empty, record };
    }
    article = bySupplier[0];
    if (article !== undefined) matchedBy = "supplier_code";
    if (article === undefined && record.code !== null) {
      const byOurCode = byCode.get(codeKey(record.code)) ?? [];
      if (byOurCode.length > 1) {
        const errors = [ambiguousArticle("code", byOurCode)];
        return { ...base(row, "error", { errors }), ...empty, record };
      }
      article = byOurCode[0];
      if (article !== undefined) {
        matchedBy = "code";
        if (article.supplierId !== null && article.supplierId !== existing.supplierId) {
          warnings.push(
            rowWarning("article_of_other_supplier", "code", {
              code: article.code,
              supplier: article.supplier ?? "",
            }),
          );
        }
      }
    }
    if (article === undefined) return { ...base(row, "unmatched"), ...empty, record };

    const matched = {
      record,
      articleId: article.id,
      articleCode: article.code,
      articleDescription: article.description,
      matchedBy,
    };
    const oldCost = toMoneyString(article.cost);

    const firstRow = rowByArticle.get(article.id);
    if (firstRow !== undefined) {
      const errors = [rowError("duplicate_in_file", null, { row: firstRow })];
      return {
        ...base(row, "error", { errors }),
        ...matched,
        oldCost,
        newCost: null,
        costChangePct: null,
      };
    }
    rowByArticle.set(article.id, row.rowNumber);

    const newCost = netCost(record.cost, record.costIncludesVat, normalizeVatRate(article.vatRate));
    if (newCost === oldCost) {
      return {
        ...base(row, "unchanged", { warnings }),
        ...matched,
        oldCost,
        newCost,
        costChangePct: null,
      };
    }
    return {
      ...base(row, "changed", {
        changes: [{ field: "cost", old: oldCost, new: newCost }],
        warnings,
      }),
      ...matched,
      oldCost,
      newCost,
      costChangePct: costChanges.add(oldCost, newCost),
    };
  });

  const missingFromFile = ofSupplier
    .filter((article) => !rowByArticle.has(article.id))
    .map((article) => ({
      articleId: article.id,
      code: article.code,
      description: article.description,
      supplierCode: article.supplierCode,
    }));

  return {
    kind: "supplier_price_list",
    rows: result,
    summary: summarize(result, {
      averageCostChangePct: costChanges.average(),
      missingFromFile,
    }),
  };
}

// ---------------------------------------------------------------------------
// Customers
// ---------------------------------------------------------------------------

function diffCustomers(
  rows: readonly NormalizedRow<"customers">[],
  existing: ImportExistingByKind["customers"],
): ImportDiff<"customers"> {
  const byDoc = groupBy(existing.customers, (customer) => customer.docNumber);
  const byName = groupBy(existing.customers, (customer) => normalizeText(customer.legalName));
  const withoutDocByName = groupBy(
    existing.customers.filter((customer) => customer.docNumber === null),
    (customer) => normalizeText(customer.legalName),
  );
  const priceLists = new NameIndex(existing.priceLists);

  const result = rows.map((row): CustomerDiffRow => {
    const failed = (errors?: ImportRowError[]): CustomerDiffRow => ({
      ...base(row, "error", errors ? { errors } : {}),
      customerId: null,
      after: null,
    });
    if (!row.ok) return failed();
    const { record } = row;

    // By document; a customer without document can only be recognized by its name.
    const candidates =
      record.docNumber !== null
        ? (byDoc.get(record.docNumber) ?? [])
        : (byName.get(normalizeText(record.legalName)) ?? []);
    if (candidates.length > 1) {
      return failed([rowError("ambiguous_customer", record.docNumber ? "doc_number" : "legal_name")]);
    }
    const current = candidates[0];

    // A customer loaded by name only may be this same one: warn, never merge.
    const warnings: ImportRowWarning[] = [];
    if (record.docNumber !== null) {
      const sameName = withoutDocByName.get(normalizeText(record.legalName)) ?? [];
      const [other] = sameName.filter((customer) => customer.id !== current?.id);
      if (other !== undefined) {
        warnings.push(rowWarning("possible_duplicate_customer", "legal_name", { name: other.legalName }));
      }
    }

    let priceList: ResolvedRef | null = null;
    if (record.priceList !== null) {
      const found = priceLists.find(record.priceList);
      if (found === null) {
        return failed([rowError("price_list_not_found", "price_list", { value: record.priceList })]);
      }
      const resolved = refOf(found, "price_list", record.priceList);
      if (resolved.error) return failed([resolved.error]);
      priceList = resolved.ref;
    }

    // Same rule the customer form applies: every condition but final consumer needs a CUIT.
    const lacksCuit = (after: ResolvedCustomer) =>
      vatConditionRequiresCuit(after.vatCondition) && after.docType !== "cuit";

    if (current === undefined) {
      if (record.vatCondition === null && record.docType === "cuit") {
        return failed([rowError("vat_condition_required", "vat_condition")]);
      }
      const after: ResolvedCustomer = {
        legalName: record.legalName,
        docType: record.docType,
        docNumber: record.docNumber,
        vatCondition: record.vatCondition ?? NEW_CUSTOMER_DEFAULT_VAT_CONDITION,
        address: record.address,
        phone: record.phone,
        email: record.email,
        priceListId: priceList?.id ?? null,
        priceList: priceList?.name ?? null,
      };
      if (lacksCuit(after)) return failed([rowError("cuit_required", "doc_number")]);
      return { ...base(row, "new", { warnings }), customerId: null, after };
    }

    const after: ResolvedCustomer = {
      legalName: record.legalName,
      docType: record.docType ?? current.docType,
      docNumber: record.docNumber ?? current.docNumber,
      vatCondition: record.vatCondition ?? current.vatCondition,
      address: record.address ?? current.address,
      phone: record.phone ?? current.phone,
      email: record.email ?? current.email,
      priceListId: priceList === null ? current.priceListId : priceList.id,
      priceList: priceList === null ? current.priceList : priceList.name,
    };
    if (lacksCuit(after)) return failed([rowError("cuit_required", "doc_number")]);
    const changes: FieldChange[] = [];
    pushChange(changes, "legal_name", current.legalName, after.legalName);
    pushChange(changes, "doc_type", current.docType, after.docType);
    pushChange(changes, "doc_number", current.docNumber, after.docNumber);
    pushChange(changes, "vat_condition", current.vatCondition, after.vatCondition);
    pushChange(changes, "address", current.address, after.address);
    pushChange(changes, "phone", current.phone, after.phone);
    pushChange(changes, "email", current.email, after.email);
    if (after.priceListId !== current.priceListId) {
      changes.push({ field: "price_list", old: current.priceList, new: after.priceList });
    }

    return {
      ...base(row, changes.length > 0 ? "changed" : "unchanged", { changes, warnings }),
      customerId: current.id,
      after,
    };
  });

  return { kind: "customers", rows: result, summary: summarize(result) };
}

// ---------------------------------------------------------------------------
// Opening balances
// ---------------------------------------------------------------------------

function openingValues(
  row: NormalizedRow,
  current: string,
  target: string,
  format: (value: Decimal | string) => string,
  hasOperations: boolean,
  options: ComputeDiffOptions,
): OpeningDiffRowBase {
  const before = format(current);
  const delta = subtract(target, before);
  const values = { current: before, target: format(target), delta: format(delta) };
  if (delta.isZero()) return { ...base(row, "unchanged"), ...values, replacesOperations: false };
  const status: DiffStatus = toDecimal(before).isZero() ? "new" : "changed";
  if (!hasOperations) return { ...base(row, status), ...values, replacesOperations: false };
  // The file would silently undo invoices, payments or deliveries: only on explicit request.
  if (options.replaceBalancesWithOperations !== true) {
    const errors = [rowError("has_operations", null)];
    return { ...base(row, "error", { errors }), ...values, replacesOperations: true };
  }
  const warnings = [rowWarning("replaces_operations", null)];
  return { ...base(row, status, { warnings }), ...values, replacesOperations: true };
}

const OPENING_ERROR = { current: null, target: null, delta: null, replacesOperations: false } as const;

function openingSummary(rows: readonly OpeningDiffRowBase[]): DiffSummary {
  return summarize(rows, { withOperations: rows.filter((row) => row.replacesOperations).length });
}

function findCustomer<T extends { id: number; docNumber: string | null }>(
  byDoc: Map<string, T[]>,
  docNumber: string,
): { customer: T; error?: undefined } | { customer?: undefined; error: ImportRowError } {
  const candidates = byDoc.get(docNumber) ?? [];
  const [customer] = candidates;
  if (customer === undefined) return { error: rowError("customer_not_found", "doc_number") };
  if (candidates.length > 1) return { error: rowError("ambiguous_customer", "doc_number") };
  return { customer };
}

/** The article of an opening balance row, by code without case. */
function findArticle<T extends { code: string }>(
  byCode: Map<string, T[]>,
  code: string,
): { article: T; error?: undefined } | { article?: undefined; error: ImportRowError } {
  const candidates = byCode.get(codeKey(code)) ?? [];
  const [article] = candidates;
  if (article === undefined) return { error: rowError("article_not_found", "code", { value: code }) };
  if (candidates.length > 1) return { error: ambiguousArticle("code", candidates) };
  return { article };
}

function diffOpeningAccountBalances(
  rows: readonly NormalizedRow<"opening_account_balances">[],
  existing: ImportExistingByKind["opening_account_balances"],
  options: ComputeDiffOptions,
): ImportDiff<"opening_account_balances"> {
  const byDoc = groupBy(existing.customers, (customer) => customer.docNumber);

  const result = rows.map((row): OpeningAccountBalanceDiffRow => {
    if (!row.ok) return { ...base(row, "error"), ...OPENING_ERROR, customerId: null };
    const found = findCustomer(byDoc, row.record.docNumber);
    if (found.error) {
      return { ...base(row, "error", { errors: [found.error] }), ...OPENING_ERROR, customerId: null };
    }
    const { customer } = found;
    return {
      ...openingValues(
        row,
        customer.balance,
        row.record.amount,
        toMoneyString,
        customer.hasOperations,
        options,
      ),
      customerId: customer.id,
    };
  });

  return { kind: "opening_account_balances", rows: result, summary: openingSummary(result) };
}

function diffOpeningStock(
  rows: readonly NormalizedRow<"opening_stock">[],
  existing: ImportExistingByKind["opening_stock"],
  options: ComputeDiffOptions,
): ImportDiff<"opening_stock"> {
  const byCode = byArticleCode(existing.articles);

  const result = rows.map((row): OpeningStockDiffRow => {
    if (!row.ok) return { ...base(row, "error"), ...OPENING_ERROR, articleId: null };
    const found = findArticle(byCode, row.record.code);
    if (found.error) {
      return { ...base(row, "error", { errors: [found.error] }), ...OPENING_ERROR, articleId: null };
    }
    const { article } = found;
    return {
      ...openingValues(
        row,
        article.stock,
        row.record.quantity,
        toQuantityString,
        article.hasOperations,
        options,
      ),
      articleId: article.id,
    };
  });

  return { kind: "opening_stock", rows: result, summary: openingSummary(result) };
}

function diffOpeningStockpile(
  rows: readonly NormalizedRow<"opening_stockpile">[],
  existing: ImportExistingByKind["opening_stockpile"],
  options: ComputeDiffOptions,
): ImportDiff<"opening_stockpile"> {
  const byDoc = groupBy(existing.customers, (customer) => customer.docNumber);
  const byCode = byArticleCode(existing.articles);
  const pairKey = (customerId: number, articleId: number) => `${customerId}|${articleId}`;
  const pending = new Map(
    existing.pending.map((entry) => [pairKey(entry.customerId, entry.articleId), entry.quantity]),
  );
  const withOperations = new Set(
    existing.withOperations.map((entry) => pairKey(entry.customerId, entry.articleId)),
  );

  const result = rows.map((row): OpeningStockpileDiffRow => {
    const failed = (errors?: ImportRowError[]): OpeningStockpileDiffRow => ({
      ...base(row, "error", errors ? { errors } : {}),
      ...OPENING_ERROR,
      customerId: null,
      articleId: null,
    });
    if (!row.ok) return failed();

    const errors: ImportRowError[] = [];
    const found = findCustomer(byDoc, row.record.docNumber);
    if (found.error) errors.push(found.error);
    const { article, error } = findArticle(byCode, row.record.code);
    if (error) errors.push(error);
    if (found.customer === undefined || article === undefined) return failed(errors);

    const key = pairKey(found.customer.id, article.id);
    return {
      ...openingValues(
        row,
        pending.get(key) ?? "0",
        row.record.quantity,
        toQuantityString,
        withOperations.has(key),
        options,
      ),
      customerId: found.customer.id,
      articleId: article.id,
    };
  });

  return { kind: "opening_stockpile", rows: result, summary: openingSummary(result) };
}

// ---------------------------------------------------------------------------

/**
 * Classifies every normalized row against the existing data:
 * - `new`: does not exist yet (opening balances: there was no balance).
 * - `changed`: exists and some field differs; `changes` lists them (old -> new).
 * - `unchanged`: nothing to do.
 * - `error`: the row failed in `normalizeRows`, or it points at something that does not exist
 *   (article or customer of an opening balance, price list of a customer).
 * - `unmatched` (supplier price lists only): no article of ours has those codes.
 *
 * Supplier price lists match by the supplier's code among the articles of the chosen
 * supplier first, then by our article code; they only ever change the cost.
 *
 * Article and supplier codes are compared trimmed and without case (`codeKey`) everywhere;
 * a code that more than one existing article has is `ambiguous_article`.
 *
 * Category, supplier and price list names resolve to ids here (`names.ts`); a name more than
 * one record has is `ambiguous_category` / `ambiguous_supplier` / `ambiguous_price_list`.
 * Opening balances that already have operations are `has_operations` unless `options` says
 * to replace them.
 */
export function computeDiff<K extends ImportKind>(
  kind: K,
  rows: readonly NormalizedRow<K>[],
  existing: ImportExistingByKind[K],
  options?: ComputeDiffOptions,
): ImportDiff<K>;
export function computeDiff(
  kind: ImportKind,
  rows: readonly NormalizedRow[],
  existing: ImportExistingByKind[ImportKind],
  options: ComputeDiffOptions = {},
): ImportDiff {
  // The overload ties `rows` and `existing` to `kind`; here they are narrowed by hand.
  const as = <K extends ImportKind>() => ({
    rows: rows as readonly NormalizedRow<K>[],
    existing: existing as ImportExistingByKind[K],
  });
  switch (kind) {
    case "articles": {
      const input = as<"articles">();
      return diffArticles(input.rows, input.existing);
    }
    case "supplier_price_list": {
      const input = as<"supplier_price_list">();
      return diffSupplierPriceList(input.rows, input.existing);
    }
    case "customers": {
      const input = as<"customers">();
      return diffCustomers(input.rows, input.existing);
    }
    case "opening_account_balances": {
      const input = as<"opening_account_balances">();
      return diffOpeningAccountBalances(input.rows, input.existing, options);
    }
    case "opening_stock": {
      const input = as<"opening_stock">();
      return diffOpeningStock(input.rows, input.existing, options);
    }
    case "opening_stockpile": {
      const input = as<"opening_stockpile">();
      return diffOpeningStockpile(input.rows, input.existing, options);
    }
  }
}
