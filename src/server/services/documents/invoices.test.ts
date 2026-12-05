import { and, asc, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { businessDate } from "@/domain/dates";
import { DomainError, type DomainErrorCode } from "@/domain/errors";
import { toDecimal } from "@/domain/money";
import { calculateDocumentTotals } from "@/domain/totals";
import type { VatCondition } from "@/domain/types";
import {
  createInMemoryMockStore,
  createMockAuthorizer,
  type MockFailure,
} from "@/server/arca/mock";
import { addDays } from "@/server/arca/dates";
import type { AuthorizationRequest, InvoiceAuthorizer } from "@/server/arca/types";
import {
  accountBalances,
  accountMovements,
  arcaMockSequences,
  articles,
  auditLog,
  company,
  customers,
  documentAuthorizationAttempts,
  documentItems,
  documents,
  users,
} from "@/server/db/schema";
import { createTestDb, type TestDb } from "@/server/db/testing";
import type { Db } from "@/server/db/types";

import { seedMasterData } from "../../../../scripts/seed/master";
import { createDbMockStore } from "../arca-mock-store";
import { setMonotaxInvoiceLetter } from "../company";

import {
  type AuthorizedFiscalDocument,
  createFromOrigin,
  createQuote,
  deleteDraft,
  getAuthorizationAttempts,
  getConversionStatus,
  issueCreditNote,
  issueDeliveryNote,
  issueFiscalDraft,
  issueInvoice,
  listPendingAuthorizations,
  retryAllPending,
  retryPendingInvoice,
  updateDraft,
  voidDocument,
} from "./index";

let testDb: TestDb;
let db: Db;
let actor: { userId: number };

/** ARCA's side of the world, shared by every test of the file (numbers keep growing). */
const store = createInMemoryMockStore();
const arca = (failure: MockFailure = { mode: "none" }, now?: () => Date) =>
  createMockAuthorizer({ store, failure, now });

const customerOf: Partial<Record<VatCondition, number>> = {};
let art21: number;
let art105: number;

async function rejection(promise: Promise<unknown>): Promise<DomainError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof DomainError) return error;
    throw error;
  }
  throw new Error("Expected a DomainError, but the call succeeded");
}

async function expectCode(promise: Promise<unknown>, code: DomainErrorCode): Promise<void> {
  expect((await rejection(promise)).code).toBe(code);
}

async function expectDbError(promise: Promise<unknown>, text: string): Promise<void> {
  let error: unknown;
  try {
    await promise;
  } catch (caught) {
    error = caught;
  }
  expect(error).toBeInstanceOf(Error);
  const messages: string[] = [];
  for (let current = error as { message?: string; cause?: unknown } | undefined; current; current = current.cause as typeof current) {
    messages.push(String(current.message));
  }
  expect(messages.join(" | ")).toContain(text);
}

async function balance(customerId: number): Promise<string> {
  const [row] = await db
    .select({ balance: accountBalances.balance })
    .from(accountBalances)
    .where(eq(accountBalances.customerId, customerId));
  return row!.balance;
}

async function movementsOf(documentId: number) {
  return db.select().from(accountMovements).where(eq(accountMovements.documentId, documentId));
}

async function rowOf(documentId: number) {
  const [row] = await db.select().from(documents).where(eq(documents.id, documentId));
  return row!;
}

function vouchersNumbered(voucherType: number, number: number) {
  return store
    .listVouchers()
    .filter((voucher) => voucher.voucherType === voucherType && voucher.number === number);
}

function lastAuthorized(voucherType: number, pointOfSale = 3): Promise<number> {
  return arca().getLastAuthorizedNumber({ pointOfSale, voucherType: voucherType as 1 });
}

const items = () => [
  { articleId: art21, quantity: "10" },
  { articleId: art105, quantity: "2.5", unitPrice: "1234.57", discountPct: "3" },
];

function direct(customerId: number, authorizer: InvoiceAuthorizer = arca(), extra = {}) {
  return issueInvoice(db, authorizer, { customerId, items: items(), paymentTerm: "account", ...extra }, actor);
}

