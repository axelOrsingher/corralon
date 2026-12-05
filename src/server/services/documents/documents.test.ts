import { and, asc, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { businessDate } from "@/domain/dates";
import { DomainError, type DomainErrorCode } from "@/domain/errors";
import {
  articles,
  auditLog,
  customers,
  documentItems,
  documents,
  documentSequences,
  priceLists,
  prices,
  units,
  users,
} from "@/server/db/schema";
import { createTestDb, type TestDb } from "@/server/db/testing";
import type { Db } from "@/server/db/types";

import { seedMasterData } from "../../../../scripts/seed/master";

import {
  type ConversionSelectionLine,
  assertWithinOriginCapacity,
  createFromOrigin,
  createQuote,
  deleteDraft,
  getConversionStatus,
  getDocument,
  issueDocument,
  listDocuments,
  getVoidInfo,
  updateDraft,
  voidDocument,
} from "./index";
import {
  convertDocument,
  insertDocument,
  issueDraft,
  markVoided,
  movementsWrittenByCaller,
  nextInternalNumber,
} from "./internal";

let testDb: TestDb;
let db: Db;
let actor: { userId: number };
let pointOfSale: number;

/** Lowest-id list (the default one) and another one. */
let listA: { id: number; name: string };
let listB: { id: number; name: string };

/** Test articles with known prices: 21 % and 10.5 %, one without any price, one inactive. */
let art21: number;
let art105: number;
let artNoPrice: number;
let artInactive: number;

let custA: number; // vat_registered, list A
let custB: number; // final consumer, list B
let custDefault: number; // no list: default (A)
let custInactive: number;

/** What T12 will hand over when it issues a delivery note (and writes its stock movements). */
const DELIVERY_NOTES = movementsWrittenByCaller("delivery_notes");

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

async function auditActions(documentId: number): Promise<string[]> {
  const rows = await db
    .select({ action: auditLog.action })
    .from(auditLog)
    .where(and(eq(auditLog.entity, "documents"), eq(auditLog.entityId, documentId)))
    .orderBy(asc(auditLog.id));
  return rows.map((row) => row.action);
}

async function itemsOf(documentId: number) {
  return db
    .select()
    .from(documentItems)
    .where(eq(documentItems.documentId, documentId))
    .orderBy(asc(documentItems.id));
}

/** `YYYY-MM-DD`, `days` from today's business date. */
function daysFromToday(days: number): string {
  const [year, month, day] = businessDate().split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10);
}

/** Two-item quote used by several tests: 100 bags at list price and 5.5 at a typed price. */
function standardItems() {
  return [
    { articleId: art21, quantity: "100" },
    { articleId: art105, quantity: "5.5", unitPrice: "200.00", discountPct: "5" },
  ];
}

/** A delivery note issued from `originId`, as T12 will do it (without the stock movements). */
function deliver(originId: number, selection?: readonly ConversionSelectionLine[]) {
  return db.transaction((tx) =>
    convertDocument(
      tx,
      { originId, type: "delivery_note", status: "issued", selection },
      actor,
      DELIVERY_NOTES,
    ),
  );
}

let fiscalNumber = 1000;

/**
 * What T11 does once the authorizer answers: re-check what is left with the chain locked, then
 * number and authorize.
 */
async function authorize(documentId: number): Promise<void> {
  fiscalNumber += 1;
  await db.transaction(async (tx) => {
    await assertWithinOriginCapacity(tx, documentId);
    await tx
      .update(documents)
      .set({ status: "authorized", number: fiscalNumber, cae: "70000000000000" })
      .where(eq(documents.id, documentId));
  });
}

/** Draft from `originId` (invoice or credit note), authorized. */
async function authorizedFrom(
  originId: number,
  type: "invoice" | "credit_note",
  selection?: readonly ConversionSelectionLine[],
) {
  const created = await createFromOrigin(db, { originId, type, selection }, actor);
  await authorize(created.id);
  return created;
}

beforeAll(async () => {
  testDb = await createTestDb();
  db = testDb.db;
  await seedMasterData(db);

  const [admin] = await db.select({ id: users.id }).from(users).where(eq(users.role, "admin"));
  actor = { userId: admin!.id };
  const [unit] = await db.select({ id: units.id }).from(units).where(eq(units.code, "u"));
  pointOfSale = 3; // seed company

  const lists = await db
    .select({ id: priceLists.id, name: priceLists.name })
    .from(priceLists)
    .orderBy(asc(priceLists.id));
  listA = lists[0]!;
  listB = lists[1]!;

  const inserted = await db
    .insert(articles)
    .values([
      { code: "T10-21", description: "Artículo al 21", unitId: unit!.id, vatRate: "21.00" },
      { code: "T10-105", description: "Artículo al 10,5", unitId: unit!.id, vatRate: "10.50" },
      { code: "T10-NP", description: "Sin precio", unitId: unit!.id },
      { code: "T10-IN", description: "Inactivo", unitId: unit!.id, active: false },
    ])
    .returning({ id: articles.id });
  [art21, art105, artNoPrice, artInactive] = inserted.map((row) => row.id) as [
    number,
    number,
    number,
    number,
  ];
  await db.insert(prices).values([
    { articleId: art21, priceListId: listA.id, price: "1000.00" },
    { articleId: art21, priceListId: listB.id, price: "900.00" },
    { articleId: art105, priceListId: listA.id, price: "333.33" },
    { articleId: art105, priceListId: listB.id, price: "300.00" },
    { articleId: artInactive, priceListId: listA.id, price: "10.00" },
  ]);

  const created = await db
    .insert(customers)
    .values([
      { legalName: "T10 Constructora", vatCondition: "vat_registered", priceListId: listA.id },
      { legalName: "T10 Pérez Juana", vatCondition: "final_consumer", priceListId: listB.id },
      { legalName: "T10 Sin Lista", vatCondition: "final_consumer", priceListId: null },
      { legalName: "T10 Inactivo", vatCondition: "final_consumer", active: false },
    ])
    .returning({ id: customers.id });
  [custA, custB, custDefault, custInactive] = created.map((row) => row.id) as [
    number,
    number,
    number,
    number,
  ];
}, 120_000);

