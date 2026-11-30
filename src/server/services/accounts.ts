import { and, desc, eq, gte, inArray, lte, ne, sql } from "drizzle-orm";

import { BUSINESS_TIME_ZONE, businessDate, isIsoDate, isoDateDiffInDays } from "@/domain/dates";
import { DomainError } from "@/domain/errors";
import { ZERO, sum, toDecimal, toMoneyString } from "@/domain/money";
import {
  type AccountPosition,
  accountPosition,
  applicableAmount,
  applicableReceiptBalance,
} from "@/domain/payments";
import type {
  CustomerDocType,
  DocumentLetter,
  DocumentStatus,
  DocumentType,
  PaymentMethod,
  VatCondition,
} from "@/domain/types";
import {
  accountBalances,
  accountMovements,
  auditLog,
  customers,
  documents,
  paymentApplications,
  payments,
  users,
} from "@/server/db/schema";
import type { Db } from "@/server/db/types";

import {
  type InvoiceOpenAmount,
  appliedByReceiptSql,
  customerPosition,
  documentLabel,
  openInvoiceAmounts,
  openTotalsByCustomer,
} from "./documents";

// Current account reads (T16): statement with running balance, open invoices, summary, receipts.
// Balances come from `account_movements` (the `account_balances` view, or a window sum over the
// movements); what an invoice still owes is computed from credit notes and applications, never
// stored. Writes live in ./documents/receipts.ts. Rules in docs/DECISIONES.md (T16 entries).

// ---------------------------------------------------------------------------------------------
// Statement.
// ---------------------------------------------------------------------------------------------

/**
 * What a statement line is: an invoice (debit), a credit note or a receipt (credit), the
 * reversal of a voided receipt (debit), or a movement without document (opening balance,
 * adjustment).
 */
export type StatementEntryKind = "invoice" | "credit_note" | "receipt" | "receipt_void" | "other";

export interface StatementEntry {
  movementId: number;
  /** `YYYY-MM-DD`: the document's date; the day it happened for a reversal or a movement without document. */
  date: string;
  kind: StatementEntryKind;
  documentId: number | null;
  documentType: DocumentType | null;
  letter: DocumentLetter | null;
  pointOfSale: number | null;
  number: number | null;
  /** Status of the document now (a voided receipt shows both lines, as voided). */
  documentStatus: DocumentStatus | null;
  /** "Factura B 0003-00000123"; null without document. */
  label: string | null;
  /** Positive amounts (the customer owes more), "0.00" otherwise. */
  debit: string;
  /** Positive amounts (payments, credit notes), "0.00" otherwise. */
  credit: string;
  /** Running balance after this line (positive = the customer owes). */
  balance: string;
}

export interface AccountStatement {
  customerId: number;
  dateFrom: string | null;
  dateTo: string | null;
  /**
   * Balance before the first line shown: before `dateFrom`, or before the oldest line kept when
   * the period had more than `maxEntries` lines (`truncated`). 0 otherwise.
   */
  openingBalance: string;
  entries: StatementEntry[];
  /** The period had more lines than `maxEntries`: only the most recent ones are in `entries`. */
  truncated: boolean;
  totalDebit: string;
  totalCredit: string;
  /** Balance after the last line of the period. */
  closingBalance: string;
}

export interface StatementFilters {
  dateFrom?: string | null;
  dateTo?: string | null;
  /** At most this many lines (the most recent ones); default `STATEMENT_MAX_ENTRIES`. */
  maxEntries?: number;
}

/** Lines of a statement on screen, and the default of `getAccountStatement`. */
export const STATEMENT_MAX_ENTRIES = 500;
/** Lines of the statement PDF, even for a period without limits ("ver todo"). */
export const STATEMENT_PDF_MAX_ENTRIES = 2000;
/** The statement screen shows the last 90 days unless asked for a period or for everything. */
export const STATEMENT_DEFAULT_DAYS = 90;

function dateFilter(value: string | null | undefined): string | null {
  const text = value?.trim() ?? "";
  if (text === "") return null;
  if (!isIsoDate(text)) throw new DomainError("invalid_date_filter");
  return text;
}

/**
 * Valid period filters. Throws `invalid_date_filter` (not an existing day) and
 * `invalid_date_range` (desde after hasta).
 */
export function periodFilters(filters: { dateFrom?: string | null; dateTo?: string | null }): {
  dateFrom: string | null;
  dateTo: string | null;
} {
  const dateFrom = dateFilter(filters.dateFrom);
  const dateTo = dateFilter(filters.dateTo);
  if (dateFrom !== null && dateTo !== null && dateFrom > dateTo) {
    throw new DomainError("invalid_date_range");
  }
  return { dateFrom, dateTo };
}

