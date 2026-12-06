import { and, asc, eq, isNotNull } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { businessDate } from "@/domain/dates";
import { addDaysToIsoDate } from "@/domain/reports";
import { selectInboxEntries } from "@/domain/today-inbox";
import { createInMemoryMockStore, createMockAuthorizer, type MockFailure } from "@/server/arca/mock";
import { withClock } from "@/server/clock";
import { articles, customers, users } from "@/server/db/schema";
import { createTestDb, type TestDb } from "@/server/db/testing";
import type { Db } from "@/server/db/types";

import { seedMasterData } from "../../../scripts/seed/master";

import { createFromOrigin, createQuote, issueInvoice, voidDocument } from "./documents";
import { type TodayCandidate, getTodayInbox } from "./today";

// The "Hoy" rules over a small history built through the real services, dated with the
// simulated clock (DECISIONES 85) like the demo seed.

let testDb: TestDb;
let db: Db;
let actor: { userId: number };
let articleId: number;

const store = createInMemoryMockStore();
const today = businessDate();
const daysAgo = (days: number) => addDaysToIsoDate(today, -days);
/** 12:00 in Argentina (15:00 UTC) of a business date. */
const noonOf = (date: string) => new Date(`${date}T15:00:00Z`);

const ids: Record<string, number> = {};

async function newCustomer(name: string, phone: string | null = null): Promise<number> {
  const [row] = await db
    .insert(customers)
    .values({ legalName: name, vatCondition: "final_consumer", phone })
    .returning({ id: customers.id });
  return row!.id;
}

/** An invoice on account dated `date`, authorized by the mock (or left pending). */
async function invoiceOn(
  date: string,
  customerId: number,
  { quantity = "1", unitPrice = "1000", isStockpile = false, failure = { mode: "none" } as MockFailure } = {},
) {
  const now = () => noonOf(date);
  return withClock(now, () =>
    issueInvoice(
      db,
      createMockAuthorizer({ store, failure, now }),
      { customerId, items: [{ articleId, quantity, unitPrice }], paymentTerm: "account", isStockpile },
      actor,
      { now },
    ),
  );
}

function ofKind<K extends TodayCandidate["kind"]>(candidates: TodayCandidate[], kind: K) {
  return candidates.filter((candidate): candidate is Extract<TodayCandidate, { kind: K }> => candidate.kind === kind);
}

beforeAll(async () => {
  testDb = await createTestDb();
  db = testDb.db;
  await seedMasterData(db);
  const [admin] = await db.select({ id: users.id }).from(users).where(eq(users.role, "admin"));
  actor = { userId: admin!.id };
  const [article] = await db
    .select({ id: articles.id })
    .from(articles)
    .where(and(eq(articles.active, true), isNotNull(articles.categoryId)))
    .orderBy(asc(articles.id))
    .limit(1);
  articleId = article!.id;

  ids.oldDebtor = await newCustomer("Deudor Viejo", "249 4000001");
  ids.newDebtor = await newCustomer("Deudor Nuevo");
  ids.idleStockpile = await newCustomer("Acopio Quieto", "249 4000003");
  ids.freshStockpile = await newCustomer("Acopio Nuevo");
  ids.cooling = await newCustomer("Cliente Frío", "249 4000004");
  ids.regular = await newCustomer("Cliente Fiel");
  ids.occasional = await newCustomer("Cliente Ocasional");

  // The invoices, oldest first: ARCA (and its mock) rejects an invoice dated before the last
  // one authorized.
  // - Debts: one 40 days old (overdue), one 10 days old (not yet).
  // - Stockpiles: one invoiced 50 days ago and never touched (idle), one 3 days ago. Nothing in
  //   stock: both are short.
  // - Cooling: three purchases 70, 50 and 30 days ago and nothing since; another customer bought
  //   again 5 days ago; a third only twice.
  const plain = { unitPrice: "200" };
  const invoices: [number, number, Parameters<typeof invoiceOn>[2]][] = [
    [70, ids.cooling, plain],
    [70, ids.regular, plain],
    [50, ids.cooling, plain],
    [50, ids.regular, plain],
    [50, ids.occasional, plain],
    [50, ids.idleStockpile, { quantity: "10", unitPrice: "100", isStockpile: true }],
    [40, ids.oldDebtor, { unitPrice: "5000" }],
    [30, ids.cooling, plain],
    [30, ids.regular, plain],
    [30, ids.occasional, plain],
    [10, ids.newDebtor, {}],
    [5, ids.regular, plain],
    [3, ids.freshStockpile, { quantity: "4", unitPrice: "100", isStockpile: true }],
  ];
  for (const [days, customerId, options] of invoices) {
    const invoice = await invoiceOn(daysAgo(days), customerId, options);
    expect(invoice.status).toBe("authorized");
  }

  // Quotes: 5 days old and untouched (stale), 1 day old (too new), 20 days old (too old),
  // 5 days old already converted to a draft invoice, 5 days old and voided.
  ids.quoteCustomer = await newCustomer("Cliente Presupuesto", "249 4000002");
  const quote = (date: string) =>
    withClock(
      () => noonOf(today),
      () => createQuote(db, { customerId: ids.quoteCustomer!, date, items: [{ articleId, quantity: "3", unitPrice: "100" }] }, actor),
    );
  ids.staleQuote = (await quote(daysAgo(5))).id;
  ids.newQuote = (await quote(daysAgo(1))).id;
  ids.oldQuote = (await quote(daysAgo(20))).id;
  ids.convertedQuote = (await quote(daysAgo(5))).id;
  await createFromOrigin(db, { originId: ids.convertedQuote, type: "invoice" }, actor);
  ids.voidedQuote = (await quote(daysAgo(5))).id;
  await voidDocument(db, ids.voidedQuote, actor, "Motivo de prueba");

  // An invoice ARCA did not answer: pending CAE.
  const pending = await invoiceOn(today, ids.newDebtor, { unitPrice: "777", failure: { mode: "unavailable" } });
  expect(pending.status).toBe("pending_cae");
}, 120_000);

