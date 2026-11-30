import { and, asc, eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { businessDate } from "@/domain/dates";
import type { UserRole } from "@/domain/types";
import { toDecimal } from "@/domain/money";
import { findMoneyFields } from "@/domain/warehouse";
import { t } from "@/i18n/es";
import { newRequestId } from "@/lib/request-id";
import { createInMemoryMockStore, createMockAuthorizer } from "@/server/arca/mock";
import { createSessionToken } from "@/server/auth/session-token";
import {
  accountBalances,
  articles,
  currentStock,
  customers,
  documentItems,
  documents,
  stockMovements,
  users,
} from "@/server/db/schema";
import { createTestDb, type TestDb } from "@/server/db/testing";
import type { Db } from "@/server/db/types";
import { getCounterArticles } from "@/server/services/counter";
import { issueInvoice } from "@/server/services/documents";
import { listCustomersWithStockpile } from "@/server/services/stockpiles";
import {
  getInvoiceForDelivery,
  getWarehouseCustomerStockpile,
  getWarehouseDeliveryNote,
  getWarehouseKardex,
  getWarehouseSummary,
  listWarehouseDeliveryNotes,
  listWarehouseStock,
  listWarehouseStockpileCustomers,
  searchPendingDeliveries,
} from "@/server/services/warehouse";

import { seedMasterData } from "../../../../../scripts/seed/master";

import type { DeliverInvoiceInput } from "./actions";

/**
 * The warehouse's delivery actions (T18) against PGlite with the mock authorizer: role check
 * first (the counter is sent back to its area), zod validation, the chain capacity re-checked
 * by the service, movements written, and NO money in anything the warehouse receives (every
 * page loader of src/server/services/warehouse.ts and every action result).
 */

const SECRET = "test-secret-for-the-warehouse-actions-0123456789";
let sessionToken: string | undefined;

class RedirectSignal extends Error {
  constructor(readonly url: string) {
    super(`redirect:${url}`);
  }
}

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) =>
      name === "corralon_session" && sessionToken !== undefined ? { value: sessionToken } : undefined,
  }),
}));
vi.mock("next/server", () => ({ connection: async () => undefined }));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw new RedirectSignal(url);
  },
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

const harness = vi.hoisted(() => ({ getDb: vi.fn() }));
vi.mock("@/server/db/client", () => ({ getDb: harness.getDb }));

const { deliverInvoiceAction, deliverStockpileFromWarehouse } = await import("./actions");

/** The form's submit: a new request id each time unless one is given (a retry). */
function deliver(input: Omit<DeliverInvoiceInput, "clientRequestId">, clientRequestId = newRequestId()) {
  return deliverInvoiceAction({ ...input, clientRequestId });
}

const store = createInMemoryMockStore();
const arca = () => createMockAuthorizer({ store, failure: { mode: "none" } });

let testDb: TestDb;
let db: Db;
let userIds: Record<UserRole, number>;
let customerId: number;
let stockpileCustomerId: number;
let articleA: { id: number; code: string };
let articleB: { id: number; code: string };
/** Unit prices and totals of the invoices made here: none may reach the warehouse. */
const moneyStrings = new Set<string>();

async function loginAs(role: UserRole) {
  sessionToken = await createSessionToken({ id: userIds[role], name: "Prueba", role }, SECRET);
}

async function stockOf(articleId: number): Promise<string> {
  const [row] = await db.select().from(currentStock).where(eq(currentStock.articleId, articleId));
  return row!.quantity;
}

async function authorizedInvoice(customer: number, quantities: [string, string], isStockpile = false) {
  const invoice = await issueInvoice(
    db,
    arca(),
    {
      customerId: customer,
      items: [
        { articleId: articleA.id, quantity: quantities[0] },
        { articleId: articleB.id, quantity: quantities[1] },
      ],
      paymentTerm: "account",
      isStockpile,
    },
    { userId: userIds.counter },
  );
  expect(invoice.status).toBe("authorized");
  const items = await db
    .select()
    .from(documentItems)
    .where(eq(documentItems.documentId, invoice.id))
    .orderBy(asc(documentItems.id));
  for (const item of items) {
    moneyStrings.add(item.unitPrice);
    for (const value of Object.values(item)) if (typeof value === "string" && /^\d+\.\d{2}$/.test(value)) moneyStrings.add(value);
  }
  return { id: invoice.id, items };
}

/** No money key and no money value of the invoices in what the warehouse would receive. */
function expectNoMoney(label: string, value: unknown) {
  expect(findMoneyFields(value), label).toEqual([]);
  const json = JSON.stringify(value);
  for (const money of moneyStrings) expect(json, `${label} contains ${money}`).not.toContain(`"${money}"`);
}

