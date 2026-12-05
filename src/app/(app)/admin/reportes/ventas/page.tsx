import Form from "next/form";
import Link from "next/link";
import { Suspense } from "react";

import { DateHint, NativeSelect } from "@/components/form/field";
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
import { formatIsoDate } from "@/domain/dates";
import { formatMoney, formatQuantity, toDecimal } from "@/domain/money";
import { PERIOD_PRESETS, PERIOD_SLUGS, type PeriodPreset } from "@/domain/reports";
import { t } from "@/i18n/es";
import { requireArea } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import {
  type SalesFilters,
  type SalesGroupRow,
  getPendingAuthorizationTotals,
  getSalesByArticle,
  getSalesByCategory,
  getSalesByCustomer,
  getSalesByDay,
  getSalesByPaymentTerm,
  getSalesByUser,
  getSalesComparison,
  hasItemFilters,
} from "@/server/services/reports";

import { documentListPath } from "../../../mostrador/comprobantes/paths";
import { REPORTS_BASE_PATH, SALES_CSV_PATH, SALES_REPORT_PATH, type SalesCsvTable, withQuery } from "../paths";
import { DailyBars, Footnote, Kpi, LoadingBlock, Pager, SectionHeader, ShareCell } from "../report-ui";

import { type SalesView, resolveSalesView, salesViewParams, stockpileSlug } from "./view";

type ViewBase = Pick<SalesView, "period" | "filters">;

function csvHref(view: ViewBase, table: SalesCsvTable): string {
  const params = salesViewParams(view);
  params.set("tabla", table);
  return withQuery(SALES_CSV_PATH, params);
}

function presetHref(view: ViewBase, preset: Exclude<PeriodPreset, "custom">): string {
  const params = salesViewParams(view);
  params.set("periodo", PERIOD_SLUGS[preset]);
  params.delete("desde");
  params.delete("hasta");
  return withQuery(SALES_REPORT_PATH, params);
}

/** Hidden inputs that carry the URL params a form does not show. */
function Hidden({ params, except }: { params: URLSearchParams; except: readonly string[] }) {
  return (
    <>
      {[...params.entries()]
        .filter(([name]) => !except.includes(name))
        .map(([name, value]) => (
          <input key={name} type="hidden" name={name} value={value} />
        ))}
    </>
  );
}

function PeriodPicker({ view }: { view: SalesView }) {
  const params = salesViewParams(view);
  return (
    <section aria-label={t("reports.period.label")} className="flex flex-col gap-2">
      <div className="flex flex-wrap gap-2">
        {PERIOD_PRESETS.filter((preset): preset is Exclude<PeriodPreset, "custom"> => preset !== "custom").map(
          (preset) => (
            <Link
              key={preset}
              href={presetHref(view, preset)}
              aria-current={view.period.preset === preset ? "page" : undefined}
              className={buttonVariants({ variant: view.period.preset === preset ? "default" : "outline", size: "sm" })}
            >
              {t(`reports.period.presets.${preset}`)}
            </Link>
          ),
        )}
      </div>
      <Form key={params.toString()} action={SALES_REPORT_PATH} className="flex flex-wrap items-end gap-2">
        <Hidden params={params} except={["periodo", "desde", "hasta"]} />
        <input type="hidden" name="periodo" value={PERIOD_SLUGS.custom} />
        <label className="flex flex-col gap-1 text-sm">
          <span>
            {t("reports.period.from")}
            <DateHint />
          </span>
          <Input type="date" name="desde" required defaultValue={view.period.from} max={view.today} className="h-9 w-40" />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          <span>
            {t("reports.period.to")}
            <DateHint />
          </span>
          <Input type="date" name="hasta" required defaultValue={view.period.to} max={view.today} className="h-9 w-40" />
        </label>
        <Button
          type="submit"
          variant={view.period.preset === "custom" ? "default" : "outline"}
          size="lg"
        >
          {t("reports.period.presets.custom")}
        </Button>
      </Form>
      <p className="text-sm text-muted-foreground">
        {t("reports.period.range", { from: formatIsoDate(view.period.from), to: formatIsoDate(view.period.to) })}
      </p>
      {view.periodError ? (
        <p role="alert" className="text-sm text-destructive">
          {t(`reports.period.errors.${view.periodError}`, { max: view.maxPeriodDays })}
        </p>
      ) : null}
    </section>
  );
}