afterAll(async () => {
  await testDb?.close();
});

describe("getTodayInbox", () => {
  it("proposes chasing only the debts older than 30 days", async () => {
    const { candidates } = await getTodayInbox(db, { today });
    const debts = ofKind(candidates, "overdue_debt");
    const debtors = debts.map((debt) => debt.customerId);
    expect(debtors).toContain(ids.oldDebtor);
    expect(debtors).not.toContain(ids.newDebtor);
    const old = debts.find((debt) => debt.customerId === ids.oldDebtor)!;
    expect(old.oldestOpenDays).toBe(40);
    expect(old.amount).toBe("6050.00");
    expect(old.phone).toBe("249 4000001");
  });

  it("follows up only the issued quotes 3 to 14 days old that nobody converted", async () => {
    const { candidates } = await getTodayInbox(db, { today });
    const quotes = ofKind(candidates, "stale_quote");
    expect(quotes.map((quote) => quote.documentId)).toEqual([ids.staleQuote]);
    expect(quotes[0]!.days).toBe(5);
    expect(quotes[0]!.amount).toBe("363.00");
    expect(quotes[0]!.label).toMatch(/^Presupuesto /);
  });

  it("warns about the stockpiles the stock cannot cover", async () => {
    const { candidates } = await getTodayInbox(db, { today });
    const [shortage] = ofKind(candidates, "stockpile_shortage");
    expect(shortage?.articleId).toBe(articleId);
    expect(shortage?.pending).toBe("14.000");
    expect(shortage?.customers).toBe(2);
    expect(shortage?.amount).toBeNull();
  });

  it("finds the stockpiles without movement for 45 days, valued at today's price", async () => {
    const { candidates } = await getTodayInbox(db, { today });
    const idle = ofKind(candidates, "idle_stockpile");
    expect(idle.map((row) => row.customerId)).toEqual([ids.idleStockpile]);
    expect(idle[0]!.days).toBe(50);
    expect(Number(idle[0]!.amount)).toBeGreaterThan(0);
  });

  it("finds the customers who bought 3 times and stopped for 3 weeks", async () => {
    const { candidates } = await getTodayInbox(db, { today });
    const cooling = ofKind(candidates, "cooling_customer");
    expect(cooling.map((row) => row.customerId)).toEqual([ids.cooling]);
    expect(cooling[0]!.invoiceCount).toBe(3);
    expect(cooling[0]!.days).toBe(30);
    expect(cooling[0]!.purchasesTotal).toBe("726.00");
    // At stake: the average ticket.
    expect(cooling[0]!.amount).toBe("242.00");
  });

  it("counts the invoices waiting for their CAE in one proposal, shown first", async () => {
    const { candidates } = await getTodayInbox(db, { today });
    const pending = ofKind(candidates, "pending_cae");
    expect(pending).toHaveLength(1);
    expect(pending[0]!.count).toBe(1);
    expect(selectInboxEntries(candidates).shown[0]?.kind).toBe("pending_cae");
  });

  it("gives every proposal a unique key", async () => {
    const { candidates } = await getTodayInbox(db, { today });
    expect(new Set(candidates.map((candidate) => candidate.key)).size).toBe(candidates.length);
  });
});