afterAll(async () => {
  await testDb.close();
});

describe("createQuote: prices and totals", () => {
  it("prices from the customer's list, with discount and per-rate VAT", async () => {
    const quote = await createQuote(
      db,
      {
        customerId: custA,
        items: [
          { articleId: art21, quantity: "3", discountPct: "10" },
          { articleId: art105, quantity: "2.5" },
        ],
      },
      actor,
    );
    // 3 x 1000 x 0.9 = 2700.00 ; 2.5 x 333.33 = 833.325 -> 833.33
    // VAT 21 %: 2700 x 0.21 = 567.00 ; VAT 10.5 %: 833.33 x 0.105 = 87.49965 -> 87.50
    expect(quote).toMatchObject({
      status: "issued",
      netAmount: "3533.33",
      vatAmount: "654.50",
      total: "4187.83",
    });

    const items = await itemsOf(quote.id);
    expect(
      items.map((item) => [item.unitPrice, item.discountPct, item.vatRate, item.subtotal]),
    ).toEqual([
      ["1000.00", "10.00", "21.00", "2700.00"],
      ["333.33", "0.00", "10.50", "833.33"],
    ]);
    expect(items[0]).toMatchObject({
      description: "Artículo al 21",
      quantity: "3.000",
      originItemId: null,
    });

    const [row] = await db.select().from(documents).where(eq(documents.id, quote.id));
    expect(row).toMatchObject({
      type: "quote",
      letter: "X",
      pointOfSale,
      status: "issued",
      date: businessDate(),
      userId: actor.userId,
      originId: null,
      notes: null,
    });
    expect(row!.number).toBe(quote.number);
  });

  it("uses each customer's own list", async () => {
    const quote = await createQuote(
      db,
      {
        customerId: custB,
        items: [
          { articleId: art21, quantity: "3", discountPct: "10" },
          { articleId: art105, quantity: "2.5" },
        ],
      },
      actor,
    );
    // 3 x 900 x 0.9 = 2430.00 ; 2.5 x 300 = 750.00 ; VAT 510.30 + 78.75
    expect(quote).toMatchObject({ netAmount: "3180.00", vatAmount: "589.05", total: "3769.05" });
  });

  it("uses the default list (lowest id) for a customer without one", async () => {
    const quote = await createQuote(
      db,
      { customerId: custDefault, items: [{ articleId: art21, quantity: "1" }] },
      actor,
    );
    expect(quote.total).toBe("1210.00");
  });

  it("keeps a typed price and description, and audits the override", async () => {
    const quote = await createQuote(
      db,
      {
        customerId: custA,
        items: [
          { articleId: art21, quantity: "2", unitPrice: "950.5", description: "  Bolsa especial " },
          { articleId: art105, quantity: "1", unitPrice: "333.33" },
        ],
      },
      actor,
    );
    const items = await itemsOf(quote.id);
    expect(items.map((item) => [item.description, item.unitPrice, item.subtotal])).toEqual([
      ["Bolsa especial", "950.50", "1901.00"],
      ["Artículo al 10,5", "333.33", "333.33"],
    ]);

    const [audit] = await db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.entity, "documents"), eq(auditLog.entityId, quote.id)));
    const data = audit!.data as { items: { priceSource: string; listPrice: string | null }[] };
    expect(data.items.map((item) => [item.priceSource, item.listPrice])).toEqual([
      ["manual", "1000.00"],
      // Typing the list price is not an override.
      ["list", "333.33"],
    ]);
  });

  it("accepts a date up to 30 days from today and rejects anything else", async () => {
    const one = [{ articleId: art21, quantity: "1" }];
    for (const days of [-30, -9, 30]) {
      const quote = await createQuote(
        db,
        { customerId: custA, items: one, date: daysFromToday(days) },
        actor,
      );
      const [row] = await db.select().from(documents).where(eq(documents.id, quote.id));
      expect(row!.date).toBe(daysFromToday(days));
    }
    for (const date of ["2026-02-30", "28/11/2026", daysFromToday(-31), daysFromToday(31)]) {
      await expectCode(createQuote(db, { customerId: custA, items: one, date }, actor), "invalid_date");
    }
  });

  it("stores notes trimmed, empty notes as null, and limits their length", async () => {
    const one = [{ articleId: art21, quantity: "1" }];
    const quote = await createQuote(
      db,
      { customerId: custA, items: one, notes: "  Entregar por la tarde  " },
      actor,
    );
    expect((await getDocument(db, quote.id))!.notes).toBe("Entregar por la tarde");
    const empty = await createQuote(db, { customerId: custA, items: one, notes: "   " }, actor);
    expect((await getDocument(db, empty.id))!.notes).toBeNull();
    await expectCode(
      createQuote(db, { customerId: custA, items: one, notes: "x".repeat(1001) }, actor),
      "document_notes_too_long",
    );
  });

  it("rejects invalid customers, articles and numbers without writing anything", async () => {
    const before = await db.select({ id: documents.id }).from(documents);
    const one = [{ articleId: art21, quantity: "1" }];
    await expectCode(createQuote(db, { customerId: 999_999, items: one }, actor), "customer_not_found");
    await expectCode(createQuote(db, { customerId: custInactive, items: one }, actor), "customer_inactive");
    await expectCode(createQuote(db, { customerId: custA, items: [] }, actor), "document_without_items");
    await expectCode(
      createQuote(db, { customerId: custA, items: [{ articleId: 999_999, quantity: "1" }] }, actor),
      "article_not_found",
    );
    await expectCode(
      createQuote(db, { customerId: custA, items: [{ articleId: artInactive, quantity: "1" }] }, actor),
      "article_inactive",
    );
    const noPrice = await rejection(
      createQuote(db, { customerId: custA, items: [{ articleId: artNoPrice, quantity: "1" }] }, actor),
    );
    expect(noPrice.code).toBe("article_without_price");
    expect(noPrice.params).toEqual({ code: "T10-NP", list: listA.name });
    await expectCode(
      createQuote(db, { customerId: custA, items: [{ articleId: art21, quantity: "1.2345" }] }, actor),
      "invalid_quantity",
    );
    await expectCode(
      createQuote(db, { customerId: custA, items: [{ articleId: art21, quantity: "0" }] }, actor),
      "invalid_quantity",
    );
    await expectCode(
      createQuote(
        db,
        { customerId: custA, items: [{ articleId: art21, quantity: "1", unitPrice: "1.234" }] },
        actor,
      ),
      "invalid_unit_price",
    );
    await expectCode(
      createQuote(
        db,
        { customerId: custA, items: [{ articleId: art21, quantity: "1", discountPct: "101" }] },
        actor,
      ),
      "invalid_discount",
    );
    // A price typed with a comma is not a canonical number (the form parses it first).
    await expectCode(
      createQuote(
        db,
        { customerId: custA, items: [{ articleId: art21, quantity: "1", unitPrice: "10,5" }] },
        actor,
      ),
      "invalid_number",
    );
    expect(await db.select({ id: documents.id }).from(documents)).toHaveLength(before.length);
  });
});

