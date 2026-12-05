import Link from "next/link";
import { notFound } from "next/navigation";

import { StockpileDeliveryForm } from "@/components/stockpiles/delivery-form";
import { VoidStockpileDeliveryButton } from "@/components/stockpiles/void-delivery-button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { formatDocNumber } from "@/domain/customer";
import { formatIsoDate } from "@/domain/dates";
import { documentPdfPath } from "@/domain/document-pdf";
import { formatQuantity, toDecimal } from "@/domain/money";
import { t } from "@/i18n/es";
import { formatQuantityWithUnit } from "@/lib/units";
import { parseRouteId } from "@/lib/params";
import { requireArea } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import { getCustomerStockpile } from "@/server/services/stockpiles";

import { deliverStockpileFromCounter, voidStockpileDeliveryFromCounter } from "../actions";
import { STOCKPILES_BASE_PATH } from "../paths";

function Quantity({ value, muted = false }: { value: string; muted?: boolean }) {
  return <span className={muted ? "text-muted-foreground" : undefined}>{formatQuantity(value)}</span>;
}

/** Share of what was invoiced that already left (delivered / (invoiced − credited)). */
function deliveredPercent(article: { invoiced: string; credited: string; delivered: string }): number {
  const owed = toDecimal(article.invoiced).minus(toDecimal(article.credited));
  if (!owed.greaterThan(0)) return 100;
  const percent = toDecimal(article.delivered).dividedBy(owed).times(100);
  return Math.min(Math.max(Math.round(percent.toNumber()), 0), 100);
}

