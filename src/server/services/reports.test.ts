import { and, asc, eq, inArray, isNotNull, ne } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { businessDate } from "@/domain/dates";
import { type Decimal, ZERO, sum, toDecimal, toMoneyString, toQuantityString } from "@/domain/money";
import { AGING_BUCKETS, addDaysToIsoDate, presetPeriod, previousPeriod } from "@/domain/reports";
import { createInMemoryMockStore, createMockAuthorizer, type MockFailure } from "@/server/arca/mock";
import {
  accountBalances,
  accountMovements,
  articles,
  customers,
  documentItems,
  documents,
  users,
} from "@/server/db/schema";
import { createTestDb, type TestDb } from "@/server/db/testing";
import type { Db } from "@/server/db/types";

import { seedMasterData } from "../../../scripts/seed/master";

import { getCustomerAccountSummary, listOpenInvoices } from "./accounts";
import {
  createQuote,
  createReceipt,
  customerPosition,
  issueCreditNote,
  issueInvoice,
  openTotalsByCustomer,
  voidDocument,
} from "./documents";
import {
  type SalesFilters,
  debtorAging,
  debtorAgingPerCustomer,
  getDebtorsReport,
  getPendingAuthorizationTotals,
  getSalesByArticle,
  getSalesByCategory,
  getSalesByCustomer,
  getSalesByDay,
  getSalesByPaymentTerm,
  getSalesByUser,
  getSalesComparison,
  getSalesKpis,
  getTodaySnapshot,
} from "./reports";

// The report totals are checked against sums computed here, independently, from the documents
// and items tables (with decimal.js), over data built through the real services and the mock
// authorizer.

let testDb: TestDb;
let db: Db;
let admin: { userId: number };
let counter: { userId: number };
let art21: { id: number; categoryId: number | null; supplierId: number | null };
let art105: { id: number; categoryId: number | null; supplierId: number | null };

const store = createInMemoryMockStore();
let clock = new Date();
const arca = (failure: MockFailure = { mode: "none" }) =>
  createMockAuthorizer({ store, failure, now: () => clock });
const options = () => ({ now: () => clock });

const today = businessDate();
/** 12:00 in Argentina (15:00 UTC) of a business date. */
const noonOf = (date: string) => new Date(`${date}T15:00:00Z`);
const daysAgo = (days: number) => addDaysToIsoDate(today, -days);
const lastMonth = presetPeriod("last_month", today);
const thisMonth = presetPeriod("this_month", today);

let consumer: number; // final consumer, B
let registered: number; // VAT registered, A
let cashCustomer: number;
let openingOnly: number;

const ids: Record<string, number> = {};

async function newCustomer(name: string, vatCondition: "final_consumer" | "vat_registered", extra = {}) {
  const [row] = await db
    .insert(customers)
    .values({ legalName: name, vatCondition, ...extra })
    .returning({ id: customers.id });
  return row!.id;
}

async function itemIdsOf(documentId: number): Promise<number[]> {
  const rows = await db
    .select({ id: documentItems.id })
    .from(documentItems)
    .where(eq(documentItems.documentId, documentId))
    .orderBy(asc(documentItems.id));
  return rows.map((row) => row.id);
}