/**
 * Movements of a customer's current account in a period, oldest first, with debit / credit and
 * the running balance (an SQL window over ALL the movements, so the first line of a period
 * already carries the balance brought forward). Lines are ordered by (date, written at, id): a
 * reversal is written after its receipt and dated today, never before the receipt's date, so it
 * always comes after the line it reverses. `openingBalance` is the balance before the first
 * line shown. At most `maxEntries` lines (the most recent; `truncated`). Throws
 * `invalid_date_filter`, `invalid_date_range`, `customer_not_found`.
 */
export async function getAccountStatement(
  db: Db,
  customerId: number,
  filters: StatementFilters = {},
): Promise<AccountStatement> {
  const { dateFrom, dateTo } = periodFilters(filters);
  const maxEntries = Math.max(1, Math.trunc(filters.maxEntries ?? STATEMENT_MAX_ENTRIES) || 1);
  const [customer] = await db
    .select({ id: customers.id })
    .from(customers)
    .where(eq(customers.id, customerId));
  if (customer === undefined) throw new DomainError("customer_not_found");

  const happenedOn = sql`(${accountMovements.createdAt} at time zone ${BUSINESS_TIME_ZONE})::date`;
  const isReversal = sql`(${documents.type} = 'receipt' and ${accountMovements.amount} > 0)`;
  const lines = db.$with("lines").as(
    db
      .select({
        movementId: sql<number>`${accountMovements.id}`.as("movement_id"),
        amount: sql<string>`${accountMovements.amount}`.as("amount"),
        writtenAt: sql<Date>`${accountMovements.createdAt}`.as("written_at"),
        date: sql<string>`(case
          when ${documents.id} is null then ${happenedOn}
          when ${isReversal} then greatest(${happenedOn}, ${documents.date})
          else ${documents.date} end)::text`.as("line_date"),
        isReversal: sql<boolean>`coalesce(${isReversal}, false)`.as("is_reversal"),
        documentId: sql<number | null>`${documents.id}`.as("document_id"),
        documentType: sql<DocumentType | null>`${documents.type}`.as("document_type"),
        letter: sql<DocumentLetter | null>`${documents.letter}`.as("letter"),
        pointOfSale: sql<number | null>`${documents.pointOfSale}`.as("point_of_sale"),
        number: sql<number | null>`${documents.number}`.as("number"),
        documentStatus: sql<DocumentStatus | null>`${documents.status}`.as("document_status"),
      })
      .from(accountMovements)
      .leftJoin(documents, eq(documents.id, accountMovements.documentId))
      .where(eq(accountMovements.customerId, customerId)),
  );
  const running = db.$with("running").as(
    db
      .with(lines)
      .select({
        movementId: lines.movementId,
        amount: lines.amount,
        writtenAt: lines.writtenAt,
        date: lines.date,
        isReversal: lines.isReversal,
        documentId: lines.documentId,
        documentType: lines.documentType,
        letter: lines.letter,
        pointOfSale: lines.pointOfSale,
        number: lines.number,
        documentStatus: lines.documentStatus,
        balance: sql<string>`(sum(${lines.amount}) over (order by ${lines.date}, ${lines.writtenAt}, ${lines.movementId}))::numeric(18, 2)::text`.as(
          "running_balance",
        ),
      })
      .from(lines),
  );
  // Newest first with one extra row to know whether the period has more than `maxEntries`.
  const newestFirst = await db
    .with(lines, running)
    .select()
    .from(running)
    .where(
      and(
        dateFrom === null ? undefined : gte(running.date, dateFrom),
        dateTo === null ? undefined : lte(running.date, dateTo),
      ),
    )
    .orderBy(desc(running.date), desc(running.writtenAt), desc(running.movementId))
    .limit(maxEntries + 1);
  const truncated = newestFirst.length > maxEntries;
  const rows = newestFirst.slice(0, maxEntries).reverse();

  let openingBalance = "0.00";
  const first = rows[0];
  if (first !== undefined) {
    // Balance before the first line shown (the window already sums everything before it).
    openingBalance = toMoneyString(toDecimal(first.balance).minus(String(first.amount)));
  } else if (dateFrom !== null) {
    const [opening] = await db
      .with(lines)
      .select({ total: sql<string>`coalesce(sum(${lines.amount}), 0)::numeric(18, 2)::text` })
      .from(lines)
      .where(sql`${lines.date} < ${dateFrom}`);
    openingBalance = opening?.total ?? "0.00";
  }

  const entries: StatementEntry[] = rows.map((row) => {
    const amount = toDecimal(String(row.amount));
    const kind: StatementEntryKind =
      row.documentType === null
        ? "other"
        : row.isReversal
          ? "receipt_void"
          : row.documentType === "invoice" || row.documentType === "credit_note" || row.documentType === "receipt"
            ? row.documentType
            : "other";
    return {
      movementId: Number(row.movementId),
      date: row.date,
      kind,
      documentId: row.documentId === null ? null : Number(row.documentId),
      documentType: row.documentType,
      letter: row.letter,
      pointOfSale: row.pointOfSale,
      number: row.number,
      documentStatus: row.documentStatus,
      label:
        row.documentType === null || row.letter === null || row.pointOfSale === null
          ? null
          : documentLabel({
              type: row.documentType,
              letter: row.letter,
              pointOfSale: row.pointOfSale,
              number: row.number,
            }),
      debit: toMoneyString(amount.isPositive() ? amount : ZERO),
      credit: toMoneyString(amount.isNegative() ? amount.negated() : ZERO),
      balance: row.balance,
    };
  });
  const totalDebit = toMoneyString(sum(entries.map((entry) => entry.debit)));
  const totalCredit = toMoneyString(sum(entries.map((entry) => entry.credit)));
  return {
    customerId,
    dateFrom,
    dateTo,
    openingBalance,
    entries,
    truncated,
    totalDebit,
    totalCredit,
    closingBalance: toMoneyString(toDecimal(openingBalance).plus(totalDebit).minus(totalCredit)),
  };
}

