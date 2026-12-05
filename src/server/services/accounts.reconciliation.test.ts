import { and, asc, eq, isNull, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { businessDate } from "@/domain/dates";
import { DomainError, type DomainErrorCode, isDomainError } from "@/domain/errors";
import { type Decimal, ZERO, sum, toDecimal, toMoneyString } from "@/domain/money";
import { applicableReceiptBalance } from "@/domain/payments";
import { createInMemoryMockStore, createMockAuthorizer } from "@/server/arca/mock";
import {
  accountBalances,
  accountMovements,
  articles,
  auditLog,
  customers,
  documentItems,
  documents,
  users,
} from "@/server/db/schema";
import { createTestDb, type TestDb } from "@/server/db/testing";
import type { Db } from "@/server/db/types";

import { seedMasterData } from "../../../scripts/seed/master";

import {
  accountPositionsOf,
  getAccountStatement,
  getCustomerAccountSummary,
  getReceipt,
  listOpenInvoices,
  listReceipts,
} from "./accounts";
import {
  applyReceiptBalance,
  createReceipt,
  customerPosition,
  issueCreditNote,
  issueInvoice,
  openInvoiceAmounts,
  voidReceipt,
} from "./documents";

// Review findings on T16 (DECISIONES 74–76): customer credit vs. undocumented debt, receipt
// dates and statement order, amount bounds, idempotency, paging, and a property test over
// random sequences of account operations.

let testDb: TestDb;
let db: Db;
let actor: { userId: number };
let article: number;

const store = createInMemoryMockStore();
const arca = createMockAuthorizer({ store });

async function rejection(promise: Promise<unknown>): Promise<DomainError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof DomainError) return error;
    throw error;
  }
  throw new Error("Expected a DomainError, but the call succeeded");
}

async function expectCode(promise: Promise<unknown>, code: DomainErrorCode): Promise<DomainError> {
  const error = await rejection(promise);
  expect(error.code).toBe(code);
  return error;
}

function addDays(date: string, days: number): string {
  const [year, month, day] = date.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10);
}

let customerCount = 0;
async function newCustomer(): Promise<number> {
  customerCount += 1;
  const [row] = await db
    .insert(customers)
    .values({ legalName: `Cliente conciliación ${customerCount}`, vatCondition: "final_consumer" })
    .returning({ id: customers.id });
  return row!.id;
}

/** Net `net` at 21 % VAT. */
async function invoice(customerId: number, net: string, paymentTerm: "cash" | "account" = "account") {
  const result = await issueInvoice(
    db,
    arca,
    { customerId, items: [{ articleId: article, quantity: "1", unitPrice: net }], paymentTerm },
    actor,
  );
  expect(result.status).toBe("authorized");
  return result;
}

/** An imported opening balance or an adjustment: a movement without document. */
async function openingBalance(customerId: number, amount: string): Promise<void> {
  await db.insert(accountMovements).values({ customerId, amount, documentId: null });
}

async function viewBalance(customerId: number): Promise<string> {
  const [row] = await db
    .select({ balance: accountBalances.balance })
    .from(accountBalances)
    .where(eq(accountBalances.customerId, customerId));
  return row!.balance;
}

/**
 * Every invariant of the account position, from independent computations:
 * - balance (view) = Σ movements = closing balance of the full statement;
 * - balance = openTotal − customerCredit + undocumentedDebt, both ≥ 0, never both > 0;
 * - Σ signed open amounts − Σ receipt remainders + Σ movements without document = balance
 *   (what the formulas split is really what the movements say);
 * - no receipt remainder is negative.
 */