beforeAll(async () => {
  testDb = await createTestDb();
  db = testDb.db;
  await seedMasterData(db);
  const userRows = await db.select({ id: users.id, role: users.role }).from(users);
  admin = { userId: userRows.find((row) => row.role === "admin")!.id };
  counter = { userId: userRows.find((row) => row.role === "counter")!.id };
  const pick = async (rate: string) => {
    const [row] = await db
      .select({ id: articles.id, categoryId: articles.categoryId, supplierId: articles.supplierId })
      .from(articles)
      .where(and(eq(articles.vatRate, rate), eq(articles.active, true), isNotNull(articles.categoryId)))
      .orderBy(asc(articles.id))
      .limit(1);
    return row!;
  };
  art21 = await pick("21.00");
  // The seed has only 21 % articles: one of another category becomes 10.5 % (mixed rates).
  const [other] = await db
    .select({ id: articles.id, categoryId: articles.categoryId, supplierId: articles.supplierId })
    .from(articles)
    .where(and(eq(articles.active, true), ne(articles.categoryId, art21.categoryId!)))
    .orderBy(asc(articles.id))
    .limit(1);
  await db.update(articles).set({ vatRate: "10.50" }).where(eq(articles.id, other!.id));
  art105 = other!;

  consumer = await newCustomer("Consumidor Reportes", "final_consumer", { phone: "249 4000001" });
  // A CUIT with a valid check digit (the A invoice needs it).
  registered = await newCustomer("Constructora; \"La Obra\" SRL", "vat_registered", {
    docType: "cuit",
    docNumber: "30712345671",
  });
  cashCustomer = await newCustomer("Cliente Contado", "final_consumer");
  openingOnly = await newCustomer("Saldo Inicial SA", "final_consumer");

  const at = async <T>(date: string, run: () => Promise<T>): Promise<T> => {
    clock = noonOf(date);
    return run();
  };

  // 1. T−100: B to the consumer, on account, 2 × 1000 net @21 % → 2420.00.
  ids.old = (
    await at(daysAgo(100), () =>
      issueInvoice(
        db,
        arca(),
        { customerId: consumer, items: [{ articleId: art21.id, quantity: "2", unitPrice: "1000" }], paymentTerm: "account" },
        admin,
        options(),
      ),
    )
  ).id;
  // 2. T−70: A to the VAT registered customer, mixed rates and a discount, on account.
  //    3 × 333.33 @21 % −10 % = 899.99 ; 1 × 1000 @10,5 % = 1000.
  ids.mixed = (
    await at(daysAgo(70), () =>
      issueInvoice(
        db,
        arca(),
        {
          customerId: registered,
          items: [
            { articleId: art21.id, quantity: "3", unitPrice: "333.33", discountPct: "10" },
            { articleId: art105.id, quantity: "1", unitPrice: "1000" },
          ],
          paymentTerm: "account",
        },
        counter,
        options(),
      ),
    )
  ).id;
  // 3. T−40: B to the consumer, on account (credited partially later).
  ids.partial = (
    await at(daysAgo(40), () =>
      issueInvoice(
        db,
        arca(),
        { customerId: consumer, items: [{ articleId: art21.id, quantity: "4", unitPrice: "500" }], paymentTerm: "account" },
        admin,
        options(),
      ),
    )
  ).id;
  // 4. Last day of last month at 23:30 in Argentina (02:30 UTC of the next day): B, cash.
  clock = new Date(`${addDaysToIsoDate(lastMonth.to, 1)}T02:30:00Z`);
  ids.monthEnd = (
    await issueInvoice(
      db,
      arca(),
      { customerId: cashCustomer, items: [{ articleId: art105.id, quantity: "1", unitPrice: "200" }], paymentTerm: "cash" },
      admin,
      options(),
    )
  ).id;
  // 5. T−20: partial credit note of #3 (1 of the 4 units).
  const [partialItem] = await itemIdsOf(ids.partial);
  ids.partialCn = (
    await at(daysAgo(20), () =>
      issueCreditNote(db, arca(), { invoiceId: ids.partial!, selection: [{ originItemId: partialItem!, quantity: "1" }] }, admin, options()),
    )
  ).id;
  // 6. T−3: stockpile A invoice to the registered customer.
  ids.stockpile = (
    await at(daysAgo(3), () =>
      issueInvoice(
        db,
        arca(),
        {
          customerId: registered,
          items: [{ articleId: art21.id, quantity: "10", unitPrice: "100" }],
          paymentTerm: "account",
          isStockpile: true,
        },
        admin,
        options(),
      ),
    )
  ).id;
  // 7. Today: cash B with two means of payment; a total credit note of #4; a pending invoice.
  clock = new Date();
  ids.cashToday = (
    await issueInvoice(
      db,
      arca(),
      {
        customerId: cashCustomer,
        items: [{ articleId: art21.id, quantity: "1", unitPrice: "100" }],
        paymentTerm: "cash",
        cashPayments: [
          { method: "cash", amount: "21" },
          { method: "transfer", amount: "100" },
        ],
      },
      counter,
      options(),
    )
  ).id;
  ids.totalCn = (await issueCreditNote(db, arca(), { invoiceId: ids.monthEnd! }, admin, options())).id;
  const pending = await issueInvoice(
    db,
    arca({ mode: "unavailable" }),
    { customerId: consumer, items: [{ articleId: art21.id, quantity: "1", unitPrice: "777" }], paymentTerm: "account" },
    admin,
    options(),
  );
  expect(pending.status).toBe("pending_cae");
  ids.pending = pending.id;
  // A voided quote never counts.
  const quote = await createQuote(
    db,
    { customerId: consumer, items: [{ articleId: art21.id, quantity: "50", unitPrice: "1000" }] },
    admin,
  );
  await voidDocument(db, quote.id, admin, "Motivo de prueba");
  ids.quote = quote.id;
  // A receipt: part of the oldest invoice.
  await createReceipt(
    db,
    { customerId: consumer, date: daysAgo(10), payments: [{ method: "cash", amount: "420" }], applications: [{ documentId: ids.old!, amount: "420" }] },
    admin,
  );
  // An opening balance (no document), as the importer writes it.
  await db.insert(accountMovements).values({ customerId: openingOnly, amount: "5000.00" });
  await db.insert(accountMovements).values({ customerId: consumer, amount: "300.00" });

  for (const key of ["old", "mixed", "partial", "monthEnd", "partialCn", "stockpile", "cashToday", "totalCn"]) {
    const [row] = await db.select({ status: documents.status }).from(documents).where(eq(documents.id, ids[key]!));
    expect(row?.status, key).toBe("authorized");
  }
}, 180_000);

