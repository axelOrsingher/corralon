import { and, asc, count, eq, isNull } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { DomainError } from "@/domain/errors";
import { marginPrice } from "@/domain/pricing";
import {
  articles,
  auditLog,
  categories,
  priceHistory,
  priceLists,
  prices,
  stockMovements,
  suppliers,
  units,
  users,
} from "@/server/db/schema";
import { isUniqueViolation } from "@/server/db/errors";
import { createTestDb, type TestDb } from "@/server/db/testing";
import type { Db } from "@/server/db/types";

import { seedMasterData } from "../../../scripts/seed/master";

import {
  type ArticleInput,
  createArticle,
  getArticle,
  getArticlePriceHistory,
  listArticles,
  updateArticle,
} from "./articles";

let testDb: TestDb;
let db: Db;
let actor: { userId: number };
let adminName: string;
let marginLists: { id: number; name: string; defaultMargin: string }[];
let unitId: number;
let supplierId: number;
let seededArticles: number;

beforeAll(async () => {
  testDb = await createTestDb();
  db = testDb.db;
  const summary = await seedMasterData(db);
  seededArticles = summary.articles;

  const [admin] = await db.select().from(users).where(eq(users.role, "admin"));
  actor = { userId: admin!.id };
  adminName = admin!.name;
  const lists = await db.select().from(priceLists).orderBy(asc(priceLists.id));
  marginLists = lists.map((list) => ({
    id: list.id,
    name: list.name,
    defaultMargin: list.defaultMargin!,
  }));
  const [unit] = await db.select().from(units).where(eq(units.code, "u"));
  unitId = unit!.id;
  const [supplier] = await db.select().from(suppliers).orderBy(asc(suppliers.id)).limit(1);
  supplierId = supplier!.id;
}, 120_000);

afterAll(async () => {
  await testDb.close();
});

function input(overrides: Partial<ArticleInput> = {}): ArticleInput {
  return {
    code: "NUE001",
    description: "Artículo nuevo",
    unitId,
    categoryId: null,
    supplierId: null,
    supplierCode: null,
    vatRate: "21",
    cost: "100",
    active: true,
    ...overrides,
  };
}

async function rejectionCode(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    return error instanceof DomainError ? error.code : `not a DomainError: ${String(error)}`;
  }
  return "did not throw";
}

async function auditOf(articleId: number) {
  return db
    .select()
    .from(auditLog)
    .where(and(eq(auditLog.entity, "articles"), eq(auditLog.entityId, articleId)))
    .orderBy(asc(auditLog.id));
}

async function historyCount(articleId: number): Promise<number> {
  const [row] = await db
    .select({ n: count() })
    .from(priceHistory)
    .where(eq(priceHistory.articleId, articleId));
  return row!.n;
}

