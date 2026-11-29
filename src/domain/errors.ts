/**
 * Errors thrown by domain code. They carry a stable `code` instead of a user-facing text:
 * the Spanish message for each code lives in `src/i18n/es.ts` under `domainErrors`
 * and is resolved by the caller with `t(domainErrorKey(error.code), error.params)`.
 */
export const DOMAIN_ERROR_CODES = [
  "invalid_number",
  "invalid_quantity",
  "invalid_unit_price",
  "invalid_discount",
  "unsupported_vat_rate",
  "document_without_items",
  "issuer_not_vat_registered",
  "invalid_origin_letter",
  "invalid_status_transition",
  "authorized_document_requires_credit_note",
  "document_not_editable",
  "invalid_cuit",
  "invalid_dni",
  // Customers and suppliers (T07).
  "legal_name_required",
  "invalid_email",
  "cuit_required",
  "doc_type_required",
  "duplicate_doc_number",
  "customer_not_found",
  "generic_customer_protected",
  "generic_customer_name_reserved",
  "price_list_not_found",
  "supplier_not_found",
  "duplicate_supplier_tax_id",
  // Articles and prices (T06). `price_list_not_found` and `supplier_not_found` are shared.
  "invalid_amount",
  "invalid_percentage",
  "bulk_preview_stale",
  "article_not_found",
  "article_code_required",
  "article_code_too_long",
  "article_description_required",
  "article_description_too_long",
  "article_code_taken",
  "unit_not_found",
  "category_not_found",
  "price_list_not_fixed",
  "company_not_configured",
] as const;

export type DomainErrorCode = (typeof DOMAIN_ERROR_CODES)[number];

export type DomainErrorParams = Record<string, string | number>;

export class DomainError extends Error {
  readonly code: DomainErrorCode;
  /** Values for the `{placeholders}` of the translated message. */
  readonly params: DomainErrorParams;

  constructor(code: DomainErrorCode, params: DomainErrorParams = {}) {
    super(code);
    this.name = "DomainError";
    this.code = code;
    this.params = params;
  }
}

export function isDomainError(error: unknown): error is DomainError {
  return error instanceof DomainError;
}

/** Translation key of the message for a domain error code. */
export function domainErrorKey<C extends DomainErrorCode>(code: C): `domainErrors.${C}` {
  return `domainErrors.${code}`;
}
