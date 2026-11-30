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
        <div className="rounded-xl ring-1 ring-foreground/10">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("reports.debtors.columns.customer")}</TableHead>
                <TableHead className="hidden xl:table-cell">{t("reports.debtors.columns.phone")}</TableHead>
                <TableHead className="text-right">{t("reports.debtors.columns.balance")}</TableHead>
                <TableHead className="hidden text-right md:table-cell">{t("reports.debtors.columns.openTotal")}</TableHead>
                <TableHead className="hidden text-right lg:table-cell">{t("reports.debtors.columns.customerCredit")}</TableHead>
                <TableHead className="hidden text-right lg:table-cell">{t("reports.debtors.columns.undocumentedDebt")}</TableHead>
                {AGING_BUCKETS.map((bucket) => (
                  <TableHead key={bucket} className="hidden text-right sm:table-cell">
                    {t(`reports.debtors.buckets.${bucket}`)}
                  </TableHead>
                ))}
                <TableHead className="hidden md:table-cell">{t("reports.debtors.columns.oldest")}</TableHead>
                <TableHead className="hidden lg:table-cell">{t("reports.debtors.columns.lastPayment")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {report.rows.map((row) => (
                <TableRow key={row.customerId}>
                  <TableCell className="max-w-64 whitespace-normal">
                    <Link href={accountPath(row.customerId)} className="font-medium underline-offset-4 hover:underline">
                      {row.legalName}
                    </Link>
                  </TableCell>
                  <TableCell className="hidden tabular-nums xl:table-cell">{row.phone ?? empty}</TableCell>
                  <TableCell className="text-right tabular-nums">
                    <Money value={row.balance} strong />
                  </TableCell>
                  <TableCell className="hidden text-right tabular-nums md:table-cell">
                    <Money value={row.openTotal} />
                  </TableCell>
                  <TableCell className="hidden text-right tabular-nums lg:table-cell">
                    <Money value={row.customerCredit} />
                  </TableCell>
                  <TableCell className="hidden text-right tabular-nums lg:table-cell">
                    <Money value={row.undocumentedDebt} />
                  </TableCell>
                  {AGING_BUCKETS.map((bucket) => (
                    <TableCell
                      key={bucket}
                      className={
                        bucket === "d90_plus" && toDecimal(row.aging[bucket]).greaterThan(0)
                          ? "hidden text-right font-medium tabular-nums text-destructive sm:table-cell"
                          : "hidden text-right tabular-nums sm:table-cell"
                      }
                    >
                      <Money value={row.aging[bucket]} />
                    </TableCell>
                  ))}
                  <TableCell className="hidden tabular-nums md:table-cell">
                    {row.oldestOpenDate === null ? (
                      empty
                    ) : (
                      <>
                        {formatIsoDate(row.oldestOpenDate)}
                        <span className="block text-xs text-muted-foreground">
                          {t("reports.debtors.oldestDays", { days: row.oldestOpenDays ?? 0 })}
                        </span>
                      </>
                    )}
                  </TableCell>
                  <TableCell className="hidden tabular-nums lg:table-cell">
                    {row.lastPaymentDate === null ? empty : formatIsoDate(row.lastPaymentDate)}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
            <TableFooter>
              <TableRow>
                <TableCell>{t("reports.debtors.totals", { count: report.totals.customers })}</TableCell>
                <TableCell className="hidden xl:table-cell" />
                <TableCell className="text-right font-semibold tabular-nums">{formatMoney(report.totals.balance)}</TableCell>
                <TableCell className="hidden text-right tabular-nums md:table-cell">{formatMoney(report.totals.openTotal)}</TableCell>
                <TableCell className="hidden text-right tabular-nums lg:table-cell">{formatMoney(report.totals.customerCredit)}</TableCell>
                <TableCell className="hidden text-right tabular-nums lg:table-cell">{formatMoney(report.totals.undocumentedDebt)}</TableCell>
                {AGING_BUCKETS.map((bucket) => (
                  <TableCell key={bucket} className="hidden text-right tabular-nums sm:table-cell">
                    {formatMoney(report.totals.aging[bucket])}
                  </TableCell>
                ))}
                <TableCell className="hidden md:table-cell" />
                <TableCell className="hidden lg:table-cell" />
              </TableRow>
            </TableFooter>
          </Table>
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