afterAll(async () => {
  await testDb?.close();
});

// ---------------------------------------------------------------------------------------------
// Independent sums.
// ---------------------------------------------------------------------------------------------

interface Expected {
  net: Decimal;
  vat: Decimal;
  total: Decimal;
  invoices: number;
  creditNotes: number;
}

async function expectedSales(from: string, to: string, filter: (doc: typeof documents.$inferSelect) => boolean = () => true): Promise<Expected> {
  const rows = await db.select().from(documents);
  const counted = rows.filter(
    (doc) =>
      (doc.type === "invoice" || doc.type === "credit_note") &&
      doc.status === "authorized" &&
      doc.date >= from &&
      doc.date <= to &&
      filter(doc),
  );
  const signed = (doc: (typeof counted)[number], value: string) =>
    doc.type === "credit_note" ? toDecimal(value).negated() : toDecimal(value);
  return {
    net: sum(counted.map((doc) => signed(doc, doc.netAmount))),
    vat: sum(counted.map((doc) => signed(doc, doc.vatAmount))),
    total: sum(counted.map((doc) => signed(doc, doc.total))),
    invoices: counted.filter((doc) => doc.type === "invoice").length,
    creditNotes: counted.filter((doc) => doc.type === "credit_note").length,
  };
}

const everything = (): SalesFilters => ({ from: daysAgo(400), to: today });