/** Wraps an authorizer and records every request sent. */
function recording(inner: InvoiceAuthorizer): InvoiceAuthorizer & { requests: AuthorizationRequest[] } {
  const requests: AuthorizationRequest[] = [];
  return {
    mode: inner.mode,
    requests,
    getLastAuthorizedNumber: (key) => inner.getLastAuthorizedNumber(key),
    queryVoucher: (key) => inner.queryVoucher(key),
    authorize: (request) => {
      requests.push(request);
      return inner.authorize(request);
    },
  };
}

beforeAll(async () => {
  testDb = await createTestDb();
  db = testDb.db;
  await seedMasterData(db);
  const [admin] = await db.select({ id: users.id }).from(users).where(eq(users.role, "admin"));
  actor = { userId: admin!.id };

  for (const condition of ["vat_registered", "monotax", "final_consumer", "vat_exempt"] as const) {
    const [row] = await db
      .select({ id: customers.id })
      .from(customers)
      .where(and(eq(customers.vatCondition, condition), eq(customers.active, true)))
      .orderBy(asc(customers.id))
      .limit(1);
    customerOf[condition] = row!.id;
  }
  const [a21] = await db
    .select({ id: articles.id })
    .from(articles)
    .where(and(eq(articles.vatRate, "21.00"), eq(articles.active, true)))
    .orderBy(asc(articles.id))
    .limit(1);
  art21 = a21!.id;
  // A 10.5 % article for the per-rate VAT lines (the seed has only 21 %).
  const [a105] = await db
    .update(articles)
    .set({ vatRate: "10.50" })
    .where(eq(articles.id, art21 + 1))
    .returning({ id: articles.id });
  art105 = a105!.id;
}, 120_000);

afterAll(async () => {
  await testDb?.close();
});

describe("letter and numbering", () => {
  it("decides the letter by the customer's VAT condition, never by the input", async () => {
    const ri = await direct(customerOf.vat_registered!);
    const cf = await direct(customerOf.final_consumer!);
    const exempt = await direct(customerOf.vat_exempt!);
    const mono = await direct(customerOf.monotax!);
    expect([ri.letter, cf.letter, exempt.letter, mono.letter]).toEqual(["A", "B", "B", "A"]);
    for (const result of [ri, cf, exempt, mono]) expect(result.status).toBe("authorized");

    await setMonotaxInvoiceLetter(db, { letter: "B" }, actor);
    try {
      expect((await direct(customerOf.monotax!)).letter).toBe("B");
    } finally {
      await setMonotaxInvoiceLetter(db, { letter: "A" }, actor);
    }
  });

  it("takes numbers from the authorizer, sequential per letter and voucher type", async () => {
    const lastA = await lastAuthorized(1);
    const lastB = await lastAuthorized(6);
    const a1 = await direct(customerOf.vat_registered!);
    const b1 = await direct(customerOf.final_consumer!);
    const a2 = await direct(customerOf.vat_registered!);
    const lastCreditA = await lastAuthorized(3);
    await expectCode(
      issueCreditNote(db, arca(), { invoiceId: a2.id, selection: [] }, actor),
      "nothing_left_to_convert",
    );
    const credit = await issueCreditNote(db, arca(), { invoiceId: a2.id }, actor);

    expect([a1.number, a2.number]).toEqual([lastA + 1, lastA + 2]);
    expect(b1.number).toBe(lastB + 1);
    expect(credit.number).toBe(lastCreditA + 1);
    expect(credit.letter).toBe("A");
    // The CAE and its due date come from the authorizer, stored on the document.
    const stored = await rowOf(a1.id);
    expect(stored.cae).toBe(vouchersNumbered(1, a1.number!)[0]!.cae);
    expect(stored.caeDueDate).toBe(addDays(stored.date, 10));
    expect(stored.date).toBe(businessDate());
  });

  it("continues ARCA's numbering, wherever it is (DB-backed mock store)", async () => {
    const dbStore = createDbMockStore(db);
    // ARCA already authorized 41 invoices B on point of sale 5 (another system, or before us)
    // and our documents table knows nothing about them.
    await db.insert(arcaMockSequences).values({ pointOfSale: 5, voucherType: 6, lastNumber: 41, lastIssueDate: "2026-01-02" });
    await db.update(company).set({ arcaPointOfSale: 5 });
    try {
      const dbArca = createMockAuthorizer({ store: dbStore });
      const first = await direct(customerOf.final_consumer!, dbArca);
      const second = await direct(customerOf.final_consumer!, dbArca);
      expect([first.number, second.number]).toEqual([42, 43]);
      expect((await dbStore.listVouchers()).map((voucher) => voucher.number)).toEqual([42, 43]);
      expect(await dbStore.getVoucher({ pointOfSale: 5, voucherType: 6, number: 43 })).toMatchObject({
        total: second.total,
        cae: second.cae,
      });
      expect(await dbStore.getVoucher({ pointOfSale: 5, voucherType: 6, number: 44 })).toBeNull();
    } finally {
      await db.update(company).set({ arcaPointOfSale: 3 });
    }
  });

  it("sends the document's own totals and per-rate VAT", async () => {
    const authorizer = recording(arca());
    const result = await direct(customerOf.vat_registered!, authorizer);
    const stored = await rowOf(result.id);
    const lines = await db.select().from(documentItems).where(eq(documentItems.documentId, result.id));
    const totals = calculateDocumentTotals(lines);
    const [request] = authorizer.requests;
    expect(authorizer.requests).toHaveLength(1);
    expect(request!.amounts).toMatchObject({
      netTaxed: stored.netAmount,
      vat: stored.vatAmount,
      total: stored.total,
    });
    expect(request!.vat).toEqual([
      { aliquotId: 4, base: totals.vatBreakdown[0]!.netAmount, amount: totals.vatBreakdown[0]!.vatAmount },
      { aliquotId: 5, base: totals.vatBreakdown[1]!.netAmount, amount: totals.vatBreakdown[1]!.vatAmount },
    ]);
    expect(request!.customer.docType).toBe(80);
    // The attempt stored the request exactly as sent (contract (a)).
    const [attempt] = await getAuthorizationAttempts(db, result.id);
    expect(attempt).toMatchObject({ outcome: "authorized", number: result.number, cae: result.cae });
    const [raw] = await db
      .select({ request: documentAuthorizationAttempts.request })
      .from(documentAuthorizationAttempts)
      .where(eq(documentAuthorizationAttempts.id, attempt!.id));
    expect(raw!.request).toEqual(request);
  });

  it("an A invoice needs a customer with a valid CUIT; nothing is written otherwise", async () => {
    const [noCuit] = await db
      .insert(customers)
      .values({ legalName: "RI sin CUIT", vatCondition: "vat_registered" })
      .returning({ id: customers.id });
    const before = await db.select({ id: documents.id }).from(documents);
    await expectCode(direct(noCuit!.id), "fiscal_customer_cuit_required");
    expect(await db.select({ id: documents.id }).from(documents)).toHaveLength(before.length);
  });

  it("rejects an invalid payment term", async () => {
    await expectCode(
      direct(customerOf.vat_registered!, arca(), { paymentTerm: "later" }),
      "invalid_payment_term",
    );
  });
});

