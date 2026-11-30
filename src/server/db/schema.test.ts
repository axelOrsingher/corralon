import Decimal from "decimal.js";
import { eq, inArray, sql } from "drizzle-orm";
import { migrate } from "drizzle-orm/pglite/migrator";
import { drizzle } from "drizzle-orm/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  ARCA_ENVIRONMENTS,
  AUTHORIZATION_OUTCOMES,
  AUTHORIZATION_VERIFICATIONS,
  AUTHORIZER_KINDS,
  CUSTOMER_DOC_TYPES,
  DOCUMENT_LETTERS,
  DOCUMENT_STATUSES,
  DOCUMENT_TYPES,
  MONOTAX_INVOICE_LETTERS,
  PAYMENT_METHODS,
  PAYMENT_TERMS,
  PRICE_HISTORY_SOURCES,
  PRICE_LIST_TYPES,
  STOCK_MOVEMENT_REASONS,
  USER_ROLES,
  VAT_CONDITIONS,
} from "@/domain/types";

import { migrationsFolder } from "./migrate";
import {
  accountBalances,
  accountMovements,
  articles,
  categories,
  company,
  currentStock,
  customers,
  documentAuthorizationAttempts,
  documentItems,
  documents,
  documentSequences,
  paymentApplications,
  payments,
  pendingStockpile,
  stockMovements,
  stockpileMovements,
  units,
  users,
} from "./schema";
import { createTestDb, type TestDb } from "./testing";
import type { Db } from "./types";

let testDb: TestDb;
let db: Db;
let unitId: number;
let userId: number;
let nextCode = 0;

beforeAll(async () => {
  testDb = await createTestDb();
  db = testDb.db;
  [{ id: unitId }] = await db
    .insert(units)
    .values({ code: "u", name: "Unidad" })
    .returning({ id: units.id });
  [{ id: userId }] = await db
    .insert(users)
    .values({ name: "Admin", email: "admin@example.com", passwordHash: "x", role: "admin" })
    .returning({ id: users.id });
});

afterAll(async () => {
  await testDb.close();
});

async function createArticle(): Promise<number> {
  nextCode += 1;
  const [row] = await db
    .insert(articles)
    .values({ code: `ART-${nextCode}`, description: `Article ${nextCode}`, unitId })
    .returning({ id: articles.id });
  return row.id;
}

async function createCustomer(): Promise<number> {
  nextCode += 1;
  const [row] = await db
    .insert(customers)
    .values({ legalName: `Customer ${nextCode}`, vatCondition: "final_consumer" })
    .returning({ id: customers.id });
  return row.id;
}

/** Every message of an error and its `cause` chain (Drizzle wraps the driver error). */
function errorMessages(error: unknown): string {
  const messages: string[] = [];
  for (let current = error; current instanceof Error; current = current.cause) {
    messages.push(current.message);
  }
  return messages.join(" | ");
}

/** Asserts the query is rejected by the database and that the error names `expected`. */
async function expectDbError(query: PromiseLike<unknown>, expected: string): Promise<void> {
  let error: unknown;
  try {
    await query;
  } catch (caught) {
    error = caught;
  }
  expect(error, `expected a database error mentioning "${expected}"`).toBeInstanceOf(Error);
  expect(errorMessages(error)).toContain(expected);
}

/** Exact decimal sum, formatted like Postgres prints a numeric with that scale. */
function sum(values: string[], scale: number): string {
  return values.reduce((acc, value) => acc.plus(value), new Decimal(0)).toFixed(scale);
}

describe("migrations", () => {
  it("create every table and view from scratch", async () => {
    const tables = await testDb.client.query<{ table_name: string }>(
      "select table_name from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE' order by table_name",
    );
    expect(tables.rows.map((row) => row.table_name)).toEqual([
      "account_movements",
      "arca_mock_sequences",
      "arca_mock_vouchers",
      "articles",
      "audit_log",
      "categories",
      "company",
      "customers",
      "document_authorization_attempts",
      "document_items",
      "document_sequences",
      "documents",
      "fiscal_sequence_leases",
      "payment_applications",
      "payments",
      "price_history",
      "price_list_imports",
      "price_lists",
      "prices",
      "stock_movements",
      "stockpile_movements",
      "suppliers",
      "units",
      "users",
    ]);

    const views = await testDb.client.query<{ table_name: string }>(
      "select table_name from information_schema.views where table_schema = 'public' order by table_name",
    );
    expect(views.rows.map((row) => row.table_name)).toEqual([
      "account_balances",
      "current_stock",
      "pending_stockpile",
    ]);
  });

  it("are idempotent: applying them again changes nothing", async () => {
    await expect(
      migrate(drizzle(testDb.client), { migrationsFolder }),
    ).resolves.toBeUndefined();
  });
});

