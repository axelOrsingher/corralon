import { and, asc, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { businessDate } from "@/domain/dates";
import { DomainError, type DomainErrorCode } from "@/domain/errors";
import { sum, toMoneyString } from "@/domain/money";
import type { PaymentLineInput } from "@/domain/payments";
import { createInMemoryMockStore, createMockAuthorizer, type MockFailure } from "@/server/arca/mock";
import {
  accountBalances,
  accountMovements,
  articles,
  auditLog,
  customers,
  documentItems,
  documents,
  paymentApplications,
  payments,
  users,
} from "@/server/db/schema";
import { createTestDb, type TestDb } from "@/server/db/testing";
import type { Db } from "@/server/db/types";

import { seedMasterData } from "../../../scripts/seed/master";

import {
  getAccountStatement,
  getCustomerAccountSummary,
  getReceipt,
  listOpenInvoices,
  listReceipts,
} from "./accounts";
import {
  applyReceiptBalance,
  createQuote,
  createReceipt,
  defaultInvoicingOptions,
  issueCreditNote,
  issueInvoice,
  registeredInvoicingHooks,
  retryPendingInvoice,
  voidReceipt,
} from "./documents";

let testDb: TestDb;
let db: Db;
let actor: { userId: number };
let article: number;
let vatRegistered: number;

const store = createInMemoryMockStore();
const arca = (failure: MockFailure = { mode: "none" }) => createMockAuthorizer({ store, failure });
/** The cash receipt hook is registered process-wide (hook-registrations); no per-call hooks. */
const hooks = {};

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

/** Business date  days before today. */
function businessDateDaysAgo(days: number): string {
  return addDaysToIsoDate(businessDate(), -days);
}

function addDaysToIsoDate(date: string, days: number): string {
  const [year, month, day] = date.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10);
}

let customerCount = 0;
/** A fresh final-consumer customer (B invoices), so every test starts from balance 0. */
async function newCustomer(): Promise<number> {
  customerCount += 1;
  const [row] = await db
    .insert(customers)
    .values({ legalName: `Cliente cta cte ${customerCount}`, vatCondition: "final_consumer" })
    .returning({ id: customers.id });
  return row!.id;
}

/** Net `net` at 21 % VAT: total = net × 1.21. */
async function invoice(
  customerId: number,
  net: string,
  options: {
    paymentTerm?: "cash" | "account";
    failure?: MockFailure;
    cashPayments?: PaymentLineInput[];
  } = {},
) {
  return issueInvoice(
    db,
    arca(options.failure),
    {
      customerId,
      items: [{ articleId: article, quantity: "1", unitPrice: net }],
      paymentTerm: options.paymentTerm ?? "account",
      cashPayments: options.cashPayments,
    },
    actor,
    hooks,
  );
}

async function viewBalance(customerId: number): Promise<string> {
  const [row] = await db
    .select({ balance: accountBalances.balance })
    .from(accountBalances)
    .where(eq(accountBalances.customerId, customerId));
  return row!.balance;
}

/** The view always equals the sum of the movements. Returns it. */
async function checkedBalance(customerId: number): Promise<string> {
  const movements = await db
    .select({ amount: accountMovements.amount })
    .from(accountMovements)
    .where(eq(accountMovements.customerId, customerId));
  const fromMovements = toMoneyString(sum(movements.map((row) => row.amount)));
  const balance = await viewBalance(customerId);
  expect(balance).toBe(fromMovements);
  const statement = await getAccountStatement(db, customerId);
  expect(statement.closingBalance).toBe(fromMovements);
  expect(statement.entries.at(-1)?.balance ?? "0.00").toBe(fromMovements);
  return balance;
}

async function openOf(customerId: number) {
  return Object.fromEntries((await listOpenInvoices(db, customerId)).map((row) => [row.id, row.open]));
}

