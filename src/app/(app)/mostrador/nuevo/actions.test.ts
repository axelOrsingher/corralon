import { and, asc, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import type { UserRole } from "@/domain/types";
import { t } from "@/i18n/es";
import { createInMemoryMockStore, createMockAuthorizer, type MockFailure } from "@/server/arca/mock";
import { createSessionToken } from "@/server/auth/session-token";
import {
  articles,
  auditLog,
  currentStock,
  customers,
  documentItems,
  documents,
  paymentApplications,
  users,
} from "@/server/db/schema";
import { createTestDb, type TestDb } from "@/server/db/testing";
import type { Db } from "@/server/db/types";
import { draftRequestKey, findSaleOfDraft, getCounterArticles } from "@/server/services/counter";
import { issueSale, registerInvoicingHook, unregisterInvoicingHook } from "@/server/services/documents";

import { seedMasterData } from "../../../../../scripts/seed/master";

/**
 * The counter's server actions (T14) against PGlite with the mock authorizer: role checks come
 * first, input is validated with zod, and the service results map to the screen's states
 * (authorized / pending / processing failed / rejected). Next's request APIs are faked; the
 * session check is the real one.
 */

const SECRET = "test-secret-for-the-counter-actions-0123456789";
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

const harness = vi.hoisted(() => ({
  db: null as unknown,
  getDb: vi.fn(),
  failure: { mode: "none" } as { mode: string; calls?: number },
}));
vi.mock("@/server/db/client", () => ({ getDb: harness.getDb }));

const store = createInMemoryMockStore();
vi.mock("@/server/invoice-authorizer", () => ({
  getAppInvoiceAuthorizer: () => createMockAuthorizer({ store, failure: harness.failure as MockFailure }),
}));

const {
  customerAction,
  deliveryNoteAction,
  invoiceAction,
  priceArticlesAction,
  saveQuoteAction,
  searchArticlesAction,
  searchCustomersAction,
} = await import("./actions");
const {
  creditNoteAction,
  creditNotePreviewAction,
  deleteDraftAction,
  issueDraftAction,
  retryAllPendingAction,
  retryPendingAction,
  voidDeliveryNoteAction,
  voidQuoteAction,
} = await import("../comprobantes/actions");
const { afterCommit } = await import("../comprobantes/action-helpers");

let testDb: TestDb;
let db: Db;
let counterUserId: number;
let genericId: number;
let registeredId: number;
let articleA: number;
let articleB: number;
let requestCounter = 0;

const requestId = () => `test-request-${++requestCounter}-${Date.now()}`;

async function loginAs(role: UserRole) {
  sessionToken = await createSessionToken({ id: counterUserId, name: "Prueba", role }, SECRET);
}

async function stockOf(articleId: number): Promise<string> {
  const [row] = await db.select().from(currentStock).where(eq(currentStock.articleId, articleId));
  return row!.quantity;
}

async function itemsOf(documentId: number) {
  return db.select().from(documentItems).where(eq(documentItems.documentId, documentId)).orderBy(asc(documentItems.id));
}

beforeAll(async () => {
  testDb = await createTestDb();
  db = testDb.db;
  harness.getDb.mockImplementation(() => db);
  await seedMasterData(db);
  const [user] = await db.select({ id: users.id }).from(users).where(eq(users.role, "counter")).limit(1);
  counterUserId = user!.id;
  const [generic] = await db.select({ id: customers.id }).from(customers).where(eq(customers.legalName, "Consumidor Final"));
  genericId = generic!.id;
  const [registered] = await db
    .select({ id: customers.id })
    .from(customers)
    .where(eq(customers.vatCondition, "vat_registered"))
    .orderBy(asc(customers.id))
    .limit(1);
  registeredId = registered!.id;
  const rows = await db
    .select({ id: articles.id })
    .from(articles)
    .where(eq(articles.active, true))
    .orderBy(asc(articles.id))
    .limit(10);
  const priced = (await getCounterArticles(db, { articleIds: rows.map((row) => row.id), customerId: genericId })).filter(
    (article) => article.price !== null,
  );
  articleA = priced[0]!.id;
  articleB = priced[1]!.id;
});

afterAll(async () => {
  await testDb?.close();
});

beforeEach(async () => {
  process.env.SESSION_SECRET = SECRET;
  harness.failure = { mode: "none" };
  harness.getDb.mockClear();
  await loginAs("counter");
});

const items = () => [
  { articleId: articleA, quantity: "2.000" },
  { articleId: articleB, quantity: "1.500" },
];

describe("authorization", () => {
  it("redirects a warehouse user and an anonymous visitor before touching the database", async () => {
    const calls = [
      () => searchArticlesAction(genericId, "cem"),
      () => customerAction(genericId),
      () => saveQuoteAction({ customerId: genericId, items: items(), issue: true }),
      () =>
        invoiceAction({
          source: { kind: "items", customerId: genericId, items: items() },
          paymentTerm: "cash",
          deliverNow: false,
          isStockpile: false,
          clientRequestId: requestId(),
        }),
      () => deliveryNoteAction({ source: { kind: "items", customerId: genericId, items: items() }, clientRequestId: requestId() }),
      () => retryPendingAction(1),
      () => creditNoteAction({ invoiceId: 1, returnsGoods: false, reason: "x", clientRequestId: requestId() }),
      () => creditNotePreviewAction({ invoiceId: 1 }),
      () => voidQuoteAction(1, "motivo"),
      () => searchCustomersAction("consumidor"),
      () => priceArticlesAction(genericId, [articleA]),
      () => issueDraftAction(1),
      () => deleteDraftAction(1),
      () => voidDeliveryNoteAction(1, "motivo"),
      () => retryAllPendingAction(),
    ];
    await loginAs("warehouse");
    for (const call of calls) await expect(call()).rejects.toMatchObject({ url: "/deposito" });
    sessionToken = undefined;
    for (const call of calls) await expect(call()).rejects.toMatchObject({ url: "/login" });
    expect(harness.getDb).not.toHaveBeenCalled();
  });

  it("lets an admin in", async () => {
    await loginAs("admin");
    const result = await customerAction(genericId);
    expect(result.ok).toBe(true);
  });
});

describe("validation", () => {
  it("rejects malformed input without calling the service", async () => {
    const invalid = t("counter.errors.invalidInput");
    expect(await saveQuoteAction({ customerId: genericId, items: [], issue: true })).toEqual({ ok: false, error: invalid });
    expect(
      await invoiceAction({
        source: { kind: "items", customerId: genericId, items: items() },
        paymentTerm: "cash",
        deliverNow: true,
        isStockpile: true,
        clientRequestId: requestId(),
      }),
    ).toEqual({ ok: false, error: invalid });
    expect(
      await invoiceAction({
        source: { kind: "items", customerId: genericId, items: items() },
        paymentTerm: "account",
        cashPayments: [{ method: "cash", amount: "1.00" }],
        deliverNow: false,
        isStockpile: false,
        clientRequestId: requestId(),
      }),
    ).toEqual({ ok: false, error: invalid });
    expect(
      await invoiceAction({
        // @ts-expect-error a forged total is not part of the input
        source: { kind: "items", customerId: -1, items: items(), total: "1.00" },
        paymentTerm: "cash",
        deliverNow: false,
        isStockpile: false,
        clientRequestId: requestId(),
      }),
    ).toEqual({ ok: false, error: invalid });
    expect(harness.getDb).not.toHaveBeenCalled();
  });

  it("translates the service's domain errors to Spanish", async () => {
    const result = await saveQuoteAction({
      customerId: genericId,
      items: [{ articleId: articleA, quantity: "1.23456" }],
      issue: true,
    });
    expect(result).toEqual({ ok: false, error: t("domainErrors.invalid_quantity") });
  });
});

describe("quotes", () => {
  it("saves a draft, then issues it, recording a typed price as an audited override", async () => {
    const draft = await saveQuoteAction({
      customerId: registeredId,
      items: [{ articleId: articleA, quantity: "1", unitPrice: "123.45" }],
      issue: false,
    });
    expect(draft.ok && draft.quote.status).toBe("draft");
    if (!draft.ok) throw new Error(draft.error);
    const issued = await saveQuoteAction({
      draftId: draft.quote.id,
      customerId: registeredId,
      items: [{ articleId: articleA, quantity: "3", unitPrice: "123.45" }],
      issue: true,
    });
    if (!issued.ok) throw new Error(issued.error);
    expect(issued.quote.label).toMatch(/^Presupuesto \d{4}-\d{8}$/);
    expect(issued.quote.pdfHref).toBe(`/documentos/${draft.quote.id}/pdf`);
    const [row] = await db.select().from(documents).where(eq(documents.id, draft.quote.id));
    expect(row!.total).toBe("448.12");
    const [audit] = await db
      .select({ data: auditLog.data })
      .from(auditLog)
      .where(and(eq(auditLog.entityId, draft.quote.id), eq(auditLog.action, "update")));
    expect((audit!.data as { items: { priceSource: string }[] }).items[0]!.priceSource).toBe("manual");
  });
});

describe("invoices: service results mapped to screen states", () => {
  it("authorized cash sale with 'entregar ahora': CAE, delivery note, stock out, receipt", async () => {
    const before = await stockOf(articleA);
    const result = await invoiceAction({
      source: { kind: "items", customerId: genericId, items: items() },
      paymentTerm: "cash",
      deliverNow: true,
      isStockpile: false,
      clientRequestId: requestId(),
    });
    if (!result.ok) throw new Error(result.error);
    const view = result.result;
    expect(view.outcome.fiscal.state).toBe("authorized");
    expect(view.outcome.fiscal.label).toMatch(/^Factura B \d{4}-\d{8}$/);
    expect(view.outcome.fiscal.cae).toMatch(/^\d{14}$/);
    expect(view.outcome.delivery.status).toBe("delivered");
    expect(view.outcome.delivery.deliveryNoteId).not.toBeNull();
    expect(view.pdfHref).toBe(`/documentos/${view.outcome.fiscal.documentId}/pdf`);
    expect(Number(await stockOf(articleA))).toBe(Number(before) - 2);
    const applications = await db
      .select()
      .from(paymentApplications)
      .where(eq(paymentApplications.documentId, view.outcome.fiscal.documentId));
    expect(applications).toHaveLength(1);
  });

  it("the same clientRequestId returns the same invoice (double Enter)", async () => {
    const input = {
      source: { kind: "items" as const, customerId: registeredId, items: items() },
      paymentTerm: "account" as const,
      deliverNow: false,
      isStockpile: false,
      clientRequestId: requestId(),
    };
    const first = await invoiceAction(input);
    const second = await invoiceAction(input);
    if (!first.ok || !second.ok) throw new Error("expected both to succeed");
    expect(second.result.outcome.fiscal.documentId).toBe(first.result.outcome.fiscal.documentId);
    // Without 'entregar ahora' issueSale returns the invoice as issueInvoice does (no flag).
    expect(first.result.outcome.fiscal.label).toMatch(/^Factura A /);
  });

  it("ARCA down: pending (with the reason), then 'reintentar ahora' authorizes it", async () => {
    harness.failure = { mode: "unavailable" };
    const result = await invoiceAction({
      source: { kind: "items", customerId: registeredId, items: items() },
      paymentTerm: "account",
      deliverNow: false,
      isStockpile: false,
      clientRequestId: requestId(),
    });
    if (!result.ok) throw new Error(result.error);
    expect(result.result.outcome.fiscal.state).toBe("pending");
    expect(result.result.outcome.fiscal.number).toBeNull();
    expect(result.result.pdfHref).toBeNull();
    expect(result.result.whatsapp.href).toBeNull();
    harness.failure = { mode: "none" };
    const retried = await retryPendingAction(result.result.outcome.fiscal.documentId);
    if (!retried.ok) throw new Error(retried.error);
    expect(retried.outcome.state).toBe("authorized");
    expect(retried.links.pdfHref).not.toBeNull();
  });

  it("ARCA rejects: rejected state with ARCA's messages and nothing kept", async () => {
    harness.failure = { mode: "rejected" };
    const result = await invoiceAction({
      source: { kind: "items", customerId: genericId, items: items() },
      paymentTerm: "cash",
      deliverNow: false,
      isStockpile: false,
      clientRequestId: requestId(),
    });
    if (!result.ok) throw new Error(result.error);
    expect(result.result.outcome.fiscal.state).toBe("rejected");
    expect(result.result.outcome.fiscal.messages.length).toBeGreaterThan(0);
  });

  it("our processing fails after saving: processing_failed, and the retry is for THAT invoice", async () => {
    registerInvoicingHook("t14_test_failure", async () => {
      throw new Error("boom");
    });
    try {
      const result = await invoiceAction({
        source: { kind: "items", customerId: registeredId, items: items() },
        paymentTerm: "account",
        deliverNow: false,
        isStockpile: false,
        clientRequestId: requestId(),
      });
      if (!result.ok) throw new Error(result.error);
      expect(result.result.outcome.fiscal.state).toBe("processing_failed");
      unregisterInvoicingHook("t14_test_failure");
      const retried = await retryPendingAction(result.result.outcome.fiscal.documentId);
      if (!retried.ok) throw new Error(retried.error);
      expect(retried.outcome.state).toBe("authorized");
    } finally {
      unregisterInvoicingHook("t14_test_failure");
    }
  });
});

describe("quote -> invoice -> delivery note -> credit note", () => {
  it("runs the whole chain with partial quantities and a partial credit note with return", async () => {
    const quote = await saveQuoteAction({ customerId: registeredId, items: items(), issue: true });
    if (!quote.ok) throw new Error(quote.error);
    const [quoteItemA] = await itemsOf(quote.quote.id);

    const invoice = await invoiceAction({
      source: { kind: "origin", originId: quote.quote.id, selection: [{ originItemId: quoteItemA!.id, quantity: "2.000" }] },
      paymentTerm: "account",
      deliverNow: false,
      isStockpile: false,
      clientRequestId: requestId(),
    });
    if (!invoice.ok) throw new Error(invoice.error);
    expect(invoice.result.outcome.fiscal.state).toBe("authorized");
    const invoiceId = invoice.result.outcome.fiscal.documentId;
    const [invoiceItem] = await itemsOf(invoiceId);

    // Returning goods that never left is refused, in Spanish.
    const early = await creditNoteAction({
      invoiceId,
      selection: [{ originItemId: invoiceItem!.id, quantity: "1.000" }],
      returnsGoods: true,
      reason: "Devolución",
      clientRequestId: requestId(),
    });
    expect(early.ok).toBe(false);

    const before = await stockOf(articleA);
    const note = await deliveryNoteAction({
      source: { kind: "origin", originId: invoiceId, selection: [{ originItemId: invoiceItem!.id, quantity: "2.000" }] },
      clientRequestId: requestId(),
    });
    if (!note.ok) throw new Error(note.error);
    expect(note.result.label).toMatch(/^Remito \d{4}-\d{8}$/);
    expect(Number(await stockOf(articleA))).toBe(Number(before) - 2);

    const credit = await creditNoteAction({
      invoiceId,
      selection: [{ originItemId: invoiceItem!.id, quantity: "1.000" }],
      returnsGoods: true,
      reason: "Devolución de una bolsa",
      clientRequestId: requestId(),
    });
    if (!credit.ok) throw new Error(credit.error);
    expect(credit.outcome.state).toBe("authorized");
    expect(credit.outcome.label).toMatch(/^Nota de crédito A /);
    expect(Number(await stockOf(articleA))).toBe(Number(before) - 1);

    const missingReason = await creditNoteAction({ invoiceId, returnsGoods: false, reason: "  ", clientRequestId: requestId() });
    expect(missingReason).toEqual({ ok: false, error: t("documents.creditNote.reasonRequired") });
  });

  it("voids only quotes from the detail's generic void", async () => {
    const quote = await saveQuoteAction({ customerId: genericId, items: items(), issue: true });
    if (!quote.ok) throw new Error(quote.error);
    expect(await voidQuoteAction(quote.quote.id, "  ")).toEqual({
      ok: false,
      error: t("domainErrors.void_reason_required"),
    });
    expect(await voidQuoteAction(quote.quote.id, "El cliente no compra")).toEqual({ ok: true });
    expect(await voidQuoteAction(quote.quote.id, "otra vez")).toEqual({
      ok: false,
      error: t("domainErrors.invalid_status_transition"),
    });
  });
});

async function deliveryNoteCountFor(customerId: number): Promise<number> {
  const rows = await db
    .select({ id: documents.id })
    .from(documents)
    .where(and(eq(documents.customerId, customerId), eq(documents.type, "delivery_note"), eq(documents.status, "issued")));
  return rows.length;
}

describe("rejected 'facturar y entregar': the goods leave once", () => {
  it("offers to invoice the delivery note, and that path delivers nothing again", async () => {
    const beforeA = await stockOf(articleA);
    const notesBefore = await deliveryNoteCountFor(genericId);
    harness.failure = { mode: "rejected" };
    const rejected = await invoiceAction({
      source: { kind: "items", customerId: genericId, items: items() },
      paymentTerm: "cash",
      deliverNow: true,
      isStockpile: false,
      clientRequestId: requestId(),
    });
    if (!rejected.ok) throw new Error(rejected.error);
    const outcome = rejected.result.outcome;
    expect(outcome.fiscal.state).toBe("rejected");
    expect(outcome.next.kind).toBe("invoice_delivery_note");
    expect(outcome.goodsLeftWith?.label).toMatch(/^Remito \d{4}-\d{8}$/);
    expect(outcome.receipt).toBe("not_applicable");
    const noteId = outcome.next.kind === "invoice_delivery_note" ? outcome.next.note.id : 0;
    expect(rejected.result.invoiceDeliveryNoteHref).toBe(`/mostrador/nuevo?desde=${noteId}&para=factura`);
    expect(Number(await stockOf(articleA))).toBe(Number(beforeA) - 2);

    // The offered path: invoice that delivery note; "entregar ahora" is refused there.
    harness.failure = { mode: "none" };
    const noteItems = await itemsOf(noteId);
    const noteSelection = noteItems.map((item) => ({ originItemId: item.id, quantity: item.quantity }));
    const withDelivery = await invoiceAction({
      source: { kind: "origin", originId: noteId, selection: noteSelection },
      paymentTerm: "cash",
      deliverNow: true,
      isStockpile: false,
      clientRequestId: requestId(),
    });
    expect(withDelivery).toEqual({ ok: false, error: t("counter.errors.invalidInput") });
    const invoiced = await invoiceAction({
      source: { kind: "origin", originId: noteId, selection: noteSelection },
      paymentTerm: "cash",
      deliverNow: false,
      isStockpile: false,
      clientRequestId: requestId(),
    });
    if (!invoiced.ok) throw new Error(invoiced.error);
    expect(invoiced.result.outcome.fiscal.state).toBe("authorized");
    expect(invoiced.result.outcome.receipt).toBe("issued");
    expect(await deliveryNoteCountFor(genericId)).toBe(notesBefore + 1);
    expect(Number(await stockOf(articleA))).toBe(Number(beforeA) - 2);
  });

  it("a resubmit of the same request after the rejection does not deliver again and says why", async () => {
    const beforeA = await stockOf(articleA);
    const notesBefore = await deliveryNoteCountFor(genericId);
    const input = {
      source: { kind: "items" as const, customerId: genericId, items: items() },
      paymentTerm: "cash" as const,
      deliverNow: true,
      isStockpile: false,
      clientRequestId: requestId(),
    };
    harness.failure = { mode: "rejected" };
    const first = await invoiceAction(input);
    if (!first.ok) throw new Error(first.error);
    harness.failure = { mode: "none" };
    const second = await invoiceAction(input);
    if (!second.ok) throw new Error(second.error);
    expect(second.result.outcome.fiscal.state).toBe("authorized");
    expect(second.result.outcome.notices.join(" ")).toMatch(/ya había salido con Remito/);
    expect(await deliveryNoteCountFor(genericId)).toBe(notesBefore + 1);
    expect(Number(await stockOf(articleA))).toBe(Number(beforeA) - 2);
  });
});

describe("reused requests tell what is stored", () => {
  it("a repeated cash sale says it was already issued, with its receipt and no invented delivery", async () => {
    const id = requestId();
    const first = await invoiceAction({
      source: { kind: "items", customerId: genericId, items: items() },
      paymentTerm: "cash",
      deliverNow: false,
      isStockpile: false,
      clientRequestId: id,
    });
    if (!first.ok) throw new Error(first.error);
    expect(first.result.outcome.reused).toBe(false);
    const notesBefore = await deliveryNoteCountFor(genericId);
    // The repeated submit asks for something else: the answer is what the first one stored.
    const second = await invoiceAction({
      source: { kind: "items", customerId: genericId, items: items() },
      paymentTerm: "account",
      deliverNow: true,
      isStockpile: false,
      clientRequestId: id,
    });
    if (!second.ok) throw new Error(second.error);
    const outcome = second.result.outcome;
    expect(outcome.reused).toBe(true);
    expect(outcome.fiscal.documentId).toBe(first.result.outcome.fiscal.documentId);
    expect(outcome.paymentTerm).toBe("cash");
    expect(outcome.receipt).toBe("issued");
    expect(outcome.delivery.text).toBe(t("counter.result.storedNoDelivery"));
    expect(await deliveryNoteCountFor(genericId)).toBe(notesBefore);
  });

  it("delivery notes: the same clientRequestId returns the same note and moves stock once", async () => {
    const before = await stockOf(articleA);
    const input = { source: { kind: "items" as const, customerId: genericId, items: items() }, clientRequestId: requestId() };
    const first = await deliveryNoteAction(input);
    const second = await deliveryNoteAction(input);
    if (!first.ok || !second.ok) throw new Error("expected both to succeed");
    expect(first.result.reused).toBe(false);
    expect(second.result).toMatchObject({ id: first.result.id, reused: true, label: first.result.label });
    expect(Number(await stockOf(articleA))).toBe(Number(before) - 2);
  });

  it("credit notes: the same clientRequestId returns the same note; the preview is what gets credited", async () => {
    const invoice = await invoiceAction({
      source: { kind: "items", customerId: registeredId, items: items() },
      paymentTerm: "account",
      deliverNow: false,
      isStockpile: false,
      clientRequestId: requestId(),
    });
    if (!invoice.ok) throw new Error(invoice.error);
    const invoiceId = invoice.result.outcome.fiscal.documentId;
    const [itemA] = await itemsOf(invoiceId);
    const selection = [{ originItemId: itemA!.id, quantity: "1.000" }];
    const preview = await creditNotePreviewAction({ invoiceId, selection });
    if (!preview.ok) throw new Error(preview.error);
    const tooMuch = await creditNotePreviewAction({ invoiceId, selection: [{ originItemId: itemA!.id, quantity: "9" }] });
    expect(tooMuch.ok).toBe(false);

    const input = { invoiceId, selection, returnsGoods: false, reason: "Error de precio", clientRequestId: requestId() };
    const first = await creditNoteAction(input);
    const second = await creditNoteAction(input);
    if (!first.ok || !second.ok) throw new Error("expected both to succeed");
    expect(first.reused).toBe(false);
    expect(second.reused).toBe(true);
    expect(second.outcome.documentId).toBe(first.outcome.documentId);
    expect(first.outcome.total).toBe(preview.total);
    const notes = await db
      .select({ id: documents.id })
      .from(documents)
      .where(and(eq(documents.originId, invoiceId), eq(documents.type, "credit_note")));
    expect(notes).toHaveLength(1);
    // The whole remaining credit note is previewed too.
    const whole = await creditNotePreviewAction({ invoiceId });
    expect(whole.ok).toBe(true);
  });

  it("credit note preview on a stockpile invoice: the whole note is what was not withdrawn", async () => {
    const invoice = await invoiceAction({
      source: { kind: "items", customerId: registeredId, items: items() },
      paymentTerm: "account",
      deliverNow: false,
      isStockpile: true,
      clientRequestId: requestId(),
    });
    if (!invoice.ok) throw new Error(invoice.error);
    const invoiceId = invoice.result.outcome.fiscal.documentId;
    const preview = await creditNotePreviewAction({ invoiceId });
    if (!preview.ok) throw new Error(preview.error);
    expect(preview.total).toBe(invoice.result.outcome.fiscal.total);
    const credit = await creditNoteAction({ invoiceId, returnsGoods: false, reason: "Anulación", clientRequestId: requestId() });
    if (!credit.ok) throw new Error(credit.error);
    expect(credit.outcome.total).toBe(preview.total);
  });
});

describe("draft quotes sold from the editor", () => {
  async function newDraft(customerId = genericId): Promise<number> {
    const draft = await saveQuoteAction({ customerId, items: items(), issue: false });
    if (!draft.ok) throw new Error(draft.error);
    return draft.quote.id;
  }

  async function exists(documentId: number): Promise<boolean> {
    const rows = await db.select({ id: documents.id }).from(documents).where(eq(documents.id, documentId));
    return rows.length === 1;
  }

  it("is deleted after the sale and kept after a rejection without delivery", async () => {
    const sold = await newDraft();
    const result = await invoiceAction({
      source: { kind: "draft", draftId: sold, customerId: genericId, items: items() },
      paymentTerm: "cash",
      deliverNow: false,
      isStockpile: false,
      clientRequestId: requestId(),
    });
    if (!result.ok) throw new Error(result.error);
    expect(result.result.draftDiscarded).toBe(true);
    expect(await exists(sold)).toBe(false);

    const kept = await newDraft();
    harness.failure = { mode: "rejected" };
    const rejected = await invoiceAction({
      source: { kind: "draft", draftId: kept, customerId: genericId, items: items() },
      paymentTerm: "cash",
      deliverNow: false,
      isStockpile: false,
      clientRequestId: requestId(),
    });
    if (!rejected.ok) throw new Error(rejected.error);
    expect(rejected.result.draftDiscarded).toBe(false);
    expect(await exists(kept)).toBe(true);
  });

  it("is deleted when the rejected invoice already delivered (the goods left)", async () => {
    const draftId = await newDraft();
    harness.failure = { mode: "rejected" };
    const rejected = await invoiceAction({
      source: { kind: "draft", draftId, customerId: genericId, items: items() },
      paymentTerm: "cash",
      deliverNow: true,
      isStockpile: false,
      clientRequestId: requestId(),
    });
    if (!rejected.ok) throw new Error(rejected.error);
    expect(rejected.result.outcome.next.kind).toBe("invoice_delivery_note");
    expect(await exists(draftId)).toBe(false);
  });

  it("a draft whose sale exists (its deletion failed) cannot be sold or saved again", async () => {
    const draftId = await newDraft();
    // What the action does, without the deletion afterwards.
    await issueSale(
      db,
      createMockAuthorizer({ store }),
      {
        customerId: genericId,
        items: items(),
        paymentTerm: "account",
        deliverNow: false,
        clientRequestId: draftRequestKey(draftId, "lost-deletion-0001"),
      },
      { userId: counterUserId },
    );
    expect(await findSaleOfDraft(db, draftId)).not.toBeNull();
    const again = await invoiceAction({
      source: { kind: "draft", draftId, customerId: genericId, items: items() },
      paymentTerm: "cash",
      deliverNow: true,
      isStockpile: false,
      clientRequestId: requestId(),
    });
    expect(again.ok).toBe(false);
    if (!again.ok) expect(again.error).toMatch(/ya se vendió/);
    const saved = await saveQuoteAction({ draftId, customerId: genericId, items: items(), issue: true });
    expect(saved.ok).toBe(false);
  });

  it("refuses a 'draft' that is not a draft quote made in the editor", async () => {
    const issued = await saveQuoteAction({ customerId: genericId, items: items(), issue: true });
    if (!issued.ok) throw new Error(issued.error);
    const result = await deliveryNoteAction({
      source: { kind: "draft", draftId: issued.quote.id, customerId: genericId, items: items() },
      clientRequestId: requestId(),
    });
    expect(result).toEqual({ ok: false, error: t("counter.errors.notAnEditableDraft") });
    expect(await exists(issued.quote.id)).toBe(true);
  });
});

describe("after a commit nothing throws", () => {
  it("afterCommit turns a failure into a Spanish warning and returns the fallback", async () => {
    const warnings: string[] = [];
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const value = await afterCommit("test", warnings, "fallback", async () => {
      throw new Error("boom");
    });
    spy.mockRestore();
    expect(value).toBe("fallback");
    expect(warnings).toEqual([t("counter.warnings.afterCommit")]);
  });
});