describe("current account", () => {
  it("an authorized invoice posts one debit for its total and keeps its payment term", async () => {
    const customerId = customerOf.final_consumer!;
    const before = await balance(customerId);
    const seen: AuthorizedFiscalDocument[] = [];
    const result = await issueInvoice(
      db,
      arca(),
      { customerId, items: items(), paymentTerm: "cash" },
      actor,
      { onAuthorized: async (_tx, document) => void seen.push(document) },
    );
    expect(result).toMatchObject({ status: "authorized", paymentTerm: "cash" });
    expect((await movementsOf(result.id)).map((row) => row.amount)).toEqual([result.total]);
    // A cash invoice is cancelled in the same transaction by the receipt of the registered T16
    // hook (DECISIONES 8): its debit is there, the balance does not move.
    expect(toDecimal(await balance(customerId)).minus(before).toFixed(2)).toBe("0.00");
    expect(seen).toEqual([expect.objectContaining({ id: result.id, paymentTerm: "cash", total: result.total })]);
    const actions = await db
      .select({ action: auditLog.action })
      .from(auditLog)
      .where(and(eq(auditLog.entity, "documents"), eq(auditLog.entityId, result.id)))
      .orderBy(asc(auditLog.id));
    expect(actions.map((row) => row.action)).toEqual(["create", "authorize"]);
  });

  it("a total and a partial credit note revert the balance by their amounts, never more", async () => {
    const customerId = customerOf.vat_registered!;
    const invoice = await direct(customerId);
    const afterInvoice = toDecimal(await balance(customerId));
    const [line] = await db
      .select()
      .from(documentItems)
      .where(eq(documentItems.documentId, invoice.id))
      .orderBy(asc(documentItems.id));
    // T12: goods only come back if they were delivered.
    await issueDeliveryNote(db, { originId: invoice.id, selection: [{ originItemId: line!.id, quantity: "4" }] }, actor);

    const partial = await issueCreditNote(
      db,
      arca(),
      { invoiceId: invoice.id, selection: [{ originItemId: line!.id, quantity: "4" }], notes: "Devolución parcial", returnsGoods: true },
      actor,
    );
    expect(partial).toMatchObject({ status: "authorized", letter: "A", returnsGoods: true });
    expect((await movementsOf(partial.id)).map((row) => row.amount)).toEqual([`-${partial.total}`]);
    expect(afterInvoice.minus(await balance(customerId)).toFixed(2)).toBe(partial.total);

    await expectCode(
      issueCreditNote(db, arca(), { invoiceId: invoice.id, selection: [{ originItemId: line!.id, quantity: "6.001" }] }, actor),
      "conversion_quantity_exceeded",
    );

    // "Anular la factura" = credit everything that is left.
    const rest = await issueCreditNote(db, arca(), { invoiceId: invoice.id, notes: "Anulación" }, actor);
    expect(toDecimal(partial.total).plus(rest.total).toFixed(2)).toBe(invoice.total);
    expect(await balance(customerId)).toBe(afterInvoice.minus(invoice.total).toFixed(2));
    await expectCode(issueCreditNote(db, arca(), { invoiceId: invoice.id }, actor), "nothing_left_to_convert");

    const status = await getConversionStatus(db, invoice.id);
    expect(status[0]).toMatchObject({ credited: line!.quantity, returned: "4.000" });
    // The invoice keeps its status: it is reverted, never voided.
    expect((await rowOf(invoice.id)).status).toBe("authorized");
  });

  it("a credit note keeps the invoice letter after the monotax setting flips", async () => {
    const invoice = await direct(customerOf.monotax!);
    expect(invoice.letter).toBe("A");
    await setMonotaxInvoiceLetter(db, { letter: "B" }, actor);
    try {
      const credit = await issueCreditNote(db, arca(), { invoiceId: invoice.id }, actor);
      expect(credit).toMatchObject({ letter: "A", status: "authorized" });
      const authorizer = recording(arca());
      const second = await direct(customerOf.monotax!, authorizer);
      expect(second.letter).toBe("B");
    } finally {
      await setMonotaxInvoiceLetter(db, { letter: "A" }, actor);
    }
  });

  it("only an authorized invoice can be credited", async () => {
    const pending = await direct(customerOf.final_consumer!, arca({ mode: "unavailable" }));
    expect(pending.status).toBe("pending_cae");
    await expectCode(issueCreditNote(db, arca(), { invoiceId: pending.id }, actor), "invalid_conversion");
    const quote = await createQuote(db, { customerId: customerOf.final_consumer!, items: items() }, actor);
    await expectCode(issueCreditNote(db, arca(), { invoiceId: quote.id }, actor), "invalid_conversion");
    // Leave nothing pending for the following tests.
    expect((await retryPendingInvoice(db, arca(), pending.id, actor)).status).toBe("authorized");
  });
});

