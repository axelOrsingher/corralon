import Form from "next/form";
import Link from "next/link";
import { Suspense } from "react";

import { NativeSelect } from "@/components/form/field";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Table,
  TableBody,
  TableCell,
  TableFooter,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { businessDate, formatIsoDate } from "@/domain/dates";
import { formatMoney, toDecimal } from "@/domain/money";
import { AGING_BUCKETS, AGING_BUCKET_SLUGS } from "@/domain/reports";
import { t } from "@/i18n/es";
import { requireArea } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import { getDebtorsReport } from "@/server/services/reports";

import { accountPath } from "../../../mostrador/cuenta-corriente/paths";
import { DEBTORS_CSV_PATH, DEBTORS_REPORT_PATH, REPORTS_BASE_PATH, withQuery } from "../paths";
import { Footnote, LoadingBlock, SectionHeader } from "../report-ui";

import { type DebtorsView, debtorsViewParams, resolveDebtorsView } from "./view";

function Money({ value, strong = false }: { value: string; strong?: boolean }) {
  const zero = toDecimal(value).isZero();
  return (
    <span className={zero ? "text-muted-foreground" : strong ? "font-medium" : undefined}>{formatMoney(value)}</span>
  );
}

function Detail({ children }: { children: React.ReactNode }) {
  if (children === null || children === "") return null;
  return <span className="block text-xs font-normal text-muted-foreground">{children}</span>;
}

function BalanceParts({ customerCredit, undocumentedDebt }: { customerCredit: string; undocumentedDebt: string }) {
  return (
    <>
      {toDecimal(customerCredit).isZero() ? null : (
        <Detail>{t("reports.debtors.inline.customerCredit", { amount: formatMoney(customerCredit) })}</Detail>
      )}
      {toDecimal(undocumentedDebt).isZero() ? null : (
        <Detail>{t("reports.debtors.inline.undocumentedDebt", { amount: formatMoney(undocumentedDebt) })}</Detail>
      )}
    </>
  );
}

function CardField({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="tabular-nums">{children}</dd>
    </div>
  );
}

function lastPaymentText(date: string | null): string {
  return date === null
    ? t("reports.debtors.inline.noPayments")
    : t("reports.debtors.inline.lastPayment", { date: formatIsoDate(date) });
}

function oldestText(date: string | null, days: number | null): string | null {
  return date === null ? null : t("reports.debtors.inline.oldest", { date: formatIsoDate(date), days: days ?? 0 });
}

function agingClass(bucket: (typeof AGING_BUCKETS)[number], value: string, cell = true): string {
  const overdue = bucket === "d90_plus" && toDecimal(value).greaterThan(0);
  const base = cell ? "text-right tabular-nums" : "";
  return overdue ? `${base} font-medium text-destructive`.trim() : base;
}

function FiltersForm({ view }: { view: DebtorsView }) {
  const filtered = view.minBalanceText !== "" || view.bucket !== null || view.sort !== "balance";
  return (
    <Form action={DEBTORS_REPORT_PATH} aria-label={t("reports.debtors.filters.label")} className="flex flex-wrap items-end gap-2">
      <label className="flex flex-col gap-1 text-sm">
        {t("reports.debtors.filters.minBalance")}
        <Input
          name="minimo"
          inputMode="decimal"
          defaultValue={view.minBalanceText}
          placeholder={t("reports.debtors.filters.minBalancePlaceholder")}
          autoComplete="off"
          className="h-9 w-36"
        />
      </label>
      <label className="flex flex-col gap-1 text-sm">
        {t("reports.debtors.filters.bucket")}
        <NativeSelect name="tramo" defaultValue={view.bucket === null ? "" : AGING_BUCKET_SLUGS[view.bucket]} className="w-auto">
          <option value="">{t("reports.debtors.filters.allBuckets")}</option>
          {AGING_BUCKETS.map((bucket) => (
            <option key={bucket} value={AGING_BUCKET_SLUGS[bucket]}>
              {t(`reports.debtors.buckets.${bucket}`)}
            </option>
          ))}
        </NativeSelect>
      </label>
      <label className="flex flex-col gap-1 text-sm">
        {t("reports.debtors.filters.sort")}
        <NativeSelect name="orden" defaultValue={view.sort === "age" ? "antiguedad" : ""} className="w-auto">
          <option value="">{t("reports.debtors.filters.sortBalance")}</option>
          <option value="antiguedad">{t("reports.debtors.filters.sortAge")}</option>
        </NativeSelect>
      </label>
      <Button type="submit" variant="outline" size="lg">
        {t("reports.debtors.filters.submit")}
      </Button>
      {filtered ? (
        <Link href={DEBTORS_REPORT_PATH} className={buttonVariants({ variant: "ghost", size: "lg" })}>
          {t("reports.debtors.filters.clear")}
        </Link>
      ) : null}
    </Form>
  );
}

