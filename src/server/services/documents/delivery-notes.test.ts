import { and, asc, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { DomainError, type DomainErrorCode } from "@/domain/errors";
import { createInMemoryMockStore, createMockAuthorizer, type MockFailure } from "@/server/arca/mock";
import {
  articles,
  auditLog,
  currentStock,
  customers,
  documentItems,
  documents,
  stockMovements,
  users,
} from "@/server/db/schema";
import { createTestDb, type TestDb } from "@/server/db/testing";
import type { Db } from "@/server/db/types";

import { seedMasterData } from "../../../../scripts/seed/master";
import {
  getStock,
  listDeliveredNotInvoiced,
  listDeliveryNotes,
  listPendingDeliveries,
  listPendingDeliveriesPage,
  listStock,
  listStockMovements,
  quoteInvoicingLines,
} from "../stock";
import { quoteProgress } from "@/domain/quote-progress";

import {
  createFromOrigin,
  createQuote,
  defaultInvoicingOptions,
  getConversionStatus,
  issueCreditNote,
  issueDeliveryNote,
  issueDeliveryNoteDraft,
  issueInvoice,
  issueSale,
  registerInvoicingHook,
  retryPendingInvoice,
  unregisterInvoicingHook,
  voidDeliveryNote,
} from "./index";

let testDb: TestDb;
let db: Db;
let actor: { userId: number };
let customerId: number;
/** Articles not used by any other test of the file get their own stock story. */
const pool: number[] = [];
const nextArticle = () => {
  const id = pool.shift();
  if (id === undefined) throw new Error("out of test articles");
  return id;
};

const store = createInMemoryMockStore();
const arca = (failure: MockFailure = { mode: "none" }) => createMockAuthorizer({ store, failure });
const hooks = defaultInvoicingOptions();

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

async function stockOf(articleId: number): Promise<string> {
  const [row] = await db.select().from(currentStock).where(eq(currentStock.articleId, articleId));
  return row!.quantity;
}

async function movementsOf(documentId: number) {
  return db
    .select({ articleId: stockMovements.articleId, quantity: stockMovements.quantity, reason: stockMovements.reason })
    .from(stockMovements)
    .where(eq(stockMovements.documentId, documentId))
    .orderBy(asc(stockMovements.id));
}

/** The view is the sum of the movements, for every article (the invariant of the task). */
async function expectViewMatchesMovements(): Promise<void> {
  const rows = await db
    .select({
      id: articles.id,
      view: currentStock.quantity,
      sum: sql<string>`coalesce((select sum(m.quantity) from ${stockMovements} m where m.article_id = ${articles.id}), 0)::numeric(18, 3)`,
    })
    .from(articles)
    .innerJoin(currentStock, eq(currentStock.articleId, articles.id));
  expect(rows.length).toBeGreaterThan(0);
  expect(rows.filter((row) => row.view !== row.sum)).toEqual([]);
}

async function itemsOf(documentId: number) {
  return db.select().from(documentItems).where(eq(documentItems.documentId, documentId)).orderBy(asc(documentItems.id));
}

async function deliveryNotesFrom(originId: number) {
  return db
    .select({ id: documents.id, status: documents.status })
    .from(documents)
    .where(and(eq(documents.originId, originId), eq(documents.type, "delivery_note")));
}

function directInvoice(articleId: number, quantity: string, authorizer = arca(), extra = {}) {
  return issueInvoice(
    db,
    authorizer,
    { customerId, items: [{ articleId, quantity }], paymentTerm: "account", ...extra },
    actor,
    hooks,
  );
}

beforeAll(async () => {
  testDb = await createTestDb();
  db = testDb.db;
  await seedMasterData(db);
  const [admin] = await db.select({ id: users.id }).from(users).where(eq(users.role, "admin"));
  actor = { userId: admin!.id };
  const [customer] = await db
    .select({ id: customers.id })
    .from(customers)
    .where(and(eq(customers.vatCondition, "vat_registered"), eq(customers.active, true)))
    .orderBy(asc(customers.id))
    .limit(1);
  customerId = customer!.id;
  const rows = await db
    .select({ id: articles.id })
    .from(articles)
    .where(eq(articles.active, true))
    .orderBy(asc(articles.id))
    .limit(80);
  pool.push(...rows.map((row) => row.id));
}, 120_000);

afterAll(async () => {
  await testDb?.close();
});

describe("issueDeliveryNote", () => {
  it("a standalone delivery note takes the goods out: one negative movement per item, letter X, numbered", async () => {
    const [a, b] = [nextArticle(), nextArticle()];
    await db.insert(stockMovements).values({ articleId: a, quantity: "100", reason: "opening" });

    const note = await issueDeliveryNote(
      db,
      { customerId, items: [{ articleId: a, quantity: "10" }, { articleId: b, quantity: "2.5" }, { articleId: a, quantity: "1" }] },
      actor,
    );
    expect(note).toMatchObject({ status: "issued", originId: null, customerId });
    expect(note.number).toBeGreaterThan(0);
    const [row] = await db.select().from(documents).where(eq(documents.id, note.id));
    expect(row).toMatchObject({ type: "delivery_note", letter: "X", status: "issued" });
    // Prices kept as a snapshot of the customer's list (for a later invoice).
    expect((await itemsOf(note.id)).every((item) => Number(item.unitPrice) > 0)).toBe(true);

    expect(await movementsOf(note.id)).toEqual([
      { articleId: a, quantity: "-10.000", reason: "delivery_note" },
      { articleId: b, quantity: "-2.500", reason: "delivery_note" },
      { articleId: a, quantity: "-1.000", reason: "delivery_note" },
    ]);
    expect(await stockOf(a)).toBe("89.000");
    expect(await stockOf(b)).toBe("-2.500");
    // Not blocked: the article left below zero comes back as a warning.
    expect(note.stockWarnings).toEqual([expect.objectContaining({ articleId: b, stock: "-2.500" })]);
    await expectViewMatchesMovements();
  });

  it("an invoice alone moves no stock", async () => {
    const a = nextArticle();
    const invoice = await directInvoice(a, "7");
    expect(invoice.status).toBe("authorized");
    expect(await movementsOf(invoice.id)).toEqual([]);
    expect(await stockOf(a)).toBe("0.000");
  });

  it("partial deliveries from an invoice never exceed what was invoiced", async () => {
    const a = nextArticle();
    const invoice = await directInvoice(a, "10");
    const [line] = await itemsOf(invoice.id);
    const deliver = (quantity: string) =>
      issueDeliveryNote(db, { originId: invoice.id, selection: [{ originItemId: line!.id, quantity }] }, actor);

    await deliver("4");
    await deliver("5.5");
    await expectCode(deliver("0.6"), "conversion_quantity_exceeded");
    const last = await issueDeliveryNote(db, { originId: invoice.id }, actor); // all that is left
    expect((await itemsOf(last.id)).map((item) => item.quantity)).toEqual(["0.500"]);
    await expectCode(issueDeliveryNote(db, { originId: invoice.id }, actor), "nothing_left_to_convert");

    expect(await stockOf(a)).toBe("-10.000");
    const [status] = await getConversionStatus(db, invoice.id);
    expect(status).toMatchObject({ delivered: "10.000", remaining: { delivery_note: "0.000" } });
    await expectViewMatchesMovements();
  });

  it("capacity holds across branches: quote -> delivery note and quote -> invoice -> delivery note", async () => {
    const a = nextArticle();
    const quote = await createQuote(db, { customerId, items: [{ articleId: a, quantity: "10" }] }, actor);
    const [quoteLine] = await itemsOf(quote.id);
    await issueDeliveryNote(db, { originId: quote.id, selection: [{ originItemId: quoteLine!.id, quantity: "4" }] }, actor);

    const invoice = await issueInvoice(db, arca(), { originId: quote.id, paymentTerm: "account" }, actor, hooks);
    const [invoiceLine] = await itemsOf(invoice.id);
    expect(invoiceLine!.quantity).toBe("10.000");
    await expectCode(
      issueDeliveryNote(db, { originId: invoice.id, selection: [{ originItemId: invoiceLine!.id, quantity: "6.001" }] }, actor),
      "conversion_quantity_exceeded",
    );
    await issueDeliveryNote(db, { originId: invoice.id }, actor);
    await expectCode(issueDeliveryNote(db, { originId: quote.id }, actor), "nothing_left_to_convert");
    expect(await stockOf(a)).toBe("-10.000");
  });

  it("delivers from an invoice still pending_cae (a delivery note needs no CAE)", async () => {
    const a = nextArticle();
    const invoice = await directInvoice(a, "3", arca({ mode: "unavailable" }));
    expect(invoice.status).toBe("pending_cae");
    await issueDeliveryNote(db, { originId: invoice.id }, actor);
    expect(await stockOf(a)).toBe("-3.000");
  });

  it("a draft moves nothing until it is issued by this service", async () => {
    const a = nextArticle();
    const draft = await issueDeliveryNote(db, { customerId, items: [{ articleId: a, quantity: "2" }], status: "draft" }, actor);
    expect(draft).toMatchObject({ status: "draft", number: null, stockWarnings: [] });
    expect(await movementsOf(draft.id)).toEqual([]);

    const issued = await issueDeliveryNoteDraft(db, draft.id, actor);
    expect(issued.status).toBe("issued");
    expect(issued.number).toBeGreaterThan(0);
    expect(await movementsOf(draft.id)).toEqual([{ articleId: a, quantity: "-2.000", reason: "delivery_note" }]);
    await expectCode(issueDeliveryNoteDraft(db, draft.id, actor), "invalid_status_transition");

    // A draft made with createFromOrigin is re-checked against what is left when issued.
    const invoice = await directInvoice(a, "5");
    const fromOrigin = await createFromOrigin(db, { originId: invoice.id, type: "delivery_note" }, actor);
    await issueDeliveryNote(db, { originId: invoice.id, selection: [{ originItemId: (await itemsOf(invoice.id))[0]!.id, quantity: "1" }] }, actor);
    await expectCode(issueDeliveryNoteDraft(db, fromOrigin.id, actor), "conversion_quantity_exceeded");
  });

  it("does not deliver a stockpile invoice (T17 does)", async () => {
    const a = nextArticle();
    const invoice = await directInvoice(a, "5", arca(), { isStockpile: true });
    await expectCode(issueDeliveryNote(db, { originId: invoice.id }, actor), "stockpile_delivery_not_available");
  });
});

describe("voidDeliveryNote", () => {
  it("puts the goods back, frees the capacity, and cannot be voided twice", async () => {
    const a = nextArticle();
    const invoice = await directInvoice(a, "10");
    const note = await issueDeliveryNote(db, { originId: invoice.id }, actor);
    expect(await stockOf(a)).toBe("-10.000");
    await expectCode(issueDeliveryNote(db, { originId: invoice.id }, actor), "nothing_left_to_convert");

    await expectCode(voidDeliveryNote(db, note.id, actor, "  "), "void_reason_required");
    expect(await voidDeliveryNote(db, note.id, actor, "Se cargó mal")).toEqual({ id: note.id, status: "voided" });
    expect(await movementsOf(note.id)).toEqual([
      { articleId: a, quantity: "-10.000", reason: "delivery_note" },
      { articleId: a, quantity: "10.000", reason: "delivery_note" },
    ]);
    expect(await stockOf(a)).toBe("0.000");
    const [audit] = await db
      .select({ data: auditLog.data })
      .from(auditLog)
      .where(and(eq(auditLog.entity, "documents"), eq(auditLog.entityId, note.id), eq(auditLog.action, "void")));
    expect(audit!.data).toMatchObject({ reason: "Se cargó mal", from: "issued" });

    await expectCode(voidDeliveryNote(db, note.id, actor, "otra vez"), "invalid_status_transition");
    // Voided children do not count: the invoice can be delivered again.
    const [status] = await getConversionStatus(db, invoice.id);
    expect(status!.remaining.delivery_note).toBe("10.000");
    await issueDeliveryNote(db, { originId: invoice.id }, actor);
    expect(await stockOf(a)).toBe("-10.000");
    await expectViewMatchesMovements();
  });

  it("voiding a draft writes no movement; a non delivery note is refused", async () => {
    const a = nextArticle();
    const draft = await issueDeliveryNote(db, { customerId, items: [{ articleId: a, quantity: "1" }], status: "draft" }, actor);
    await voidDeliveryNote(db, draft.id, actor, "No va");
    expect(await movementsOf(draft.id)).toEqual([]);
    const quote = await createQuote(db, { customerId, items: [{ articleId: a, quantity: "1" }] }, actor);
    await expectCode(voidDeliveryNote(db, quote.id, actor, "x"), "not_a_delivery_note");
  });

  it("an invoice made from the delivery note stays; its goods show up as pending delivery again", async () => {
    const a = nextArticle();
    const note = await issueDeliveryNote(db, { customerId, items: [{ articleId: a, quantity: "4" }] }, actor);
    const invoice = await issueInvoice(db, arca(), { originId: note.id, paymentTerm: "account" }, actor, hooks);
    expect(invoice.status).toBe("authorized");
    expect((await getConversionStatus(db, invoice.id))[0]!.remaining.delivery_note).toBe("0.000");

    await voidDeliveryNote(db, note.id, actor, "No se entregó");
    const [rowAfter] = await db.select().from(documents).where(eq(documents.id, invoice.id));
    expect(rowAfter!.status).toBe("authorized");
    expect((await getConversionStatus(db, invoice.id))[0]!.remaining.delivery_note).toBe("4.000");
    expect((await listPendingDeliveries(db, { customerId })).map((row) => row.invoiceId)).toContain(invoice.id);
  });

  it("cannot void a delivery note whose goods already came back with a credit note", async () => {
    const a = nextArticle();
    const invoice = await directInvoice(a, "10");
    const note = await issueDeliveryNote(db, { originId: invoice.id }, actor);
    const [line] = await itemsOf(invoice.id);
    await issueCreditNote(db, arca(), { invoiceId: invoice.id, selection: [{ originItemId: line!.id, quantity: "3" }], returnsGoods: true }, actor, hooks);
    await expectCode(voidDeliveryNote(db, note.id, actor, "x"), "delivery_note_has_returns");
    expect(await stockOf(a)).toBe("-7.000");
  });
});

describe("credit notes and stock", () => {
  it("returnsGoods puts the goods back when authorized; without it nothing moves", async () => {
    const a = nextArticle();
    const invoice = await directInvoice(a, "10");
    await issueDeliveryNote(db, { originId: invoice.id }, actor);
    const [line] = await itemsOf(invoice.id);

    const back = await issueCreditNote(
      db,
      arca(),
      { invoiceId: invoice.id, selection: [{ originItemId: line!.id, quantity: "4" }], returnsGoods: true },
      actor,
      hooks,
    );
    expect(back.status).toBe("authorized");
    expect(await movementsOf(back.id)).toEqual([{ articleId: a, quantity: "4.000", reason: "return" }]);
    expect(await stockOf(a)).toBe("-6.000");

    const creditOnly = await issueCreditNote(
      db,
      arca(),
      { invoiceId: invoice.id, selection: [{ originItemId: line!.id, quantity: "2" }] },
      actor,
      hooks,
    );
    expect(await movementsOf(creditOnly.id)).toEqual([]);
    expect(await stockOf(a)).toBe("-6.000");
    await expectViewMatchesMovements();
  });

  it("a delivery note made from an invoice is never offered for invoicing after a credit note with return", async () => {
    const a = nextArticle();
    const quote = await createQuote(db, { customerId, items: [{ articleId: a, quantity: "10" }] }, actor);
    const invoice = await issueInvoice(db, arca(), { originId: quote.id, paymentTerm: "account" }, actor, hooks);
    const [invoiceLine] = await itemsOf(invoice.id);
    const note = await issueDeliveryNote(
      db,
      { originId: invoice.id, selection: [{ originItemId: invoiceLine!.id, quantity: "4" }] },
      actor,
    );
    await issueCreditNote(
      db,
      arca(),
      { invoiceId: invoice.id, selection: [{ originItemId: invoiceLine!.id, quantity: "2" }], returnsGoods: true },
      actor,
      hooks,
    );
    const [noteStatus] = await getConversionStatus(db, note.id);
    expect(noteStatus).toMatchObject({ invoiced: "4.000", returned: "0.000", remaining: { invoice: "0.000" } });
    expect((await listDeliveredNotInvoiced(db, { customerId })).map((row) => row.deliveryNoteId)).not.toContain(note.id);
    // The returned goods close that part of the sale: the quote has nothing to invoice again
    // (DECISIONES 87); the invoice (8 still billed, 2 out) still has 6 to deliver.
    expect((await getConversionStatus(db, quote.id))[0]!.remaining.invoice).toBe("0.000");
    expect((await getConversionStatus(db, invoice.id))[0]!.remaining.delivery_note).toBe("6.000");
    // Derived list state (T21): 8 of 10 invoiced after the credit note.
    const lines = (await quoteInvoicingLines(db, [quote.id])).get(quote.id);
    expect(lines).toEqual([{ quantity: "10.000", invoiced: "8.000" }]);
    expect(quoteProgress("quote", "issued", lines!)).toBe("partly_invoiced");
  });

  it("delivery note -> invoice -> credit note: returned goods are not invoiced again, credited-only goods are", async () => {
    for (const [returnsGoods, expected] of [
      [true, "0.000"],
      [false, "2.000"],
    ] as const) {
      const a = nextArticle();
      const note = await issueDeliveryNote(db, { customerId, items: [{ articleId: a, quantity: "5" }] }, actor);
      const invoice = await issueInvoice(db, arca(), { originId: note.id, paymentTerm: "account" }, actor, hooks);
      const [invoiceLine] = await itemsOf(invoice.id);
      await issueCreditNote(
        db,
        arca(),
        { invoiceId: invoice.id, selection: [{ originItemId: invoiceLine!.id, quantity: "2" }], returnsGoods },
        actor,
        hooks,
      );
      expect((await getConversionStatus(db, note.id))[0]!.remaining.invoice).toBe(expected);
      const listed = (await listDeliveredNotInvoiced(db, { customerId })).find((row) => row.deliveryNoteId === note.id);
      expect(listed?.items[0]?.notInvoiced ?? "0.000").toBe(expected);
    }
  });

  it("cannot return goods that were never delivered (nothing is written)", async () => {
    const a = nextArticle();
    const invoice = await directInvoice(a, "10");
    const [line] = await itemsOf(invoice.id);
    await issueDeliveryNote(db, { originId: invoice.id, selection: [{ originItemId: line!.id, quantity: "2" }] }, actor);
    const before = await db.select({ id: documents.id }).from(documents).where(eq(documents.originId, invoice.id));
    await expectCode(
      issueCreditNote(db, arca(), { invoiceId: invoice.id, selection: [{ originItemId: line!.id, quantity: "3" }], returnsGoods: true }, actor, hooks),
      "returns_exceed_delivered",
    );
    expect(await db.select({ id: documents.id }).from(documents).where(eq(documents.originId, invoice.id))).toEqual(before);
  });

  it("the return is written once when the authorization arrives by retry or by adoption", async () => {
    const a = nextArticle();
    const invoice = await directInvoice(a, "10");
    await issueDeliveryNote(db, { originId: invoice.id }, actor);
    const [line] = await itemsOf(invoice.id);
    const creditNote = (failure: MockFailure) =>
      issueCreditNote(
        db,
        arca(failure),
        { invoiceId: invoice.id, selection: [{ originItemId: line!.id, quantity: "1" }], returnsGoods: true },
        actor,
        hooks,
      );

    const unreachable = await creditNote({ mode: "unavailable" });
    expect(unreachable.status).toBe("pending_cae");
    expect(await movementsOf(unreachable.id)).toEqual([]);
    expect((await retryPendingInvoice(db, arca(), unreachable.id, actor, hooks)).status).toBe("authorized");
    expect(await retryPendingInvoice(db, arca(), unreachable.id, actor, hooks)).toMatchObject({ status: "authorized" });
    expect(await movementsOf(unreachable.id)).toEqual([{ articleId: a, quantity: "1.000", reason: "return" }]);

    const lost = await creditNote({ mode: "lost_response", calls: 1 });
    expect(lost.status).toBe("pending_cae");
    expect((await retryPendingInvoice(db, arca(), lost.id, actor, hooks)).status).toBe("authorized");
    expect(await movementsOf(lost.id)).toEqual([{ articleId: a, quantity: "1.000", reason: "return" }]);
    expect(await stockOf(a)).toBe("-8.000");
    await expectViewMatchesMovements();
  });
});

describe("issueSale (facturar y entregar)", () => {
  it("authorized: the delivery note is made from the invoice, with its movements, exactly once", async () => {
    const [a, b] = [nextArticle(), nextArticle()];
    const sale = await issueSale(
      db,
      arca(),
      { customerId, items: [{ articleId: a, quantity: "5" }, { articleId: b, quantity: "2" }], paymentTerm: "account", deliverNow: true },
      actor,
      hooks,
    );
    expect(sale.invoice.status).toBe("authorized");
    expect(sale.delivery).toMatchObject({ status: "delivered", beforeAuthorization: false });
    const notes = await deliveryNotesFrom(sale.invoice.id);
    expect(notes).toEqual([{ id: expect.any(Number), status: "issued" }]);
    expect(await stockOf(a)).toBe("-5.000");
    expect(await stockOf(b)).toBe("-2.000");
    expect((await getConversionStatus(db, sale.invoice.id)).map((item) => item.remaining.delivery_note)).toEqual(["0.000", "0.000"]);
    // A later retry of the authorized invoice does nothing more.
    await retryPendingInvoice(db, arca(), sale.invoice.id, actor, hooks);
    expect(await deliveryNotesFrom(sale.invoice.id)).toHaveLength(1);
  });

  it("without deliverNow it is a plain invoice", async () => {
    const a = nextArticle();
    const sale = await issueSale(db, arca(), { customerId, items: [{ articleId: a, quantity: "1" }], paymentTerm: "account", deliverNow: false }, actor, hooks);
    expect(sale.delivery).toEqual({ status: "not_requested" });
    expect(await deliveryNotesFrom(sale.invoice.id)).toEqual([]);
    expect(await stockOf(a)).toBe("0.000");
  });

  it("partial delivery by line; a selection above the invoice writes nothing", async () => {
    const [a, b] = [nextArticle(), nextArticle()];
    const input = {
      customerId,
      items: [{ articleId: a, quantity: "5" }, { articleId: b, quantity: "2" }],
      paymentTerm: "account" as const,
      deliverNow: true,
    };
    const countInvoices = async () =>
      (await db.select({ id: documents.id }).from(documents).where(eq(documents.type, "invoice"))).length;
    const invoicesBefore = await countInvoices();
    await expectCode(issueSale(db, arca(), { ...input, deliverySelection: [{ line: 0, quantity: "5.001" }] }, actor, hooks), "conversion_quantity_exceeded");
    await expectCode(issueSale(db, arca(), { ...input, deliverySelection: [{ line: 2, quantity: "1" }] }, actor, hooks), "invalid_delivery_selection");
    expect(await countInvoices()).toBe(invoicesBefore);

    const sale = await issueSale(db, arca(), { ...input, deliverySelection: [{ line: 0, quantity: "3" }] }, actor, hooks);
    expect(sale.delivery.status).toBe("delivered");
    expect(await stockOf(a)).toBe("-3.000");
    expect(await stockOf(b)).toBe("0.000");
    const pending = (await listPendingDeliveries(db, { customerId })).find((row) => row.invoiceId === sale.invoice.id);
    expect(pending!.items.map((item) => [item.articleId, item.remaining])).toEqual([
      [a, "2.000"],
      [b, "2.000"],
    ]);
  });

  it("ARCA unavailable: the goods leave anyway; the later authorization delivers nothing more", async () => {
    const a = nextArticle();
    const sale = await issueSale(
      db,
      arca({ mode: "unavailable" }),
      { customerId, items: [{ articleId: a, quantity: "4" }], paymentTerm: "account", deliverNow: true },
      actor,
      hooks,
    );
    expect(sale.invoice.status).toBe("pending_cae");
    expect(sale.delivery).toMatchObject({ status: "delivered", beforeAuthorization: true });
    expect(await stockOf(a)).toBe("-4.000");

    expect((await retryPendingInvoice(db, arca(), sale.invoice.id, actor, hooks)).status).toBe("authorized");
    expect(await deliveryNotesFrom(sale.invoice.id)).toHaveLength(1);
    expect(await stockOf(a)).toBe("-4.000");
  });

  it("lost answer: delivered once, also after the CAE is adopted", async () => {
    const a = nextArticle();
    const sale = await issueSale(
      db,
      arca({ mode: "lost_response", calls: 1 }),
      { customerId, items: [{ articleId: a, quantity: "6" }], paymentTerm: "account", deliverNow: true },
      actor,
      hooks,
    );
    expect(sale.invoice.status).toBe("pending_cae");
    expect(sale.delivery.status).toBe("delivered");
    // Another sale of the same sequence adopts the lost CAE in its reconciliation; its own
    // deliver hook must not touch the adopted invoice.
    const b = nextArticle();
    const other = await issueSale(db, arca(), { customerId, items: [{ articleId: b, quantity: "1" }], paymentTerm: "account", deliverNow: true }, actor, hooks);
    expect(other.invoice.status).toBe("authorized");
    const [adopted] = await db.select().from(documents).where(eq(documents.id, sale.invoice.id));
    expect(adopted!.status).toBe("authorized");
    expect(await deliveryNotesFrom(sale.invoice.id)).toHaveLength(1);
    expect(await deliveryNotesFrom(other.invoice.id)).toHaveLength(1);
    expect(await stockOf(a)).toBe("-6.000");
    expect(await stockOf(b)).toBe("-1.000");
  });

  it("ARCA rejected the invoice right away: the delivery note stays, delivered not invoiced", async () => {
    const a = nextArticle();
    const sale = await issueSale(
      db,
      arca({ mode: "rejected" }),
      { customerId, items: [{ articleId: a, quantity: "2" }], paymentTerm: "account", deliverNow: true },
      actor,
      hooks,
    );
    expect(sale.invoice.status).toBe("voided");
    expect(sale.delivery).toMatchObject({ status: "delivered", beforeAuthorization: true, invoiceVoided: true });
    const notes = await deliveryNotesFrom(sale.invoice.id);
    expect(notes).toEqual([{ id: expect.any(Number), status: "issued" }]);
    expect(await movementsOf(notes[0]!.id)).toEqual([{ articleId: a, quantity: "-2.000", reason: "delivery_note" }]);
    expect(await stockOf(a)).toBe("-2.000");
    const notInvoiced = await listDeliveredNotInvoiced(db, { customerId });
    expect(notInvoiced.find((row) => row.deliveryNoteId === notes[0]!.id)).toMatchObject({
      origin: { id: sale.invoice.id, type: "invoice", status: "voided" },
      items: [{ articleId: a, quantity: "2.000", notInvoiced: "2.000" }],
    });

    // Invoicing the delivery note covers it; its goods do not leave again.
    const invoice = await issueInvoice(db, arca(), { originId: notes[0]!.id, paymentTerm: "account" }, actor, hooks);
    expect(invoice.status).toBe("authorized");
    expect((await getConversionStatus(db, invoice.id))[0]).toMatchObject({ delivered: "2.000", remaining: { delivery_note: "0.000" } });
    expect((await listDeliveredNotInvoiced(db, { customerId })).map((row) => row.deliveryNoteId)).not.toContain(notes[0]!.id);
    expect(await stockOf(a)).toBe("-2.000");
  });

  it("a resubmit after a rejection issues a new invoice but does not deliver again", async () => {
    const a = nextArticle();
    const input = {
      customerId,
      items: [{ articleId: a, quantity: "2" }],
      paymentTerm: "account" as const,
      deliverNow: true,
      clientRequestId: "sale-rejected-then-again",
    };
    const first = await issueSale(db, arca({ mode: "rejected" }), input, actor, hooks);
    const [firstNote] = await deliveryNotesFrom(first.invoice.id);
    const second = await issueSale(db, arca(), input, actor, hooks);
    expect(second.invoice.id).not.toBe(first.invoice.id);
    expect(second.invoice.status).toBe("authorized");
    expect(second).toMatchObject({ delivery: { status: "nothing_to_deliver" }, earlierDeliveryNoteIds: [firstNote!.id] });
    expect(await deliveryNotesFrom(second.invoice.id)).toEqual([]);
    expect(await stockOf(a)).toBe("-2.000");
  });

  it("D/E: a resubmit with the same clientRequestId returns the same invoice and its delivery, once", async () => {
    for (const failure of [{ mode: "unavailable" } as const, { mode: "none" } as const]) {
      const a = nextArticle();
      const input = {
        customerId,
        items: [{ articleId: a, quantity: "3" }],
        paymentTerm: "account" as const,
        deliverNow: true,
        clientRequestId: `sale-${failure.mode}`,
      };
      const first = await issueSale(db, arca(failure), input, actor, hooks);
      expect(first.reused).toBeUndefined();
      expect(first.delivery.status).toBe("delivered");
      const second = await issueSale(db, arca(failure), input, actor, hooks);
      expect(second.reused).toBe(true);
      expect(second.invoice.id).toBe(first.invoice.id);
      expect(second.delivery).toMatchObject({
        status: "delivered",
        beforeAuthorization: failure.mode === "unavailable",
        deliveryNote: { id: first.delivery.status === "delivered" ? first.delivery.deliveryNote.id : -1 },
      });
      expect(await deliveryNotesFrom(first.invoice.id)).toHaveLength(1);
      expect(await stockOf(a)).toBe("-3.000");

      // Authorized later by a retry: still one delivery.
      await retryPendingInvoice(db, arca(), first.invoice.id, actor, hooks);
      const third = await issueSale(db, arca(), input, actor, hooks);
      expect(third).toMatchObject({ reused: true, invoice: { id: first.invoice.id, status: "authorized" } });
      expect(third.delivery).toMatchObject({ status: "delivered", beforeAuthorization: false });
      expect(await deliveryNotesFrom(first.invoice.id)).toHaveLength(1);
      expect(await stockOf(a)).toBe("-3.000");
    }
  });

  it("F: a concurrent double click with the same clientRequestId delivers once", async () => {
    const a = nextArticle();
    const input = {
      customerId,
      items: [{ articleId: a, quantity: "3" }],
      paymentTerm: "account" as const,
      deliverNow: true,
      clientRequestId: "sale-double-click",
    };
    const [one, two] = await Promise.all([
      issueSale(db, arca({ mode: "unavailable" }), input, actor, hooks),
      issueSale(db, arca({ mode: "unavailable" }), input, actor, hooks),
    ]);
    expect(one.invoice.id).toBe(two.invoice.id);
    expect([one.reused ?? false, two.reused ?? false].sort()).toEqual([false, true]);
    expect([one.delivery.status, two.delivery.status]).toEqual(["delivered", "delivered"]);
    expect(await deliveryNotesFrom(one.invoice.id)).toHaveLength(1);
    expect(await stockOf(a)).toBe("-3.000");
  });

  it("I: our processing fails after the invoice is saved: invoice and delivery note stay, delivered once", async () => {
    const a = nextArticle();
    registerInvoicingHook("test.sale-failure", async () => {
      throw new Error("boom");
    });
    let sale: Awaited<ReturnType<typeof issueSale>>;
    try {
      sale = await issueSale(
        db,
        arca(),
        { customerId, items: [{ articleId: a, quantity: "5" }], paymentTerm: "account", deliverNow: true },
        actor,
        hooks,
      );
    } finally {
      unregisterInvoicingHook("test.sale-failure");
    }
    expect(sale.invoice).toMatchObject({ status: "pending_cae", processingFailed: true });
    expect(sale.delivery).toMatchObject({ status: "delivered", beforeAuthorization: true });
    expect(await stockOf(a)).toBe("-5.000");
    expect((await retryPendingInvoice(db, arca(), sale.invoice.id, actor, hooks)).status).toBe("authorized");
    expect(await deliveryNotesFrom(sale.invoice.id)).toHaveLength(1);
    expect(await stockOf(a)).toBe("-5.000");
  });

  it("a delivery that cannot be issued writes no invoice either", async () => {
    const a = nextArticle();
    const countDocs = async () => (await db.select({ id: documents.id }).from(documents)).length;
    const before = await countDocs();
    await expectCode(
      issueSale(
        db,
        arca(),
        { customerId, items: [{ articleId: a, quantity: "1" }], paymentTerm: "account", deliverNow: true, deliverySelection: [{ line: 0, quantity: "2" }] },
        actor,
        hooks,
      ),
      "conversion_quantity_exceeded",
    );
    expect(await countDocs()).toBe(before);
    expect(await stockOf(a)).toBe("0.000");
  });

  it("from a quote already delivered: nothing to deliver", async () => {
    const a = nextArticle();
    const quote = await createQuote(db, { customerId, items: [{ articleId: a, quantity: "3" }] }, actor);
    await issueDeliveryNote(db, { originId: quote.id }, actor);
    const sale = await issueSale(db, arca(), { originId: quote.id, paymentTerm: "account", deliverNow: true }, actor, hooks);
    expect(sale.invoice.status).toBe("authorized");
    expect(sale.delivery).toEqual({ status: "nothing_to_deliver" });
    expect(await stockOf(a)).toBe("-3.000");
  });

  it("refuses to deliver a stockpile invoice", async () => {
    const a = nextArticle();
    await expectCode(
      issueSale(db, arca(), { customerId, items: [{ articleId: a, quantity: "1" }], paymentTerm: "account", isStockpile: true, deliverNow: true }, actor, hooks),
      "stockpile_delivery_not_available",
    );
  });
});

describe("returned goods never reopen delivery capacity beyond what was sold", () => {
  it("A: delivery note 10 -> invoice -> credit note returning 4: 0 left, delivered 10, returned 4", async () => {
    const a = nextArticle();
    const note = await issueDeliveryNote(db, { customerId, items: [{ articleId: a, quantity: "10" }] }, actor);
    const invoice = await issueInvoice(db, arca(), { originId: note.id, paymentTerm: "account" }, actor, hooks);
    const [line] = await itemsOf(invoice.id);
    await issueCreditNote(db, arca(), { invoiceId: invoice.id, selection: [{ originItemId: line!.id, quantity: "4" }], returnsGoods: true }, actor, hooks);
    expect(await stockOf(a)).toBe("-6.000");
    expect((await getConversionStatus(db, invoice.id))[0]).toMatchObject({
      delivered: "10.000",
      returned: "4.000",
      remaining: { delivery_note: "0.000" },
    });
    expect((await listPendingDeliveries(db, { customerId })).map((row) => row.invoiceId)).not.toContain(invoice.id);
    await expectCode(issueDeliveryNote(db, { originId: invoice.id }, actor), "nothing_left_to_convert");
    expect(await stockOf(a)).toBe("-6.000");
  });

  it("B: quote 10 -> delivery 4; quote -> invoice 10 -> credit note returning 4: 6 left", async () => {
    const a = nextArticle();
    const quote = await createQuote(db, { customerId, items: [{ articleId: a, quantity: "10" }] }, actor);
    const [quoteLine] = await itemsOf(quote.id);
    await issueDeliveryNote(db, { originId: quote.id, selection: [{ originItemId: quoteLine!.id, quantity: "4" }] }, actor);
    const invoice = await issueInvoice(db, arca(), { originId: quote.id, paymentTerm: "account" }, actor, hooks);
    const [line] = await itemsOf(invoice.id);
    await issueCreditNote(db, arca(), { invoiceId: invoice.id, selection: [{ originItemId: line!.id, quantity: "4" }], returnsGoods: true }, actor, hooks);
    expect((await getConversionStatus(db, invoice.id))[0]).toMatchObject({ delivered: "4.000", remaining: { delivery_note: "6.000" } });
    await issueDeliveryNote(db, { originId: invoice.id }, actor);
    expect(await stockOf(a)).toBe("-6.000");
    await expectCode(issueDeliveryNote(db, { originId: invoice.id }, actor), "nothing_left_to_convert");
  });

  it("C: delivery note 10 -> invoice -> full credit note with return: nothing to deliver again", async () => {
    const a = nextArticle();
    const note = await issueDeliveryNote(db, { customerId, items: [{ articleId: a, quantity: "10" }] }, actor);
    const invoice = await issueInvoice(db, arca(), { originId: note.id, paymentTerm: "account" }, actor, hooks);
    await issueCreditNote(db, arca(), { invoiceId: invoice.id, returnsGoods: true }, actor, hooks);
    expect(await stockOf(a)).toBe("0.000");
    await expectCode(issueDeliveryNote(db, { originId: invoice.id }, actor), "nothing_left_to_convert");
    expect(await stockOf(a)).toBe("0.000");
  });

  it("property: random chains keep deliveries within the root and stock == -(deliveries - returns)", async () => {
    let seed = 20261129;
    const rnd = () => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = seed;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const pick = <T>(list: readonly T[]): T => list[Math.floor(rnd() * list.length)]!;
    const someOf = (left: string) => {
      const max = Math.round(Number(left) * 1000);
      return (Math.max(1, Math.ceil(rnd() * max)) / 1000).toFixed(3);
    };
    const failures: MockFailure[] = [{ mode: "none" }, { mode: "none" }, { mode: "unavailable" }, { mode: "rejected" }];
    const ignoreDomain = async (promise: Promise<unknown>) => {
      try {
        await promise;
      } catch (error) {
        if (!(error instanceof DomainError)) throw error;
      }
    };

    for (let run = 0; run < 4; run += 1) {
      const a = nextArticle();
      const rootQty = 1 + Math.floor(rnd() * 10);
      const rootKind = pick(["quote", "invoice", "delivery_note"] as const);
      const docs: number[] = [];
      if (rootKind === "quote") {
        docs.push((await createQuote(db, { customerId, items: [{ articleId: a, quantity: String(rootQty) }] }, actor)).id);
      } else if (rootKind === "invoice") {
        docs.push((await directInvoice(a, String(rootQty))).id);
      } else {
        docs.push((await issueDeliveryNote(db, { customerId, items: [{ articleId: a, quantity: String(rootQty) }] }, actor)).id);
      }

      for (let step = 0; step < 14; step += 1) {
        const [doc] = await db.select().from(documents).where(eq(documents.id, pick(docs)));
        const [status] = await getConversionStatus(db, doc!.id);
        const action = rnd();
        if (doc!.type === "delivery_note" && doc!.status === "issued" && action < 0.2) {
          await ignoreDomain(voidDeliveryNote(db, doc!.id, actor, "prueba"));
        } else if (doc!.status === "pending_cae") {
          await retryPendingInvoice(db, arca(pick(failures)), doc!.id, actor, hooks);
        } else if (action < 0.5 && Number(status!.remaining.delivery_note) > 0) {
          const quantity = someOf(status!.remaining.delivery_note);
          docs.push((await issueDeliveryNote(db, { originId: doc!.id, selection: [{ originItemId: status!.itemId, quantity }] }, actor)).id);
        } else if (action < 0.75 && Number(status!.remaining.invoice) > 0) {
          const quantity = someOf(status!.remaining.invoice);
          const invoice = await issueInvoice(
            db,
            arca(pick(failures)),
            { originId: doc!.id, selection: [{ originItemId: status!.itemId, quantity }], paymentTerm: "account" },
            actor,
            hooks,
          );
          docs.push(invoice.id);
        } else if (Number(status!.remaining.credit_note) > 0) {
          const quantity = someOf(status!.remaining.credit_note);
          await ignoreDomain(
            issueCreditNote(
              db,
              arca(pick(failures)),
              { invoiceId: doc!.id, selection: [{ originItemId: status!.itemId, quantity }], returnsGoods: rnd() < 0.6 },
              actor,
              hooks,
            ).then((credit) => docs.push(credit.id)),
          );
        }

        const [sums] = await db
          .select({
            deliveries: sql<string>`coalesce(sum(case when ${documents.type} = 'delivery_note' and ${documents.status} = 'issued' then ${documentItems.quantity} end), 0)::numeric(14, 3)`,
            returns: sql<string>`coalesce(sum(case when ${documents.type} = 'credit_note' and ${documents.status} = 'authorized' and ${documents.returnsGoods} then ${documentItems.quantity} end), 0)::numeric(14, 3)`,
          })
          .from(documentItems)
          .innerJoin(documents, eq(documents.id, documentItems.documentId))
          .where(eq(documentItems.articleId, a));
        const context = `run ${run} step ${step} root ${rootKind} ${rootQty}`;
        expect(Number(sums!.deliveries), context).toBeLessThanOrEqual(rootQty);
        expect(Number(sums!.deliveries) - Number(sums!.returns), context).toBeGreaterThanOrEqual(0);
        expect(Number(await stockOf(a)), context).toBeCloseTo(-(Number(sums!.deliveries) - Number(sums!.returns)), 6);
      }
    }
    await expectViewMatchesMovements();
  }, 120_000);
});

describe("listPendingDeliveries / listDeliveredNotInvoiced (chain-aware SQL)", () => {
  it("equals getConversionStatus for every invoice of varied chains, and paginates", async () => {
    const [own] = await db
      .select({ id: customers.id })
      .from(customers)
      .where(and(eq(customers.vatCondition, "vat_registered"), eq(customers.active, true)))
      .orderBy(asc(customers.id))
      .offset(1)
      .limit(1);
    const other = own!.id;
    const invoiceOf = (input: Parameters<typeof issueInvoice>[2]) => issueInvoice(db, arca(), input, actor, hooks);

    // Invoice made from a delivery note (nothing pending).
    const a = nextArticle();
    const fromNote = await issueDeliveryNote(db, { customerId: other, items: [{ articleId: a, quantity: "5" }] }, actor);
    const invoiceFromNote = await invoiceOf({ originId: fromNote.id, paymentTerm: "account" });
    // Quote delivered through the quote, then invoiced (nothing pending).
    const quote = await createQuote(db, { customerId: other, items: [{ articleId: a, quantity: "4" }, { articleId: nextArticle(), quantity: "2" }] }, actor);
    await issueDeliveryNote(db, { originId: quote.id }, actor);
    const invoiceOfDeliveredQuote = await invoiceOf({ originId: quote.id, paymentTerm: "account" });
    // Quote partly delivered, invoiced, credited with and without return.
    const quote2 = await createQuote(db, { customerId: other, items: [{ articleId: a, quantity: "10" }] }, actor);
    const quote2Note = await issueDeliveryNote(db, { originId: quote2.id, selection: [{ originItemId: (await itemsOf(quote2.id))[0]!.id, quantity: "3" }] }, actor);
    const invoice2 = await invoiceOf({ originId: quote2.id, paymentTerm: "account" });
    const [line2] = await itemsOf(invoice2.id);
    await issueCreditNote(db, arca(), { invoiceId: invoice2.id, selection: [{ originItemId: line2!.id, quantity: "2" }], returnsGoods: true }, actor, hooks);
    await issueCreditNote(db, arca(), { invoiceId: invoice2.id, selection: [{ originItemId: line2!.id, quantity: "1" }] }, actor, hooks);
    // Direct invoices: partly delivered, untouched, and one with a delivery note voided.
    const direct = await invoiceOf({ customerId: other, items: [{ articleId: a, quantity: "7" }, { articleId: a, quantity: "1.5" }], paymentTerm: "account" });
    await issueDeliveryNote(db, { originId: direct.id, selection: [{ originItemId: (await itemsOf(direct.id))[0]!.id, quantity: "2.25" }] }, actor);
    const untouched = await invoiceOf({ customerId: other, items: [{ articleId: a, quantity: "3" }], paymentTerm: "account" });
    const voidedDelivery = await invoiceOf({ customerId: other, items: [{ articleId: a, quantity: "2" }], paymentTerm: "account" });
    const toVoid = await issueDeliveryNote(db, { originId: voidedDelivery.id }, actor);
    await voidDeliveryNote(db, toVoid.id, actor, "prueba");
    // Stockpile invoices never show up (T17).
    await invoiceOf({ customerId: other, items: [{ articleId: a, quantity: "1" }], paymentTerm: "account", isStockpile: true });

    const listed = await listPendingDeliveries(db, { customerId: other });
    const invoices = await db
      .select({ id: documents.id })
      .from(documents)
      .where(and(eq(documents.customerId, other), eq(documents.type, "invoice"), eq(documents.status, "authorized"), eq(documents.isStockpile, false)))
      .orderBy(asc(documents.date), asc(documents.id));
    const expected = [];
    for (const { id } of invoices) {
      const items = (await getConversionStatus(db, id))
        .filter((item) => Number(item.remaining.delivery_note) > 0)
        .map((item) => ({ itemId: item.itemId, quantity: item.quantity, delivered: item.delivered, remaining: item.remaining.delivery_note }));
      if (items.length > 0) expected.push({ invoiceId: id, items });
    }
    expect(
      listed.map((row) => ({
        invoiceId: row.invoiceId,
        items: row.items.map(({ itemId, quantity, delivered, remaining }) => ({ itemId, quantity, delivered, remaining })),
      })),
    ).toEqual(expected);
    const ids = listed.map((row) => row.invoiceId);
    expect(ids).not.toContain(invoiceFromNote.id);
    expect(ids).not.toContain(invoiceOfDeliveredQuote.id);
    expect(ids).toEqual(expect.arrayContaining([invoice2.id, direct.id, untouched.id, voidedDelivery.id]));
    expect(listed.find((row) => row.invoiceId === invoice2.id)!.items[0]).toMatchObject({ delivered: "3.000", remaining: "7.000" });

    const page = await listPendingDeliveriesPage(db, { customerId: other, pageSize: 2, page: 2 });
    expect(page.total).toBe(listed.length);
    expect(page.rows.map((row) => row.invoiceId)).toEqual(ids.slice(2, 4));
    expect((await listPendingDeliveries(db, { customerId: other, pageSize: 2 })).map((row) => row.invoiceId)).toEqual(ids.slice(0, 2));

    // Delivered, not invoiced (same rule as getConversionStatus, DECISIONES 87): of quote2 (10),
    // 7 are billed and still to deliver (the invoice lists 7 above), 2 came back and 1 left that
    // nobody bills any more (credited without return), so its delivery note is invoiceable for 1.
    const standalone = await issueDeliveryNote(db, { customerId: other, items: [{ articleId: a, quantity: "6" }] }, actor);
    await invoiceOf({ originId: standalone.id, selection: [{ originItemId: (await itemsOf(standalone.id))[0]!.id, quantity: "4" }], paymentTerm: "account" });
    const quote3 = await createQuote(db, { customerId: other, items: [{ articleId: a, quantity: "5" }] }, actor);
    const quote3Note = await issueDeliveryNote(db, { originId: quote3.id }, actor);
    const notInvoiced = await listDeliveredNotInvoiced(db, { customerId: other });
    expect((await getConversionStatus(db, quote2Note.id))[0]!.remaining.invoice).toBe("1.000");
    expect(notInvoiced.map((row) => [row.deliveryNoteId, row.items.map((item) => item.notInvoiced)])).toEqual([
      [quote2Note.id, ["1.000"]],
      [standalone.id, ["2.000"]],
      [quote3Note.id, ["5.000"]],
    ]);
    // Invoicing quote3 (from the quote) covers its delivery note.
    await invoiceOf({ originId: quote3.id, paymentTerm: "account" });
    expect((await listDeliveredNotInvoiced(db, { customerId: other })).map((row) => row.deliveryNoteId)).toEqual([quote2Note.id, standalone.id]);
  });
});

describe("stock reads", () => {
  it("kardex: newest first, with the running balance over all movements", async () => {
    const a = nextArticle();
    await db.insert(stockMovements).values({ articleId: a, quantity: "50", reason: "opening" });
    const first = await issueDeliveryNote(db, { customerId, items: [{ articleId: a, quantity: "8" }] }, actor);
    const second = await issueDeliveryNote(db, { customerId, items: [{ articleId: a, quantity: "2.5" }] }, actor);
    await voidDeliveryNote(db, first.id, actor, "error");

    const kardex = await listStockMovements(db, { articleId: a });
    expect(kardex.total).toBe(4);
    expect(kardex.rows.map((row) => [row.reason, row.quantity, row.balance])).toEqual([
      ["delivery_note", "8.000", "47.500"],
      ["delivery_note", "-2.500", "39.500"],
      ["delivery_note", "-8.000", "42.000"],
      ["opening", "50.000", "50.000"],
    ]);
    expect(kardex.rows[1]!.document).toMatchObject({ id: second.id, type: "delivery_note", letter: "X", number: second.number, customerId });
    expect(kardex.rows[3]!.document).toBeNull();
    expect(kardex.rows[0]!.balance).toBe(await stockOf(a));

    const page = await listStockMovements(db, { articleId: a, pageSize: 2, page: 2 });
    expect(page.rows.map((row) => row.balance)).toEqual(["42.000", "50.000"]);
    const today = kardex.rows[0]!.date;
    expect((await listStockMovements(db, { articleId: a, dateFrom: today, dateTo: today })).total).toBe(4);
    expect((await listStockMovements(db, { articleId: a, dateTo: "2000-01-01" })).total).toBe(0);
    await expectCode(listStockMovements(db, { articleId: a, dateFrom: "2026-02-30" }), "invalid_date_filter");

    expect(await getStock(db, a)).toMatchObject({ articleId: a, quantity: "47.500" });
    expect(await getStock(db, 99_999_999)).toBeNull();
  });

  it("lists stock with search and negatives, and delivery notes for the warehouse", async () => {
    const all = await listStock(db, { pageSize: 5 });
    expect(all.rows).toHaveLength(5);
    const negative = await listStock(db, { onlyNegative: true, pageSize: 200 });
    expect(negative.total).toBeGreaterThan(0);
    expect(negative.rows.every((row) => row.quantity.startsWith("-"))).toBe(true);
    const [some] = all.rows;
    const found = await listStock(db, { search: some!.code.toLowerCase() });
    expect(found.rows.map((row) => row.articleId)).toContain(some!.articleId);

    const notes = await listDeliveryNotes(db, { customerId, status: "issued" });
    expect(notes.total).toBeGreaterThan(0);
    expect(notes.rows.every((row) => row.status === "issued" && row.customerId === customerId)).toBe(true);
    expect(notes.rows[0]).not.toHaveProperty("total");
    const fromInvoice = notes.rows.find((row) => row.origin?.type === "invoice");
    expect(fromInvoice!.itemCount).toBeGreaterThan(0);
    const voided = await listDeliveryNotes(db, { status: "voided" });
    expect(voided.rows.every((row) => row.status === "voided")).toBe(true);
    await expectViewMatchesMovements();
  });
});