describe("internal numbering", () => {
  it("is sequential per (type, letter, point of sale) and drafts take no number", async () => {
    const first = await createQuote(db, { customerId: custA, items: standardItems() }, actor);
    const draft = await createQuote(
      db,
      { customerId: custA, items: standardItems(), status: "draft" },
      actor,
    );
    const second = await createQuote(db, { customerId: custA, items: standardItems() }, actor);
    expect(draft.number).toBeNull();
    expect(second.number).toBe(first.number! + 1);

    const issued = await issueDocument(db, draft.id, actor);
    expect(issued.number).toBe(second.number! + 1);

    const [sequence] = await db
      .select()
      .from(documentSequences)
      .where(
        and(
          eq(documentSequences.type, "quote"),
          eq(documentSequences.letter, "X"),
          eq(documentSequences.pointOfSale, pointOfSale),
        ),
      );
    expect(sequence!.lastNumber).toBe(issued.number);
  });

  it("keeps separate counters per type and point of sale, and a rollback leaves no gap", async () => {
    const key = { type: "delivery_note" as const, letter: "X" as const, pointOfSale: 77 };
    const other = { type: "receipt" as const, letter: "X" as const, pointOfSale: 77 };
    expect(await db.transaction((tx) => nextInternalNumber(tx, key))).toBe(1);
    expect(await db.transaction((tx) => nextInternalNumber(tx, key))).toBe(2);
    expect(await db.transaction((tx) => nextInternalNumber(tx, other))).toBe(1);
    expect(
      await db.transaction((tx) => nextInternalNumber(tx, { ...key, pointOfSale: 78 })),
    ).toBe(1);

    await expect(
      db.transaction(async (tx) => {
        expect(await nextInternalNumber(tx, key)).toBe(3);
        throw new Error("rollback");
      }),
    ).rejects.toThrow("rollback");
    expect(await db.transaction((tx) => nextInternalNumber(tx, key))).toBe(3);
  });

  it("refuses fiscal types (the authorizer numbers them)", async () => {
    await expect(
      db.transaction((tx) => nextInternalNumber(tx, { type: "invoice", letter: "A", pointOfSale })),
    ).rejects.toThrow(/InvoiceAuthorizer/);
  });
});

