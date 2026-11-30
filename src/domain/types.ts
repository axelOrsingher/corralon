/**
 * Shared enums as string-literal unions (values documented in docs/MODELO-DATOS.md).
 * This file is the single source of the literals: the pg enums of the DB schema are built
 * from these tuples (src/server/db/schema/enums.ts), so adding or reordering a value here
 * changes the database and needs a migration (`pnpm db:generate`).
 */

export const USER_ROLES = ["admin", "counter", "warehouse"] as const;
export type UserRole = (typeof USER_ROLES)[number];

export const VAT_CONDITIONS = [
  "vat_registered",
  "monotax",
  "final_consumer",
  "vat_exempt",
] as const;
export type VatCondition = (typeof VAT_CONDITIONS)[number];

export const CUSTOMER_DOC_TYPES = ["cuit", "dni"] as const;
export type CustomerDocType = (typeof CUSTOMER_DOC_TYPES)[number];

export const PRICE_LIST_TYPES = ["margin", "fixed"] as const;
export type PriceListType = (typeof PRICE_LIST_TYPES)[number];

export const PRICE_HISTORY_SOURCES = ["manual", "import", "bulk"] as const;
export type PriceHistorySource = (typeof PRICE_HISTORY_SOURCES)[number];

export const DOCUMENT_TYPES = [
  "quote",
  "order",
  "delivery_note",
  "invoice",
  "credit_note",
  "debit_note",
  "receipt",
] as const;
export type DocumentType = (typeof DOCUMENT_TYPES)[number];

/** Documents authorized by ARCA (they get a CAE). */
export const FISCAL_DOCUMENT_TYPES = ["invoice", "credit_note", "debit_note"] as const;
export type FiscalDocumentType = (typeof FISCAL_DOCUMENT_TYPES)[number];

export const DOCUMENT_LETTERS = ["A", "B", "X"] as const;
export type DocumentLetter = (typeof DOCUMENT_LETTERS)[number];

/** Letters a fiscal document can have. */
export type InvoiceLetter = Exclude<DocumentLetter, "X">;

/** Values of `company.monotax_invoice_letter` (DECISIONES 19). */
export const MONOTAX_INVOICE_LETTERS = ["A", "B"] as const;
export type MonotaxInvoiceLetter = (typeof MONOTAX_INVOICE_LETTERS)[number];

export const DOCUMENT_STATUSES = [
  "draft",
  "issued",
  "pending_cae",
  "authorized",
  "voided",
] as const;
export type DocumentStatus = (typeof DOCUMENT_STATUSES)[number];

export const STOCK_MOVEMENT_REASONS = [
  "delivery_note",
  "purchase",
  "adjustment",
  "return",
  "opening",
] as const;
export type StockMovementReason = (typeof STOCK_MOVEMENT_REASONS)[number];

export const PAYMENT_METHODS = ["cash", "transfer", "check", "card"] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

/**
 * How an invoice is paid (T11 stores it, T16 issues the receipt): `cash` = a receipt cancels it
 * in the same step (DECISIONES 8), `account` = it stays as a debit in the current account.
 */
export const PAYMENT_TERMS = ["cash", "account"] as const;
export type PaymentTerm = (typeof PAYMENT_TERMS)[number];

/**
 * Outcome of one attempt to authorize a fiscal document (`document_authorization_attempts`):
 * `sent` = persisted before calling the authorizer and no answer recorded yet (in flight, or the
 * process died: treat as unknown); `not_sent` = ARCA could not be reached before sending
 * (last number or a verification query failed), nothing was asked.
 */
export const AUTHORIZATION_OUTCOMES = [
  "sent",
  "authorized",
  "rejected",
  "unavailable",
  "not_sent",
] as const;
export type AuthorizationOutcome = (typeof AUTHORIZATION_OUTCOMES)[number];

/**
 * What a later `queryVoucher` said about an attempt whose outcome was unknown: `ours` = ARCA
 * has it (its CAE was adopted), `other` = that number holds someone else's voucher, `absent` =
 * ARCA does not have it.
 */
export const AUTHORIZATION_VERIFICATIONS = ["ours", "other", "absent"] as const;
export type AuthorizationVerification = (typeof AUTHORIZATION_VERIFICATIONS)[number];

/**
 * Which `InvoiceAuthorizer` made an authorization attempt (T17, DECISIONES 65): the mock (demo)
 * or the real WSAA + WSFE client. Stored on the attempt so the PDF DEMO legend follows who
 * authorized, not today's configuration.
 */
export const AUTHORIZER_KINDS = ["mock", "real"] as const;
export type AuthorizerKind = (typeof AUTHORIZER_KINDS)[number];

/** ARCA environment of the real authorizer (null on the attempt for the mock). */
export const ARCA_ENVIRONMENTS = ["homologation", "production"] as const;
export type ArcaEnvironmentKind = (typeof ARCA_ENVIRONMENTS)[number];

/** Supported VAT rates, in percent, in canonical form (no trailing zeros). */
export const VAT_RATES = ["0", "10.5", "21", "27"] as const;
export type VatRate = (typeof VAT_RATES)[number];

export function isFiscalDocumentType(type: DocumentType): type is FiscalDocumentType {
  return (FISCAL_DOCUMENT_TYPES as readonly string[]).includes(type);
}
