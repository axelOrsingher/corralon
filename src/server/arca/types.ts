/**
 * Contract between the invoicing service (T11) and whoever authorizes fiscal documents:
 * the mock (demo and tests) or ARCA's WSFEv1 (real client, off by default). Independent of
 * the database. See docs/ARCA.md.
 *
 * Amounts are canonical decimal strings ("1234.50"), never JS numbers. Dates are
 * "YYYY-MM-DD" (business date in Argentina); the WSFE client converts them to "yyyymmdd".
 */

/** ARCA "tipo de comprobante" codes for the vouchers we issue (WSFE `CbteTipo`). */
export const ARCA_VOUCHER_TYPES = {
  invoice_A: 1,
  debit_note_A: 2,
  credit_note_A: 3,
  invoice_B: 6,
  debit_note_B: 7,
  credit_note_B: 8,
} as const;
export type ArcaVoucherType = (typeof ARCA_VOUCHER_TYPES)[keyof typeof ARCA_VOUCHER_TYPES];

/** ARCA document type of the customer (WSFE `DocTipo`): 80 CUIT, 96 DNI, 99 no document. */
export const ARCA_DOC_TYPES = { cuit: 80, dni: 96, none: 99 } as const;
export type ArcaDocType = (typeof ARCA_DOC_TYPES)[keyof typeof ARCA_DOC_TYPES];

/**
 * "Condición frente al IVA del receptor" (WSFE `CondicionIVAReceptorId`, introduced by
 * RG 5616, issued in 2024 and mandatory from 2025). Only the values our `vat_condition` maps to; the full table is returned by
 * `FEParamGetCondicionIvaReceptor` (1 RI, 4 exento, 5 consumidor final, 6 monotributo,
 * 7 no categorizado, 8/9 exterior, 10 liberado, 13 monotributo social, 15 no alcanzado,
 * 16 monotributo trabajador independiente promovido).
 */
export const ARCA_RECEPTOR_VAT_CONDITIONS = {
  vat_registered: 1,
  vat_exempt: 4,
  final_consumer: 5,
  monotax: 6,
} as const;
export type ArcaReceptorVatCondition =
  (typeof ARCA_RECEPTOR_VAT_CONDITIONS)[keyof typeof ARCA_RECEPTOR_VAT_CONDITIONS];

/** ARCA VAT aliquot ids (WSFE `AlicIva.Id`) of the rates we support. */
export const ARCA_VAT_ALIQUOTS = { "0": 3, "10.5": 4, "21": 5, "27": 6 } as const;
export type ArcaVatAliquotId = (typeof ARCA_VAT_ALIQUOTS)[keyof typeof ARCA_VAT_ALIQUOTS];

/** WSFE `Concepto`: 1 products. Services (2, 3) need service dates and are not supported. */
export const ARCA_CONCEPT_PRODUCTS = 1;

export interface VoucherKey {
  pointOfSale: number;
  voucherType: ArcaVoucherType;
}

export interface VatAliquotLine {
  aliquotId: ArcaVatAliquotId;
  /** Net base taxed at this rate. */
  base: string;
  /** VAT of this rate: round(base x rate). */
  amount: string;
}

export interface AssociatedVoucher {
  voucherType: ArcaVoucherType;
  pointOfSale: number;
  number: number;
  /** "YYYY-MM-DD". */
  issueDate: string;
  /** CUIT of the issuer of the associated voucher (ours), 11 digits. */
  issuerCuit: string;
}

