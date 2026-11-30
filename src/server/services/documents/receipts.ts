import { and, asc, eq, inArray, ne, sql } from "drizzle-orm";

import { isIsoDate, isoDateDiffInDays } from "@/domain/dates";
import { formatDocumentNumber } from "@/domain/document-conversion";
import { DomainError } from "@/domain/errors";
import { formatMoney, sum, toDecimal, toMoneyString } from "@/domain/money";
import {
  type AccountPosition,
  type ApplicationInput,
  type ApplicationLine,
  type PaymentLine,
  type PaymentLineInput,
  VOID_REASON_MAX_LENGTH,
  accountPosition,
  applicableAmount,
  assertApplicationsWithin,
  assertReceiptBalanceApplicable,
  normalizeApplications,
  normalizePaymentLines,
  openAmount,
  totalOf,
} from "@/domain/payments";
import type { DocumentLetter, DocumentType } from "@/domain/types";
import { t } from "@/i18n/es";
import { serverToday } from "@/server/clock";
import {
  accountMovements,
  auditLog,
  customers,
  documents,
  paymentApplications,
  payments,
} from "@/server/db/schema";
import type { Db } from "@/server/db/types";

import { type Actor, writeAudit } from "../audit";
import { getCompanySettings } from "../company";

import { markVoided } from "./lifecycle";
import { nextInternalNumber } from "./numbering";
import {
  DOCUMENT_ENTITY,
  assertMovementsCapability,
  lockDocument,
  movementsWrittenByCaller,
  normalizeNotes,
} from "./write";

// Receipts (T16): a receipt is a `receipt` document (letter X, internal number, `issued`) with
// its means of payment (`payments`), what it cancels (`payment_applications`, receipt ->
// invoice, DECISIONES 7) and ONE current-account movement (−total), all in one transaction.
// What an invoice still owes is never stored: total − authorized credit notes against it −
// applications of receipts that are not voided (`openInvoiceAmounts`). A voided receipt keeps
// its payments and applications (the database rejects deleting them, migration 0004) and every
// computation leaves voided receipts out. Rules in docs/DECISIONES.md (T16 entries).
//
// Locks, always in this order (no deadlocks): documents first (the receipt being applied /
// voided, or the chain of the invoice being authorized when the cash-sale hook runs), then the
// CUSTOMER row (`FOR NO KEY UPDATE`). Every write that applies money to a customer's invoices
// takes the customer lock before reading open amounts, so two receipts cannot both take what
// is left of the same invoice.

export const RECEIPTS = movementsWrittenByCaller("receipts");

/** "Factura B 0003-00000123", "Recibo 0003-00000012". */
export function documentLabel(doc: {
  type: DocumentType;
  letter: DocumentLetter;
  pointOfSale: number;
  number: number | null;
}): string {
  const letter = doc.letter === "X" ? "" : ` ${doc.letter}`;
  const number = doc.number === null ? "" : ` ${formatDocumentNumber(doc.pointOfSale, doc.number)}`;
  return `${t(`pdf.documentNames.${doc.type}`)}${letter}${number}`;
}

/** Locks the customer row so applications to its invoices are serialized. Throws `customer_not_found`. */
export async function lockCustomer(tx: Db, customerId: number): Promise<void> {
  const [row] = await tx
    .select({ id: customers.id })
    .from(customers)
    .where(eq(customers.id, customerId))
    .limit(1)
    .for("no key update");
  if (row === undefined) throw new DomainError("customer_not_found");
}

// ---------------------------------------------------------------------------------------------
// Open amounts (computed, never stored).
// ---------------------------------------------------------------------------------------------

/** Authorized credit notes against the invoice (`documents.id` of the outer query). */
export const creditedSql = sql<string>`coalesce((
  select sum(cn.total) from documents cn
  where cn.origin_id = "documents"."id" and cn.type = 'credit_note' and cn.status = 'authorized'
), 0)::numeric(14, 2)::text`;

/** Applications of receipts that are not voided, to the invoice of the outer query. */
export const appliedToInvoiceSql = sql<string>`coalesce((
  select sum(pa.amount) from payment_applications pa
  join documents r on r.id = pa.receipt_id
  where pa.document_id = "documents"."id" and r.status <> 'voided'
), 0)::numeric(14, 2)::text`;

/** Applications made by the receipt of the outer query. */
export const appliedByReceiptSql = sql<string>`coalesce((
  select sum(pa.amount) from payment_applications pa where pa.receipt_id = "documents"."id"
), 0)::numeric(14, 2)::text`;

