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
  // Importer (T09). `supplier_not_found` and `unit_not_found` are shared.
  "import_preview_stale",
  "import_has_errors",
  "import_vat_question_required",
  "import_decimal_separator_required",
  "import_supplier_required",
  // Documents (T10). `customer_not_found`, `article_not_found`, `price_list_not_found` and
  // `article_description_too_long` are shared.
  "document_not_found",
  "customer_inactive",
  "article_inactive",
  "article_without_price",
  "invalid_date",
  "invalid_conversion",
  "conversion_item_not_found",
  "conversion_quantity_exceeded",
  "nothing_left_to_convert",
  "document_type_not_available",
  "derived_document_customer_locked",
  "derived_document_item_locked",
  "document_notes_too_long",
  "invalid_date_filter",
  // ARCA request builder (T13). `invalid_cuit` and `invalid_dni` are shared.
  "fiscal_customer_cuit_required",
  "fiscal_associated_voucher_required",
  "fiscal_associated_voucher_mismatch",
  // Invoicing (T11).
  "invalid_payment_term",
  "fiscal_sequence_busy",
  "fiscal_data_changed",
  "document_not_fiscal",
  // Delivery notes and stock (T12). `document_not_found`, `invalid_quantity` and
  // `document_notes_too_long` are shared.
  "not_a_delivery_note",
  "stockpile_delivery_not_available",
  "void_reason_required",
  "invalid_delivery_selection",
  "returns_exceed_delivered",
  "delivery_note_has_returns",
  // Receipts and current account (T16). `document_not_found`, `customer_not_found`,
  // `invalid_date` and `void_reason_required` (T12) are shared.
  "receipt_without_payments",
  "too_many_payment_lines",
  "invalid_payment_method",
  "invalid_payment_amount",
  "payment_reference_too_long",
  "too_many_application_lines",
  "applications_required",
  "invalid_application_amount",
  "duplicate_application",
  "application_document_invalid",
  "application_exceeds_open_amount",
  "applications_exceed_receipt",
  "receipt_not_found",
  "receipt_voided",
  "void_reason_too_long",
  "cash_payments_require_cash_term",
  "cash_payments_total_mismatch",
  "payment_amount_too_large",
  "receipt_total_too_large",
  "receipt_credit_already_used",
  "receipt_date_out_of_range",
  "invalid_date_range",
  // Stockpiles (T17). `invalid_quantity`, `document_without_items`, `void_reason_required` and
  // `customer_not_found` are shared.
  "stockpile_delivery_exceeds_pending",
  "stockpile_invalid_origin",
  "stockpile_origin_already_delivered",
  "stockpile_flag_mismatch",
  "stockpile_credit_exceeds_pending",
  "stockpile_nothing_pending",
  "not_a_stockpile_delivery",
  "stockpile_credit_returns_goods",
  "stockpile_invalid_target",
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
