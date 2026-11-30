import { createHash } from "node:crypto";

import { and, asc, desc, eq, inArray, lte, sql, type SQL } from "drizzle-orm";

import { DomainError } from "@/domain/errors";
import {
  applyPercentage,
  parseAmount,
  parseBulkPercentage,
  planCostChange,
  planPriceChange,
  type PriceChange,
} from "@/domain/pricing";
import type { PriceHistorySource } from "@/domain/types";
import { simulatedNow } from "@/server/clock";
import { articles, priceHistory, prices } from "@/server/db/schema";
import type { Db } from "@/server/db/types";

import { type Actor, writeAudit } from "./audit";
import {
  assertSupplierExists,
  categoryWithDescendantIds,
  listPriceLists,
  type PriceListInfo,
} from "./catalog";

/**
 * Costs and prices (DECISIONES 5, 6, 26).
 *
 * Nothing here overwrites a price: every change inserts a new `prices` row and a
 * `price_history` row (old, new, who, source), and a cost change does the same for the cost
 * (`price_history.price_list_id` null) plus the prices of every `margin` list.
 *
 * Concurrency: a writer first locks the article rows (`FOR UPDATE`) and only then reads the
 * current prices and stamps the new rows with `statement_timestamp()`, which is later than
 * anything a previous holder of the lock wrote. So two changes to the same article are
 * strictly ordered and the latest `valid_from` is always the last one applied.
 */

/** Rows per INSERT / UPDATE, far below the 65535-parameter limit of the Postgres protocol. */
const WRITE_CHUNK = 500;
/** Ids per `IN (...)` list. */
const READ_CHUNK = 5000;

function chunk<T>(rows: readonly T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let start = 0; start < rows.length; start += size) {
    chunks.push(rows.slice(start, start + size));
  }
  return chunks;
}

/** Moment of the running statement; unlike `now()` it advances inside a transaction. */
const STATEMENT_TIME = sql`statement_timestamp()`;

/**
 * When a price change is written: `STATEMENT_TIME`, or the seed's simulated moment inside
 * `withClock` (src/server/clock.ts, DECISIONES 85).
 */
function changeTime(): SQL {
  const simulated = simulatedNow();
  return simulated === null ? STATEMENT_TIME : sql`${simulated.toISOString()}::timestamptz`;
}

/** Current price per list of one article: list id -> price. Lists without a price are absent. */
export type ArticlePrices = Map<number, string>;

/**
 * Current prices of the given articles: article id -> (list id -> price). The current price
 * is the row with the latest `valid_from` that is not in the future (DECISIONES 26).
 */
export async function getCurrentPrices(
  db: Db,
  articleIds: readonly number[],
): Promise<Map<number, ArticlePrices>> {
  const result = new Map<number, ArticlePrices>();
  for (const ids of chunk([...new Set(articleIds)], READ_CHUNK)) {
    const rows = await db
      .selectDistinctOn([prices.articleId, prices.priceListId], {
        articleId: prices.articleId,
        priceListId: prices.priceListId,
        price: prices.price,
      })
      .from(prices)
      .where(and(inArray(prices.articleId, ids), lte(prices.validFrom, STATEMENT_TIME)))
      .orderBy(prices.articleId, prices.priceListId, desc(prices.validFrom), desc(prices.id));
    for (const row of rows) {
      let byList = result.get(row.articleId);
      if (byList === undefined) {
        byList = new Map();
        result.set(row.articleId, byList);
      }
      byList.set(row.priceListId, row.price);
    }
  }
  return result;
}

export interface ArticlePriceChanges {
  articleId: number;
  changes: readonly PriceChange[];
}

/**
 * Writes planned changes: updates `articles.cost`, appends `price_history` and inserts the new
 * `prices` rows. Must run inside the transaction that locked the articles and computed the
 * changes. Returns the ids of the history rows written.
 */
