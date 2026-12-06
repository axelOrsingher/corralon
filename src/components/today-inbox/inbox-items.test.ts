import { describe, expect, it } from "vitest";

import { formatIsoDate } from "@/domain/dates";
import { formatMoney } from "@/domain/money";
import { t } from "@/i18n/es";
import type { TodayCandidate } from "@/server/services/today";

import { type InboxItemView, toInboxItemView } from "./inbox-items";

// The texts, links and WhatsApp drafts of the "Hoy" proposals (DECISIONES 94).

const customer = { customerId: 7, legalName: "  Juan Pérez ", phone: "249 4000001" };

/** The message a WhatsApp link carries. */
function messageOf(item: InboxItemView): string {
  if (item.whatsapp === null || !("url" in item.whatsapp)) throw new Error("no WhatsApp link");
  const url = new URL(item.whatsapp.url);
  expect(url.origin).toBe("https://wa.me");
  return url.searchParams.get("text") ?? "";
}

const debt: TodayCandidate = {
  kind: "overdue_debt",
  key: "overdue_debt:7",
  amount: "6050.00",
  ...customer,
  balance: "6050.00",
  oldestOpenDate: "2026-10-27",
  oldestOpenDays: 40,
  lastPaymentDate: null,
};

const quote = (expired: boolean): TodayCandidate => ({
  kind: "stale_quote",
  key: "stale_quote:12",
  amount: "363.00",
  ...customer,
  documentId: 12,
  label: "Presupuesto X 0001-00000012",
  date: "2026-11-26",
  days: expired ? 10 : 5,
  validUntil: "2026-12-03",
  expired,
});

const shortage = (stock: string, customers: number): TodayCandidate => ({
  kind: "stockpile_shortage",
  key: "stockpile_shortage:3",
  amount: null,
  articleId: 3,
  code: "CEM",
  description: "Cemento 50 kg",
  unitCode: "bolsa",
  pending: "14.000",
  stock,
  shortage: "14.000",
  customers,
});

const idle = (pendingArticles: number): TodayCandidate => ({
  kind: "idle_stockpile",
  key: "idle_stockpile:7",
  amount: "1210.00",
  ...customer,
  pendingArticles,
  lastMovementDate: "2026-10-17",
  days: 50,
});

const cooling: TodayCandidate = {
  kind: "cooling_customer",
  key: "cooling_customer:7",
  amount: "242.00",
  ...customer,
  invoiceCount: 3,
  purchasesTotal: "726.00",
  lastInvoiceDate: "2026-11-06",
  days: 30,
};

describe("toInboxItemView", () => {
  it("frames every customer message with the greeting and the company's signature", () => {
    const message = messageOf(toInboxItemView(cooling, "Corralón Tandil"));
    expect(message.startsWith(t("whatsapp.messages.greeting", { name: "Juan Pérez" }))).toBe(true);
    expect(message).toContain(t("today.messages.cooling_customer"));
    expect(message.endsWith(t("whatsapp.messages.signature", { company: "Corralón Tandil" }))).toBe(true);
    // Without a company name, no signature.
    expect(messageOf(toInboxItemView(cooling, null))).not.toContain("Saludos");
  });

  it("chases a debt with its balance and the date of the oldest invoice", () => {
    const item = toInboxItemView(debt, null);
    expect(item.href).toBe("/mostrador/cuenta-corriente/7");
    expect(item.title).toBe(t("today.items.overdue_debt.title", { name: "  Juan Pérez ", amount: formatMoney("6050.00") }));
    expect(item.detail).toContain(t("today.items.overdue_debt.noPayment"));
    expect(messageOf(item)).toContain(
      t("today.messages.overdue_debt", { amount: formatMoney("6050.00"), date: formatIsoDate("2026-10-27") }),
    );
  });

  it("follows up a quote still valid with its total", () => {
    const item = toInboxItemView(quote(false), null);
    expect(item.href).toBe("/mostrador/comprobantes/12");
    expect(item.detail).not.toContain("Vencido");
    expect(messageOf(item)).toContain(
      t("today.messages.stale_quote", { date: formatIsoDate("2026-11-26"), amount: formatMoney("363.00") }),
    );
  });

  it("offers today's prices for an expired quote, without the old total or a reservation", () => {
    const item = toInboxItemView(quote(true), null);
    expect(item.detail).toContain("Vencido");
    expect(item.detail).toContain(formatIsoDate("2026-12-03"));
    const message = messageOf(item);
    expect(message).toContain(t("today.messages.stale_quote_expired", { date: formatIsoDate("2026-11-26") }));
    expect(message).not.toContain(formatMoney("363.00"));
    expect(message).not.toContain("reservamos");
    expect(message).toContain("precios de hoy");
  });

  it("says why WhatsApp is disabled: no phone or an invalid one", () => {
    const none = toInboxItemView({ ...cooling, phone: null }, null);
    expect(none.whatsapp).toEqual({ disabledReason: t("whatsapp.unavailable.no_phone") });
    const blank = toInboxItemView({ ...cooling, phone: "  " }, null);
    expect(blank.whatsapp).toEqual({ disabledReason: t("whatsapp.unavailable.no_phone") });
    const invalid = toInboxItemView({ ...cooling, phone: "12" }, null);
    expect(invalid.whatsapp).toEqual({ disabledReason: t("whatsapp.unavailable.invalid_phone", { phone: "12" }) });
  });

  it("has no WhatsApp for the proposals that are not about one customer", () => {
    const pending = toInboxItemView({ kind: "pending_cae", key: "pending_cae", amount: "10.00", count: 2 }, null);
    expect(pending.whatsapp).toBeNull();
    expect(pending.href).toBe("/mostrador/comprobantes?estado=pending_cae");
    expect(pending.title).toBe(t("today.items.pending_cae.titleMany", { count: 2 }));
    expect(toInboxItemView({ kind: "pending_cae", key: "pending_cae", amount: "10.00", count: 1 }, null).title).toBe(
      t("today.items.pending_cae.titleOne"),
    );
    expect(toInboxItemView(shortage("3.000", 2), null).whatsapp).toBeNull();
  });

  it("words a shortage by the stock there is, and agrees in number", () => {
    const some = toInboxItemView(shortage("3.000", 2), null);
    expect(some.href).toBe("/mostrador/acopios?vista=articulos");
    expect(some.detail).toContain("2 clientes");
    expect(some.detail).toContain("y hay 3 en stock");
    const none = toInboxItemView(shortage("0.000", 1), null);
    expect(none.detail).toContain("a 1 cliente ");
    expect(none.detail).toContain("no hay stock");
    const negative = toInboxItemView(shortage("-5.000", 1), null);
    expect(negative.detail).toContain("no hay stock");
    expect(negative.detail).not.toContain("-5");
  });

  it("counts the idle stockpile's articles in singular and plural", () => {
    const one = toInboxItemView(idle(1), null);
    expect(one.detail.startsWith("1 artículo pendiente,")).toBe(true);
    expect(one.href).toBe("/mostrador/acopios/7");
    expect(toInboxItemView(idle(3), null).detail.startsWith("3 artículos pendientes,")).toBe(true);
    expect(messageOf(one)).toContain(t("today.messages.idle_stockpile"));
  });

  it("links a cooling customer to the customer's page", () => {
    const item = toInboxItemView(cooling, null);
    expect(item.href).toBe("/mostrador/clientes/7");
    expect(item.detail).toBe(
      t("today.items.cooling_customer.detail", { count: 3, amount: formatMoney("726.00"), days: 30 }),
    );
  });
});