beforeAll(async () => {
  testDb = await createTestDb();
  db = testDb.db;
  harness.getDb.mockImplementation(() => db);
  await seedMasterData(db);
  const userRows = await db.select({ id: users.id, role: users.role }).from(users);
  userIds = Object.fromEntries(userRows.map((row) => [row.role, row.id])) as Record<UserRole, number>;
  const registered = await db
    .select({ id: customers.id })
    .from(customers)
    .where(and(eq(customers.vatCondition, "vat_registered"), eq(customers.active, true)))
    .orderBy(asc(customers.id))
    .limit(2);
  customerId = registered[0]!.id;
  stockpileCustomerId = registered[1]!.id;
  const rows = await db
    .select({ id: articles.id, code: articles.code })
    .from(articles)
    .where(eq(articles.active, true))
    .orderBy(asc(articles.id))
    .limit(10);
  const priced = (await getCounterArticles(db, { articleIds: rows.map((row) => row.id), customerId })).filter(
    (article) => article.price !== null,
  );
  articleA = rows.find((row) => row.id === priced[0]!.id)!;
  articleB = rows.find((row) => row.id === priced[1]!.id)!;
});

afterAll(async () => {
  await testDb?.close();
});

beforeEach(async () => {
  process.env.SESSION_SECRET = SECRET;
  await loginAs("warehouse");
});

