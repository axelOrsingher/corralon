import { canAccessArea } from "./access";
import { addDaysToIsoDate } from "./reports";
import type { DocumentStatus, DocumentType, UserRole } from "./types";

/**
 * Which documents can be printed / sent as PDF. Pure, so pages (T14) can decide whether to
 * show the "PDF" and "WhatsApp" buttons with the same rule the PDF route applies.
 */

/** Days a quote's prices are valid, printed on the quote and said in its WhatsApp message. */
export const QUOTE_VALIDITY_DAYS = 7;

/**
 * Last day a quote's prices hold: the quote's date + `QUOTE_VALIDITY_DAYS`, that day included
 * (a quote of the 1st is valid through the 8th and expired from the 9th; DECISIONES 94).
 * `YYYY-MM-DD` in, `YYYY-MM-DD` out.
 */
export function quoteValidUntil(quoteDate: string): string {
  return addDaysToIsoDate(quoteDate, QUOTE_VALIDITY_DAYS);
}

/** A quote is expired from the day after `quoteValidUntil`. */
export function isQuoteExpired(quoteDate: string, today: string): boolean {
  return today > quoteValidUntil(quoteDate);
}

export const PDF_DOCUMENT_TYPES = ["quote", "delivery_note", "invoice", "credit_note"] as const;
export type PdfDocumentType = (typeof PDF_DOCUMENT_TYPES)[number];

export function isPdfDocumentType(type: DocumentType): type is PdfDocumentType {
  return (PDF_DOCUMENT_TYPES as readonly string[]).includes(type);
}

/**
 * Why a document has no PDF, or null when it has one:
 * - `unsupported_type`: orders, debit notes and receipts have no layout yet.
 * - `fiscal_not_authorized`: an invoice or credit note without CAE does not exist for the
 *   customer (CLAUDE.md), whether it is a draft, pending CAE or was rejected (voided).
 * - `voided`: a voided quote or delivery note is not handed out again.
 *
 * Drafts of quotes and delivery notes do print, marked as drafts (to check them before
 * issuing).
 */
export type PdfUnavailableReason = "unsupported_type" | "fiscal_not_authorized" | "voided";

export function pdfUnavailableReason(
  type: DocumentType,
  status: DocumentStatus,
): PdfUnavailableReason | null {
  if (!isPdfDocumentType(type)) return "unsupported_type";
  if (type === "invoice" || type === "credit_note") {
    return status === "authorized" ? null : "fiscal_not_authorized";
  }
  return status === "voided" ? "voided" : null;
}

/**
 * Who sees which document's PDF: counter and admin every type (receipts included); the
 * warehouse only delivery notes (it prepares and hands out goods and never sees prices, T18).
 * The PDF route answers 404 otherwise; pages use it to show or hide the button.
 */
export function canSeeDocumentPdf(role: UserRole, type: DocumentType): boolean {
  if (canAccessArea(role, "counter")) return true;
  return canAccessArea(role, "warehouse") && type === "delivery_note";
}

/**
 * Whether an authorized fiscal document prints as DEMO ("not valid as an invoice"). It follows
 * who authorized it, not today's `ARCA_MODE`: a CAE the mock authorizer issued (it is in the
 * mock's voucher store) is always demo, even after switching to the real authorizer; a CAE from
 * ARCA's homologation environment is demo too; only a real production CAE is not.
 * Since migration 0005 the attempt that got the CAE records its authorizer and environment
 * (`recorded`, DECISIONES 65): when present it decides; the inference (mock store, today's
 * `ARCA_ENV`) is only the fallback for attempts written before (DECISIONES 61).
 */
export function isDemoAuthorization(input: {
  /** The CAE / number is in `arca_mock_vouchers`. */
  issuedByMock: boolean;
  /** `ARCA_ENV` of the real authorizer. */
  realEnvironment: "homologation" | "production";
  /** Authorizer and environment stored on the authorized attempt; null / absent on old rows. */
  recorded?: {
    authorizer: "mock" | "real";
    environment: "homologation" | "production" | null;
  } | null;
}): boolean {
  if (input.recorded) {
    return input.recorded.authorizer === "mock" || input.recorded.environment !== "production";
  }
  return input.issuedByMock || input.realEnvironment === "homologation";
}

/** App path of a document's PDF (route `src/app/(app)/documentos/[id]/pdf`). */
export function documentPdfPath(documentId: number): string {
  return `/documentos/${documentId}/pdf`;
}