describe("createArticle", () => {
  it("creates the article with cost history, margin prices and an audit row", async () => {
    const result = await createArticle(
      db,
      input({ code: "  nue001 ", description: "  Malla   plástica  ", supplierId, supplierCode: " X-1 ", cost: "100" }),
      actor,
    );

    const [article] = await db.select().from(articles).where(eq(articles.id, result.id));
    expect(article).toMatchObject({
      code: "NUE001",
      description: "Malla plástica",
      supplierId,
      supplierCode: "X-1",
      vatRate: "21.00",
      cost: "100.00",
      active: true,
    });

    const history = await db
      .select()
      .from(priceHistory)
      .where(eq(priceHistory.articleId, result.id))
      .orderBy(asc(priceHistory.id));
    expect(history).toHaveLength(1 + marginLists.length);
    expect(history.every((row) => row.source === "manual" && row.userId === actor.userId)).toBe(true);
    expect(history[0]).toMatchObject({ priceListId: null, oldPrice: null, newPrice: "100.00" });

    const priceRows = await db.select().from(prices).where(eq(prices.articleId, result.id));
    expect(priceRows).toHaveLength(marginLists.length);
    for (const list of marginLists) {
      expect(priceRows.find((row) => row.priceListId === list.id)?.price).toBe(
        marginPrice("100", list.defaultMargin),
      );
    }

    const audit = await auditOf(result.id);
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ userId: actor.userId, action: "create" });
    expect(audit[0]!.data).toMatchObject({ code: "NUE001", cost: "100.00" });
  });

  it("rejects a code that already exists, ignoring case", async () => {
    const [{ n: before }] = (await db.select({ n: count() }).from(articles)) as [{ n: number }];
    expect(await rejectionCode(createArticle(db, input({ code: "cem001" }), actor))).toBe(
      "article_code_taken",
    );
    expect(await rejectionCode(createArticle(db, input({ code: "NUE001" }), actor))).toBe(
      "article_code_taken",
    );
    const [{ n: after }] = (await db.select({ n: count() }).from(articles)) as [{ n: number }];
    expect(after).toBe(before);
  });

  it("validates the fields", async () => {
    const attempt = (overrides: Partial<ArticleInput>) =>
      rejectionCode(createArticle(db, input({ code: "NUE900", ...overrides }), actor));
    expect(await attempt({ code: "   " })).toBe("article_code_required");
    expect(await attempt({ description: " " })).toBe("article_description_required");
    expect(await attempt({ code: "X".repeat(41) })).toBe("article_code_too_long");
    expect(await attempt({ description: "x".repeat(201) })).toBe("article_description_too_long");
    expect(await attempt({ cost: "-1" })).toBe("invalid_amount");
    expect(await attempt({ cost: "1.005" })).toBe("invalid_amount");
    expect(await attempt({ vatRate: "19" })).toBe("unsupported_vat_rate");
    expect(await attempt({ unitId: 999_999 })).toBe("unit_not_found");
    expect(await attempt({ categoryId: 999_999 })).toBe("category_not_found");
    expect(await attempt({ supplierId: 999_999 })).toBe("supplier_not_found");
    expect(await db.select().from(articles).where(eq(articles.code, "NUE900"))).toEqual([]);
  });
});

describe("code conflicts raised by the database", () => {
  it("are recognized by the name of the unique index, and only that one", async () => {
    const error = await db
      .insert(articles)
      .values({ code: "CEM001", description: "Repetido", unitId, cost: "1" })
      .then(
        () => null,
        (caught: unknown) => caught,
      );
    expect(isUniqueViolation(error, "articles_code_lower_unique")).toBe(true);
    expect(isUniqueViolation(error, "units_code_unique")).toBe(false);
  });
});

describe("updateArticle", () => {
  it("changing the cost writes history and new margin prices; the audit has from and to", async () => {
    const created = await createArticle(db, input({ code: "UPD001", cost: "200" }), actor);
    const historyBefore = await historyCount(created.id);

    const result = await updateArticle(
      db,
      created.id,
      input({ code: "UPD001", cost: "250.50", description: "Artículo con otro nombre" }),
      actor,
    );
    expect(result.priceChanges).toHaveLength(1 + marginLists.length);
    expect(await historyCount(created.id)).toBe(historyBefore + 1 + marginLists.length);

    const detail = await getArticle(db, created.id);
    expect(detail.cost).toBe("250.50");
    expect(detail.description).toBe("Artículo con otro nombre");
    for (const list of marginLists) {
      expect(detail.prices.find((price) => price.priceListId === list.id)?.price).toBe(
        marginPrice("250.50", list.defaultMargin),
      );
    }

    const audit = await auditOf(created.id);
    expect(audit.map((row) => row.action)).toEqual(["create", "update"]);
    expect(audit[1]!.data).toEqual({
      changes: {
        cost: { from: "200.00", to: "250.50" },
        description: { from: "Artículo nuevo", to: "Artículo con otro nombre" },
      },
    });
  });

  it("a change that does not touch the cost writes audit but no price history", async () => {
    const created = await createArticle(db, input({ code: "UPD002" }), actor);
    const historyBefore = await historyCount(created.id);

    await updateArticle(db, created.id, input({ code: "UPD002", active: false, vatRate: "10.5" }), actor);

    expect(await historyCount(created.id)).toBe(historyBefore);
    const audit = await auditOf(created.id);
    expect(audit[1]!.data).toEqual({
      changes: {
        active: { from: true, to: false },
        vatRate: { from: "21.00", to: "10.50" },
      },
    });
  });

  it("only a cost change recomputes the margin prices", async () => {
    const created = await createArticle(db, input({ code: "UPD005", cost: "100" }), actor);
    const list = marginLists[0]!;
    // A margin price that drifted from cost x margin (e.g. imported that way).
    // Wait so its valid_from cannot collide with the price createArticle just wrote
    // (unique on article, list, valid_from at millisecond precision).
    await new Promise((resolve) => setTimeout(resolve, 5));
    await db
      .insert(prices)
      .values({ articleId: created.id, priceListId: list.id, price: "1.00", validFrom: new Date() });
    const historyBefore = await historyCount(created.id);

    const renamed = await updateArticle(
      db,
      created.id,
      input({ code: "UPD005", cost: "100.00", description: "Otro nombre" }),
      actor,
    );
    expect(renamed.priceChanges).toEqual([]);
    expect(await historyCount(created.id)).toBe(historyBefore);
    const drifted = await getArticle(db, created.id);
    expect(drifted.prices.find((price) => price.priceListId === list.id)?.price).toBe("1.00");

    const repriced = await updateArticle(
      db,
      created.id,
      input({ code: "UPD005", cost: "110", description: "Otro nombre" }),
      actor,
    );
    expect(repriced.priceChanges).toContainEqual({
      priceListId: list.id,
      oldPrice: "1.00",
      newPrice: marginPrice("110", list.defaultMargin),
    });
  });

  it("saving without changes writes nothing", async () => {
    const created = await createArticle(db, input({ code: "UPD003" }), actor);
    const historyBefore = await historyCount(created.id);
    const result = await updateArticle(db, created.id, input({ code: "upd003", cost: "100.00" }), actor);
    expect(result.priceChanges).toEqual([]);
    expect(await historyCount(created.id)).toBe(historyBefore);
    expect(await auditOf(created.id)).toHaveLength(1);
  });

  it("rejects another article's code and an unknown article", async () => {
    const created = await createArticle(db, input({ code: "UPD004" }), actor);
    expect(
      await rejectionCode(updateArticle(db, created.id, input({ code: "CEM001" }), actor)),
    ).toBe("article_code_taken");
    expect(await rejectionCode(updateArticle(db, 999_999, input({ code: "UPD999" }), actor))).toBe(
      "article_not_found",
    );
    expect((await getArticle(db, created.id)).code).toBe("UPD004");
  });
});

