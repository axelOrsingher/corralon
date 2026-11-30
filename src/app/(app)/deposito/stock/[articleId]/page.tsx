import Link from "next/link";
import { notFound } from "next/navigation";

import { DocumentStatusBadge } from "@/components/documents/status-badge";
import { unitText } from "@/components/documents/units";
import { WarehousePager } from "@/components/warehouse/pager";
import { documentPdfPath } from "@/domain/document-pdf";
import { formatQuantity, toDecimal } from "@/domain/money";
import type { KardexKind } from "@/domain/warehouse";
import { t } from "@/i18n/es";
import { firstValue, parseRouteId } from "@/lib/params";
import { cn } from "@/lib/utils";
import { requireArea } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import { getWarehouseKardex } from "@/server/services/warehouse";

import { STOCK_PATH, kardexPath, pageParam, withParams } from "../../paths";

function kindText(kind: KardexKind): string {
  return kind === "delivery_note_reversal" ? t("stock.deliveryNoteReversal") : t(`stock.movementReasons.${kind}`);
}

/** Kardex of one article: stock now, what stockpiles commit, and every movement, newest first. */
export default async function WarehouseKardexPage({ params, searchParams }: PageProps<"/deposito/stock/[articleId]">) {
  await requireArea("warehouse");
  const id = parseRouteId((await params).articleId);
  const page = pageParam(firstValue((await searchParams).pagina));
  const kardex = id === null ? null : await getWarehouseKardex(getDb(), id, { page });
  if (id === null || kardex === null) notFound();
  const { article, movements } = kardex;
  const unit = unitText(article.unitCode);
  const committed = toDecimal(article.committed).greaterThan(0);

  return (
    <main className="flex w-full max-w-3xl flex-1 flex-col gap-4 p-4 md:p-8">
      <Link href={STOCK_PATH} className="flex min-h-11 items-center text-sm text-muted-foreground underline-offset-4 hover:underline">
        ← {t("warehouse.stock.back")}
      </Link>
      <header className="flex flex-col gap-1">
        <h1 className="text-xl font-semibold break-words">{article.description}</h1>
        <p className="text-sm text-muted-foreground tabular-nums">{article.code}</p>
      </header>
      {/* Stacked on a phone (long quantities and labels never overflow), three columns from sm. */}
      <dl
        className={cn(
          "grid grid-cols-1 gap-2 rounded-xl p-3 ring-1",
          committed && "sm:grid-cols-3",
          article.short ? "bg-destructive/5 ring-destructive/30" : "bg-card ring-foreground/10",
        )}
      >
        <div className="min-w-0">
          <dt className="text-sm text-muted-foreground">{t("warehouse.stock.stock")}</dt>
          <dd className={cn("text-2xl font-semibold break-words tabular-nums", toDecimal(article.stock).isNegative() && "text-destructive")}>
            {formatQuantity(article.stock)} <span className="text-sm font-normal text-muted-foreground">{unit}</span>
          </dd>
        </div>
        {committed ? (
          <>
            <div className="flex min-w-0 items-baseline justify-between gap-2 border-t pt-2 sm:block sm:border-t-0 sm:pt-0">
              <dt className="text-sm leading-tight text-muted-foreground">{t("warehouse.stock.committed")}</dt>
              <dd className="text-lg break-words tabular-nums">{formatQuantity(article.committed)}</dd>
            </div>
            <div className="flex min-w-0 items-baseline justify-between gap-2 sm:block">
              <dt className="text-sm text-muted-foreground">{t("warehouse.stock.available")}</dt>
              <dd className={cn("text-lg font-medium break-words tabular-nums", article.short && "text-destructive")}>
                {formatQuantity(article.available)}
              </dd>
            </div>
          </>
        ) : null}
      </dl>

      <section className="flex flex-col gap-2">
        <h2 className="text-lg font-semibold">{t("warehouse.kardex.title")}</h2>
        {movements.rows.length === 0 ? (
          <p className="py-8 text-center text-muted-foreground">{t("warehouse.kardex.empty")}</p>
        ) : (
          <ul className="flex flex-col divide-y rounded-xl bg-card ring-1 ring-foreground/10">
            {movements.rows.map((row) => {
              const quantity = toDecimal(row.quantity);
              const document = row.document;
              return (
                <li key={row.id} className="flex items-start gap-3 p-3">
                  <div className="min-w-0 flex-1">
                    <p className="font-medium">{kindText(row.kind)}</p>
                    <p className="text-sm text-muted-foreground tabular-nums">{row.at}</p>
                    {document === null ? (
                      <p className="text-sm text-muted-foreground">{t("warehouse.kardex.noDocument")}</p>
                    ) : (
                      <>
                        <p className="flex flex-wrap items-center gap-2 text-sm tabular-nums">
                          {document.type === "delivery_note" ? (
                            <a href={documentPdfPath(document.id)} target="_blank" rel="noopener" className="underline underline-offset-4">
                              {document.label}
                            </a>
                          ) : (
                            <span>{document.label}</span>
                          )}
                          {document.status === "voided" ? <DocumentStatusBadge status="voided" /> : null}
                        </p>
                        <p className="text-sm break-words text-muted-foreground">{document.customerName}</p>
                      </>
                    )}
                  </div>
                  <div className="shrink-0 text-right">
                    <p className={cn("text-lg font-semibold tabular-nums", quantity.isNegative() ? "text-destructive" : "text-emerald-700")}>
                      {quantity.isNegative() ? "" : "+"}
                      {formatQuantity(row.quantity)}
                    </p>
                    <p className="text-sm text-muted-foreground tabular-nums">
                      {t("warehouse.kardex.stockAfter", { quantity: formatQuantity(row.stockAfter) })}
                    </p>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
        <WarehousePager
          page={movements.page}
          pageCount={movements.pageCount}
          hrefFor={(target) => withParams(kardexPath(article.articleId), { pagina: target > 1 ? target : null })}
        />
      </section>
    </main>
  );
}