describe("sales KPIs", () => {
  it("equal the documents: invoices minus credit notes, pending / voided / quotes left out", async () => {
    const filters = everything();
    const kpis = await getSalesKpis(db, filters);
    const expected = await expectedSales(filters.from, filters.to);
    expect(kpis.net).toBe(toMoneyString(expected.net));
    expect(kpis.vat).toBe(toMoneyString(expected.vat));
    expect(kpis.total).toBe(toMoneyString(expected.total));
    expect(kpis.invoiceCount).toBe(6);
    expect(kpis.creditNoteCount).toBe(2);
    expect(kpis.invoiceCount).toBe(expected.invoices);

    // By hand: 2000 + (899.99 + 1000) + 2000 + 200 + 1000 + 100 = 7199.99 invoiced;
    // credited 500 (1 of 4 × 500) + 200 (all of #4) = 700.
    expect(kpis.invoicedNet).toBe("7199.99");
    expect(kpis.creditedNet).toBe("700.00");
    expect(kpis.net).toBe("6499.99");
    expect(toDecimal(kpis.net).plus(kpis.vat).toFixed(2)).toBe(kpis.total);
    expect(kpis.averageTicket).toBe("1200.00"); // 7199.99 / 6 = 1199.998 → 1200.00
  });

  it("reports the pending CAE invoice apart", async () => {
    const pending = await getPendingAuthorizationTotals(db, everything());
    expect(pending).toEqual({ count: 1, total: "940.17" }); // 777 × 1.21
    expect(await getPendingAuthorizationTotals(db, { ...everything(), customerId: cashCustomer })).toEqual({
      count: 0,
      total: "0.00",
    });
  });

  it("filters by letter, customer, user and stockpile", async () => {
    const base = everything();
    const letterA = await getSalesKpis(db, { ...base, letter: "A" });
    expect(letterA.net).toBe(toMoneyString((await expectedSales(base.from, base.to, (doc) => doc.letter === "A")).net));
    expect(letterA.invoiceCount).toBe(2);

    const byCustomer = await getSalesKpis(db, { ...base, customerId: consumer });
    expect(byCustomer.net).toBe("3500.00"); // 2000 + 2000 − 500

    const bySeller = await getSalesKpis(db, { ...base, userId: counter.userId });
    expect(bySeller.net).toBe(
      toMoneyString((await expectedSales(base.from, base.to, (doc) => doc.userId === counter.userId)).net),
    );

    const noStockpile = await getSalesKpis(db, { ...base, stockpile: "exclude" });
    const onlyStockpile = await getSalesKpis(db, { ...base, stockpile: "only" });
    expect(onlyStockpile.net).toBe("1000.00");
    expect(toDecimal(noStockpile.net).plus(onlyStockpile.net).toFixed(2)).toBe("6499.99");
  });

  it("with an item filter recomputes VAT per rate like the document (exact when all items match)", async () => {
    const base = everything();
    // Supplier of the 10.5 % article, or its category: only its items count.
    const filter: SalesFilters =
      art105.categoryId !== art21.categoryId && art105.categoryId !== null
        ? { ...base, categoryId: art105.categoryId }
        : { ...base, supplierId: art105.supplierId };
    const kpis = await getSalesKpis(db, filter);
    const items = await db
      .select({ documentId: documentItems.documentId, subtotal: documentItems.subtotal, articleId: documentItems.articleId })
      .from(documentItems)
      .innerJoin(documents, eq(documents.id, documentItems.documentId))
      .where(and(inArray(documents.type, ["invoice", "credit_note"]), eq(documents.status, "authorized")));
    const docs = new Map((await db.select().from(documents)).map((doc) => [doc.id, doc]));
    const matching = await db
      .select({ id: articles.id })
      .from(articles)
      .where(
        filter.categoryId != null
          ? eq(articles.categoryId, filter.categoryId)
          : eq(articles.supplierId, filter.supplierId!),
      );
    const matchingIds = new Set(matching.map((row) => row.id));
    const expectedNet = sum(
      items
        .filter((item) => matchingIds.has(item.articleId))
        .map((item) => (docs.get(item.documentId)!.type === "credit_note" ? toDecimal(item.subtotal).negated() : toDecimal(item.subtotal))),
    );
    expect(kpis.net).toBe(toMoneyString(expectedNet));
    // Every 10.5 % item: 1000 (A) + 200 (B) − 200 (credit note) = 1000, VAT 105.
    if (!matchingIds.has(art21.id)) {
      expect(kpis.net).toBe("1000.00");
      expect(kpis.vat).toBe("105.00");
    }
  });
});

