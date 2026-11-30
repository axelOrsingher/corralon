import { ChevronRightIcon } from "lucide-react";
import Link from "next/link";

import { DocumentStatusBadge } from "@/components/documents/status-badge";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { WarehouseDayPicker } from "@/components/warehouse/day-picker";
import { WarehousePager } from "@/components/warehouse/pager";
import { WarehouseSearchBox } from "@/components/warehouse/search-box";
import { businessDate, formatIsoDate, isIsoDate } from "@/domain/dates";
import { t } from "@/i18n/es";
import { firstValue } from "@/lib/params";
import { cn } from "@/lib/utils";
import { requireArea } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import {
  listWarehouseDeliveryNotes,
  listWarehouseStockpileCustomers,
  searchPendingDeliveries,
} from "@/server/services/warehouse";

import {
  DELIVERIES_PATH,
  type DeliveriesTab,
  deliveriesPath,
  deliveriesTabOf,
  deliveryNotePath,
  invoiceDeliveryPath,
  pageParam,
  stockpileDeliveryPath,
} from "../paths";

const CARD = "flex min-h-16 items-center gap-3 rounded-xl bg-card p-4 ring-1 ring-foreground/10 active:bg-muted hover:bg-muted";

function Tabs({ active }: { active: DeliveriesTab }) {
  const tabs: DeliveriesTab[] = ["pending", "stockpiles", "notes"];
  return (
    <nav aria-label={t("warehouse.tabs.label")} className="grid grid-cols-3 gap-1 rounded-xl bg-muted p-1">
      {tabs.map((tab) => (
        <Link
          key={tab}
          href={deliveriesPath(tab)}
          aria-current={active === tab ? "page" : undefined}
          className={cn(
            "flex min-h-12 items-center justify-center rounded-lg px-1 text-center text-sm leading-tight font-medium",
            active === tab ? "bg-background shadow-sm ring-1 ring-foreground/10" : "text-muted-foreground",
          )}
        >
          {t(`warehouse.tabs.${tab}`)}
        </Link>
      ))}
    </nav>
  );
}

function Empty({ text }: { text: string }) {
  return <p className="py-10 text-center text-muted-foreground">{text}</p>;
}

async function PendingInvoices({ query, page }: { query: string; page: number }) {
  const result = await searchPendingDeliveries(getDb(), { search: query, page });
  return (
    <section className="flex flex-col gap-3">
      <WarehouseSearchBox
        key="pending"
        action={DELIVERIES_PATH}
        defaultValue={query}
        params={{}}
        label={t("warehouse.search.invoicesLabel")}
        placeholder={t("warehouse.search.invoicesPlaceholder")}
      />
      {result.rows.length === 0 ? (
        <Empty text={query ? t("warehouse.pending.emptySearch") : t("warehouse.pending.empty")} />
      ) : (
        <ul className="flex flex-col gap-2">
          {result.rows.map((row) => (
            <li key={row.invoiceId}>
              <Link href={invoiceDeliveryPath(row.invoiceId)} className={CARD}>
                <div className="min-w-0 flex-1">
                  <p className="text-base font-semibold break-words">{row.customerName}</p>
                  <p className="text-sm text-muted-foreground tabular-nums">
                    {row.label} · {formatIsoDate(row.date)}
                  </p>
                  <p className="text-sm font-medium">
                    {row.lines.length === 1
                      ? t("warehouse.pending.linesOne")
                      : t("warehouse.pending.lines", { count: row.lines.length })}
                  </p>
                </div>
                <ChevronRightIcon aria-hidden className="size-5 shrink-0 text-muted-foreground" />
              </Link>
            </li>
          ))}
        </ul>
      )}
      <WarehousePager
        page={result.page}
        pageCount={result.pageCount}
        hrefFor={(target) => deliveriesPath("pending", { q: query, pagina: target > 1 ? target : null })}
      />
    </section>
  );
}