describe("current_stock", () => {
  it("is the sum of stock movements per article", async () => {
    const cement = await createArticle();
    const sand = await createArticle();
    const cementMovements = ["100.000", "-12.500", "-0.125", "40.000", "-127.375"];
    const sandMovements = ["6.000", "-7.250", "0.001"];

    await db.insert(stockMovements).values([
      ...cementMovements.map((quantity, index) => ({
        articleId: cement,
        quantity,
        reason: index === 0 ? ("opening" as const) : ("adjustment" as const),
      })),
      ...sandMovements.map((quantity) => ({
        articleId: sand,
        quantity,
        reason: "purchase" as const,
      })),
    ]);

    const rows = await db
      .select()
      .from(currentStock)
      .where(inArray(currentStock.articleId, [cement, sand]));
    const byArticle = new Map(rows.map((row) => [row.articleId, row.quantity]));

    expect(rows).toHaveLength(2);
    expect(byArticle.get(cement)).toBe(sum(cementMovements, 3));
    expect(byArticle.get(cement)).toBe("0.000");
    // Stock can go negative: the view reports it, it does not clamp.
    expect(byArticle.get(sand)).toBe(sum(sandMovements, 3));
    expect(byArticle.get(sand)).toBe("-1.249");
  });

  it("has a row with 0.000 for an article with no movements", async () => {
    const article = await createArticle();

    const rows = await db.select().from(currentStock).where(eq(currentStock.articleId, article));

    expect(rows).toEqual([{ articleId: article, quantity: "0.000" }]);
  });
});

describe("account_balances", () => {
  it("is the sum of account movements per customer", async () => {
    const builder = await createCustomer();
    const neighbour = await createCustomer();
    const builderMovements = ["150000.10", "-50000.05", "0.01", "-20000.00", "999999999.99"];
    const neighbourMovements = ["1200.50", "-1500.75"];

    await db.insert(accountMovements).values([
      ...builderMovements.map((amount) => ({ customerId: builder, amount })),
      ...neighbourMovements.map((amount) => ({ customerId: neighbour, amount })),
    ]);

    const rows = await db
      .select()
      .from(accountBalances)
      .where(inArray(accountBalances.customerId, [builder, neighbour]));
    const byCustomer = new Map(rows.map((row) => [row.customerId, row.balance]));

    expect(rows).toHaveLength(2);
    expect(byCustomer.get(builder)).toBe(sum(builderMovements, 2));
    expect(byCustomer.get(builder)).toBe("1000080000.05");
    // Negative balance = credit in favour of the customer.
    expect(byCustomer.get(neighbour)).toBe(sum(neighbourMovements, 2));
    expect(byCustomer.get(neighbour)).toBe("-300.25");
  });

  it("has a row with 0.00 for a customer with no movements", async () => {
    const customer = await createCustomer();

    const rows = await db
      .select()
      .from(accountBalances)
      .where(eq(accountBalances.customerId, customer));

    expect(rows).toEqual([{ customerId: customer, balance: "0.00" }]);
  });
});

describe("pending_stockpile", () => {
  it("is the sum of stockpile movements per customer and article", async () => {
    const builder = await createCustomer();
    const neighbour = await createCustomer();
    const cement = await createArticle();
    const bricks = await createArticle();
    const movements = [
      { customerId: builder, articleId: cement, quantity: "200.000" },
      { customerId: builder, articleId: cement, quantity: "-50.000" },
      { customerId: builder, articleId: cement, quantity: "-30.500" },
      { customerId: builder, articleId: bricks, quantity: "5000.000" },
      { customerId: builder, articleId: bricks, quantity: "-1250.250" },
      { customerId: neighbour, articleId: cement, quantity: "10.000" },
      { customerId: neighbour, articleId: cement, quantity: "-4.000" },
      { customerId: neighbour, articleId: cement, quantity: "-6.000" },
    ];

    await db.insert(stockpileMovements).values(movements);

    const rows = await db
      .select()
      .from(pendingStockpile)
      .where(inArray(pendingStockpile.customerId, [builder, neighbour]));
    const pending = (customerId: number, articleId: number) =>
      rows.find((row) => row.customerId === customerId && row.articleId === articleId)?.quantity;
    const expected = (customerId: number, articleId: number) =>
      sum(
        movements
          .filter((m) => m.customerId === customerId && m.articleId === articleId)
          .map((m) => m.quantity),
        3,
      );

    expect(pending(builder, cement)).toBe(expected(builder, cement));
    expect(pending(builder, cement)).toBe("119.500");
    expect(pending(builder, bricks)).toBe(expected(builder, bricks));
    expect(pending(builder, bricks)).toBe("3749.750");
    // Fully delivered: the pair stays in the view with 0.000.
    expect(pending(neighbour, cement)).toBe("0.000");
    // No movements for the pair: no row at all.
    expect(pending(neighbour, bricks)).toBeUndefined();
    expect(rows).toHaveLength(3);
  });

  it("has no rows for a customer with no stockpile movements", async () => {
    const customer = await createCustomer();

    const rows = await db
      .select()
      .from(pendingStockpile)
      .where(eq(pendingStockpile.customerId, customer));

    expect(rows).toEqual([]);
  });
});

