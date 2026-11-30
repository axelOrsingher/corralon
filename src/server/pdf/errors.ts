import type { PdfUnavailableReason } from "@/domain/document-pdf";

/**
 * A document that cannot be printed (`pdfUnavailableReason`), or data that a fiscal PDF needs
 * and is missing (`missing_authorization`: authorized but without CAE, its due date or
 * number). The Spanish text of each code is `pdf.errors.<code>` in src/i18n/es.ts.
 */
export type DocumentPdfErrorCode = PdfUnavailableReason | "missing_authorization";

export class DocumentPdfError extends Error {
  readonly code: DocumentPdfErrorCode;

  constructor(code: DocumentPdfErrorCode) {
    super(`Document PDF not available: ${code}`);
    this.name = "DocumentPdfError";
    this.code = code;
  }
}
