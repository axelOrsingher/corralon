import { DomainError } from "./errors";
import type {
  DocumentLetter,
  DocumentType,
  InvoiceLetter,
  MonotaxInvoiceLetter,
  VatCondition,
} from "./types";

/** What every fiscal document needs to know about the issuer. */
export interface IssuerConfig {
  /** `company.vat_condition`. Only a vat_registered issuer is supported. */
  companyVatCondition: VatCondition;
}

export interface InvoiceLetterConfig extends IssuerConfig {
  /** `company.monotax_invoice_letter` (DECISIONES 19). */
  monotaxInvoiceLetter: MonotaxInvoiceLetter;
}

function assertIssuer({ companyVatCondition }: IssuerConfig): void {
  if (companyVatCondition !== "vat_registered") {
    throw new DomainError("issuer_not_vat_registered");
  }
}

/**
 * Letter of an INVOICE. It is decided by the customer's VAT condition, never by the seller:
 * vat_registered -> A, final_consumer and vat_exempt -> B, monotax -> company config.
 *
 * Credit and debit notes do not use this rule: see `adjustmentNoteLetter`.
 */
export function invoiceLetter(
  customerVatCondition: VatCondition,
  config: InvoiceLetterConfig,
): InvoiceLetter {
  assertIssuer(config);
  switch (customerVatCondition) {
    case "vat_registered":
      return "A";
    case "monotax":
      return config.monotaxInvoiceLetter;
    case "final_consumer":
    case "vat_exempt":
      return "B";
  }
}

/**
 * Letter of a credit or debit note: the letter of the document it reverts or adjusts
 * (`documents.origin_id`), whatever the customer's VAT condition or the company config are
 * today. A note over an A invoice is A even if the customer has since become monotax.
 *
 * Throws `invalid_origin_letter` when there is no origin or it is not a fiscal document (X).
 */
export function adjustmentNoteLetter(
  originLetter: DocumentLetter | null,
  config: IssuerConfig,
): InvoiceLetter {
  assertIssuer(config);
  if (originLetter !== "A" && originLetter !== "B") {
    throw new DomainError("invalid_origin_letter");
  }
  return originLetter;
}

export interface DocumentLetterInput extends InvoiceLetterConfig {
  customerVatCondition: VatCondition;
  /**
   * Letter of the origin document (`documents.origin_id`), null when there is none.
   * It decides the letter of credit and debit notes and is ignored by every other type.
   */
  originLetter: DocumentLetter | null;
}

/**
 * Letter of any document:
 * - quote, order, delivery note, receipt (non-fiscal): X.
 * - invoice: by the customer's VAT condition (`invoiceLetter`).
 * - credit note, debit note: the letter of the origin document (`adjustmentNoteLetter`).
 */
export function documentLetter(type: DocumentType, input: DocumentLetterInput): DocumentLetter {
  switch (type) {
    case "invoice":
      return invoiceLetter(input.customerVatCondition, input);
    case "credit_note":
    case "debit_note":
      return adjustmentNoteLetter(input.originLetter, input);
    case "quote":
    case "order":
    case "delivery_note":
    case "receipt":
      return "X";
  }
}