export interface InvoiceOpenAmount {
  id: number;
  letter: DocumentLetter;
  pointOfSale: number;
  number: number | null;
  date: string;
  total: string;
  credited: string;
  applied: string;
  /** total − credited − applied; negative when credited after being paid. */
  open: string;
}

/**
 * Open amounts of the AUTHORIZED invoices of a customer (all of them, or only `documentIds`),
 * oldest first. Call it holding the customer lock when the result decides an application.
 */
export async function openInvoiceAmounts(
  db: Db,
  customerId: number,
  documentIds?: readonly number[],
): Promise<InvoiceOpenAmount[]> {
  if (documentIds !== undefined && documentIds.length === 0) return [];
  const rows = await db
    .select({
      id: documents.id,
      letter: documents.letter,
      pointOfSale: documents.pointOfSale,
      number: documents.number,
      date: documents.date,
      total: documents.total,
      credited: creditedSql,
      applied: appliedToInvoiceSql,
    })
    .from(documents)
    .where(
      and(
        eq(documents.customerId, customerId),
        eq(documents.type, "invoice"),
        eq(documents.status, "authorized"),
        documentIds === undefined ? undefined : inArray(documents.id, [...documentIds]),
      ),
    )
    .orderBy(documents.date, documents.id);
  return rows.map((row) => ({ ...row, open: openAmount(row) }));
}

/** Sum of the customer's current-account movements (positive = the customer owes). */
async function balanceOf(db: Db, customerId: number): Promise<string> {
  const [row] = await db
    .select({ total: sql<string>`coalesce(sum(${accountMovements.amount}), 0)::numeric(18, 2)::text` })
    .from(accountMovements)
    .where(eq(accountMovements.customerId, customerId));
  return row?.total ?? "0.00";
}

/**
 * How the customer's balance splits into open invoices, customer credit and undocumented debt
 * (`accountPosition`, DECISIONES 74). Computed from the movements and the open amounts; call it
 * holding the customer lock when the result decides an application.
 */
export async function customerPosition(db: Db, customerId: number): Promise<AccountPosition> {
  const balance = await balanceOf(db, customerId);
  const invoices = await openInvoiceAmounts(db, customerId);
  return accountPosition({
    balance,
    openTotal: toMoneyString(sum(invoices.map((invoice) => applicableAmount(invoice.open)))),
  });
}

/**
 * `openTotal` (sum of the positive open amounts of authorized invoices) of several customers
 * at once, for lists. Customers without open invoices are missing from the map (0).
 */
export async function openTotalsByCustomer(
  db: Db,
  customerIds: readonly number[],
): Promise<Map<number, string>> {
  const result = new Map<number, string>();
  if (customerIds.length === 0) return result;
  const open = sql`(${documents.total} - ${creditedSql}::numeric - ${appliedToInvoiceSql}::numeric)`;
  const rows = await db
    .select({
      customerId: documents.customerId,
      total: sql<string>`coalesce(sum(greatest(${open}, 0)), 0)::numeric(18, 2)::text`,
    })
    .from(documents)
    .where(
      and(
        inArray(documents.customerId, [...customerIds]),
        eq(documents.type, "invoice"),
        eq(documents.status, "authorized"),
      ),
    )
    .groupBy(documents.customerId);
  for (const row of rows) result.set(row.customerId, row.total);
  return result;
}

/**
 * Every application must go to an authorized invoice of `customerId` and fit in what it still
 * owes. Throws `application_document_invalid` / `application_exceeds_open_amount`. Holding the
 * customer lock.
 */
async function assertApplicable(
  tx: Db,
  customerId: number,
  applications: readonly ApplicationLine[],
): Promise<void> {
  const invoices = await openInvoiceAmounts(
    tx,
    customerId,
    applications.map((line) => line.documentId),
  );
  const byId = new Map(invoices.map((invoice) => [invoice.id, invoice]));
  for (const line of applications) {
    const invoice = byId.get(line.documentId);
    if (invoice === undefined) throw new DomainError("application_document_invalid");
    const applicable = applicableAmount(invoice.open);
    if (toDecimal(line.amount).greaterThan(toDecimal(applicable))) {
      throw new DomainError("application_exceeds_open_amount", {
        document: documentLabel({ type: "invoice", ...invoice }),
        open: formatMoney(applicable),
      });
    }
  }
}

// ---------------------------------------------------------------------------------------------
// Writes.
// ---------------------------------------------------------------------------------------------

/** A receipt can be dated today or up to this many days back, never in the future. */
export const RECEIPT_DATE_WINDOW_DAYS = 30;

