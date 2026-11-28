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