describe("listArticles", () => {
  it("pages the active articles sorted by code, with prices per list", async () => {
    const [{ n: active }] = (await db
      .select({ n: count() })
      .from(articles)
      .where(eq(articles.active, true))) as [{ n: number }];
    expect(active).toBeGreaterThanOrEqual(seededArticles);

    const first = await listArticles(db, { pageSize: 50 });
    expect(first.total).toBe(active);
    expect(first.pageCount).toBe(Math.ceil(active / 50));
    expect(first.rows).toHaveLength(50);
    const codes = first.rows.map((row) => row.code);
    expect(codes).toEqual([...codes].sort());
    expect(first.lists.map((list) => list.name)).toEqual(marginLists.map((list) => list.name));
    for (const row of first.rows.slice(0, 5)) {
      expect(row.prices.map((price) => price.price)).toEqual(
        marginLists.map((list) => marginPrice(row.cost, list.defaultMargin)),
      );
    }

    const second = await listArticles(db, { pageSize: 50, page: 2 });
    expect(second.page).toBe(2);
    expect(second.rows.some((row) => codes.includes(row.code))).toBe(false);

    // A page past the end falls back to the last one.
    const beyond = await listArticles(db, { pageSize: 50, page: 9999 });
    expect(beyond.page).toBe(first.pageCount);
    expect(beyond.rows.length).toBeGreaterThan(0);
  });

  it("searches by code, description words and supplier code, ignoring case and accents", async () => {
    const byCode = await listArticles(db, { search: "cem00" });
    expect(byCode.rows.length).toBeGreaterThan(0);
    expect(byCode.rows.every((row) => row.code.startsWith("CEM00"))).toBe(true);

    const [sample] = await db.select().from(articles).where(eq(articles.code, "LAT001"));
    const bySupplierCode = await listArticles(db, { search: sample!.supplierCode!.toLowerCase() });
    expect(bySupplierCode.rows.map((row) => row.code)).toEqual(["LAT001"]);

    const words = sample!.description.split(" ").slice(0, 2).reverse().join("  ");
    const byWords = await listArticles(db, { search: words });
    expect(byWords.rows.some((row) => row.code === "LAT001")).toBe(true);

    await createArticle(db, input({ code: "ACC001", description: "Caño corrugado ñandú" }), actor);
    expect((await listArticles(db, { search: "cano nandu" })).rows.map((row) => row.code)).toContain(
      "ACC001",
    );

    expect((await listArticles(db, { search: "no-existe-esto" })).total).toBe(0);
    // LIKE wildcards typed by the user are literal ("_" would otherwise match any character).
    expect((await listArticles(db, { search: "_" })).total).toBe(0);
    expect((await listArticles(db, { search: "cem%1" })).total).toBe(0);
  });

  it("filters by supplier and by category including subcategories", async () => {
    const all = await db.select().from(articles).where(eq(articles.active, true));
    const bySupplier = await listArticles(db, { supplierId, pageSize: 200 });
    expect(bySupplier.total).toBe(all.filter((article) => article.supplierId === supplierId).length);
    expect(bySupplier.rows.every((row) => row.supplierId === supplierId)).toBe(true);

    const [parent] = await db
      .select()
      .from(categories)
      .where(isNull(categories.parentId))
      .orderBy(asc(categories.id))
      .limit(1);
    const children = await db.select().from(categories).where(eq(categories.parentId, parent!.id));
    const childIds = children.map((child) => child.id);
    const byParent = await listArticles(db, { categoryId: parent!.id, pageSize: 200 });
    expect(byParent.total).toBe(
      all.filter((article) => article.categoryId !== null && childIds.includes(article.categoryId))
        .length,
    );
    expect(byParent.total).toBeGreaterThan(0);

    expect(await rejectionCode(listArticles(db, { categoryId: 999_999 }))).toBe(
      "category_not_found",
    );
  });

  it("hides inactive articles unless asked", async () => {
    const created = await createArticle(db, input({ code: "INA001", active: false }), actor);
    expect((await listArticles(db, { search: "INA001" })).total).toBe(0);
    const withInactive = await listArticles(db, { search: "INA001", includeInactive: true });
    expect(withInactive.rows.map((row) => row.id)).toEqual([created.id]);
    expect(withInactive.rows[0]!.active).toBe(false);
  });

  it("shows the stock as the sum of the stock movements", async () => {
    const [article] = await db.select().from(articles).where(eq(articles.code, "CEM001"));
    expect((await listArticles(db, { search: "CEM001" })).rows[0]!.stock).toBe("0.000");
    await db.insert(stockMovements).values([
      { articleId: article!.id, quantity: "120.000", reason: "opening" },
      { articleId: article!.id, quantity: "-7.500", reason: "adjustment" },
    ]);
    expect((await listArticles(db, { search: "CEM001" })).rows[0]!.stock).toBe("112.500");
    expect((await getArticle(db, article!.id)).stock).toBe("112.500");
  });
});

