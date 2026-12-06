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

import { getGenericCustomer } from "./counter";
import {
  createFromOrigin,
  createQuote,
  issueCreditNote,
  issueDeliveryNote,
  issueInvoice,
  issueStockpileDelivery,
  voidDocument,
  voidStockpileDelivery,
} from "./documents";
import { listCustomersWithStockpile } from "./stockpiles";
import { type TodayCandidate, type TodayInbox, getTodayInbox } from "./today";

// The "Hoy" rules over a small history built through the real services, dated with the
// simulated clock (DECISIONES 85) like the demo seed. Each rule is checked at its thresholds.

let testDb: TestDb;
let db: Db;
let actor: { userId: number };
let articleId: number;
let inbox: TodayInbox;

const store = createInMemoryMockStore();
const today = businessDate();
const daysAgo = (days: number) => addDaysToIsoDate(today, -days);
/** 12:00 in Argentina (15:00 UTC) of a business date. */
const noonOf = (date: string) => new Date(`${date}T15:00:00Z`);

const ids: Record<string, number> = {};
/** Invoice ids by name, for the credit note. */
const invoiceIds: Record<string, number> = {};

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

const sorted = (values: number[]) => [...values].sort((a, b) => a - b);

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
  const generic = await getGenericCustomer(db);
  ids.generic = generic!.id;
  // A second generic customer, as an import could leave (`isGenericCustomer`: same name once
  // trimmed and lowercased, no document). It only buys, and nothing in the last 3 weeks: only
  // the generic exclusion keeps it out of "dejó de comprar".
  ids.genericBuyer = await newCustomer(" consumidor   final ");

  for (const [key, name, phone] of [
    ["oldDebtor", "Deudor Viejo", "249 4000001"],
    ["newDebtor", "Deudor Nuevo", null],
    ["debt31", "Deudor 31 días", null],
    ["debt30", "Deudor 30 días", null],
    ["idleStockpile", "Acopio Quieto", "249 4000003"],
    ["freshStockpile", "Acopio Nuevo", null],
    ["idle45", "Acopio 45 días", null],
    ["idle44", "Acopio 44 días", null],
    ["backdated", "Acopio Entrega Atrasada", null],
    ["voidedDelivery", "Acopio Entrega Anulada", null],
    ["cooling", "Cliente Frío", "249 4000004"],
    ["coolingEdge", "Cliente Frío 22 días", null],
    ["quietEdge", "Cliente Compró Hace 21 Días", null],
    ["regular", "Cliente Fiel", null],
    ["occasional", "Cliente Ocasional", null],
    ["withDeliveryNote", "Cliente Con Remito", null],
    ["withQuote", "Cliente Con Presupuesto", null],
    ["withPendingCae", "Cliente Sin CAE", null],
    ["withVoidedQuote", "Cliente Presupuesto Anulado", null],
    ["credited", "Cliente Acreditado", null],
    ["quoteCustomer", "Cliente Presupuesto", "249 4000002"],
  ] as const) {
    ids[key] = await newCustomer(name, phone);
  }

  // Everything dated in the past, oldest first: ARCA (and its mock) rejects an invoice dated
  // before the last one authorized. Every invoice is on account, so the customers who bought
  // 70 days ago are also overdue debtors (more than the 10 candidates read: `truncated`).
  // - Debts: 40 and 31 days old (overdue), 30 and 10 (not yet). The generic customer's would
  //   be the biggest.
  // - Stockpiles: invoiced 50 and 45 days ago and never touched (idle), 44 and 3 days ago (not
  //   yet); one invoiced 60 days ago with a delivery 50 days ago that is voided today. Nothing
  //   in stock: all of them are short.
  // - Cooling: three purchases (70, 50 and 30 days ago; or 22) and nothing since. Not cooling:
  //   bought again 21 or 5 days ago, only twice, one of the three fully credited, or any other
  //   document in the last 3 weeks (delivery note, quote, invoice without CAE).
  const plain = { unitPrice: "200" };
  const threeTimes = ["cooling", "regular", "withDeliveryNote", "withQuote", "withPendingCae", "withVoidedQuote", "credited", "quietEdge"];
  type Step = [days: number, run: () => Promise<unknown>];
  const invoice = (days: number, key: string, options: Parameters<typeof invoiceOn>[2] = plain): Step => [
    days,
    async () => {
      const result = await invoiceOn(daysAgo(days), ids[key]!, options);
      expect(result.status).toBe("authorized");
      invoiceIds[`${key}:${days}`] = result.id;
    },
  ];
  const stockpile = (quantity: string) => ({ quantity, unitPrice: "100", isStockpile: true });
  const steps: Step[] = [
    ...threeTimes.flatMap((key) => [invoice(70, key), invoice(50, key)]),
    ...threeTimes.filter((key) => key !== "quietEdge").map((key) => invoice(30, key)),
    invoice(40, "quietEdge"),
    invoice(21, "quietEdge"),
    invoice(70, "coolingEdge"),
    invoice(50, "coolingEdge"),
    invoice(22, "coolingEdge"),
    invoice(50, "occasional"),
    invoice(30, "occasional"),
    invoice(5, "regular"),
    invoice(70, "generic", { unitPrice: "9000" }),
    invoice(50, "generic", stockpile("1")),
    invoice(70, "genericBuyer"),
    invoice(50, "genericBuyer"),
    invoice(30, "genericBuyer"),
    invoice(40, "oldDebtor", { unitPrice: "5000" }),
    invoice(31, "debt31", { unitPrice: "4000" }),
    invoice(30, "debt30", { unitPrice: "4000" }),
    invoice(10, "newDebtor", {}),
    invoice(60, "voidedDelivery", stockpile("5")),
    invoice(50, "idleStockpile", stockpile("10")),
    invoice(45, "idle45", stockpile("1")),
    invoice(44, "idle44", stockpile("1")),
    invoice(3, "freshStockpile", stockpile("4")),
    invoice(60, "backdated", stockpile("3")),
    [
      50,
      () =>
        withClock(
          () => noonOf(daysAgo(50)),
          async () => {
            const delivery = await issueStockpileDelivery(
              db,
              { customerId: ids.voidedDelivery!, items: [{ articleId, quantity: "2" }] },
              actor,
            );
            ids.stockpileDelivery = delivery.id;
          },
        ),
    ],
    [
      29,
      async () => {
        const now = () => noonOf(daysAgo(29));
        const credit = await withClock(now, () =>
          issueCreditNote(
            db,
            createMockAuthorizer({ store, now }),
            { invoiceId: invoiceIds["credited:30"]!, notes: "Devolución" },
            actor,
            { now },
          ),
        );
        expect(credit.status).toBe("authorized");
      },
    ],
  ];
  // Stable: same-day steps keep the order above (the delivery after its invoice).
  steps.sort((a, b) => b[0] - a[0]);
  for (const [, run] of steps) await run();

  // The delivery voided TODAY: the stockpile moved today, whatever the delivery's date.
  await voidStockpileDelivery(db, ids.stockpileDelivery!, actor, "Se cargó mal");

  // A stockpile delivery typed today with the date it really left, 25 days ago: written today,
  // dated by its document (a retry re-dates an invoice to the day of its CAE, so a back-dated
  // delivery is how a movement gets written after its document's date).
  await issueStockpileDelivery(
    db,
    { customerId: ids.backdated!, date: daysAgo(25), items: [{ articleId, quantity: "1" }] },
    actor,
  );

  // Other activity in the quiet window.
  await issueDeliveryNote(
    db,
    { customerId: ids.withDeliveryNote!, date: daysAgo(5), items: [{ articleId, quantity: "1" }] },
    actor,
  );
  const quoteFor = (customerId: number, date: string) =>
    withClock(
      () => noonOf(today),
      () => createQuote(db, { customerId, date, items: [{ articleId, quantity: "3", unitPrice: "100" }] }, actor),
    );
  await quoteFor(ids.withQuote!, daysAgo(2));
  const voided = await quoteFor(ids.withVoidedQuote!, daysAgo(5));
  await voidDocument(db, voided.id, actor, "Motivo de prueba");

  // Quotes: untouched at 2, 3, 5, 7, 8, 14 and 15 days; 1 and 20 days old; 5 days old already
  // converted to a draft invoice, 5 days old and voided; the generic customer's, 5 days old.
  const quote = (days: number) => quoteFor(ids.quoteCustomer!, daysAgo(days));
  ids.staleQuote = (await quote(5)).id;
  ids.newQuote = (await quote(1)).id;
  ids.oldQuote = (await quote(20)).id;
  ids.convertedQuote = (await quote(5)).id;
  await createFromOrigin(db, { originId: ids.convertedQuote, type: "invoice" }, actor);
  ids.voidedQuote = (await quote(5)).id;
  await voidDocument(db, ids.voidedQuote, actor, "Motivo de prueba");
  for (const days of [2, 3, 7, 8, 14, 15]) ids[`quote${days}`] = (await quote(days)).id;
  await quoteFor(ids.generic, daysAgo(5));

  // An invoice ARCA did not answer: pending CAE (and activity of that customer).
  const pending = await invoiceOn(today, ids.withPendingCae!, { unitPrice: "777", failure: { mode: "unavailable" } });
  expect(pending.status).toBe("pending_cae");

  inbox = await getTodayInbox(db, { today });
}, 240_000);

