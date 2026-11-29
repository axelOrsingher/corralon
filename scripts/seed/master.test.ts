import Decimal from "decimal.js";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { isValidCuit, isValidDni, marginPrice } from "../../src/domain";
import { verifyPassword } from "../../src/server/auth/password";
import {
  articles,
  categories,
  company,
  customers,
  priceHistory,
  priceListImports,
  priceLists,
  prices,
  suppliers,
  units,
  users,
} from "../../src/server/db/schema";
import { createTestDb, type TestDb } from "../../src/server/db/testing";
import type { Db } from "../../src/server/db/types";

import { buildArticleSeeds } from "./data/articles";
import { GENERIC_FINAL_CONSUMER_NAME } from "./data/customers";
import { type MasterSeedSummary, seedMasterData } from "./master";
import { buildCostSteps, costBeforeIncrease } from "./pricing";
import { createRng } from "./prng";

const NOW = new Date("2026-11-28T15:00:00Z");
const DAY_MS = 24 * 60 * 60 * 1000;

/** round(cost × (1 + margin %)), computed apart from the seed's own helper. */
function expectedMarginPrice(cost: string, margin: string): string {
  return new Decimal(cost)
    .times(new Decimal(1).plus(new Decimal(margin).div(100)))
    .toDecimalPlaces(2, Decimal.ROUND_HALF_UP)
    .toFixed(2);
}

describe("seed pricing helpers", () => {
  it("computes a margin price with decimal arithmetic, rounded half-up", () => {
    expect(marginPrice("8300.00", "35.00")).toBe("11205.00");
    expect(marginPrice("0.33", "45.00")).toBe("0.48"); // 0.4785
    expect(marginPrice("1.30", "25.00")).toBe("1.63"); // 1.625
  });

  it("undoes an increase", () => {
    expect(costBeforeIncrease("106.50", "6.5")).toBe("100.00");
  });

  it("rebuilds cost steps ending at the current cost", () => {
    const at = (day: number) => new Date(NOW.getTime() - day * DAY_MS);
    const steps = buildCostSteps("1100.00", [
      { at: at(150), source: "import", pct: null },
      { at: at(90), source: "import", pct: "10" },
      { at: at(62), source: "manual", pct: "10" },
    ]);
    expect(steps.map((step) => [step.source, step.cost])).toEqual([
      ["import", "909.09"],
      ["import", "1000.00"],
      ["manual", "1100.00"],
    ]);
  });

  it("rejects a subcategory name used under two categories", () => {
    const group = { codePrefix: "AAA", supplier: "materiales", rows: [["Algo", "u", "1"]] } as const;
    const groups = [
      { ...group, category: "Aglomerantes", subcategory: "Varios" },
      { ...group, codePrefix: "BBB", category: "Pinturas", subcategory: "Varios" },
    ];
    expect(() => buildArticleSeeds(groups)).toThrow(/"Varios".*"Aglomerantes".*"Pinturas"/);
    // The same subcategory split in two groups of one category is fine.
    expect(
      buildArticleSeeds([groups[0], { ...groups[1], category: "Aglomerantes" }] as typeof groups),
    ).toHaveLength(2);
    expect(buildArticleSeeds().length).toBeGreaterThan(0);
  });

  it("gives the same sequence for the same seed", () => {
    const a = createRng(7);
    const b = createRng(7);
    const sequence = (rng: typeof a) => Array.from({ length: 5 }, () => rng.int(0, 1000));
    expect(sequence(a)).toEqual(sequence(b));
  });
});

