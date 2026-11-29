import { marginPrice, toMoneyString } from "../../src/domain";
import { hashPassword } from "../../src/server/auth/password";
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
import type { Db } from "../../src/server/db/types";

import { buildArticleSeeds } from "./data/articles";
import {
  COMPANY,
  DEMO_PASSWORD,
  INITIAL_LOAD_DAYS_AGO,
  MANUAL_INCREASE,
  PRICE_LISTS,
  SUPPLIER_INCREASES,
  SUPPLIERS,
  UNITS,
  USERS,
} from "./data/company";
import { CUSTOMERS } from "./data/customers";
import { buildCostSteps, type CostEvent } from "./pricing";
import { createRng } from "./prng";

/** Fixed seed of the pseudo-random choices: every run produces the same demo. */
const RNG_SEED = 20261128;

const DAY_MS = 24 * 60 * 60 * 1000;
/** Rows per INSERT, far below the 65535-parameter limit of the Postgres protocol. */
const CHUNK_SIZE = 500;

export interface MasterSeedOptions {
  /** "Today" of the demo; past price changes are dated relative to it. Defaults to the clock. */
  now?: Date;
}

/** Rows inserted per table. */
export interface MasterSeedSummary {
  company: number;
  users: number;
  units: number;
  categories: number;
  suppliers: number;
  articles: number;
  priceLists: number;
  prices: number;
  priceHistory: number;
  priceListImports: number;
  customers: number;
}

function chunk<T>(rows: readonly T[], size: number = CHUNK_SIZE): T[][] {
  const chunks: T[][] = [];
  for (let start = 0; start < rows.length; start += size) {
    chunks.push(rows.slice(start, start + size));
  }
  return chunks;
}

function requireId<K>(ids: ReadonlyMap<K, number>, key: K, what: string): number {
  const id = ids.get(key);
  if (id === undefined) {
    throw new Error(`Seed data: unknown ${what} "${String(key)}".`);
  }
  return id;
}

/**
 * Loads the master data of the demo (company, users, units, categories, suppliers, articles,
 * price lists with prices and their history, customers) into an empty, migrated database.
 * One transaction: either everything is loaded or nothing is.
 *
 * Deterministic: the data is fixed (scripts/seed/data) and every pseudo-random choice comes
 * from a seeded generator. Only the password salts and the dates relative to `now` change.
 */