describe("drafts, immutability and audit", () => {
  it("a draft can be edited and deleted; every step is audited", async () => {
    const draft = await createQuote(
      db,
      { customerId: custA, items: standardItems(), status: "draft" },
      actor,
    );
    const updated = await updateDraft(
      db,
      {
        documentId: draft.id,
        customerId: custB,
        items: [{ articleId: art21, quantity: "2" }],
        notes: "Llamar antes",
      },
      actor,
    );
    expect(updated.total).toBe("2178.00"); // 2 x 900 (list B) + 21 %
    const items = await itemsOf(draft.id);
    expect(items.map((item) => [item.quantity, item.unitPrice])).toEqual([["2.000", "900.00"]]);
    const [row] = await db.select().from(documents).where(eq(documents.id, draft.id));
    expect(row).toMatchObject({
      customerId: custB,
      total: "2178.00",
      status: "draft",
      number: null,
      notes: "Llamar antes",
    });

    await deleteDraft(db, draft.id, actor);
    expect(await db.select().from(documents).where(eq(documents.id, draft.id))).toHaveLength(0);
    expect(await itemsOf(draft.id)).toHaveLength(0);
    expect(await auditActions(draft.id)).toEqual(["create", "update", "delete"]);
  });

  it("an issued quote cannot be edited or deleted, only voided", async () => {
    const quote = await createQuote(db, { customerId: custA, items: standardItems() }, actor);
    await expectCode(
      updateDraft(db, { documentId: quote.id, items: standardItems() }, actor),
      "document_not_editable",
    );
    await expectCode(deleteDraft(db, quote.id, actor), "document_not_editable");
    await expectCode(issueDocument(db, quote.id, actor), "invalid_status_transition");

    // Every void asks for a reason (T21).
    await expectCode(voidDocument(db, quote.id, actor, "   "), "void_reason_required");
    expect(await getVoidInfo(db, quote.id)).toBeNull();
    await voidDocument(db, quote.id, actor, "  Motivo de prueba ");
    const [row] = await db.select().from(documents).where(eq(documents.id, quote.id));
    expect(row!.status).toBe("voided");
    expect(row!.number).toBe(quote.number);
    expect(await getVoidInfo(db, quote.id)).toMatchObject({ reason: "Motivo de prueba", userName: expect.any(String) });

    await expectCode(voidDocument(db, quote.id, actor, "Motivo de prueba"), "invalid_status_transition");
    await expectCode(deleteDraft(db, quote.id, actor), "document_not_editable");
    expect(await auditActions(quote.id)).toEqual(["create", "void"]);
  });

  it("an authorized invoice asks for a credit note", async () => {
    const quote = await createQuote(db, { customerId: custA, items: standardItems() }, actor);
    const invoice = await authorizedFrom(quote.id, "invoice");
    await expectCode(voidDocument(db, invoice.id, actor, "Motivo de prueba"), "authorized_document_requires_credit_note");
    await expectCode(deleteDraft(db, invoice.id, actor), "authorized_document_requires_credit_note");
    await expectCode(
      updateDraft(db, { documentId: invoice.id, items: standardItems() }, actor),
      "authorized_document_requires_credit_note",
    );
  });

  it("an issued draft gets the business date of the day it is issued", async () => {
    const draft = await createQuote(
      db,
      { customerId: custA, items: standardItems(), status: "draft", date: daysFromToday(-10) },
      actor,
    );
    const issued = await issueDocument(db, draft.id, actor);
    expect(issued.date).toBe(businessDate());
    expect(await auditActions(draft.id)).toEqual(["create", "issue"]);
  });
});

describe("drafts made from another document", () => {
  it("keep the customer of the origin", async () => {
    const quote = await createQuote(db, { customerId: custA, items: standardItems() }, actor);
    const draft = await createFromOrigin(db, { originId: quote.id, type: "delivery_note" }, actor);
    const items = await itemsOf(draft.id);
    const error = await rejection(
      updateDraft(
        db,
        {
          documentId: draft.id,
          customerId: custB,
          items: items.map((item) => ({ itemId: item.id, articleId: item.articleId, quantity: "1" })),
        },
        actor,
      ),
    );
    expect(error.code).toBe("derived_document_customer_locked");
  });

  it("only change quantities (up to what is left) or drop lines", async () => {
    const quote = await createQuote(
      db,
      { customerId: custA, items: [{ articleId: art21, quantity: "10" }, { articleId: art105, quantity: "4" }] },
      actor,
    );
    const draft = await createFromOrigin(
      db,
      { originId: quote.id, type: "delivery_note", notes: "Portón verde" },
      actor,
    );
    expect(draft).toMatchObject({ status: "draft", number: null });
    const [bags, other] = (await itemsOf(draft.id)) as [
      typeof documentItems.$inferSelect,
      typeof documentItems.$inferSelect,
    ];

    // More than the quote: the review reproduced 500 at a typed price of 1.00.
    await expectCode(
      updateDraft(
        db,
        { documentId: draft.id, items: [{ itemId: bags.id, articleId: art21, quantity: "500" }] },
        actor,
      ),
      "conversion_quantity_exceeded",
    );
    for (const item of [
      { itemId: bags.id, articleId: art21, quantity: "5", unitPrice: "1.00" },
      { itemId: bags.id, articleId: art21, quantity: "5", discountPct: "10" },
      { itemId: bags.id, articleId: art21, quantity: "5", description: "Otra cosa" },
      { itemId: bags.id, articleId: art105, quantity: "5" },
      { articleId: art21, quantity: "5" },
    ]) {
      await expectCode(
        updateDraft(db, { documentId: draft.id, items: [item] }, actor),
        "derived_document_item_locked",
      );
    }
    // Same line twice.
    await expectCode(
      updateDraft(
        db,
        {
          documentId: draft.id,
          items: [
            { itemId: bags.id, articleId: art21, quantity: "1" },
            { itemId: bags.id, articleId: art21, quantity: "1" },
          ],
        },
        actor,
      ),
      "derived_document_item_locked",
    );

    // Typing the stored price or discount is not a change.
    const updated = await updateDraft(
      db,
      {
        documentId: draft.id,
        items: [{ itemId: bags.id, articleId: art21, quantity: "6", unitPrice: "1000", discountPct: "0" }],
      },
      actor,
    );
    expect(updated.total).toBe("7260.00");
    const [line] = await itemsOf(draft.id);
    expect(line).toMatchObject({ quantity: "6.000", unitPrice: "1000.00", originItemId: bags.originItemId });
    expect(other.originItemId).not.toBeNull();
    expect((await getDocument(db, draft.id))!.notes).toBe("Portón verde");

    // Drafts do not count: the quote still has everything left.
    const [quoteBags] = await getConversionStatus(db, quote.id);
    expect(quoteBags!.remaining.delivery_note).toBe("10.000");
  });

  it("are issued only by their own service, which re-checks what is left", async () => {
    const quote = await createQuote(db, { customerId: custA, items: [{ articleId: art21, quantity: "10" }] }, actor);
    const first = await createFromOrigin(db, { originId: quote.id, type: "delivery_note" }, actor);
    const second = await createFromOrigin(db, { originId: quote.id, type: "delivery_note" }, actor);

    // The generic API refuses: a delivery note moves stock (T12).
    await expect(issueDocument(db, first.id, actor)).rejects.toThrow(/its own service/);
    await expect(
      db.transaction((tx) => issueDraft(tx, first.id, actor, movementsWrittenByCaller("receipts"))),
    ).rejects.toThrow(/its own service/);

    const issued = await db.transaction((tx) => issueDraft(tx, first.id, actor, DELIVERY_NOTES));
    expect(issued.number).toBeGreaterThan(0);
    expect(await auditActions(first.id)).toEqual(["create", "issue"]);

    // Both drafts took the 10 while nothing counted; only one can be issued.
    const exceeded = await rejection(
      db.transaction((tx) => issueDraft(tx, second.id, actor, DELIVERY_NOTES)),
    );
    expect(exceeded.code).toBe("conversion_quantity_exceeded");
    expect(exceeded.params).toEqual({ code: "T10-21", remaining: "0" });
  });

  it("two invoice drafts from the same quote: only one can be authorized", async () => {
    const quote = await createQuote(db, { customerId: custA, items: [{ articleId: art21, quantity: "10" }] }, actor);
    const first = await createFromOrigin(db, { originId: quote.id, type: "invoice" }, actor);
    const second = await createFromOrigin(db, { originId: quote.id, type: "invoice" }, actor);
    await authorize(first.id);
    await expectCode(authorize(second.id), "conversion_quantity_exceeded");
    const [row] = await db.select().from(documents).where(eq(documents.id, second.id));
    expect(row!.status).toBe("draft");
    const [status] = await getConversionStatus(db, quote.id);
    expect(status).toMatchObject({ invoiced: "10.000", remaining: { invoice: "0.000" } });
  });

  it("a draft whose origin was voided can no longer be issued", async () => {
    const quote = await createQuote(db, { customerId: custA, items: [{ articleId: art21, quantity: "1" }] }, actor);
    const draft = await createFromOrigin(db, { originId: quote.id, type: "delivery_note" }, actor);
    await voidDocument(db, quote.id, actor, "Motivo de prueba");
    await expectCode(
      db.transaction((tx) => issueDraft(tx, draft.id, actor, DELIVERY_NOTES)),
      "invalid_conversion",
    );
  });
});