async function receiptsApplyingTo(invoiceId: number) {
  return db
    .select({ receiptId: paymentApplications.receiptId, amount: paymentApplications.amount })
    .from(paymentApplications)
    .innerJoin(documents, eq(documents.id, paymentApplications.receiptId))
    .where(eq(paymentApplications.documentId, invoiceId));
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
    .where(and(eq(articles.vatRate, "21.00"), eq(articles.active, true)))
    .orderBy(asc(articles.id))
    .limit(1);
  article = a!.id;
  const [ri] = await db
    .select({ id: customers.id })
    .from(customers)
    .where(and(eq(customers.vatCondition, "vat_registered"), eq(customers.active, true)))
    .orderBy(asc(customers.id))
    .limit(1);
  vatRegistered = ri!.id;
}, 120_000);

afterAll(async () => {
  await testDb?.close();
});

describe("receipts and balances", () => {
  it("the balance is always the sum of movements: invoice, partial receipts, credit note, void", async () => {
    const customer = await newCustomer();
    const inv = await invoice(customer, "1000.00"); // 1210.00
    expect(inv.status).toBe("authorized");
    expect(await checkedBalance(customer)).toBe("1210.00");

    const first = await createReceipt(
      db,
      { customerId: customer, payments: [{ method: "cash", amount: "200" }], applications: [{ documentId: inv.id, amount: "200" }] },
      actor,
    );
    expect(first).toMatchObject({ total: "200.00", applied: "200.00", unapplied: "0.00" });
    expect(await checkedBalance(customer)).toBe("1010.00");
    expect(await openOf(customer)).toEqual({ [inv.id]: "1010.00" });

    const second = await createReceipt(
      db,
      {
        customerId: customer,
        payments: [
          { method: "transfer", amount: "300", reference: "CBU 123" },
          { method: "check", amount: "100.50", reference: "Cheque 42" },
        ],
        applications: [{ documentId: inv.id, amount: "400.50" }],
      },
      actor,
    );
    expect(second.total).toBe("400.50");
    expect(await checkedBalance(customer)).toBe("609.50");

    // Partial credit note: 100 net + VAT = 121 off the invoice's open amount and the balance.
    const [item] = await db
      .select({ id: documentItems.id })
      .from(documentItems)
      .where(eq(documentItems.documentId, inv.id));
    const cn = await issueCreditNote(
      db,
      arca(),
      { invoiceId: inv.id, selection: [{ originItemId: item!.id, quantity: "0.1" }] },
      actor,
      hooks,
    );
    expect(cn.status).toBe("authorized");
    expect(await checkedBalance(customer)).toBe("488.50");
    const [open] = await listOpenInvoices(db, customer);
    expect(open).toMatchObject({ total: "1210.00", credited: "121.00", applied: "600.50", open: "488.50" });

    await voidReceipt(db, first.id, actor, "Cobro cargado dos veces");
    expect(await checkedBalance(customer)).toBe("688.50");
    expect(await openOf(customer)).toEqual({ [inv.id]: "688.50" });
    // Rows are kept: the voided receipt still has its payment and application.
    expect(await db.select().from(payments).where(eq(payments.receiptId, first.id))).toHaveLength(1);
    expect(await receiptsApplyingTo(inv.id)).toHaveLength(2);
    const detail = await getReceipt(db, first.id);
    expect(detail).toMatchObject({ status: "voided", voidReason: "Cobro cargado dos veces" });

    await expectCode(voidReceipt(db, first.id, actor, "otra vez"), "receipt_voided");
    await expectCode(voidReceipt(db, second.id, actor, "  "), "void_reason_required");
    await expectCode(voidReceipt(db, inv.id, actor, "no es un recibo"), "receipt_not_found");
  });

  it("cannot apply more than an invoice owes, in one receipt or across two", async () => {
    const customer = await newCustomer();
    const inv = await invoice(customer, "100.00"); // 121.00
    await expectCode(
      createReceipt(db, { customerId: customer, payments: [{ method: "cash", amount: "200" }], applications: [{ documentId: inv.id, amount: "121.01" }] }, actor),
      "application_exceeds_open_amount",
    );
    await createReceipt(
      db,
      { customerId: customer, payments: [{ method: "cash", amount: "100" }], applications: [{ documentId: inv.id, amount: "100" }] },
      actor,
    );
    const error = await rejection(
      createReceipt(db, { customerId: customer, payments: [{ method: "cash", amount: "50" }], applications: [{ documentId: inv.id, amount: "21.01" }] }, actor),
    );
    expect(error.code).toBe("application_exceeds_open_amount");
    expect(error.params).toMatchObject({ open: "$\u00a021,00" });
    await createReceipt(
      db,
      { customerId: customer, payments: [{ method: "cash", amount: "21" }], applications: [{ documentId: inv.id, amount: "21" }] },
      actor,
    );
    expect(await listOpenInvoices(db, customer)).toEqual([]);
    // Nothing was written by the failed attempts.
    expect(await checkedBalance(customer)).toBe("0.00");
    expect((await listReceipts(db, { customerId: customer })).map((row) => row.total)).toEqual(["21.00", "100.00"]);
  });

  it("cannot apply more than the receipt, nor to another customer's, pending, voided or non-invoice documents", async () => {
    const customer = await newCustomer();
    const other = await newCustomer();
    const mine = await invoice(customer, "100.00");
    const theirs = await invoice(other, "100.00");
    const pending = await invoice(customer, "100.00", { failure: { mode: "unavailable" } });
    expect(pending.status).toBe("pending_cae");
    const rejected = await invoice(customer, "100.00", { failure: { mode: "rejected" } });
    expect(rejected.status).toBe("voided");
    const quote = await createQuote(db, { customerId: customer, items: [{ articleId: article, quantity: "1" }] }, actor);

    const pay = (applications: { documentId: number; amount: string }[], amount = "50") =>
      createReceipt(db, { customerId: customer, payments: [{ method: "cash", amount }], applications }, actor);
    await expectCode(pay([{ documentId: mine.id, amount: "50.01" }]), "applications_exceed_receipt");
    await expectCode(pay([{ documentId: theirs.id, amount: "10" }]), "application_document_invalid");
    await expectCode(pay([{ documentId: pending.id, amount: "10" }]), "application_document_invalid");
    await expectCode(pay([{ documentId: rejected.id, amount: "10" }]), "application_document_invalid");
    await expectCode(pay([{ documentId: quote.id, amount: "10" }]), "application_document_invalid");
    await expectCode(pay([{ documentId: 999_999, amount: "10" }]), "application_document_invalid");
    await expectCode(
      createReceipt(db, { customerId: 999_999, payments: [{ method: "cash", amount: "1" }] }, actor),
      "customer_not_found",
    );
    await expectCode(
      createReceipt(db, { customerId: customer, payments: [{ method: "cash", amount: "1" }], date: "2020-01-01" }, actor),
      "receipt_date_out_of_range",
    );
    await expectCode(
      createReceipt(db, { customerId: customer, payments: [{ method: "cash", amount: "1" }], date: "2026-02-30" }, actor),
      "invalid_date",
    );
    expect(await checkedBalance(customer)).toBe("121.00");
    expect(await listReceipts(db, { customerId: customer })).toEqual([]);
  });

  it("an unapplied remainder is customer credit and can be applied later, never beyond it", async () => {
    const customer = await newCustomer();
    const a = await invoice(customer, "100.00"); // 121
    const receipt = await createReceipt(
      db,
      { customerId: customer, payments: [{ method: "cash", amount: "300" }], applications: [{ documentId: a.id, amount: "121" }] },
      actor,
    );
    expect(receipt.unapplied).toBe("179.00");
    expect(await checkedBalance(customer)).toBe("-179.00");
    let summary = await getCustomerAccountSummary(db, customer);
    expect(summary).toMatchObject({ balance: "-179.00", customerCredit: "179.00", openTotal: "0.00", openCount: 0, oldestOpenInvoice: null });

    const b = await invoice(customer, "200.00"); // 242
    summary = await getCustomerAccountSummary(db, customer);
    expect(summary).toMatchObject({ balance: "63.00", customerCredit: "179.00", openTotal: "242.00", openCount: 1 });
    expect(summary!.oldestOpenInvoice).toMatchObject({ id: b.id, ageDays: 0 });

    await expectCode(
      applyReceiptBalance(db, { receiptId: receipt.id, applications: [{ documentId: b.id, amount: "179.01" }] }, actor),
      "applications_exceed_receipt",
    );
    await expectCode(applyReceiptBalance(db, { receiptId: receipt.id, applications: [] }, actor), "applications_required");
    const applied = await applyReceiptBalance(
      db,
      { receiptId: receipt.id, applications: [{ documentId: b.id, amount: "179" }] },
      actor,
    );
    expect(applied).toMatchObject({ total: "300.00", applied: "300.00", unapplied: "0.00" });
    // The balance did not move: applying is not a movement.
    expect(await checkedBalance(customer)).toBe("63.00");
    expect(await openOf(customer)).toEqual({ [b.id]: "63.00" });
    summary = await getCustomerAccountSummary(db, customer);
    expect(summary).toMatchObject({ customerCredit: "0.00", undocumentedDebt: "0.00", openTotal: "63.00" });
    const audit = await db
      .select({ action: auditLog.action })
      .from(auditLog)
      .where(and(eq(auditLog.entity, "documents"), eq(auditLog.entityId, receipt.id)));
    expect(audit.map((row) => row.action)).toEqual(["create", "apply"]);

    const detail = await getReceipt(db, receipt.id);
    expect(detail!.applications.map((row) => [row.documentId, row.amount])).toEqual([
      [a.id, "121.00"],
      [b.id, "179.00"],
    ]);

    await voidReceipt(db, receipt.id, actor, "Cheque rechazado");
    expect(await openOf(customer)).toEqual({ [a.id]: "121.00", [b.id]: "242.00" });
    expect(await checkedBalance(customer)).toBe("363.00");
    await expectCode(
      applyReceiptBalance(db, { receiptId: receipt.id, applications: [{ documentId: b.id, amount: "1" }] }, actor),
      "receipt_voided",
    );
  });

  it("the database keeps payments and applications: no update, no delete", async () => {
    const customer = await newCustomer();
    const receipt = await createReceipt(db, { customerId: customer, payments: [{ method: "cash", amount: "10" }] }, actor);
    await expect(db.delete(payments).where(eq(payments.receiptId, receipt.id))).rejects.toThrow();
    await expect(
      db.update(documents).set({ total: "11.00" }).where(eq(documents.id, receipt.id)),
    ).rejects.toThrow();
    expect(await db.select().from(payments).where(eq(payments.receiptId, receipt.id))).toHaveLength(1);
  });
});

