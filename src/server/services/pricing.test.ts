import { and, asc, count, eq, isNull, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { DomainError } from "@/domain/errors";
import { applyPercentage, marginPrice } from "@/domain/pricing";
import {
  articles,
  auditLog,
  categories,
  priceHistory,
  priceLists,
  prices,
  suppliers,
  users,
} from "@/server/db/schema";
import { createTestDb, type TestDb } from "@/server/db/testing";
import type { Db } from "@/server/db/types";

import { seedMasterData } from "../../../scripts/seed/master";

import {
  applyBulkIncrease,
  changeArticleCost,
  getCurrentPrices,
  previewBulkIncrease,
  setArticlePrice,
} from "./pricing";

let testDb: TestDb;
let db: Db;
let actor: { userId: number };
/** The three margin lists of the seed, by id. */
let marginLists: { id: number; defaultMargin: string }[];
/** A `fixed` list added by this test (the seed has none). */
let fixedListId: number;

beforeAll(async () => {
  testDb = await createTestDb();
  db = testDb.db;
  await seedMasterData(db);

  const [admin] = await db.select({ id: users.id }).from(users).where(eq(users.role, "admin"));
  actor = { userId: admin!.id };

  const lists = await db.select().from(priceLists).orderBy(asc(priceLists.id));
  marginLists = lists.map((list) => ({ id: list.id, defaultMargin: list.defaultMargin! }));

  const [fixed] = await db
    .insert(priceLists)
    .values({ name: "Lista especial", type: "fixed" })
    .returning({ id: priceLists.id });
  fixedListId = fixed!.id;
}, 120_000);

afterAll(async () => {
  await testDb.close();
});

async function articleByCode(code: string) {
  const [article] = await db.select().from(articles).where(eq(articles.code, code));
  if (!article) throw new Error(`No article ${code}`);
  return article;
}

async function historyOf(articleId: number) {
  return db
    .select()
    .from(priceHistory)
    .where(eq(priceHistory.articleId, articleId))
    .orderBy(asc(priceHistory.id));
}

async function priceRowsOf(articleId: number) {
  return db.select().from(prices).where(eq(prices.articleId, articleId)).orderBy(asc(prices.id));
}

async function tableCounts() {
  const [[history], [price], [audit]] = await Promise.all([
    db.select({ n: count() }).from(priceHistory),
    db.select({ n: count() }).from(prices),
    db.select({ n: count() }).from(auditLog),
  ]);
  return { history: history!.n, prices: price!.n, audit: audit!.n };
}

async function currentPricesOf(articleId: number): Promise<Map<number, string>> {
  return (await getCurrentPrices(db, [articleId])).get(articleId) ?? new Map();
}

async function rejectionCode(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    return error instanceof DomainError ? error.code : `not a DomainError: ${String(error)}`;
  }
  return "did not throw";
}

describe("getCurrentPrices", () => {
  it("returns the latest price that is not in the future", async () => {
    const article = await articleByCode("CEM002");
    const listId = marginLists[0]!.id;
    const before = (await currentPricesOf(article.id)).get(listId);
    expect(before).toBe(marginPrice(article.cost, marginLists[0]!.defaultMargin));

    // A scheduled price: it must not be used until its date (DECISIONES 26).
    await db.insert(prices).values({
      articleId: article.id,
      priceListId: listId,
      price: "1.00",
      validFrom: new Date(Date.now() + 24 * 60 * 60 * 1000),
    });
    expect((await currentPricesOf(article.id)).get(listId)).toBe(before);
  });
});