async function checkInvariants(customerId: number): Promise<void> {
  const movements = await db
    .select({ amount: accountMovements.amount, documentId: accountMovements.documentId })
    .from(accountMovements)
    .where(eq(accountMovements.customerId, customerId));
  const fromMovements = sum(movements.map((row) => row.amount));
  const balance = toDecimal(await viewBalance(customerId));
  expect(balance.equals(fromMovements)).toBe(true);
  const statement = await getAccountStatement(db, customerId, { maxEntries: 100_000 });
  expect(toDecimal(statement.closingBalance).equals(balance)).toBe(true);

  const summary = (await getCustomerAccountSummary(db, customerId))!;
  const credit = toDecimal(summary.customerCredit);
  const debt = toDecimal(summary.undocumentedDebt);
  expect(credit.isNegative()).toBe(false);
  expect(debt.isNegative()).toBe(false);
  expect(credit.isZero() || debt.isZero()).toBe(true);
  expect(toDecimal(summary.openTotal).minus(credit).plus(debt).equals(balance)).toBe(true);
  expect(toDecimal(summary.balance).equals(balance)).toBe(true);

  const signedOpen = sum((await openInvoiceAmounts(db, customerId)).map((row) => row.open));
  const receipts = await listReceipts(db, { customerId, limit: 200 });
  let remainders: Decimal = ZERO;
  for (const receipt of receipts) {
    expect(toDecimal(receipt.unapplied).isNegative()).toBe(false);
    remainders = remainders.plus(receipt.unapplied);
  }
  const withoutDocument = sum(movements.filter((row) => row.documentId === null).map((row) => row.amount));
  expect(signedOpen.minus(remainders).plus(withoutDocument).equals(balance)).toBe(true);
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
}, 120_000);

afterAll(async () => {
  await testDb?.close();
});