describe("conversion between documents", () => {
  it("copies every item and price without loss and links each item to its origin", async () => {
    const quote = await createQuote(db, { customerId: custA, items: standardItems() }, actor);
    const note = await deliver(quote.id);

    expect(note).toMatchObject({ type: "delivery_note", status: "issued", letter: "X" });
    const [origin] = await db.select().from(documents).where(eq(documents.id, quote.id));
    const [copy] = await db.select().from(documents).where(eq(documents.id, note.id));
    expect(copy).toMatchObject({
      originId: quote.id,
      customerId: custA,
      pointOfSale,
      netAmount: origin!.netAmount,
      vatAmount: origin!.vatAmount,
      total: origin!.total,
    });

    const strip = (item: typeof documentItems.$inferSelect) => ({
      articleId: item.articleId,
      description: item.description,
      quantity: item.quantity,
      unitId: item.unitId,
      unitPrice: item.unitPrice,
      discountPct: item.discountPct,
      vatRate: item.vatRate,
      subtotal: item.subtotal,
    });
    const quoteItems = await itemsOf(quote.id);
    const noteItems = await itemsOf(note.id);
    expect(noteItems.map(strip)).toEqual(quoteItems.map(strip));
    expect(noteItems.map((item) => item.originItemId)).toEqual(quoteItems.map((item) => item.id));
    expect(await auditActions(note.id)).toEqual(["create"]);
  });

  it("does not re-price: a later list change does not touch the copy", async () => {
    const quote = await createQuote(
      db,
      { customerId: custB, items: [{ articleId: art21, quantity: "1" }] },
      actor,
    );
    await db.insert(prices).values({ articleId: art21, priceListId: listB.id, price: "999.00" });
    const draft = await createFromOrigin(db, { originId: quote.id, type: "invoice" }, actor);
    expect((await itemsOf(draft.id))[0]!.unitPrice).toBe("900.00");
    await db.insert(prices).values({ articleId: art21, priceListId: listB.id, price: "900.00" });
  });

  it("supports partial quantities and tracks them across two partial children", async () => {
    const quote = await createQuote(db, { customerId: custA, items: standardItems() }, actor);
    const quoteItems = await itemsOf(quote.id);
    const [bags, other] = quoteItems as [
      (typeof quoteItems)[number],
      (typeof quoteItems)[number],
    ];

    const first = await deliver(quote.id, [
      { originItemId: bags.id, quantity: "40" },
      { originItemId: other.id, quantity: "0.5" },
    ]);
    const second = await deliver(quote.id, [{ originItemId: bags.id, quantity: "25.5" }]);
    expect(second.number).toBe(first.number! + 1);
    // 40 x 1000 = 40000 ; 0.5 x 200 x 0.95 = 95 ; VAT 8400 + 9.98
    expect(first).toMatchObject({ netAmount: "40095.00", vatAmount: "8409.98", total: "48504.98" });
    expect((await itemsOf(first.id)).map((item) => [item.quantity, item.unitPrice, item.discountPct]))
      .toEqual([
        ["40.000", "1000.00", "0.00"],
        ["0.500", "200.00", "5.00"],
      ]);

    const status = await getConversionStatus(db, quote.id);
    expect(
      status.map((item) => [item.articleCode, item.quantity, item.delivered, item.invoiced, item.remaining]),
    ).toEqual([
      ["T10-21", "100.000", "65.500", "0.000", { invoice: "100.000", delivery_note: "34.500", credit_note: "0.000" }],
      ["T10-105", "5.500", "0.500", "0.000", { invoice: "5.500", delivery_note: "5.000", credit_note: "0.000" }],
    ]);

    const exceeded = await rejection(deliver(quote.id, [{ originItemId: bags.id, quantity: "35" }]));
    expect(exceeded.code).toBe("conversion_quantity_exceeded");
    expect(exceeded.params).toEqual({ code: "T10-21", remaining: "34,5" });
    // The same item twice in one selection is checked on the sum.
    await expectCode(
      deliver(quote.id, [
        { originItemId: bags.id, quantity: "20" },
        { originItemId: bags.id, quantity: "15" },
      ]),
      "conversion_quantity_exceeded",
    );

    // Without a selection, the rest of every item.
    const rest = await deliver(quote.id);
    expect((await itemsOf(rest.id)).map((item) => item.quantity)).toEqual(["34.500", "5.000"]);
    await expectCode(deliver(quote.id), "nothing_left_to_convert");

    // A voided child gives its quantities back (T12 voids it reversing the stock).
    await db.transaction((tx) => markVoided(tx, second.id, actor, { movements: DELIVERY_NOTES }));
    expect((await getConversionStatus(db, quote.id))[0]!.delivered).toBe("74.500");
  });

  it("counts invoices, credit notes and grandchildren; drafts do not count", async () => {
    const quote = await createQuote(db, { customerId: custA, items: standardItems() }, actor);
    const [bags] = await itemsOf(quote.id);

    const invoice = await createFromOrigin(
      db,
      { originId: quote.id, type: "invoice", selection: [{ originItemId: bags!.id, quantity: "60" }] },
      actor,
    );
    // Fiscal targets are created as drafts, lettered by the customer's VAT condition.
    expect(invoice).toMatchObject({ status: "draft", letter: "A", number: null });
    expect((await getConversionStatus(db, quote.id))[0]!.invoiced).toBe("0.000");
    // An invoice draft cannot be converted.
    await expectCode(deliver(invoice.id), "invalid_conversion");

    // T11 sends it to ARCA.
    await db.update(documents).set({ status: "pending_cae" }).where(eq(documents.id, invoice.id));
    const invoiceItemId = (await itemsOf(invoice.id))[0]!.id;
    const delivery = await deliver(invoice.id, [{ originItemId: invoiceItemId, quantity: "10" }]);
    expect(delivery.letter).toBe("X");
    await expectCode(
      createFromOrigin(db, { originId: invoice.id, type: "credit_note" }, actor),
      "invalid_conversion",
    );
    await db
      .update(documents)
      .set({ status: "authorized", number: 2, cae: "12345678901234" })
      .where(eq(documents.id, invoice.id));
    const creditNote = await createFromOrigin(
      db,
      {
        originId: invoice.id,
        type: "credit_note",
        selection: [{ originItemId: invoiceItemId, quantity: "15" }],
      },
      actor,
    );
    expect(creditNote).toMatchObject({ letter: "A", status: "draft" });
    await db.update(documents).set({ status: "pending_cae" }).where(eq(documents.id, creditNote.id));

    const [quoteBags] = await getConversionStatus(db, quote.id);
    // Invoiced 60 - 15 credited; the credit note is still pending CAE, so it does not reopen
    // invoicing yet (100 - 60, DECISIONES 87): 55 once it is authorized.
    expect(quoteBags).toMatchObject({
      invoiced: "45.000",
      credited: "15.000",
      delivered: "10.000",
      remaining: { invoice: "40.000", delivery_note: "90.000", credit_note: "0.000" },
    });
    const [invoiceBags] = await getConversionStatus(db, invoice.id);
    expect(invoiceBags).toMatchObject({
      quantity: "60.000",
      invoiced: "45.000",
      credited: "15.000",
      delivered: "10.000",
      // 60 - 10 delivered - 15 credited; nothing can be invoiced from an invoice.
      remaining: { invoice: "0.000", delivery_note: "35.000", credit_note: "45.000" },
    });

    await expectCode(
      createFromOrigin(
        db,
        { originId: quote.id, type: "invoice", selection: [{ originItemId: bags!.id, quantity: "40.001" }] },
        actor,
      ),
      "conversion_quantity_exceeded",
    );
    await db.update(documents).set({ status: "authorized", number: 3, cae: "12345678901235" }).where(eq(documents.id, creditNote.id));
    expect((await getConversionStatus(db, quote.id))[0]!.remaining.invoice).toBe("55.000");
    await expectCode(
      createFromOrigin(
        db,
        { originId: quote.id, type: "invoice", selection: [{ originItemId: bags!.id, quantity: "55.001" }] },
        actor,
      ),
      "conversion_quantity_exceeded",
    );
  });

  it("quote -> delivery note -> invoice -> delivery note: nothing left to deliver", async () => {
    const quote = await createQuote(db, { customerId: custA, items: [{ articleId: art21, quantity: "100" }] }, actor);
    const note = await deliver(quote.id);
    const invoice = await authorizedFrom(note.id, "invoice");
    await expectCode(deliver(invoice.id), "nothing_left_to_convert");
    // Nor invoiced again from the delivery note.
    await expectCode(
      createFromOrigin(db, { originId: note.id, type: "invoice" }, actor),
      "nothing_left_to_convert",
    );
    const [status] = await getConversionStatus(db, quote.id);
    expect(status).toMatchObject({ invoiced: "100.000", delivered: "100.000" });
  });

  it("quote -> delivery note and quote -> invoice: the invoice has nothing left to deliver", async () => {
    const quote = await createQuote(db, { customerId: custA, items: [{ articleId: art21, quantity: "100" }] }, actor);
    await deliver(quote.id);
    const invoice = await authorizedFrom(quote.id, "invoice");
    await expectCode(deliver(invoice.id), "nothing_left_to_convert");
    const [invoiceItem] = await getConversionStatus(db, invoice.id);
    expect(invoiceItem!.remaining).toEqual({
      invoice: "0.000",
      delivery_note: "0.000",
      credit_note: "100.000",
    });
  });

  it("a fully credited invoice has nothing left to deliver; the quote can be invoiced again", async () => {
    const quote = await createQuote(db, { customerId: custA, items: [{ articleId: art21, quantity: "10" }] }, actor);
    const invoice = await authorizedFrom(quote.id, "invoice");
    await authorizedFrom(invoice.id, "credit_note");
    await expectCode(deliver(invoice.id), "nothing_left_to_convert");
    await expectCode(
      createFromOrigin(db, { originId: invoice.id, type: "credit_note" }, actor),
      "nothing_left_to_convert",
    );
    const [quoteItem] = await getConversionStatus(db, quote.id);
    expect(quoteItem).toMatchObject({
      invoiced: "0.000",
      credited: "10.000",
      remaining: { invoice: "10.000", delivery_note: "10.000" },
    });
  });

  it("a repeated article keeps the price of each line", async () => {
    const quote = await createQuote(
      db,
      {
        customerId: custA,
        items: [
          { articleId: art21, quantity: "4", unitPrice: "100.00" },
          { articleId: art21, quantity: "10", unitPrice: "90.00" },
        ],
      },
      actor,
    );
    const [line100, line90] = await itemsOf(quote.id);
    const first = await deliver(quote.id, [{ originItemId: line90!.id, quantity: "10" }]);
    expect(first.netAmount).toBe("900.00");
    const rest = await deliver(quote.id);
    expect((await itemsOf(rest.id)).map((item) => [item.quantity, item.unitPrice, item.originItemId]))
      .toEqual([["4.000", "100.00", line100!.id]]);
    expect(rest.netAmount).toBe("400.00");
    expect(quote.netAmount).toBe("1300.00");
  });

  it("orders and debit notes are not available this round", async () => {
    const quote = await createQuote(db, { customerId: custA, items: standardItems() }, actor);
    await expectCode(
      createFromOrigin(db, { originId: quote.id, type: "order" }, actor),
      "document_type_not_available",
    );
    const invoice = await authorizedFrom(quote.id, "invoice");
    await expectCode(
      createFromOrigin(db, { originId: invoice.id, type: "debit_note" }, actor),
      "document_type_not_available",
    );
  });

  it("dates: up to 30 days for internal targets, today only for fiscal ones", async () => {
    const quote = await createQuote(db, { customerId: custA, items: standardItems() }, actor);
    const note = await createFromOrigin(
      db,
      { originId: quote.id, type: "delivery_note", date: daysFromToday(2) },
      actor,
    );
    expect((await getDocument(db, note.id))!.date).toBe(daysFromToday(2));
    await expectCode(
      createFromOrigin(db, { originId: quote.id, type: "invoice", date: daysFromToday(-1) }, actor),
      "invalid_date",
    );
    await expectCode(
      createFromOrigin(db, { originId: quote.id, type: "delivery_note", date: daysFromToday(40) }, actor),
      "invalid_date",
    );
  });

  it("rejects conversions the flow does not have", async () => {
    const quote = await createQuote(db, { customerId: custA, items: standardItems() }, actor);
    await expectCode(
      createFromOrigin(db, { originId: quote.id, type: "credit_note" }, actor),
      "invalid_conversion",
    );
    await expectCode(
      createFromOrigin(db, { originId: quote.id, type: "receipt" }, actor),
      "invalid_conversion",
    );
    const draft = await createQuote(
      db,
      { customerId: custA, items: standardItems(), status: "draft" },
      actor,
    );
    await expectCode(
      createFromOrigin(db, { originId: draft.id, type: "invoice" }, actor),
      "invalid_conversion",
    );
    await expectCode(
      createFromOrigin(db, { originId: 999_999, type: "invoice" }, actor),
      "document_not_found",
    );
    const other = await createQuote(db, { customerId: custA, items: standardItems() }, actor);
    const [otherItem] = await itemsOf(other.id);
    await expectCode(
      createFromOrigin(
        db,
        { originId: quote.id, type: "invoice", selection: [{ originItemId: otherItem!.id, quantity: "1" }] },
        actor,
      ),
      "conversion_item_not_found",
    );
  });
});