afterAll(async () => {
  await testDb?.close();
});

describe("getTodayInbox", () => {
  it("proposes chasing only the debts older than 30 days, never the generic customer's", () => {
    const debts = ofKind(inbox.candidates, "overdue_debt");
    const debtors = debts.map((debt) => debt.customerId);
    expect(debtors).toContain(ids.oldDebtor);
    expect(debtors).toContain(ids.debt31);
    expect(debtors).not.toContain(ids.debt30);
    expect(debtors).not.toContain(ids.newDebtor);
    expect(debtors).not.toContain(ids.generic);
    const old = debts.find((debt) => debt.customerId === ids.oldDebtor)!;
    expect(old.oldestOpenDays).toBe(40);
    expect(old.amount).toBe("6050.00");
    expect(old.phone).toBe("249 4000001");
    expect(debts.find((debt) => debt.customerId === ids.debt31)!.oldestOpenDays).toBe(31);
  });

  it("reads at most 10 of a kind and says when there were more", () => {
    expect(ofKind(inbox.candidates, "overdue_debt")).toHaveLength(10);
    expect(inbox.truncated).toBe(true);
  });

  it("follows up the issued quotes 3 to 14 days old that nobody converted, flagging the expired ones", () => {
    const quotes = ofKind(inbox.candidates, "stale_quote");
    expect(sorted(quotes.map((quote) => quote.documentId))).toEqual(
      sorted([ids.quote3!, ids.staleQuote!, ids.quote7!, ids.quote8!, ids.quote14!]),
    );
    const byId = new Map(quotes.map((quote) => [quote.documentId, quote]));
    const five = byId.get(ids.staleQuote!)!;
    expect(five.days).toBe(5);
    expect(five.amount).toBe("363.00");
    expect(five.label).toMatch(/^Presupuesto /);
    expect(five.customerId).toBe(ids.quoteCustomer);
    // Valid through the 7th day after its date; expired from the 8th.
    expect(byId.get(ids.quote3!)!.expired).toBe(false);
    expect(byId.get(ids.quote7!)!.expired).toBe(false);
    expect(byId.get(ids.quote7!)!.validUntil).toBe(today);
    expect(byId.get(ids.quote8!)!.expired).toBe(true);
    expect(byId.get(ids.quote14!)!.expired).toBe(true);
    expect(byId.get(ids.quote14!)!.validUntil).toBe(daysAgo(7));
  });

  it("warns about the stockpiles the stock cannot cover", () => {
    const shortage = ofKind(inbox.candidates, "stockpile_shortage").find((row) => row.articleId === articleId);
    // 10 + 4 + 1 + 1 + 5 (the voided delivery came back) + 1 (generic) + 2 (3 − 1 delivered).
    expect(shortage?.pending).toBe("24.000");
    expect(shortage?.customers).toBe(7);
    expect(shortage?.amount).toBeNull();
  });

  it("finds the stockpiles without movement for 45 days or more, valued at today's price", () => {
    const idle = ofKind(inbox.candidates, "idle_stockpile");
    expect(idle.map((row) => row.customerId)).toEqual([ids.idleStockpile, ids.idle45]);
    expect(idle.map((row) => row.days)).toEqual([50, 45]);
    expect(idle[0]!.pendingArticles).toBe(1);
    expect(Number(idle[0]!.amount)).toBeGreaterThan(0);
  });

  it("dates a voided delivery by the void, the same last movement as the stockpile list", async () => {
    const idle = ofKind(inbox.candidates, "idle_stockpile");
    expect(idle.map((row) => row.customerId)).not.toContain(ids.voidedDelivery);
    const list = await listCustomersWithStockpile(db, { pageSize: 200 });
    const lastOf = (customerId: number) => list.rows.find((row) => row.customerId === customerId)?.lastMovementDate;
    expect(lastOf(ids.voidedDelivery!)).toBe(today);
    // And where the inbox does propose one, both say the same day.
    for (const row of idle) expect(lastOf(row.customerId)).toBe(row.lastMovementDate);
    expect(lastOf(ids.idleStockpile!)).toBe(daysAgo(50));
    // Written today, dated by its document: 25 days ago (not today, as by when it was written).
    expect(lastOf(ids.backdated!)).toBe(daysAgo(25));
    expect(lastOf(ids.idle44!)).toBe(daysAgo(44));
  });

  it("finds the customers who bought 3 times and showed up for nothing in 3 weeks", () => {
    const cooling = ofKind(inbox.candidates, "cooling_customer");
    expect(sorted(cooling.map((row) => row.customerId))).toEqual(
      sorted([ids.cooling!, ids.coolingEdge!, ids.withVoidedQuote!]),
    );
    const frio = cooling.find((row) => row.customerId === ids.cooling)!;
    expect(frio.invoiceCount).toBe(3);
    expect(frio.days).toBe(30);
    expect(frio.purchasesTotal).toBe("726.00");
    // At stake: the average ticket.
    expect(frio.amount).toBe("242.00");
    // 22 days ago is still before the quiet window.
    expect(cooling.find((row) => row.customerId === ids.coolingEdge)!.days).toBe(22);
  });

  it("never calls the generic customer cooling, even when it only bought", () => {
    const cooling = ofKind(inbox.candidates, "cooling_customer").map((row) => row.customerId);
    expect(cooling).not.toContain(ids.genericBuyer);
  });

  it("does not call cooling a customer with any document in the quiet window, or whose purchase was credited", () => {
    const cooling = ofKind(inbox.candidates, "cooling_customer").map((row) => row.customerId);
    for (const key of ["quietEdge", "regular", "occasional", "withDeliveryNote", "withQuote", "withPendingCae", "credited", "generic", "genericBuyer"]) {
      expect(cooling, key).not.toContain(ids[key]);
    }
  });

  it("never proposes the generic customer", () => {
    const aboutCustomers = inbox.candidates.filter(
      (candidate): candidate is Extract<TodayCandidate, { customerId: number }> => "customerId" in candidate,
    );
    expect(aboutCustomers.map((candidate) => candidate.customerId)).not.toContain(ids.generic);
    expect(aboutCustomers.map((candidate) => candidate.customerId)).not.toContain(ids.genericBuyer);
  });

  it("counts the invoices waiting for their CAE in one proposal, shown first", () => {
    const pending = ofKind(inbox.candidates, "pending_cae");
    expect(pending).toHaveLength(1);
    expect(pending[0]!.count).toBe(1);
    expect(selectInboxEntries(inbox.candidates).shown[0]?.kind).toBe("pending_cae");
  });

  it("gives every proposal a unique key", () => {
    expect(new Set(inbox.candidates.map((candidate) => candidate.key)).size).toBe(inbox.candidates.length);
  });
});