describe("constraints and defaults", () => {
  const baseDocument = () => ({
    type: "quote" as const,
    letter: "X" as const,
    pointOfSale: 1,
    date: "2026-11-28",
    userId,
  });

  it("allows many unnumbered documents but rejects a repeated number", async () => {
    const customerId = await createCustomer();

    await db.insert(documents).values([
      { ...baseDocument(), customerId },
      { ...baseDocument(), customerId },
      { ...baseDocument(), customerId, number: 1 },
      // Same number is fine for another type, letter or point of sale.
      { ...baseDocument(), customerId, number: 1, type: "delivery_note" },
      { ...baseDocument(), customerId, number: 1, pointOfSale: 2 },
    ]);

    await expect(
      db.insert(documents).values({ ...baseDocument(), customerId, number: 1 }),
    ).rejects.toThrow();
  });

  it("rejects a repeated article code", async () => {
    await db.insert(articles).values({ code: "DUP", description: "First", unitId });

    await expect(
      db.insert(articles).values({ code: "DUP", description: "Second", unitId }),
    ).rejects.toThrow();
    // Case-insensitive (migration 0001): "dup" is the same code as "DUP".
    await expect(
      db.insert(articles).values({ code: "dup", description: "Third", unitId }),
    ).rejects.toThrow();
  });

  it("rejects a movement for an article that does not exist", async () => {
    await expect(
      db.insert(stockMovements).values({ articleId: 999999, quantity: "1.000", reason: "opening" }),
    ).rejects.toThrow();
  });

  it("defaults the monotax invoice letter to A", async () => {
    const [row] = await db
      .insert(company)
      .values({
        legalName: "Corralón Demo SRL",
        taxId: "30000000007",
        vatCondition: "vat_registered",
        arcaPointOfSale: 1,
      })
      .returning();

    expect(row.monotaxInvoiceLetter).toBe("A");
  });

  it("keeps one counter per type, letter and point of sale", async () => {
    await db.insert(documentSequences).values({ type: "quote", letter: "X", pointOfSale: 1 });

    await expect(
      db.insert(documentSequences).values({ type: "quote", letter: "X", pointOfSale: 1 }),
    ).rejects.toThrow();

    // The row lock T10 will take to number documents works on both drivers.
    const [counter] = await db
      .select()
      .from(documentSequences)
      .where(eq(documentSequences.type, "quote"))
      .for("update");
    expect(counter.lastNumber).toBe(0);
  });
});

describe("enums", () => {
  it("have exactly the literals of src/domain/types.ts", async () => {
    const result = await testDb.client.query<{ name: string; label: string }>(
      "select t.typname as name, e.enumlabel as label from pg_enum e join pg_type t on t.oid = e.enumtypid order by t.typname, e.enumsortorder",
    );
    const byEnum: Record<string, string[]> = {};
    for (const row of result.rows) {
      (byEnum[row.name] ??= []).push(row.label);
    }

    expect(byEnum).toEqual({
      arca_environment: [...ARCA_ENVIRONMENTS],
      authorization_outcome: [...AUTHORIZATION_OUTCOMES],
      authorization_verification: [...AUTHORIZATION_VERIFICATIONS],
      authorizer_kind: [...AUTHORIZER_KINDS],
      customer_doc_type: [...CUSTOMER_DOC_TYPES],
      document_letter: [...DOCUMENT_LETTERS],
      document_status: [...DOCUMENT_STATUSES],
      document_type: [...DOCUMENT_TYPES],
      monotax_invoice_letter: [...MONOTAX_INVOICE_LETTERS],
      payment_method: [...PAYMENT_METHODS],
      payment_term: [...PAYMENT_TERMS],
      price_change_source: [...PRICE_HISTORY_SOURCES],
      price_list_type: [...PRICE_LIST_TYPES],
      stock_movement_reason: [...STOCK_MOVEMENT_REASONS],
      user_role: [...USER_ROLES],
      vat_condition: [...VAT_CONDITIONS],
    });
  });
});