describe("master seed", () => {
  let testDb: TestDb;
  let db: Db;
  let summary: MasterSeedSummary;

  beforeAll(async () => {
    testDb = await createTestDb();
    db = testDb.db;
    summary = await seedMasterData(db, { now: NOW });
  }, 120_000);

  afterAll(async () => {
    await testDb.close();
  });

  const count = async (table: Parameters<Db["$count"]>[0]) => db.$count(table);

  it("loads the expected number of rows and reports them", async () => {
    expect(await count(company)).toBe(1);
    expect(await count(users)).toBe(3);
    expect(await count(units)).toBe(8);
    expect(await count(suppliers)).toBe(5);
    expect(await count(priceLists)).toBe(3);
    expect(await count(customers)).toBe(40);

    const articleCount = await count(articles);
    expect(articleCount).toBeGreaterThanOrEqual(280);
    expect(articleCount).toBeLessThanOrEqual(320);

    expect(summary).toEqual({
      company: 1,
      users: 3,
      units: 8,
      categories: await count(categories),
      suppliers: 5,
      articles: articleCount,
      priceLists: 3,
      prices: await count(prices),
      priceHistory: await count(priceHistory),
      priceListImports: await count(priceListImports),
      customers: 40,
    });
  });

  it("creates the company as a VAT-registered issuer on point of sale 3", async () => {
    const [row] = await db.select().from(company);
    expect(row).toMatchObject({
      vatCondition: "vat_registered",
      arcaPointOfSale: 3,
      monotaxInvoiceLetter: "A",
    });
    expect(isValidCuit(row?.taxId ?? "")).toBe(true);
  });

  it("creates one user per role with the demo password", async () => {
    const rows = await db.select().from(users);
    expect(rows.map((user) => [user.email, user.role]).sort()).toEqual([
      ["admin@corralon.test", "admin"],
      ["deposito@corralon.test", "warehouse"],
      ["mostrador@corralon.test", "counter"],
    ]);
    for (const user of rows) {
      expect(await verifyPassword("demo1234", user.passwordHash)).toBe(true);
    }
  });

  it("uses the unit codes of the data model", async () => {
    const rows = await db.select({ code: units.code }).from(units);
    expect(rows.map((unit) => unit.code).sort()).toEqual(
      ["bag", "bar", "kg", "l", "m", "m2", "m3", "u"].sort(),
    );
  });

  it("builds a two-level category tree with unique names", async () => {
    const rows = await db.select().from(categories);
    const byId = new Map(rows.map((category) => [category.id, category]));
    const parents = rows.filter((category) => category.parentId === null);
    const children = rows.filter((category) => category.parentId !== null);
    expect(parents.length).toBeGreaterThanOrEqual(8);
    expect(children.length).toBeGreaterThan(parents.length);
    for (const child of children) {
      expect(byId.get(child.parentId ?? -1)?.parentId).toBeNull();
    }
    expect(new Set(rows.map((category) => category.name)).size).toBe(rows.length);
  });

  it("gives every supplier and every customer a valid document", async () => {
    const supplierRows = await db.select().from(suppliers);
    for (const supplier of supplierRows) {
      expect(isValidCuit(supplier.taxId ?? ""), supplier.legalName).toBe(true);
    }

    const customerRows = await db.select().from(customers);
    const byCondition = (condition: string) =>
      customerRows.filter((customer) => customer.vatCondition === condition);
    expect(byCondition("vat_registered")).toHaveLength(12);
    expect(byCondition("monotax")).toHaveLength(10);
    expect(byCondition("final_consumer")).toHaveLength(17);
    expect(byCondition("vat_exempt")).toHaveLength(1);
    expect(byCondition("vat_exempt")[0]?.docNumber).toMatch(/^3[03]/);

    const generic = customerRows.filter((customer) => customer.docType === null);
    expect(generic).toHaveLength(1);
    expect(generic[0]).toMatchObject({
      legalName: GENERIC_FINAL_CONSUMER_NAME,
      vatCondition: "final_consumer",
      docNumber: null,
    });

    for (const customer of customerRows) {
      expect(customer.priceListId, customer.legalName).not.toBeNull();
      if (customer.docType === "cuit") {
        expect(isValidCuit(customer.docNumber ?? ""), customer.legalName).toBe(true);
      } else if (customer.docType === "dni") {
        expect(isValidDni(customer.docNumber ?? ""), customer.legalName).toBe(true);
        expect(customer.vatCondition).toBe("final_consumer");
      }
      if (customer.vatCondition !== "final_consumer") {
        expect(customer.docType, customer.legalName).toBe("cuit");
      }
      if (customer.email !== null) {
        expect(customer.email).toMatch(/@example\.com$|\.example\.com$/);
      }
    }

    const documents = [
      ...supplierRows.map((supplier) => supplier.taxId),
      ...customerRows.map((customer) => customer.docNumber).filter((doc) => doc !== null),
    ];
    expect(new Set(documents).size).toBe(documents.length);
  });

  it("gives every article a unique code, a unit, a leaf category, a supplier and a cost", async () => {
    const rows = await db.select().from(articles);
    const categoryRows = await db.select().from(categories);
    const leafIds = new Set(
      categoryRows.filter((category) => category.parentId !== null).map((category) => category.id),
    );

    expect(new Set(rows.map((article) => article.code)).size).toBe(rows.length);
    expect(
      new Set(rows.map((article) => `${article.supplierId}|${article.supplierCode}`)).size,
    ).toBe(rows.length);

    for (const article of rows) {
      expect(article.unitId, article.code).not.toBeNull();
      expect(leafIds.has(article.categoryId ?? -1), article.code).toBe(true);
      expect(article.supplierId, article.code).not.toBeNull();
      expect(article.supplierCode, article.code).toBeTruthy();
      expect(article.vatRate).toBe("21.00");
      expect(new Decimal(article.cost).greaterThan(0), article.code).toBe(true);
    }

    // Every supplier and every unit is actually used.
    expect(new Set(rows.map((article) => article.supplierId)).size).toBe(5);
    expect(new Set(rows.map((article) => article.unitId)).size).toBe(8);
  });

  it("keeps costs in a sensible relation to each other", async () => {
    const rows = await db.select().from(articles);
    const cost = (code: string) => {
      const article = rows.find((candidate) => candidate.code === code);
      if (article === undefined) throw new Error(`Article ${code} not found`);
      return new Decimal(article.cost);
    };
    // A 50 kg cement bag costs between 10 and 25 hollow bricks 12x18x33.
    const ratio = cost("CEM001").div(cost("LHU002"));
    expect(ratio.greaterThan(10) && ratio.lessThan(25)).toBe(true);
    // Rebar gets more expensive with the diameter.
    const rebar = ["HIE001", "HIE002", "HIE003", "HIE004", "HIE005", "HIE006", "HIE007"].map(cost);
    for (let index = 1; index < rebar.length; index += 1) {
      expect(rebar[index]?.greaterThan(rebar[index - 1] ?? 0)).toBe(true);
    }
  });

  it("prices every article in every list at round(cost × (1 + margin))", async () => {
    const listRows = await db.select().from(priceLists);
    expect(listRows.map((list) => [list.name, list.type, list.defaultMargin]).sort()).toEqual([
      ["Contado", "margin", "35.00"],
      ["Cuenta corriente", "margin", "45.00"],
      ["Mayorista / Constructores", "margin", "25.00"],
    ]);

    const articleRows = await db.select().from(articles);
    const priceRows = await db.select().from(prices);

    // Current price = latest valid_from that is not in the future (DECISIONES 26).
    const current = new Map<string, (typeof priceRows)[number]>();
    for (const row of priceRows) {
      expect(row.validFrom.getTime()).toBeLessThanOrEqual(NOW.getTime() - 60 * DAY_MS);
      const key = `${row.articleId}|${row.priceListId}`;
      const known = current.get(key);
      if (known === undefined || row.validFrom > known.validFrom) current.set(key, row);
    }

    expect(current.size).toBe(articleRows.length * listRows.length);
    for (const article of articleRows) {
      for (const list of listRows) {
        const price = current.get(`${article.id}|${list.id}`);
        expect(price?.price, `${article.code} / ${list.name}`).toBe(
          expectedMarginPrice(article.cost, list.defaultMargin ?? ""),
        );
      }
    }
  });

  it("writes price history that reproduces every cost and price", async () => {
    const [admin] = await db.select().from(users).where(sql`${users.role} = 'admin'`);
    const historyRows = await db.select().from(priceHistory).orderBy(priceHistory.id);
    const articleRows = await db.select().from(articles);
    const priceRows = await db.select().from(prices);

    expect(new Set(historyRows.map((row) => row.userId))).toEqual(new Set([admin?.id]));
    expect(new Set(historyRows.map((row) => row.source))).toEqual(new Set(["import", "manual"]));

    // Chained per (article, list): each row starts from the previous row's new price.
    const last = new Map<string, string>();
    for (const row of historyRows) {
      const key = `${row.articleId}|${row.priceListId ?? "cost"}`;
      expect(row.oldPrice, key).toBe(last.get(key) ?? null);
      expect(row.newPrice).not.toBe(row.oldPrice);
      if (row.oldPrice !== null) {
        expect(new Decimal(row.newPrice).greaterThan(row.oldPrice), key).toBe(true);
      }
      last.set(key, row.newPrice);
    }

    // The last cost in the history is the article's cost; one history row per price row.
    for (const article of articleRows) {
      expect(last.get(`${article.id}|cost`), article.code).toBe(article.cost);
    }
    expect(historyRows.filter((row) => row.priceListId !== null)).toHaveLength(priceRows.length);

    // The last price in the history of each (article, list) is the price in force: the
    // `prices` row with the latest valid_from (DECISIONES 26).
    const currentPrices = new Map<string, (typeof priceRows)[number]>();
    for (const row of priceRows) {
      const key = `${row.articleId}|${row.priceListId}`;
      const known = currentPrices.get(key);
      if (known === undefined || row.validFrom > known.validFrom) currentPrices.set(key, row);
    }
    expect(currentPrices.size).toBe(articleRows.length * 3);
    for (const [key, row] of currentPrices) {
      expect(last.get(key), key).toBe(row.price);
    }
    // Nothing else is in the history: one chain per article cost and per current price.
    expect(last.size).toBe(articleRows.length + currentPrices.size);

    // A subset of articles had earlier increases, some of them more than one.
    const costChanges = new Map<number, number>();
    for (const row of historyRows) {
      if (row.priceListId === null) {
        costChanges.set(row.articleId, (costChanges.get(row.articleId) ?? 0) + 1);
      }
    }
    const changed = [...costChanges.values()].filter((changes) => changes > 1).length;
    expect(changed).toBeGreaterThan(30);
    expect(changed).toBeLessThan(articleRows.length);
    expect([...costChanges.values()].some((changes) => changes > 2)).toBe(true);

    const imports = await db.select().from(priceListImports);
    expect(imports).toHaveLength(7);
    expect(imports.every((row) => row.rowCount > 0 && row.userId === admin?.id)).toBe(true);
  });

  it("is deterministic: a second database gets the same data", async () => {
    const other = await createTestDb();
    try {
      await seedMasterData(other.db, { now: NOW });
      const snapshot = async (target: Db) => ({
        articles: await target
          .select({
            code: articles.code,
            description: articles.description,
            supplierCode: articles.supplierCode,
            cost: articles.cost,
          })
          .from(articles)
          .orderBy(articles.id),
        prices: await target
          .select({
            articleId: prices.articleId,
            priceListId: prices.priceListId,
            price: prices.price,
            validFrom: prices.validFrom,
          })
          .from(prices)
          .orderBy(prices.id),
        history: await target
          .select({
            articleId: priceHistory.articleId,
            priceListId: priceHistory.priceListId,
            oldPrice: priceHistory.oldPrice,
            newPrice: priceHistory.newPrice,
            source: priceHistory.source,
            createdAt: priceHistory.createdAt,
          })
          .from(priceHistory)
          .orderBy(priceHistory.id),
        customers: await target
          .select({ legalName: customers.legalName, docNumber: customers.docNumber })
          .from(customers)
          .orderBy(customers.id),
      });
      expect(await snapshot(other.db)).toEqual(await snapshot(db));
    } finally {
      await other.close();
    }
  }, 120_000);

  it("refuses to run on a database that already has data", async () => {
    await expect(seedMasterData(db, { now: NOW })).rejects.toThrow(/empty database/);
    expect(await count(company)).toBe(1);
  });
});