export default async function CustomerStockpilePage({ params }: PageProps<"/mostrador/acopios/[customerId]">) {
  await requireArea("counter");
  const id = parseRouteId((await params).customerId);
  const stockpile = id === null ? null : await getCustomerStockpile(getDb(), id);
  if (id === null || stockpile === null) notFound();

  const { customer } = stockpile;
  const pendingArticles = stockpile.articles.filter((article) => toDecimal(article.pending).greaterThan(0));
  const deliverable = stockpile.articles
    .filter((article) => toDecimal(article.available).greaterThan(0))
    .map((article) => ({
      articleId: article.articleId,
      code: article.code,
      description: article.description,
      unitCode: article.unitCode,
      available: article.available,
    }));
  const voidOffered = new Set<number>();

  return (
    <main className="flex w-full max-w-6xl flex-1 flex-col gap-5 p-4 md:p-8">
      <Link href={STOCKPILES_BASE_PATH} className="text-sm text-muted-foreground underline-offset-4 hover:underline">
        ← {t("stockpiles.detail.back")}
      </Link>

      <header className="flex flex-col gap-1">
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="text-2xl font-semibold tracking-tight">{customer.legalName}</h1>
          {customer.active ? null : <Badge variant="outline">{t("customers.inactive")}</Badge>}
        </div>
        <p className="text-sm text-muted-foreground">
          {t(`customers.vatConditions.${customer.vatCondition}`)}
          {customer.docNumber ? ` · ${formatDocNumber(customer.docType, customer.docNumber)}` : ""}
          {" · "}
          <Link href={`/mostrador/clientes/${customer.id}`} className="underline-offset-4 hover:underline">
            {t("stockpiles.detail.viewCustomer")}
          </Link>
          {" · "}
          <Link href={`/mostrador/cuenta-corriente/${customer.id}`} className="underline-offset-4 hover:underline">
            {t("stockpiles.detail.viewAccount")}
          </Link>
        </p>
        <p className="font-medium">
          {pendingArticles.length === 0
            ? t("stockpiles.detail.nothing")
            : pendingArticles.length === 1
              ? t("stockpiles.detail.summaryOne")
              : t("stockpiles.detail.summary", { count: pendingArticles.length })}
        </p>
      </header>

      <div className="grid gap-5 lg:grid-cols-[3fr_2fr]">
        <section className="flex min-w-0 flex-col gap-3">
          <h2 className="text-lg font-semibold">{t("stockpiles.detail.articlesTitle")}</h2>
          {stockpile.articles.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t("stockpiles.detail.nothing")}</p>
          ) : (
            <ul className="flex flex-col gap-3">
              {stockpile.articles.map((article) => {
                const percent = deliveredPercent(article);
                const reserved = toDecimal(article.pending).minus(toDecimal(article.available));
                const done = !toDecimal(article.pending).greaterThan(0);
                return (
                  <li key={article.articleId} className={`rounded-xl p-3 ring-1 ring-foreground/10 ${done ? "opacity-70" : ""}`}>
                    <div className="flex flex-wrap items-baseline justify-between gap-2">
                      <p className="font-medium">
                        <span className="tabular-nums text-muted-foreground">{article.code}</span> {article.description}
                        {article.active ? null : (
                          <Badge variant="outline" className="ml-2">
                            {t("stockpiles.detail.inactiveArticle")}
                          </Badge>
                        )}
                      </p>
                      <p className="text-lg font-semibold tabular-nums">
                        {formatQuantityWithUnit(article.pending, article.unitCode)}{" "}
                        <span className="text-sm font-normal text-muted-foreground">{t("stockpiles.detail.columns.pending")}</span>
                      </p>
                    </div>
                    <div
                      className="mt-2 h-2 overflow-hidden rounded-full bg-muted"
                      role="progressbar"
                      aria-valuemin={0}
                      aria-valuemax={100}
                      aria-valuenow={percent}
                      aria-label={t("stockpiles.detail.progress", { percent })}
                    >
                      <div className="h-full bg-primary" style={{ width: `${percent}%` }} />
                    </div>
                    <dl className="mt-2 grid grid-cols-2 gap-x-4 gap-y-1 text-sm sm:grid-cols-4">
                      <div>
                        <dt className="text-muted-foreground">{t("stockpiles.detail.columns.invoiced")}</dt>
                        <dd className="tabular-nums">{formatQuantity(article.invoiced)}</dd>
                      </div>
                      <div>
                        <dt className="text-muted-foreground">{t("stockpiles.detail.columns.credited")}</dt>
                        <dd className="tabular-nums">
                          <Quantity value={article.credited} muted={toDecimal(article.credited).isZero()} />
                        </dd>
                      </div>
                      <div>
                        <dt className="text-muted-foreground">{t("stockpiles.detail.columns.delivered")}</dt>
                        <dd className="tabular-nums">{formatQuantity(article.delivered)}</dd>
                      </div>
                      <div>
                        <dt className="text-muted-foreground">{t("stockpiles.detail.columns.lastDelivery")}</dt>
                        <dd className="tabular-nums">
                          {article.lastDeliveryDate === null
                            ? t("stockpiles.detail.noDelivery")
                            : formatIsoDate(article.lastDeliveryDate)}
                        </dd>
                      </div>
                    </dl>
                    {reserved.greaterThan(0) ? (
                      <p className="mt-1 text-sm text-amber-700">
                        {t("stockpiles.detail.reserved", { quantity: formatQuantity(reserved) })}
                      </p>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        <Card className="self-start">
          <CardHeader>
            <CardTitle>{t("stockpiles.deliver.title")}</CardTitle>
          </CardHeader>
          <CardContent>
            {/* Rendered even with nothing left: the form says so and keeps its last result. */}
            <StockpileDeliveryForm customerId={customer.id} articles={deliverable} action={deliverStockpileFromCounter} />
          </CardContent>
        </Card>
      </div>

      <section className="flex flex-col gap-3">
        <div>
          <h2 className="text-lg font-semibold">{t("stockpiles.detail.openTitle")}</h2>
          <p className="text-sm text-muted-foreground">{t("stockpiles.detail.openHint")}</p>
        </div>
        {stockpile.openSources.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("stockpiles.detail.openEmpty")}</p>
        ) : (
          <div className="rounded-xl ring-1 ring-foreground/10">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t("stockpiles.detail.openColumns.document")}</TableHead>
                  <TableHead>{t("stockpiles.detail.openColumns.date")}</TableHead>
                  <TableHead>{t("stockpiles.detail.openColumns.article")}</TableHead>
                  <TableHead className="text-right">{t("stockpiles.detail.openColumns.quantity")}</TableHead>
                  <TableHead className="text-right">{t("stockpiles.detail.openColumns.delivered")}</TableHead>
                  <TableHead className="text-right">{t("stockpiles.detail.openColumns.pending")}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {stockpile.openSources.flatMap((source) =>
                  source.lines.map((line, index) => (
                    <TableRow key={`${source.documentId ?? "opening"}-${line.articleId}`}>
                      <TableCell>
                        {index > 0 ? null : source.documentId === null ? (
                          t("stockpiles.detail.opening")
                        ) : (
                          <a
                            href={documentPdfPath(source.documentId)}
                            target="_blank"
                            rel="noopener"
                            className="font-medium underline-offset-4 hover:underline"
                          >
                            {source.label}
                          </a>
                        )}
                      </TableCell>
                      <TableCell className="tabular-nums">{index > 0 ? null : formatIsoDate(source.date)}</TableCell>
                      <TableCell className="max-w-64 whitespace-normal">
                        <span className="tabular-nums text-muted-foreground">{line.code}</span> {line.description}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">{formatQuantity(line.quantity)}</TableCell>
                      <TableCell className="text-right tabular-nums">{formatQuantity(line.delivered)}</TableCell>
                      <TableCell className="text-right font-semibold tabular-nums">{formatQuantity(line.pending)}</TableCell>
                    </TableRow>
                  )),
                )}
              </TableBody>
            </Table>
          </div>
        )}
      </section>

      <section className="flex flex-col gap-3">
        <h2 className="text-lg font-semibold">{t("stockpiles.detail.historyTitle")}</h2>
        {stockpile.history.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("stockpiles.detail.historyEmpty")}</p>
        ) : (
          <div className="rounded-xl ring-1 ring-foreground/10">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t("stockpiles.detail.historyColumns.date")}</TableHead>
                  <TableHead>{t("stockpiles.detail.historyColumns.document")}</TableHead>
                  <TableHead>{t("stockpiles.detail.historyColumns.article")}</TableHead>
                  <TableHead className="text-right">{t("stockpiles.detail.historyColumns.quantity")}</TableHead>
                  <TableHead className="text-right">{t("stockpiles.detail.historyColumns.pending")}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {stockpile.history.map((entry) => {
                  const quantity = toDecimal(entry.quantity);
                  // One "Anular entrega" per issued delivery (its first row; one row per article).
                  const voidable =
                    entry.kind === "delivery" &&
                    entry.documentStatus === "issued" &&
                    entry.documentId !== null &&
                    !voidOffered.has(entry.documentId);
                  if (voidable) voidOffered.add(entry.documentId!);
                  return (
                    <TableRow key={entry.movementId}>
                      <TableCell className="tabular-nums">{formatIsoDate(entry.date)}</TableCell>
                      <TableCell className="whitespace-normal">
                        <span className="text-muted-foreground">{t(`stockpiles.detail.kinds.${entry.kind}`)}</span>
                        {entry.documentId === null ? null : (
                          <>
                            {" · "}
                            <a
                              href={documentPdfPath(entry.documentId)}
                              target="_blank"
                              rel="noopener"
                              className="underline-offset-4 hover:underline"
                            >
                              {entry.label}
                            </a>
                          </>
                        )}
                        {entry.documentStatus === "voided" && entry.kind !== "delivery_void" ? (
                          <Badge variant="outline" className="ml-2">
                            {t("stockpiles.detail.voided")}
                          </Badge>
                        ) : null}
                        {voidable ? (
                          <span className="ml-2 inline-block">
                            <VoidStockpileDeliveryButton
                              documentId={entry.documentId!}
                              label={entry.label ?? ""}
                              action={voidStockpileDeliveryFromCounter}
                            />
                          </span>
                        ) : null}
                      </TableCell>
                      <TableCell className="max-w-64 whitespace-normal">
                        <span className="tabular-nums text-muted-foreground">{entry.code}</span> {entry.description}
                      </TableCell>
                      <TableCell
                        className={`text-right tabular-nums ${quantity.isNegative() ? "" : "text-emerald-700"}`}
                      >
                        {quantity.isNegative() ? "" : "+"}
                        {formatQuantity(entry.quantity)}
                      </TableCell>
                      <TableCell className="text-right font-medium tabular-nums">
                        {formatQuantity(entry.pendingAfter)}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
        )}
      </section>
    </main>
  );
}
