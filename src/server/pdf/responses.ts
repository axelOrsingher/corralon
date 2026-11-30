import { domainErrorKey, isDomainError } from "@/domain/errors";
import { t, type TranslationKey } from "@/i18n/es";

import { DocumentPdfError } from "./errors";

/** Plain-text Spanish answer of the PDF route, never cached. */
export function pdfTextResponse(status: number, key: TranslationKey | { text: string }): Response {
  return new Response(typeof key === "string" ? t(key) : key.text, {
    status,
    headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" },
  });
}

/**
 * The route's answer to an error while building the PDF, or null for an unexpected one (it
 * goes up as a 500): a document without PDF (`DocumentPdfError`) is 409, with its reason; a
 * business rule that stops the printout (`DomainError`: company not configured, invalid stored
 * data) is 422 with its own Spanish message.
 */
export function pdfErrorResponse(error: unknown): Response | null {
  if (error instanceof DocumentPdfError) return pdfTextResponse(409, `pdf.errors.${error.code}`);
  if (isDomainError(error)) {
    return pdfTextResponse(422, {
      text: t("pdf.errors.domain", { message: t(domainErrorKey(error.code), error.params) }),
    });
  }
  return null;
}