describe("customer credit vs. undocumented debt (S1, S2, S5)", () => {
  it("S2: a receipt that cancelled an opening balance cannot also pay a later invoice", async () => {
    const customer = await newCustomer();
    await openingBalance(customer, "10000.00");
    let summary = (await getCustomerAccountSummary(db, customer))!;
    expect(summary).toMatchObject({ balance: "10000.00", openTotal: "0.00", customerCredit: "0.00", undocumentedDebt: "10000.00" });

    const receipt = await createReceipt(db, { customerId: customer, payments: [{ method: "cash", amount: "10000" }] }, actor);
    expect(receipt.unapplied).toBe("10000.00");
    summary = (await getCustomerAccountSummary(db, customer))!;
    expect(summary).toMatchObject({ balance: "0.00", customerCredit: "0.00", undocumentedDebt: "0.00" });

    const later = await invoice(customer, "1000.00"); // 1210
    summary = (await getCustomerAccountSummary(db, customer))!;
    expect(summary).toMatchObject({ balance: "1210.00", openTotal: "1210.00", customerCredit: "0.00", undocumentedDebt: "0.00" });

    const error = await expectCode(
      applyReceiptBalance(db, { receiptId: receipt.id, applications: [{ documentId: later.id, amount: "1210.00" }] }, actor),
      "receipt_credit_already_used",
    );
    expect(error.params).toMatchObject({ available: "$\u00a00,00" });
    // The invoice is still open for its whole total and the receipt page offers nothing.
    expect((await listOpenInvoices(db, customer)).map((row) => row.open)).toEqual(["1210.00"]);
    const detail = (await getReceipt(db, receipt.id))!;
    expect(detail).toMatchObject({ unapplied: "10000.00", available: "0.00" });
    await checkInvariants(customer);
  });

  it("S2 variant: part of the remainder is credit, only that part applies", async () => {
    const customer = await newCustomer();
    await openingBalance(customer, "1000.00");
    const receipt = await createReceipt(db, { customerId: customer, payments: [{ method: "cash", amount: "1300" }] }, actor);
    const later = await invoice(customer, "1000.00"); // 1210, credit 300
    expect((await getReceipt(db, receipt.id))!.available).toBe("300.00");
    await expectCode(
      applyReceiptBalance(db, { receiptId: receipt.id, applications: [{ documentId: later.id, amount: "300.01" }] }, actor),
      "receipt_credit_already_used",
    );
    await applyReceiptBalance(db, { receiptId: receipt.id, applications: [{ documentId: later.id, amount: "300" }] }, actor);
    expect((await getCustomerAccountSummary(db, customer))!).toMatchObject({ openTotal: "910.00", customerCredit: "0.00", balance: "910.00" });
    await checkInvariants(customer);
  });

  it("a new receipt applies its own money to the invoices it names; the rest pays undocumented debt first", async () => {
    const customer = await newCustomer();
    await openingBalance(customer, "10000.00");
    const inv = await invoice(customer, "1000.00"); // 1210
    const receipt = await createReceipt(
      db,
      { customerId: customer, payments: [{ method: "cash", amount: "5000" }], applications: [{ documentId: inv.id, amount: "1210" }] },
      actor,
    );
    expect(receipt).toMatchObject({ applied: "1210.00", unapplied: "3790.00" });
    expect((await getCustomerAccountSummary(db, customer))!).toMatchObject({
      balance: "6210.00",
      openTotal: "0.00",
      customerCredit: "0.00",
      undocumentedDebt: "6210.00",
    });
    expect((await getReceipt(db, receipt.id))!.available).toBe("0.00");
    await checkInvariants(customer);
  });

  it("S1: a credit note on a paid invoice is customer credit, shown and discounted from what is due", async () => {
    const customer = await newCustomer();
    const paid = await invoice(customer, "1000.00"); // 1210
    const receipt = await createReceipt(
      db,
      { customerId: customer, payments: [{ method: "cash", amount: "1210" }], applications: [{ documentId: paid.id, amount: "1210" }] },
      actor,
    );
    await issueCreditNote(db, arca, { invoiceId: paid.id }, actor);
    let summary = (await getCustomerAccountSummary(db, customer))!;
    expect(summary).toMatchObject({ balance: "-1210.00", openTotal: "0.00", customerCredit: "1210.00", undocumentedDebt: "0.00" });
    expect(summary.position.amountDue).toBe("0.00");

    const later = await invoice(customer, "500.00"); // 605
    summary = (await getCustomerAccountSummary(db, customer))!;
    expect(summary).toMatchObject({ balance: "-605.00", openTotal: "605.00", customerCredit: "1210.00", openCount: 1 });
    // What the counter has to collect already discounts the credit.
    expect(summary.position.amountDue).toBe("0.00");
    // The credit is not a receipt remainder: the fully applied receipt cannot carry it (no
    // credit-application document yet, DECISIONES 74 follow-up).
    await expectCode(
      applyReceiptBalance(db, { receiptId: receipt.id, applications: [{ documentId: later.id, amount: "1" }] }, actor),
      "applications_exceed_receipt",
    );
    // A receipt with a remainder can apply up to that remainder (the credit covers it).
    const advance = await createReceipt(db, { customerId: customer, payments: [{ method: "transfer", amount: "100" }] }, actor);
    expect((await getReceipt(db, advance.id))!.available).toBe("100.00");
    await applyReceiptBalance(db, { receiptId: advance.id, applications: [{ documentId: later.id, amount: "100" }] }, actor);
    expect((await listOpenInvoices(db, customer)).map((row) => row.open)).toEqual(["505.00"]);
    // The list of customers shows the same split.
    const positions = await accountPositionsOf(db, [{ id: customer, balance: await viewBalance(customer) }]);
    expect(positions.get(customer)).toMatchObject({ openTotal: "505.00", customerCredit: "1210.00", undocumentedDebt: "0.00" });
    await checkInvariants(customer);
  });

  it("S5: a cash invoice fully credited, its receipt voided, voided twice", async () => {
    const customer = await newCustomer();
    const sale = await invoice(customer, "100.00", "cash"); // 121, paid at the sale
    await issueCreditNote(db, arca, { invoiceId: sale.id }, actor);
    expect((await getCustomerAccountSummary(db, customer))!).toMatchObject({
      balance: "-121.00",
      openTotal: "0.00",
      customerCredit: "121.00",
    });
    const [cashReceipt] = await listReceipts(db, { customerId: customer });
    await voidReceipt(db, cashReceipt!.id, actor, "Devolución en efectivo");
    expect((await getCustomerAccountSummary(db, customer))!).toMatchObject({ balance: "0.00", customerCredit: "0.00" });
    await expectCode(voidReceipt(db, cashReceipt!.id, actor, "otra vez"), "receipt_voided");
    await expectCode(
      applyReceiptBalance(db, { receiptId: cashReceipt!.id, applications: [{ documentId: sale.id, amount: "1" }] }, actor),
      "receipt_voided",
    );
    // A voided receipt shows nothing left to apply.
    expect((await getReceipt(db, cashReceipt!.id))!).toMatchObject({ status: "voided", unapplied: "0.00", available: "0.00" });
    await checkInvariants(customer);
  });
});

