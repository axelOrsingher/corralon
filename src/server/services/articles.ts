import { and, asc, count, desc, eq, inArray, ne, or, sql, type SQL } from "drizzle-orm";

import { DomainError } from "@/domain/errors";
import { parseAmount, type PriceChange } from "@/domain/pricing";
import { normalizeName } from "@/domain/text";
import { normalizeVatRate } from "@/domain/totals";
import type { PriceHistorySource } from "@/domain/types";
import {
  articles,
  categories,
  currentStock,
  priceHistory,
  priceLists,
  suppliers,
  units,
  users,
} from "@/server/db/schema";
import { isUniqueViolation } from "@/server/db/errors";
import type { Db } from "@/server/db/types";

import { type Actor, diffFields, writeAudit } from "./audit";
import {
  assertSupplierExists,
  categoryWithDescendantIds,
  listPriceLists,
  type PriceListInfo,
} from "./catalog";
import { foldedContains, optionalText, searchTerms } from "./search";
import { applyArticleCost, getCurrentPrices } from "./pricing";

export const ARTICLES_PAGE_SIZE = 50;
const MAX_PAGE_SIZE = 200;

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

export interface ArticleListFilters {
  /** Free text: every word must appear in the code, the description or the supplier code. */
  search?: string;
  /** This category or any of its subcategories. */
  categoryId?: number | null;
  supplierId?: number | null;
  /** Inactive articles are left out unless this is true. */
  includeInactive?: boolean;
  /** 1-based. */
  page?: number;
  pageSize?: number;
}

export interface ArticleListPrice {
  priceListId: number;
  /** Current price without VAT; null when the article has no price in the list. */
  price: string | null;
}

export interface ArticleSummary {
  id: number;
  code: string;
  description: string;
  unitId: number;
  unitCode: string;
  unitName: string;
  categoryId: number | null;
  categoryName: string | null;
  supplierId: number | null;
  supplierName: string | null;
  supplierCode: string | null;
  /** Percent, as stored: "21.00". */
  vatRate: string;
  /** Without VAT. */
  cost: string;
  active: boolean;
  /** From the `current_stock` view (sum of stock movements). */
  stock: string;
  /** One entry per price list, in the order of `listPriceLists`. */
  prices: ArticleListPrice[];
}

export interface ArticleListResult {
  rows: ArticleSummary[];
  lists: PriceListInfo[];
  /** Articles matching the filters, over all pages. */
  total: number;
  page: number;
  pageSize: number;
  pageCount: number;
}

const summaryColumns = {
  id: articles.id,
  code: articles.code,
  description: articles.description,
  unitId: articles.unitId,
  unitCode: units.code,
  unitName: units.name,
  categoryId: articles.categoryId,
  categoryName: categories.name,
  supplierId: articles.supplierId,
  supplierName: suppliers.legalName,
  supplierCode: articles.supplierCode,
  vatRate: articles.vatRate,
  cost: articles.cost,
  active: articles.active,
};

function summaryQuery(db: Db) {
  return db
    .select(summaryColumns)
    .from(articles)
    .innerJoin(units, eq(units.id, articles.unitId))
    .leftJoin(categories, eq(categories.id, articles.categoryId))
    .leftJoin(suppliers, eq(suppliers.id, articles.supplierId));
}

type SummaryBase = Awaited<ReturnType<typeof summaryQuery>>[number];

/** Adds current stock and current prices to a page of articles (two queries for the page). */
async function withStockAndPrices(
  db: Db,
  rows: readonly SummaryBase[],
  lists: readonly PriceListInfo[],
): Promise<ArticleSummary[]> {
  const ids = rows.map((row) => row.id);
  if (ids.length === 0) return [];
  const [stockRows, priceMap] = await Promise.all([
    db.select().from(currentStock).where(inArray(currentStock.articleId, ids)),
    getCurrentPrices(db, ids),
  ]);
  const stock = new Map(stockRows.map((row) => [row.articleId, row.quantity]));
  return rows.map((row) => ({
    ...row,
    stock: stock.get(row.id) ?? "0.000",
    prices: lists.map((list) => ({
      priceListId: list.id,
      price: priceMap.get(row.id)?.get(list.id) ?? null,
    })),
  }));
}

/**
 * A page of articles sorted by code, with cost, current price per list and current stock.
 * The search is a case- and accent-insensitive "contains" over code, description and supplier
 * code; it always runs with a LIMIT, which keeps it fast for the ~10k articles of a corralón.
 */
