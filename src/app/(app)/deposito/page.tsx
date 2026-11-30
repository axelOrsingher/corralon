import { BoxesIcon, ClipboardListIcon, PackageMinusIcon, TruckIcon } from "lucide-react";
import Link from "next/link";

import { businessDate, formatIsoDate } from "@/domain/dates";
import { t, type TranslationKey } from "@/i18n/es";
import { requireArea } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import { getWarehouseSummary } from "@/server/services/warehouse";

import { STOCK_PATH, deliveriesPath, withParams } from "./paths";

/** Home of the warehouse: today's counts, each one a big link to its list. */
export default async function WarehousePage() {
  await requireArea("warehouse");
  const today = businessDate();
  const summary = await getWarehouseSummary(getDb(), today);

  const cards: { key: TranslationKey; count: number; href: string; icon: React.ReactNode; alert?: boolean }[] = [
    {
      key: "warehouse.home.cards.pendingInvoices",
      count: summary.pendingInvoices,
      href: deliveriesPath("pending"),
      icon: <TruckIcon aria-hidden className="size-6" />,
    },
    {
      key: "warehouse.home.cards.stockpileCustomers",
      count: summary.stockpileCustomers,
      href: deliveriesPath("stockpiles"),
      icon: <BoxesIcon aria-hidden className="size-6" />,
    },
    {
      key: "warehouse.home.cards.deliveryNotesToday",
      count: summary.deliveryNotesToday,
      href: deliveriesPath("notes"),
      icon: <ClipboardListIcon aria-hidden className="size-6" />,
    },
    {
      key: "warehouse.home.cards.negativeArticles",
      count: summary.negativeArticles,
      href: withParams(STOCK_PATH, { filtro: "negativos" }),
      icon: <PackageMinusIcon aria-hidden className="size-6" />,
      alert: summary.negativeArticles > 0,
    },
  ];

  return (
    <main className="flex w-full max-w-3xl flex-1 flex-col gap-5 p-4 md:p-8">
      <header className="flex flex-col gap-1">
        <h1 className="text-2xl font-semibold tracking-tight">{t("roles.warehouse.title")}</h1>
        <p className="text-muted-foreground">{t("warehouse.home.subtitle", { date: formatIsoDate(today) })}</p>
      </header>
      <ul className="grid grid-cols-2 gap-3">
        {cards.map((card) => (
          <li key={card.key}>
            <Link
              href={card.href}
              className={`flex h-full min-h-32 flex-col justify-between gap-2 rounded-xl p-4 ring-1 transition-colors active:bg-muted ${
                card.alert ? "bg-destructive/5 ring-destructive/30" : "bg-card ring-foreground/10 hover:bg-muted"
              }`}
            >
              <span className={card.alert ? "text-destructive" : "text-muted-foreground"}>{card.icon}</span>
              <span className={`text-4xl font-semibold tabular-nums ${card.alert ? "text-destructive" : ""}`}>
                {card.count}
              </span>
              <span className="text-sm leading-tight font-medium">{t(card.key)}</span>
            </Link>
          </li>
        ))}
      </ul>
    </main>
  );
}