function FiltersForm({ view }: { view: SalesView }) {
  const { filters, options } = view;
  const params = salesViewParams(view);
  const filtered =
    filters.customerId != null ||
    filters.categoryId != null ||
    filters.supplierId != null ||
    filters.userId != null ||
    filters.letter != null ||
    (filters.stockpile ?? "include") !== "include";
  const clearParams = new URLSearchParams();
  for (const name of ["periodo", "desde", "hasta"]) {
    const value = params.get(name);
    if (value !== null) clearParams.set(name, value);
  }
  return (
    <section aria-label={t("reports.sales.filters.label")} className="flex flex-col gap-2">
      <Form key={params.toString()} action={SALES_REPORT_PATH} className="flex flex-wrap items-center gap-2">
        <Hidden params={params} except={["rubro", "proveedor", "vendedor", "acopios", "letra"]} />
        <NativeSelect name="rubro" defaultValue={filters.categoryId ?? ""} aria-label={t("reports.sales.filters.category")} className="w-auto max-w-56">
          <option value="">{t("reports.sales.filters.allCategories")}</option>
          {options.categories.map((category) => (
            <option key={category.id} value={category.id}>
              {category.label}
            </option>
          ))}
        </NativeSelect>
        <NativeSelect name="proveedor" defaultValue={filters.supplierId ?? ""} aria-label={t("reports.sales.filters.supplier")} className="w-auto max-w-56">
          <option value="">{t("reports.sales.filters.allSuppliers")}</option>
          {options.suppliers.map((supplier) => (
            <option key={supplier.id} value={supplier.id}>
              {supplier.legalName}
            </option>
          ))}
        </NativeSelect>
        <NativeSelect name="vendedor" defaultValue={filters.userId ?? ""} aria-label={t("reports.sales.filters.user")} className="w-auto max-w-48">
          <option value="">{t("reports.sales.filters.allUsers")}</option>
          {options.users.map((user) => (
            <option key={user.id} value={user.id}>
              {user.name}
            </option>
          ))}
        </NativeSelect>
        <NativeSelect name="acopios" defaultValue={stockpileSlug(filters.stockpile ?? "include")} aria-label={t("reports.sales.filters.stockpile")} className="w-auto">
          {(["include", "exclude", "only"] as const).map((option) => (
            <option key={option} value={stockpileSlug(option)}>
              {t(`reports.sales.filters.stockpileOptions.${option}`)}
            </option>
          ))}
        </NativeSelect>
        <NativeSelect name="letra" defaultValue={filters.letter ?? ""} aria-label={t("reports.sales.filters.letter")} className="w-auto">
          <option value="">{t("reports.sales.filters.allLetters")}</option>
          <option value="A">{t("reports.sales.filters.letterA")}</option>
          <option value="B">{t("reports.sales.filters.letterB")}</option>
        </NativeSelect>
        <Button type="submit" variant="outline" size="lg">
          {t("reports.sales.filters.submit")}
        </Button>
        {filtered ? (
          <Link href={withQuery(SALES_REPORT_PATH, clearParams)} className={buttonVariants({ variant: "ghost", size: "lg" })}>
            {t("reports.sales.filters.clear")}
          </Link>
        ) : null}
      </Form>
      {view.customerName !== null ? (
        <p className="flex flex-wrap items-center gap-2 text-sm">
          <span className="rounded-md bg-muted px-2 py-1 font-medium">
            {t("reports.sales.filters.customer", { name: view.customerName })}
          </span>
          <Link
            href={withQuery(SALES_REPORT_PATH, salesViewParams(view, { customerId: null }))}
            className="underline underline-offset-4"
          >
            {t("reports.sales.filters.removeCustomer")}
          </Link>
        </p>
      ) : (
        <Footnote>{t("reports.sales.filters.customerHint")}</Footnote>
      )}
    </section>
  );
}