/**
 * Date of a new receipt: today by default; otherwise a valid `YYYY-MM-DD` (`invalid_date`)
 * from today − 30 to today (`receipt_date_out_of_range`). No future dates: a receipt moves the
 * balance on its date, and a future one would make a statement "up to today" disagree with the
 * balance (DECISIONES 75).
 */
export function resolveReceiptDate(date: string | undefined, today: string = serverToday()): string {
  if (date === undefined || date.trim() === "") return today;
  const text = date.trim();
  if (!isIsoDate(text)) throw new DomainError("invalid_date");
  const daysBack = isoDateDiffInDays(text, today);
  if (daysBack < 0 || daysBack > RECEIPT_DATE_WINDOW_DAYS) {
    throw new DomainError("receipt_date_out_of_range");
  }
  return text;
}

/** Oldest date `resolveReceiptDate` accepts (today − 30), for the date input's `min`. */
export function oldestReceiptDate(today: string = serverToday()): string {
  const [year, month, day] = today.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(year, month - 1, day - RECEIPT_DATE_WINDOW_DAYS)).toISOString().slice(0, 10);
}

export const RECEIPT_CLIENT_REQUEST_ID_MAX_LENGTH = 200;
/** A repeated `clientRequestId` returns the first receipt only within this window. */
export const RECEIPT_CLIENT_REQUEST_ID_WINDOW_HOURS = 24;

function normalizeClientRequestId(value: string | null | undefined): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") throw new Error("clientRequestId must be a string");
  const text = value.trim();
  if (text === "") return null;
  if (text.length > RECEIPT_CLIENT_REQUEST_ID_MAX_LENGTH) {
    throw new Error(`clientRequestId is longer than ${RECEIPT_CLIENT_REQUEST_ID_MAX_LENGTH} characters`);
  }
  return text;
}

export interface CreateReceiptInput {
  customerId: number;
  /** `YYYY-MM-DD`, from today − 30 to today (`resolveReceiptDate`). Default: today. */
  date?: string;
  payments: readonly PaymentLineInput[];
  /** Invoices it cancels (all or part). What is left lowers undocumented debt, then is credit. */
  applications?: readonly ApplicationInput[];
  notes?: string | null;
  /**
   * Idempotency key generated by the "registrar cobro" screen when it opens (a UUID, at most
   * 200 characters). A second submit with the same key for the same customer within 24 h,
   * while the first receipt is not voided, returns that receipt (`reused: true`) instead of
   * creating another one. Stored in the receipt's `create` audit row (`data.clientRequestId`).
   */
  clientRequestId?: string | null;
}

export interface CreatedReceipt {
  id: number;
  pointOfSale: number;
  number: number;
  total: string;
  applied: string;
  /** What this receipt left unapplied (its own remainder). */
  unapplied: string;
  /** True when `clientRequestId` matched a receipt registered before (nothing was written). */
  reused?: boolean;
}

interface NewReceipt {
  customerId: number;
  date: string;
  payments: readonly PaymentLine[];
  applications: readonly ApplicationLine[];
  notes: string | null;
  /** Set by the cash-sale hook: the invoice this receipt pays at the sale. */
  cashSaleOf?: number;
  clientRequestId?: string | null;
}

/**
 * Inserts an issued receipt with its payments, applications and its −total account movement.
 * Internal: inside the caller's transaction; takes the customer lock itself.
 */