export interface AuthorizationRequest {
  voucherType: ArcaVoucherType;
  pointOfSale: number;
  /** The number to authorize: last authorized + 1. */
  number: number;
  /** "YYYY-MM-DD". */
  issueDate: string;
  concept: typeof ARCA_CONCEPT_PRODUCTS;
  customer: {
    docType: ArcaDocType;
    /** Digits only; "0" when `docType` is 99. */
    docNumber: string;
    vatConditionId: ArcaReceptorVatCondition;
  };
  amounts: {
    /** ImpNeto: net taxed at any rate (0 % included). */
    netTaxed: string;
    /** ImpTotConc: not taxed. */
    nonTaxed: string;
    /** ImpOpEx: exempt. */
    exempt: string;
    /** ImpIVA: sum of `vat[].amount`. */
    vat: string;
    /** ImpTrib: other taxes (always 0 for now: no perceptions in the MVP). */
    otherTaxes: string;
    /** ImpTotal = netTaxed + nonTaxed + exempt + vat + otherTaxes. */
    total: string;
  };
  /** One line per rate, ascending by aliquot id. Empty only when nothing is taxed. */
  vat: VatAliquotLine[];
  /** Mandatory for credit and debit notes (the voucher they adjust), empty for invoices. */
  associatedVouchers: AssociatedVoucher[];
}

export interface ArcaMessage {
  code: number;
  message: string;
}

export type UnavailableReason =
  /** No answer (not even the response headers) within the timeout. */
  | "timeout"
  /**
   * DNS, connection refused/reset, TLS... before any response arrived. The request may or may
   * not have reached ARCA (a reset after sending the body looks the same): unknown outcome.
   */
  | "network"
  /**
   * ARCA started answering (response headers received, so it DID get the request) but the
   * connection broke or timed out while reading the body. The most likely case of "ARCA
   * authorized it and we lost the answer".
   */
  | "response_interrupted"
  /** HTTP status that is not a SOAP answer (5xx, 404 from a proxy...). */
  | "http_error"
  /** WSAA still has a valid ticket for this certificate that we lost (see docs/ARCA.md). */
  | "wsaa_already_authenticated"
  /** Any other WSAA fault (expired/untrusted certificate, clock skew...): configuration. */
  | "wsaa_fault"
  /** SOAP fault from WSFE (malformed request) or token rejected after renewing it. */
  | "wsfe_fault"
  /** WSFE answered with an internal error (codes 500-502). */
  | "service_error"
  /** The answer could not be understood. */
  | "invalid_response"
  /** Failure injected in the mock (ARCA_MOCK_FAIL or programmatic). */
  | "mock_failure";

export type AuthorizationResult =
  | {
      status: "authorized";
      cae: string;
      /** "YYYY-MM-DD". */
      caeDueDate: string;
      number: number;
      observations: ArcaMessage[];
    }
  | {
      /**
       * Explicit rejection by ARCA of THIS request: ARCA did not authorize it. On a FIRST
       * attempt the number was not used and the document can be voided. On a RE-SEND after an
       * `unavailable` it proves nothing about the earlier attempt (a 10016 "number out of
       * sequence" is exactly what a re-send of an already authorized number gets): voiding
       * is only allowed after `queryVoucher(attemptedNumber)` returned null. See the
       * contract on `InvoiceAuthorizer`.
       */
      status: "rejected";
      errors: ArcaMessage[];
      observations: ArcaMessage[];
    }
  | {
      /**
       * ARCA did not answer (or answered something we cannot trust). The document stays
       * `pending_cae`. ARCA may still have authorized it: before re-sending, renumbering or
       * voiding, the caller MUST `queryVoucher(attemptedNumber)` (DECISIONES 30).
       */
      status: "unavailable";
      reason: UnavailableReason;
      /** Technical detail for logs and the admin; not for the counter. */
      detail?: string;
    };

/** An authorized voucher as ARCA has it (FECompConsultar). */
export interface VoucherLookup {
  voucherType: ArcaVoucherType;
  pointOfSale: number;
  number: number;
  issueDate: string;
  customerDocType: number;
  customerDocNumber: string;
  total: string;
  netTaxed: string;
  vat: string;
  cae: string;
  caeDueDate: string;
}

