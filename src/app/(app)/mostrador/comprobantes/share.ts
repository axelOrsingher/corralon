import "server-only";

import type { WhatsAppLinkView } from "@/components/documents/outcomes";
import { documentPdfPath, pdfUnavailableReason } from "@/domain/document-pdf";
import { t } from "@/i18n/es";
import type { Db } from "@/server/db/types";
import { getCompanySettings } from "@/server/services/company";
import { type DocumentDetail, getDocument } from "@/server/services/documents";
import { documentWhatsAppLink } from "@/server/whatsapp";

import { documentPath } from "./paths";

/** Where a document can be opened, printed and sent from the counter (T14). */
export interface ShareLinks {
  pointOfSale: number;
  detailHref: string;
  /** The PDF route, or null when it has none (a fiscal document without CAE, voided...). */
  pdfHref: string | null;
  /** Why there is no PDF (Spanish), when `pdfHref` is null. */
  pdfUnavailable: string | null;
  whatsapp: WhatsAppLinkView;
}

/** Links of a document already loaded with `getDocument`. */
export function shareLinksOf(document: DocumentDetail, companyName: string | null): ShareLinks {
  const reason = pdfUnavailableReason(document.type, document.status);
  const whatsapp = documentWhatsAppLink(document, { companyName });
  return {
    pointOfSale: document.pointOfSale,
    detailHref: documentPath(document.id),
    pdfHref: reason === null ? documentPdfPath(document.id) : null,
    pdfUnavailable: reason === null ? null : t(`pdf.errors.${reason}`),
    whatsapp: whatsapp.ok ? { href: whatsapp.url } : { href: null, disabledReason: whatsapp.text },
  };
}

export async function shareLinksFor(db: Db, documentId: number): Promise<ShareLinks> {
  const document = await getDocument(db, documentId);
  if (document === null) throw new Error(`Document ${documentId} disappeared after being issued`);
  const settings = await getCompanySettings(db);
  return shareLinksOf(document, settings.legalName);
}