export async function listArticles(
  db: Db,
  filters: ArticleListFilters = {},
): Promise<ArticleListResult> {
  const conditions: SQL[] = [];
  for (const term of searchTerms(filters.search ?? "")) {
    const anyField = or(
      foldedContains(articles.code, term),
      foldedContains(articles.description, term),
      // A null supplier code makes this branch null, which `or` treats as "no match".
      foldedContains(articles.supplierCode, term),
    );
    if (anyField !== undefined) conditions.push(anyField);
  }
  if (filters.categoryId != null) {
    conditions.push(
      inArray(articles.categoryId, await categoryWithDescendantIds(db, filters.categoryId)),
    );
  }
  if (filters.supplierId != null) {
    conditions.push(eq(articles.supplierId, filters.supplierId));
  }
  if (!filters.includeInactive) {
    conditions.push(eq(articles.active, true));
  }
  const where = and(...conditions);

  const pageSize = Math.min(Math.max(Math.trunc(filters.pageSize ?? ARTICLES_PAGE_SIZE), 1), MAX_PAGE_SIZE);
  const [totalRow] = await db.select({ total: count() }).from(articles).where(where);
  const total = totalRow?.total ?? 0;
  const pageCount = Math.max(Math.ceil(total / pageSize), 1);
  // A page past the end (stale link, filters changed) shows the last page instead of nothing.
  const page = Math.min(Math.max(Math.trunc(filters.page ?? 1), 1), pageCount);

  const [rows, lists] = await Promise.all([
    summaryQuery(db)
      .where(where)
      .orderBy(asc(articles.code), asc(articles.id))
      .limit(pageSize)
      .offset((page - 1) * pageSize),
    listPriceLists(db),
  ]);

  return {
    rows: await withStockAndPrices(db, rows, lists),
    lists,
    total,
    page,
    pageSize,
    pageCount,
  };
}

export interface ArticleDetail extends ArticleSummary {
  lists: PriceListInfo[];
}

/** One article with its current prices and stock, or null when it does not exist. */
export async function findArticle(db: Db, articleId: number): Promise<ArticleDetail | null> {
  const [row] = await summaryQuery(db).where(eq(articles.id, articleId));
  if (row === undefined) return null;
  const lists = await listPriceLists(db);
  const [summary] = await withStockAndPrices(db, [row], lists);
  return summary === undefined ? null : { ...summary, lists };
}

/** Same as `findArticle`, but throws `article_not_found`. */
export async function getArticle(db: Db, articleId: number): Promise<ArticleDetail> {
  const article = await findArticle(db, articleId);
  if (article === null) throw new DomainError("article_not_found");
  return article;
}

export interface PriceHistoryEntry {
  id: number;
  /** Null = cost change. */
  priceListId: number | null;
  priceListName: string | null;
  /** Null when there was no previous value. */
  oldPrice: string | null;
  newPrice: string;
  userName: string;
  source: PriceHistorySource;
  createdAt: Date;
}

/** Cost and price changes of an article, newest first. */
export async function getArticlePriceHistory(
  db: Db,
  articleId: number,
  limit = 200,
): Promise<PriceHistoryEntry[]> {
  return db
    .select({
      id: priceHistory.id,
      priceListId: priceHistory.priceListId,
      priceListName: priceLists.name,
      oldPrice: priceHistory.oldPrice,
      newPrice: priceHistory.newPrice,
      userName: users.name,
      source: priceHistory.source,
      createdAt: priceHistory.createdAt,
    })
    .from(priceHistory)
    .innerJoin(users, eq(users.id, priceHistory.userId))
    .leftJoin(priceLists, eq(priceLists.id, priceHistory.priceListId))
    .where(eq(priceHistory.articleId, articleId))
    .orderBy(desc(priceHistory.createdAt), desc(priceHistory.id))
    .limit(limit);
}

// ---------------------------------------------------------------------------
// Writes
// ---------------------------------------------------------------------------

export interface ArticleInput {
  /** Unique. Saved trimmed and in uppercase. */
  code: string;
  description: string;
  unitId: number;
  categoryId: number | null;
  supplierId: number | null;
  /** The code the supplier uses for this article (matched by supplier price-list imports). */
  supplierCode: string | null;
  /** Percent: 0, 10.5, 21 or 27. */
  vatRate: string;
  /** Cost without VAT, canonical decimal with up to 2 decimals. */
  cost: string;
  active: boolean;
}

type ArticleValues = Omit<ArticleInput, "cost"> & { cost: string };

/** Also enforced by the importer (imports.ts) on the rows it creates or updates. */
export const MAX_CODE_LENGTH = 40;
export const MAX_DESCRIPTION_LENGTH = 200;

async function normalizeInput(db: Db, input: ArticleInput): Promise<ArticleValues> {
  const code = input.code.trim().toUpperCase();
  if (code === "") throw new DomainError("article_code_required");
  if (code.length > MAX_CODE_LENGTH) {
    throw new DomainError("article_code_too_long", { max: MAX_CODE_LENGTH });
  }
  const description = normalizeName(input.description);
  if (description === "") throw new DomainError("article_description_required");
  if (description.length > MAX_DESCRIPTION_LENGTH) {
    throw new DomainError("article_description_too_long", { max: MAX_DESCRIPTION_LENGTH });
  }
  const vatRate = normalizeVatRate(input.vatRate);
  const cost = parseAmount(input.cost);

  const [unit] = await db.select({ id: units.id }).from(units).where(eq(units.id, input.unitId));
  if (unit === undefined) throw new DomainError("unit_not_found");
  if (input.categoryId !== null) {
    const [category] = await db
      .select({ id: categories.id })
      .from(categories)
      .where(eq(categories.id, input.categoryId));
    if (category === undefined) throw new DomainError("category_not_found");
  }
  if (input.supplierId !== null) await assertSupplierExists(db, input.supplierId);

  return {
    code,
    description,
    unitId: input.unitId,
    categoryId: input.categoryId,
    supplierId: input.supplierId,
    supplierCode: optionalText(input.supplierCode),
    // Same text the numeric(6,2) column returns, so before/after compare equal in the audit diff.
    vatRate: Number(vatRate).toFixed(2),
    cost,
    active: input.active,
  };
}