export async function insertReceipt(tx: Db, receipt: NewReceipt, actor: Actor): Promise<CreatedReceipt> {
  assertMovementsCapability("receipt", RECEIPTS);
  await lockCustomer(tx, receipt.customerId);
  const total = totalOf(receipt.payments);
  assertApplicationsWithin(receipt.applications, total);
  await assertApplicable(tx, receipt.customerId, receipt.applications);

  const settings = await getCompanySettings(tx);
  const key = { type: "receipt" as const, letter: "X" as const, pointOfSale: settings.arcaPointOfSale };
  // Numbered right before the insert: the counter row stays locked as briefly as possible.
  const number = await nextInternalNumber(tx, key);
  const [row] = await tx
    .insert(documents)
    .values({
      ...key,
      number,
      date: receipt.date,
      customerId: receipt.customerId,
      userId: actor.userId,
      status: "issued",
      netAmount: total,
      vatAmount: "0.00",
      total,
      originId: null,
      isStockpile: false,
      notes: receipt.notes,
    })
    .returning({ id: documents.id });
  if (row === undefined) throw new Error("documents insert returned no row");

  await tx.insert(payments).values(
    receipt.payments.map((line) => ({
      receiptId: row.id,
      method: line.method,
      amount: line.amount,
      reference: line.reference,
    })),
  );
  if (receipt.applications.length > 0) {
    await tx.insert(paymentApplications).values(
      receipt.applications.map((line) => ({
        receiptId: row.id,
        documentId: line.documentId,
        amount: line.amount,
      })),
    );
  }
  await tx.insert(accountMovements).values({
    customerId: receipt.customerId,
    amount: toMoneyString(toDecimal(total).negated()),
    documentId: row.id,
  });

  const applied = totalOf(receipt.applications);
  const unapplied = toMoneyString(toDecimal(total).minus(applied));
  await writeAudit(tx, actor, {
    entity: DOCUMENT_ENTITY,
    entityId: row.id,
    action: "create",
    data: {
      type: "receipt",
      letter: "X",
      pointOfSale: key.pointOfSale,
      number,
      status: "issued",
      date: receipt.date,
      customerId: receipt.customerId,
      notes: receipt.notes,
      total,
      payments: receipt.payments,
      applications: receipt.applications,
      unapplied,
      movementsBy: RECEIPTS.owner,
      ...(receipt.cashSaleOf === undefined ? {} : { cashSaleOf: receipt.cashSaleOf }),
      ...(receipt.clientRequestId ? { clientRequestId: receipt.clientRequestId } : {}),
    },
  });
  return { id: row.id, pointOfSale: key.pointOfSale, number, total, applied, unapplied };
}

/**
 * The receipt already registered for `clientRequestId` (same customer, not voided, recent), as
 * `CreatedReceipt`. Runs holding the customer lock, so two submits of the same form are
 * serialized and the second one sees the first.
 */
async function receiptForClientRequest(
  tx: Db,
  customerId: number,
  clientRequestId: string,
): Promise<CreatedReceipt | null> {
  const [row] = await tx
    .select({
      id: documents.id,
      pointOfSale: documents.pointOfSale,
      number: documents.number,
      total: documents.total,
      applied: appliedByReceiptSql,
    })
    .from(documents)
    .innerJoin(
      auditLog,
      and(
        eq(auditLog.entity, DOCUMENT_ENTITY),
        eq(auditLog.entityId, documents.id),
        eq(auditLog.action, "create"),
      ),
    )
    .where(
      and(
        eq(documents.customerId, customerId),
        eq(documents.type, "receipt"),
        ne(documents.status, "voided"),
        sql`${documents.createdAt} > now() - make_interval(hours => ${RECEIPT_CLIENT_REQUEST_ID_WINDOW_HOURS})`,
        sql`${auditLog.data}->>'clientRequestId' = ${clientRequestId}`,
      ),
    )
    .orderBy(asc(documents.id))
    .limit(1);
  if (row === undefined) return null;
  return {
    id: row.id,
    pointOfSale: row.pointOfSale,
    number: row.number!,
    total: row.total,
    applied: row.applied,
    unapplied: toMoneyString(toDecimal(row.total).minus(row.applied)),
    reused: true,
  };
}

/**
 * Registers a payment from a customer: a receipt with one or more means of payment (amounts
 * > 0 with up to 2 decimals, at most `MAX_PAYMENT_AMOUNT` each and in total), optionally
 * applied to AUTHORIZED invoices of the same customer. An application cannot exceed what the
 * invoice still owes (`application_exceeds_open_amount`) and the applications cannot add up to
 * more than the receipt (`applications_exceed_receipt`): the receipt's own money goes first to
 * the invoices it names. What it leaves unapplied lowers undocumented debt (an opening balance)
 * first and only the rest is customer credit (`accountPosition`), applicable later with
 * `applyReceiptBalance`. Idempotent with `clientRequestId`. Receipt, payments, applications and
 * the −total account movement in one transaction.
 */
export async function createReceipt(
  db: Db,
  input: CreateReceiptInput,
  actor: Actor,
): Promise<CreatedReceipt> {
  const paymentLines = normalizePaymentLines(input.payments);
  const applications = normalizeApplications(input.applications ?? []);
  const notes = normalizeNotes(input.notes);
  const date = resolveReceiptDate(input.date);
  const clientRequestId = normalizeClientRequestId(input.clientRequestId);
  return db.transaction(async (tx) => {
    if (clientRequestId !== null) {
      await lockCustomer(tx, input.customerId);
      const existing = await receiptForClientRequest(tx, input.customerId, clientRequestId);
      if (existing !== null) return existing;
    }
    return insertReceipt(
      tx,
      { customerId: input.customerId, date, payments: paymentLines, applications, notes, clientRequestId },
      actor,
    );
  });
}