async function Pending({ filters }: { filters: SalesFilters }) {
  const pending = await getPendingAuthorizationTotals(getDb(), filters);
  if (pending.count === 0) return null;
  return (
    <p className="rounded-xl bg-amber-50 p-3 text-sm text-amber-900 ring-1 ring-amber-200">
      {t("reports.sales.pending", { count: pending.count, total: formatMoney(pending.total) })}{" "}
      <Link href={documentListPath({ status: "pending_cae" })} className="font-medium underline underline-offset-4">
        {t("reports.sales.pendingLink")}
      </Link>
    </p>
  );
}

async function Kpis({ filters }: { filters: SalesFilters }) {
  const { current, previous, previousPeriod, change } = await getSalesComparison(getDb(), filters);
  return (
    <section aria-label={t("reports.sales.kpis.label")} className="flex flex-col gap-2">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        <Kpi label={t("reports.sales.kpis.net")} value={formatMoney(current.net)} change={change.net} />
        <Kpi label={t("reports.sales.kpis.vat")} value={formatMoney(current.vat)} />
        <Kpi label={t("reports.sales.kpis.total")} value={formatMoney(current.total)} change={change.total} />
        <Kpi label={t("reports.sales.kpis.invoices")} value={String(current.invoiceCount)} change={change.invoiceCount} />
        <Kpi label={t("reports.sales.kpis.averageTicket")} value={formatMoney(current.averageTicket)} change={change.averageTicket} />
        <Kpi
          label={t("reports.sales.kpis.creditNotes")}
          value={formatMoney(current.creditedNet)}
          detail={t("reports.sales.kpis.creditNotesDetail", {
            count: current.creditNoteCount,
            amount: formatMoney(current.creditedTotal),
          })}
        />
      </div>
      <Footnote>
        {t("reports.sales.kpis.previous", {
          from: formatIsoDate(previousPeriod.from),
          to: formatIsoDate(previousPeriod.to),
          amount: formatMoney(previous.net),
        })}{" "}
        {t("reports.sales.footnotes.comparison")} {t("reports.sales.footnotes.average")}
      </Footnote>
    </section>
  );
}

function GroupHead() {
  return (
    <>
      <TableHead className="text-right">{t("reports.sales.columns.net")}</TableHead>
      <TableHead className="hidden text-right md:table-cell">{t("reports.sales.columns.vat")}</TableHead>
      <TableHead className="hidden text-right sm:table-cell">{t("reports.sales.columns.total")}</TableHead>
      <TableHead className="hidden text-right lg:table-cell">{t("reports.sales.columns.invoices")}</TableHead>
      <TableHead className="hidden text-right lg:table-cell">{t("reports.sales.columns.creditNotes")}</TableHead>
      <TableHead className="text-right">{t("reports.sales.columns.share")}</TableHead>
    </>
  );
}

function GroupCells({ row }: { row: SalesGroupRow }) {
  return (
    <>
      <TableCell className="text-right font-medium tabular-nums">{formatMoney(row.net)}</TableCell>
      <TableCell className="hidden text-right tabular-nums md:table-cell">{formatMoney(row.vat)}</TableCell>
      <TableCell className="hidden text-right tabular-nums sm:table-cell">{formatMoney(row.total)}</TableCell>
      <TableCell className="hidden text-right tabular-nums lg:table-cell">{row.invoiceCount}</TableCell>
      <TableCell className="hidden text-right tabular-nums lg:table-cell">{row.creditNoteCount}</TableCell>
      <TableCell className="text-right">
        <ShareCell share={row.share} />
      </TableCell>
    </>
  );
}

function TableBox({ children }: { children: React.ReactNode }) {
  return <div className="rounded-xl ring-1 ring-foreground/10">{children}</div>;
}

function Empty() {
  return <p className="py-6 text-center text-sm text-muted-foreground">{t("reports.sales.empty")}</p>;
}