// ---------------------------------------------------------------------------------------------
// Open invoices and summary.
// ---------------------------------------------------------------------------------------------

export interface OpenInvoice extends InvoiceOpenAmount {
  /** "Factura B 0003-00000123". */
  label: string;
  /** Days since the invoice date (business date in Argentina). */
  ageDays: number;
}

/**
 * Authorized invoices of a customer that still owe something (open amount > 0), oldest first,
 * with total, credited (authorized credit notes), applied (receipts not voided), open and age.
 */
export async function listOpenInvoices(
  db: Db,
  customerId: number,
  options: { today?: string } = {},
): Promise<OpenInvoice[]> {
  const today = options.today ?? businessDate();
  const rows = await openInvoiceAmounts(db, customerId);
  return rows
    .filter((row) => toDecimal(row.open).isPositive() && !toDecimal(row.open).isZero())
    .map((row) => ({
      ...row,
      label: documentLabel({ type: "invoice", ...row }),
      ageDays: isoDateDiffInDays(row.date, today),
    }));
}

export interface CustomerAccountSummary {
  customerId: number;
  legalName: string;
  docType: CustomerDocType | null;
  docNumber: string | null;
  vatCondition: VatCondition;
  phone: string | null;
  active: boolean;
  /**
   * How the balance splits (`accountPosition`, DECISIONES 74): `balance` (the
   * `account_balances` view, positive = the customer owes), `openTotal` (what the open invoices
   * still owe), `customerCredit` ("saldo a favor", not yet set against an invoice),
   * `undocumentedDebt` ("deuda sin comprobante": opening balances, adjustments) and `amountDue`.
   */
  position: AccountPosition;
  balance: string;
  openTotal: string;
  customerCredit: string;
  undocumentedDebt: string;
  openCount: number;
  oldestOpenInvoice: OpenInvoice | null;
}

/** Balance (view), its split and the open invoices of a customer; null when it does not exist. */
export async function getCustomerAccountSummary(
  db: Db,
  customerId: number,
  options: { today?: string } = {},
): Promise<CustomerAccountSummary | null> {
  const [customer] = await db
    .select({
      customerId: customers.id,
      legalName: customers.legalName,
      docType: customers.docType,
      docNumber: customers.docNumber,
      vatCondition: customers.vatCondition,
      phone: customers.phone,
      active: customers.active,
      balance: accountBalances.balance,
    })
    .from(customers)
    .innerJoin(accountBalances, eq(accountBalances.customerId, customers.id))
    .where(eq(customers.id, customerId));
  if (customer === undefined) return null;
  const open = await listOpenInvoices(db, customerId, options);
  const position = accountPosition({
    balance: customer.balance,
    openTotal: toMoneyString(sum(open.map((invoice) => applicableAmount(invoice.open)))),
  });
  return {
    ...customer,
    position,
    balance: position.balance,
    openTotal: position.openTotal,
    customerCredit: position.customerCredit,
    undocumentedDebt: position.undocumentedDebt,
    openCount: open.length,
    oldestOpenInvoice: open[0] ?? null,
  };
}