describe("periods", () => {
  it("a document of 23:30 on the last day of the month (Argentina) belongs to that month", async () => {
    const [row] = await db.select({ date: documents.date }).from(documents).where(eq(documents.id, ids.monthEnd!));
    expect(row!.date).toBe(lastMonth.to);
    const last = await getSalesKpis(db, { from: lastMonth.from, to: lastMonth.to });
    const expected = await expectedSales(lastMonth.from, lastMonth.to);
    expect(last.net).toBe(toMoneyString(expected.net));
    expect(last.invoiceCount).toBeGreaterThanOrEqual(1);

    const current = await getSalesKpis(db, { from: thisMonth.from, to: thisMonth.to });
    expect(current.net).toBe(toMoneyString((await expectedSales(thisMonth.from, thisMonth.to)).net));
    // The month-end invoice is in last month only; its credit note (today) in this month.
    const onlyThatDay = await getSalesKpis(db, { from: lastMonth.to, to: lastMonth.to, customerId: cashCustomer });
    expect(onlyThatDay).toMatchObject({ net: "200.00", invoiceCount: 1, creditNoteCount: 0 });
    const nextDay = addDaysToIsoDate(lastMonth.to, 1);
    const fromNextDay = await getSalesKpis(db, { from: nextDay, to: nextDay, customerId: cashCustomer, stockpile: "exclude" });
    expect(fromNextDay.invoiceCount).toBe(nextDay === today ? 1 : 0);
  });

  it("compares with the previous period of equal length", async () => {
    const filters: SalesFilters = { from: daysAgo(49), to: daysAgo(0) };
    const comparison = await getSalesComparison(db, filters);
    expect(comparison.previousPeriod).toEqual(previousPeriod(filters));
    expect(comparison.previousPeriod).toEqual({ from: daysAgo(99), to: daysAgo(50) });
    const current = await expectedSales(filters.from, filters.to);
    const previous = await expectedSales(daysAgo(99), daysAgo(50));
    expect(comparison.current.net).toBe(toMoneyString(current.net));
    expect(comparison.previous.net).toBe(toMoneyString(previous.net)); // the A invoice of T−70
    expect(comparison.previous.net).toBe("1899.99");
    const change = current.net.minus(previous.net).dividedBy(previous.net).times(100);
    expect(comparison.change.net).toBe(toMoneyString(change));
  });

  it("by day lists every day and adds up to the KPIs", async () => {
    const filters: SalesFilters = { from: daysAgo(45), to: today };
    const days = await getSalesByDay(db, filters);
    expect(days).toHaveLength(46);
    expect(days[0]!.date).toBe(daysAgo(45));
    expect(days.at(-1)!.date).toBe(today);
    const kpis = await getSalesKpis(db, filters);
    expect(toMoneyString(sum(days.map((day) => day.net)))).toBe(kpis.net);
    expect(toMoneyString(sum(days.map((day) => day.total)))).toBe(kpis.total);
    const creditDay = days.find((day) => day.date === daysAgo(20))!;
    const expectedDay = await expectedSales(daysAgo(20), daysAgo(20));
    expect(creditDay.net).toBe(toMoneyString(expectedDay.net));
    expect(creditDay.creditNoteCount).toBe(expectedDay.creditNotes);
    expect(creditDay.creditNoteCount).toBeGreaterThanOrEqual(1);
  });
});

describe("breakdowns", () => {
  it("per article: quantities and amounts net of credit notes, shares add up to 100", async () => {
    const report = await getSalesByArticle(db, everything(), { pageSize: null });
    const a21 = report.rows.find((row) => row.articleId === art21.id)!;
    const a105 = report.rows.find((row) => row.articleId === art105.id)!;
    // 2 + 3 + 4 − 1 + 10 + 1 = 19 ; 1 + 1 − 1 = 1.
    expect(a21.quantity).toBe(toQuantityString("19"));
    expect(a105.quantity).toBe(toQuantityString("1"));
    expect(a21.net).toBe("5499.99"); // 2000 + 899.99 + 2000 − 500 + 1000 + 100
    expect(a105.net).toBe("1000.00");
    expect(report.itemsNet).toBe("6499.99");
    expect(toMoneyString(sum(report.rows.map((row) => row.share ?? "0")))).toBe("100.00");

    const searched = await getSalesByArticle(db, everything(), { search: a105.code });
    expect(searched.rows.map((row) => row.articleId)).toEqual([art105.id]);
    expect(searched.itemsNet).toBe("6499.99");

    const paged = await getSalesByArticle(db, everything(), { pageSize: 1, page: 2 });
    expect(paged).toMatchObject({ page: 2, pageCount: 2, total: 2 });
    expect(paged.rows[0]!.articleId).toBe(art105.id);
  });

  it("per category, customer, payment term and user add up to the KPIs", async () => {
    const filters = everything();
    const kpis = await getSalesKpis(db, filters);
    const categories = await getSalesByCategory(db, filters);
    expect(toMoneyString(sum(categories.map((row) => row.net)))).toBe(kpis.net);

    const byCustomer = await getSalesByCustomer(db, filters, { limit: 2 });
    expect(byCustomer.rows).toHaveLength(2);
    expect(byCustomer.rows[0]!.customerId).toBe(consumer); // 3500
    expect(byCustomer.others).toMatchObject({ customers: 1, net: "100.00" }); // cash customer: 200 + 100 − 200
    expect(
      toMoneyString(sum([...byCustomer.rows.map((row) => row.net), byCustomer.others!.net])),
    ).toBe(kpis.net);

    const terms = await getSalesByPaymentTerm(db, filters);
    const cash = terms.find((row) => row.paymentTerm === "cash")!;
    const account = terms.find((row) => row.paymentTerm === "account")!;
    // The credit note of the month-end cash invoice counts as cash.
    expect(cash).toMatchObject({ net: "100.00", invoiceCount: 2, creditNoteCount: 1 });
    expect(toDecimal(account.net).plus(cash.net).toFixed(2)).toBe(kpis.net);

    const byUser = await getSalesByUser(db, filters);
    expect(byUser.find((row) => row.userId === counter.userId)!.net).toBe("1999.99"); // 1899.99 + 100
    expect(toMoneyString(sum(byUser.map((row) => row.net)))).toBe(kpis.net);
  });
});