async function writePriceChanges(
  tx: Db,
  items: readonly ArticlePriceChanges[],
  actor: Actor,
  source: PriceHistorySource,
): Promise<number[]> {
  const costRows: { articleId: number; cost: string }[] = [];
  // The timestamps are SQL (`statement_timestamp()`), not a JS Date: see the note above.
  const historyRows: (Omit<typeof priceHistory.$inferInsert, "createdAt"> & { createdAt: SQL })[] =
    [];
  const priceRows: (Omit<typeof prices.$inferInsert, "validFrom"> & { validFrom: SQL })[] = [];
  const at = changeTime();

  for (const { articleId, changes } of items) {
    for (const change of changes) {
      historyRows.push({
        articleId,
        priceListId: change.priceListId,
        oldPrice: change.oldPrice,
        newPrice: change.newPrice,
        userId: actor.userId,
        source,
        createdAt: at,
      });
      if (change.priceListId === null) {
        costRows.push({ articleId, cost: change.newPrice });
      } else {
        priceRows.push({
          articleId,
          priceListId: change.priceListId,
          price: change.newPrice,
          validFrom: at,
        });
      }
    }
  }

  for (const rows of chunk(costRows, WRITE_CHUNK)) {
    const values = sql.join(
      rows.map((row) => sql`(${row.articleId}::integer, ${row.cost}::numeric)`),
      sql`, `,
    );
    await tx.execute(
      sql`update ${articles} set cost = v.cost from (values ${values}) as v(id, cost) where ${articles.id} = v.id`,
    );
  }

  const historyIds: number[] = [];
  for (const rows of chunk(historyRows, WRITE_CHUNK)) {
    const inserted = await tx.insert(priceHistory).values(rows).returning({ id: priceHistory.id });
    for (const row of inserted) historyIds.push(row.id);
  }
  for (const rows of chunk(priceRows, WRITE_CHUNK)) {
    await tx.insert(prices).values(rows);
  }
  return historyIds;
}

/**
 * Sets the cost of an article whose row the caller already holds locked (or just inserted) in
 * `tx`: writes the cost, its history, and the prices of the margin lists. `oldCost` null means
 * the article is new. Returns what changed (empty when nothing did).
 */
export async function applyArticleCost(
  tx: Db,
  input: { articleId: number; oldCost: string | null; newCost: string },
  actor: Actor,
  source: PriceHistorySource,
): Promise<PriceChange[]> {
  const lists = await listPriceLists(tx);
  const currentPrices =
    (await getCurrentPrices(tx, [input.articleId])).get(input.articleId) ?? new Map();
  const changes = planCostChange({
    oldCost: input.oldCost,
    newCost: input.newCost,
    currentPrices,
    lists,
  });
  await writePriceChanges(tx, [{ articleId: input.articleId, changes }], actor, source);
  return changes;
}

export interface ArticleCostUpdate {
  articleId: number;
  /** Null for an article created in the same transaction. */
  oldCost: string | null;
  /** Without VAT, canonical decimal with up to 2 decimals. */
  newCost: string;
}

/**
 * `applyArticleCost` for many articles at once (the importer): the price lists and the current
 * prices are read once, and the rows are written in chunks. The caller holds the article rows
 * locked (or created them) in `tx`. Returns the ids of the `price_history` rows written.
 */
export async function applyArticleCosts(
  tx: Db,
  updates: readonly ArticleCostUpdate[],
  actor: Actor,
  source: PriceHistorySource,
): Promise<number[]> {
  if (updates.length === 0) return [];
  const lists = await listPriceLists(tx);
  const currentPrices = await getCurrentPrices(
    tx,
    updates.map((update) => update.articleId),
  );
  const items: ArticlePriceChanges[] = [];
  for (const update of updates) {
    const changes = planCostChange({
      oldCost: update.oldCost,
      newCost: update.newCost,
      currentPrices: currentPrices.get(update.articleId) ?? new Map(),
      lists,
    });
    if (changes.length > 0) items.push({ articleId: update.articleId, changes });
  }
  return writePriceChanges(tx, items, actor, source);
}

async function lockArticle(tx: Db, articleId: number): Promise<{ id: number; cost: string }> {
  const [article] = await tx
    .select({ id: articles.id, cost: articles.cost })
    .from(articles)
    .where(eq(articles.id, articleId))
    .for("update");
  if (article === undefined) throw new DomainError("article_not_found");
  return article;
}

export interface ChangeArticleCostInput {
  articleId: number;
  /** New cost without VAT, canonical decimal with up to 2 decimals. */
  cost: string;
  /** Defaults to `manual`; the importer passes `import`. */
  source?: PriceHistorySource;
}

/**
 * Changes the cost of an article. In one transaction: the cost, its history row, and a new
 * price (with history) for every `margin` list; `fixed` lists are untouched.
 */
export async function changeArticleCost(
  db: Db,
  input: ChangeArticleCostInput,
  actor: Actor,
): Promise<PriceChange[]> {
  const newCost = parseAmount(input.cost);
  return db.transaction(async (tx) => {
    const article = await lockArticle(tx, input.articleId);
    return applyArticleCost(
      tx,
      { articleId: article.id, oldCost: article.cost, newCost },
      actor,
      input.source ?? "manual",
    );
  });
}

export interface SetArticlePriceInput {
  articleId: number;
  priceListId: number;
  /** New price without VAT, canonical decimal with up to 2 decimals. */
  price: string;
  source?: PriceHistorySource;
}

