import Link from "next/link";

import { buttonVariants } from "@/components/ui/button";
import { formatIsoDate } from "@/domain/dates";
import { formatMoney, formatPercentage, toDecimal } from "@/domain/money";
import { t } from "@/i18n/es";

// Small presentational pieces shared by the report pages (server components, no state).

export function SectionHeader({ title, csvHref }: { title: string; csvHref?: string }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="text-lg font-semibold tracking-tight">{title}</h2>
      {csvHref ? (
        <a href={csvHref} className={buttonVariants({ variant: "outline", size: "sm" })} download>
          {t("reports.exportCsv")}
        </a>
      ) : null}
    </div>
  );
}

export function Footnote({ children }: { children: React.ReactNode }) {
  return <p className="text-xs text-muted-foreground">{children}</p>;
}

export function Kpi({
  label,
  value,
  detail,
  change,
}: {
  label: string;
  value: string;
  detail?: string;
  /** % change vs the previous period; null = no base; undefined = no comparison shown. */
  change?: string | null;
}) {
  return (
    <div className="flex flex-col gap-1 rounded-xl p-4 ring-1 ring-foreground/10">
      <span className="text-sm text-muted-foreground">{label}</span>
      <span className="whitespace-nowrap text-xl font-semibold tabular-nums 2xl:text-2xl">{value}</span>
      {detail ? <span className="text-xs text-muted-foreground">{detail}</span> : null}
      {change === undefined ? null : <ChangeText change={change} />}
    </div>
  );
}

function ChangeText({ change }: { change: string | null }) {
  if (change === null) {
    return <span className="text-xs text-muted-foreground">{t("reports.sales.kpis.noBase")}</span>;
  }
  const value = toDecimal(change);
  const tone = value.isZero()
    ? "text-muted-foreground"
    : value.isPositive()
      ? "text-emerald-700"
      : "text-destructive";
  return (
    <span className={`text-xs tabular-nums ${tone}`}>
      {t("reports.sales.kpis.change", { change: formatPercentage(change, { signed: true }) })}
    </span>
  );
}

export function ShareCell({ share }: { share: string | null }) {
  if (share === null) return <span className="text-muted-foreground">{t("reports.noValue")}</span>;
  const width = Math.max(0, Math.min(100, toDecimal(share).toNumber()));
  return (
    <span className="inline-flex items-center justify-end gap-2">
      <span aria-hidden className="hidden h-1.5 w-16 overflow-hidden rounded-full bg-muted sm:inline-block">
        <span className="block h-full rounded-full bg-primary" style={{ width: `${width}%` }} />
      </span>
      <span className="tabular-nums">{formatPercentage(share)}</span>
    </span>
  );
}

/**
 * Net sales per day as vertical bars (SVG, one series): positive days above the baseline,
 * days where credit notes exceeded invoices below it. Each bar has a hover title; the table
 * next to it is the accessible view of the same numbers.
 */
export function DailyBars({
  days,
  label,
}: {
  days: readonly { date: string; net: string }[];
  label: string;
}) {
  const values = days.map((day) => toDecimal(day.net));
  const max = values.reduce((top, value) => (value.greaterThan(top) ? value : top), toDecimal("0"));
  const min = values.reduce((low, value) => (value.lessThan(low) ? value : low), toDecimal("0"));
  const range = max.minus(min);
  const height = 160;
  const slot = 12;
  const gap = 2;
  const width = Math.max(days.length * slot, 1);
  // Pixel geometry only (display), not money arithmetic.
  const scale = (value: ReturnType<typeof toDecimal>) =>
    range.isZero() ? 0 : value.dividedBy(range).times(height).toNumber();
  const baseline = scale(max);
  return (
    <figure className="flex flex-col gap-1">
      <svg
        role="img"
        aria-label={label}
        viewBox={`0 0 ${width} ${height}`}
        preserveAspectRatio="none"
        className="h-40 w-full text-primary"
      >
        <line x1={0} x2={width} y1={baseline} y2={baseline} className="stroke-foreground/20" strokeWidth={1} vectorEffect="non-scaling-stroke" />
        {days.map((day, index) => {
          const value = values[index]!;
          const size = Math.abs(scale(value));
          if (size === 0) return null;
          const y = value.isNegative() ? baseline : baseline - size;
          return (
            <rect
              key={day.date}
              x={index * slot + gap / 2}
              y={y}
              width={slot - gap}
              height={Math.max(size, 1)}
              rx={2}
              className={value.isNegative() ? "fill-destructive/70" : "fill-current"}
            >
              <title>{t("reports.sales.chartBar", { date: formatIsoDate(day.date), amount: formatMoney(day.net) })}</title>
            </rect>
          );
        })}
      </svg>
      {days.length > 0 ? (
        <figcaption className="flex justify-between text-xs text-muted-foreground tabular-nums">
          <span>{formatIsoDate(days[0]!.date)}</span>
          <span>{formatIsoDate(days.at(-1)!.date)}</span>
        </figcaption>
      ) : null}
    </figure>
  );
}

export function Pager({
  page,
  pageCount,
  hrefOf,
  label,
}: {
  page: number;
  pageCount: number;
  hrefOf: (page: number) => string;
  label: string;
}) {
  if (pageCount <= 1) return null;
  return (
    <nav aria-label={label} className="flex items-center justify-end gap-2 text-sm">
      {page > 1 ? (
        <Link href={hrefOf(page - 1)} className={buttonVariants({ variant: "outline" })}>
          {t("reports.sales.pagination.previous")}
        </Link>
      ) : null}
      <span className="text-muted-foreground">{t("reports.sales.pagination.page", { page, pages: pageCount })}</span>
      {page < pageCount ? (
        <Link href={hrefOf(page + 1)} className={buttonVariants({ variant: "outline" })}>
          {t("reports.sales.pagination.next")}
        </Link>
      ) : null}
    </nav>
  );
}

export function LoadingBlock() {
  return <div className="h-24 animate-pulse rounded-xl bg-muted" aria-hidden />;
}
