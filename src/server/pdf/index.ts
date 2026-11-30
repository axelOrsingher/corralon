// PDFs of documents (T15): quote, delivery note, invoice and credit note, A4, with the ARCA
// QR. Server only: `@react-pdf/renderer` runs in Node route handlers (no headless browser).
// Rules in docs/DECISIONES.md (T15 entries).
import "server-only";

export { DocumentPdfError, type DocumentPdfErrorCode } from "./errors";
export { QUOTE_VALIDITY_DAYS } from "@/domain/document-pdf";
export {
  toPrintableDocument,
  type AuthorizedVoucher,
  type PrintableCompanyInput,
  type PrintableOptions,
  type PrintableSource,
} from "./printable";
export {
  buildDocumentPdf,
  getAuthorizedVoucher,
  isIssuedByMock,
  type BuildDocumentPdfOptions,
} from "./load";
export {
  grossIncomeText,
  pdfFileName,
  qrImageDataUrl,
  referenceText,
  renderDocumentPdf,
  sanitizePrintable,
} from "./render";
export { pdfErrorResponse, pdfTextResponse } from "./responses";
export { PDF_FONT_FAMILY, registerPdfFonts, sanitizePdfText } from "./fonts";
export { breakAnywhere, hyphenateForPdf } from "./text";
export type * from "./types";
// Current account PDFs (T16): receipt and account statement.
export {
  ageText,
  receiptPdfFileName,
  renderReceiptPdf,
  renderStatementPdf,
  statementPdfFileName,
  toPrintableReceipt,
  toPrintableStatement,
  type PrintableReceipt,
  type PrintableStatement,
} from "./account";