/** `accountPosition` of several customers whose balance is already known (lists). */
export async function accountPositionsOf(
  db: Db,
  rows: readonly { id: number; balance: string }[],
): Promise<Map<number, AccountPosition>> {
  const openTotals = await openTotalsByCustomer(
    db,
    rows.map((row) => row.id),
  );
  return new Map(
    rows.map((row) => [
      row.id,
      accountPosition({ balance: row.balance, openTotal: openTotals.get(row.id) ?? "0.00" }),
    ]),
  );
}

export interface CustomerBalanceRow {
  id: number;
  legalName: string;
  docType: CustomerDocType | null;
  docNumber: string | null;
  active: boolean;
  balance: string;
}

/**
 * Customers whose balance is not zero (the `account_balances` view), biggest debt first and
 * customer credit last: the landing list of the current account screen.
 */
export async function listCustomersWithBalance(
  db: Db,
  options: { limit?: number } = {},
): Promise<CustomerBalanceRow[]> {
  const limit = Math.min(Math.max(Math.trunc(options.limit ?? 50) || 1, 1), 200);
  return db
    .select({
      id: customers.id,
      legalName: customers.legalName,
      docType: customers.docType,
      docNumber: customers.docNumber,
      active: customers.active,
      balance: accountBalances.balance,
    })
    .from(customers)
    .innerJoin(accountBalances, eq(accountBalances.customerId, customers.id))
    .where(ne(accountBalances.balance, "0"))
    .orderBy(desc(accountBalances.balance), customers.legalName)
    .limit(limit);
}

// ---------------------------------------------------------------------------------------------
// Receipts.
// ---------------------------------------------------------------------------------------------

export interface ReceiptSummary {
  id: number;
  pointOfSale: number;
  number: number | null;
  /** "Recibo 0003-00000012". */
  label: string;
  date: string;
  status: DocumentStatus;
  customerId: number;
  customerName: string;
  total: string;
  applied: string;
  /** total − applied; "0.00" when voided. */
  unapplied: string;
  /** Distinct means of payment, in the order they were typed. */
  methods: PaymentMethod[];
}

export interface ReceiptListFilters {
  customerId?: number;
  dateFrom?: string | null;
  dateTo?: string | null;
  /** Default 50, at most 200. */
  limit?: number;
}

/** Receipts, newest first (voided ones included, with their status). Throws `invalid_date_filter`. */
export async function listReceipts(db: Db, filters: ReceiptListFilters = {}): Promise<ReceiptSummary[]> {
  const dateFrom = dateFilter(filters.dateFrom);
  const dateTo = dateFilter(filters.dateTo);
  const limit = Math.min(Math.max(Math.trunc(filters.limit ?? 50) || 1, 1), 200);
  const rows = await db
    .select({
      id: documents.id,
      pointOfSale: documents.pointOfSale,
      number: documents.number,
      date: documents.date,
      status: documents.status,
      customerId: documents.customerId,
      customerName: customers.legalName,
      total: documents.total,
      applied: appliedByReceiptSql,
    })
    .from(documents)
    .innerJoin(customers, eq(customers.id, documents.customerId))
    .where(
      and(
        eq(documents.type, "receipt"),
        filters.customerId === undefined ? undefined : eq(documents.customerId, filters.customerId),
        dateFrom === null ? undefined : gte(documents.date, dateFrom),
        dateTo === null ? undefined : lte(documents.date, dateTo),
      ),
    )
    .orderBy(desc(documents.date), desc(documents.id))
    .limit(limit);
  const methods = await methodsOf(db, rows.map((row) => row.id));
  return rows.map((row) => ({
    ...row,
    label: documentLabel({ ...row, type: "receipt", letter: "X" }),
    unapplied: remainderOf(row),
    methods: methods.get(row.id) ?? [],
  }));
}

/** What a receipt left unapplied; "0.00" for a voided one (it does not count any more). */
function remainderOf(row: { status: DocumentStatus; total: string; applied: string }): string {
  if (row.status === "voided") return "0.00";
  return toMoneyString(toDecimal(row.total).minus(row.applied));
}

async function methodsOf(db: Db, receiptIds: number[]): Promise<Map<number, PaymentMethod[]>> {
  const result = new Map<number, PaymentMethod[]>();
  if (receiptIds.length === 0) return result;
  const rows = await db
    .select({ receiptId: payments.receiptId, method: payments.method })
    .from(payments)
    .where(inArray(payments.receiptId, receiptIds))
    .orderBy(payments.id);
  for (const row of rows) {
    const list = result.get(row.receiptId) ?? [];
    if (!list.includes(row.method)) list.push(row.method);
    result.set(row.receiptId, list);
  }
  return result;
}

