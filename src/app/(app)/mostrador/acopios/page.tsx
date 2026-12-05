import Form from "next/form";
import Link from "next/link";
import { redirect } from "next/navigation";

import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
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
import { formatMoney, formatQuantity, toDecimal } from "@/domain/money";
import { t } from "@/i18n/es";
import { formatQuantityWithUnit } from "@/lib/units";
import { firstValue, parseRouteId } from "@/lib/params";
import { requireArea } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import { listCustomersWithStockpile, listPendingByArticle } from "@/server/services/stockpiles";

import { STOCKPILES_BASE_PATH, STOCKPILES_BY_ARTICLE_PATH, stockpilePath } from "./paths";

function Tabs({ active }: { active: "customers" | "articles" }) {
  const tab = (key: "customers" | "articles", href: string) => (
    <Link
      href={href}
      aria-current={active === key ? "page" : undefined}
      className={buttonVariants({ variant: active === key ? "default" : "outline", size: "lg" })}
    >
      {t(`stockpiles.tabs.${key}`)}
    </Link>
  );
  return (
    <nav aria-label={t("stockpiles.tabs.label")} className="flex flex-wrap gap-2">
      {tab("customers", STOCKPILES_BASE_PATH)}
      {tab("articles", STOCKPILES_BY_ARTICLE_PATH)}
    </nav>
  );
}

