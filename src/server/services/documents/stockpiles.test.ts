import { and, asc, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { DomainError, type DomainErrorCode } from "@/domain/errors";
import { toDecimal } from "@/domain/money";
import { createInMemoryMockStore, createMockAuthorizer, type MockFailure } from "@/server/arca/mock";
import {
  accountBalances,
  articles,
  currentStock,
  customers,
  documentItems,
  documents,
  pendingStockpile,
  prices,
  stockMovements,
  stockpileMovements,
  users,
} from "@/server/db/schema";
import { createTestDb, type TestDb } from "@/server/db/testing";
import type { Db } from "@/server/db/types";

import { buildDocumentPdf } from "@/server/pdf/load";
import { renderDocumentPdf } from "@/server/pdf/render";
import { extractPdfText } from "@/server/pdf/test-support";

import { seedMasterData } from "../../../../scripts/seed/master";
import { getCustomerStockpile, listCustomersWithStockpile, listPendingByArticle } from "../stockpiles";

import {
  createFromOrigin,
  createQuote,
  getConversionStatus,
  getDocument,
  getStockpileCreditPreview,
  issueCreditNote,
  issueDeliveryNote,
  issueFiscalDraft,
  issueInvoice,
  issueSale,
  issueStockpileDelivery,
  retryPendingInvoice,
  voidDeliveryNote,
  voidStockpileDelivery,
} from "./index";

let testDb: TestDb;
let db: Db;
let actor: { userId: number };
/** Each test gets its own customer, so pending balances do not mix. */
const customerPool: number[] = [];
const articlePool: number[] = [];
const nextCustomer = () => {
  const id = customerPool.shift();
  if (id === undefined) throw new Error("out of test customers");
  return id;
};
const nextArticle = () => {
  const id = articlePool.shift();
  if (id === undefined) throw new Error("out of test articles");
  return id;
};

const store = createInMemoryMockStore();
const arca = (failure: MockFailure = { mode: "none" }) => createMockAuthorizer({ store, failure });

async function expectCode(promise: Promise<unknown>, code: DomainErrorCode): Promise<DomainError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof DomainError) {
      expect(error.code).toBe(code);
      return error;
    }
    throw error;
  }
  throw new Error(`Expected ${code}, but the call succeeded`);
}

async function pendingOf(customerId: number, articleId: number): Promise<string> {
  const [row] = await db
    .select({ quantity: pendingStockpile.quantity })
    .from(pendingStockpile)
    .where(and(eq(pendingStockpile.customerId, customerId), eq(pendingStockpile.articleId, articleId)));
  return row?.quantity ?? "none";
}

async function stockOf(articleId: number): Promise<string> {
  const [row] = await db.select().from(currentStock).where(eq(currentStock.articleId, articleId));
  return row!.quantity;
}

async function balanceOf(customerId: number): Promise<string> {
  const [row] = await db
    .select({ balance: accountBalances.balance })
    .from(accountBalances)
    .where(eq(accountBalances.customerId, customerId));
  return row?.balance ?? "none";
}

async function stockpileMovementsOf(documentId: number) {
  return db
    .select({ articleId: stockpileMovements.articleId, quantity: stockpileMovements.quantity })
    .from(stockpileMovements)
    .where(eq(stockpileMovements.documentId, documentId))
    .orderBy(asc(stockpileMovements.id));
}

function stockpileInvoice(
  customerId: number,
  items: { articleId: number; quantity: string }[],
  authorizer = arca(),
) {
  return issueInvoice(db, authorizer, { customerId, items, paymentTerm: "account", isStockpile: true }, actor);
}

/** The view is the sum of the movements for every pair (the invariant). */
async function expectViewMatchesMovements(): Promise<void> {
  const rows = await db.execute<{ customer_id: number; article_id: number; view: string; total: string }>(sql`
    select v.customer_id, v.article_id, v.quantity::text as view,
      (select sum(m.quantity) from ${stockpileMovements} m
        where m.customer_id = v.customer_id and m.article_id = v.article_id)::numeric(18, 3)::text as total
    from ${pendingStockpile} v`);
  const list = (rows as unknown as { rows: { view: string; total: string }[] }).rows;
  expect(list.length).toBeGreaterThan(0);
  expect(list.filter((row) => row.view !== row.total)).toEqual([]);
}

