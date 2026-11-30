import { ChevronRightIcon } from "lucide-react";
import Link from "next/link";

import { unitText } from "@/components/documents/units";
import { WarehousePager } from "@/components/warehouse/pager";
import { WarehouseSearchBox } from "@/components/warehouse/search-box";
import { formatQuantity, toDecimal } from "@/domain/money";
import { t } from "@/i18n/es";
import { firstValue } from "@/lib/params";
import { cn } from "@/lib/utils";
import { requireArea } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import { type StockFilter, listWarehouseStock } from "@/server/services/warehouse";

import { STOCK_PATH, kardexPath, pageParam, withParams } from "../paths";

const FILTER_PARAM: Record<StockFilter, string | null> = { all: null, negative: "negativos", stockpile: "acopio" };

function filterOf(value: string): StockFilter {
  if (value === "negativos") return "negative";
  if (value === "acopio") return "stockpile";
  return "all";
}

function Filters({ active, query }: { active: StockFilter; query: string }) {
  const filters: StockFilter[] = ["all", "negative", "stockpile"];
  return (
    <nav aria-label={t("warehouse.stock.filters.label")} className="grid grid-cols-3 gap-1 rounded-xl bg-muted p-1">
      {filters.map((filter) => (
        <Link
          key={filter}
          href={withParams(STOCK_PATH, { filtro: FILTER_PARAM[filter], q: query })}
          aria-current={active === filter ? "page" : undefined}
          className={cn(
            "flex min-h-12 items-center justify-center rounded-lg px-1 text-center text-sm leading-tight font-medium",
            active === filter ? "bg-background shadow-sm ring-1 ring-foreground/10" : "text-muted-foreground",
          )}
        >
          {t(`warehouse.stock.filters.${filter}`)}
        </Link>
      ))}
    </nav>
  );
}

/**
 * Current stock for the yard: search by code or description (server-side, debounced), only
 * negatives, or only articles we owe in stockpiles with what is committed and what is left.
 */
export default async function WarehouseStockPage({ searchParams }: PageProps<"/deposito/stock">) {
  await requireArea("warehouse");
  const params = await searchParams;
  const filter = filterOf(firstValue(params.filtro));
  const filterParam = FILTER_PARAM[filter];
  const query = firstValue(params.q).trim().slice(0, 100);
  const page = pageParam(firstValue(params.pagina));
  const result = await listWarehouseStock(getDb(), { search: query, filter, page });

  return (
    <main className="flex w-full max-w-3xl flex-1 flex-col gap-4 p-4 md:p-8">
      <header className="flex flex-col gap-1">
        <h1 className="text-2xl font-semibold tracking-tight">{t("warehouse.stock.title")}</h1>
        <p className="text-sm text-muted-foreground">{t("warehouse.stock.subtitle")}</p>
      </header>
      <WarehouseSearchBox
        action={STOCK_PATH}
        defaultValue={query}
        params={filterParam ? { filtro: filterParam } : {}}
        label={t("warehouse.stock.searchLabel")}
        placeholder={t("warehouse.stock.searchPlaceholder")}
      />
      <Filters active={filter} query={query} />
      <p className="text-sm text-muted-foreground">
        {result.count === 1 ? t("warehouse.stock.countOne") : t("warehouse.stock.count", { count: result.count })}
      </p>
      {result.rows.length === 0 ? (
        <p className="py-10 text-center text-muted-foreground">
          {query ? t("warehouse.stock.emptySearch") : t("warehouse.stock.empty")}
        </p>
      ) : (
        <ul className="flex flex-col gap-2">
          {result.rows.map((row) => {
            const negative = toDecimal(row.stock).isNegative();
            const committed = toDecimal(row.committed).greaterThan(0);
            const unit = unitText(row.unitCode);
            return (
              <li key={row.articleId}>
                <Link
                  href={kardexPath(row.articleId)}
                  className={cn(
                    "flex min-h-16 items-center gap-3 rounded-xl p-3 ring-1 active:bg-muted",
                    row.short || negative ? "bg-destructive/5 ring-destructive/30" : "bg-card ring-foreground/10 hover:bg-muted",
                  )}
                >
                  <div className="min-w-0 flex-1">
                    <p className="font-medium break-words">{row.description}</p>
                    <p className="text-sm text-muted-foreground tabular-nums">{row.code}</p>
                    {committed ? (
                      <dl className="mt-1 grid grid-cols-2 gap-x-3 text-sm">
                        <div>
                          <dt className="text-muted-foreground">{t("warehouse.stock.committed")}</dt>
                          <dd className="tabular-nums">{formatQuantity(row.committed)}</dd>
                        </div>
                        <div>
                          <dt className="text-muted-foreground">{t("warehouse.stock.available")}</dt>
                          <dd className={cn("font-medium tabular-nums", row.short && "text-destructive")}>
                            {formatQuantity(row.available)}
                          </dd>
                        </div>
                      </dl>
                    ) : null}
                    {row.short ? (
                      <p className="mt-1 text-sm font-medium text-destructive">{t("warehouse.stock.short")}</p>
                    ) : null}
                  </div>
                  <div className="shrink-0 text-right">
                    <p className="text-xs text-muted-foreground">{t("warehouse.stock.stock")}</p>
                    <p className={cn("text-xl font-semibold tabular-nums", negative && "text-destructive")}>
                      {formatQuantity(row.stock)}
                    </p>
                    <p className="text-xs text-muted-foreground">{unit}</p>
                  </div>
                  <ChevronRightIcon aria-hidden className="size-5 shrink-0 text-muted-foreground" />
                </Link>
              </li>
            );
          })}
        </ul>
      )}
      <WarehousePager
        page={result.page}
        pageCount={result.pageCount}
        hrefFor={(target) =>
          withParams(STOCK_PATH, { filtro: FILTER_PARAM[filter], q: query, pagina: target > 1 ? target : null })
        }
      />
    </main>
  );
}
