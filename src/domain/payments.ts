import { DomainError } from "./errors";
import {
  type Decimal,
  MONEY_DECIMALS,
  ZERO,
  formatMoney,
  sum,
  toDecimal,
  toMoneyString,
  tryParseLocalizedDecimal,
} from "./money";
import { PAYMENT_METHODS, type PaymentMethod } from "./types";

/**
 * Canonical amount of a text typed in a payment form ("1.234,50", "1500"), null when empty,
 * "invalid" when it is not a positive amount with up to 2 decimals. The forms use it for their
 * live totals; the services validate again with `normalizePaymentLines`.
 */
export function parseAmount(text: string | undefined): string | null | "invalid" {
  const value = text?.trim() ?? "";
  if (value === "") return null;
  const parsed = tryParseLocalizedDecimal(value);
  if (parsed === null || !parsed.isFinite() || parsed.lessThanOrEqualTo(0) || parsed.decimalPlaces() > 2) {
    return "invalid";
  }
  return parsed.toFixed(2);
}

/**
 * Receipts and current account (T16): pure rules for payment lines, applications and the
 * "apply to the oldest invoices" helper. The UI uses the same functions for its live totals.
 * Rules in docs/DECISIONES.md (T16 entries).
 */

/** At most this many means of payment on one receipt. */
export const MAX_PAYMENT_LINES = 20;
/** At most this many invoices paid by one receipt (or one later application). */
export const MAX_APPLICATION_LINES = 100;
/** Check number, transfer id, card voucher... */
export const PAYMENT_REFERENCE_MAX_LENGTH = 100;
/** Why a receipt is voided ("cheque rechazado"). */
export const VOID_REASON_MAX_LENGTH = 500;
/**
 * Largest amount of one payment or application line, and of a whole receipt: 10.000 millones
 * minus a cent, two orders of magnitude below what `numeric(14, 2)` holds, so sums of many
 * receipts in the balance never come near the column limit (DECISIONES, T16).
 */
export const MAX_PAYMENT_AMOUNT = "9999999999.99";

export interface PaymentLineInput {
  method: PaymentMethod;
  /** Canonical decimal string ("1234.50"). */
  amount: string;
  reference?: string | null;
}

export interface PaymentLine {
  method: PaymentMethod;
  /** Canonical money string, > 0. */
  amount: string;
  reference: string | null;
}

export interface ApplicationInput {
  documentId: number;
  /** Canonical decimal string. */
  amount: string;
}

export interface ApplicationLine {
  documentId: number;
  amount: string;
}

/**
 * A positive amount with at most 2 decimals, as canonical money string. Throws
 * `invalid_payment_amount`, or `payment_amount_too_large` above `MAX_PAYMENT_AMOUNT`.
 */
export function positiveMoney(value: string): string {
  let amount: Decimal;
  try {
    amount = toDecimal(value);
  } catch {
    throw new DomainError("invalid_payment_amount");
  }
  if (!amount.isPositive() || amount.isZero() || amount.decimalPlaces() > MONEY_DECIMALS) {
    throw new DomainError("invalid_payment_amount");
  }
  if (amount.greaterThan(MAX_PAYMENT_AMOUNT)) {
    throw new DomainError("payment_amount_too_large", { max: formatMoney(MAX_PAYMENT_AMOUNT) });
  }
  return toMoneyString(amount);
}

/** Throws `receipt_total_too_large` when the lines add up to more than `MAX_PAYMENT_AMOUNT`. */
export function assertReceiptTotalWithinLimit(lines: readonly { amount: string }[]): void {
  if (toDecimal(totalOf(lines)).greaterThan(MAX_PAYMENT_AMOUNT)) {
    throw new DomainError("receipt_total_too_large", { max: formatMoney(MAX_PAYMENT_AMOUNT) });
  }
}

/**
 * Validates and normalizes the means of payment of a receipt: at least one, each with a known
 * method, an amount > 0 with up to 2 decimals and an optional reference (trimmed, null when
 * empty). Throws `receipt_without_payments`, `invalid_payment_method`, `invalid_payment_amount`,
 * `payment_reference_too_long`, `too_many_payment_lines`, `payment_amount_too_large` (a line)
 * and `receipt_total_too_large` (the sum).
 */