/**
 * Who authorizes fiscal documents. The CALLER (invoicing service, T11) must follow this
 * contract; nothing here can enforce it, and breaking it can issue two invoices for one sale
 * or void an invoice ARCA did authorize:
 *
 * (a) Persist before sending. Before calling `authorize`, store (in our DB, committed) the
 *     attempted number and the request as sent (at least date, total, customer doc type and
 *     number; the whole request is best), so a crash or a lost answer can be recognised later.
 * (b) After ANY `unavailable` (and after a crash between (a) and the answer), call
 *     `queryVoucher(attemptedNumber)` before anything else. Found and `isSameVoucher(found,
 *     attemptedRequest)` → take its CAE, do not re-send. Found but not ours → the number was
 *     taken by someone else: renumber. Null → re-send.
 * (c) A `rejected` answer to a RE-SEND does not allow voiding by itself: void only after a
 *     successful `queryVoucher(attemptedNumber)` returned null.
 * (d) Never use `getLastAuthorizedNumber() + 1` as the retry number without (b): if the lost
 *     attempt was authorized, that sends a second invoice for the same sale.
 * (e) Dates: ARCA rejects (10016) an issue date earlier than the last authorized one of the
 *     same point of sale and type, and for products a date more than 5 days away from today.
 *     A document still pending on a later day must be RE-DATED to the retry day before
 *     re-sending (and the new request persisted as in (a)); `isSameVoucher` is compared
 *     against the request of the attempt being checked, not the re-dated one.
 * (f) Serialize `getLastAuthorizedNumber` → `authorize` per (point of sale, voucher type)
 *     across processes (e.g. a DB lock), or two invoices ask for the same number.
 */
export interface InvoiceAuthorizer {
  /** "mock" or "real", for logs and the admin screen. */
  readonly mode: "mock" | "real";
  /**
   * ARCA environment of the real authorizer (`homologation` / `production`); absent for the
   * mock. Recorded on every authorization attempt (T17, DECISIONES 65) so the PDF DEMO legend
   * follows who authorized.
   */
  readonly environment?: "homologation" | "production";
  /**
   * Worst-case duration of ONE call of this authorizer, in ms (for the real client, every
   * round of WSAA login + WSFE call it may make, each bounded by ARCA_TIMEOUT_MS). The caller
   * derives its sequence lease (f) from it so the lease outlives a call in flight. Omitted:
   * calls are effectively instant (mock).
   */
  readonly maxCallMs?: number;
  /**
   * Last number ARCA authorized for that point of sale and voucher type (0 when none).
   * Throws `ArcaUnavailableError` when ARCA cannot be reached and `ArcaRequestError` when it
   * answers with errors (point of sale not enabled, ...).
   */
  getLastAuthorizedNumber(key: VoucherKey): Promise<number>;
  /**
   * Never throws for ARCA outcomes; only for programmer errors (malformed request). The
   * caller must have persisted the attempt first (contract (a)). `issueDate` must not be
   * earlier than the last authorized date and, for products, within 5 days of today (e).
   */
  authorize(request: AuthorizationRequest): Promise<AuthorizationResult>;
  /**
   * The authorized voucher with that number, or null when ARCA has no such voucher.
   * Throws `ArcaUnavailableError` / `ArcaRequestError` like `getLastAuthorizedNumber`
   * (a throw is NOT "not found": nothing may be voided or renumbered on a throw).
   */
  queryVoucher(key: VoucherKey & { number: number }): Promise<VoucherLookup | null>;
}

/** ARCA could not be reached; whatever was asked is unknown. */
export class ArcaUnavailableError extends Error {
  readonly reason: UnavailableReason;
  readonly detail: string | undefined;

  constructor(reason: UnavailableReason, detail?: string) {
    super(detail ? `ARCA unavailable (${reason}): ${detail}` : `ARCA unavailable (${reason})`);
    this.name = "ArcaUnavailableError";
    this.reason = reason;
    this.detail = detail;
  }
}

/** ARCA answered a query with errors (not used by `authorize`, which returns "rejected"). */
export class ArcaRequestError extends Error {
  readonly errors: ArcaMessage[];

  constructor(errors: ArcaMessage[]) {
    super(`ARCA answered with errors: ${errors.map((e) => `${e.code} ${e.message}`).join("; ")}`);
    this.name = "ArcaRequestError";
    this.errors = errors;
  }
}

export function isArcaUnavailableError(error: unknown): error is ArcaUnavailableError {
  return error instanceof ArcaUnavailableError;
}
