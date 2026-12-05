import Link from "next/link";
import { notFound } from "next/navigation";

import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { formatDateTime } from "@/domain/dates";
import { formatMoney, formatPercentage, formatQuantity } from "@/domain/money";
import { percentageChange } from "@/domain/pricing";
import { unitPriceWithVat } from "@/domain/totals";
import { t } from "@/i18n/es";
import { parseRouteId } from "@/lib/params";
import { requireArea } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import { findArticle, getArticlePriceHistory } from "@/server/services/articles";

import { FixedPriceForm } from "../fixed-price-form";

const HISTORY_LIMIT = 200;

function DataRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[10rem_1fr] gap-2 py-1.5 text-sm">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 break-words">{children}</dd>
    </div>
  );
}

export default async function ArticleDetailPage({ params }: PageProps<"/admin/articulos/[id]">) {
  await requireArea("admin");

  const id = parseRouteId((await params).id);
  const db = getDb();
  const article = id === null ? null : await findArticle(db, id);
  if (!article) notFound();
  const history = await getArticlePriceHistory(db, article.id, HISTORY_LIMIT);

  const empty = <span className="text-muted-foreground">{t("articles.noValue")}</span>;

  return (
    <main className="flex w-full max-w-5xl flex-1 flex-col gap-4 p-4 md:p-8">
      <Link
        href="/admin/articulos"
        className="text-sm text-muted-foreground underline-offset-4 hover:underline"
      >
        ← {t("articles.back")}
      </Link>

      <header className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-mono text-sm text-muted-foreground">{article.code}</span>
            {article.active ? null : <Badge variant="outline">{t("articles.inactive")}</Badge>}
          </div>
          <h1 className="text-2xl font-semibold tracking-tight">{article.description}</h1>
        </div>
        <Link
          href={`/admin/articulos/${article.id}/editar`}
          className={buttonVariants({ variant: "outline", size: "lg" })}
        >
          {t("articles.editAction")}
        </Link>
      </header>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>{t("articles.detail.data")}</CardTitle>
          </CardHeader>
          <CardContent>
            <dl className="divide-y">
              <DataRow label={t("articles.form.unit")}>{article.unitName}</DataRow>
              <DataRow label={t("articles.form.category")}>
                {article.categoryName ?? empty}
              </DataRow>
              <DataRow label={t("articles.form.supplier")}>
                {article.supplierName ?? empty}
              </DataRow>
              <DataRow label={t("articles.form.supplierCode")}>
                {article.supplierCode ? (
                  <span className="font-mono">{article.supplierCode}</span>
                ) : (
                  empty
                )}
              </DataRow>
              <DataRow label={t("articles.form.vatRate")}>
                {formatPercentage(article.vatRate)}
              </DataRow>
              <DataRow label={t("articles.detail.stock")}>
                <span className="tabular-nums">
                  {formatQuantity(article.stock)} {article.unitName.toLowerCase()}
                </span>
              </DataRow>
            </dl>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>{t("prices.title")}</CardTitle>
          </CardHeader>
          <CardContent>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t("prices.list")}</TableHead>
                  <TableHead className="text-right">{t("prices.withoutVat")}</TableHead>
                  <TableHead className="text-right">{t("prices.withVat")}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                <TableRow>
                  <TableCell className="font-medium">{t("prices.cost")}</TableCell>
                  <TableCell className="text-right tabular-nums">
                    {formatMoney(article.cost)}
                  </TableCell>
                  <TableCell className="text-right tabular-nums text-muted-foreground">
                    {formatMoney(unitPriceWithVat(article.cost, article.vatRate))}
                  </TableCell>
                </TableRow>
                {article.lists.map((list) => {
                  const price =
                    article.prices.find((entry) => entry.priceListId === list.id)?.price ?? null;
                  return (
                    <TableRow key={list.id}>
                      <TableCell className="whitespace-normal">
                        <div className="font-medium">{list.name}</div>
                        <div className="text-xs text-muted-foreground">
                          {list.type === "margin" && list.defaultMargin !== null
                            ? t("prices.marginList", {
                                margin: formatPercentage(list.defaultMargin),
                              })
                            : t("prices.fixedList")}
                        </div>
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        {list.type === "fixed" ? (
                          <FixedPriceForm
                            articleId={article.id}
                            priceListId={list.id}
                            priceListName={list.name}
                            price={price}
                          />
                        ) : price === null ? (
                          <span className="text-muted-foreground">{t("prices.noPrice")}</span>
                        ) : (
                          <span className="font-medium">{formatMoney(price)}</span>
                        )}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        {price === null
                          ? empty
                          : formatMoney(unitPriceWithVat(price, article.vatRate))}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>{t("prices.history.title")}</CardTitle>
        </CardHeader>
        <CardContent>
          {history.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t("prices.history.empty")}</p>
          ) : (
            <>
              <Table className="min-w-[46rem]">
                <TableHeader>
                  <TableRow className="[&>th]:whitespace-nowrap [&>th]:px-3">
                    <TableHead>{t("prices.history.date")}</TableHead>
                    <TableHead>{t("prices.history.concept")}</TableHead>
                    <TableHead className="text-right">{t("prices.history.from")}</TableHead>
                    <TableHead className="text-right">{t("prices.history.to")}</TableHead>
                    <TableHead className="text-right">{t("prices.history.change")}</TableHead>
                    <TableHead>{t("prices.history.user")}</TableHead>
                    <TableHead>{t("prices.history.source")}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {history.map((entry) => {
                    const change = percentageChange(entry.oldPrice, entry.newPrice);
                    return (
                      <TableRow key={entry.id}>
                        <TableCell className="tabular-nums">
                          {formatDateTime(entry.createdAt)}
                        </TableCell>
                        <TableCell className={entry.priceListId === null ? "font-medium" : ""}>
                          {entry.priceListId === null
                            ? t("prices.cost")
                            : (entry.priceListName ?? empty)}
                        </TableCell>
                        <TableCell className="text-right tabular-nums text-muted-foreground">
                          {entry.oldPrice === null ? empty : formatMoney(entry.oldPrice)}
                        </TableCell>
                        <TableCell className="text-right tabular-nums">
                          {formatMoney(entry.newPrice)}
                        </TableCell>
                        <TableCell className="text-right tabular-nums">
                          {change === null ? empty : formatPercentage(change, { signed: true })}
                        </TableCell>
                        <TableCell>{entry.userName}</TableCell>
                        <TableCell>{t(`prices.history.sources.${entry.source}`)}</TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
              {history.length === HISTORY_LIMIT ? (
                <p className="pt-3 text-xs text-muted-foreground">
                  {t("prices.history.limited", { count: HISTORY_LIMIT })}
                </p>
              ) : null}
            </>
          )}
        </CardContent>
      </Card>
    </main>
  );
}