describe("changeArticleCost", () => {
  it("writes the cost history and a new price with history for every margin list", async () => {
    const article = await articleByCode("CEM001");
    const historyBefore = await historyOf(article.id);
    const pricesBefore = await priceRowsOf(article.id);
    const oldPrices = await currentPricesOf(article.id);
    const newCost = applyPercentage(article.cost, "10");

    const changes = await changeArticleCost(db, { articleId: article.id, cost: newCost }, actor);
    expect(changes).toHaveLength(1 + marginLists.length);

    expect((await articleByCode("CEM001")).cost).toBe(newCost);

    const written = (await historyOf(article.id)).slice(historyBefore.length);
    expect(written).toHaveLength(1 + marginLists.length);
    expect(written.every((row) => row.userId === actor.userId && row.source === "manual")).toBe(
      true,
    );
    const costRow = written.find((row) => row.priceListId === null);
    expect(costRow).toMatchObject({ oldPrice: article.cost, newPrice: newCost });
    for (const list of marginLists) {
      const expected = marginPrice(newCost, list.defaultMargin);
      expect(written.find((row) => row.priceListId === list.id)).toMatchObject({
        oldPrice: oldPrices.get(list.id),
        newPrice: expected,
      });
    }

    // New `prices` rows were inserted; the old ones are still there, untouched.
    const pricesAfter = await priceRowsOf(article.id);
    expect(pricesAfter).toHaveLength(pricesBefore.length + marginLists.length);
    expect(pricesAfter.slice(0, pricesBefore.length)).toEqual(pricesBefore);

    const current = await currentPricesOf(article.id);
    for (const list of marginLists) {
      expect(current.get(list.id)).toBe(marginPrice(newCost, list.defaultMargin));
    }
  });

  it("leaves fixed lists untouched", async () => {
    const article = await articleByCode("CEM003");
    await setArticlePrice(
      db,
      { articleId: article.id, priceListId: fixedListId, price: "12345.67" },
      actor,
    );
    const historyBefore = await historyOf(article.id);

    await changeArticleCost(
      db,
      { articleId: article.id, cost: applyPercentage(article.cost, "25") },
      actor,
    );

    expect((await currentPricesOf(article.id)).get(fixedListId)).toBe("12345.67");
    const written = (await historyOf(article.id)).slice(historyBefore.length);
    expect(written.some((row) => row.priceListId === fixedListId)).toBe(false);
    expect(written).toHaveLength(1 + marginLists.length);
  });

  it("writes nothing when the cost does not change", async () => {
    const article = await articleByCode("CEM004");
    const before = await tableCounts();
    const changes = await changeArticleCost(db, { articleId: article.id, cost: article.cost }, actor);
    expect(changes).toEqual([]);
    expect(await tableCounts()).toEqual(before);
  });

  it("records the source it is given", async () => {
    const article = await articleByCode("CEM005");
    const historyBefore = await historyOf(article.id);
    await changeArticleCost(
      db,
      { articleId: article.id, cost: applyPercentage(article.cost, "3"), source: "import" },
      actor,
    );
    const written = (await historyOf(article.id)).slice(historyBefore.length);
    expect(written.length).toBeGreaterThan(0);
    expect(written.every((row) => row.source === "import")).toBe(true);
  });

  it("orders two consecutive changes: the last one is the current price", async () => {
    const article = await articleByCode("CEM006");
    await changeArticleCost(db, { articleId: article.id, cost: "1000.00" }, actor);
    await changeArticleCost(db, { articleId: article.id, cost: "2000.00" }, actor);
    const current = await currentPricesOf(article.id);
    for (const list of marginLists) {
      expect(current.get(list.id)).toBe(marginPrice("2000.00", list.defaultMargin));
    }
    const history = await historyOf(article.id);
    const costRows = history.filter((row) => row.priceListId === null).slice(-2);
    expect(costRows.map((row) => [row.oldPrice, row.newPrice])).toEqual([
      [article.cost, "1000.00"],
      ["1000.00", "2000.00"],
    ]);
  });

  it("rejects an invalid cost or an unknown article without writing", async () => {
    const article = await articleByCode("CEM004");
    const before = await tableCounts();
    expect(await rejectionCode(changeArticleCost(db, { articleId: article.id, cost: "-1" }, actor))).toBe(
      "invalid_amount",
    );
    expect(
      await rejectionCode(changeArticleCost(db, { articleId: article.id, cost: "10.555" }, actor)),
    ).toBe("invalid_amount");
    expect(await rejectionCode(changeArticleCost(db, { articleId: 999_999, cost: "10" }, actor))).toBe(
      "article_not_found",
    );
    expect(await tableCounts()).toEqual(before);
    expect((await articleByCode("CEM004")).cost).toBe(article.cost);
  });
});