async function ByDay({ view }: { view: ViewBase }) {
  const days = await getSalesByDay(getDb(), view.filters);
  const active = days.filter((day) => day.invoiceCount > 0 || day.creditNoteCount > 0);
  return (
    <section className="flex flex-col gap-3">
      <SectionHeader title={t("reports.sales.sections.byDay")} csvHref={csvHref(view, "dias")} />
      {active.length === 0 ? (
        <Empty />
      ) : (
        <>
          <DailyBars
            days={days}
            label={t("reports.sales.chartLabel", {
              from: formatIsoDate(view.period.from),
              to: formatIsoDate(view.period.to),
            })}
          />
          <TableBox>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t("reports.sales.columns.date")}</TableHead>
                  <TableHead className="text-right">{t("reports.sales.columns.net")}</TableHead>
                  <TableHead className="hidden text-right md:table-cell">{t("reports.sales.columns.vat")}</TableHead>
                  <TableHead className="text-right">{t("reports.sales.columns.total")}</TableHead>
                  <TableHead className="hidden text-right sm:table-cell">{t("reports.sales.columns.invoices")}</TableHead>
                  <TableHead className="hidden text-right sm:table-cell">{t("reports.sales.columns.creditNotes")}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {/* Every day of the period, like the CSV: days without sales show zero, muted (T21). */}
                {days.map((day) => (
                  <TableRow
                    key={day.date}
                    className={day.invoiceCount > 0 || day.creditNoteCount > 0 ? undefined : "text-muted-foreground"}
                  >
                    <TableCell className="tabular-nums">{formatIsoDate(day.date)}</TableCell>
                    <TableCell className="text-right font-medium tabular-nums">{formatMoney(day.net)}</TableCell>
                    <TableCell className="hidden text-right tabular-nums md:table-cell">{formatMoney(day.vat)}</TableCell>
                    <TableCell className="text-right tabular-nums">{formatMoney(day.total)}</TableCell>
                    <TableCell className="hidden text-right tabular-nums sm:table-cell">{day.invoiceCount}</TableCell>
                    <TableCell className="hidden text-right tabular-nums sm:table-cell">{day.creditNoteCount}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </TableBox>
        </>
      )}
    </section>
  );
}

async function ByArticle({ view, search, page }: { view: ViewBase; search: string; page: number }) {
  const report = await getSalesByArticle(getDb(), view.filters, { search, page });
  const params = salesViewParams(view);
  const pageHref = (target: number) => {
    const next = new URLSearchParams(params);
    if (search) next.set("q", search);
    if (target > 1) next.set("pagina", String(target));
    return `${withQuery(SALES_REPORT_PATH, next)}#articulos`;
  };
  return (
    <section id="articulos" className="flex scroll-mt-4 flex-col gap-3">
      <SectionHeader title={t("reports.sales.sections.byArticle")} csvHref={csvHref(view, "articulos")} />
      <Form key={`${params.toString()}|${search}`} action={SALES_REPORT_PATH} className="flex flex-wrap items-center gap-2" role="search">
        <Hidden params={params} except={["q", "pagina"]} />
        <Input
          name="q"
          type="search"
          defaultValue={search}
          placeholder={t("reports.sales.articleSearch.placeholder")}
          aria-label={t("reports.sales.articleSearch.label")}
          autoComplete="off"
          className="h-9 min-w-0 flex-1 basis-60"
        />
        <Button type="submit" variant="outline" size="lg">
          {t("reports.sales.articleSearch.submit")}
        </Button>
        {search ? (
          <Link href={`${withQuery(SALES_REPORT_PATH, params)}#articulos`} className={buttonVariants({ variant: "ghost", size: "lg" })}>
            {t("reports.sales.articleSearch.clear")}
          </Link>
        ) : null}
      </Form>
      {report.rows.length === 0 ? (
        search ? (
          <p className="py-6 text-center text-sm text-muted-foreground">{t("reports.sales.articlesEmpty")}</p>
        ) : (
          <Empty />
        )
      ) : (
        <TableBox>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("reports.sales.columns.code")}</TableHead>
                <TableHead>{t("reports.sales.columns.description")}</TableHead>
                <TableHead className="hidden sm:table-cell">{t("reports.sales.columns.unit")}</TableHead>
                <TableHead className="text-right">{t("reports.sales.columns.quantity")}</TableHead>
                <TableHead className="text-right">{t("reports.sales.columns.net")}</TableHead>
                <TableHead className="text-right">{t("reports.sales.columns.share")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {report.rows.map((row) => (
                <TableRow key={`${row.articleId}-${row.unit}`}>
                  <TableCell className="font-mono text-xs">{row.code}</TableCell>
                  <TableCell className="max-w-96 min-w-48 whitespace-normal">{row.description}</TableCell>
                  <TableCell className="hidden sm:table-cell">{row.unit}</TableCell>
                  <TableCell className="text-right tabular-nums">{formatQuantity(row.quantity)}</TableCell>
                  <TableCell className="text-right font-medium tabular-nums">{formatMoney(row.net)}</TableCell>
                  <TableCell className="text-right">
                    <ShareCell share={row.share} />
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </TableBox>
      )}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Footnote>
          {t("reports.sales.articleCount", { count: report.total })} · {t("reports.sales.footnotes.articles")}
        </Footnote>
        <Pager page={report.page} pageCount={report.pageCount} hrefOf={pageHref} label={t("reports.sales.pagination.label")} />
      </div>
    </section>
  );
}

async function ByCategory({ view }: { view: ViewBase }) {
  const rows = await getSalesByCategory(getDb(), view.filters);
  return (
    <section className="flex flex-col gap-3">
      <SectionHeader title={t("reports.sales.sections.byCategory")} csvHref={csvHref(view, "rubros")} />
      {rows.length === 0 ? (
        <Empty />
      ) : (
        <TableBox>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("reports.sales.columns.category")}</TableHead>
                <TableHead className="text-right">{t("reports.sales.columns.net")}</TableHead>
                <TableHead className="text-right">{t("reports.sales.columns.share")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((row) => (
                <TableRow key={row.categoryId ?? "none"}>
                  <TableCell className="whitespace-normal">
                    {row.label ?? <span className="text-muted-foreground">{t("reports.sales.noCategory")}</span>}
                  </TableCell>
                  <TableCell className="text-right font-medium tabular-nums">{formatMoney(row.net)}</TableCell>
                  <TableCell className="text-right">
                    <ShareCell share={row.share} />
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </TableBox>
      )}
    </section>
  );
}

async function ByCustomer({ view }: { view: ViewBase }) {
  const report = await getSalesByCustomer(getDb(), view.filters);
  return (
    <section className="flex flex-col gap-3">
      <SectionHeader title={t("reports.sales.sections.byCustomer")} csvHref={csvHref(view, "clientes")} />
      {report.rows.length === 0 ? (
        <Empty />
      ) : (
        <TableBox>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("reports.sales.columns.customer")}</TableHead>
                <GroupHead />
              </TableRow>
            </TableHeader>
            <TableBody>
              {report.rows.map((row) => (
                <TableRow key={row.customerId}>
                  <TableCell className="max-w-72 whitespace-normal">
                    <Link
                      href={withQuery(SALES_REPORT_PATH, salesViewParams(view, { customerId: row.customerId }))}
                      className="font-medium underline-offset-4 hover:underline"
                    >
                      {row.legalName}
                    </Link>
                  </TableCell>
                  <GroupCells row={row} />
                </TableRow>
              ))}
              {report.others ? (
                <TableRow>
                  <TableCell className="text-muted-foreground">
                    {t("reports.sales.others", { count: report.others.customers })}
                  </TableCell>
                  <GroupCells row={report.others} />
                </TableRow>
              ) : null}
            </TableBody>
          </Table>
        </TableBox>
      )}
    </section>
  );
}

async function ByPaymentTerm({ view }: { view: ViewBase }) {
  const rows = await getSalesByPaymentTerm(getDb(), view.filters);
  return (
    <section className="flex flex-col gap-3">
      <SectionHeader title={t("reports.sales.sections.byPaymentTerm")} csvHref={csvHref(view, "formas")} />
      {rows.length === 0 ? (
        <Empty />
      ) : (
        <TableBox>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("reports.sales.columns.paymentTerm")}</TableHead>
                <GroupHead />
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((row) => (
                <TableRow key={row.paymentTerm ?? "none"}>
                  <TableCell>
                    {row.paymentTerm === null
                      ? t("reports.sales.noPaymentTerm")
                      : t(`arca.paymentTerms.${row.paymentTerm}`)}
                  </TableCell>
                  <GroupCells row={row} />
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </TableBox>
      )}
      <Footnote>{t("reports.sales.footnotes.paymentTerm")}</Footnote>
    </section>
  );
}

async function ByUser({ view }: { view: ViewBase }) {
  const rows = await getSalesByUser(getDb(), view.filters);
  const totalNet = rows.reduce((total, row) => total.plus(toDecimal(row.net)), toDecimal("0"));
  return (
    <section className="flex flex-col gap-3">
      <SectionHeader title={t("reports.sales.sections.byUser")} csvHref={csvHref(view, "vendedores")} />
      {rows.length === 0 ? (
        <Empty />
      ) : (
        <TableBox>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("reports.sales.columns.user")}</TableHead>
                <GroupHead />
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((row) => (
                <TableRow key={row.userId}>
                  <TableCell>{row.name}</TableCell>
                  <GroupCells row={row} />
                </TableRow>
              ))}
            </TableBody>
            <TableFooter>
              <TableRow>
                <TableCell>{t("reports.sales.totalRow")}</TableCell>
                <TableCell className="text-right font-medium tabular-nums">{formatMoney(totalNet)}</TableCell>
                <TableCell colSpan={5} />
              </TableRow>
            </TableFooter>
          </Table>
        </TableBox>
      )}
      <Footnote>{t("reports.sales.footnotes.user")}</Footnote>
    </section>
  );
}

/** "Ventas por período" (T20). Filters in the URL; each section streams on its own. */
export default async function SalesReportPage({ searchParams }: PageProps<"/admin/reportes/ventas">) {
  await requireArea("admin");
  const view = await resolveSalesView(getDb(), await searchParams);
  const base: ViewBase = { period: view.period, filters: view.filters };
  // A new key per URL so every section shows its fallback while it reloads.
  const key = salesViewParams(base).toString();

  return (
    <main className="flex w-full max-w-7xl flex-1 flex-col gap-6 p-4 md:p-8">
      <header className="flex flex-col gap-1">
        <Link href={REPORTS_BASE_PATH} className="text-sm text-muted-foreground underline-offset-4 hover:underline">
          {t("reports.sales.back")}
        </Link>
        <h1 className="text-2xl font-semibold tracking-tight">{t("reports.sales.title")}</h1>
      </header>
      <PeriodPicker view={view} />
      <FiltersForm view={view} />
      <Suspense key={`p${key}`} fallback={null}>
        <Pending filters={view.filters} />
      </Suspense>
      <Suspense key={`k${key}`} fallback={<LoadingBlock />}>
        <Kpis filters={view.filters} />
      </Suspense>
      <div className="flex flex-col gap-1">
        <Footnote>{t("reports.sales.footnotes.definition")}</Footnote>
        <Footnote>{t("reports.sales.footnotes.stockpile")}</Footnote>
        {hasItemFilters(view.filters) ? <Footnote>{t("reports.sales.footnotes.items")}</Footnote> : null}
      </div>
      <Suspense key={`d${key}`} fallback={<LoadingBlock />}>
        <ByDay view={base} />
      </Suspense>
      <Suspense key={`a${key}|${view.articleSearch}|${view.articlePage}`} fallback={<LoadingBlock />}>
        <ByArticle view={base} search={view.articleSearch} page={view.articlePage} />
      </Suspense>
      <div className="grid gap-6 xl:grid-cols-2">
        <Suspense key={`c${key}`} fallback={<LoadingBlock />}>
          <ByCategory view={base} />
        </Suspense>
        <Suspense key={`t${key}`} fallback={<LoadingBlock />}>
          <ByPaymentTerm view={base} />
        </Suspense>
      </div>
      <Suspense key={`u${key}`} fallback={<LoadingBlock />}>
        <ByCustomer view={base} />
      </Suspense>
      <Suspense key={`s${key}`} fallback={<LoadingBlock />}>
        <ByUser view={base} />
      </Suspense>
    </main>
  );
}
