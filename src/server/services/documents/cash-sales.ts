import { and, eq, ne } from "drizzle-orm";

import { DomainError } from "@/domain/errors";
import { formatMoney, toDecimal, toMoneyString } from "@/domain/money";
import {
  type PaymentLine,
  type PaymentLineInput,
  normalizePaymentLines,
  totalOf,
} from "@/domain/payments";
import type { PaymentTerm } from "@/domain/types";
import { documents, paymentApplications } from "@/server/db/schema";

import type { InvoicingOptions } from "./fiscal";
import { insertReceipt } from "./receipts";
import type { DocumentRow } from "./write";

// Cash sale (DECISIONES 8): every invoice posts its debit; a `cash` one is cancelled in the same
// step by a receipt for its whole total. The receipt is issued by `cashReceiptHook`, which runs
// inside the transaction that authorizes the invoice, whichever path authorizes it (the first
// send, a retry, or another document's flow adopting a lost answer). The means of payment given
// at the sale travel on the invoice itself (`documents.cash_payments`, migration 0004), so a
// retry days later still knows them.

/**
 * Normalized means of payment of a sale, to store on the invoice. Null when none were given
 * (the receipt will be one `cash` payment for the total). Throws
 * `cash_payments_require_cash_term` for an `account` invoice, and the `normalizePaymentLines`
 * errors.
 */
export function cashPaymentsFor(
  paymentTerm: PaymentTerm,
  lines: readonly PaymentLineInput[] | null | undefined,
): PaymentLine[] | null {
  if (lines === null || lines === undefined || lines.length === 0) return null;
  if (paymentTerm !== "cash") throw new DomainError("cash_payments_require_cash_term");
  return normalizePaymentLines(lines);
}

/**
 * The stored means of payment add up exactly to the invoice total. Called by invoices.ts in the
 * creating transaction, once the total is known (`cash_payments_total_mismatch`).
 */
export function assertCashPaymentsMatchTotal(doc: Pick<DocumentRow, "cashPayments" | "total">): void {
  if (doc.cashPayments === null) return;
  if (!toDecimal(totalOf(doc.cashPayments)).equals(toDecimal(doc.total))) {
    throw new DomainError("cash_payments_total_mismatch", { total: formatMoney(doc.total) });
  }
}

/**
 * `InvoicingOptions.onAuthorized` hook: when a `cash` invoice is authorized, issues in the same
 * transaction the receipt that pays it in full (the sale's means of payment, or one `cash`
 * payment), applied to it. Credit notes, `account` invoices and a zero total do nothing.
 * Registered once, process-wide, in ./hook-registrations (runs on every authorization path); do
 * not pass it as `InvoicingOptions.onAuthorized` too. Defensive: an invoice that already has an
 * application of a receipt that is not voided gets no second receipt.
 */
export const cashReceiptHook: NonNullable<InvoicingOptions["onAuthorized"]> = async (
  tx,
  document,
  actor,
) => {
  if (document.type !== "invoice" || document.paymentTerm !== "cash") return;
  const total = toDecimal(document.total);
  if (total.isZero()) return;

  const [already] = await tx
    .select({ id: paymentApplications.id })
    .from(paymentApplications)
    .innerJoin(documents, eq(documents.id, paymentApplications.receiptId))
    .where(and(eq(paymentApplications.documentId, document.id), ne(documents.status, "voided")))
    .limit(1);
  if (already !== undefined) return;

  const [row] = await tx
    .select({ cashPayments: documents.cashPayments })
    .from(documents)
    .where(eq(documents.id, document.id));
  const stored = row?.cashPayments ?? null;
  const paymentLines: PaymentLine[] =
    stored === null || stored.length === 0
      ? [{ method: "cash", amount: toMoneyString(total), reference: null }]
      : stored;
  // Checked at creation (and frozen by the database), so they add up to the total. Applying the
  // smaller of both keeps the hook from ever failing an authorization ARCA already gave.
  const paid = toDecimal(totalOf(paymentLines));
  const applied = paid.lessThan(total) ? paid : total;

  await insertReceipt(
    tx,
    {
      customerId: document.customerId,
      date: document.date,
      payments: paymentLines,
      applications: [{ documentId: document.id, amount: toMoneyString(applied) }],
      notes: null,
      cashSaleOf: document.id,
    },
    actor,
  );
};