describe("check constraints", () => {
  let customerId: number;
  let articleId: number;
  let quoteId: number;
  let receiptId: number;

  const baseDocument = () => ({
    type: "quote" as const,
    letter: "X" as const,
    pointOfSale: 7,
    date: "2026-11-28",
    customerId,
    userId,
  });

  const baseItem = () => ({
    documentId: quoteId,
    articleId,
    description: "Cemento",
    quantity: "1.000",
    unitId,
    unitPrice: "100.00",
    vatRate: "21.00",
    subtotal: "100.00",
  });

  beforeAll(async () => {
    customerId = await createCustomer();
    articleId = await createArticle();
    [{ id: quoteId }] = await db
      .insert(documents)
      .values(baseDocument())
      .returning({ id: documents.id });
    [{ id: receiptId }] = await db
      .insert(documents)
      .values({ ...baseDocument(), type: "receipt" })
      .returning({ id: documents.id });
  });

  it("an authorized document needs both CAE and number", async () => {
    const invoice = { ...baseDocument(), type: "invoice" as const, letter: "A" as const };
    const authorized = { ...invoice, status: "authorized" as const };

    await expectDbError(db.insert(documents).values(authorized), "documents_authorized_has_cae");
    await expectDbError(
      db.insert(documents).values({ ...authorized, cae: "75000000000001" }),
      "documents_authorized_has_cae",
    );
    await expectDbError(
      db.insert(documents).values({ ...authorized, number: 101 }),
      "documents_authorized_has_cae",
    );

    // Without a CAE the invoice can exist, but only as draft or pending_cae.
    const [pending] = await db
      .insert(documents)
      .values({ ...invoice, status: "pending_cae" })
      .returning({ id: documents.id });
    await expectDbError(
      db.update(documents).set({ status: "authorized" }).where(eq(documents.id, pending.id)),
      "documents_authorized_has_cae",
    );
    await db
      .update(documents)
      .set({ status: "authorized", cae: "75000000000002", number: 102 })
      .where(eq(documents.id, pending.id));
  });

  it("fiscal documents are A or B and internal ones are X", async () => {
    for (const type of ["invoice", "credit_note", "debit_note"] as const) {
      await expectDbError(
        db.insert(documents).values({ ...baseDocument(), type, letter: "X" }),
        "documents_letter_matches_type",
      );
      await db.insert(documents).values([
        { ...baseDocument(), type, letter: "A" },
        { ...baseDocument(), type, letter: "B" },
      ]);
    }
    for (const type of ["quote", "order", "delivery_note", "receipt"] as const) {
      await expectDbError(
        db.insert(documents).values({ ...baseDocument(), type, letter: "A" }),
        "documents_letter_matches_type",
      );
      await expectDbError(
        db.insert(documents).values({ ...baseDocument(), type, letter: "B" }),
        "documents_letter_matches_type",
      );
      await db.insert(documents).values({ ...baseDocument(), type, letter: "X" });
    }
  });

  it("document items need a positive quantity", async () => {
    for (const quantity of ["0.000", "-1.000"]) {
      await expectDbError(
        db.insert(documentItems).values({ ...baseItem(), quantity }),
        "document_items_quantity_positive",
      );
    }
    await db.insert(documentItems).values({ ...baseItem(), quantity: "0.001" });
  });

  it("document items cannot have a negative unit price", async () => {
    await expectDbError(
      db.insert(documentItems).values({ ...baseItem(), unitPrice: "-0.01" }),
      "document_items_unit_price_not_negative",
    );
    await db.insert(documentItems).values({ ...baseItem(), unitPrice: "0.00", subtotal: "0.00" });
  });

  it("document items keep the discount between 0 and 100", async () => {
    for (const discountPct of ["-0.01", "100.01"]) {
      await expectDbError(
        db.insert(documentItems).values({ ...baseItem(), discountPct }),
        "document_items_discount_pct_range",
      );
    }
    await db.insert(documentItems).values([
      { ...baseItem(), discountPct: "0.00" },
      { ...baseItem(), discountPct: "100.00", subtotal: "0.00" },
    ]);
  });

  it("payments need a positive amount", async () => {
    for (const amount of ["0.00", "-10.00"]) {
      await expectDbError(
        db.insert(payments).values({ receiptId, method: "cash", amount }),
        "payments_amount_positive",
      );
    }
    await db.insert(payments).values({ receiptId, method: "cash", amount: "0.01" });
  });

  it("payment applications need a positive amount", async () => {
    for (const amount of ["0.00", "-10.00"]) {
      await expectDbError(
        db.insert(paymentApplications).values({ receiptId, documentId: quoteId, amount }),
        "payment_applications_amount_positive",
      );
    }
    await db.insert(paymentApplications).values({ receiptId, documentId: quoteId, amount: "0.01" });
  });

  it("a numbering counter cannot go below zero", async () => {
    const counter = { type: "receipt" as const, letter: "X" as const, pointOfSale: 7 };
    await expectDbError(
      db.insert(documentSequences).values({ ...counter, lastNumber: -1 }),
      "document_sequences_last_number_not_negative",
    );
    await db.insert(documentSequences).values(counter);
    await expectDbError(
      db
        .update(documentSequences)
        .set({ lastNumber: sql`${documentSequences.lastNumber} - 1` })
        .where(eq(documentSequences.pointOfSale, 7)),
      "document_sequences_last_number_not_negative",
    );
  });

  it("movements cannot be zero", async () => {
    await expectDbError(
      db.insert(stockMovements).values({ articleId, quantity: "0.000", reason: "adjustment" }),
      "stock_movements_quantity_not_zero",
    );
    await expectDbError(
      db.insert(accountMovements).values({ customerId, amount: "0.00" }),
      "account_movements_amount_not_zero",
    );
    await expectDbError(
      db.insert(stockpileMovements).values({ customerId, articleId, quantity: "0.000" }),
      "stockpile_movements_quantity_not_zero",
    );
  });

  it("a category cannot be its own parent", async () => {
    const [parent] = await db
      .insert(categories)
      .values({ name: "Áridos" })
      .returning({ id: categories.id });
    const [child] = await db
      .insert(categories)
      .values({ name: "Arena", parentId: parent.id })
      .returning({ id: categories.id });

    await expectDbError(
      db.update(categories).set({ parentId: child.id }).where(eq(categories.id, child.id)),
      "categories_parent_not_self",
    );
  });

  it("user emails are unique regardless of case", async () => {
    const user = { name: "Other", passwordHash: "x", role: "counter" as const };
    await expectDbError(
      db.insert(users).values({ ...user, email: "Admin@Example.COM" }),
      "users_email_unique",
    );
    await db.insert(users).values({ ...user, email: "other@example.com" });
  });
});