beforeAll(async () => {
  testDb = await createTestDb();
  db = testDb.db;
  await seedMasterData(db);
  const [admin] = await db.select({ id: users.id }).from(users).where(eq(users.role, "admin"));
  actor = { userId: admin!.id };
  // Final consumers (invoice B, no CUIT needed), active, with a document so they are not the generic one.
  const rows = await db
    .select({ id: customers.id })
    .from(customers)
    .where(and(eq(customers.vatCondition, "final_consumer"), eq(customers.active, true)))
    .orderBy(asc(customers.id));
  customerPool.push(...rows.map((row) => row.id));
  const extra = await db
    .insert(customers)
    .values(Array.from({ length: 20 }, (_, index) => ({ legalName: `Acopio test ${index + 1}`, vatCondition: "final_consumer" as const })))
    .returning({ id: customers.id });
  customerPool.push(...extra.map((row) => row.id));
  const items = await db
    .select({ id: articles.id })
    .from(articles)
    .where(eq(articles.active, true))
    .orderBy(asc(articles.id))
    .limit(60);
  articlePool.push(...items.map((row) => row.id));
}, 120_000);

afterAll(async () => {
  await testDb?.close();
});

describe("stockpile invoice", () => {
  it("authorized: pending per article equals invoiced (two lines of one article summed); no stock moves", async () => {
    const customerId = nextCustomer();
    const [a, b] = [nextArticle(), nextArticle()];
    const invoice = await stockpileInvoice(customerId, [
      { articleId: a, quantity: "100" },
      { articleId: b, quantity: "2.5" },
      { articleId: a, quantity: "20" },
    ]);
    expect(invoice).toMatchObject({ status: "authorized", isStockpile: true });
    expect(await pendingOf(customerId, a)).toBe("120.000");
    expect(await pendingOf(customerId, b)).toBe("2.500");
    expect(await stockpileMovementsOf(invoice.id)).toHaveLength(2);
    const stock = await db.select().from(stockMovements).where(eq(stockMovements.documentId, invoice.id));
    expect(stock).toEqual([]);
    expect(await stockOf(a)).toBe("0.000");
  });

  it("left pending_cae posts nothing; the retry posts exactly once", async () => {
    const customerId = nextCustomer();
    const a = nextArticle();
    const invoice = await stockpileInvoice(customerId, [{ articleId: a, quantity: "10" }], arca({ mode: "unavailable" }));
    expect(invoice.status).toBe("pending_cae");
    expect(await pendingOf(customerId, a)).toBe("none");
    // Not deliverable before the CAE.
    await expectCode(
      issueStockpileDelivery(db, { customerId, items: [{ articleId: a, quantity: "1" }] }, actor),
      "stockpile_delivery_exceeds_pending",
    );
    expect((await retryPendingInvoice(db, arca(), invoice.id, actor)).status).toBe("authorized");
    expect((await retryPendingInvoice(db, arca(), invoice.id, actor)).status).toBe("authorized");
    expect(await stockpileMovementsOf(invoice.id)).toEqual([{ articleId: a, quantity: "10.000" }]);
  });

  it("a lost answer adopted by the retry, or by ANOTHER invoice's reconciliation, posts once", async () => {
    const customerId = nextCustomer();
    const a = nextArticle();
    const lost = await stockpileInvoice(customerId, [{ articleId: a, quantity: "7" }], arca({ mode: "lost_response", calls: 1 }));
    expect(lost.status).toBe("pending_cae");
    // Another invoice of the same sequence reconciles it first (adoption).
    const other = await stockpileInvoice(customerId, [{ articleId: a, quantity: "3" }]);
    expect(other.status).toBe("authorized");
    expect((await retryPendingInvoice(db, arca(), lost.id, actor)).status).toBe("authorized");
    expect(await stockpileMovementsOf(lost.id)).toEqual([{ articleId: a, quantity: "7.000" }]);
    expect(await pendingOf(customerId, a)).toBe("10.000");

    const second = await stockpileInvoice(customerId, [{ articleId: a, quantity: "1" }], arca({ mode: "lost_response", calls: 1 }));
    expect(second.status).toBe("pending_cae");
    expect((await retryPendingInvoice(db, arca(), second.id, actor)).status).toBe("authorized");
    expect(await stockpileMovementsOf(second.id)).toEqual([{ articleId: a, quantity: "1.000" }]);
  });

  it("is not deliverable through the normal delivery flow nor with issueSale deliverNow", async () => {
    const customerId = nextCustomer();
    const a = nextArticle();
    const invoice = await stockpileInvoice(customerId, [{ articleId: a, quantity: "5" }]);
    await expectCode(issueDeliveryNote(db, { originId: invoice.id }, actor), "stockpile_delivery_not_available");
    await expectCode(
      issueSale(
        db,
        arca(),
        { customerId, items: [{ articleId: a, quantity: "1" }], paymentTerm: "account", isStockpile: true, deliverNow: true },
        actor,
      ),
      "stockpile_delivery_not_available",
    );
  });

  it("from a quote: the quote can no longer be delivered; from a delivery note: rejected", async () => {
    const customerId = nextCustomer();
    const a = nextArticle();
    const quote = await createQuote(db, { customerId, items: [{ articleId: a, quantity: "10" }] }, actor);
    const invoice = await issueInvoice(db, arca(), { originId: quote.id, paymentTerm: "account", isStockpile: true }, actor);
    expect(invoice.status).toBe("authorized");
    expect((await getConversionStatus(db, quote.id))[0]!.remaining.delivery_note).toBe("0.000");
    await expectCode(issueDeliveryNote(db, { originId: quote.id }, actor), "nothing_left_to_convert");

    // Quote partly delivered: only the rest can be invoiced as stockpile.
    const quote2 = await createQuote(db, { customerId, items: [{ articleId: a, quantity: "10" }] }, actor);
    const [line] = await db.select().from(documentItems).where(eq(documentItems.documentId, quote2.id));
    await issueDeliveryNote(db, { originId: quote2.id, selection: [{ originItemId: line!.id, quantity: "4" }] }, actor);
    await expectCode(
      issueInvoice(db, arca(), { originId: quote2.id, paymentTerm: "account", isStockpile: true }, actor),
      "stockpile_origin_already_delivered",
    );
    const rest = await issueInvoice(
      db,
      arca(),
      { originId: quote2.id, selection: [{ originItemId: line!.id, quantity: "6" }], paymentTerm: "account", isStockpile: true },
      actor,
    );
    expect(rest.status).toBe("authorized");

    // A delivery note is not invoiced as stockpile.
    const note = await issueDeliveryNote(db, { customerId, items: [{ articleId: a, quantity: "1" }] }, actor);
    await expectCode(
      issueInvoice(db, arca(), { originId: note.id, paymentTerm: "account", isStockpile: true }, actor),
      "stockpile_invalid_origin",
    );
  });
});