// ---------------------------------------------------------------------------------------------
// Debtors.
// ---------------------------------------------------------------------------------------------

describe("debtors", () => {
  it("aging reconciles with openTotal, the account balance and the T16 position", async () => {
    const report = await getDebtorsReport(db, { today });
    const ids = report.rows.map((row) => row.customerId);
    expect(ids).toEqual(expect.arrayContaining([consumer, registered, openingOnly]));
    expect(ids).not.toContain(cashCustomer); // balance 0

    const openTotals = await openTotalsByCustomer(db, ids);
    for (const row of report.rows) {
      const buckets = sum(AGING_BUCKETS.map((bucket) => row.aging[bucket]));
      expect(toMoneyString(buckets), row.legalName).toBe(row.openTotal);
      expect(row.openTotal).toBe(openTotals.get(row.customerId) ?? "0.00");
      const [view] = await db
        .select({ balance: accountBalances.balance })
        .from(accountBalances)
        .where(eq(accountBalances.customerId, row.customerId));
      expect(row.balance).toBe(view!.balance);
      expect(toDecimal(row.openTotal).minus(row.customerCredit).plus(row.undocumentedDebt).toFixed(2)).toBe(row.balance);
      const position = await customerPosition(db, row.customerId);
      expect(row).toMatchObject({
        openTotal: position.openTotal,
        customerCredit: position.customerCredit,
        undocumentedDebt: position.undocumentedDebt,
      });
      const open = await listOpenInvoices(db, row.customerId, { today });
      expect(toMoneyString(sum(open.map((invoice) => invoice.open)))).toBe(row.openTotal);
      expect(row.oldestOpenDays).toBe(open[0]?.ageDays ?? null);
    }

    const consumerRow = report.rows.find((row) => row.customerId === consumer)!;
    // T−100: 2420 − 420 paid = 2000 ; T−40: 2420 − 605 credited = 1815 ; +300 opening.
    expect(consumerRow.aging).toEqual({ d0_30: "0.00", d31_60: "1815.00", d61_90: "0.00", d90_plus: "2000.00" });
    expect(consumerRow).toMatchObject({
      balance: "4115.00",
      openTotal: "3815.00",
      undocumentedDebt: "300.00",
      customerCredit: "0.00",
      oldestOpenDate: daysAgo(100),
      oldestOpenDays: 100,
      lastPaymentDate: daysAgo(10),
      phone: "249 4000001",
    });
    const summary = await getCustomerAccountSummary(db, consumer, { today });
    expect(summary!.openTotal).toBe(consumerRow.openTotal);

    const opening = report.rows.find((row) => row.customerId === openingOnly)!;
    expect(opening).toMatchObject({ balance: "5000.00", openTotal: "0.00", undocumentedDebt: "5000.00", oldestOpenDate: null });

    const totals = report.totals;
    expect(totals.balance).toBe(toMoneyString(sum(report.rows.map((row) => row.balance))));
    expect(toMoneyString(sum(AGING_BUCKETS.map((bucket) => totals.aging[bucket])))).toBe(totals.openTotal);
  });

  it("the batched aging equals one openInvoiceAmounts read per customer", async () => {
    const all = await db.select({ id: customers.id }).from(customers).orderBy(asc(customers.id));
    const customerIds = all.map((row) => row.id);
    const batched = await debtorAging(db, customerIds, today);
    const perCustomer = await debtorAgingPerCustomer(db, customerIds, today);
    expect(batched.size).toBeGreaterThanOrEqual(2);
    expect(new Map([...batched].sort(([a], [b]) => a - b))).toEqual(
      new Map([...perCustomer].sort(([a], [b]) => a - b)),
    );
    // Another "today" moves invoices between buckets the same way.
    const later = addDaysToIsoDate(today, 45);
    expect(await debtorAging(db, customerIds, later)).toEqual(await debtorAgingPerCustomer(db, customerIds, later));
    expect((await debtorAging(db, [], today)).size).toBe(0);
  });

  it("runs in a repeatable read, read only transaction (supported by the driver, rejects writes)", async () => {
    const report = await getDebtorsReport(db, { today });
    expect(report.rows.length).toBeGreaterThan(0);
    await expect(
      db.transaction(
        async (tx) => {
          await tx.update(customers).set({ phone: "x" }).where(eq(customers.id, consumer));
        },
        { isolationLevel: "repeatable read", accessMode: "read only" },
      ),
    ).rejects.toThrow();
  });

  it("sorts by balance or by age and filters by minimum balance and bucket", async () => {
    const byBalance = await getDebtorsReport(db, { today });
    const balances = byBalance.rows.map((row) => toDecimal(row.balance));
    expect(balances).toEqual([...balances].sort((a, b) => b.comparedTo(a)));

    const byAge = await getDebtorsReport(db, { today, sort: "age" });
    expect(byAge.rows[0]!.customerId).toBe(consumer);
    expect(byAge.rows.at(-1)!.oldestOpenDays).toBeNull();

    const big = await getDebtorsReport(db, { today, minBalance: "4500" });
    expect(big.rows.map((row) => row.customerId)).toEqual([openingOnly]);

    const old = await getDebtorsReport(db, { today, bucket: "d90_plus" });
    expect(old.rows.map((row) => row.customerId)).toEqual([consumer]);
    const fresh = await getDebtorsReport(db, { today, bucket: "d0_30" });
    expect(fresh.rows.map((row) => row.customerId)).toEqual([registered]); // the stockpile invoice
  });
});