async function ByCustomer({ query, page }: { query: string; page: number }) {
  const result = await listCustomersWithStockpile(getDb(), { search: query, page, withValuation: true });
  const pageHref = (target: number) => {
    const params = new URLSearchParams();
    if (query) params.set("q", query);
    if (target > 1) params.set("pagina", String(target));
    const text = params.toString();
    return text ? `${STOCKPILES_BASE_PATH}?${text}` : STOCKPILES_BASE_PATH;
  };
  return (
    <section className="flex flex-col gap-3">
      <Form key={query} action={STOCKPILES_BASE_PATH} className="flex flex-wrap items-center gap-2" role="search">
        <Input
          name="q"
          type="search"
          defaultValue={query}
          placeholder={t("stockpiles.search.placeholder")}
          aria-label={t("stockpiles.search.label")}
          autoFocus
          autoComplete="off"
          className="h-10 min-w-0 flex-1 basis-56"
        />
        <Button type="submit" variant="outline" size="lg">
          {t("stockpiles.search.submit")}
        </Button>
        {query ? (
          <Link href={STOCKPILES_BASE_PATH} className={buttonVariants({ variant: "ghost", size: "lg" })}>
            {t("stockpiles.search.clear")}
          </Link>
        ) : null}
      </Form>
      {result.rows.length === 0 ? (
        <p className="py-8 text-center text-muted-foreground">
          {query ? t("stockpiles.customers.emptySearch") : t("stockpiles.customers.empty")}
        </p>
      ) : (
        <>
          <div className="rounded-xl ring-1 ring-foreground/10">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t("stockpiles.customers.columns.customer")}</TableHead>
                  <TableHead className="hidden md:table-cell">{t("stockpiles.customers.columns.document")}</TableHead>
                  <TableHead className="text-right">{t("stockpiles.customers.columns.articles")}</TableHead>
                  <TableHead className="hidden sm:table-cell">{t("stockpiles.customers.columns.lastMovement")}</TableHead>
                  <TableHead className="text-right">{t("stockpiles.customers.columns.valuation")}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {result.rows.map((row) => (
                  <TableRow key={row.customerId}>
                    <TableCell className="max-w-80 whitespace-normal">
                      <Link href={stockpilePath(row.customerId)} className="font-medium underline-offset-4 hover:underline">
                        {row.legalName}
                      </Link>
                      {row.active ? null : (
                        <Badge variant="outline" className="ml-2">
                          {t("customers.inactive")}
                        </Badge>
                      )}
                    </TableCell>
                    <TableCell className="hidden tabular-nums md:table-cell">
                      {row.docNumber ? formatDocNumber(row.docType, row.docNumber) : t("customers.noValue")}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{row.pendingArticles}</TableCell>
                    <TableCell className="hidden tabular-nums sm:table-cell">{formatIsoDate(row.lastMovementDate)}</TableCell>
                    <TableCell className="text-right tabular-nums">
                      {formatMoney(row.valuation ?? "0")}
                      {row.unpricedArticles > 0 ? (
                        <span className="block text-xs text-muted-foreground">
                          {t("stockpiles.customers.unpriced", { count: row.unpricedArticles })}
                        </span>
                      ) : null}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
          <p className="text-xs text-muted-foreground">{t("stockpiles.customers.valuationHint")}</p>
          {result.pageCount > 1 ? (
            <nav className="flex items-center justify-between gap-2 text-sm">
              {result.page > 1 ? (
                <Link href={pageHref(result.page - 1)} className={buttonVariants({ variant: "outline" })}>
                  {t("stockpiles.customers.previous")}
                </Link>
              ) : (
                <span />
              )}
              <span className="text-muted-foreground">
                {t("stockpiles.customers.page", { page: result.page, pages: result.pageCount })}
              </span>
              {result.page < result.pageCount ? (
                <Link href={pageHref(result.page + 1)} className={buttonVariants({ variant: "outline" })}>
                  {t("stockpiles.customers.next")}
                </Link>
              ) : (
                <span />
              )}
            </nav>
          ) : null}
        </>
      )}
    </section>
  );
}

async function ByArticle() {
  const rows = await listPendingByArticle(getDb());
  if (rows.length === 0) {
    return <p className="py-8 text-center text-muted-foreground">{t("stockpiles.articles.empty")}</p>;
  }
  return (
    <section className="flex flex-col gap-3">
      <p className="text-sm text-muted-foreground">{t("stockpiles.articles.hint")}</p>
      <div className="rounded-xl ring-1 ring-foreground/10">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t("stockpiles.articles.columns.code")}</TableHead>
              <TableHead>{t("stockpiles.articles.columns.description")}</TableHead>
              <TableHead className="text-right">{t("stockpiles.articles.columns.pending")}</TableHead>
              <TableHead className="hidden text-right sm:table-cell">{t("stockpiles.articles.columns.customers")}</TableHead>
              <TableHead className="text-right">{t("stockpiles.articles.columns.stock")}</TableHead>
              <TableHead className="text-right">{t("stockpiles.articles.columns.shortage")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((row) => {
              const short = toDecimal(row.shortage).greaterThan(0);
              return (
                <TableRow key={row.articleId} className={short ? "bg-destructive/5" : undefined}>
                  <TableCell className="tabular-nums">{row.code}</TableCell>
                  <TableCell className="max-w-72 whitespace-normal">{row.description}</TableCell>
                  <TableCell className="text-right font-medium tabular-nums whitespace-nowrap">
                    {formatQuantityWithUnit(row.pending, row.unitCode)}
                  </TableCell>
                  <TableCell className="hidden text-right tabular-nums sm:table-cell">{row.customers}</TableCell>
                  <TableCell className="text-right tabular-nums whitespace-nowrap">
                    {formatQuantityWithUnit(row.stock, row.unitCode)}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {short ? (
                      <Badge variant="destructive">{formatQuantity(row.shortage)}</Badge>
                    ) : (
                      <span className="text-muted-foreground">{formatQuantity("0")}</span>
                    )}
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </div>
    </section>
  );
}

/**
 * "Qué le debemos a cada cliente": customers with pending stockpile (search) or, per article,
 * what we owe against the current stock. `?cliente=<id>` (the link of the customer page) goes
 * straight to that customer.
 */
export default async function CounterStockpilesPage({ searchParams }: PageProps<"/mostrador/acopios">) {
  await requireArea("counter");
  const params = await searchParams;
  const customerId = parseRouteId(firstValue(params.cliente));
  if (customerId !== null) redirect(stockpilePath(customerId));
  const view = firstValue(params.vista) === "articulos" ? "articles" : "customers";
  const query = firstValue(params.q).trim().slice(0, 100);
  const page = Math.max(Number.parseInt(firstValue(params.pagina), 10) || 1, 1);

  return (
    <main className="flex w-full max-w-6xl flex-1 flex-col gap-4 p-4 md:p-8">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">{t("stockpiles.title")}</h1>
        <p className="text-sm text-muted-foreground">{t("stockpiles.subtitle")}</p>
      </div>
      <Tabs active={view} />
      {view === "articles" ? <ByArticle /> : <ByCustomer query={query} page={page} />}
    </main>
  );
}