describe("documents with movements only leave draft through their own service", () => {
  it("insertDocument refuses an issued delivery note or receipt and a pending_cae invoice", async () => {
    const quoteItems = await itemsOf(
      (await createQuote(db, { customerId: custA, items: [{ articleId: art21, quantity: "1" }] }, actor)).id,
    );
    const items = quoteItems.map((item) => ({
      articleId: item.articleId,
      description: item.description,
      quantity: item.quantity,
      unitId: item.unitId,
      unitPrice: item.unitPrice,
      discountPct: item.discountPct,
      vatRate: item.vatRate,
      priceSource: "list" as const,
      listPrice: null,
      originItemId: null,
    }));
    const base = {
      letter: "X" as const,
      date: businessDate(),
      customerId: custA,
      pointOfSale,
      originId: null,
      isStockpile: false,
      notes: null,
      items,
    };
    for (const doc of [
      { ...base, type: "delivery_note" as const, status: "issued" as const },
      { ...base, type: "receipt" as const, status: "issued" as const },
      { ...base, type: "invoice" as const, letter: "A" as const, status: "pending_cae" as const },
    ]) {
      await expect(db.transaction((tx) => insertDocument(tx, doc, actor))).rejects.toThrow(
        /its own service/,
      );
    }
    await expectCode(
      db.transaction((tx) => insertDocument(tx, { ...base, type: "order", status: "draft" }, actor)),
      "document_type_not_available",
    );
    // With the capability (what T12 does) it works; and a draft needs none.
    const issued = await db.transaction((tx) =>
      insertDocument(tx, { ...base, type: "delivery_note", status: "issued" }, actor, {
        movements: DELIVERY_NOTES,
      }),
    );
    expect(issued.number).toBeGreaterThan(0);
    await db.transaction((tx) =>
      insertDocument(tx, { ...base, type: "receipt", status: "draft" }, actor),
    );

    // Voiding it is also its service's job.
    await expect(voidDocument(db, issued.id, actor, "Motivo de prueba")).rejects.toThrow(/reverse its movements/);
    await expect(db.transaction((tx) => markVoided(tx, issued.id, actor))).rejects.toThrow(
      /its own service/,
    );
  });

  it("createFromOrigin only makes drafts", async () => {
    const quote = await createQuote(db, { customerId: custA, items: standardItems() }, actor);
    const note = await createFromOrigin(db, { originId: quote.id, type: "delivery_note" }, actor);
    expect(note).toMatchObject({ status: "draft", number: null });
    await expect(
      db.transaction((tx) =>
        convertDocument(tx, { originId: quote.id, type: "delivery_note", status: "issued" }, actor),
      ),
    ).rejects.toThrow(/its own service/);
  });
});