describe("stockpile deliveries", () => {
  it("partial deliveries in sequence leave the right pending and move stock; void restores both", async () => {
    const customerId = nextCustomer();
    const a = nextArticle();
    await stockpileInvoice(customerId, [{ articleId: a, quantity: "200" }]);
    const first = await issueStockpileDelivery(db, { customerId, items: [{ articleId: a, quantity: "60" }], notes: "Obra calle 9" }, actor);
    expect(first.pendingAfter).toEqual([{ articleId: a, pending: "140.000" }]);
    const second = await issueStockpileDelivery(db, { customerId, items: [{ articleId: a, quantity: "40.5" }] }, actor);
    expect(await pendingOf(customerId, a)).toBe("99.500");
    expect(await stockOf(a)).toBe("-100.500");
    expect(second.stockWarnings.map((warning) => warning.articleId)).toEqual([a]);

    const [row] = await db.select().from(documents).where(eq(documents.id, first.id));
    expect(row).toMatchObject({ type: "delivery_note", status: "issued", isStockpile: true, originId: null, letter: "X", total: "0.00" });

    // T12 does not void it.
    await expectCode(voidDeliveryNote(db, first.id, actor, "x"), "stockpile_delivery_not_available");
    await expectCode(voidStockpileDelivery(db, first.id, actor, "  "), "void_reason_required");
    await voidStockpileDelivery(db, first.id, actor, "Se cargó mal");
    expect(await pendingOf(customerId, a)).toBe("159.500");
    expect(await stockOf(a)).toBe("-40.500");
    await expectCode(voidStockpileDelivery(db, first.id, actor, "otra vez"), "invalid_status_transition");
    expect(await pendingOf(customerId, a)).toBe("159.500");
    await expectViewMatchesMovements();
  });

  it("cannot deliver more than pending, single and per article across two invoices", async () => {
    const customerId = nextCustomer();
    const [a, b] = [nextArticle(), nextArticle()];
    await stockpileInvoice(customerId, [{ articleId: a, quantity: "5" }]);
    await stockpileInvoice(customerId, [{ articleId: a, quantity: "3" }, { articleId: b, quantity: "1" }]);
    const error = await expectCode(
      issueStockpileDelivery(db, { customerId, items: [{ articleId: a, quantity: "8.001" }] }, actor),
      "stockpile_delivery_exceeds_pending",
    );
    expect(error.params.pending).toBe("8");
    // Same article twice in one delivery is summed.
    await expectCode(
      issueStockpileDelivery(db, { customerId, items: [{ articleId: a, quantity: "5" }, { articleId: a, quantity: "4" }] }, actor),
      "stockpile_delivery_exceeds_pending",
    );
    // b only has 1.
    await expectCode(
      issueStockpileDelivery(db, { customerId, items: [{ articleId: a, quantity: "1" }, { articleId: b, quantity: "2" }] }, actor),
      "stockpile_delivery_exceeds_pending",
    );
    // An article the customer never had.
    await expectCode(
      issueStockpileDelivery(db, { customerId, items: [{ articleId: nextArticle(), quantity: "1" }] }, actor),
      "stockpile_delivery_exceeds_pending",
    );
    await expectCode(issueStockpileDelivery(db, { customerId, items: [{ articleId: a, quantity: "0" }] }, actor), "document_without_items");
    await expectCode(issueStockpileDelivery(db, { customerId, items: [{ articleId: a, quantity: "1.0001" }] }, actor), "invalid_quantity");
    // Nothing was written by the rejections; the whole pool (5 + 3) is deliverable.
    await issueStockpileDelivery(db, { customerId, items: [{ articleId: a, quantity: "8" }, { articleId: b, quantity: "1" }] }, actor);
    expect(await pendingOf(customerId, a)).toBe("0.000");
    expect(await pendingOf(customerId, b)).toBe("0.000");
  });

  it("delivers an opening-balance stockpile (movement without document), also for an inactive customer", async () => {
    const customerId = nextCustomer();
    const a = nextArticle();
    await db.insert(stockpileMovements).values({ customerId, articleId: a, quantity: "30" });
    await db.update(customers).set({ active: false }).where(eq(customers.id, customerId));
    try {
      await issueStockpileDelivery(db, { customerId, items: [{ articleId: a, quantity: "30" }] }, actor);
    } finally {
      await db.update(customers).set({ active: true }).where(eq(customers.id, customerId));
    }
    expect(await pendingOf(customerId, a)).toBe("0.000");
  });

  it("the delivery note PDF says it is a stockpile delivery and what is still pending after it", async () => {
    const customerId = nextCustomer();
    const a = nextArticle();
    await stockpileInvoice(customerId, [{ articleId: a, quantity: "50" }]);
    const first = await issueStockpileDelivery(db, { customerId, items: [{ articleId: a, quantity: "20" }] }, actor);
    await issueStockpileDelivery(db, { customerId, items: [{ articleId: a, quantity: "5" }] }, actor);
    // Reprinting the first one shows the balance as of that delivery, not today's.
    const printable = await buildDocumentPdf(db, (await getDocument(db, first.id))!);
    expect(printable.stockpileDelivery).toBe(true);
    expect(printable.stockpileBalance!.map((line) => line.pending)).toEqual(["30.000"]);
    const text = extractPdfText(await renderDocumentPdf(printable));
    expect(text).toContain("Saldo pendiente de acopio luego de esta entrega");
    expect(text).toContain("Entrega a cuenta de acopio");
  });

  it("the delivery note cannot be invoiced (it was invoiced as stockpile)", async () => {
    const customerId = nextCustomer();
    const a = nextArticle();
    await stockpileInvoice(customerId, [{ articleId: a, quantity: "2" }]);
    const note = await issueStockpileDelivery(db, { customerId, items: [{ articleId: a, quantity: "2" }] }, actor);
    await expectCode(issueInvoice(db, arca(), { originId: note.id, paymentTerm: "account" }, actor), "stockpile_invalid_origin");
    await expectCode(
      issueInvoice(db, arca(), { originId: note.id, paymentTerm: "account", isStockpile: false }, actor),
      "stockpile_invalid_origin",
    );
  });
});