describe("dates and statement order (S7)", () => {
  it("receipts from today − 30 to today only", async () => {
    const customer = await newCustomer();
    const today = businessDate();
    const pay = (date: string) =>
      createReceipt(db, { customerId: customer, date, payments: [{ method: "cash", amount: "1" }] }, actor);
    await expectCode(pay(addDays(today, 1)), "receipt_date_out_of_range");
    await expectCode(pay(addDays(today, 20)), "receipt_date_out_of_range");
    await expectCode(pay(addDays(today, -31)), "receipt_date_out_of_range");
    await expectCode(pay("2026-13-01"), "invalid_date");
    await pay(addDays(today, -30));
    await pay(today);
    expect(await listReceipts(db, { customerId: customer })).toHaveLength(2);
  });

  it("a reversal is dated today, after the receipt; statements up to today reconcile with the balance", async () => {
    const customer = await newCustomer();
    const today = businessDate();
    const inv = await invoice(customer, "100.00"); // 121 today
    const backdated = await createReceipt(
      db,
      {
        customerId: customer,
        date: addDays(today, -10),
        payments: [{ method: "cash", amount: "121" }],
        applications: [{ documentId: inv.id, amount: "121" }],
      },
      actor,
    );
    const sameDay = await createReceipt(db, { customerId: customer, payments: [{ method: "transfer", amount: "50" }] }, actor);
    await voidReceipt(db, backdated.id, actor, "Cheque rechazado");
    await voidReceipt(db, sameDay.id, actor, "Cargado dos veces");

    const upToToday = await getAccountStatement(db, customer, { dateTo: today });
    expect(upToToday.closingBalance).toBe(await viewBalance(customer));
    expect(upToToday.closingBalance).toBe("121.00");
    const lines = upToToday.entries.map((entry) => [entry.date, entry.kind, entry.documentId]);
    expect(lines).toEqual([
      [addDays(today, -10), "receipt", backdated.id],
      [today, "invoice", inv.id],
      [today, "receipt", sameDay.id],
      [today, "receipt_void", backdated.id],
      [today, "receipt_void", sameDay.id],
    ]);
    // Every reversal comes after the receipt it reverses, and never on an earlier date.
    for (const [index, entry] of upToToday.entries.entries()) {
      if (entry.kind !== "receipt_void") continue;
      const original = upToToday.entries.findIndex((line) => line.kind === "receipt" && line.documentId === entry.documentId);
      expect(original).toBeGreaterThanOrEqual(0);
      expect(original).toBeLessThan(index);
      expect(entry.date >= upToToday.entries[original]!.date).toBe(true);
    }
    // Any period ending today closes at the balance card.
    for (const days of [0, 5, 10, 11, 90]) {
      const period = await getAccountStatement(db, customer, { dateFrom: addDays(today, -days), dateTo: today });
      expect(period.closingBalance).toBe("121.00");
    }
  });

  it("rejects inverted ranges", async () => {
    const customer = await newCustomer();
    await expectCode(
      getAccountStatement(db, customer, { dateFrom: "2026-11-20", dateTo: "2026-11-10" }),
      "invalid_date_range",
    );
    expect((await getAccountStatement(db, customer, { dateFrom: "2026-11-10", dateTo: "2026-11-10" })).entries).toEqual([]);
  });

  it("caps the lines: keeps the most recent, the opening balance sums the rest", async () => {
    const customer = await newCustomer();
    for (let index = 1; index <= 7; index += 1) await openingBalance(customer, `${index}.00`); // 28 in all
    const capped = await getAccountStatement(db, customer, { maxEntries: 3 });
    expect(capped.truncated).toBe(true);
    expect(capped.entries.map((entry) => entry.debit)).toEqual(["5.00", "6.00", "7.00"]);
    expect(capped).toMatchObject({ openingBalance: "10.00", totalDebit: "18.00", closingBalance: "28.00" });
    const full = await getAccountStatement(db, customer);
    expect(full.truncated).toBe(false);
    expect(full).toMatchObject({ openingBalance: "0.00", closingBalance: "28.00" });
  });
});