export async function seedMasterData(
  db: Db,
  options: MasterSeedOptions = {},
): Promise<MasterSeedSummary> {
  const now = options.now ?? new Date();
  const daysAgo = (days: number) => new Date(now.getTime() - days * DAY_MS);
  const rng = createRng(RNG_SEED);

  const articleSeeds = buildArticleSeeds();
  const passwordHashes = await Promise.all(USERS.map(() => hashPassword(DEMO_PASSWORD)));

  return db.transaction(async (tx) => {
    const existing = await tx.select({ id: company.id }).from(company).limit(1);
    if (existing.length > 0) {
      throw new Error("seedMasterData expects an empty database: run it after a reset.");
    }

    // --- Company and users -------------------------------------------------------------
    await tx.insert(company).values(COMPANY);

    const userRows = await tx
      .insert(users)
      .values(USERS.map((user, index) => ({ ...user, passwordHash: passwordHashes[index] ?? "" })))
      .returning({ id: users.id, role: users.role });
    const adminId = userRows.find((user) => user.role === "admin")?.id;
    if (adminId === undefined) {
      throw new Error("Seed data: there is no admin user.");
    }

    // --- Units, categories, suppliers --------------------------------------------------
    const unitRows = await tx
      .insert(units)
      .values([...UNITS])
      .returning({ id: units.id, code: units.code });
    const unitIds = new Map(unitRows.map((unit) => [unit.code, unit.id]));

    const parentNames = [...new Set(articleSeeds.map((article) => article.category))];
    const parentRows = await tx
      .insert(categories)
      .values(parentNames.map((name) => ({ name })))
      .returning({ id: categories.id, name: categories.name });
    const parentIds = new Map(parentRows.map((category) => [category.name, category.id]));

    // A subcategory name has a single parent (`buildArticleSeeds` throws otherwise).
    const childSeeds = [
      ...new Map(
        articleSeeds.map((article) => [article.subcategory, article.category] as const),
      ).entries(),
    ];
    const childRows = await tx
      .insert(categories)
      .values(
        childSeeds.map(([name, parent]) => ({
          name,
          parentId: requireId(parentIds, parent, "category"),
        })),
      )
      .returning({ id: categories.id, name: categories.name });
    const categoryIds = new Map(childRows.map((category) => [category.name, category.id]));

    const supplierRows = await tx
      .insert(suppliers)
      .values(SUPPLIERS.map(({ legalName, taxId, phone, email }) => ({ legalName, taxId, phone, email })))
      .returning({ id: suppliers.id, taxId: suppliers.taxId });
    const supplierIdByTaxId = new Map(supplierRows.map((supplier) => [supplier.taxId, supplier.id]));
    const supplierIds = new Map(
      SUPPLIERS.map((supplier) => [
        supplier.key,
        requireId(supplierIdByTaxId, supplier.taxId, "supplier"),
      ]),
    );
    const supplierCodePrefixes = new Map(SUPPLIERS.map((s) => [s.key, s.codePrefix]));

    // --- Articles ------------------------------------------------------------------------
    const initialLoadAt = daysAgo(INITIAL_LOAD_DAYS_AGO);
    const usedSupplierCodes = new Set<string>();
    const nextSupplierCode = (prefix: string) => {
      for (;;) {
        const code = `${prefix}${rng.int(10000, 99999)}`;
        if (!usedSupplierCodes.has(code)) {
          usedSupplierCodes.add(code);
          return code;
        }
      }
    };

    const articleValues = articleSeeds.map((article) => ({
      code: article.code,
      description: article.description,
      categoryId: requireId(categoryIds, article.subcategory, "category"),
      unitId: requireId(unitIds, article.unit, "unit"),
      supplierId: requireId(supplierIds, article.supplier, "supplier"),
      supplierCode: nextSupplierCode(supplierCodePrefixes.get(article.supplier) ?? ""),
      vatRate: article.vatRate,
      cost: toMoneyString(article.cost),
      createdAt: initialLoadAt,
    }));
    const articleIds = new Map<string, number>();
    for (const rows of chunk(articleValues)) {
      const inserted = await tx
        .insert(articles)
        .values(rows)
        .returning({ id: articles.id, code: articles.code });
      for (const row of inserted) articleIds.set(row.code, row.id);
    }

    // --- Price lists, prices and history -------------------------------------------------
    const priceListRows = await tx
      .insert(priceLists)
      .values(
        PRICE_LISTS.map((list) => ({
          name: list.name,
          type: "margin" as const,
          defaultMargin: list.margin,
        })),
      )
      .returning({ id: priceLists.id, name: priceLists.name });
    const priceListIdByName = new Map(priceListRows.map((list) => [list.name, list.id]));
    const lists = PRICE_LISTS.map((list) => ({
      ...list,
      id: requireId(priceListIdByName, list.name, "price list"),
    }));
    const priceListIds = new Map(lists.map((list) => [list.key, list.id]));

    const priceValues: (typeof prices.$inferInsert)[] = [];
    const historyValues: (typeof priceHistory.$inferInsert & { createdAt: Date })[] = [];

    for (const article of articleSeeds) {
      const articleId = requireId(articleIds, article.code, "article");

      const events: CostEvent[] = [{ at: initialLoadAt, source: "import", pct: null }];
      for (const increase of SUPPLIER_INCREASES) {
        if (increase.supplier === article.supplier) {
          events.push({ at: daysAgo(increase.daysAgo), source: "import", pct: increase.pct });
        }
      }
      if (rng.next() < MANUAL_INCREASE.share) {
        events.push({
          at: daysAgo(MANUAL_INCREASE.daysAgo),
          source: "manual",
          pct: rng.pick(MANUAL_INCREASE.pcts),
        });
      }
      events.sort((a, b) => a.at.getTime() - b.at.getTime());

      let previousCost: string | null = null;
      const previousPrices = new Map<number, string>();
      for (const step of buildCostSteps(article.cost, events)) {
        // Cost change: price_list_id = null (DECISIONES 6).
        historyValues.push({
          articleId,
          priceListId: null,
          oldPrice: previousCost,
          newPrice: step.cost,
          userId: adminId,
          source: step.source,
          createdAt: step.at,
        });
        previousCost = step.cost;

        for (const list of lists) {
          const price = marginPrice(step.cost, list.margin);
          const previousPrice = previousPrices.get(list.id) ?? null;
          if (price === previousPrice) continue;
          priceValues.push({
            articleId,
            priceListId: list.id,
            price,
            validFrom: step.at,
            createdAt: step.at,
          });
          historyValues.push({
            articleId,
            priceListId: list.id,
            oldPrice: previousPrice,
            newPrice: price,
            userId: adminId,
            source: step.source,
            createdAt: step.at,
          });
          previousPrices.set(list.id, price);
        }
      }
    }

    // Oldest first, so ids follow the order in which the changes happened.
    historyValues.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
    for (const rows of chunk(priceValues)) await tx.insert(prices).values(rows);
    for (const rows of chunk(historyValues)) await tx.insert(priceHistory).values(rows);

    // One import per supplier for the first load, plus the later supplier-list updates.
    const articleCountBySupplier = new Map<string, number>();
    for (const article of articleSeeds) {
      articleCountBySupplier.set(
        article.supplier,
        (articleCountBySupplier.get(article.supplier) ?? 0) + 1,
      );
    }
    const importValues = [
      ...SUPPLIERS.map((supplier) => ({
        supplier: supplier.key,
        fileName: `lista-inicial-${supplier.key}.xlsx`,
        at: initialLoadAt,
      })),
      ...SUPPLIER_INCREASES.map((increase) => ({
        supplier: increase.supplier,
        fileName: increase.fileName,
        at: daysAgo(increase.daysAgo),
      })),
    ].map((row) => ({
      supplierId: requireId(supplierIds, row.supplier, "supplier"),
      fileName: row.fileName,
      rowCount: articleCountBySupplier.get(row.supplier) ?? 0,
      appliedAt: row.at,
      userId: adminId,
      createdAt: row.at,
    }));
    await tx.insert(priceListImports).values(importValues);

    // --- Customers -----------------------------------------------------------------------
    const customerValues = CUSTOMERS.map((customer) => ({
      legalName: customer.legalName,
      docType: customer.doc?.type ?? null,
      docNumber: customer.doc?.number ?? null,
      vatCondition: customer.vatCondition,
      address: customer.address,
      phone: customer.phone,
      email: customer.email,
      priceListId: requireId(priceListIds, customer.priceList, "price list"),
      creditLimit: customer.creditLimit ?? null,
    }));
    await tx.insert(customers).values(customerValues);

    return {
      company: 1,
      users: userRows.length,
      units: unitRows.length,
      categories: parentRows.length + childRows.length,
      suppliers: supplierRows.length,
      articles: articleIds.size,
      priceLists: priceListRows.length,
      prices: priceValues.length,
      priceHistory: historyValues.length,
      priceListImports: importValues.length,
      customers: customerValues.length,
    };
  });
}