describe("credit note on a stockpile invoice (DECISIONES 10)", () => {
  it("reverts only what is pending: partial above pending rejected, total credits the undelivered part", async () => {
    const customerId = nextCustomer();
    const [a, b] = [nextArticle(), nextArticle()];
    const invoice = await stockpileInvoice(customerId, [{ articleId: a, quantity: "10" }, { articleId: b, quantity: "4" }]);
    await issueStockpileDelivery(db, { customerId, items: [{ articleId: a, quantity: "6" }, { articleId: b, quantity: "4" }] }, actor);
    const [lineA] = await db
      .select()
      .from(documentItems)
      .where(and(eq(documentItems.documentId, invoice.id), eq(documentItems.articleId, a)));

    await expectCode(
      issueCreditNote(db, arca(), { invoiceId: invoice.id, selection: [{ originItemId: lineA!.id, quantity: "5" }] }, actor),
      "stockpile_credit_exceeds_pending",
    );
    const preview = await getStockpileCreditPreview(db, invoice.id);
    expect(
      preview.map((line) => [line.articleId, line.creditable, line.creditableNow, line.alreadyWithdrawn, line.reasonKey]),
    ).toEqual([
      [a, "10.000", "4.000", "6.000", "partly_withdrawn"],
      [b, "4.000", "0.000", "4.000", "withdrawn"],
    ]);

    const credit = await issueCreditNote(db, arca(), { invoiceId: invoice.id, notes: "Anula lo no retirado" }, actor);
    expect(credit).toMatchObject({ status: "authorized", isStockpile: true });
    const items = await db.select().from(documentItems).where(eq(documentItems.documentId, credit.id));
    expect(items.map((item) => [item.articleId, item.quantity])).toEqual([[a, "4.000"]]);
    expect(await stockpileMovementsOf(credit.id)).toEqual([{ articleId: a, quantity: "-4.000" }]);
    expect(await pendingOf(customerId, a)).toBe("0.000");
    // Nothing left that was not withdrawn.
    await expectCode(issueCreditNote(db, arca(), { invoiceId: invoice.id }, actor), "stockpile_nothing_pending");
    await expectViewMatchesMovements();
  });

  it("a credit note waiting for its CAE reserves its quantity: it cannot be delivered meanwhile", async () => {
    const customerId = nextCustomer();
    const a = nextArticle();
    const invoice = await stockpileInvoice(customerId, [{ articleId: a, quantity: "10" }]);
    const [line] = await db.select().from(documentItems).where(eq(documentItems.documentId, invoice.id));
    const credit = await issueCreditNote(
      db,
      arca({ mode: "unavailable" }),
      { invoiceId: invoice.id, selection: [{ originItemId: line!.id, quantity: "7" }] },
      actor,
    );
    expect(credit.status).toBe("pending_cae");
    expect(await pendingOf(customerId, a)).toBe("10.000");
    await expectCode(
      issueStockpileDelivery(db, { customerId, items: [{ articleId: a, quantity: "4" }] }, actor),
      "stockpile_delivery_exceeds_pending",
    );
    await issueStockpileDelivery(db, { customerId, items: [{ articleId: a, quantity: "3" }] }, actor);
    expect((await retryPendingInvoice(db, arca(), credit.id, actor)).status).toBe("authorized");
    expect(await pendingOf(customerId, a)).toBe("0.000");
  });

  it("never returns goods: rejected on issueCreditNote and on a credit-note draft (quote partly delivered)", async () => {
    const customerId = nextCustomer();
    const a = nextArticle();
    const quote = await createQuote(db, { customerId, items: [{ articleId: a, quantity: "10", unitPrice: "100.00" }] }, actor);
    const [quoteLine] = await db.select().from(documentItems).where(eq(documentItems.documentId, quote.id));
    await issueDeliveryNote(db, { originId: quote.id, selection: [{ originItemId: quoteLine!.id, quantity: "4" }] }, actor);
    const invoice = await issueInvoice(
      db,
      arca(),
      { originId: quote.id, selection: [{ originItemId: quoteLine!.id, quantity: "6" }], paymentTerm: "account", isStockpile: true },
      actor,
    );
    const [line] = await db.select().from(documentItems).where(eq(documentItems.documentId, invoice.id));
    const stockBefore = await stockOf(a);
    await expectCode(
      issueCreditNote(db, arca(), { invoiceId: invoice.id, selection: [{ originItemId: line!.id, quantity: "4" }], returnsGoods: true }, actor),
      "stockpile_credit_returns_goods",
    );
    const draft = await createFromOrigin(db, { originId: invoice.id, type: "credit_note" }, actor);
    await expectCode(issueFiscalDraft(db, arca(), { documentId: draft.id, returnsGoods: true }, actor), "stockpile_credit_returns_goods");
    // Nothing moved; a draft cannot drop the stockpile flag either.
    await expectCode(issueFiscalDraft(db, arca(), { documentId: draft.id, isStockpile: false }, actor), "stockpile_flag_mismatch");
    expect(await pendingOf(customerId, a)).toBe("6.000");
    expect(await stockOf(a)).toBe(stockBefore);
  });

  it("two invoices at different prices: the credit rule follows the oldest-first allocation the screen shows", async () => {
    const customerId = nextCustomer();
    const a = nextArticle();
    const older = await issueInvoice(
      db,
      arca(),
      { customerId, items: [{ articleId: a, quantity: "10", unitPrice: "200.00" }], paymentTerm: "account", isStockpile: true },
      actor,
    );
    const newer = await issueInvoice(
      db,
      arca(),
      { customerId, items: [{ articleId: a, quantity: "10", unitPrice: "100.00" }], paymentTerm: "account", isStockpile: true },
      actor,
    );
    await issueStockpileDelivery(db, { customerId, items: [{ articleId: a, quantity: "10" }] }, actor);
    const detail = (await getCustomerStockpile(db, customerId))!;
    expect(detail.openSources.map((source) => [source.documentId, source.lines[0]!.pending])).toEqual([[newer.id, "10.000"]]);

    // The older ($200) invoice was fully withdrawn: 0 creditable, a total credit note fails.
    expect((await getStockpileCreditPreview(db, older.id)).map((line) => [line.creditableNow, line.alreadyWithdrawn, line.reasonKey])).toEqual([
      ["0.000", "10.000", "withdrawn"],
    ]);
    await expectCode(issueCreditNote(db, arca(), { invoiceId: older.id }, actor), "stockpile_nothing_pending");
    const [olderLine] = await db.select().from(documentItems).where(eq(documentItems.documentId, older.id));
    await expectCode(
      issueCreditNote(db, arca(), { invoiceId: older.id, selection: [{ originItemId: olderLine!.id, quantity: "1" }] }, actor),
      "stockpile_credit_exceeds_pending",
    );
    // The newer one can be credited for its 10.
    expect((await getStockpileCreditPreview(db, newer.id)).map((line) => [line.creditableNow, line.reasonKey])).toEqual([
      ["10.000", "creditable"],
    ]);
    const credit = await issueCreditNote(db, arca(), { invoiceId: newer.id }, actor);
    expect(credit).toMatchObject({ status: "authorized", total: "1210.00" });
    expect(await pendingOf(customerId, a)).toBe("0.000");
    expect((await getCustomerStockpile(db, customerId))!.openSources).toEqual([]);
  });

  it("opening balances are consumed first and are never creditable through an invoice", async () => {
    const customerId = nextCustomer();
    const a = nextArticle();
    const invoice = await stockpileInvoice(customerId, [{ articleId: a, quantity: "10" }]);
    // Loaded after the invoice, still the oldest: deliveries take it first.
    await db.insert(stockpileMovements).values({ customerId, articleId: a, quantity: "5" });
    await issueStockpileDelivery(db, { customerId, items: [{ articleId: a, quantity: "6" }] }, actor);
    expect((await getStockpileCreditPreview(db, invoice.id)).map((line) => [line.creditableNow, line.alreadyWithdrawn])).toEqual([
      ["9.000", "1.000"],
    ]);
    const credit = await issueCreditNote(db, arca(), { invoiceId: invoice.id }, actor);
    expect(credit.status).toBe("authorized");
    expect(await pendingOf(customerId, a)).toBe("0.000");
  });

  it("a rejected credit note frees its reservation", async () => {
    const customerId = nextCustomer();
    const a = nextArticle();
    const invoice = await stockpileInvoice(customerId, [{ articleId: a, quantity: "5" }]);
    const [line] = await db.select().from(documentItems).where(eq(documentItems.documentId, invoice.id));
    const waiting = await issueCreditNote(
      db,
      arca({ mode: "unavailable" }),
      { invoiceId: invoice.id, selection: [{ originItemId: line!.id, quantity: "5" }] },
      actor,
    );
    expect(waiting.status).toBe("pending_cae");
    expect((await getStockpileCreditPreview(db, invoice.id))[0]).toMatchObject({
      creditableNow: "0.000",
      reservedByPendingNotes: "5.000",
      reasonKey: "reserved",
    });
    expect((await retryPendingInvoice(db, arca({ mode: "rejected" }), waiting.id, actor)).status).toBe("voided");
    expect((await getCustomerStockpile(db, customerId))!.articles[0]!.available).toBe("5.000");
    await issueStockpileDelivery(db, { customerId, items: [{ articleId: a, quantity: "5" }] }, actor);
    expect(await pendingOf(customerId, a)).toBe("0.000");
  });

  it("voiding a delivery after a total credit note: what comes back is pending and creditable again", async () => {
    const customerId = nextCustomer();
    const a = nextArticle();
    const invoice = await stockpileInvoice(customerId, [{ articleId: a, quantity: "10" }]);
    const delivery = await issueStockpileDelivery(db, { customerId, items: [{ articleId: a, quantity: "4" }] }, actor);
    const stockAfterDelivery = await stockOf(a);
    expect((await issueCreditNote(db, arca(), { invoiceId: invoice.id }, actor)).status).toBe("authorized");
    expect(await pendingOf(customerId, a)).toBe("0.000");
    await voidStockpileDelivery(db, delivery.id, actor, "No lo retiró");
    expect(await pendingOf(customerId, a)).toBe("4.000");
    expect(toDecimal(await stockOf(a)).minus(toDecimal(stockAfterDelivery)).toFixed()).toBe("4");
    expect((await getStockpileCreditPreview(db, invoice.id)).map((line) => [line.creditable, line.creditableNow])).toEqual([
      ["4.000", "4.000"],
    ]);
    expect((await listPendingByArticle(db)).find((row) => row.articleId === a)).toMatchObject({ pending: "4.000", customers: 1 });
  });
});