describe("append-only movement tables", () => {
  it("stock_movements rejects UPDATE and DELETE", async () => {
    const articleId = await createArticle();
    const [row] = await db
      .insert(stockMovements)
      .values({ articleId, quantity: "5.000", reason: "opening" })
      .returning({ id: stockMovements.id });

    await expectDbError(
      db.update(stockMovements).set({ quantity: "9.000" }).where(eq(stockMovements.id, row.id)),
      "stock_movements is append-only",
    );
    await expectDbError(
      db.delete(stockMovements).where(eq(stockMovements.id, row.id)),
      "stock_movements is append-only",
    );

    const rows = await db.select().from(stockMovements).where(eq(stockMovements.id, row.id));
    expect(rows.map((movement) => movement.quantity)).toEqual(["5.000"]);
  });

  it("account_movements rejects UPDATE and DELETE", async () => {
    const customerId = await createCustomer();
    const [row] = await db
      .insert(accountMovements)
      .values({ customerId, amount: "1500.00" })
      .returning({ id: accountMovements.id });

    await expectDbError(
      db.update(accountMovements).set({ amount: "1.00" }).where(eq(accountMovements.id, row.id)),
      "account_movements is append-only",
    );
    await expectDbError(
      db.delete(accountMovements).where(eq(accountMovements.id, row.id)),
      "account_movements is append-only",
    );

    const rows = await db.select().from(accountMovements).where(eq(accountMovements.id, row.id));
    expect(rows.map((movement) => movement.amount)).toEqual(["1500.00"]);
  });

  it("stockpile_movements rejects UPDATE and DELETE", async () => {
    const customerId = await createCustomer();
    const articleId = await createArticle();
    const [row] = await db
      .insert(stockpileMovements)
      .values({ customerId, articleId, quantity: "200.000" })
      .returning({ id: stockpileMovements.id });

    await expectDbError(
      db
        .update(stockpileMovements)
        .set({ quantity: "1.000" })
        .where(eq(stockpileMovements.id, row.id)),
      "stockpile_movements is append-only",
    );
    await expectDbError(
      db.delete(stockpileMovements).where(eq(stockpileMovements.id, row.id)),
      "stockpile_movements is append-only",
    );

    const rows = await db
      .select()
      .from(stockpileMovements)
      .where(eq(stockpileMovements.id, row.id));
    expect(rows.map((movement) => movement.quantity)).toEqual(["200.000"]);
  });

  it("a mistake is fixed with a compensating movement", async () => {
    const articleId = await createArticle();
    await db.insert(stockMovements).values([
      { articleId, quantity: "5.000", reason: "opening" },
      { articleId, quantity: "-5.000", reason: "adjustment" },
    ]);

    const rows = await db.select().from(currentStock).where(eq(currentStock.articleId, articleId));
    expect(rows).toEqual([{ articleId, quantity: "0.000" }]);
  });
});

