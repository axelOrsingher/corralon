import { DomainError } from "@/domain/errors";
import { ZERO, multiply, roundMoney, sum, toDecimal, toMoneyString } from "@/domain/money";
import { isValidCuit, normalizeCuit, normalizeDni } from "@/domain/tax-id";
import { normalizeVatRate, type DocumentTotals } from "@/domain/totals";
import type { CustomerDocType, FiscalDocumentType, InvoiceLetter, VatCondition } from "@/domain/types";

import {
  arcaDocType,
  arcaReceptorVatCondition,
  arcaVatAliquotId,
  arcaVoucherType,
  RECEPTOR_CONDITIONS_BY_CLASS,
  vatRateOfAliquot,
  voucherTypeInfo,
} from "./codes";
import { isIsoDate } from "./dates";
import {
  ARCA_CONCEPT_PRODUCTS,
  ARCA_DOC_TYPES,
  type AssociatedVoucher,
  type AuthorizationRequest,
  type VatAliquotLine,
} from "./types";

/** WSFE limits: point of sale 1..99998, voucher number 1..99999999. */
export const MAX_POINT_OF_SALE = 99998;
export const MAX_VOUCHER_NUMBER = 99_999_999;

export interface AssociatedDocumentInput {
  kind: FiscalDocumentType;
  letter: InvoiceLetter;
  pointOfSale: number;
  number: number;
  /** "YYYY-MM-DD". */
  issueDate: string;
  /** Our CUIT (the issuer of the associated voucher). */
  issuerCuit: string;
}

/** Plain data of a fiscal document, as T11 has it before asking for the CAE. */
export interface AuthorizationDocumentInput {
  kind: FiscalDocumentType;
  /** Decided by `documentLetter` (src/domain/invoice-letter.ts), never here. */
  letter: InvoiceLetter;
  pointOfSale: number;
  /** Last authorized number + 1 (DECISIONES 11). */
  number: number;
  /** "YYYY-MM-DD", business date in Argentina. */
  issueDate: string;
  customer: {
    vatCondition: VatCondition;
    docType: CustomerDocType | null;
    docNumber: string | null;
  };
  /** What `calculateDocumentTotals` returned for the document items. */
  totals: Pick<DocumentTotals, "netAmount" | "vatAmount" | "total" | "vatBreakdown">;
  /** The voucher a credit or debit note adjusts (`documents.origin_id`). Null for invoices. */
  associatedVoucher?: AssociatedDocumentInput | null;
}