describe("stockpile invoice paid in cash and hook failures", () => {
  async function receiptsOf(customerId: number) {
    return db.select().from(documents).where(and(eq(documents.customerId, customerId), eq(documents.type, "receipt")));
  }

  it("cash stockpile invoice: one receipt, one stockpile movement, balance 0", async () => {
    const customerId = nextCustomer();
    const a = nextArticle();
    const invoice = await issueInvoice(
      db,
      arca(),
      { customerId, items: [{ articleId: a, quantity: "3", unitPrice: "100.00" }], paymentTerm: "cash", isStockpile: true },
      actor,
    );
    expect(invoice.status).toBe("authorized");
    expect(await receiptsOf(customerId)).toHaveLength(1);
    expect(await stockpileMovementsOf(invoice.id)).toEqual([{ articleId: a, quantity: "3.000" }]);
    expect(await balanceOf(customerId)).toBe("0.00");
  });

  it("a failing hook leaves the invoice pending; the retry posts receipt and stockpile exactly once", async () => {
    const customerId = nextCustomer();
    const a = nextArticle();
    let fail = true;
    const invoice = await issueInvoice(
      db,
      arca(),
      { customerId, items: [{ articleId: a, quantity: "5", unitPrice: "10.00" }], paymentTerm: "cash", isStockpile: true },
      actor,
      {
        onAuthorized: async () => {
          if (fail) {
            fail = false;
            throw new Error("boom");
          }
        },
      },
    );
    expect(invoice).toMatchObject({ status: "pending_cae", processingFailed: true });
    expect(await pendingOf(customerId, a)).toBe("none");
    expect(await receiptsOf(customerId)).toHaveLength(0);
    expect((await retryPendingInvoice(db, arca(), invoice.id, actor)).status).toBe("authorized");
    expect((await retryPendingInvoice(db, arca(), invoice.id, actor)).status).toBe("authorized");
    expect(await stockpileMovementsOf(invoice.id)).toEqual([{ articleId: a, quantity: "5.000" }]);
    expect(await receiptsOf(customerId)).toHaveLength(1);
    expect(await balanceOf(customerId)).toBe("0.00");
  });
});