describe("only drafts change (migration 0002)", () => {
  let customerId: number;
  let articleId: number;
  let number = 500;

  beforeAll(async () => {
    customerId = await createCustomer();
    articleId = await createArticle();
  });

  async function createDocument(
    values: Partial<typeof documents.$inferInsert> = {},
  ): Promise<number> {
    const [row] = await db
      .insert(documents)
      .values({
        type: "invoice",
        letter: "A",
        pointOfSale: 9,
        date: "2026-11-28",
        customerId,
        userId,
        netAmount: "100.00",
        vatAmount: "21.00",
        total: "121.00",
        ...values,
      })
      .returning({ id: documents.id });
    await db.insert(documentItems).values({
      documentId: row.id,
      articleId,
      description: "Cemento",
      quantity: "1.000",
      unitId,
      unitPrice: "100.00",
      vatRate: "21.00",
      subtotal: "100.00",
    });
    return row.id;
  }

  const itemOf = async (documentId: number) =>
    (await db.select().from(documentItems).where(eq(documentItems.documentId, documentId)))[0]!;

  it("a draft and its items can be changed and deleted", async () => {
    const id = await createDocument();
    const item = await itemOf(id);
    await db.update(documentItems).set({ quantity: "2.000" }).where(eq(documentItems.id, item.id));
    await db.update(documents).set({ total: "242.00", notes: "x" }).where(eq(documents.id, id));
    await db.delete(documentItems).where(eq(documentItems.documentId, id));
    await db.delete(documents).where(eq(documents.id, id));
    expect(await db.select().from(documents).where(eq(documents.id, id))).toHaveLength(0);
  });

  it("items of a document that is not a draft cannot be updated or deleted", async () => {
    for (const status of ["issued", "pending_cae", "authorized", "voided"] as const) {
      const isInternal = status === "issued";
      number += 1;
      const id = await createDocument(
        isInternal
          ? { type: "quote", letter: "X", status, number }
          : {
              status,
              // A voided fiscal document keeps no number (migration 0003).
              number: status === "voided" ? null : number,
              cae: status === "authorized" ? "70000000000001" : null,
            },
      );
      const item = await itemOf(id);
      await expectDbError(
        db.update(documentItems).set({ quantity: "9.000" }).where(eq(documentItems.id, item.id)),
        `document_items of a ${status} document cannot be changed`,
      );
      await expectDbError(
        db.delete(documentItems).where(eq(documentItems.id, item.id)),
        `document_items of a ${status} document cannot be changed`,
      );
    }
  });

  it("a document that is not a draft cannot be deleted nor go back to draft", async () => {
    const id = await createDocument({ type: "quote", letter: "X", status: "issued", number: 900 });
    await expectDbError(
      db.delete(documents).where(eq(documents.id, id)),
      "a issued document cannot be deleted",
    );
    await expectDbError(
      db.update(documents).set({ status: "draft" }).where(eq(documents.id, id)),
      "cannot go back to draft",
    );
  });

  it("an issued document keeps its content; it can still be voided", async () => {
    const id = await createDocument({ type: "quote", letter: "X", status: "issued", number: 901 });
    for (const change of [
      { total: "1.00" },
      { customerId: await createCustomer() },
      { notes: "otra cosa" },
      { number: 999 },
      { date: "2026-11-01" },
      { type: "order" as const },
    ]) {
      await expectDbError(
        db.update(documents).set(change).where(eq(documents.id, id)),
        "cannot be changed",
      );
    }
    await db.update(documents).set({ status: "voided" }).where(eq(documents.id, id));
    await expectDbError(
      db.update(documents).set({ status: "issued" }).where(eq(documents.id, id)),
      "voided is a final status",
    );
  });

  it("pending_cae -> authorized sets number, date and CAE; then everything is fixed", async () => {
    const id = await createDocument({ status: "pending_cae" });
    await expectDbError(
      db.update(documents).set({ total: "1.00" }).where(eq(documents.id, id)),
      "the content of a pending_cae document cannot be changed",
    );
    await db
      .update(documents)
      .set({ status: "authorized", number: 77, date: "2026-11-29", cae: "70000000000077", caeDueDate: "2026-12-09" })
      .where(eq(documents.id, id));

    for (const change of [
      { total: "1.00" },
      { letter: "B" as const },
      { number: 78 },
      { date: "2026-11-30" },
      { cae: "70000000000078" },
      { caeDueDate: "2026-12-31" },
    ]) {
      await expectDbError(
        db.update(documents).set(change).where(eq(documents.id, id)),
        "cannot be changed",
      );
    }
    await expectDbError(
      db.update(documents).set({ status: "voided" }).where(eq(documents.id, id)),
      "authorized is a final status",
    );
    await expectDbError(
      db.delete(documents).where(eq(documents.id, id)),
      "a authorized document cannot be deleted",
    );
  });

  it("a pending_cae document rejected by ARCA can be voided", async () => {
    const id = await createDocument({ status: "pending_cae" });
    await db.update(documents).set({ status: "voided" }).where(eq(documents.id, id));
    const [row] = await db.select().from(documents).where(eq(documents.id, id));
    expect(row!.status).toBe("voided");
  });
});