describe("cash sale (DECISIONES 8)", () => {
  it("the cash receipt hook is registered exactly once", () => {
    expect(registeredInvoicingHooks().filter((name) => name === "cash_receipt")).toHaveLength(1);
  });

  async function cashReceiptsOf(invoiceId: number) {
    const rows = await receiptsApplyingTo(invoiceId);
    return rows;
  }

  it("authorized at once: exactly one receipt with the sale's means of payment; balance 0", async () => {
    const customer = await newCustomer();
    const sale = await invoice(customer, "1000.00", {
      paymentTerm: "cash",
      cashPayments: [
        { method: "cash", amount: "1000" },
        { method: "card", amount: "210", reference: "Visa 1234" },
      ],
    });
    expect(sale.status).toBe("authorized");
    const receipts = await cashReceiptsOf(sale.id);
    expect(receipts).toEqual([{ receiptId: expect.any(Number), amount: "1210.00" }]);
    const detail = await getReceipt(db, receipts[0]!.receiptId);
    expect(detail!.payments.map((p) => [p.method, p.amount, p.reference])).toEqual([
      ["cash", "1000.00", null],
      ["card", "210.00", "Visa 1234"],
    ]);
    expect(await checkedBalance(customer)).toBe("0.00");
    expect(await listOpenInvoices(db, customer)).toEqual([]);
  });

  it("without a breakdown the receipt is one cash payment; account invoices get none", async () => {
    const customer = await newCustomer();
    const sale = await invoice(customer, "50.00", { paymentTerm: "cash" });
    const [receipt] = await cashReceiptsOf(sale.id);
    expect((await getReceipt(db, receipt!.receiptId))!.payments).toEqual([
      expect.objectContaining({ method: "cash", amount: "60.50", reference: null }),
    ]);
    const onAccount = await invoice(customer, "50.00");
    expect(await cashReceiptsOf(onAccount.id)).toEqual([]);
    expect(await checkedBalance(customer)).toBe("60.50");
  });

  it("validates the breakdown before writing anything", async () => {
    const customer = await newCustomer();
    await expectCode(
      invoice(customer, "100.00", { paymentTerm: "cash", cashPayments: [{ method: "cash", amount: "120" }] }),
      "cash_payments_total_mismatch",
    );
    await expectCode(
      invoice(customer, "100.00", { paymentTerm: "account", cashPayments: [{ method: "cash", amount: "121" }] }),
      "cash_payments_require_cash_term",
    );
    await expectCode(
      invoice(customer, "100.00", { paymentTerm: "cash", cashPayments: [{ method: "cash", amount: "0" }] }),
      "invalid_payment_amount",
    );
    const written = await db.select({ id: documents.id }).from(documents).where(eq(documents.customerId, customer));
    expect(written).toEqual([]);
  });

  it("authorized later by a retry: one receipt, with the stored breakdown", async () => {
    const customer = await newCustomer();
    const sale = await invoice(customer, "100.00", {
      paymentTerm: "cash",
      failure: { mode: "unavailable" },
      cashPayments: [{ method: "transfer", amount: "121", reference: "Transf. 99" }],
    });
    expect(sale.status).toBe("pending_cae");
    expect(await cashReceiptsOf(sale.id)).toEqual([]);
    expect(await checkedBalance(customer)).toBe("0.00");

    const retried = await retryPendingInvoice(db, arca(), sale.id, actor, defaultInvoicingOptions());
    expect(retried.status).toBe("authorized");
    const receipts = await cashReceiptsOf(sale.id);
    expect(receipts).toHaveLength(1);
    expect((await getReceipt(db, receipts[0]!.receiptId))!.payments[0]).toMatchObject({ method: "transfer", reference: "Transf. 99" });
    // A second retry does nothing.
    await retryPendingInvoice(db, arca(), sale.id, actor, defaultInvoicingOptions());
    expect(await cashReceiptsOf(sale.id)).toHaveLength(1);
    expect(await checkedBalance(customer)).toBe("0.00");
  });

  it("lost response adopted by a retry or by another invoice's reconciliation: one receipt each", async () => {
    const customer = await newCustomer();
    const lost = await invoice(customer, "100.00", { paymentTerm: "cash", failure: { mode: "lost_response", calls: 1 } });
    expect(lost.status).toBe("pending_cae");
    const adopted = await retryPendingInvoice(db, arca(), lost.id, actor, hooks);
    expect(adopted.status).toBe("authorized");
    expect(await cashReceiptsOf(lost.id)).toHaveLength(1);

    // Another lost one, adopted while issuing the next invoice of the same sequence (B).
    const lostAgain = await invoice(customer, "10.00", { paymentTerm: "cash", failure: { mode: "lost_response", calls: 1 } });
    expect(lostAgain.status).toBe("pending_cae");
    const next = await invoice(customer, "20.00", { paymentTerm: "cash" });
    expect(next.status).toBe("authorized");
    const [lostRow] = await db.select({ status: documents.status }).from(documents).where(eq(documents.id, lostAgain.id));
    expect(lostRow!.status).toBe("authorized");
    expect(await cashReceiptsOf(lostAgain.id)).toHaveLength(1);
    expect(await cashReceiptsOf(next.id)).toHaveLength(1);
    expect(await checkedBalance(customer)).toBe("0.00");
  });

  it("voiding the cash receipt leaves the invoice owed", async () => {
    const customer = await newCustomer();
    const sale = await invoice(customer, "100.00", { paymentTerm: "cash", cashPayments: [{ method: "check", amount: "121", reference: "Ch 7" }] });
    const [receipt] = await cashReceiptsOf(sale.id);
    await voidReceipt(db, receipt!.receiptId, actor, "Cheque rechazado");
    expect(await openOf(customer)).toEqual({ [sale.id]: "121.00" });
    expect(await checkedBalance(customer)).toBe("121.00");
  });

  it("a cash invoice of an A customer works the same", async () => {
    const before = await viewBalance(vatRegistered);
    const sale = await invoice(vatRegistered, "10.00", { paymentTerm: "cash" });
    expect(sale.letter).toBe("A");
    expect(await cashReceiptsOf(sale.id)).toHaveLength(1);
    expect(await viewBalance(vatRegistered)).toBe(before);
  });
});