export interface ReceiptPaymentDetail {
  id: number;
  method: PaymentMethod;
  amount: string;
  reference: string | null;
}

export interface ReceiptApplicationDetail {
  id: number;
  documentId: number;
  /** "Factura B 0003-00000123". */
  label: string;
  documentDate: string;
  documentTotal: string;
  amount: string;
  /** When it was applied (at the receipt, or later with `applyReceiptBalance`). */
  createdAt: Date;
}

export interface ReceiptDetail extends Omit<ReceiptSummary, "methods" | "customerName"> {
  notes: string | null;
  userName: string;
  createdAt: Date;
  customer: {
    id: number;
    legalName: string;
    docType: CustomerDocType | null;
    docNumber: string | null;
    vatCondition: VatCondition;
    address: string | null;
    phone: string | null;
  };
  payments: ReceiptPaymentDetail[];
  applications: ReceiptApplicationDetail[];
  /** Reason given when it was voided (from the audit log). */
  voidReason: string | null;
  /**
   * What can still be applied to invoices now: min(unapplied, customer credit)
   * (`applicableReceiptBalance`). Less than `unapplied` when part of the remainder already
   * cancelled an opening balance or an adjustment. "0.00" when voided.
   */
  available: string;
}

/** A receipt with its payments and applications; null when it does not exist or is not a receipt. */
export async function getReceipt(db: Db, id: number): Promise<ReceiptDetail | null> {
  const [row] = await db
    .select({
      id: documents.id,
      type: documents.type,
      pointOfSale: documents.pointOfSale,
      number: documents.number,
      date: documents.date,
      status: documents.status,
      customerId: documents.customerId,
      total: documents.total,
      applied: appliedByReceiptSql,
      notes: documents.notes,
      createdAt: documents.createdAt,
      userName: users.name,
      customer: {
        id: customers.id,
        legalName: customers.legalName,
        docType: customers.docType,
        docNumber: customers.docNumber,
        vatCondition: customers.vatCondition,
        address: customers.address,
        phone: customers.phone,
      },
    })
    .from(documents)
    .innerJoin(customers, eq(customers.id, documents.customerId))
    .innerJoin(users, eq(users.id, documents.userId))
    .where(eq(documents.id, id));
  if (row === undefined || row.type !== "receipt") return null;

  const paymentRows = await db
    .select({
      id: payments.id,
      method: payments.method,
      amount: payments.amount,
      reference: payments.reference,
    })
    .from(payments)
    .where(eq(payments.receiptId, id))
    .orderBy(payments.id);
  const applicationRows = await db
    .select({
      id: paymentApplications.id,
      documentId: paymentApplications.documentId,
      amount: paymentApplications.amount,
      createdAt: paymentApplications.createdAt,
      type: documents.type,
      letter: documents.letter,
      pointOfSale: documents.pointOfSale,
      number: documents.number,
      documentDate: documents.date,
      documentTotal: documents.total,
    })
    .from(paymentApplications)
    .innerJoin(documents, eq(documents.id, paymentApplications.documentId))
    .where(eq(paymentApplications.receiptId, id))
    .orderBy(paymentApplications.id);

  let voidReason: string | null = null;
  if (row.status === "voided") {
    const [audit] = await db
      .select({ data: auditLog.data })
      .from(auditLog)
      .where(
        and(eq(auditLog.entity, "documents"), eq(auditLog.entityId, id), eq(auditLog.action, "void")),
      )
      .orderBy(desc(auditLog.id))
      .limit(1);
    const reason = (audit?.data as { reason?: unknown } | null | undefined)?.reason;
    voidReason = typeof reason === "string" ? reason : null;
  }
  const unapplied = remainderOf(row);
  const available = toDecimal(unapplied).isZero()
    ? "0.00"
    : applicableReceiptBalance(unapplied, (await customerPosition(db, row.customerId)).customerCredit);

  return {
    id: row.id,
    pointOfSale: row.pointOfSale,
    number: row.number,
    date: row.date,
    status: row.status,
    customerId: row.customerId,
    total: row.total,
    applied: row.applied,
    notes: row.notes,
    createdAt: row.createdAt,
    userName: row.userName,
    customer: row.customer,
    label: documentLabel({ ...row, type: "receipt", letter: "X" }),
    unapplied,
    available,
    payments: paymentRows,
    applications: applicationRows.map((application) => ({
      id: application.id,
      documentId: application.documentId,
      label: documentLabel(application),
      documentDate: application.documentDate,
      documentTotal: application.documentTotal,
      amount: application.amount,
      createdAt: application.createdAt,
    })),
    voidReason,
  };
}