describe("pending CAE and retries", () => {
  it("ARCA down: pending_cae, no number, no movement; the retry authorizes it and posts once", async () => {
    const result = await direct(customerOf.vat_registered!, arca({ mode: "unavailable" }));
    expect(result).toMatchObject({ status: "pending_cae", number: null, cae: null, unavailableReason: "mock_failure" });
    expect(await movementsOf(result.id)).toHaveLength(0);
    expect(await getAuthorizationAttempts(db, result.id)).toEqual([
      expect.objectContaining({ outcome: "not_sent", number: null, unavailableReason: "mock_failure" }),
    ]);
    const [pending] = (await listPendingAuthorizations(db)).filter((row) => row.id === result.id);
    expect(pending).toMatchObject({ attemptCount: 1, lastAttempt: { outcome: "not_sent" } });

    // Still down: stays pending, nothing voided.
    expect((await retryPendingInvoice(db, arca({ mode: "unavailable" }), result.id, actor)).status).toBe("pending_cae");

    const retried = await retryPendingInvoice(db, arca(), result.id, actor);
    expect(retried.status).toBe("authorized");
    expect(await movementsOf(result.id)).toHaveLength(1);
    // A second retry is a no-op.
    expect((await retryPendingInvoice(db, arca(), result.id, actor)).cae).toBe(retried.cae);
    expect(await movementsOf(result.id)).toHaveLength(1);
    expect((await listPendingAuthorizations(db)).map((row) => row.id)).not.toContain(result.id);
  });

  it("flaky: the answer did not come and ARCA did not authorize; the retry verifies and re-sends", async () => {
    const result = await direct(customerOf.final_consumer!, arca({ mode: "flaky", calls: 1 }));
    expect(result.status).toBe("pending_cae");
    const attempted = result.number!;
    expect(attempted).toBe((await lastAuthorized(6)) + 1);
    expect(vouchersNumbered(6, attempted)).toHaveLength(0);

    const retried = await retryPendingInvoice(db, arca(), result.id, actor);
    expect(retried).toMatchObject({ status: "authorized", number: attempted });
    expect(await movementsOf(result.id)).toHaveLength(1);
    expect((await getAuthorizationAttempts(db, result.id)).map((a) => [a.outcome, a.verification])).toEqual([
      ["unavailable", "absent"],
      ["authorized", null],
    ]);
  });

  it("lost response: the retry adopts the CAE ARCA gave and never sends a second voucher", async () => {
    const authorizer = recording(arca());
    const result = await direct(customerOf.vat_registered!, arca({ mode: "lost_response", calls: 1 }));
    expect(result.status).toBe("pending_cae");
    expect(await movementsOf(result.id)).toHaveLength(0);
    const number = result.number!;
    expect(vouchersNumbered(1, number)).toHaveLength(1);

    const retried = await retryPendingInvoice(db, authorizer, result.id, actor);
    expect(retried).toMatchObject({ status: "authorized", number, cae: vouchersNumbered(1, number)[0]!.cae });
    expect(authorizer.requests).toHaveLength(0); // nothing re-sent
    expect(vouchersNumbered(1, number)).toHaveLength(1);
    expect(store.listVouchers().filter((v) => v.voucherType === 1 && v.total === result.total && v.number >= number)).toHaveLength(1);
    expect(await movementsOf(result.id)).toHaveLength(1);
    expect((await getAuthorizationAttempts(db, result.id))[0]).toMatchObject({ outcome: "unavailable", verification: "ours" });
  });

  it("a rejection after a lost response does not void: the query finds the CAE first", async () => {
    const result = await direct(customerOf.vat_registered!, arca({ mode: "lost_response", calls: 1 }));
    const retried = await retryPendingInvoice(db, arca({ mode: "rejected" }), result.id, actor);
    expect(retried.status).toBe("authorized");
    expect(await movementsOf(result.id)).toHaveLength(1);
  });

  it("ARCA rejects the first send: voided with the reasons, number released, nothing posted", async () => {
    const quote = await createQuote(db, { customerId: customerOf.vat_registered!, items: items() }, actor);
    const before = await lastAuthorized(1);
    const result = await issueInvoice(db, arca({ mode: "rejected" }), { originId: quote.id, paymentTerm: "account" }, actor);
    expect(result).toMatchObject({ status: "voided", number: null, cae: null });
    expect(result.errors).toEqual([expect.objectContaining({ code: 99999 })]);
    expect(await movementsOf(result.id)).toHaveLength(0);
    expect((await getAuthorizationAttempts(db, result.id))[0]).toMatchObject({ outcome: "rejected", number: before + 1 });
    // The number was not used: the next invoice takes it; the quote can be invoiced again.
    const again = await issueInvoice(db, arca(), { originId: quote.id, paymentTerm: "account" }, actor);
    expect(again).toMatchObject({ status: "authorized", number: before + 1 });
  });

  it("a re-send rejected after the query said 'absent' voids only after a confirming lookup", async () => {
    const result = await direct(customerOf.final_consumer!, arca({ mode: "flaky", calls: 1 }));
    const retried = await retryPendingInvoice(db, arca({ mode: "rejected" }), result.id, actor);
    expect(retried.status).toBe("voided");
    // The re-send of the same number was rejected: looked up again (absent) before voiding.
    expect((await getAuthorizationAttempts(db, result.id)).map((a) => [a.outcome, a.verification])).toEqual([
      ["unavailable", "absent"],
      ["rejected", "absent"],
    ]);
  });

  it("a pending invoice holding a number does not block the next one", async () => {
    // X lost its answer but ARCA did not authorize it (flaky): Y takes the number, X is renumbered.
    const x = await direct(customerOf.final_consumer!, arca({ mode: "flaky", calls: 1 }));
    const y = await direct(customerOf.final_consumer!);
    expect(y.number).toBe(x.number);
    expect((await rowOf(x.id)).number).toBeNull();
    const retriedX = await retryPendingInvoice(db, arca(), x.id, actor);
    expect(retriedX.number).toBe(y.number! + 1);

    // X' lost its answer and ARCA DID authorize it: issuing Z adopts X' first, Z gets the next.
    const xPrime = await direct(customerOf.final_consumer!, arca({ mode: "lost_response", calls: 1 }));
    const z = await direct(customerOf.final_consumer!);
    expect((await rowOf(xPrime.id))).toMatchObject({ status: "authorized", number: xPrime.number });
    expect(z.number).toBe(xPrime.number! + 1);
    expect(await movementsOf(xPrime.id)).toHaveLength(1);
  });

  it("two retries clicked at the same time post the movement once", async () => {
    const result = await direct(customerOf.vat_registered!, arca({ mode: "lost_response", calls: 1 }));
    const [first, second] = await Promise.all([
      retryPendingInvoice(db, arca(), result.id, actor),
      retryPendingInvoice(db, arca(), result.id, actor),
    ]);
    expect(first.status).toBe("authorized");
    expect(second.cae).toBe(first.cae);
    expect(await movementsOf(result.id)).toHaveLength(1);
    expect(vouchersNumbered(1, first.number!)).toHaveLength(1);

    const flaky = await direct(customerOf.vat_registered!, arca({ mode: "flaky", calls: 1 }));
    const healthy = arca();
    await Promise.all([1, 2, 3].map(() => retryPendingInvoice(db, healthy, flaky.id, actor)));
    expect(await movementsOf(flaky.id)).toHaveLength(1);
  });

  it("retryAllPending retries everything pending", async () => {
    const a = await direct(customerOf.vat_registered!, arca({ mode: "unavailable" }));
    const b = await direct(customerOf.final_consumer!, arca({ mode: "flaky", calls: 1 }));
    const results = await retryAllPending(db, arca(), actor);
    const byId = new Map(results.map((r) => [r.documentId, r]));
    for (const id of [a.id, b.id]) {
      expect(byId.get(id)).toMatchObject({ ok: true, result: { status: "authorized" } });
    }
    expect(await listPendingAuthorizations(db)).toEqual([]);
  });

  it("a stale pending invoice retried days later is re-dated to the retry day", async () => {
    // Own point of sale, so its later date does not affect the other tests' sequences.
    await db.update(company).set({ arcaPointOfSale: 7 });
    try {
      const today = businessDate();
      const result = await direct(customerOf.final_consumer!, arca({ mode: "flaky", calls: 1 }));
      expect(result).toMatchObject({ status: "pending_cae", date: today, pointOfSale: 7 });

      const later = new Date(Date.now() + 3 * 86_400_000);
      const retried = await retryPendingInvoice(db, arca({ mode: "none" }, () => later), result.id, actor, {
        now: () => later,
      });
      expect(retried).toMatchObject({ status: "authorized", date: addDays(today, 3) });
      expect((await getAuthorizationAttempts(db, result.id)).map((a) => a.issueDate)).toEqual([today, addDays(today, 3)]);
    } finally {
      await db.update(company).set({ arcaPointOfSale: 3 });
    }
  });
});