describe("setArticlePrice", () => {
  it("sets a fixed-list price with history, and a second change keeps the first row", async () => {
    const article = await articleByCode("CAL001");
    const input = { articleId: article.id, priceListId: fixedListId };

    expect(await setArticlePrice(db, { ...input, price: "500" }, actor)).toEqual({
      priceListId: fixedListId,
      oldPrice: null,
      newPrice: "500.00",
    });
    expect(await setArticlePrice(db, { ...input, price: "550.5" }, actor)).toEqual({
      priceListId: fixedListId,
      oldPrice: "500.00",
      newPrice: "550.50",
    });
    expect(await setArticlePrice(db, { ...input, price: "550.50" }, actor)).toBeNull();

    const rows = (await priceRowsOf(article.id)).filter((row) => row.priceListId === fixedListId);
    expect(rows.map((row) => row.price)).toEqual(["500.00", "550.50"]);
    const history = (await historyOf(article.id)).filter((row) => row.priceListId === fixedListId);
    expect(history.map((row) => [row.oldPrice, row.newPrice, row.source, row.userId])).toEqual([
      [null, "500.00", "manual", actor.userId],
      ["500.00", "550.50", "manual", actor.userId],
    ]);
    // The cost did not move.
    expect((await articleByCode("CAL001")).cost).toBe(article.cost);
  });

  it("rejects a margin list, an unknown list, an unknown article and an invalid price", async () => {
    const article = await articleByCode("CAL001");
    const before = await tableCounts();
    const attempt = (overrides: Partial<Parameters<typeof setArticlePrice>[1]>) =>
      rejectionCode(
        setArticlePrice(
          db,
          { articleId: article.id, priceListId: fixedListId, price: "10", ...overrides },
          actor,
        ),
      );
    expect(await attempt({ priceListId: marginLists[0]!.id })).toBe("price_list_not_fixed");
    expect(await attempt({ priceListId: 999_999 })).toBe("price_list_not_found");
    expect(await attempt({ articleId: 999_999 })).toBe("article_not_found");
    expect(await attempt({ price: "-5" })).toBe("invalid_amount");
    expect(await tableCounts()).toEqual(before);
  });
});

