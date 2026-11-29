import Link from "next/link";
import { notFound } from "next/navigation";

import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { formatDocNumber } from "@/domain/customer";
import { formatMoney, toDecimal } from "@/domain/money";
import { t, type TranslationKey } from "@/i18n/es";
import { parseRouteId } from "@/lib/params";
import { requireArea } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import { getCustomer } from "@/server/services/customers";

function DataRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[10rem_1fr] gap-2 py-1.5 text-sm">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 break-words">{children}</dd>
    </div>
  );
}

export default async function CustomerDetailPage({
  params,
}: PageProps<"/mostrador/clientes/[id]">) {
  await requireArea("counter");

  const id = parseRouteId((await params).id);
  const customer = id === null ? null : await getCustomer(getDb(), id);
  if (!customer) notFound();

  const balance = toDecimal(customer.balance);
  const balanceKey: TranslationKey = balance.isZero()
    ? "customers.detail.settled"
    : balance.isPositive()
      ? "customers.detail.owes"
      : "customers.detail.inFavor";
  const empty = <span className="text-muted-foreground">{t("customers.noValue")}</span>;

  return (
    <main className="flex w-full max-w-4xl flex-1 flex-col gap-4 p-4 md:p-8">
      <Link
        href="/mostrador/clientes"
        className="text-sm text-muted-foreground underline-offset-4 hover:underline"
      >
        ← {t("customers.back")}
      </Link>

      <header className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="text-2xl font-semibold tracking-tight">{customer.legalName}</h1>
          {customer.isGeneric ? <Badge variant="secondary">{t("customers.generic")}</Badge> : null}
          {customer.active ? null : <Badge variant="outline">{t("customers.inactive")}</Badge>}
        </div>
        <Link
          href={`/mostrador/clientes/${customer.id}/editar`}
          className={buttonVariants({ variant: "outline", size: "lg" })}
        >
          {t("customers.editAction")}
        </Link>
      </header>

      <Card>
        <CardHeader>
          <CardTitle>{t("customers.detail.data")}</CardTitle>
        </CardHeader>
        <CardContent>
          <dl className="divide-y">
            <DataRow label={t("customers.form.vatCondition")}>
              {t(`customers.vatConditions.${customer.vatCondition}`)}
            </DataRow>
            <DataRow
              label={
                customer.docType
                  ? t(`customers.docTypes.${customer.docType}`)
                  : t("customers.columns.document")
              }
            >
              {customer.docNumber ? (
                <span className="tabular-nums">
                  {formatDocNumber(customer.docType, customer.docNumber)}
                </span>
              ) : (
                <span className="text-muted-foreground">{t("customers.noDocument")}</span>
              )}
            </DataRow>
            <DataRow label={t("customers.form.address")}>{customer.address ?? empty}</DataRow>
            <DataRow label={t("customers.form.phone")}>{customer.phone ?? empty}</DataRow>
            <DataRow label={t("customers.form.email")}>{customer.email ?? empty}</DataRow>
            <DataRow label={t("customers.form.priceList")}>
              {customer.priceListName ?? t("customers.defaultPriceList")}
            </DataRow>
          </dl>
        </CardContent>
      </Card>

      <div className="grid gap-4 sm:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>{t("customers.detail.account")}</CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-3">
            <div>
              <p className="text-2xl font-semibold tabular-nums">
                {formatMoney(balance.abs())}
              </p>
              <p className="text-sm text-muted-foreground">{t(balanceKey)}</p>
            </div>
            <Link
              href={`/mostrador/cuenta-corriente?cliente=${customer.id}`}
              className={`${buttonVariants({ variant: "outline" })} self-start`}
            >
              {t("customers.detail.viewAccount")}
            </Link>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>{t("customers.detail.stockpile")}</CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-3">
            <p className="text-sm text-muted-foreground">
              {t("customers.detail.stockpilePending")}
            </p>
            <Link
              href={`/mostrador/acopios?cliente=${customer.id}`}
              className={`${buttonVariants({ variant: "outline" })} self-start`}
            >
              {t("customers.detail.viewStockpile")}
            </Link>
          </CardContent>
        </Card>
      </div>
    </main>
  );
}