describe("getArticle and getArticlePriceHistory", () => {
  it("returns the article with its lists, and its history newest first with who and source", async () => {
    const created = await createArticle(db, input({ code: "HIS001", cost: "10" }), actor);
    await updateArticle(db, created.id, input({ code: "HIS001", cost: "20" }), actor);

    const detail = await getArticle(db, created.id);
    expect(detail).toMatchObject({ code: "HIS001", cost: "20.00", unitId, unitCode: "u" });
    expect(detail.lists).toHaveLength(marginLists.length);

    const history = await getArticlePriceHistory(db, created.id);
    expect(history).toHaveLength(2 * (1 + marginLists.length));
    expect(history.every((entry) => entry.userName === adminName && entry.source === "manual")).toBe(
      true,
    );
    // Newest first: the change to 20 comes before the creation at 10.
    const costEntries = history.filter((entry) => entry.priceListId === null);
    expect(costEntries.map((entry) => [entry.oldPrice, entry.newPrice])).toEqual([
      ["10.00", "20.00"],
      [null, "10.00"],
    ]);
    expect(costEntries[0]!.priceListName).toBeNull();
    expect(
      history.find((entry) => entry.priceListId === marginLists[0]!.id)?.priceListName,
    ).toBe(marginLists[0]!.name);
    expect(history[0]!.createdAt.getTime()).toBeGreaterThanOrEqual(
      history[history.length - 1]!.createdAt.getTime(),
    );
  });

  it("throws article_not_found", async () => {
    expect(await rejectionCode(getArticle(db, 999_999))).toBe("article_not_found");
  });
});