describe("today strip", () => {
  it("sales and collections of today, pending CAE, receivables and stockpile owed", async () => {
    const snapshot = await getTodaySnapshot(db, { today });
    const expected = await expectedSales(today, today);
    expect(snapshot.sales.net).toBe(toMoneyString(expected.net));
    // The cash sale of today: 21 cash + 100 transfer (receipt by the cash-sale hook).
    const methods = Object.fromEntries(snapshot.collections.map((row) => [row.method, row.amount]));
    expect(methods.transfer).toBe("100.00");
    expect(toDecimal(methods.cash ?? "0").greaterThanOrEqualTo("21")).toBe(true);
    expect(snapshot.collectionsTotal).toBe(toMoneyString(sum(snapshot.collections.map((row) => row.amount))));
    expect(snapshot.pendingCae).toEqual({ count: 1, total: "940.17" });

    const positive = (await db.select({ balance: accountBalances.balance }).from(accountBalances))
      .map((row) => toDecimal(row.balance))
      .filter((value) => value.greaterThan(0));
    expect(snapshot.receivables).toEqual({
      total: toMoneyString(positive.reduce((total, value) => total.plus(value), ZERO)),
      customers: positive.length,
    });
    expect(snapshot.stockpiles.customers).toBe(1);
    expect(toDecimal(snapshot.stockpiles.valuation).greaterThan(0) || snapshot.stockpiles.unpricedArticles > 0).toBe(true);
  });
});