/** Locks a receipt row and checks it can still be used. Throws `receipt_not_found` / `receipt_voided`. */
async function lockIssuedReceipt(tx: Db, receiptId: number) {
  let row;
  try {
    row = await lockDocument(tx, receiptId);
  } catch (error) {
    if (error instanceof DomainError && error.code === "document_not_found") {
      throw new DomainError("receipt_not_found");
    }
    throw error;
  }
  if (row.type !== "receipt") throw new DomainError("receipt_not_found");
  if (row.status === "voided") throw new DomainError("receipt_voided");
  return row;
}

async function appliedByReceipt(tx: Db, receiptId: number): Promise<string> {
  const [row] = await tx
    .select({ applied: sql<string>`coalesce(sum(${paymentApplications.amount}), 0)::numeric(14, 2)::text` })
    .from(paymentApplications)
    .where(eq(paymentApplications.receiptId, receiptId));
  return row?.applied ?? "0.00";
}

export interface ApplyReceiptBalanceInput {
  receiptId: number;
  applications: readonly ApplicationInput[];
}

/**
 * Applies what a receipt left unapplied to invoices of the same customer, with the same rules
 * as `createReceipt`. It cannot apply more than the receipt's remainder
 * (`applications_exceed_receipt`) nor more than the customer's credit
 * (`receipt_credit_already_used`): a remainder that already cancelled an opening balance or an
 * adjustment is not credit any more (DECISIONES 74). Audited as `apply` on the receipt.
 * Returns the receipt's new totals.
 */
export async function applyReceiptBalance(
  db: Db,
  input: ApplyReceiptBalanceInput,
  actor: Actor,
): Promise<CreatedReceipt> {
  const applications = normalizeApplications(input.applications);
  if (applications.length === 0) throw new DomainError("applications_required");
  return db.transaction(async (tx) => {
    const receipt = await lockIssuedReceipt(tx, input.receiptId);
    await lockCustomer(tx, receipt.customerId);
    const before = await appliedByReceipt(tx, receipt.id);
    const remainder = toMoneyString(toDecimal(receipt.total).minus(before));
    const position = await customerPosition(tx, receipt.customerId);
    assertReceiptBalanceApplicable(applications, remainder, position.customerCredit);
    await assertApplicable(tx, receipt.customerId, applications);
    await tx.insert(paymentApplications).values(
      applications.map((line) => ({
        receiptId: receipt.id,
        documentId: line.documentId,
        amount: line.amount,
      })),
    );
    const applied = toMoneyString(toDecimal(before).plus(totalOf(applications)));
    const unapplied = toMoneyString(toDecimal(receipt.total).minus(applied));
    await writeAudit(tx, actor, {
      entity: DOCUMENT_ENTITY,
      entityId: receipt.id,
      action: "apply",
      data: { applications, applied, unapplied },
    });
    return {
      id: receipt.id,
      pointOfSale: receipt.pointOfSale,
      number: receipt.number!,
      total: receipt.total,
      applied,
      unapplied,
    };
  });
}

/** Trimmed reason, required. Throws `void_reason_required` / `void_reason_too_long`. */
export function normalizeVoidReason(reason: string | null | undefined): string {
  const text = reason?.trim() ?? "";
  if (text === "") throw new DomainError("void_reason_required");
  if (text.length > VOID_REASON_MAX_LENGTH) {
    throw new DomainError("void_reason_too_long", { max: VOID_REASON_MAX_LENGTH });
  }
  return text;
}

/**
 * Voids a receipt (a bounced check, a payment typed twice): status `voided`, a compensating
 * +total account movement, and its applications stop counting (the invoices owe again what it
 * paid). Rows are kept, nothing is deleted. Audited as `void` with the reason. One transaction.
 * The compensating movement happens now (its `created_at`): the statement dates it today and
 * never before the receipt it reverses (`getAccountStatement`).
 */
export async function voidReceipt(
  db: Db,
  receiptId: number,
  actor: Actor,
  reason: string,
): Promise<void> {
  const text = normalizeVoidReason(reason);
  await db.transaction(async (tx) => {
    const receipt = await lockIssuedReceipt(tx, receiptId);
    await lockCustomer(tx, receipt.customerId);
    await markVoided(tx, receipt.id, actor, { movements: RECEIPTS, extraAudit: { reason: text } });
    await tx.insert(accountMovements).values({
      customerId: receipt.customerId,
      amount: receipt.total,
      documentId: receipt.id,
    });
  });
}