describe("from a quote, drafts and immutability", () => {
  it("copies the quote items without re-typing and respects what is left", async () => {
    const quote = await createQuote(db, { customerId: customerOf.vat_registered!, items: items() }, actor);
    const quoteItems = await db
      .select()
      .from(documentItems)
      .where(eq(documentItems.documentId, quote.id))
      .orderBy(asc(documentItems.id));
    const partial = await issueInvoice(
      db,
      arca(),
      { originId: quote.id, selection: [{ originItemId: quoteItems[0]!.id, quantity: "4" }], paymentTerm: "account", isStockpile: true },
      actor,
    );
    expect(partial).toMatchObject({ status: "authorized", isStockpile: true, originId: quote.id });
    const [copied] = await db.select().from(documentItems).where(eq(documentItems.documentId, partial.id));
    expect(copied).toMatchObject({
      articleId: quoteItems[0]!.articleId,
      unitPrice: quoteItems[0]!.unitPrice,
      quantity: "4.000",
      originItemId: quoteItems[0]!.id,
    });
    await expectCode(
      issueInvoice(db, arca(), { originId: quote.id, selection: [{ originItemId: quoteItems[0]!.id, quantity: "6.5" }], paymentTerm: "account" }, actor),
      "conversion_quantity_exceeded",
    );
    const rest = await issueInvoice(db, arca(), { originId: quote.id, paymentTerm: "account" }, actor);
    const restItems = await db.select().from(documentItems).where(eq(documentItems.documentId, rest.id)).orderBy(asc(documentItems.id));
    expect(restItems.map((item) => item.quantity)).toEqual(["6.000", "2.500"]);
    await expectCode(issueInvoice(db, arca(), { originId: quote.id, paymentTerm: "account" }, actor), "nothing_left_to_convert");
  });

  it("issues a fiscal draft after re-checking what is left", async () => {
    const quote = await createQuote(db, { customerId: customerOf.final_consumer!, items: [{ articleId: art21, quantity: "5" }] }, actor);
    const draft = await createFromOrigin(db, { originId: quote.id, type: "invoice" }, actor);
    await issueInvoice(db, arca(), { originId: quote.id, selection: undefined, paymentTerm: "cash" }, actor);
    await expectCode(
      issueFiscalDraft(db, arca(), { documentId: draft.id, paymentTerm: "account" }, actor),
      "conversion_quantity_exceeded",
    );
    const other = await createQuote(db, { customerId: customerOf.final_consumer!, items: [{ articleId: art21, quantity: "5" }] }, actor);
    const okDraft = await createFromOrigin(db, { originId: other.id, type: "invoice" }, actor);
    await expectCode(issueFiscalDraft(db, arca(), { documentId: okDraft.id }, actor), "invalid_payment_term");
    const issued = await issueFiscalDraft(db, arca(), { documentId: okDraft.id, paymentTerm: "account" }, actor);
    expect(issued).toMatchObject({ status: "authorized", letter: "B", paymentTerm: "account" });
    expect(await movementsOf(issued.id)).toHaveLength(1);
  });

  it("an authorized invoice cannot be edited, deleted or voided (service and database)", async () => {
    const invoice = await direct(customerOf.vat_registered!);
    await expectCode(
      updateDraft(db, { documentId: invoice.id, items: items() }, actor),
      "authorized_document_requires_credit_note",
    );
    await expectCode(deleteDraft(db, invoice.id, actor), "authorized_document_requires_credit_note");
    await expectCode(voidDocument(db, invoice.id, actor, "Motivo de prueba"), "authorized_document_requires_credit_note");
    await expectDbError(
      db.update(documents).set({ total: "1.00" }).where(eq(documents.id, invoice.id)),
      "cannot be changed",
    );
    await expectDbError(
      db.update(documents).set({ paymentTerm: "cash" }).where(eq(documents.id, invoice.id)),
      "cannot be changed",
    );
    await expectDbError(
      db.update(documents).set({ cae: "70000000000000" }).where(eq(documents.id, invoice.id)),
      "CAE of an authorized document",
    );
    await expectDbError(db.delete(documents).where(eq(documents.id, invoice.id)), "cannot be deleted");
    // Its attempts log cannot be rewritten either.
    await expectDbError(
      db
        .update(documentAuthorizationAttempts)
        .set({ number: 1 })
        .where(eq(documentAuthorizationAttempts.documentId, invoice.id)),
      "the attempt itself cannot be changed",
    );
    await expectDbError(
      db.delete(documentAuthorizationAttempts).where(eq(documentAuthorizationAttempts.documentId, invoice.id)),
      "cannot be deleted",
    );
  });

  it("a voided fiscal document cannot keep a number (database)", async () => {
    const rejected = await direct(customerOf.final_consumer!, arca({ mode: "rejected" }));
    await expectDbError(
      db.update(documents).set({ number: 99_999 }).where(eq(documents.id, rejected.id)),
      "number and date",
    );
  });
});