describe("bulk increase", () => {
  async function supplierId(namePart: string): Promise<number> {
    const [supplier] = await db
      .select({ id: suppliers.id })
      .from(suppliers)
      .where(sql`${suppliers.legalName} ilike ${`%${namePart}%`}`);
    return supplier!.id;
  }

  /** A root category that has subcategories with articles. */
  async function parentCategory() {
    const [parent] = await db
      .select({ id: categories.id })
      .from(categories)
      .where(isNull(categories.parentId))
      .orderBy(asc(categories.id))
      .limit(1);
    const children = await db
      .select({ id: categories.id })
      .from(categories)
      .where(eq(categories.parentId, parent!.id));
    return { id: parent!.id, childIds: children.map((child) => child.id) };
  }

  it("previews old and new cost and prices per article, with totals, without writing", async () => {
    const pinturas = await supplierId("Pinturas");
    const ofSupplier = await db.select().from(articles).where(eq(articles.supplierId, pinturas));
    expect(ofSupplier.length).toBeGreaterThan(5);
    const before = await tableCounts();

    const preview = await previewBulkIncrease(db, {
      percentage: "7.5",
      target: { type: "cost" },
      supplierId: pinturas,
    });

    expect(await tableCounts()).toEqual(before);
    expect(preview.percentage).toBe("7.5");
    expect(preview.lists.map((list) => list.id)).toEqual([
      ...marginLists.map((list) => list.id),
      fixedListId,
    ]);
    expect(preview.rows).toHaveLength(ofSupplier.length);
    expect(preview.rows.map((row) => row.code)).toEqual(
      ofSupplier.map((article) => article.code).sort(),
    );
    expect(preview.totals).toEqual({
      articles: ofSupplier.length,
      changed: ofSupplier.length,
      unchanged: 0,
      withoutPrice: 0,
      historyRows: ofSupplier.length * (1 + marginLists.length),
    });

    for (const row of preview.rows) {
      const article = ofSupplier.find((candidate) => candidate.id === row.articleId)!;
      expect(row.oldCost).toBe(article.cost);
      expect(row.newCost).toBe(applyPercentage(article.cost, "7.5"));
      expect(row.changed).toBe(true);
      for (const list of marginLists) {
        const price = row.prices.find((entry) => entry.priceListId === list.id)!;
        expect(price.oldPrice).toBe(marginPrice(article.cost, list.defaultMargin));
        expect(price.newPrice).toBe(marginPrice(row.newCost, list.defaultMargin));
      }
      // No price in the fixed list, and a cost increase does not create one.
      expect(row.prices.find((entry) => entry.priceListId === fixedListId)).toEqual({
        priceListId: fixedListId,
        oldPrice: null,
        newPrice: null,
      });
    }
  });

  it("filters by category including its subcategories, and combines with the supplier", async () => {
    const parent = await parentCategory();
    expect(parent.childIds.length).toBeGreaterThan(0);
    const all = await db.select().from(articles);
    const inTree = all.filter(
      (article) => article.categoryId !== null && parent.childIds.includes(article.categoryId),
    );
    expect(inTree.length).toBeGreaterThan(0);

    const byParent = await previewBulkIncrease(db, {
      percentage: "5",
      target: { type: "cost" },
      categoryId: parent.id,
    });
    expect(byParent.rows.map((row) => row.articleId).sort()).toEqual(
      inTree.map((article) => article.id).sort(),
    );

    const child = parent.childIds[0]!;
    const byChild = await previewBulkIncrease(db, {
      percentage: "5",
      target: { type: "cost" },
      categoryId: child,
    });
    expect(byChild.rows).toHaveLength(inTree.filter((a) => a.categoryId === child).length);

    const otherSupplier = all.find((article) => !inTree.some((a) => a.supplierId === article.supplierId));
    if (otherSupplier?.supplierId != null) {
      const both = await previewBulkIncrease(db, {
        percentage: "5",
        target: { type: "cost" },
        categoryId: parent.id,
        supplierId: otherSupplier.supplierId,
      });
      expect(both.rows).toHaveLength(0);
    }
  });

  it("applies to the cost in one go: history with source bulk, margin prices follow, one audit row", async () => {
    const aceros = await supplierId("Aceros");
    const input = { percentage: "-4.25", target: { type: "cost" as const }, supplierId: aceros };
    const allBefore = await db.select().from(articles).orderBy(asc(articles.id));
    const affected = allBefore.filter((article) => article.supplierId === aceros);
    const preview = await previewBulkIncrease(db, input);
    const before = await tableCounts();
    const maxHistoryBefore = (await db.select({ id: sql<number>`max(${priceHistory.id})` }).from(priceHistory))[0]!.id;

    const applied = await applyBulkIncrease(db, input, actor, preview.fingerprint);
    expect(applied).toEqual(preview);

    const allAfter = await db.select().from(articles).orderBy(asc(articles.id));
    for (const article of allAfter) {
      const original = allBefore.find((candidate) => candidate.id === article.id)!;
      const expected =
        article.supplierId === aceros ? applyPercentage(original.cost, "-4.25") : original.cost;
      expect(article.cost, article.code).toBe(expected);
    }

    const written = await db
      .select()
      .from(priceHistory)
      .where(sql`${priceHistory.id} > ${maxHistoryBefore}`);
    expect(written).toHaveLength(preview.totals.historyRows);
    expect(written.every((row) => row.source === "bulk" && row.userId === actor.userId)).toBe(true);
    expect(new Set(written.map((row) => row.articleId))).toEqual(
      new Set(affected.map((article) => article.id)),
    );

    const current = await getCurrentPrices(
      db,
      affected.map((article) => article.id),
    );
    for (const article of affected) {
      const newCost = applyPercentage(article.cost, "-4.25");
      for (const list of marginLists) {
        expect(current.get(article.id)?.get(list.id)).toBe(marginPrice(newCost, list.defaultMargin));
      }
      const costRow = written.find(
        (row) => row.articleId === article.id && row.priceListId === null,
      );
      expect(costRow).toMatchObject({ oldPrice: article.cost, newPrice: newCost });
    }

    const after = await tableCounts();
    expect(after.history - before.history).toBe(preview.totals.historyRows);
    expect(after.prices - before.prices).toBe(affected.length * marginLists.length);
    expect(after.audit - before.audit).toBe(1);
    const [audit] = await db
      .select()
      .from(auditLog)
      .where(eq(auditLog.action, "bulk_increase"))
      .orderBy(sql`${auditLog.id} desc`)
      .limit(1);
    expect(audit).toMatchObject({ userId: actor.userId, entity: "price_history" });
    expect(audit!.data).toMatchObject({
      percentage: "-4.25",
      target: { type: "cost" },
      supplierId: aceros,
      categoryId: null,
      articles: affected.length,
      historyRows: preview.totals.historyRows,
    });
  });

  it("refuses a preview whose costs changed before the confirmation, writing nothing", async () => {
    const parent = await parentCategory();
    const input = { percentage: "10", target: { type: "cost" as const }, categoryId: parent.id };
    const preview = await previewBulkIncrease(db, input);
    const first = preview.rows[0]!;

    // The cost changes between the preview and the confirmation.
    await changeArticleCost(db, { articleId: first.articleId, cost: "5000.00" }, actor);
    const before = await tableCounts();

    expect(await rejectionCode(applyBulkIncrease(db, input, actor, preview.fingerprint))).toBe(
      "bulk_preview_stale",
    );
    expect(await tableCounts()).toEqual(before);
    const [article] = await db.select().from(articles).where(eq(articles.id, first.articleId));
    expect(article!.cost).toBe("5000.00");

    // A fresh preview sees the new cost and applies.
    const fresh = await previewBulkIncrease(db, input);
    expect(fresh.fingerprint).not.toBe(preview.fingerprint);
    const applied = await applyBulkIncrease(db, input, actor, fresh.fingerprint);
    const row = applied.rows.find((candidate) => candidate.articleId === first.articleId)!;
    expect(row).toMatchObject({ oldCost: "5000.00", newCost: "5500.00" });
  });

  it("applies a preview only once: confirming it again is stale", async () => {
    const parent = await parentCategory();
    const input = { percentage: "3", target: { type: "cost" as const }, categoryId: parent.id };
    const preview = await previewBulkIncrease(db, input);
    expect(preview.fingerprint).toMatch(/^[0-9a-f]{64}$/);
    // Same state, same fingerprint.
    expect((await previewBulkIncrease(db, input)).fingerprint).toBe(preview.fingerprint);

    await applyBulkIncrease(db, input, actor, preview.fingerprint);
    const before = await tableCounts();
    expect(await rejectionCode(applyBulkIncrease(db, input, actor, preview.fingerprint))).toBe(
      "bulk_preview_stale",
    );
    expect(await tableCounts()).toEqual(before);
  });

  it("refuses a fingerprint computed for other inputs", async () => {
    const parent = await parentCategory();
    const input = { percentage: "3", target: { type: "cost" as const }, categoryId: parent.id };
    const preview = await previewBulkIncrease(db, input);
    expect(
      await rejectionCode(
        applyBulkIncrease(db, { ...input, percentage: "30" }, actor, preview.fingerprint),
      ),
    ).toBe("bulk_preview_stale");
  });

  it("is atomic: when a write fails nothing of the batch is saved", async () => {
    const sanitarios = await supplierId("Sanitarios");
    const costsBefore = await db
      .select({ id: articles.id, cost: articles.cost })
      .from(articles)
      .where(eq(articles.supplierId, sanitarios))
      .orderBy(asc(articles.id));
    const before = await tableCounts();

    // An unknown user breaks the price_history insert (FK), after the costs were updated.
    const input = { percentage: "12", target: { type: "cost" as const }, supplierId: sanitarios };
    const preview = await previewBulkIncrease(db, input);
    await expect(
      applyBulkIncrease(db, input, { userId: 999_999 }, preview.fingerprint),
    ).rejects.toThrow();

    expect(await tableCounts()).toEqual(before);
    expect(
      await db
        .select({ id: articles.id, cost: articles.cost })
        .from(articles)
        .where(eq(articles.supplierId, sanitarios))
        .orderBy(asc(articles.id)),
    ).toEqual(costsBefore);
  });

  it("applies to one fixed list: only its prices move, articles without price are left out", async () => {
    const canteras = await supplierId("Canteras");
    const ofSupplier = await db
      .select()
      .from(articles)
      .where(eq(articles.supplierId, canteras))
      .orderBy(asc(articles.code));
    const [first, second] = ofSupplier;
    await setArticlePrice(db, { articleId: first!.id, priceListId: fixedListId, price: "200" }, actor);
    await setArticlePrice(db, { articleId: second!.id, priceListId: fixedListId, price: "0.10" }, actor);
    const marginBefore = await getCurrentPrices(db, [first!.id, second!.id]);

    const input = {
      percentage: "5",
      target: { type: "price_list" as const, priceListId: fixedListId },
      supplierId: canteras,
    };
    const before = await tableCounts();
    const { fingerprint } = await previewBulkIncrease(db, input);
    const applied = await applyBulkIncrease(db, input, actor, fingerprint);

    expect(applied.totals).toEqual({
      articles: 2,
      changed: 2,
      unchanged: 0,
      withoutPrice: ofSupplier.length - 2,
      historyRows: 2,
    });
    const after = await getCurrentPrices(db, [first!.id, second!.id]);
    expect(after.get(first!.id)?.get(fixedListId)).toBe("210.00");
    expect(after.get(second!.id)?.get(fixedListId)).toBe("0.11"); // 0.105 rounds half-up
    for (const list of marginLists) {
      expect(after.get(first!.id)?.get(list.id)).toBe(marginBefore.get(first!.id)?.get(list.id));
    }
    const [unchangedCost] = await db.select().from(articles).where(eq(articles.id, first!.id));
    expect(unchangedCost!.cost).toBe(first!.cost);

    const counts = await tableCounts();
    expect(counts.history - before.history).toBe(2);
    expect(counts.prices - before.prices).toBe(2);
    const written = await db
      .select()
      .from(priceHistory)
      .where(and(eq(priceHistory.priceListId, fixedListId), eq(priceHistory.source, "bulk")));
    expect(written.map((row) => [row.oldPrice, row.newPrice]).sort()).toEqual([
      ["0.10", "0.11"],
      ["200.00", "210.00"],
    ]);
  });

  it("writes nothing, not even audit, when the percentage moves no value", async () => {
    const [article] = await db
      .insert(articles)
      .values({
        code: "TINY001",
        description: "Arandela suelta",
        unitId: (await articleByCode("CEM001")).unitId,
        cost: "0.01",
      })
      .returning();
    await setArticlePrice(db, { articleId: article!.id, priceListId: fixedListId, price: "0.01" }, actor);
    const [category] = await db.insert(categories).values({ name: "Vacía" }).returning();
    await db.update(articles).set({ categoryId: category!.id }).where(eq(articles.id, article!.id));

    const before = await tableCounts();
    const input = {
      percentage: "10",
      target: { type: "price_list" as const, priceListId: fixedListId },
      categoryId: category!.id,
    };
    const { fingerprint } = await previewBulkIncrease(db, input);
    const applied = await applyBulkIncrease(db, input, actor, fingerprint);
    expect(applied.totals).toMatchObject({ articles: 1, changed: 0, unchanged: 1, historyRows: 0 });
    expect(applied.rows[0]).toMatchObject({ changed: false, oldCost: "0.01", newCost: "0.01" });
    expect(await tableCounts()).toEqual(before);
  });

  it("rejects invalid input: percentage, margin list as target, unknown filters", async () => {
    const before = await tableCounts();
    const attempt = (input: Parameters<typeof applyBulkIncrease>[1]) =>
      // Input errors come before the fingerprint check.
      rejectionCode(applyBulkIncrease(db, input, actor, "0".repeat(64)));
    const cost = { type: "cost" as const };

    expect(await attempt({ percentage: "0", target: cost })).toBe("invalid_percentage");
    expect(await attempt({ percentage: "-100", target: cost })).toBe("invalid_percentage");
    expect(await attempt({ percentage: "1.234", target: cost })).toBe("invalid_percentage");
    expect(
      await attempt({
        percentage: "5",
        target: { type: "price_list", priceListId: marginLists[0]!.id },
      }),
    ).toBe("price_list_not_fixed");
    expect(
      await attempt({ percentage: "5", target: { type: "price_list", priceListId: 999_999 } }),
    ).toBe("price_list_not_found");
    expect(await attempt({ percentage: "5", target: cost, supplierId: 999_999 })).toBe(
      "supplier_not_found",
    );
    expect(await attempt({ percentage: "5", target: cost, categoryId: 999_999 })).toBe(
      "category_not_found",
    );
    expect(await tableCounts()).toEqual(before);
  });
});
