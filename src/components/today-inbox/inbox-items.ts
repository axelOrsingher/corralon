import { STOCKPILES_BY_ARTICLE_PATH, stockpilePath } from "@/app/(app)/mostrador/acopios/paths";
import { documentListPath, documentPath } from "@/app/(app)/mostrador/comprobantes/paths";
import { accountPath } from "@/app/(app)/mostrador/cuenta-corriente/paths";
import { formatIsoDate } from "@/domain/dates";
import { formatMoney, formatQuantity, toDecimal } from "@/domain/money";
import type { InboxEntry } from "@/domain/today-inbox";
import { buildWhatsAppLink } from "@/domain/whatsapp";
import { t } from "@/i18n/es";
import type { TodayCandidate } from "@/server/services/today";

/** One proposal as the inbox shows it: texts and links ready, nothing else to compute. */
export interface InboxItemView extends InboxEntry {
  kindLabel: string;
  title: string;
  detail: string;
  href: string;
  actionLabel: string;
  /** Only the proposals that talk to a customer; a disabled one says why. */
  whatsapp: { url: string } | { disabledReason: string } | null;
}

function plural(count: number, one: string, many: string): string {
  return count === 1 ? one : many;
}

/** greeting + body + signature, the same frame as the documents' messages (T15). */
function whatsappFor(
  candidate: { legalName: string; phone: string | null },
  body: string,
  companyName: string | null,
): InboxItemView["whatsapp"] {
  const lines = [t("whatsapp.messages.greeting", { name: candidate.legalName.trim() }), body];
  if (companyName) lines.push(t("whatsapp.messages.signature", { company: companyName }));
  const link = buildWhatsAppLink({ phone: candidate.phone, message: lines.join("\n") });
  if (link.ok) return { url: link.url };
  return {
    disabledReason:
      link.reason === "empty"
        ? t("whatsapp.unavailable.no_phone")
        : t("whatsapp.unavailable.invalid_phone", { phone: candidate.phone ?? "" }),
  };
}

/** The texts, links and WhatsApp message of each proposal. */
export function toInboxItemView(candidate: TodayCandidate, companyName: string | null): InboxItemView {
  const base = {
    kind: candidate.kind,
    key: candidate.key,
    amount: candidate.amount,
    kindLabel: t(`today.kinds.${candidate.kind}`),
  };
  switch (candidate.kind) {
    case "pending_cae":
      return {
        ...base,
        title:
          candidate.count === 1
            ? t("today.items.pending_cae.titleOne")
            : t("today.items.pending_cae.titleMany", { count: candidate.count }),
        detail: t("today.items.pending_cae.detail"),
        href: documentListPath({ status: "pending_cae" }),
        actionLabel: t("today.items.pending_cae.action"),
        whatsapp: null,
      };
    case "overdue_debt": {
      const amount = formatMoney(candidate.balance);
      return {
        ...base,
        title: t("today.items.overdue_debt.title", { name: candidate.legalName, amount }),
        detail: t("today.items.overdue_debt.detail", {
          days: candidate.oldestOpenDays,
          lastPayment:
            candidate.lastPaymentDate === null
              ? t("today.items.overdue_debt.noPayment")
              : formatIsoDate(candidate.lastPaymentDate),
        }),
        href: accountPath(candidate.customerId),
        actionLabel: t("today.items.overdue_debt.action"),
        whatsapp: whatsappFor(
          candidate,
          t("today.messages.overdue_debt", { amount, date: formatIsoDate(candidate.oldestOpenDate) }),
          companyName,
        ),
      };
    }
    case "stale_quote": {
      const amount = formatMoney(candidate.amount ?? "0");
      const date = formatIsoDate(candidate.date);
      const params = { document: candidate.label, date, amount, days: candidate.days };
      return {
        ...base,
        title: t("today.items.stale_quote.title", { name: candidate.legalName }),
        detail: candidate.expired
          ? t("today.items.stale_quote.detailExpired", { ...params, validUntil: formatIsoDate(candidate.validUntil) })
          : t("today.items.stale_quote.detail", params),
        href: documentPath(candidate.documentId),
        actionLabel: t("today.items.stale_quote.action"),
        // Past its validity the old total is no longer an offer: offer today's prices instead.
        whatsapp: whatsappFor(
          candidate,
          candidate.expired
            ? t("today.messages.stale_quote_expired", { date })
            : t("today.messages.stale_quote", { date, amount }),
          companyName,
        ),
      };
    }
    case "stockpile_shortage": {
      const params = {
        pending: formatQuantity(candidate.pending),
        unit: candidate.unitCode,
        customers: plural(
          candidate.customers,
          t("today.items.stockpile_shortage.customersOne"),
          t("today.items.stockpile_shortage.customersMany", { count: candidate.customers }),
        ),
        stock: formatQuantity(candidate.stock),
        shortage: formatQuantity(candidate.shortage),
      };
      return {
        ...base,
        title: t("today.items.stockpile_shortage.title", { description: candidate.description }),
        // Stock may be negative (DECISIONES 64): with none, what we owe is all of the shortage.
        detail: toDecimal(candidate.stock).greaterThan(0)
          ? t("today.items.stockpile_shortage.detail", params)
          : t("today.items.stockpile_shortage.detailNoStock", params),
        href: STOCKPILES_BY_ARTICLE_PATH,
        actionLabel: t("today.items.stockpile_shortage.action"),
        whatsapp: null,
      };
    }
    case "idle_stockpile":
      return {
        ...base,
        title: t("today.items.idle_stockpile.title", { name: candidate.legalName }),
        detail: t("today.items.idle_stockpile.detail", {
          articles: plural(
            candidate.pendingArticles,
            t("today.items.idle_stockpile.articlesOne"),
            t("today.items.idle_stockpile.articlesMany", { count: candidate.pendingArticles }),
          ),
          days: candidate.days,
          amount: formatMoney(candidate.amount ?? "0"),
        }),
        href: stockpilePath(candidate.customerId),
        actionLabel: t("today.items.idle_stockpile.action"),
        whatsapp: whatsappFor(candidate, t("today.messages.idle_stockpile"), companyName),
      };
    case "cooling_customer":
      return {
        ...base,
        title: t("today.items.cooling_customer.title", { name: candidate.legalName }),
        detail: t("today.items.cooling_customer.detail", {
          count: candidate.invoiceCount,
          amount: formatMoney(candidate.purchasesTotal),
          days: candidate.days,
        }),
        href: `/mostrador/clientes/${candidate.customerId}`,
        actionLabel: t("today.items.cooling_customer.action"),
        whatsapp: whatsappFor(candidate, t("today.messages.cooling_customer"), companyName),
      };
  }
}
