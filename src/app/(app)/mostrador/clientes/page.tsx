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
import { formatDocNumber, isGenericCustomer } from "@/domain/customer";
import { formatMoney, toDecimal } from "@/domain/money";
import { t } from "@/i18n/es";
import { firstValue } from "@/lib/params";
import { requireArea } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import { type CustomerStatusFilter, listCustomers } from "@/server/services/customers";

const BASE_PATH = "/mostrador/clientes";
const STATUSES = ["active", "inactive", "all"] as const satisfies readonly CustomerStatusFilter[];

function listHref(query: string, status: CustomerStatusFilter, page: number): string {
  const params = new URLSearchParams();
  if (query) params.set("q", query);
  if (status !== "active") params.set("estado", status);
  if (page > 1) params.set("pagina", String(page));
  const search = params.toString();
  return search ? `${BASE_PATH}?${search}` : BASE_PATH;
}

export default async function CounterCustomersPage({
  searchParams,
}: PageProps<"/mostrador/clientes">) {
  await requireArea("counter");

  const params = await searchParams;
  const query = firstValue(params.q).trim().slice(0, 100);
  const statusParam = firstValue(params.estado);
  const status = STATUSES.find((candidate) => candidate === statusParam) ?? "active";
  const requestedPage = Number.parseInt(firstValue(params.pagina), 10);

  const { rows, total, page, pageCount } = await listCustomers(getDb(), {
    query,
    status,
    page: Number.isFinite(requestedPage) ? requestedPage : 1,
  });

  return (
    <main className="flex w-full max-w-6xl flex-1 flex-col gap-4 p-4 md:p-8">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold tracking-tight">{t("customers.title")}</h1>
        <Link href={`${BASE_PATH}/nuevo`} className={buttonVariants({ size: "lg" })}>
          {t("customers.new")}
        </Link>
      </header>

      <Form key={`${query}|${status}`} action={BASE_PATH} className="flex flex-wrap items-center gap-2" role="search">
        <Input
          name="q"
          type="search"
          defaultValue={query}
          placeholder={t("customers.search.placeholder")}
          aria-label={t("customers.search.label")}
          autoFocus
          autoComplete="off"
          className="h-9 min-w-0 flex-1 basis-64"
        />
        <NativeSelect
          name="estado"
          defaultValue={status}
          aria-label={t("customers.search.status")}
          className="w-auto"
        >
          {STATUSES.map((value) => (
            <option key={value} value={value}>
              {t(`customers.status.${value}`)}
            </option>
          ))}
        </NativeSelect>
        <Button type="submit" variant="outline" size="lg">
          {t("customers.search.submit")}
        </Button>
        {query || status !== "active" ? (
          <Link href={BASE_PATH} className={buttonVariants({ variant: "ghost", size: "lg" })}>
            {t("customers.search.clear")}
          </Link>
        ) : null}
      </Form>

      {rows.length === 0 ? (
        <p className="py-8 text-center text-muted-foreground">{t("customers.empty")}</p>
      ) : (
        <div className="rounded-xl ring-1 ring-foreground/10">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("customers.columns.legalName")}</TableHead>
                <TableHead>{t("customers.columns.vatCondition")}</TableHead>
                <TableHead>{t("customers.columns.document")}</TableHead>
                <TableHead>{t("customers.columns.phone")}</TableHead>
                <TableHead>{t("customers.columns.priceList")}</TableHead>
                <TableHead className="text-right">{t("customers.columns.balance")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((customer) => (
                <TableRow key={customer.id}>
                  <TableCell className="max-w-80 whitespace-normal">
                    <Link
                      href={`${BASE_PATH}/${customer.id}`}
                      className="font-medium underline-offset-4 hover:underline"
                    >
                      {customer.legalName}
                    </Link>
                    {isGenericCustomer(customer) ? (
                      <Badge variant="secondary" className="ml-2">
                        {t("customers.generic")}
                      </Badge>
                    ) : null}
                    {customer.active ? null : (
                      <Badge variant="outline" className="ml-2">
                        {t("customers.inactive")}
                      </Badge>
                    )}
                  </TableCell>
                  <TableCell>{t(`customers.vatConditions.${customer.vatCondition}`)}</TableCell>
                  <TableCell className="tabular-nums">
                    {customer.docNumber ? (
                      <>
                        <span className="text-muted-foreground">
                          {customer.docType ? t(`customers.docShort.${customer.docType}`) : ""}
                        </span>{" "}
                        {formatDocNumber(customer.docType, customer.docNumber)}
                      </>
                    ) : (
                      <span className="text-muted-foreground">{t("customers.noValue")}</span>
                    )}
                  </TableCell>
                  <TableCell className="tabular-nums">
                    {customer.phone ?? (
                      <span className="text-muted-foreground">{t("customers.noValue")}</span>
                    )}
                  </TableCell>
                  <TableCell>
                    {customer.priceListName ?? (
                      <span className="text-muted-foreground">
                        {t("customers.defaultPriceList")}
                      </span>
                    )}
                  </TableCell>
                  <TableCell
                    className={
                      toDecimal(customer.balance).isZero()
                        ? "text-right tabular-nums text-muted-foreground"
                        : "text-right font-medium tabular-nums"
                    }
                  >
                    {formatMoney(customer.balance)}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}

      <footer className="flex flex-wrap items-center justify-between gap-3 text-sm text-muted-foreground">
        <span>{total === 1 ? t("customers.countOne") : t("customers.count", { count: total })}</span>
        {pageCount > 1 ? (
          <nav aria-label={t("customers.pagination.label")} className="flex items-center gap-2">
            {page > 1 ? (
              <Link
                href={listHref(query, status, page - 1)}
                className={buttonVariants({ variant: "outline" })}
              >
                {t("customers.pagination.previous")}
              </Link>
            ) : null}
            <span>{t("customers.pagination.page", { page, pages: pageCount })}</span>
            {page < pageCount ? (
              <Link
                href={listHref(query, status, page + 1)}
                className={buttonVariants({ variant: "outline" })}
              >
                {t("customers.pagination.next")}
              </Link>
            ) : null}
          </nav>
        ) : null}
      </footer>
    </main>
  );
}