/** Codes are compared ignoring case: "cem001" and "CEM001" are the same article. */
async function assertCodeAvailable(db: Db, code: string, exceptId?: number): Promise<void> {
  const sameCode = sql`lower(${articles.code}) = ${code.toLowerCase()}`;
  const rows = await db
    .select({ id: articles.id })
    .from(articles)
    .where(exceptId === undefined ? sameCode : and(sameCode, ne(articles.id, exceptId)))
    .limit(1);
  if (rows.length > 0) throw new DomainError("article_code_taken", { code });
}

/** Unique index on `lower(articles.code)` (schema/catalog.ts, migration 0001). */
export const ARTICLE_CODE_UNIQUE_CONSTRAINT = "articles_code_lower_unique";

/**
 * Two saves racing for the same code: the unique index stops the second one. Any other
 * error, including a violation of another unique index, is rethrown as is.
 */
async function translatingCodeConflict<T>(code: string, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (isUniqueViolation(error, ARTICLE_CODE_UNIQUE_CONSTRAINT)) {
      throw new DomainError("article_code_taken", { code });
    }
    throw error;
  }
}

export interface ArticleWriteResult {
  id: number;
  /** Cost and price changes written to `price_history`. */
  priceChanges: PriceChange[];
}

/**
 * Creates an article. One transaction: the article, its cost history (old value null), the
 * prices of the margin lists with their history, and the audit row.
 */
export async function createArticle(
  db: Db,
  input: ArticleInput,
  actor: Actor,
): Promise<ArticleWriteResult> {
  const values = await normalizeInput(db, input);
  return translatingCodeConflict(values.code, () =>
    db.transaction(async (tx) => {
      await assertCodeAvailable(tx, values.code);
      const [created] = await tx.insert(articles).values(values).returning({ id: articles.id });
      if (created === undefined) throw new Error("Article insert returned no row.");

      const priceChanges = await applyArticleCost(
        tx,
        { articleId: created.id, oldCost: null, newCost: values.cost },
        actor,
        "manual",
      );
      await writeAudit(tx, actor, {
        entity: "articles",
        entityId: created.id,
        action: "create",
        data: { ...values },
      });
      return { id: created.id, priceChanges };
    }),
  );
}

/**
 * Updates an article. One transaction: the fields, and when the cost changes its history and
 * the new prices of the margin lists (source `manual`); an audit row with the fields that
 * changed (from / to). Saving without changes writes nothing. Throws `article_not_found`.
 */
export async function updateArticle(
  db: Db,
  articleId: number,
  input: ArticleInput,
  actor: Actor,
): Promise<ArticleWriteResult> {
  const values = await normalizeInput(db, input);
  return translatingCodeConflict(values.code, () =>
    db.transaction(async (tx) => {
      const [before] = await tx
        .select({
          code: articles.code,
          description: articles.description,
          unitId: articles.unitId,
          categoryId: articles.categoryId,
          supplierId: articles.supplierId,
          supplierCode: articles.supplierCode,
          vatRate: articles.vatRate,
          cost: articles.cost,
          active: articles.active,
        })
        .from(articles)
        .where(eq(articles.id, articleId))
        .for("update");
      if (before === undefined) throw new DomainError("article_not_found");
      await assertCodeAvailable(tx, values.code, articleId);

      const changes = diffFields(before, values);
      // The cost is written by `applyArticleCost`, together with its history.
      await tx
        .update(articles)
        .set({
          code: values.code,
          description: values.description,
          unitId: values.unitId,
          categoryId: values.categoryId,
          supplierId: values.supplierId,
          supplierCode: values.supplierCode,
          vatRate: values.vatRate,
          active: values.active,
        })
        .where(eq(articles.id, articleId));
      // Only a cost change moves prices (DECISIONES 42): saving other fields leaves a margin
      // price that drifted from cost x margin as it is until the next cost change.
      const priceChanges =
        before.cost === values.cost
          ? []
          : await applyArticleCost(
              tx,
              { articleId, oldCost: before.cost, newCost: values.cost },
              actor,
              "manual",
            );

      if (Object.keys(changes).length > 0) {
        await writeAudit(tx, actor, {
          entity: "articles",
          entityId: articleId,
          action: "update",
          data: { changes },
        });
      }
      return { id: articleId, priceChanges };
    }),
  );
}
