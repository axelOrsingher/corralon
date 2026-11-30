import Link from "next/link";
import { Suspense } from "react";

import { buttonVariants } from "@/components/ui/button";
import { formatIsoDate } from "@/domain/dates";
import { formatMoney } from "@/domain/money";
import { t } from "@/i18n/es";
import { requireArea } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import { getTodaySnapshot } from "@/server/services/reports";

import { documentListPath } from "../../mostrador/comprobantes/paths";

import { DEBTORS_REPORT_PATH, SALES_REPORT_PATH } from "./paths";
import { Kpi, LoadingBlock } from "./report-ui";

async function TodayStrip() {
  const snapshot = await getTodaySnapshot(getDb());
  return (
    <section aria-label={t("reports.today.title", { date: formatIsoDate(snapshot.today) })} className="flex flex-col gap-3">
      <h2 className="text-lg font-semibold tracking-tight">
        {t("reports.today.title", { date: formatIsoDate(snapshot.today) })}
      </h2>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-5">
        <Kpi
          label={t("reports.today.sales")}
          value={formatMoney(snapshot.sales.net)}
          detail={t("reports.today.salesDetail", {
            count: snapshot.sales.invoiceCount,
            total: formatMoney(snapshot.sales.total),
          })}
        />
        <div className="flex flex-col gap-1 rounded-xl p-4 ring-1 ring-foreground/10">
          <span className="text-sm text-muted-foreground">{t("reports.today.collections")}</span>
          <span className="whitespace-nowrap text-xl font-semibold tabular-nums 2xl:text-2xl">{formatMoney(snapshot.collectionsTotal)}</span>
          {snapshot.collections.length === 0 ? (
            <span className="text-xs text-muted-foreground">{t("reports.today.noCollections")}</span>
          ) : (
            <dl className="grid grid-cols-[1fr_auto] gap-x-3 text-xs">
              {snapshot.collections.map((row) => (
                <div key={row.method} className="contents">
                  <dt className="text-muted-foreground">{t(`account.methods.${row.method}`)}</dt>
                  <dd className="text-right tabular-nums">{formatMoney(row.amount)}</dd>
                </div>
              ))}
            </dl>
          )}
        </div>
        <div className="flex flex-col gap-1 rounded-xl p-4 ring-1 ring-foreground/10">
          <span className="text-sm text-muted-foreground">{t("reports.today.pendingCae")}</span>
          <span className="whitespace-nowrap text-xl font-semibold tabular-nums 2xl:text-2xl">{snapshot.pendingCae.count}</span>
          <span className="text-xs text-muted-foreground">
            {t("reports.today.pendingCaeDetail", { total: formatMoney(snapshot.pendingCae.total) })}
          </span>
          {snapshot.pendingCae.count > 0 ? (
            <Link href={documentListPath({ status: "pending_cae" })} className="text-xs underline underline-offset-4">
              {t("reports.today.pendingCaeLink")}
            </Link>
          ) : null}
        </div>
        <Kpi
          label={t("reports.today.receivables")}
          value={formatMoney(snapshot.receivables.total)}
          detail={t("reports.today.receivablesDetail", { count: snapshot.receivables.customers })}
        />
        <div className="flex flex-col gap-1 rounded-xl p-4 ring-1 ring-foreground/10">
          <span className="text-sm text-muted-foreground">{t("reports.today.stockpiles")}</span>
          <span className="whitespace-nowrap text-xl font-semibold tabular-nums 2xl:text-2xl">{formatMoney(snapshot.stockpiles.valuation)}</span>
          <span className="text-xs text-muted-foreground">
            {t("reports.today.stockpilesDetail", { count: snapshot.stockpiles.customers })}
          </span>
          {snapshot.stockpiles.unpricedArticles > 0 ? (
            <span className="text-xs text-muted-foreground">
              {t("reports.today.stockpilesUnpriced", { count: snapshot.stockpiles.unpricedArticles })}
            </span>
          ) : null}
        </div>
      </div>
    </section>
  );
}

function ReportCard({ href, title, description }: { href: string; title: string; description: string }) {
  return (
    <div className="flex flex-col gap-3 rounded-xl p-5 ring-1 ring-foreground/10">
      <h2 className="text-lg font-semibold tracking-tight">{title}</h2>
      <p className="flex-1 text-sm text-muted-foreground">{description}</p>
      <Link href={href} className={buttonVariants({ size: "lg" }) + " self-start"}>
        {t("reports.index.open")}
      </Link>
    </div>
  );
}

/** Reports index (T20): the two reports and a strip with today's numbers. */
export default async function AdminReportsPage() {
  await requireArea("admin");
  return (
    <main className="flex w-full max-w-7xl flex-1 flex-col gap-6 p-4 md:p-8">
      <header>
        <h1 className="text-2xl font-semibold tracking-tight">{t("reports.title")}</h1>
        <p className="text-sm text-muted-foreground">{t("reports.subtitle")}</p>
      </header>
      <Suspense fallback={<LoadingBlock />}>
        <TodayStrip />
      </Suspense>
      <div className="grid gap-4 md:grid-cols-2">
        <ReportCard
          href={SALES_REPORT_PATH}
          title={t("reports.index.salesTitle")}
          description={t("reports.index.salesDescription")}
        />
        <ReportCard
          href={DEBTORS_REPORT_PATH}
          title={t("reports.index.debtorsTitle")}
          description={t("reports.index.debtorsDescription")}
        />
      </div>
    </main>
  );
}