describe("invoicing (migration 0003)", () => {
  let customerId: number;

  beforeAll(async () => {
    customerId = await createCustomer();
  });

  const invoice = (values: Partial<typeof documents.$inferInsert> = {}) => ({
    type: "invoice" as const,
    letter: "B" as const,
    pointOfSale: 11,
    date: "2026-11-28",
    customerId,
    userId,
    ...values,
  });

  it("returns_goods is only for credit notes and payment_term only for invoices", async () => {
    await expectDbError(
      db.insert(documents).values(invoice({ returnsGoods: true })),
      "documents_returns_goods_credit_note",
    );
    await expectDbError(
      db.insert(documents).values(invoice({ type: "credit_note", paymentTerm: "cash" })),
      "documents_payment_term_invoice",
    );
    await db.insert(documents).values([
      invoice({ paymentTerm: "cash" }),
      invoice({ type: "credit_note", returnsGoods: true }),
    ]);
  });

  it("a voided fiscal document keeps no number", async () => {
    await expectDbError(
      db.insert(documents).values(invoice({ status: "voided", number: 1 })),
      "documents_voided_fiscal_without_number",
    );
    await db.insert(documents).values({
      ...invoice(),
      type: "quote",
      letter: "X",
      status: "voided",
      number: 1,
    });
  });

  it("the guard also freezes returns_goods and payment_term outside draft", async () => {
    const [pending] = await db
      .insert(documents)
      .values(invoice({ status: "pending_cae", paymentTerm: "account" }))
      .returning({ id: documents.id });
    await expectDbError(
      db.update(documents).set({ paymentTerm: "cash" }).where(eq(documents.id, pending!.id)),
      "the content of a pending_cae document cannot be changed",
    );
    // Number and date still change while pending_cae (the authorizer numbers it).
    await db
      .update(documents)
      .set({ number: 77, date: "2026-11-29" })
      .where(eq(documents.id, pending!.id));
    const [creditNote] = await db
      .insert(documents)
      .values(invoice({ type: "credit_note", status: "pending_cae" }))
      .returning({ id: documents.id });
    await expectDbError(
      db.update(documents).set({ returnsGoods: true }).where(eq(documents.id, creditNote!.id)),
      "the content of a pending_cae document cannot be changed",
    );
  });

  it("authorization attempts are a log: the attempt never changes and rows are not deleted", async () => {
    const [doc] = await db
      .insert(documents)
      .values(invoice({ status: "pending_cae" }))
      .returning({ id: documents.id });
    await expectDbError(
      db.insert(documentAuthorizationAttempts).values({
        documentId: doc!.id,
        pointOfSale: 11,
        voucherType: 6,
        outcome: "sent",
      }),
      "document_authorization_attempts_sent_has_request",
    );
    const [attempt] = await db
      .insert(documentAuthorizationAttempts)
      .values({
        documentId: doc!.id,
        pointOfSale: 11,
        voucherType: 6,
        number: 5,
        issueDate: "2026-11-29",
        request: { number: 5 },
        outcome: "sent",
      })
      .returning({ id: documentAuthorizationAttempts.id });
    const where = eq(documentAuthorizationAttempts.id, attempt!.id);
    // The answer is filled in once.
    await db.update(documentAuthorizationAttempts).set({ outcome: "unavailable" }).where(where);
    await db.update(documentAuthorizationAttempts).set({ verification: "absent" }).where(where);
    await expectDbError(
      db.update(documentAuthorizationAttempts).set({ verification: "ours" }).where(where),
      "a verification cannot be changed",
    );
    await expectDbError(
      db.update(documentAuthorizationAttempts).set({ request: { number: 6 } }).where(where),
      "the attempt itself cannot be changed",
    );
    await expectDbError(db.delete(documentAuthorizationAttempts).where(where), "cannot be deleted");
  });

  // Migration 0005 (T17): the two hardenings deferred by the T11 review.
  it("a recorded answer is frozen; the CAE only arrives with a first verification ours", async () => {
    const [doc] = await db
      .insert(documents)
      .values(invoice({ status: "pending_cae" }))
      .returning({ id: documents.id });
    const base = {
      documentId: doc!.id,
      pointOfSale: 11,
      voucherType: 6,
      issueDate: "2026-11-29",
      request: { number: 8 },
      authorizer: "real" as const,
      environment: "homologation" as const,
    };
    const [rejected] = await db
      .insert(documentAuthorizationAttempts)
      .values({ ...base, number: 8, outcome: "sent" })
      .returning({ id: documentAuthorizationAttempts.id });
    const where = eq(documentAuthorizationAttempts.id, rejected!.id);
    // While `sent`, the answer is filled in.
    await db
      .update(documentAuthorizationAttempts)
      .set({ outcome: "rejected", errors: [{ code: 1, message: "x" }] })
      .where(where);
    for (const change of [
      { outcome: "authorized" as const },
      { errors: [] },
      { observations: [{ code: 2, message: "y" }] },
      { detail: "other" },
      { unavailableReason: "timeout" },
    ]) {
      await expectDbError(
        db.update(documentAuthorizationAttempts).set(change).where(where),
        "a recorded answer cannot be changed",
      );
    }
    await expectDbError(
      db.update(documentAuthorizationAttempts).set({ cae: "71234567890123" }).where(where),
      "the CAE of a recorded answer cannot be changed",
    );
    // A later lookup that adopts it: verification ours + CAE together (confirmRejectedResend).
    await db
      .update(documentAuthorizationAttempts)
      .set({ verification: "ours", cae: "71234567890123" })
      .where(where);
    await expectDbError(
      db.update(documentAuthorizationAttempts).set({ cae: "79999999999999" }).where(where),
      "the CAE of a recorded answer cannot be changed",
    );
    // Authorizer and environment are part of the attempt.
    await expectDbError(
      db.update(documentAuthorizationAttempts).set({ environment: "production" }).where(where),
      "the attempt itself cannot be changed",
    );
    // An environment only for the real authorizer.
    await expectDbError(
      db.insert(documentAuthorizationAttempts).values({ ...base, number: 9, outcome: "sent", authorizer: "mock" }),
      "document_authorization_attempts_environment_real",
    );
    // An `absent` verification does not bring a CAE.
    const [unknown] = await db
      .insert(documentAuthorizationAttempts)
      .values({ ...base, number: 10, outcome: "unavailable" })
      .returning({ id: documentAuthorizationAttempts.id });
    await expectDbError(
      db
        .update(documentAuthorizationAttempts)
        .set({ verification: "absent", cae: "71234567890123" })
        .where(eq(documentAuthorizationAttempts.id, unknown!.id)),
      "the CAE of a recorded answer cannot be changed",
    );
  });

  it("a pending_cae document only becomes authorized or voided", async () => {
    const [doc] = await db
      .insert(documents)
      .values(invoice({ status: "pending_cae" }))
      .returning({ id: documents.id });
    const where = eq(documents.id, doc!.id);
    await expectDbError(
      db.update(documents).set({ status: "issued" }).where(where),
      "a pending_cae document can only be authorized or voided",
    );
    await expectDbError(db.update(documents).set({ status: "draft" }).where(where), "cannot go back to draft");
    await db.update(documents).set({ status: "voided" }).where(where);
  });
});

describe("transactions through the shared Db type", () => {
  it("rolls back every write when the callback throws", async () => {
    const article = await createArticle();

    await expect(
      db.transaction(async (tx) => {
        await tx
          .insert(stockMovements)
          .values({ articleId: article, quantity: "5.000", reason: "opening" });
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");

    const [{ count }] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(stockMovements)
      .where(eq(stockMovements.articleId, article));
    expect(count).toBe(0);
  });
});