export function normalizePaymentLines(lines: readonly PaymentLineInput[]): PaymentLine[] {
  if (lines.length === 0) throw new DomainError("receipt_without_payments");
  if (lines.length > MAX_PAYMENT_LINES) {
    throw new DomainError("too_many_payment_lines", { max: MAX_PAYMENT_LINES });
  }
  const normalized = lines.map((line) => {
    if (!(PAYMENT_METHODS as readonly unknown[]).includes(line.method)) {
      throw new DomainError("invalid_payment_method");
    }
    const reference = line.reference?.trim() ?? "";
    if (reference.length > PAYMENT_REFERENCE_MAX_LENGTH) {
      throw new DomainError("payment_reference_too_long", { max: PAYMENT_REFERENCE_MAX_LENGTH });
    }
    return {
      method: line.method,
      amount: positiveMoney(line.amount),
      reference: reference === "" ? null : reference,
    };
  });
  assertReceiptTotalWithinLimit(normalized);
  return normalized;
}

/**
 * Validates and normalizes applications: amount > 0 with up to 2 decimals, each document at
 * most once. Throws `invalid_application_amount`, `duplicate_application`,
 * `too_many_application_lines`. Whether each document can take that amount is checked by the
 * service against the database.
 */
export function normalizeApplications(lines: readonly ApplicationInput[]): ApplicationLine[] {
  if (lines.length > MAX_APPLICATION_LINES) {
    throw new DomainError("too_many_application_lines", { max: MAX_APPLICATION_LINES });
  }
  const seen = new Set<number>();
  return lines.map((line) => {
    if (!Number.isInteger(line.documentId) || line.documentId <= 0) {
      throw new DomainError("application_document_invalid");
    }
    if (seen.has(line.documentId)) throw new DomainError("duplicate_application");
    seen.add(line.documentId);
    let amount: string;
    try {
      amount = positiveMoney(line.amount);
    } catch (error) {
      if (error instanceof DomainError && error.code === "payment_amount_too_large") throw error;
      throw new DomainError("invalid_application_amount");
    }
    return { documentId: line.documentId, amount };
  });
}

/** Sum of the amounts of payment or application lines, as canonical money string. */
export function totalOf(lines: readonly { amount: string }[]): string {
  return toMoneyString(sum(lines.map((line) => line.amount)));
}

/**
 * Open amount of an invoice: total − authorized credit notes against it − applications of
 * receipts that are not voided. Negative when it was credited after being paid (that credit
 * is in the balance, not in any receipt). Never stored (DECISIONES, T16).
 */
export function openAmount(invoice: { total: string; credited: string; applied: string }): string {
  return toMoneyString(toDecimal(invoice.total).minus(invoice.credited).minus(invoice.applied));
}

/** What can still be applied to an invoice: its open amount, or 0 when it is not positive. */
export function applicableAmount(open: string): string {
  const value = toDecimal(open);
  return toMoneyString(value.isPositive() ? value : ZERO);
}

/**
 * Splits `amount` over the invoices oldest first ("aplicar automáticamente a las más
 * antiguas"): each takes up to its open amount until nothing is left. `invoices` must come
 * already ordered (oldest first); invoices with nothing open are skipped. Returns only the
 * invoices that get something.
 */
export function allocateOldestFirst(
  amount: string,
  invoices: readonly { documentId: number; open: string }[],
): ApplicationLine[] {
  let left = toDecimal(amount);
  const result: ApplicationLine[] = [];
  for (const invoice of invoices) {
    if (!left.isPositive() || left.isZero()) break;
    const open = toDecimal(applicableAmount(invoice.open));
    if (open.isZero()) continue;
    const take = minDecimal(left, open);
    result.push({ documentId: invoice.documentId, amount: toMoneyString(take) });
    left = left.minus(take);
  }
  return result;
}

function minDecimal(a: Decimal, b: Decimal): Decimal {
  return a.lessThan(b) ? a : b;
}

export interface ReceiptTotals {
  /** Sum of the means of payment. */
  total: string;
  /** Sum of the applications. */
  applied: string;
  /** total − applied: stays as customer credit ("saldo a favor"). Negative = over-applied. */
  unapplied: string;
}