function assertInteger(value: number, min: number, max: number, name: string): void {
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${name} must be an integer between ${min} and ${max}, got ${String(value)}`);
  }
}

function assertIsoDate(value: string, name: string): void {
  if (!isIsoDate(value)) {
    throw new Error(`${name} must be a YYYY-MM-DD date, got "${value}"`);
  }
}

/**
 * ARCA document type and number of the customer, as they go in the request (and in the QR,
 * T15): no document -> 99 / "0".
 */
export function customerDocument(
  customer: AuthorizationDocumentInput["customer"],
): Pick<AuthorizationRequest["customer"], "docType" | "docNumber"> {
  const text = customer.docNumber?.trim() ?? "";
  if (customer.docType === null || text === "") {
    return { docType: ARCA_DOC_TYPES.none, docNumber: "0" };
  }
  if (customer.docType === "cuit") {
    const digits = normalizeCuit(text);
    if (digits === null || !isValidCuit(digits)) throw new DomainError("invalid_cuit");
    return { docType: arcaDocType("cuit"), docNumber: digits };
  }
  const digits = normalizeDni(text);
  if (digits === null) throw new DomainError("invalid_dni");
  return { docType: arcaDocType("dni"), docNumber: digits };
}

function vatLines(totals: AuthorizationDocumentInput["totals"]): VatAliquotLine[] {
  const lines = totals.vatBreakdown.map((line) => ({
    aliquotId: arcaVatAliquotId(normalizeVatRate(line.vatRate)),
    base: toMoneyString(line.netAmount),
    amount: toMoneyString(line.vatAmount),
  }));
  // A rate whose base is zero (an item at price 0) says nothing to ARCA.
  return lines
    .filter((line) => !(toDecimal(line.base).isZero() && toDecimal(line.amount).isZero()))
    .sort((a, b) => a.aliquotId - b.aliquotId);
}

function assertTotalsAddUp(totals: AuthorizationDocumentInput["totals"]): void {
  const net = sum(totals.vatBreakdown.map((line) => line.netAmount));
  const vat = sum(totals.vatBreakdown.map((line) => line.vatAmount));
  if (
    !net.equals(toDecimal(totals.netAmount)) ||
    !vat.equals(toDecimal(totals.vatAmount)) ||
    !net.plus(vat).equals(toDecimal(totals.total))
  ) {
    throw new Error(
      `Document totals do not add up: net ${totals.netAmount}, VAT ${totals.vatAmount}, total ${totals.total}`,
    );
  }
}

function associatedVoucher(input: AuthorizationDocumentInput): AssociatedVoucher[] {
  const origin = input.associatedVoucher ?? null;
  if (input.kind === "invoice") {
    if (origin !== null) throw new Error("An invoice has no associated voucher");
    return [];
  }
  if (origin === null) throw new DomainError("fiscal_associated_voucher_required");
  // A note carries the letter of the voucher it adjusts (DECISIONES 30).
  if (origin.letter !== input.letter || origin.kind === input.kind) {
    throw new DomainError("fiscal_associated_voucher_mismatch");
  }
  assertInteger(origin.pointOfSale, 1, MAX_POINT_OF_SALE, "associatedVoucher.pointOfSale");
  assertInteger(origin.number, 1, MAX_VOUCHER_NUMBER, "associatedVoucher.number");
  assertIsoDate(origin.issueDate, "associatedVoucher.issueDate");
  const issuerCuit = normalizeCuit(origin.issuerCuit);
  if (issuerCuit === null || !isValidCuit(issuerCuit)) {
    throw new Error(`associatedVoucher.issuerCuit is not a valid CUIT: "${origin.issuerCuit}"`);
  }
  return [
    {
      voucherType: arcaVoucherType(origin.kind, origin.letter),
      pointOfSale: origin.pointOfSale,
      number: origin.number,
      issueDate: origin.issueDate,
      issuerCuit,
    },
  ];
}

/**
 * Builds the request for `InvoiceAuthorizer.authorize` from plain document data.
 *
 * Throws `DomainError` for what a user can cause (`invalid_cuit`, `invalid_dni`,
 * `fiscal_customer_cuit_required` for an A voucher to a customer without CUIT,
 * `fiscal_associated_voucher_required` / `_mismatch` for notes) and a plain `Error` for
 * programmer errors (totals that do not add up, malformed numbers or dates).
 */
export function buildAuthorizationRequest(input: AuthorizationDocumentInput): AuthorizationRequest {
  assertInteger(input.pointOfSale, 1, MAX_POINT_OF_SALE, "pointOfSale");
  assertInteger(input.number, 1, MAX_VOUCHER_NUMBER, "number");
  assertIsoDate(input.issueDate, "issueDate");
  assertTotalsAddUp(input.totals);

  const document = customerDocument(input.customer);
  if (input.letter === "A" && document.docType !== ARCA_DOC_TYPES.cuit) {
    throw new DomainError("fiscal_customer_cuit_required");
  }

  const vat = vatLines(input.totals);
  return {
    voucherType: arcaVoucherType(input.kind, input.letter),
    pointOfSale: input.pointOfSale,
    number: input.number,
    issueDate: input.issueDate,
    concept: ARCA_CONCEPT_PRODUCTS,
    customer: {
      ...document,
      vatConditionId: arcaReceptorVatCondition(input.customer.vatCondition),
    },
    amounts: {
      netTaxed: toMoneyString(sum(vat.map((line) => line.base))),
      nonTaxed: toMoneyString(ZERO),
      exempt: toMoneyString(ZERO),
      vat: toMoneyString(sum(vat.map((line) => line.amount))),
      otherTaxes: toMoneyString(ZERO),
      total: toMoneyString(input.totals.total),
    },
    vat,
    associatedVouchers: associatedVoucher(input),
  };
}

// ---------------------------------------------------------------------------
// Consistency checks ARCA applies (used by the mock to reject like ARCA would).
// ---------------------------------------------------------------------------

/**
 * Tolerance between a VAT line and round(base x rate). ARCA's exact tolerance is not
 * published in a form we could verify; one cent is stricter than any value we have seen and
 * our totals are exact (DECISIONES 29), so a stricter mock never rejects a good document.
 */
export const VAT_LINE_TOLERANCE = "0.01";

export const REQUEST_ISSUES = [
  "total_mismatch",
  "net_mismatch",
  "vat_total_mismatch",
  "vat_line_mismatch",
  "class_a_requires_cuit",
  "receptor_condition_invalid",
  "associated_voucher_required",
  "associated_voucher_invalid",
  "invoice_with_associated_voucher",
  "invalid_doc_number",
] as const;
export type RequestIssue = (typeof REQUEST_ISSUES)[number];

function isMoney(value: string): boolean {
  return /^-?\d+(\.\d{1,2})?$/.test(value);
}

/**
 * What ARCA would reject in a request, without talking to it. Throws (programmer error) on
 * malformed values: non-integer numbers, dates or amounts that are not decimal strings.
 */
export function findRequestIssues(request: AuthorizationRequest): RequestIssue[] {
  assertInteger(request.pointOfSale, 1, MAX_POINT_OF_SALE, "pointOfSale");
  assertInteger(request.number, 1, MAX_VOUCHER_NUMBER, "number");
  assertIsoDate(request.issueDate, "issueDate");
  const amounts = Object.entries(request.amounts);
  for (const [name, value] of [
    ...amounts,
    ...request.vat.flatMap((line) => [
      ["vat.base", line.base],
      ["vat.amount", line.amount],
    ]),
  ]) {
    if (!isMoney(value ?? "")) throw new Error(`${name} is not an amount: "${String(value)}"`);
  }

  const issues: RequestIssue[] = [];
  const { amounts: a } = request;
  const total = sum([a.netTaxed, a.nonTaxed, a.exempt, a.vat, a.otherTaxes]);
  if (!total.equals(toDecimal(a.total))) issues.push("total_mismatch");
  if (!sum(request.vat.map((line) => line.base)).equals(toDecimal(a.netTaxed))) {
    issues.push("net_mismatch");
  }
  if (!sum(request.vat.map((line) => line.amount)).equals(toDecimal(a.vat))) {
    issues.push("vat_total_mismatch");
  }
  const tolerance = toDecimal(VAT_LINE_TOLERANCE);
  for (const line of request.vat) {
    const expected = roundMoney(multiply(line.base, vatRateOfAliquot(line.aliquotId)).dividedBy(100));
    if (expected.minus(toDecimal(line.amount)).abs().greaterThan(tolerance)) {
      issues.push("vat_line_mismatch");
      break;
    }
  }

  const { kind, letter } = voucherTypeInfo(request.voucherType);
  const { customer } = request;
  if (customer.docType === ARCA_DOC_TYPES.cuit && !isValidCuit(customer.docNumber)) {
    issues.push("invalid_doc_number");
  } else if (customer.docType === ARCA_DOC_TYPES.none && customer.docNumber !== "0") {
    issues.push("invalid_doc_number");
  }
  if (letter === "A" && customer.docType !== ARCA_DOC_TYPES.cuit) {
    issues.push("class_a_requires_cuit");
  }
  if (!RECEPTOR_CONDITIONS_BY_CLASS[letter].includes(customer.vatConditionId)) {
    issues.push("receptor_condition_invalid");
  }

  if (kind === "invoice") {
    if (request.associatedVouchers.length > 0) issues.push("invoice_with_associated_voucher");
  } else if (request.associatedVouchers.length === 0) {
    issues.push("associated_voucher_required");
  } else if (
    request.associatedVouchers.some(
      (origin) =>
        voucherTypeInfo(origin.voucherType).letter !== letter ||
        voucherTypeInfo(origin.voucherType).kind === kind ||
        origin.issueDate > request.issueDate,
    )
  ) {
    issues.push("associated_voucher_invalid");
  }
  return issues;
}