async function DebtorsTable({ view, today }: { view: DebtorsView; today: string }) {
  const report = await getDebtorsReport(getDb(), {
    today,
    minBalance: view.minBalance,
    bucket: view.bucket,
    sort: view.sort,
  });
  const csvHref = withQuery(DEBTORS_CSV_PATH, debtorsViewParams(view));
  const filtered = view.minBalance !== null || view.bucket !== null;
  const empty = <span className="text-muted-foreground">{t("reports.noValue")}</span>;
  return (
    <section className="flex flex-col gap-3">
      <SectionHeader title={t("reports.debtors.totals", { count: report.totals.customers })} csvHref={csvHref} />
      {report.rows.length === 0 ? (
        <p className="py-8 text-center text-muted-foreground">
          {filtered ? t("reports.debtors.emptyFiltered") : t("reports.debtors.empty")}
        </p>
      ) : (
        <div className="@container">
          <div className="hidden rounded-xl ring-1 ring-foreground/10 @3xl:block">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t("reports.debtors.columns.customer")}</TableHead>
                  <TableHead className="text-right">{t("reports.debtors.columns.balance")}</TableHead>
                  <TableHead className="text-right">{t("reports.debtors.columns.openTotal")}</TableHead>
                  {AGING_BUCKETS.map((bucket) => (
                    <TableHead key={bucket} className="text-right">
                      {t(`reports.debtors.buckets.${bucket}`)}
                    </TableHead>
                  ))}
                </TableRow>
              </TableHeader>
              <TableBody>
                {report.rows.map((row) => (
                  <TableRow key={row.customerId} className="align-top">
                    <TableCell className="max-w-64 whitespace-normal">
                      <Link href={accountPath(row.customerId)} className="font-medium underline-offset-4 hover:underline">
                        {row.legalName}
                      </Link>
                      <Detail>{row.phone ?? null}</Detail>
                      <Detail>{lastPaymentText(row.lastPaymentDate)}</Detail>
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      <Money value={row.balance} strong />
                      <BalanceParts customerCredit={row.customerCredit} undocumentedDebt={row.undocumentedDebt} />
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      <Money value={row.openTotal} />
                      <Detail>{oldestText(row.oldestOpenDate, row.oldestOpenDays)}</Detail>
                    </TableCell>
                    {AGING_BUCKETS.map((bucket) => (
                      <TableCell key={bucket} className={agingClass(bucket, row.aging[bucket])}>
                        <Money value={row.aging[bucket]} />
                      </TableCell>
                    ))}
                  </TableRow>
                ))}
              </TableBody>
              <TableFooter>
                <TableRow className="align-top">
                  <TableCell>{t("reports.debtors.totals", { count: report.totals.customers })}</TableCell>
                  <TableCell className="text-right font-semibold tabular-nums">
                    {formatMoney(report.totals.balance)}
                    <BalanceParts
                      customerCredit={report.totals.customerCredit}
                      undocumentedDebt={report.totals.undocumentedDebt}
                    />
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{formatMoney(report.totals.openTotal)}</TableCell>
                  {AGING_BUCKETS.map((bucket) => (
                    <TableCell key={bucket} className="text-right tabular-nums">
                      {formatMoney(report.totals.aging[bucket])}
                    </TableCell>
                  ))}
                </TableRow>
              </TableFooter>
            </Table>
          </div>

          <ul className="grid gap-3 @xl:grid-cols-2 @3xl:hidden">
            {report.rows.map((row) => (
              <li key={row.customerId} className="flex flex-col gap-3 rounded-xl p-4 ring-1 ring-foreground/10">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <Link href={accountPath(row.customerId)} className="font-medium underline-offset-4 hover:underline">
                      {row.legalName}
                    </Link>
                    <Detail>{row.phone ?? null}</Detail>
                  </div>
                  <span className="text-right text-lg tabular-nums whitespace-nowrap">
                    <Money value={row.balance} strong />
                  </span>
                </div>
                <dl className="grid grid-cols-3 gap-x-3 gap-y-2 border-t pt-3 text-sm">
                  <CardField label={t("reports.debtors.columns.openTotal")}>
                    <Money value={row.openTotal} />
                  </CardField>
                  <CardField label={t("reports.debtors.columns.customerCredit")}>
                    <Money value={row.customerCredit} />
                  </CardField>
                  <CardField label={t("reports.debtors.columns.undocumentedDebt")}>
                    <Money value={row.undocumentedDebt} />
                  </CardField>
                </dl>
                <dl className="grid grid-cols-2 gap-x-3 gap-y-2 border-t pt-3 text-sm">
                  {AGING_BUCKETS.map((bucket) => (
                    <CardField key={bucket} label={t(`reports.debtors.buckets.${bucket}`)}>
                      <span className={agingClass(bucket, row.aging[bucket], false)}>
                        <Money value={row.aging[bucket]} />
                      </span>
                    </CardField>
                  ))}
                </dl>
                <dl className="grid grid-cols-2 gap-x-3 gap-y-2 border-t pt-3 text-sm">
                  <CardField label={t("reports.debtors.columns.oldest")}>
                    {row.oldestOpenDate === null
                      ? empty
                      : `${formatIsoDate(row.oldestOpenDate)} (${t("reports.debtors.oldestDays", { days: row.oldestOpenDays ?? 0 })})`}
                  </CardField>
                  <CardField label={t("reports.debtors.columns.lastPayment")}>
                    {row.lastPaymentDate === null ? empty : formatIsoDate(row.lastPaymentDate)}
                  </CardField>
                </dl>
              </li>
            ))}
            <li className="flex items-center justify-between gap-3 rounded-xl bg-muted/50 p-4 font-medium @xl:col-span-2">
              <span>{t("reports.debtors.totals", { count: report.totals.customers })}</span>
              <span className="tabular-nums">{formatMoney(report.totals.balance)}</span>
            </li>
          </ul>
        </div>
      )}
    </section>
  );
}

