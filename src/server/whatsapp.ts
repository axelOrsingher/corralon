import "server-only";

import { formatDocumentNumber } from "@/domain/document-conversion";
import {
  QUOTE_VALIDITY_DAYS,
  documentPdfPath,
  isPdfDocumentType,
  pdfUnavailableReason,
} from "@/domain/document-pdf";
import { formatMoney } from "@/domain/money";
import { buildWhatsAppLink } from "@/domain/whatsapp";
import { t } from "@/i18n/es";
import { getAppBaseUrl } from "@/server/env";
import type { DocumentDetail } from "@/server/services/documents";

/**
 * "Send by WhatsApp" for a document (T15): a wa.me link to the customer's phone with a
 * message in Spanish. wa.me cannot attach files, so the message carries the link to the PDF
 * route (`APP_BASE_URL` + `/documentos/<id>/pdf`), which still asks for login: a public signed
 * link is a follow-up (DECISIONES).
 */

export type WhatsAppSource = Pick<
  DocumentDetail,
  "id" | "type" | "letter" | "pointOfSale" | "number" | "status" | "total"
> & { customer: Pick<DocumentDetail["customer"], "legalName" | "phone"> };

/**
 * Why there is no link: the document has no PDF yet (`not_shareable`: an invoice without CAE,
 * a voided quote...), the customer has no phone, or it is not a usable number.
 */
export type WhatsAppUnavailableReason = "not_shareable" | "no_phone" | "invalid_phone";

export type DocumentWhatsAppLink =
  | { ok: true; url: string; message: string }
  | { ok: false; reason: WhatsAppUnavailableReason; /** Spanish, for a tooltip. */ text: string };

export interface DocumentWhatsAppOptions {
  /** Default: `getAppBaseUrl()` (env `APP_BASE_URL`). Null: the message goes without link. */
  appBaseUrl?: string | null;
  /** Signs the message ("Saludos," and the company name). */
  companyName?: string | null;
}

/** "Factura B 0003-00000123", "presupuesto 0001-00000012": what the message calls it. */
function documentLabel(source: WhatsAppSource): string {
  const number =
    source.number === null ? "" : ` ${formatDocumentNumber(source.pointOfSale, source.number)}`;
  const letter = source.letter === "X" ? "" : ` ${source.letter}`;
  const name = isPdfDocumentType(source.type)
    ? t(`whatsapp.documentNames.${source.type}`)
    : source.type;
  return `${name}${letter}${number}`;
}

/** The Spanish message for a document; `pdfUrl` null leaves the link line out. */
export function buildDocumentWhatsAppMessage(
  source: WhatsAppSource,
  { pdfUrl, companyName }: { pdfUrl: string | null; companyName?: string | null },
): string {
  const params = {
    document: documentLabel(source),
    total: formatMoney(source.total),
    days: QUOTE_VALIDITY_DAYS,
  };
  const body = isPdfDocumentType(source.type)
    ? t(`whatsapp.messages.${source.type}`, params)
    : t("whatsapp.messages.other", params);
  const lines = [t("whatsapp.messages.greeting", { name: source.customer.legalName.trim() }), body];
  if (pdfUrl !== null) lines.push(t("whatsapp.messages.link", { url: pdfUrl }));
  if (companyName) lines.push(t("whatsapp.messages.signature", { company: companyName }));
  return lines.join("\n");
}

/**
 * The wa.me link of a document, or why there is none (with the Spanish text to show on the
 * disabled button). Pass the result's `url` (or null) to `WhatsAppButton`.
 */
export function documentWhatsAppLink(
  source: WhatsAppSource,
  options: DocumentWhatsAppOptions = {},
): DocumentWhatsAppLink {
  // A draft prints (to check it) but is not sent to the customer.
  if (source.status === "draft" || pdfUnavailableReason(source.type, source.status) !== null) {
    return { ok: false, reason: "not_shareable", text: t("whatsapp.unavailable.not_shareable") };
  }
  const baseUrl = options.appBaseUrl === undefined ? getAppBaseUrl() : options.appBaseUrl;
  const message = buildDocumentWhatsAppMessage(source, {
    pdfUrl: baseUrl === null ? null : `${baseUrl.replace(/\/+$/, "")}${documentPdfPath(source.id)}`,
    companyName: options.companyName,
  });
  const link = buildWhatsAppLink({ phone: source.customer.phone, message });
  if (link.ok) return { ok: true, url: link.url, message };
  return link.reason === "empty"
    ? { ok: false, reason: "no_phone", text: t("whatsapp.unavailable.no_phone") }
    : {
        ok: false,
        reason: "invalid_phone",
        text: t("whatsapp.unavailable.invalid_phone", { phone: source.customer.phone ?? "" }),
      };
}
