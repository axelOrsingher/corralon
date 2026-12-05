import Form from "next/form";
import Link from "next/link";

import { NativeSelect } from "@/components/form/field";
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
import { formatMoney, formatQuantity, toDecimal } from "@/domain/money";
import { unitPriceWithVat } from "@/domain/totals";
import { t } from "@/i18n/es";
import { firstValue, parseRouteId } from "@/lib/params";
import { requireArea } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import { listArticles } from "@/server/services/articles";
import { listCategories, listSupplierOptions } from "@/server/services/catalog";

const BASE_PATH = "/admin/articulos";

type Filters = {
  query: string;
  categoryId: number | null;
  supplierId: number | null;
  includeInactive: boolean;
};

function listHref(filters: Filters, page: number): string {
  const params = new URLSearchParams();
  if (filters.query) params.set("q", filters.query);
  if (filters.categoryId !== null) params.set("rubro", String(filters.categoryId));
  if (filters.supplierId !== null) params.set("proveedor", String(filters.supplierId));
  if (filters.includeInactive) params.set("inactivos", "1");
  if (page > 1) params.set("pagina", String(page));
  const search = params.toString();
  return search ? `${BASE_PATH}?${search}` : BASE_PATH;
}

export default async function AdminArticlesPage({ searchParams }: PageProps<"/admin/articulos">) {
  await requireArea("admin");

  const params = await searchParams;
  const db = getDb();
  const [categories, suppliers] = await Promise.all([listCategories(db), listSupplierOptions(db)]);

  // An id that is not in the options (stale link, typed by hand) is ignored, not an error.
  const requestedCategory = parseRouteId(firstValue(params.rubro));
  const requestedSupplier = parseRouteId(firstValue(params.proveedor));
  const filters: Filters = {
    query: firstValue(params.q).trim().slice(0, 100),
    categoryId: categories.some((category) => category.id === requestedCategory)
      ? requestedCategory
      : null,
    supplierId: suppliers.some((supplier) => supplier.id === requestedSupplier)
      ? requestedSupplier
      : null,
    includeInactive: firstValue(params.inactivos) === "1",
  };
  const requestedPage = Number.parseInt(firstValue(params.pagina), 10);

  const { rows, lists, total, page, pageCount } = await listArticles(db, {
    search: filters.query,
    categoryId: filters.categoryId,
    supplierId: filters.supplierId,
    includeInactive: filters.includeInactive,
    page: Number.isFinite(requestedPage) ? requestedPage : 1,
  });

  const filtered =
    filters.query !== "" ||
    filters.categoryId !== null ||
    filters.supplierId !== null ||
    filters.includeInactive;
  const empty = <span className="text-muted-foreground">{t("articles.noValue")}</span>;

  return (
    <main className="flex w-full flex-1 flex-col gap-4 p-4 md:p-8">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold tracking-tight">{t("articles.title")}</h1>
        <div className="flex flex-wrap gap-2">
          <Link
            href={`${BASE_PATH}/aumento`}
            className={buttonVariants({ variant: "outline", size: "lg" })}
          >
            {t("prices.bulk.action")}
          </Link>
          <Link href={`${BASE_PATH}/nuevo`} className={buttonVariants({ size: "lg" })}>
            {t("articles.new")}
          </Link>
        </div>
      </header>

      <Form key={JSON.stringify([filters.query, filters.categoryId, filters.supplierId])} action={BASE_PATH} className="flex flex-wrap items-center gap-2" role="search">
        <Input
          name="q"
          type="search"
          defaultValue={filters.query}
          placeholder={t("articles.search.placeholder")}
          aria-label={t("articles.search.label")}
          autoFocus
          autoComplete="off"
          className="h-9 min-w-0 flex-1 basis-72"
        />
        <NativeSelect
          name="rubro"
          defaultValue={filters.categoryId ?? ""}
          aria-label={t("articles.search.category")}
          className="w-auto max-w-64"
        >
          <option value="">{t("articles.search.allCategories")}</option>
          {categories.map((category) => (
            <option key={category.id} value={category.id}>
              {category.label}
            </option>
          ))}
        </NativeSelect>
        <NativeSelect
          name="proveedor"
          defaultValue={filters.supplierId ?? ""}
          aria-label={t("articles.search.supplier")}
          className="w-auto max-w-64"
        >
          <option value="">{t("articles.search.allSuppliers")}</option>
          {suppliers.map((supplier) => (
            <option key={supplier.id} value={supplier.id}>
              {supplier.legalName}
            </option>
          ))}
        </NativeSelect>
        <label className="flex h-9 items-center gap-2 px-1 text-sm">
          <input
            type="checkbox"
            name="inactivos"
            value="1"
            defaultChecked={filters.includeInactive}
            className="size-4"
          />
          {t("articles.search.includeInactive")}
        </label>
        <Button type="submit" variant="outline" size="lg">
          {t("articles.search.submit")}
        </Button>
        {filtered ? (
          <Link href={BASE_PATH} className={buttonVariants({ variant: "ghost", size: "lg" })}>
            {t("articles.search.clear")}
          </Link>
        ) : null}
      </Form>

      {rows.length === 0 ? (
        <p className="py-8 text-center text-muted-foreground">{t("articles.empty")}</p>
      ) : (
        <div className="rounded-xl ring-1 ring-foreground/10">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("articles.columns.code")}</TableHead>
                <TableHead>{t("articles.columns.description")}</TableHead>
                <TableHead>{t("articles.columns.unit")}</TableHead>
                <TableHead>{t("articles.columns.supplier")}</TableHead>
                <TableHead className="text-right">{t("articles.columns.cost")}</TableHead>
                {lists.map((list) => (
                  <TableHead key={list.id} className="text-right">
                    {list.name}
                  </TableHead>
                ))}
                <TableHead className="text-right">{t("articles.columns.stock")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((article) => (
                <TableRow key={article.id} className="align-top">
                  <TableCell className="font-mono text-xs">
                    <Link
                      href={`${BASE_PATH}/${article.id}`}
                      className="font-medium underline-offset-4 hover:underline"
                    >
                      {article.code}
                    </Link>
                  </TableCell>
                  <TableCell className="max-w-96 min-w-56 whitespace-normal">
                    <Link
                      href={`${BASE_PATH}/${article.id}`}
                      className="underline-offset-4 hover:underline"
                    >
                      {article.description}
                    </Link>
                    {article.active ? null : (
                      <Badge variant="outline" className="ml-2">
                        {t("articles.inactive")}
                      </Badge>
                    )}
                    {article.categoryName ? (
                      <div className="text-xs text-muted-foreground">{article.categoryName}</div>
                    ) : null}
                  </TableCell>
                  <TableCell>{article.unitName}</TableCell>
                  <TableCell className="max-w-56 whitespace-normal">
                    {article.supplierName ?? empty}
                    {article.supplierCode ? (
                      <div className="font-mono text-xs text-muted-foreground">
                        {article.supplierCode}
                      </div>
                    ) : null}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {formatMoney(article.cost)}
                  </TableCell>
                  {article.prices.map(({ priceListId, price }) => (
                    <TableCell key={priceListId} className="text-right tabular-nums">
                      {price === null ? (
                        empty
                      ) : (
                        <>
                          <div className="font-medium">{formatMoney(price)}</div>
                          <div className="text-xs text-muted-foreground">
                            {formatMoney(unitPriceWithVat(price, article.vatRate))}{" "}
                            {t("prices.withVatShort")}
                          </div>
                        </>
                      )}
                    </TableCell>
                  ))}
                  <TableCell
                    className={
                      toDecimal(article.stock).isZero()
                        ? "text-right tabular-nums text-muted-foreground"
                        : "text-right tabular-nums"
                    }
                  >
                    {formatQuantity(article.stock)}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}

      <footer className="flex flex-wrap items-center justify-between gap-3 text-sm text-muted-foreground">
        <span>
          {total === 1 ? t("articles.countOne") : t("articles.count", { count: total })}
          {" · "}
          {t("articles.vatNote")}
        </span>
        {pageCount > 1 ? (
          <nav aria-label={t("articles.pagination.label")} className="flex items-center gap-2">
            {page > 1 ? (
              <Link
                href={listHref(filters, page - 1)}
                className={buttonVariants({ variant: "outline" })}
              >
                {t("articles.pagination.previous")}
              </Link>
            ) : null}
            <span>{t("articles.pagination.page", { page, pages: pageCount })}</span>
            {page < pageCount ? (
              <Link
                href={listHref(filters, page + 1)}
                className={buttonVariants({ variant: "outline" })}
              >
                {t("articles.pagination.next")}
              </Link>
            ) : null}
          </nav>
        ) : null}
      </footer>
    </main>
  );
}