describe("amount bounds and idempotency", () => {
  it("rejects amounts above the limit before writing anything", async () => {
    const customer = await newCustomer();
    await expectCode(
      createReceipt(db, { customerId: customer, payments: [{ method: "cash", amount: "99999999999999.99" }] }, actor),
      "payment_amount_too_large",
    );
    await expectCode(
      createReceipt(
        db,
        { customerId: customer, payments: [{ method: "cash", amount: "9999999999.99" }, { method: "card", amount: "1" }] },
        actor,
      ),
      "receipt_total_too_large",
    );
    expect(await listReceipts(db, { customerId: customer })).toEqual([]);
    expect(await viewBalance(customer)).toBe("0.00");
  });

  it("a double submit with the same clientRequestId returns the first receipt", async () => {
    const customer = await newCustomer();
    const inv = await invoice(customer, "100.00");
    const input = {
      customerId: customer,
      payments: [{ method: "cash" as const, amount: "121" }],
      applications: [{ documentId: inv.id, amount: "121" }],
      clientRequestId: "cobro-form-0001",
    };
    const first = await createReceipt(db, input, actor);
    expect(first.reused).toBeUndefined();
    const second = await createReceipt(db, input, actor);
    expect(second).toMatchObject({ id: first.id, reused: true, total: "121.00", applied: "121.00", unapplied: "0.00" });
    const [both1, both2] = await Promise.all([createReceipt(db, input, actor), createReceipt(db, input, actor)]);
    expect([both1.id, both2.id]).toEqual([first.id, first.id]);
    expect(await listReceipts(db, { customerId: customer })).toHaveLength(1);
    expect(await viewBalance(customer)).toBe("0.00");
    const [audit] = await db
      .select({ data: auditLog.data })
      .from(auditLog)
      .where(and(eq(auditLog.entity, "documents"), eq(auditLog.entityId, first.id), eq(auditLog.action, "create")));
    expect(audit!.data).toMatchObject({ clientRequestId: "cobro-form-0001" });

    // Another key, or the first receipt voided: a new receipt.
    const other = await createReceipt(db, { ...input, applications: [], clientRequestId: "cobro-form-0002" }, actor);
    expect(other.id).not.toBe(first.id);
    await voidReceipt(db, first.id, actor, "Prueba");
    const again = await createReceipt(db, input, actor);
    expect(again.id).not.toBe(first.id);
    // Another customer with the same key is another receipt.
    const stranger = await newCustomer();
    const theirs = await createReceipt(db, { ...input, customerId: stranger, applications: [] }, actor);
    expect(theirs.id).not.toBe(again.id);
  });
});

// ---------------------------------------------------------------------------------------------
// Property test: random sequences of account operations.
// ---------------------------------------------------------------------------------------------

/** Small deterministic PRNG (mulberry32), so a failure can be replayed with its seed. */
function prng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/** Domain errors a random step may legitimately hit (nothing left to credit, and so on). */
const EXPECTED_CODES: readonly DomainErrorCode[] = [
  "nothing_left_to_convert",
  "conversion_quantity_exceeded",
  "receipt_voided",
];

