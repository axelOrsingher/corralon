import Form from "next/form";
import Link from "next/link";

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
import { t } from "@/i18n/es";
import { firstValue } from "@/lib/params";
import { requireArea } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import { listSuppliers } from "@/server/services/suppliers";

const BASE_PATH = "/admin/proveedores";

export default async function AdminSuppliersPage({
  searchParams,
}: PageProps<"/admin/proveedores">) {
  await requireArea("admin");

  const query = firstValue((await searchParams).q).trim().slice(0, 100);
  const rows = await listSuppliers(getDb(), query);
  const empty = <span className="text-muted-foreground">{t("suppliers.noValue")}</span>;

  return (
    <main className="flex w-full max-w-5xl flex-1 flex-col gap-4 p-4 md:p-8">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold tracking-tight">{t("suppliers.title")}</h1>
        <Link href={`${BASE_PATH}/nuevo`} className={buttonVariants({ size: "lg" })}>
          {t("suppliers.new")}
        </Link>
      </header>

      <Form key={query} action={BASE_PATH} className="flex flex-wrap items-center gap-2" role="search">
        <Input
          name="q"
          type="search"
          defaultValue={query}
          placeholder={t("suppliers.search.placeholder")}
          aria-label={t("suppliers.search.label")}
          autoFocus
          autoComplete="off"
          className="h-9 min-w-0 flex-1 basis-64"
        />
        <Button type="submit" variant="outline" size="lg">
          {t("suppliers.search.submit")}
        </Button>
        {query ? (
          <Link href={BASE_PATH} className={buttonVariants({ variant: "ghost", size: "lg" })}>
            {t("suppliers.search.clear")}
          </Link>
        ) : null}
      </Form>

      {rows.length === 0 ? (
        <p className="py-8 text-center text-muted-foreground">{t("suppliers.empty")}</p>
      ) : (
        <div className="rounded-xl ring-1 ring-foreground/10">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("suppliers.columns.legalName")}</TableHead>
                <TableHead>{t("suppliers.columns.taxId")}</TableHead>
                <TableHead>{t("suppliers.columns.phone")}</TableHead>
                <TableHead>{t("suppliers.columns.email")}</TableHead>
                <TableHead className="text-right">{t("suppliers.columns.articles")}</TableHead>
                <TableHead className="w-0" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((supplier) => (
                <TableRow key={supplier.id}>
                  <TableCell className="max-w-80 whitespace-normal font-medium">
                    <Link
                      href={`${BASE_PATH}/${supplier.id}`}
                      className="underline-offset-4 hover:underline"
                    >
                      {supplier.legalName}
                    </Link>
                  </TableCell>
                  <TableCell className="tabular-nums">
                    {supplier.taxId ? formatDocNumber("cuit", supplier.taxId) : empty}
                  </TableCell>
                  <TableCell className="tabular-nums">{supplier.phone ?? empty}</TableCell>
                  <TableCell>{supplier.email ?? empty}</TableCell>
                  <TableCell className="text-right tabular-nums">
                    {supplier.articleCount}
                  </TableCell>
                  <TableCell>
                    <Link
                      href={`${BASE_PATH}/${supplier.id}`}
                      className={buttonVariants({ variant: "ghost", size: "sm" })}
                    >
                      {t("suppliers.editAction")}
                    </Link>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}

      <p className="text-sm text-muted-foreground">
        {rows.length === 1
          ? t("suppliers.countOne")
          : t("suppliers.count", { count: rows.length })}
      </p>
    </main>
  );
}