describe("deliverInvoiceAction", () => {
  it("sends the counter back to its own area before reading anything", async () => {
    await loginAs("counter");
    harness.getDb.mockClear();
    await expect(deliver({ invoiceId: 1, lines: [{ itemId: 1, quantity: "1" }] })).rejects.toMatchObject({
      url: "/mostrador",
    });
    await expect(deliverStockpileFromWarehouse({ customerId: 1, items: [{ articleId: 1, quantity: "1" }] })).rejects.toMatchObject({
      url: "/mostrador",
    });
    expect(harness.getDb).not.toHaveBeenCalled();
  });

  it("sends a visitor without session to the login", async () => {
    sessionToken = undefined;
    await expect(deliver({ invoiceId: 1, lines: [{ itemId: 1, quantity: "1" }] })).rejects.toMatchObject({
      url: "/login",
    });
  });

  it("validates the input", async () => {
    expect(await deliver({ invoiceId: 1, lines: [] })).toEqual({
      ok: false,
      error: t("warehouse.deliver.invalidInput"),
    });
    expect(await deliver({ invoiceId: -1, lines: [{ itemId: 1, quantity: "1" }] })).toMatchObject({ ok: false });
    expect(await deliver({ invoiceId: 1, lines: [{ itemId: 1, quantity: "dos" }] })).toEqual({
      ok: false,
      error: t("domainErrors.invalid_quantity"),
    });
    expect(await deliver({ invoiceId: 1, lines: [{ itemId: 1, quantity: "0" }] })).toEqual({
      ok: false,
      error: t("domainErrors.invalid_quantity"),
    });
    expect(await deliver({ invoiceId: 999_999, lines: [{ itemId: 1, quantity: "1" }] })).toEqual({
      ok: false,
      error: t("warehouse.deliver.notAvailable"),
    });
  });

  it("rejects delivering more than what is left, with the Spanish error", async () => {
    const invoice = await authorizedInvoice(customerId, ["10", "4"]);
    const stockBefore = await stockOf(articleA.id);
    const result = await deliver({
      invoiceId: invoice.id,
      lines: [{ itemId: invoice.items[0]!.id, quantity: "10,5" }],
    });
    expect(result).toEqual({
      ok: false,
      error: t("domainErrors.conversion_quantity_exceeded", { code: articleA.code, remaining: "10" }),
    });
    expect(await stockOf(articleA.id)).toBe(stockBefore);
  });

  it("issues a delivery note for the chosen quantities and moves the stock", async () => {
    const invoice = await authorizedInvoice(customerId, ["10", "4"]);
    const [stockA, stockB] = [await stockOf(articleA.id), await stockOf(articleB.id)];
    const result = await deliver({
      invoiceId: invoice.id,
      lines: [{ itemId: invoice.items[0]!.id, quantity: "2,5" }],
      notes: "Retira el chofer",
    });
    if (!result.ok) throw new Error(result.error);
    expect(result.number).toMatch(/^\d{4}-\d{8}$/);
    expect(result.pdfPath).toBe(`/documentos/${result.id}/pdf`);
    expectNoMoney("deliverInvoiceAction", result);

    const movements = await db.select().from(stockMovements).where(eq(stockMovements.documentId, result.id));
    expect(movements.map((row) => [row.articleId, row.quantity, row.reason])).toEqual([[articleA.id, "-2.500", "delivery_note"]]);
    expect(Number(await stockOf(articleA.id))).toBeCloseTo(Number(stockA) - 2.5, 3);
    expect(await stockOf(articleB.id)).toBe(stockB);

    const after = await getInvoiceForDelivery(db, invoice.id);
    expect(after!.lines.map((line) => [line.itemId, line.remaining])).toEqual([
      [invoice.items[0]!.id, "7.500"],
      [invoice.items[1]!.id, "4.000"],
    ]);

    // The rest, then nothing is left: a second tap with the same quantities is rejected.
    const rest = await deliver({
      invoiceId: invoice.id,
      lines: [
        { itemId: invoice.items[0]!.id, quantity: "7,5" },
        { itemId: invoice.items[1]!.id, quantity: "4" },
      ],
    });
    expect(rest.ok).toBe(true);
    const again = await deliver({
      invoiceId: invoice.id,
      lines: [{ itemId: invoice.items[1]!.id, quantity: "4" }],
    });
    expect(again.ok).toBe(false);
    expect((await getInvoiceForDelivery(db, invoice.id))!.lines).toEqual([]);
  });

  it("requires a request id", async () => {
    const invoice = await authorizedInvoice(customerId, ["1", "1"]);
    const input = { invoiceId: invoice.id, lines: [{ itemId: invoice.items[0]!.id, quantity: "1" }] };
    expect(await deliverInvoiceAction(input as DeliverInvoiceInput)).toEqual({
      ok: false,
      error: t("warehouse.deliver.invalidInput"),
    });
  });

  it("the same request id twice (a retry after a network error) gives one delivery note, stock moved once", async () => {
    const invoice = await authorizedInvoice(customerId, ["6", "2"]);
    const stockBefore = await stockOf(articleA.id);
    const requestId = newRequestId();
    const input = { invoiceId: invoice.id, lines: [{ itemId: invoice.items[0]!.id, quantity: "2" }] };
    const first = await deliver(input, requestId);
    const second = await deliver(input, requestId);
    if (!first.ok || !second.ok) throw new Error("delivery failed");
    expect(first.reused).toBe(false);
    expect(second).toMatchObject({ ok: true, id: first.id, number: first.number, pdfPath: first.pdfPath, reused: true });
    expectNoMoney("reused delivery", second);

    const notes = await db.select({ id: documents.id }).from(documents).where(eq(documents.originId, invoice.id));
    expect(notes.map((row) => row.id)).toEqual([first.id]);
    const movements = await db.select().from(stockMovements).where(eq(stockMovements.documentId, first.id));
    expect(movements.map((row) => row.quantity)).toEqual(["-2.000"]);
    expect(Number(await stockOf(articleA.id))).toBeCloseTo(Number(stockBefore) - 2, 3);

    // A new request id is another delivery.
    const third = await deliver(input);
    if (!third.ok) throw new Error(third.error);
    expect(third.reused).toBe(false);
    expect(third.id).not.toBe(first.id);
  });

  it("lets the admin deliver too", async () => {
    await loginAs("admin");
    const invoice = await authorizedInvoice(customerId, ["1", "1"]);
    const result = await deliver({ invoiceId: invoice.id, lines: [{ itemId: invoice.items[1]!.id, quantity: "1" }] });
    expect(result.ok).toBe(true);
  });

  it("does not deliver a stockpile invoice through its chain", async () => {
    const invoice = await authorizedInvoice(stockpileCustomerId, ["3", "2"], true);
    expect(await deliver({ invoiceId: invoice.id, lines: [{ itemId: invoice.items[0]!.id, quantity: "1" }] })).toEqual({
      ok: false,
      error: t("warehouse.deliver.notAvailable"),
    });
  });
});

describe("deliverStockpileFromWarehouse", () => {
  it("delivers part of a stockpile and lowers what is pending", async () => {
    await authorizedInvoice(stockpileCustomerId, ["6", "2"], true);
    const before = await getWarehouseCustomerStockpile(db, stockpileCustomerId);
    const pendingA = before!.articles.find((article) => article.articleId === articleA.id)!.pending;
    const result = await deliverStockpileFromWarehouse({
      customerId: stockpileCustomerId,
      items: [{ articleId: articleA.id, quantity: "1,5" }],
    });
    if (!result.ok) throw new Error(result.error);
    expectNoMoney("deliverStockpileFromWarehouse", result);
    const after = await getWarehouseCustomerStockpile(db, stockpileCustomerId);
    const now = after!.articles.find((article) => article.articleId === articleA.id)!.pending;
    expect(Number(now)).toBeCloseTo(Number(pendingA) - 1.5, 3);
    const movements = await db.select().from(stockMovements).where(eq(stockMovements.documentId, result.id));
    expect(movements.map((row) => row.quantity)).toEqual(["-1.500"]);
  });

  it("rejects withdrawing more than pending", async () => {
    const result = await deliverStockpileFromWarehouse({
      customerId: stockpileCustomerId,
      items: [{ articleId: articleB.id, quantity: "999" }],
    });
    expect(result.ok).toBe(false);
  });
});