describe("queries", () => {
  it("getDocument returns items, customer, origin and derived documents", async () => {
    const quote = await createQuote(
      db,
      { customerId: custB, items: standardItems(), notes: "Obra calle 9" },
      actor,
    );
    const note = await createFromOrigin(db, { originId: quote.id, type: "delivery_note" }, actor);

    const detail = await getDocument(db, quote.id);
    expect(detail).toMatchObject({
      id: quote.id,
      type: "quote",
      number: quote.number,
      customerName: "T10 Pérez Juana",
      customer: { id: custB, vatCondition: "final_consumer" },
      origin: null,
      total: quote.total,
      notes: "Obra calle 9",
    });
    expect(detail!.items.map((item) => [item.articleCode, item.unitCode, item.quantity])).toEqual([
      ["T10-21", "u", "100.000"],
      ["T10-105", "u", "5.500"],
    ]);
    expect(detail!.vatBreakdown.map((line) => line.vatRate)).toEqual(["10.5", "21"]);
    expect(detail!.derived.map((doc) => doc.id)).toEqual([note.id]);

    const noteDetail = await getDocument(db, note.id);
    expect(noteDetail!.origin).toMatchObject({ id: quote.id, type: "quote" });
    expect(noteDetail!.items.map((item) => item.originItemId)).toEqual(
      detail!.items.map((item) => item.id),
    );
    expect(await getDocument(db, 999_999)).toBeNull();
  });

  it("listDocuments filters, searches and paginates", async () => {
    const day = daysFromToday(-27);
    const quote = await createQuote(
      db,
      { customerId: custB, items: standardItems(), date: day },
      actor,
    );

    const byCustomer = await listDocuments(db, { customerId: custB, type: "quote" });
    expect(byCustomer.rows.every((row) => row.customerId === custB && row.type === "quote")).toBe(true);
    expect(byCustomer.rows.map((row) => row.id)).toContain(quote.id);

    const byDate = await listDocuments(db, { dateFrom: day, dateTo: day });
    expect(byDate.rows.map((row) => row.id)).toEqual([quote.id]);

    const byName = await listDocuments(db, { search: "perez juana", dateTo: day });
    expect(byName.rows.map((row) => row.id)).toEqual([quote.id]);

    const byNumber = await listDocuments(db, {
      search: `0003-${String(quote.number).padStart(8, "0")}`,
      type: "quote",
    });
    expect(byNumber.rows.map((row) => row.id)).toEqual([quote.id]);

    const drafts = await listDocuments(db, { status: "draft" });
    expect(drafts.rows.every((row) => row.status === "draft")).toBe(true);

    const all = await listDocuments(db, { pageSize: 2 });
    const page2 = await listDocuments(db, { pageSize: 2, page: 2 });
    expect(all.rows).toHaveLength(2);
    expect(all.total).toBeGreaterThan(4);
    expect(page2.rows[0]!.id).not.toBe(all.rows[0]!.id);
    // Newest date first.
    expect(all.rows[0]!.date >= all.rows[1]!.date).toBe(true);

    for (const filters of [{ dateFrom: "2026-02-30" }, { dateTo: "ayer" }]) {
      await expectCode(listDocuments(db, filters), "invalid_date_filter");
    }
  });
});