describe("property: random sequences keep the account consistent", () => {
  for (const seed of [11, 2026, 90210]) {
    it(`seed ${seed}`, async () => {
      const random = prng(seed);
      const pick = <T,>(items: readonly T[]): T => items[Math.floor(random() * items.length)]!;
      const cents = (max: number) => toMoneyString(toDecimal(String(Math.floor(random() * max * 100) + 1)).div(100));
      const accounts = [await newCustomer(), await newCustomer()];
      const stats = { applied: 0, rejectedOverCredit: 0, steps: 0 };

      for (let step = 0; step < 110; step += 1) {
        const customer = pick(accounts);
        const op = Math.floor(random() * 9);
        try {
          if (op === 0 || op === 1) {
            await invoice(customer, cents(400), op === 1 ? "cash" : "account");
          } else if (op === 2 || op === 3) {
            // A receipt with 1–2 means of payment, applied to some open invoices (maybe with extra).
            const open = (await listOpenInvoices(db, customer)).filter(() => random() < 0.6);
            const applications = open.map((row) => ({
              documentId: row.id,
              amount: toMoneyString(toDecimal(row.open).times(random()).toDecimalPlaces(2, 1).plus("0.01")),
            }));
            const applied = sum(applications.map((line) => line.amount));
            const total = applied.plus(random() < 0.6 ? cents(500) : "0");
            if (total.isZero()) continue;
            const half = total.div(2).toDecimalPlaces(2, 1);
            const payments =
              random() < 0.5 || half.isZero()
                ? [{ method: "cash" as const, amount: toMoneyString(total) }]
                : [
                    { method: "cash" as const, amount: toMoneyString(half) },
                    { method: "transfer" as const, amount: toMoneyString(total.minus(half)) },
                  ];
            const created = await createReceipt(db, { customerId: customer, payments, applications }, actor);
            expect(toDecimal(created.applied).lessThanOrEqualTo(created.total)).toBe(true);
          } else if (op === 4 || op === 5) {
            // A later application: sometimes within what is applicable, sometimes beyond it.
            const receipts = (await listReceipts(db, { customerId: customer, limit: 200 })).filter(
              (row) => row.status !== "voided" && toDecimal(row.unapplied).isPositive() && !toDecimal(row.unapplied).isZero(),
            );
            const open = await listOpenInvoices(db, customer);
            if (receipts.length === 0 || open.length === 0) continue;
            const receipt = pick(receipts);
            const target = pick(open);
            const position = await customerPosition(db, customer);
            const applicable = toDecimal(applicableReceiptBalance(receipt.unapplied, position.customerCredit));
            const ceiling = applicable.lessThan(target.open) ? applicable : toDecimal(target.open);
            const overshoot = random() < 0.35;
            const amount = overshoot ? applicable.plus("0.01") : ceiling;
            if (!amount.isPositive() || amount.isZero()) continue;
            try {
              await applyReceiptBalance(
                db,
                { receiptId: receipt.id, applications: [{ documentId: target.id, amount: toMoneyString(amount) }] },
                actor,
              );
              // Accepted: never beyond the receipt's remainder nor the customer's credit.
              expect(amount.lessThanOrEqualTo(applicable)).toBe(true);
              stats.applied += 1;
            } catch (error) {
              if (!isDomainError(error)) throw error;
              if (overshoot && amount.greaterThan(applicable)) {
                expect(["receipt_credit_already_used", "applications_exceed_receipt", "application_exceeds_open_amount"]).toContain(
                  error.code,
                );
                stats.rejectedOverCredit += 1;
              } else {
                throw error;
              }
            }
          } else if (op === 6) {
            // A full or partial credit note on an authorized invoice.
            const invoices = await db
              .select({ id: documents.id })
              .from(documents)
              .where(and(eq(documents.customerId, customer), eq(documents.type, "invoice"), eq(documents.status, "authorized")));
            if (invoices.length === 0) continue;
            const target = pick(invoices);
            if (random() < 0.5) {
              await issueCreditNote(db, arca, { invoiceId: target.id }, actor);
            } else {
              const [item] = await db.select({ id: documentItems.id }).from(documentItems).where(eq(documentItems.documentId, target.id));
              await issueCreditNote(db, arca, { invoiceId: target.id, selection: [{ originItemId: item!.id, quantity: "0.3" }] }, actor);
            }
          } else if (op === 7) {
            const receipts = (await listReceipts(db, { customerId: customer, limit: 200 })).filter((row) => row.status !== "voided");
            if (receipts.length === 0) continue;
            await voidReceipt(db, pick(receipts).id, actor, "Prueba aleatoria");
          } else if (random() < 0.5) {
            // Imported opening balance (debt) or an adjustment in the customer's favour.
            await openingBalance(customer, random() < 0.75 ? cents(300) : toMoneyString(toDecimal(cents(200)).negated()));
          } else {
            continue;
          }
          stats.steps += 1;
        } catch (error) {
          if (!isDomainError(error) || !EXPECTED_CODES.includes(error.code)) throw error;
        }
        for (const account of accounts) await checkInvariants(account);
      }
      // The sequence really exercised later applications, accepted and rejected.
      expect(stats.steps).toBeGreaterThan(50);
      expect(stats.applied).toBeGreaterThan(0);
      expect(stats.rejectedOverCredit).toBeGreaterThan(0);
      // Movements without document really took part.
      const [withoutDocument] = await db
        .select({ count: sql<number>`count(*)::int` })
        .from(accountMovements)
        .where(and(isNull(accountMovements.documentId), sql`${accountMovements.customerId} in (${sql.join(accounts.map((id) => sql`${id}`), sql`, `)})`));
      expect(withoutDocument!.count).toBeGreaterThan(0);
    }, 600_000);
  }
});