/** "Deudores" (T20): customers with balance > 0, the split of the balance and the aging. */
export default async function DebtorsReportPage({ searchParams }: PageProps<"/admin/reportes/deudores">) {
  await requireArea("admin");
  const view = resolveDebtorsView(await searchParams);
  const today = businessDate();
  return (
    <main className="flex w-full max-w-7xl flex-1 flex-col gap-5 p-4 md:p-8">
      <header className="flex flex-col gap-1">
        <Link href={REPORTS_BASE_PATH} className="text-sm text-muted-foreground underline-offset-4 hover:underline">
          {t("reports.debtors.back")}
        </Link>
        <h1 className="text-2xl font-semibold tracking-tight">{t("reports.debtors.title")}</h1>
        <p className="text-sm text-muted-foreground">{t("reports.debtors.subtitle", { date: formatIsoDate(today) })}</p>
      </header>
      <FiltersForm view={view} />
      {view.minBalanceInvalid ? (
        <p role="alert" className="text-sm text-destructive">
          {t("reports.debtors.filters.invalidMinBalance")}
        </p>
      ) : null}
      <Suspense key={debtorsViewParams(view).toString()} fallback={<LoadingBlock />}>
        <DebtorsTable view={view} today={today} />
      </Suspense>
      <div className="flex flex-col gap-1">
        <Footnote>{t("reports.debtors.footnotes.balance")}</Footnote>
        <Footnote>{t("reports.debtors.footnotes.aging", { date: formatIsoDate(today) })}</Footnote>
        <Footnote>{t("reports.debtors.footnotes.undocumented")}</Footnote>
      </div>
    </main>
  );
}
