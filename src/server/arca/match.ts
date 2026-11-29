import { toDecimal } from "@/domain/money";

import type { AuthorizationRequest, VoucherLookup } from "./types";

function sameDocNumber(a: string, b: string): boolean {
  const normalize = (value: string) => value.trim().replace(/^0+(?=\d)/, "");
  return normalize(a) === normalize(b);
}

function sameAmount(a: string, b: string): boolean {
  try {
    return toDecimal(a).equals(toDecimal(b));
  } catch {
    return false;
  }
}

/**
 * Whether the voucher ARCA has under that number (`queryVoucher`) is the one `request` tried
 * to authorize: same point of sale, type and number, same issue date, same total and same
 * customer document. Pass the request of the attempt being checked as it was persisted
 * before sending (contract (a) of `InvoiceAuthorizer`), not a re-dated one.
 *
 * True → take the found CAE, do not re-send. False → that number holds someone else's
 * voucher (another system, a manual one in ARCA's web): ours was not authorized under it.
 */
export function isSameVoucher(lookup: VoucherLookup, request: AuthorizationRequest): boolean {
  return (
    lookup.pointOfSale === request.pointOfSale &&
    lookup.voucherType === request.voucherType &&
    lookup.number === request.number &&
    lookup.issueDate === request.issueDate &&
    lookup.customerDocType === request.customer.docType &&
    sameDocNumber(lookup.customerDocNumber, request.customer.docNumber) &&
    sameAmount(lookup.total, request.amounts.total)
  );
}
