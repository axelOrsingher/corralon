import Link from "next/link";
import { notFound } from "next/navigation";

import { StockpileDeliveryForm } from "@/components/stockpiles/delivery-form";
import { formatIsoDate } from "@/domain/dates";
import { formatQuantity, toDecimal } from "@/domain/money";
import { t } from "@/i18n/es";
import { formatQuantityWithUnit } from "@/lib/units";
import { parseRouteId } from "@/lib/params";
import { requireArea } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import { getWarehouseCustomerStockpile } from "@/server/services/warehouse";

import { deliveriesPath } from "../../../paths";
import { deliverStockpileFromWarehouse } from "../../actions";

/** The shared delivery form is sized for the counter's desktop: bigger touch targets on a phone. */
const TOUCH_TARGETS = "[&_button]:min-h-12 [&_button]:px-4 [&_button]:text-base [&_input]:h-12 [&_input]:text-base";

/** What we owe one customer and the shared "Entregar" form (no prices, no valuation). */
export default async function WarehouseStockpilePage({ params }: PageProps<"/deposito/entregas/acopios/[customerId]">) {
  await requireArea("warehouse");
  const id = parseRouteId((await params).customerId);
  const stockpile = id === null ? null : await getWarehouseCustomerStockpile(getDb(), id);
  if (stockpile === null) notFound();
  const { customer } = stockpile;
  const deliverable = stockpile.articles
    .filter((article) => toDecimal(article.available).greaterThan(0))
    .map((article) => ({
      articleId: article.articleId,
      code: article.code,
      description: article.description,
      unitCode: article.unitCode,
      available: article.available,
    }));

  return (
    <main className="flex w-full max-w-3xl flex-1 flex-col gap-4 p-4 md:p-8">
      <Link
        href={deliveriesPath("stockpiles")}
        className="flex min-h-11 items-center text-sm text-muted-foreground underline-offset-4 hover:underline"
      >
        ← {t("warehouse.stockpiles.back")}
      </Link>
      <header className="flex flex-col gap-1">
        <h1 className="text-xl font-semibold break-words">{customer.legalName}</h1>
        {customer.address ? <p className="text-sm break-words text-muted-foreground">{customer.address}</p> : null}
        {customer.phone ? (
          <a href={`tel:${customer.phone}`} className="text-sm underline underline-offset-4">
            {customer.phone}
          </a>
        ) : null}
      </header>

      {stockpile.articles.length === 0 ? (
        <p className="rounded-lg bg-muted p-4 text-base">{t("warehouse.stockpiles.nothing")}</p>
      ) : (
        <ul className="flex flex-col gap-2">
          {stockpile.articles.map((article) => (
            <li key={article.articleId} className="rounded-xl bg-card p-3 ring-1 ring-foreground/10">
              <p className="font-medium break-words">{article.description}</p>
              <p className="text-sm text-muted-foreground tabular-nums">{article.code}</p>
              <dl className="mt-2 grid grid-cols-3 gap-2 text-sm">
                <div>
                  <dt className="text-muted-foreground">{t("warehouse.stockpiles.pending")}</dt>
                  <dd className="font-semibold tabular-nums">
                    {formatQuantityWithUnit(article.pending, article.unitCode)}
                  </dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">{t("warehouse.stockpiles.delivered")}</dt>
                  <dd className="tabular-nums">{formatQuantity(article.delivered)}</dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">{t("warehouse.stockpiles.lastDelivery")}</dt>
                  <dd className="tabular-nums">
                    {article.lastDeliveryDate ? formatIsoDate(article.lastDeliveryDate) : t("warehouse.stockpiles.noDelivery")}
                  </dd>
                </div>
              </dl>
            </li>
          ))}
        </ul>
      )}

      {/* Rendered even with nothing left, so the form keeps the result of the last delivery. */}
      <section className={`flex flex-col gap-3 rounded-xl bg-card p-3 ring-1 ring-foreground/10 ${TOUCH_TARGETS}`}>
        <h2 className="text-lg font-semibold">{t("warehouse.stockpiles.deliverTitle")}</h2>
        <StockpileDeliveryForm customerId={customer.id} articles={deliverable} action={deliverStockpileFromWarehouse} />
      </section>
    </main>
  );
}
