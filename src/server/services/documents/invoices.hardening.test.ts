import { and, asc, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { DomainError } from "@/domain/errors";
import { createInMemoryMockStore, createMockAuthorizer } from "@/server/arca/mock";
import { RealInvoiceAuthorizer } from "@/server/arca/real";
import {
  ArcaUnavailableError,
  type AuthorizationRequest,
  type AuthorizationResult,
  type InvoiceAuthorizer,
} from "@/server/arca/types";
import {
  accountMovements,
  articles,
  customers,
  documentAuthorizationAttempts,
  documents,
  fiscalSequenceLeases,
  paymentApplications,
  users,
} from "@/server/db/schema";
import { createTestDb, type TestDb } from "@/server/db/testing";
import type { Db } from "@/server/db/types";

import { seedMasterData } from "../../../../scripts/seed/master";

import { cashReceiptHook } from "./cash-sales";
import {
  type AuthorizedFiscalDocument,
  createFromOrigin,
  createQuote,
  getAuthorizationAttempts,
  issueCreditNote,
  issueFiscalDraft,
  issueInvoice,
  composeInvoicingHooks,
  defaultInvoicingHooks,
  defaultInvoicingOptions,
  registerInvoicingHook,
  registeredInvoicingHooks,
  resetInvoicingHooks,
  retryAllPending,
  retryPendingInvoice,
  sequenceLeaseSecondsFor,
  unregisterInvoicingHook,
} from "./index";

// Review findings on T11 (DECISIONES 58-60): lost requests that land late, rejected re-sends,
// lease expiry while in flight, failures after the document is saved, the fiscal identity of
// credit notes, the hooks registry and the idempotency key.

let testDb: TestDb;
let db: Db;
let actor: { userId: number };
let article: number;
let registered: number; // vat_registered customer (invoice A)
let finalConsumer: number; // generic final consumer (invoice B)

/** ARCA's side of the world, shared by every test of the file. */
const store = createInMemoryMockStore();
const arca = createMockAuthorizer({ store });
const lostResponse = () => createMockAuthorizer({ store, failure: { mode: "lost_response", calls: 1 } });

/** Each issue uses a different quantity, so every sale has its own total in the mock store. */
let quantity = 1;
function issue(customerId: number, authorizer: InvoiceAuthorizer, options = {}, extra = {}) {
  return issueInvoice(
    db,
    authorizer,
    { customerId, items: [{ articleId: article, quantity: String(quantity++) }], paymentTerm: "account", ...extra },
    actor,
    options,
  );
}

/** An authorizer that behaves like `arca` except for what `over` replaces. */
function wrap(over: Partial<InvoiceAuthorizer>): InvoiceAuthorizer {
  return {
    mode: "mock",
    getLastAuthorizedNumber: (key) => arca.getLastAuthorizedNumber(key),
    queryVoucher: (key) => arca.queryVoucher(key),
    authorize: (request) => arca.authorize(request),
    ...over,
  };
}

function recording(inner: InvoiceAuthorizer): InvoiceAuthorizer & { requests: AuthorizationRequest[] } {
  const requests: AuthorizationRequest[] = [];
  return {
    ...wrap({
      getLastAuthorizedNumber: (key) => inner.getLastAuthorizedNumber(key),
      queryVoucher: (key) => inner.queryVoucher(key),
      authorize: (request) => {
        requests.push(request);
        return inner.authorize(request);
      },
    }),
    requests,
  };
}

const timeout: AuthorizationResult = { status: "unavailable", reason: "timeout" };

/** Vouchers ARCA holds for one sale (type + total; totals are unique in this file). */
function vouchersOf(voucherType: number, total: string) {
  return store.listVouchers().filter((voucher) => voucher.voucherType === voucherType && voucher.total === total);
}

async function movementsOf(documentId: number) {
  return db.select().from(accountMovements).where(eq(accountMovements.documentId, documentId));
}

async function statusOf(documentId: number) {
  const [row] = await db.select().from(documents).where(eq(documents.id, documentId));
  return row!;
}

async function attemptsOf(documentId: number) {
  return (await getAuthorizationAttempts(db, documentId)).map((a) => [a.outcome, a.verification]);
}

async function pendingCount(): Promise<number> {
  return (await db.select({ id: documents.id }).from(documents).where(eq(documents.status, "pending_cae"))).length;
}

beforeAll(async () => {
  testDb = await createTestDb();
  db = testDb.db;
  await seedMasterData(db);
  const [admin] = await db.select({ id: users.id }).from(users).where(eq(users.role, "admin"));
  actor = { userId: admin!.id };
  const [a] = await db
    .select({ id: articles.id })
    .from(articles)
    .where(eq(articles.active, true))
    .orderBy(asc(articles.id))
    .limit(1);
  article = a!.id;
  const [ri] = await db
    .select({ id: customers.id })
    .from(customers)
    .where(and(eq(customers.vatCondition, "vat_registered"), eq(customers.active, true)))
    .orderBy(asc(customers.id))
    .limit(1);
  registered = ri!.id;
  const [cf] = await db.select({ id: customers.id }).from(customers).where(eq(customers.legalName, "Consumidor Final"));
  finalConsumer = cf!.id;
}, 120_000);

afterAll(async () => {
  await testDb?.close();
});

describe("lost requests that land late", () => {
  it("P1: landing between the reconciliation and getLast, it is looked up again and adopted", async () => {
    let ghost: AuthorizationRequest | null = null;
    let first = true;
    const authorizer = wrap({
      getLastAuthorizedNumber: async (key) => {
        if (ghost !== null) {
          await arca.authorize(ghost); // ARCA processes the request that "timed out"
          ghost = null;
        }
        return arca.getLastAuthorizedNumber(key);
      },
      authorize: async (request) => {
        if (first) {
          first = false;
          ghost = request;
          return timeout;
        }
        return arca.authorize(request);
      },
    });
    const sale = await issue(finalConsumer, authorizer);
    expect(sale.status).toBe("pending_cae");

    const retried = await retryPendingInvoice(db, authorizer, sale.id, actor);
    expect(retried).toMatchObject({ status: "authorized", number: sale.number });
    expect(vouchersOf(6, sale.total)).toHaveLength(1);
    expect(await movementsOf(sale.id)).toHaveLength(1);
    // The first lookup said absent; the re-check (a new row) found it.
    expect(await attemptsOf(sale.id)).toEqual([
      ["unavailable", "absent"],
      ["unavailable", "ours"],
    ]);
  });

  it("P2: a rejected re-send is confirmed with a lookup: the voucher is ours, adopted, not voided", async () => {
    let ghost: AuthorizationRequest | null = null;
    let calls = 0;
    const authorizer = wrap({
      authorize: async (request) => {
        calls += 1;
        if (calls === 1) {
          ghost = request;
          return timeout;
        }
        if (ghost !== null) {
          await arca.authorize(ghost); // lands right before the re-send
          ghost = null;
        }
        return arca.authorize(request); // 10016: the number is taken (by our own voucher)
      },
    });
    const sale = await issue(finalConsumer, authorizer);
    const retried = await retryPendingInvoice(db, authorizer, sale.id, actor);
    expect(retried).toMatchObject({ status: "authorized", number: sale.number });
    expect(vouchersOf(6, sale.total)).toHaveLength(1);
    expect(await movementsOf(sale.id)).toHaveLength(1);
    expect(await attemptsOf(sale.id)).toEqual([
      ["unavailable", "absent"],
      ["rejected", "ours"],
    ]);
  });

  it("P2b: if the confirming lookup cannot be made, it stays pending and the next retry adopts it", async () => {
    let ghost: AuthorizationRequest | null = null;
    let calls = 0;
    let down = false;
    const authorizer = wrap({
      queryVoucher: async (key) => {
        if (down) throw new ArcaUnavailableError("network");
        return arca.queryVoucher(key);
      },
      authorize: async (request) => {
        calls += 1;
        if (calls === 1) {
          ghost = request;
          return timeout;
        }
        if (ghost !== null) {
          await arca.authorize(ghost);
          ghost = null;
        }
        const answer = await arca.authorize(request);
        down = true; // ARCA goes away right after rejecting the re-send
        return answer;
      },
    });
    const sale = await issue(finalConsumer, authorizer);
    const stuck = await retryPendingInvoice(db, authorizer, sale.id, actor);
    expect(stuck).toMatchObject({ status: "pending_cae", number: sale.number, unavailableReason: "network" });
    expect(await attemptsOf(sale.id)).toEqual([
      ["unavailable", "absent"],
      ["rejected", null],
      ["unavailable", null], // unknown re-check: looked up first next time
    ]);

    down = false;
    const retried = await retryPendingInvoice(db, recording(arca), sale.id, actor);
    expect(retried).toMatchObject({ status: "authorized", number: sale.number });
    expect(vouchersOf(6, sale.total)).toHaveLength(1);
    expect(await movementsOf(sale.id)).toHaveLength(1);
  });

  it("a first send rejected for content still voids at once (no lookup needed)", async () => {
    const authorizer = recording(createMockAuthorizer({ store, failure: { mode: "rejected" } }));
    let lookups = 0;
    const counting = wrap({
      ...authorizer,
      queryVoucher: (key) => {
        lookups += 1;
        return arca.queryVoucher(key);
      },
    });
    const sale = await issue(registered, counting);
    expect(sale.status).toBe("voided");
    expect(lookups).toBe(0);
  });
});

describe("lease safety", () => {
  it("P3: the lease expires while a request is in flight: the sale ends with exactly one voucher", async () => {
    let open!: () => void;
    const gate = new Promise<void>((resolve) => (open = resolve));
    let landed!: () => void;
    const done = new Promise<void>((resolve) => (landed = resolve));
    const lossy = lostResponse();
    const slow = wrap({
      authorize: async (request) => {
        await gate;
        const answer = await lossy.authorize(request); // authorized at ARCA, answer lost
        landed();
        return answer;
      },
    });
    const first = issue(registered, slow);
    for (let i = 0; i < 300; i += 1) {
      const sent = await db
        .select({ id: documentAuthorizationAttempts.id })
        .from(documentAuthorizationAttempts)
        .where(eq(documentAuthorizationAttempts.outcome, "sent"));
      if (sent.length > 0) break;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    // The holder looks dead (expired lease): another sale takes the sequence over.
    await db.update(fiscalSequenceLeases).set({ expiresAt: new Date(Date.now() - 600_000) });
    const takeover = wrap({
      getLastAuthorizedNumber: async (key) => {
        open();
        await done; // the in-flight request lands after the takeover's lookup said "absent"
        return arca.getLastAuthorizedNumber(key);
      },
    });
    const second = await issue(registered, takeover);
    const sale = await first;

    expect(second.status).toBe("authorized");
    const row = await statusOf(sale.id);
    expect(row.status).toBe("authorized");
    expect(vouchersOf(1, sale.total)).toHaveLength(1);
    expect(vouchersOf(1, sale.total)[0]!.number).toBe(row.number);
    expect(second.number).toBe(row.number! + 1);
    expect(await movementsOf(sale.id)).toHaveLength(1);

    // Nothing left to do: a retry neither sends nor posts again.
    const again = recording(arca);
    expect((await retryPendingInvoice(db, again, sale.id, actor)).status).toBe("authorized");
    expect(again.requests).toHaveLength(0);
    expect(vouchersOf(1, sale.total)).toHaveLength(1);
    expect(await movementsOf(sale.id)).toHaveLength(1);
  });

  it("an authorized answer arriving after its attempt was verified absent is adopted after a lookup", async () => {
    let saleTotal = "";
    // The authorizer itself plays "someone else verified it" while the request is in flight.
    const authorizer = wrap({
      authorize: async (request) => {
        saleTotal = request.amounts.total;
        const [attempt] = await db
          .select({ id: documentAuthorizationAttempts.id })
          .from(documentAuthorizationAttempts)
          .where(
            and(
              eq(documentAuthorizationAttempts.outcome, "sent"),
              eq(documentAuthorizationAttempts.voucherType, request.voucherType),
              eq(documentAuthorizationAttempts.number, request.number),
            ),
          );
        await db
          .update(documentAuthorizationAttempts)
          .set({ verification: "absent" })
          .where(eq(documentAuthorizationAttempts.id, attempt!.id));
        return arca.authorize(request);
      },
    });
    const sale = await issue(finalConsumer, authorizer);
    expect(sale).toMatchObject({ status: "authorized" });
    expect(vouchersOf(6, saleTotal)).toHaveLength(1);
    expect(await movementsOf(sale.id)).toHaveLength(1);
    expect(await attemptsOf(sale.id)).toEqual([
      ["authorized", "absent"],
      ["unavailable", "ours"],
    ]);
  });

  it("the lease is checked right before sending: lost -> nothing sent, the saved sale comes back pending", async () => {
    const authorizer = recording(
      wrap({
        getLastAuthorizedNumber: async (key) => {
          // Someone else holds the sequence now.
          await db.update(fiscalSequenceLeases).set({ holder: "someone-else", expiresAt: new Date(Date.now() + 600_000) });
          return arca.getLastAuthorizedNumber(key);
        },
      }),
    );
    try {
      const sale = await issue(finalConsumer, authorizer);
      expect(sale).toMatchObject({ status: "pending_cae", processingFailed: true, number: null });
      expect(authorizer.requests).toHaveLength(0);
    } finally {
      await db.delete(fiscalSequenceLeases);
    }
  });

  it("the lease is renewed for the authorizer's worst call", async () => {
    expect(sequenceLeaseSecondsFor()).toBe(300);
    expect(sequenceLeaseSecondsFor({ maxCallMs: 4 * 20_000 })).toBe(300);
    expect(sequenceLeaseSecondsFor({ maxCallMs: 4 * 120_000 })).toBe(1020);
    const real = new RealInvoiceAuthorizer({ environment: "homologation", cuit: "20111111112", sign: () => "", timeoutMs: 20_000 });
    expect(real.maxCallMs).toBe(80_000);

    let remaining = 0;
    const slowArca = wrap({
      maxCallMs: 1_000_000,
      authorize: async (request) => {
        const [lease] = await db.select().from(fiscalSequenceLeases);
        remaining = (lease!.expiresAt.getTime() - Date.now()) / 1000;
        return arca.authorize(request);
      },
    });
    expect((await issue(finalConsumer, slowArca)).status).toBe("authorized");
    expect(remaining).toBeGreaterThan(2000);
  });
});

describe("failures after the document is saved", () => {
  it("P4: a hook failing while adopting ANOTHER document does not stop the sale nor multiply it", async () => {
    const stuck = await issue(finalConsumer, lostResponse());
    expect(stuck.status).toBe("pending_cae");
    const failing = async (_tx: Db, document: AuthorizedFiscalDocument) => {
      if (document.id === stuck.id) throw new Error("receipt failed");
    };
    const before = await pendingCount();
    const sales = [];
    for (let i = 0; i < 3; i += 1) sales.push(await issue(finalConsumer, arca, { onAuthorized: failing }));
    for (const sale of sales) expect(sale.status).toBe("authorized");
    expect(await pendingCount()).toBe(before); // only the stuck one, still pending
    expect((await statusOf(stuck.id)).status).toBe("pending_cae");
    const last = (await getAuthorizationAttempts(db, stuck.id)).at(-1)!;
    expect(last).toMatchObject({ outcome: "not_sent" });
    expect(last.detail).toContain("receipt failed");

    // With the hook fixed, retrying everything yields exactly one voucher per sale.
    const results = await retryAllPending(db, arca, actor);
    expect(results.find((r) => r.documentId === stuck.id)).toMatchObject({ ok: true, result: { status: "authorized" } });
    for (const sale of [stuck, ...sales]) {
      expect(vouchersOf(6, sale.total)).toHaveLength(1);
      expect(await movementsOf(sale.id)).toHaveLength(1);
    }
  });

  it("P12: a hook failing on the direct answer returns the saved sale pending; the retry adopts, never re-sends", async () => {
    const before = await pendingCount();
    const sale = await issue(finalConsumer, arca, {
      onAuthorized: async () => {
        throw new Error("hook");
      },
    });
    expect(sale).toMatchObject({ status: "pending_cae", processingFailed: true });
    expect(await pendingCount()).toBe(before + 1);
    expect(vouchersOf(6, sale.total)).toHaveLength(1); // ARCA did authorize it

    const again = recording(arca);
    const retried = await retryPendingInvoice(db, again, sale.id, actor);
    expect(retried).toMatchObject({ status: "authorized", processingFailed: false });
    expect(again.requests).toHaveLength(0);
    expect(vouchersOf(6, sale.total)).toHaveLength(1);
    expect(await movementsOf(sale.id)).toHaveLength(1);
  });

  it("errors before the document is saved still throw and write nothing", async () => {
    const before = await pendingCount();
    await expect(
      issue(finalConsumer, arca, {
        onCreated: async () => {
          throw new Error("before save");
        },
      }),
    ).rejects.toThrow("before save");
    expect(await pendingCount()).toBe(before);
  });
});

describe("credit notes keep the invoice's fiscal identity", () => {
  it("P7: customer moved from RI to final consumer -> the credit note A still goes to the RI identity", async () => {
    const [customer] = await db
      .insert(customers)
      .values({ legalName: "P7 SRL", vatCondition: "vat_registered", docType: "cuit", docNumber: "20111111112" })
      .returning({ id: customers.id });
    const invoice = await issue(customer!.id, arca);
    expect(invoice).toMatchObject({ status: "authorized", letter: "A" });
    await db.update(customers).set({ vatCondition: "final_consumer" }).where(eq(customers.id, customer!.id));

    const sent = recording(arca);
    const note = await issueCreditNote(db, sent, { invoiceId: invoice.id }, actor);
    expect(note).toMatchObject({ status: "authorized", letter: "A" });
    expect(sent.requests[0]!.customer).toEqual({ docType: 80, docNumber: "20111111112", vatConditionId: 1 });
  });

  it("P13: customer moved from final consumer to RI -> the credit note draft B goes to the DNI identity", async () => {
    const [customer] = await db
      .insert(customers)
      .values({ legalName: "P13", vatCondition: "final_consumer", docType: "dni", docNumber: "30111222" })
      .returning({ id: customers.id });
    const invoice = await issue(customer!.id, arca);
    expect(invoice).toMatchObject({ status: "authorized", letter: "B" });
    await db
      .update(customers)
      .set({ vatCondition: "vat_registered", docType: "cuit", docNumber: "20111111112" })
      .where(eq(customers.id, customer!.id));

    const draft = await createFromOrigin(db, { originId: invoice.id, type: "credit_note" }, actor);
    const sent = recording(arca);
    const note = await issueFiscalDraft(db, sent, { documentId: draft.id }, actor);
    expect(note).toMatchObject({ status: "authorized", letter: "B" });
    expect(sent.requests[0]!.customer).toEqual({ docType: 96, docNumber: "30111222", vatConditionId: 5 });
  });
});

describe("idempotency key", () => {
  it("a double submit with the same clientRequestId returns the first invoice", async () => {
    const extra = { clientRequestId: "sale-0001" };
    const items = [{ articleId: article, quantity: String(quantity++) }];
    const input = { customerId: finalConsumer, items, paymentTerm: "account" as const, ...extra };
    const [a, b] = await Promise.all([issueInvoice(db, arca, input, actor), issueInvoice(db, arca, input, actor)]);
    expect(a.id).toBe(b.id);
    const c = await issueInvoice(db, arca, input, actor);
    expect(c.id).toBe(a.id);
    expect(vouchersOf(6, a.total)).toHaveLength(1);

    // Another key, or no key, is another sale.
    const d = await issueInvoice(db, arca, { ...input, clientRequestId: "sale-0002" }, actor);
    const e = await issueInvoice(db, arca, { ...input, clientRequestId: null }, actor);
    expect(new Set([a.id, d.id, e.id]).size).toBe(3);
  });

  it("a key whose invoice was rejected (voided) creates a new one; it also works from a quote", async () => {
    const input = {
      customerId: registered,
      items: [{ articleId: article, quantity: String(quantity++) }],
      paymentTerm: "account" as const,
      clientRequestId: "sale-rejected",
    };
    const rejected = await issueInvoice(db, createMockAuthorizer({ store, failure: { mode: "rejected" } }), input, actor);
    expect(rejected.status).toBe("voided");
    const retried = await issueInvoice(db, arca, input, actor);
    expect(retried.id).not.toBe(rejected.id);
    expect(retried.status).toBe("authorized");

    const quote = await createQuote(db, { customerId: registered, items: [{ articleId: article, quantity: "3" }] }, actor);
    const fromQuote = { originId: quote.id, paymentTerm: "account" as const, clientRequestId: "quote-sale" };
    const first = await issueInvoice(db, arca, fromQuote, actor);
    const second = await issueInvoice(db, arca, fromQuote, actor);
    expect(second.id).toBe(first.id);
  });

  it("rejects a key that is not a short string", async () => {
    await expect(issue(finalConsumer, arca, {}, { clientRequestId: "x".repeat(201) })).rejects.toThrow(/clientRequestId/);
  });
});

describe("hooks registry", () => {
  it("the business hooks are registered by importing the service, in order", () => {
    expect(registeredInvoicingHooks()).toEqual(["stock_return", "cash_receipt", "stockpile"]);
  });

  it("a cash sale adopted during ANOTHER sale's flow gets its receipt once, with no options passed", async () => {
    const cash = await issue(finalConsumer, lostResponse(), {}, { paymentTerm: "cash" });
    expect(cash.status).toBe("pending_cae");
    await issue(finalConsumer, arca); // adopts the cash sale first
    expect((await statusOf(cash.id)).status).toBe("authorized");
    const applied = await db.select().from(paymentApplications).where(eq(paymentApplications.documentId, cash.id));
    expect(applied).toHaveLength(1);
    // Old callers passing the registered hook (or the shim) do not issue a second receipt.
    const cash2 = await issue(finalConsumer, lostResponse(), {}, { paymentTerm: "cash" });
    await retryPendingInvoice(db, arca, cash2.id, actor, {
      onAuthorized: composeInvoicingHooks(cashReceiptHook, defaultInvoicingHooks()),
      ...defaultInvoicingOptions(),
    });
    const applied2 = await db.select().from(paymentApplications).where(eq(paymentApplications.documentId, cash2.id));
    expect(applied2).toHaveLength(1);
    const direct = await issueInvoice(
      db,
      arca,
      { customerId: finalConsumer, items: [{ articleId: article, quantity: String(quantity++) }], paymentTerm: "cash" },
      actor,
      { onAuthorized: cashReceiptHook },
    );
    expect(
      await db.select().from(paymentApplications).where(eq(paymentApplications.documentId, direct.id)),
    ).toHaveLength(1);
  });

  it("registered hooks run on every authorization path, once per name", async () => {
    const before = registeredInvoicingHooks();
    const seen: number[] = [];
    let replaced = 0;
    registerInvoicingHook("test.recorder", async () => {
      replaced += 1;
    });
    registerInvoicingHook("test.recorder", async (_tx, document) => {
      seen.push(document.id);
    });
    expect(registeredInvoicingHooks().filter((name) => name === "test.recorder")).toHaveLength(1);
    expect(() => registerInvoicingHook(" ", async () => {})).toThrow();

    // Direct answer.
    const direct = await issue(finalConsumer, arca);
    // Retry of a lost answer (adoption by its own retry).
    const lost = await issue(finalConsumer, lostResponse());
    await retryPendingInvoice(db, arca, lost.id, actor);
    // Adoption during ANOTHER document's reconciliation, with no options at all.
    const adopted = await issue(finalConsumer, lostResponse());
    const other = await issue(finalConsumer, arca);
    expect((await statusOf(adopted.id)).status).toBe("authorized");
    // retryAllPending.
    const down = await issue(finalConsumer, createMockAuthorizer({ store, failure: { mode: "unavailable" } }));
    await retryAllPending(db, arca, actor);

    expect(seen).toEqual([direct.id, lost.id, adopted.id, other.id, down.id]);
    expect(replaced).toBe(0);

    // A registered hook that throws rolls the authorization back like the per-call one.
    registerInvoicingHook("test.failing", async () => {
      throw new DomainError("fiscal_sequence_busy");
    });
    const failed = await issue(finalConsumer, arca);
    expect(failed).toMatchObject({ status: "pending_cae", processingFailed: true });
    unregisterInvoicingHook("test.failing");
    unregisterInvoicingHook("test.recorder");
    expect(registeredInvoicingHooks()).toEqual(before);
    expect((await retryPendingInvoice(db, arca, failed.id, actor)).status).toBe("authorized");
  });

  it("resetInvoicingHooks forgets every hook (tests only)", async () => {
    // Reset a FRESH instance of the service (its own registry, filled by its own
    // hook-registrations), so the shared registry of this file is never emptied and nothing
    // has to be restored by hand: whatever is registered now (T17's hook included) stays.
    const snapshot = registeredInvoicingHooks();
    vi.resetModules();
    const fresh = await import("./index");
    expect(fresh.registeredInvoicingHooks()).toEqual(snapshot);
    fresh.resetInvoicingHooks();
    expect(fresh.registeredInvoicingHooks()).toEqual([]);
    expect(registeredInvoicingHooks()).toEqual(snapshot);
    expect(resetInvoicingHooks).not.toBe(fresh.resetInvoicingHooks);
  });
});