/**
 * Sets the price of an article in a `fixed` list. A `margin` list is rejected
 * (`price_list_not_fixed`): its prices only come from the cost. Returns the change, or null
 * when the price was already that.
 */
export async function setArticlePrice(
  db: Db,
  input: SetArticlePriceInput,
  actor: Actor,
): Promise<PriceChange | null> {
  const price = parseAmount(input.price);
  return db.transaction(async (tx) => {
    const article = await lockArticle(tx, input.articleId);
    const list = (await listPriceLists(tx)).find((candidate) => candidate.id === input.priceListId);
    if (list === undefined) throw new DomainError("price_list_not_found");
    if (list.type !== "fixed") throw new DomainError("price_list_not_fixed");

    const oldPrice = (await getCurrentPrices(tx, [article.id])).get(article.id)?.get(list.id);
    const change = planPriceChange(list.id, oldPrice ?? null, price);
    if (change !== null) {
      await writePriceChanges(
        tx,
        [{ articleId: article.id, changes: [change] }],
        actor,
        input.source ?? "manual",
      );
    }
    return change;
  });
}

// ---------------------------------------------------------------------------
// Bulk increase
// ---------------------------------------------------------------------------

/** What the percentage is applied to. */
export type BulkIncreaseTarget =
  /** The cost of each article; the prices of the margin lists follow. */
  | { type: "cost" }
  /** The current price of each article in one `fixed` list. */
  | { type: "price_list"; priceListId: number };

export interface BulkIncreaseInput {
  /** Percent, positive or negative, up to 2 decimals ("7.5", "-3"). */
  percentage: string;
  target: BulkIncreaseTarget;
  /** Only the articles of this supplier. */
  supplierId?: number | null;
  /** Only the articles of this category or any of its subcategories. */
  categoryId?: number | null;
}

export interface BulkIncreaseListPrice {
  priceListId: number;
  /** Null when the article has no price in the list. */
  oldPrice: string | null;
  newPrice: string | null;
}

export interface BulkIncreaseRow {
  articleId: number;
  code: string;
  description: string;
  oldCost: string;
  newCost: string;
  /** One entry per price list, in the order of `BulkIncreasePreview.lists`. */
  prices: BulkIncreaseListPrice[];
  /** False when the percentage does not move anything of this article (rounding). */
  changed: boolean;
}

export interface BulkIncreaseTotals {
  /** Articles matched by the filters (and, for a list target, with a price in that list). */
  articles: number;
  /** Articles whose cost or some price changes. */
  changed: number;
  unchanged: number;
  /** Only for a list target: matched articles left out because they have no price in the list. */
  withoutPrice: number;
  /** `price_history` rows the change writes (cost and prices). */
  historyRows: number;
}

export interface BulkIncreasePreview {
  /** Canonical percentage. */
  percentage: string;
  target: BulkIncreaseTarget;
  lists: PriceListInfo[];
  /** Sorted by article code. */
  rows: BulkIncreaseRow[];
  totals: BulkIncreaseTotals;
  /**
   * Hash of the inputs and of the state the preview was computed from (matched articles with
   * their cost and current prices, and the price lists). `applyBulkIncrease` takes it back and
   * refuses to apply when the state is no longer the same (`bulk_preview_stale`).
   */
  fingerprint: string;
}

/** SHA-256 of a JSON value whose key and array order is fixed by the caller. */
function bulkFingerprint(state: unknown): string {
  return createHash("sha256").update(JSON.stringify(state)).digest("hex");
}

interface BulkIncreaseComputation {
  preview: BulkIncreasePreview;
  items: ArticlePriceChanges[];
}

/**
 * Computes a bulk increase from what is in the database. With `lock` (inside the transaction
 * that applies it) the matched articles are locked first, so nothing moves under the numbers.
 */
