import { formatIsoDate } from "@/domain/dates";
import { formatMoney, toDecimal } from "@/domain/money";
import { buildWhatsAppLink } from "@/domain/whatsapp";
import { t } from "@/i18n/es";
import { getAppBaseUrl } from "@/server/env";

import type { DocumentWhatsAppLink } from "./whatsapp";

/**
 * "Send by WhatsApp" for an account statement (T16): same wa.me link and phone normalization as
 * the documents (T15, src/server/whatsapp.ts), with its own message. The link to the PDF still
 * asks for login (same pending item as T15: a public signed link).
 */

export interface StatementWhatsAppSource {
  customer: { legalName: string; phone: string | null };
  /** Balance at `date` (positive = the customer owes). */
  balance: string;
  /** `YYYY-MM-DD`. */
  date: string;
  /** App path of the statement PDF (`/mostrador/cuenta-corriente/<id>/resumen.pdf?...`). */
  pdfPath: string;
}

export interface StatementWhatsAppOptions {
  /** Default: `getAppBaseUrl()`. Null: the message goes without link. */
  appBaseUrl?: string | null;
  companyName?: string | null;
}

/** The Spanish message of a statement. */
export function buildStatementWhatsAppMessage(
  source: StatementWhatsAppSource,
  { pdfUrl, companyName }: { pdfUrl: string | null; companyName?: string | null },
): string {
  const balance = toDecimal(source.balance);
  const balanceText = balance.isZero()
    ? t("account.whatsapp.statementSettled")
    : balance.isNegative()
      ? t("account.whatsapp.statementInFavor", { balance: formatMoney(balance.negated()) })
      : t("account.whatsapp.statementOwes", { balance: formatMoney(balance) });
  const lines = [
    t("whatsapp.messages.greeting", { name: source.customer.legalName.trim() }),
    t("account.whatsapp.statement", { date: formatIsoDate(source.date), balanceText }),
  ];
  if (pdfUrl !== null) lines.push(t("account.whatsapp.link", { url: pdfUrl }));
  if (companyName) lines.push(t("whatsapp.messages.signature", { company: companyName }));
  return lines.join("\n");
}

/** wa.me link of a statement, or why there is none (no phone / invalid phone). */
export function statementWhatsAppLink(
  source: StatementWhatsAppSource,
  options: StatementWhatsAppOptions = {},
): DocumentWhatsAppLink {
  const baseUrl = options.appBaseUrl === undefined ? getAppBaseUrl() : options.appBaseUrl;
  const message = buildStatementWhatsAppMessage(source, {
    pdfUrl: baseUrl === null ? null : `${baseUrl.replace(/\/+$/, "")}${source.pdfPath}`,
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