async function StockpileCustomers({ query, page }: { query: string; page: number }) {
  const result = await listWarehouseStockpileCustomers(getDb(), { search: query, page });
  return (
    <section className="flex flex-col gap-3">
      <WarehouseSearchBox
        key="stockpiles"
        action={DELIVERIES_PATH}
        defaultValue={query}
        params={{ vista: "acopios" }}
        label={t("warehouse.search.customersLabel")}
        placeholder={t("warehouse.search.customersPlaceholder")}
      />
      {result.rows.length === 0 ? (
        <Empty text={query ? t("warehouse.stockpiles.emptySearch") : t("warehouse.stockpiles.empty")} />
      ) : (
        <ul className="flex flex-col gap-2">
          {result.rows.map((row) => (
            <li key={row.customerId}>
              <Link href={stockpileDeliveryPath(row.customerId)} className={CARD}>
                <div className="min-w-0 flex-1">
                  <p className="text-base font-semibold break-words">{row.legalName}</p>
                  <p className="text-sm font-medium">
                    {row.pendingArticles === 1
                      ? t("warehouse.stockpiles.articlesOne")
                      : t("warehouse.stockpiles.articles", { count: row.pendingArticles })}
                  </p>
                  <p className="text-sm text-muted-foreground tabular-nums">
                    {t("warehouse.stockpiles.lastMovement", { date: formatIsoDate(row.lastMovementDate) })}
                  </p>
                </div>
                <ChevronRightIcon aria-hidden className="size-5 shrink-0 text-muted-foreground" />
              </Link>
            </li>
          ))}
        </ul>
      )}
      <WarehousePager
        page={result.page}
        pageCount={result.pageCount}
        hrefFor={(target) => deliveriesPath("stockpiles", { q: query, pagina: target > 1 ? target : null })}
      />
    </section>
  );
}

async function DeliveryNotesOfDay({ date, today, page }: { date: string; today: string; page: number }) {
  const result = await listWarehouseDeliveryNotes(getDb(), { date, page });
  return (
    <section className="flex flex-col gap-3">
      <div className="flex items-end gap-2">
        <WarehouseDayPicker
          key={date}
          action={DELIVERIES_PATH}
          value={date}
          max={today}
          params={{ vista: "remitos" }}
          label={t("warehouse.notes.dateLabel")}
        />
        {date === today ? null : (
          <Link
            href={deliveriesPath("notes")}
            className={buttonVariants({ variant: "outline", className: "min-h-12 px-4 text-base" })}
          >
            {t("warehouse.notes.today")}
          </Link>
        )}
      </div>
      <p className="text-sm text-muted-foreground">
        {result.count === 1 ? t("warehouse.notes.countOne") : t("warehouse.notes.count", { count: result.count })}
      </p>
      {result.rows.length === 0 ? (
        <Empty text={t("warehouse.notes.empty")} />
      ) : (
        <ul className="flex flex-col gap-2">
          {result.rows.map((row) => (
            <li key={row.id}>
              <Link href={deliveryNotePath(row.id)} className={CARD}>
                <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold tabular-nums">{row.label}</span>
                    <DocumentStatusBadge status={row.status} />
                    {row.isStockpile ? <Badge variant="secondary">{t("warehouse.notes.stockpile")}</Badge> : null}
                  </div>
                  <p className="text-base break-words">{row.customerName}</p>
                  {row.customerAddress ? (
                    <p className="text-sm break-words text-muted-foreground">{row.customerAddress}</p>
                  ) : null}
                  <p className="text-sm text-muted-foreground">
                    {row.itemCount === 1 ? t("warehouse.notes.itemsOne") : t("warehouse.notes.items", { count: row.itemCount })}
                    {row.originLabel ? ` · ${t("warehouse.notes.from", { label: row.originLabel })}` : ""}
                  </p>
                </div>
                <ChevronRightIcon aria-hidden className="size-5 shrink-0 text-muted-foreground" />
              </Link>
            </li>
          ))}
        </ul>
      )}
      <WarehousePager
        page={result.page}
        pageCount={result.pageCount}
        hrefFor={(target) =>
          deliveriesPath("notes", { fecha: date === today ? null : date, pagina: target > 1 ? target : null })
        }
      />
    </section>
  );
}

/**
 * Deliveries of the warehouse, three tabs: invoices with goods still to deliver, customers with
 * stockpile to withdraw and the delivery notes of a day (`?vista=acopios|remitos`).
 */
export default async function WarehouseDeliveriesPage({ searchParams }: PageProps<"/deposito/entregas">) {
  await requireArea("warehouse");
  const params = await searchParams;
  const tab = deliveriesTabOf(firstValue(params.vista));
  const query = firstValue(params.q).trim().slice(0, 100);
  const page = pageParam(firstValue(params.pagina));
  const today = businessDate();
  const requested = firstValue(params.fecha);
  const date = isIsoDate(requested) ? requested : today;

  return (
    <main className="flex w-full max-w-3xl flex-1 flex-col gap-4 p-4 md:p-8">
      <h1 className="text-2xl font-semibold tracking-tight">{t("nav.items.deliveries")}</h1>
      <Tabs active={tab} />
      {tab === "pending" ? (
        <PendingInvoices query={query} page={page} />
      ) : tab === "stockpiles" ? (
        <StockpileCustomers query={query} page={page} />
      ) : (
        <DeliveryNotesOfDay date={date} today={today} page={page} />
      )}
    </main>
  );
}