async function computeBulkIncrease(
  db: Db,
  input: BulkIncreaseInput,
  lock: boolean,
): Promise<BulkIncreaseComputation> {
  const percentage = parseBulkPercentage(input.percentage);
  const lists = await listPriceLists(db);

  const target = input.target;
  if (target.type === "price_list") {
    const list = lists.find((candidate) => candidate.id === target.priceListId);
    if (list === undefined) throw new DomainError("price_list_not_found");
    if (list.type !== "fixed") throw new DomainError("price_list_not_fixed");
  }

  const conditions: SQL[] = [];
  if (input.supplierId != null) {
    await assertSupplierExists(db, input.supplierId);
    conditions.push(eq(articles.supplierId, input.supplierId));
  }
  if (input.categoryId != null) {
    const categoryIds = await categoryWithDescendantIds(db, input.categoryId);
    conditions.push(inArray(articles.categoryId, categoryIds));
  }

  const query = db
    .select({
      id: articles.id,
      code: articles.code,
      description: articles.description,
      cost: articles.cost,
    })
    .from(articles)
    .where(and(...conditions))
    // By id: every transaction locks the rows in the same order (no deadlocks).
    .orderBy(asc(articles.id));
  const matched = await (lock ? query.for("update") : query);

  const currentPrices = await getCurrentPrices(
    db,
    matched.map((article) => article.id),
  );

  const rows: BulkIncreaseRow[] = [];
  const items: ArticlePriceChanges[] = [];
  let withoutPrice = 0;
  let historyRows = 0;

  for (const article of matched) {
    const current: ArticlePrices = currentPrices.get(article.id) ?? new Map();
    let changes: PriceChange[];

    if (target.type === "cost") {
      changes = planCostChange({
        oldCost: article.cost,
        newCost: applyPercentage(article.cost, percentage),
        currentPrices: current,
        lists,
      });
    } else {
      const oldPrice = current.get(target.priceListId);
      if (oldPrice === undefined) {
        withoutPrice += 1;
        continue;
      }
      const change = planPriceChange(
        target.priceListId,
        oldPrice,
        applyPercentage(oldPrice, percentage),
      );
      changes = change === null ? [] : [change];
    }

    const newValue = (priceListId: number | null) =>
      changes.find((change) => change.priceListId === priceListId)?.newPrice;

    rows.push({
      articleId: article.id,
      code: article.code,
      description: article.description,
      oldCost: article.cost,
      newCost: newValue(null) ?? article.cost,
      prices: lists.map((list) => {
        const oldPrice = current.get(list.id) ?? null;
        return { priceListId: list.id, oldPrice, newPrice: newValue(list.id) ?? oldPrice };
      }),
      changed: changes.length > 0,
    });
    if (changes.length > 0) {
      items.push({ articleId: article.id, changes });
      historyRows += changes.length;
    }
  }

  rows.sort((a, b) => (a.code < b.code ? -1 : a.code > b.code ? 1 : 0));

  const fingerprint = bulkFingerprint({
    input: {
      percentage,
      target,
      supplierId: input.supplierId ?? null,
      categoryId: input.categoryId ?? null,
    },
    lists: lists.map((list) => [list.id, list.type, list.defaultMargin]),
    // `matched` is ordered by id and each article's prices by list id: same state, same text.
    articles: matched.map((article) => [
      article.id,
      article.cost,
      [...(currentPrices.get(article.id) ?? new Map<number, string>())].sort(
        ([a], [b]) => a - b,
      ),
    ]),
  });

  return {
    preview: {
      percentage,
      target,
      lists,
      rows,
      fingerprint,
      totals: {
        articles: rows.length,
        changed: items.length,
        unchanged: rows.length - items.length,
        withoutPrice,
        historyRows,
      },
    },
    items,
  };
}

/**
 * What a bulk increase would do, without writing anything: per article the cost and the price
 * of every list before and after, plus totals.
 */
export async function previewBulkIncrease(
  db: Db,
  input: BulkIncreaseInput,
): Promise<BulkIncreasePreview> {
  return (await computeBulkIncrease(db, input, false)).preview;
}

/**
 * Applies a bulk increase in one transaction, with source `bulk`. Everything is recomputed
 * here from the database with the articles locked: numbers shown in a preview or sent by a
 * client are never trusted. `fingerprint` is the one of the preview the user confirmed; when
 * the recomputed one differs (a cost or price changed, an article entered or left the filters,
 * the same preview was already applied) nothing is written and it throws `bulk_preview_stale`.
 * Returns what was actually applied.
 */
export async function applyBulkIncrease(
  db: Db,
  input: BulkIncreaseInput,
  actor: Actor,
  fingerprint: string,
): Promise<BulkIncreasePreview> {
  return db.transaction(async (tx) => {
    const { preview, items } = await computeBulkIncrease(tx, input, true);
    if (preview.fingerprint !== fingerprint) throw new DomainError("bulk_preview_stale");
    const historyIds = await writePriceChanges(tx, items, actor, "bulk");

    const firstHistoryId = historyIds[0];
    if (firstHistoryId !== undefined) {
      // One audit row for the whole operation, pointing at the history rows it wrote.
      await writeAudit(tx, actor, {
        entity: "price_history",
        entityId: firstHistoryId,
        action: "bulk_increase",
        data: {
          percentage: preview.percentage,
          target: preview.target,
          supplierId: input.supplierId ?? null,
          categoryId: input.categoryId ?? null,
          articles: preview.totals.changed,
          historyRows: historyIds.length,
          firstHistoryId,
          lastHistoryId: historyIds[historyIds.length - 1],
        },
      });
    }
    return preview;
  });
}