describe("statement", () => {
  it("running balance, period opening balance and the reversal of a voided receipt", async () => {
    const customer = await newCustomer();
    const today = businessDate();
    const tenDaysAgo = businessDateDaysAgo(10);
    const fiveDaysAgo = businessDateDaysAgo(5);
    // A payment on account dated 10 days ago, then an invoice today.
    const advance = await createReceipt(
      db,
      { customerId: customer, date: tenDaysAgo, payments: [{ method: "cash", amount: "500" }] },
      actor,
    );
    const late = await createReceipt(
      db,
      { customerId: customer, date: fiveDaysAgo, payments: [{ method: "transfer", amount: "100" }] },
      actor,
    );
    const inv = await invoice(customer, "1000.00"); // +1210 today
    await voidReceipt(db, late.id, actor, "Transferencia no acreditada"); // +100 today

    const all = await getAccountStatement(db, customer);
    expect(all.openingBalance).toBe("0.00");
    expect(all.entries.map((e) => [e.date, e.kind, e.documentId, e.debit, e.credit, e.balance])).toEqual([
      [tenDaysAgo, "receipt", advance.id, "0.00", "500.00", "-500.00"],
      [fiveDaysAgo, "receipt", late.id, "0.00", "100.00", "-600.00"],
      [today, "invoice", inv.id, "1210.00", "0.00", "610.00"],
      [today, "receipt_void", late.id, "100.00", "0.00", "710.00"],
    ]);
    expect(all.entries[2]!.label).toMatch(/^Factura B \d{4}-\d{8}$/);
    expect(all.entries[1]!.documentStatus).toBe("voided");
    expect(all).toMatchObject({ totalDebit: "1310.00", totalCredit: "600.00", closingBalance: "710.00" });

    const period = await getAccountStatement(db, customer, { dateFrom: addDaysToIsoDate(tenDaysAgo, 1) });
    expect(period.openingBalance).toBe("-500.00");
    expect(period.entries.map((e) => e.balance)).toEqual(["-600.00", "610.00", "710.00"]);
    expect(period.closingBalance).toBe("710.00");

    const window = await getAccountStatement(db, customer, { dateFrom: tenDaysAgo, dateTo: fiveDaysAgo });
    expect(window.entries.map((e) => e.balance)).toEqual(["-500.00", "-600.00"]);
    expect(window.closingBalance).toBe("-600.00");

    await expectCode(getAccountStatement(db, customer, { dateFrom: "2026-02-30" }), "invalid_date_filter");
    await expectCode(getAccountStatement(db, 999_999), "customer_not_found");
    await checkedBalance(customer);
  });
});