describe("stockpile delivery idempotency and targets", () => {
  it("the same clientRequestId returns the first delivery note; a new one delivers again", async () => {
    const customerId = nextCustomer();
    const a = nextArticle();
    await stockpileInvoice(customerId, [{ articleId: a, quantity: "10" }]);
    const input = { customerId, items: [{ articleId: a, quantity: "3" }], clientRequestId: "req-1" };
    const first = await issueStockpileDelivery(db, input, actor);
    const again = await issueStockpileDelivery(db, input, actor);
    expect(first.reused).toBeUndefined();
    expect(again.id).toBe(first.id);
    expect(again).toMatchObject({ reused: true, number: first.number, pendingAfter: [{ articleId: a, pending: "7.000" }] });
    expect(await pendingOf(customerId, a)).toBe("7.000");
    const second = await issueStockpileDelivery(db, { ...input, clientRequestId: "req-2" }, actor);
    expect(second.id).not.toBe(first.id);
    expect(await pendingOf(customerId, a)).toBe("4.000");
    // A voided delivery is not reused: the same key delivers again.
    await voidStockpileDelivery(db, first.id, actor, "Error de carga");
    const third = await issueStockpileDelivery(db, input, actor);
    expect(third.id).not.toBe(first.id);
    expect(await pendingOf(customerId, a)).toBe("4.000");
  });

  it("only an invoice (and its credit note) can be flagged stockpile when converting", async () => {
    const customerId = nextCustomer();
    const a = nextArticle();
    const quote = await createQuote(db, { customerId, items: [{ articleId: a, quantity: "3", unitPrice: "10.00" }] }, actor);
    await expectCode(
      createFromOrigin(db, { originId: quote.id, type: "delivery_note", isStockpile: true }, actor),
      "stockpile_invalid_target",
    );
    // An invoice draft from the quote, issued as stockpile: the quote is no longer deliverable.
    const draft = await createFromOrigin(db, { originId: quote.id, type: "invoice", isStockpile: true }, actor);
    expect((await issueFiscalDraft(db, arca(), { documentId: draft.id, paymentTerm: "account" }, actor)).status).toBe("authorized");
    expect(await pendingOf(customerId, a)).toBe("3.000");
    await expectCode(issueDeliveryNote(db, { originId: quote.id }, actor), "nothing_left_to_convert");
  });
});

