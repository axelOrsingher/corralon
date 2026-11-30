import { businessDate } from "@/domain/dates";
import {
  MAX_PERIOD_DAYS,
  PERIOD_SLUGS,
  type PeriodError,
  type ReportPeriod,
  resolvePeriod,
} from "@/domain/reports";
import { firstValue, parseRouteId } from "@/lib/params";
import type { Db } from "@/server/db/types";
import { type CategoryOption, type SupplierOption, listCategories, listSupplierOptions } from "@/server/services/catalog";
import {
  type ReportUserOption,
  type SalesFilters,
  type StockpileFilter,
  getCustomerName,
  listReportUsers,
} from "@/server/services/reports";

// The sales report's state lives in the URL (page and CSV route read it the same way):
// ?periodo=mes|...|personalizado&desde=&hasta=&cliente=&rubro=&proveedor=&vendedor=
// &acopios=excluir|solo&letra=A|B (+ &q=&pagina= for the article table on screen).

export type SearchParamsLike = Record<string, string | string[] | undefined> | URLSearchParams;

function reader(params: SearchParamsLike): (name: string) => string {
  if (params instanceof URLSearchParams) return (name) => params.get(name) ?? "";
  return (name) => firstValue(params[name]);
}

const STOCKPILE_SLUGS: Record<StockpileFilter, string> = { include: "", exclude: "excluir", only: "solo" };

export interface SalesView {
  today: string;
  period: ReportPeriod;
  periodError: PeriodError | null;
  /** Message of `periodError` needs it. */
  maxPeriodDays: number;
  filters: SalesFilters;
  customerName: string | null;
  articleSearch: string;
  articlePage: number;
  options: {
    categories: CategoryOption[];
    suppliers: SupplierOption[];
    users: ReportUserOption[];
  };
}

/**
 * Reads and validates the report's URL. An id that is not among the options (stale link,
 * typed by hand) is ignored, not an error; an invalid custom period falls back to this month
 * with `periodError`.
 */
export async function resolveSalesView(db: Db, params: SearchParamsLike): Promise<SalesView> {
  const get = reader(params);
  const today = businessDate();
  const { period, error } = resolvePeriod({ preset: get("periodo"), from: get("desde"), to: get("hasta") }, today);
  const [categories, suppliers, users] = await Promise.all([
    listCategories(db),
    listSupplierOptions(db),
    listReportUsers(db),
  ]);
  const known = <T extends { id: number }>(list: readonly T[], id: number | null) =>
    list.some((option) => option.id === id) ? id : null;

  const requestedCustomer = parseRouteId(get("cliente"));
  const customerName = requestedCustomer === null ? null : await getCustomerName(db, requestedCustomer);
  const stockpileSlug = get("acopios");
  const stockpile: StockpileFilter =
    stockpileSlug === STOCKPILE_SLUGS.exclude ? "exclude" : stockpileSlug === STOCKPILE_SLUGS.only ? "only" : "include";
  const letterParam = get("letra");
  const page = Number.parseInt(get("pagina"), 10);

  return {
    today,
    period,
    periodError: error,
    maxPeriodDays: MAX_PERIOD_DAYS,
    filters: {
      from: period.from,
      to: period.to,
      customerId: customerName === null ? null : requestedCustomer,
      categoryId: known(categories, parseRouteId(get("rubro"))),
      supplierId: known(suppliers, parseRouteId(get("proveedor"))),
      userId: known(users, parseRouteId(get("vendedor"))),
      stockpile,
      letter: letterParam === "A" || letterParam === "B" ? letterParam : null,
    },
    customerName,
    articleSearch: get("q").trim().slice(0, 100),
    articlePage: Number.isFinite(page) && page > 0 ? page : 1,
    options: { categories, suppliers, users },
  };
}

/** The URL params of the view's period and filters (no article search / page). */
export function salesViewParams(
  view: Pick<SalesView, "period" | "filters">,
  overrides: { customerId?: number | null } = {},
): URLSearchParams {
  const params = new URLSearchParams();
  const { period, filters } = view;
  params.set("periodo", PERIOD_SLUGS[period.preset]);
  if (period.preset === "custom") {
    params.set("desde", period.from);
    params.set("hasta", period.to);
  }
  const customerId = overrides.customerId === undefined ? filters.customerId : overrides.customerId;
  if (customerId != null) params.set("cliente", String(customerId));
  if (filters.categoryId != null) params.set("rubro", String(filters.categoryId));
  if (filters.supplierId != null) params.set("proveedor", String(filters.supplierId));
  if (filters.userId != null) params.set("vendedor", String(filters.userId));
  const stockpile = STOCKPILE_SLUGS[filters.stockpile ?? "include"];
  if (stockpile !== "") params.set("acopios", stockpile);
  if (filters.letter != null) params.set("letra", filters.letter);
  return params;
}

export function stockpileSlug(filter: StockpileFilter): string {
  return STOCKPILE_SLUGS[filter];
}