/** Live totals of a receipt being typed (amounts already canonical). */
export function receiptTotals(
  payments: readonly { amount: string }[],
  applications: readonly { amount: string }[],
): ReceiptTotals {
  const total = totalOf(payments);
  const applied = totalOf(applications);
  return { total, applied, unapplied: toMoneyString(toDecimal(total).minus(applied)) };
}

/** Throws `applications_exceed_receipt` when the applications add up to more than `available`. */
export function assertApplicationsWithin(
  applications: readonly { amount: string }[],
  available: string,
): void {
  if (toDecimal(totalOf(applications)).greaterThan(toDecimal(available))) {
    throw new DomainError("applications_exceed_receipt", { available: formatMoney(available) });
  }
}

// ---------------------------------------------------------------------------------------------
// Account position: how the balance splits (computed, never stored).
// ---------------------------------------------------------------------------------------------

/**
 * How a customer's balance splits, from two computed numbers:
 * - `openTotal`: what the authorized invoices still owe (sum of their positive open amounts);
 * - `balance`: sum of the current-account movements (positive = the customer owes).
 *
 * `customerCredit = max(0, openTotal − balance)` is money in the customer's favour not yet set
 * against an invoice (receipt remainders, a credit note on a paid invoice);
 * `undocumentedDebt = max(0, balance − openTotal)` is debt no invoice explains (imported
 * opening balances, adjustments). Always `balance = openTotal − customerCredit +
 * undocumentedDebt`, and at most one of both is not zero. `amountDue = max(0, balance)` is what
 * the customer has to pay to settle everything (DECISIONES, T16).
 */
export interface AccountPosition {
  balance: string;
  openTotal: string;
  customerCredit: string;
  undocumentedDebt: string;
  amountDue: string;
}

export function accountPosition(input: { balance: string; openTotal: string }): AccountPosition {
  const balance = toDecimal(input.balance);
  const openTotal = toDecimal(input.openTotal);
  const difference = openTotal.minus(balance);
  return {
    balance: toMoneyString(balance),
    openTotal: toMoneyString(openTotal),
    customerCredit: toMoneyString(difference.isPositive() ? difference : ZERO),
    undocumentedDebt: toMoneyString(difference.isNegative() ? difference.negated() : ZERO),
    amountDue: toMoneyString(balance.isPositive() ? balance : ZERO),
  };
}

/**
 * What a receipt that already exists can still apply: the smaller of its own unapplied
 * remainder and the customer's credit. A remainder that already cancelled undocumented debt
 * (an opening balance) is not credit any more, so it cannot pay an invoice too.
 */
export function applicableReceiptBalance(remainder: string, customerCredit: string): string {
  const own = toDecimal(remainder);
  const credit = toDecimal(customerCredit);
  const value = own.lessThan(credit) ? own : credit;
  return toMoneyString(value.isPositive() ? value : ZERO);
}

/**
 * Throws when a later application of a receipt goes beyond what it can apply:
 * `applications_exceed_receipt` (more than its remainder) or `receipt_credit_already_used`
 * (within the remainder, but more than the customer's credit).
 */
export function assertReceiptBalanceApplicable(
  applications: readonly { amount: string }[],
  remainder: string,
  customerCredit: string,
): void {
  assertApplicationsWithin(applications, remainder);
  const available = applicableReceiptBalance(remainder, customerCredit);
  if (toDecimal(totalOf(applications)).greaterThan(toDecimal(available))) {
    throw new DomainError("receipt_credit_already_used", { available: formatMoney(available) });
  }
}

/**
 * The account position after registering a receipt of `total` with `applied` applied to
 * invoices (live totals of the "registrar cobro" form): the applied part lowers the open
 * invoices; the rest lowers undocumented debt first and only then becomes customer credit.
 */
export function positionAfterReceipt(
  before: { balance: string; openTotal: string },
  receipt: { total: string; applied: string },
): AccountPosition {
  return accountPosition({
    balance: toMoneyString(toDecimal(before.balance).minus(receipt.total)),
    openTotal: toMoneyString(toDecimal(before.openTotal).minus(receipt.applied)),
  });
}