/**
 * Account balances, credit limits and stockpile valuations of the test customers, as the DB /
 * the counter's reads return them: none may reach the warehouse either. Zero is skipped (a
 * "0.00" says nothing about a customer).
 */
async function customerMoneyStrings(customerIds: readonly number[]): Promise<string[]> {
  const values: string[] = [];
  const balances = await db
    .select({ balance: accountBalances.balance })
    .from(accountBalances)
    .where(inArray(accountBalances.customerId, [...customerIds]));
  values.push(...balances.map((row) => row.balance));
  const limits = await db
    .select({ creditLimit: customers.creditLimit })
    .from(customers)
    .where(inArray(customers.id, [...customerIds]));
  values.push(...limits.flatMap((row) => (row.creditLimit === null ? [] : [row.creditLimit])));
  const stockpiles = await listCustomersWithStockpile(db, { withValuation: true, pageSize: 100 });
  values.push(
    ...stockpiles.rows
      .filter((row) => customerIds.includes(row.customerId))
      .flatMap((row) => (row.valuation === null ? [] : [row.valuation])),
  );
  return values.filter((value) => !toDecimal(value).isZero());
}

describe("no money for the warehouse", () => {
  it("no page loader returns a price, amount, balance or margin", async () => {
    // Distinctive credit limits, a balance and a stockpile to value, so the checks below bite.
    await db.update(customers).set({ creditLimit: "987654.32" }).where(eq(customers.id, customerId));
    await db.update(customers).set({ creditLimit: "876543.21" }).where(eq(customers.id, stockpileCustomerId));
    await authorizedInvoice(stockpileCustomerId, ["2", "1"], true);
    const invoice = await authorizedInvoice(customerId, ["5", "5"]);
    const delivered = await deliver({ invoiceId: invoice.id, lines: [{ itemId: invoice.items[0]!.id, quantity: "1" }] });
    if (!delivered.ok) throw new Error(delivered.error);
    const today = businessDate();

    const customerMoney = await customerMoneyStrings([customerId, stockpileCustomerId]);
    // Two balances, two credit limits and one stockpile valuation at least.
    expect(customerMoney.length).toBeGreaterThanOrEqual(5);
    for (const value of customerMoney) moneyStrings.add(value);

    const loaded: [string, unknown][] = [
      ["summary", await getWarehouseSummary(db, today)],
      ["pending", await searchPendingDeliveries(db)],
      ["pending search", await searchPendingDeliveries(db, { search: String(invoice.id) })],
      ["invoice", await getInvoiceForDelivery(db, invoice.id)],
      ["stockpile customers", await listWarehouseStockpileCustomers(db)],
      ["stockpile", await getWarehouseCustomerStockpile(db, stockpileCustomerId)],
      ["delivery notes", await listWarehouseDeliveryNotes(db, { date: today })],
      ["delivery note", await getWarehouseDeliveryNote(db, delivered.id)],
      ["stock", await listWarehouseStock(db)],
      ["stock negative", await listWarehouseStock(db, { filter: "negative" })],
      ["stock stockpile", await listWarehouseStock(db, { filter: "stockpile" })],
      ["kardex", await getWarehouseKardex(db, articleA.id)],
    ];
    for (const [label, value] of loaded) {
      expect(value, label).not.toBeNull();
      expectNoMoney(label, value);
    }
    // The loaders really carry data (the check is not vacuous).
    const notes = loaded.find(([label]) => label === "delivery notes")![1] as { rows: unknown[] };
    expect(notes.rows.length).toBeGreaterThan(0);
    const kardex = loaded.find(([label]) => label === "kardex")![1] as { movements: { rows: unknown[] } };
    expect(kardex.movements.rows.length).toBeGreaterThan(0);
    const stockpile = loaded.find(([label]) => label === "stock stockpile")![1] as { rows: { committed: string }[] };
    expect(stockpile.rows.length).toBeGreaterThan(0);
    expect(moneyStrings.size).toBeGreaterThan(0);
  });

  it("a delivery note detail is only for delivery notes", async () => {
    const invoice = await authorizedInvoice(customerId, ["1", "1"]);
    expect(await getWarehouseDeliveryNote(db, invoice.id)).toBeNull();
    expect(await getInvoiceForDelivery(db, 999_999)).toBeNull();
  });
});