describe("stockpile reads", () => {
  it("customer detail: totals per article, oldest-first open invoices, history with running pending", async () => {
    const customerId = nextCustomer();
    const a = nextArticle();
    await db.insert(stockpileMovements).values({ customerId, articleId: a, quantity: "5" });
    const first = await stockpileInvoice(customerId, [{ articleId: a, quantity: "10" }]);
    const second = await stockpileInvoice(customerId, [{ articleId: a, quantity: "8" }]);
    await issueStockpileDelivery(db, { customerId, items: [{ articleId: a, quantity: "9" }] }, actor);

    const detail = (await getCustomerStockpile(db, customerId))!;
    expect(detail.articles).toEqual([
      expect.objectContaining({ articleId: a, invoiced: "23.000", credited: "0.000", delivered: "9.000", pending: "14.000", available: "14.000" }),
    ]);
    // Opening 5 + 4 of the first invoice were delivered: the first has 6 open, the second all 8.
    expect(detail.openSources.map((source) => [source.documentId, source.lines[0]!.delivered, source.lines[0]!.pending])).toEqual([
      [first.id, "4.000", "6.000"],
      [second.id, "0.000", "8.000"],
    ]);
    expect(detail.history.map((entry) => [entry.kind, entry.quantity, entry.pendingAfter])).toEqual([
      ["delivery", "-9.000", "14.000"],
      ["invoice", "8.000", "23.000"],
      ["invoice", "10.000", "15.000"],
      ["opening", "5.000", "5.000"],
    ]);
    expect(detail.articles[0]!.lastDeliveryDate).not.toBeNull();
    // No cost, price or margin in the read.
    expect(JSON.stringify(detail)).not.toMatch(/cost|price|margin|valuation/i);
    expect(await getCustomerStockpile(db, 999_999)).toBeNull();
  });

  it("customer list values what we owe at TODAY's list price (with VAT); per article pending vs stock", async () => {
    const customerId = nextCustomer();
    const a = nextArticle();
    await stockpileInvoice(customerId, [{ articleId: a, quantity: "3" }]);
    const [customer] = await db.select().from(customers).where(eq(customers.id, customerId));
    // Today's price changes after the invoice: the valuation follows it, not the invoiced price.
    const [list] = await db
      .select({ id: prices.priceListId })
      .from(prices)
      .where(eq(prices.articleId, a))
      .orderBy(asc(prices.priceListId))
      .limit(1);
    const listId = customer!.priceListId ?? list!.id;
    await db.insert(prices).values({ articleId: a, priceListId: listId, price: "1000.00", validFrom: sql`statement_timestamp()` });
    const [article] = await db.select().from(articles).where(eq(articles.id, a));
    expect(article!.vatRate).toBe("21.00");

    const page = await listCustomersWithStockpile(db, { search: customer!.legalName, withValuation: true });
    const row = page.rows.find((entry) => entry.customerId === customerId)!;
    expect(row).toMatchObject({ pendingArticles: 1, valuation: "3630.00", unpricedArticles: 0 });
    const plain = await listCustomersWithStockpile(db, { search: customer!.legalName });
    expect(plain.rows.find((entry) => entry.customerId === customerId)!.valuation).toBeNull();

    const byArticle = (await listPendingByArticle(db)).find((entry) => entry.articleId === a)!;
    expect(byArticle).toMatchObject({ pending: "3.000", customers: 1, stock: await stockOf(a) });
    expect(JSON.stringify(byArticle)).not.toMatch(/cost|price|margin/i);
    await expectViewMatchesMovements();
  });
});
