import Form from "next/form";
import Link from "next/link";
import { notFound } from "next/navigation";

import { WhatsAppButton } from "@/components/whatsapp-button";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { DateHint } from "@/components/form/field";
import { ShortcutLink } from "@/components/shortcut-link";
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
import { businessDate, formatIsoDate } from "@/domain/dates";
import { documentPdfPath } from "@/domain/document-pdf";
import { domainErrorKey, isDomainError } from "@/domain/errors";
import { formatMoney, toDecimal } from "@/domain/money";
import { t, type TranslationKey } from "@/i18n/es";
import { firstValue, parseRouteId } from "@/lib/params";
import { statementWhatsAppLink } from "@/server/account-whatsapp";
import { requireArea } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import { ageText } from "@/server/pdf";
import {
  type AccountStatement,
  STATEMENT_DEFAULT_DAYS,
  type StatementEntry,
  getAccountStatement,
  getCustomerAccountSummary,
  listOpenInvoices,
  listReceipts,
} from "@/server/services/accounts";
import { getCompanySettings } from "@/server/services/company";

import {
  ACCOUNT_BASE_PATH,
  accountPagePath,
  accountPath,
  receiptPath,
  registerPaymentPath,
  statementPdfPath,
} from "../paths";

const RECEIPTS_PAGE = 20;
const RECEIPTS_MAX = 180;

/** `?cobros=` -> how many receipts to list: 20, 40, … up to 180. */
function receiptsToShow(text: string): number {
  const value = Number.parseInt(text, 10);
  if (!Number.isFinite(value) || value <= RECEIPTS_PAGE) return RECEIPTS_PAGE;
  return Math.min(Math.ceil(value / RECEIPTS_PAGE) * RECEIPTS_PAGE, RECEIPTS_MAX);
}

/** `YYYY-MM-DD` `days` calendar days before `date`. */
function daysBefore(date: string, days: number): string {
  const [year, month, day] = date.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(year, month - 1, day - days)).toISOString().slice(0, 10);
}

function Money({ value, muted = false }: { value: string; muted?: boolean }) {
  return <span className={muted ? "text-muted-foreground" : undefined}>{formatMoney(value)}</span>;
}

/** Where a statement line links: the PDF of an invoice / credit note, the receipt page. */
function entryHref(entry: StatementEntry): string | null {
  if (entry.documentId === null) return null;
  if (entry.documentType === "receipt") return receiptPath(entry.documentId);
  return documentPdfPath(entry.documentId);
}

function StatementTable({ statement }: { statement: AccountStatement }) {
  return (
    <div className="rounded-xl ring-1 ring-foreground/10">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>{t("account.statement.columns.date")}</TableHead>
            <TableHead>{t("account.statement.columns.document")}</TableHead>
            <TableHead className="text-right">{t("account.statement.columns.debit")}</TableHead>
            <TableHead className="text-right">{t("account.statement.columns.credit")}</TableHead>
            <TableHead className="text-right">{t("account.statement.columns.balance")}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {statement.dateFrom === null && !statement.truncated ? null : (
            <TableRow className="bg-muted/40">
              <TableCell className="tabular-nums">
                {/* The balance AT the start of the period, not at its first movement (T21). */}
                {formatIsoDate(statement.dateFrom ?? statement.entries[0]?.date ?? "")}
              </TableCell>
              <TableCell className="font-medium">{t("account.statement.opening")}</TableCell>
              <TableCell />
              <TableCell />
              <TableCell className="text-right font-medium tabular-nums">
                {formatMoney(statement.openingBalance)}
              </TableCell>
            </TableRow>
          )}
          {statement.entries.map((entry) => {
            const href = entryHref(entry);
            const label =
              entry.kind === "receipt_void"
                ? `${t("account.statement.kinds.receipt_void")} · ${entry.label ?? ""}`
                : (entry.label ?? t("account.statement.noDocument"));
            return (
              <TableRow key={entry.movementId}>
                <TableCell className="tabular-nums">{formatIsoDate(entry.date)}</TableCell>
                <TableCell>
                  {href === null ? (
                    label
                  ) : (
                    <Link
                      href={href}
                      prefetch={false}
                      className="underline-offset-4 hover:underline"
                      {...(entry.documentType === "receipt" ? {} : { target: "_blank", rel: "noopener" })}
                    >
                      {label}
                    </Link>
                  )}
                  {entry.documentStatus === "voided" && entry.kind !== "receipt_void" ? (
                    <Badge variant="outline" className="ml-2">
                      {t("account.statement.voided")}
                    </Badge>
                  ) : null}
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {toDecimal(entry.debit).isZero() ? null : formatMoney(entry.debit)}
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {toDecimal(entry.credit).isZero() ? null : formatMoney(entry.credit)}
                </TableCell>
                <TableCell className="text-right font-medium tabular-nums">
                  {formatMoney(entry.balance)}
                </TableCell>
              </TableRow>
            );
          })}
          <TableRow className="bg-muted/40">
            <TableCell />
            <TableCell className="font-medium">{t("account.statement.totals")}</TableCell>
            <TableCell className="text-right font-medium tabular-nums">
              {formatMoney(statement.totalDebit)}
            </TableCell>
            <TableCell className="text-right font-medium tabular-nums">
              {formatMoney(statement.totalCredit)}
            </TableCell>
            <TableCell className="text-right font-semibold tabular-nums">
              {formatMoney(statement.closingBalance)}
            </TableCell>
          </TableRow>
        </TableBody>
      </Table>
      {statement.entries.length === 0 ? (
        <p className="p-4 text-center text-sm text-muted-foreground">{t("account.statement.empty")}</p>
      ) : null}
    </div>
  );
}

export default async function CustomerAccountPage({
  params,
  searchParams,
}: PageProps<"/mostrador/cuenta-corriente/[id]">) {
  await requireArea("counter");

  const id = parseRouteId((await params).id);
  const db = getDb();
  const summary = id === null ? null : await getCustomerAccountSummary(db, id);
  if (id === null || summary === null) notFound();

  const query = await searchParams;
  const today = businessDate();
  const requested = { dateFrom: firstValue(query.desde).trim(), dateTo: firstValue(query.hasta).trim() };
  const hasPeriod = requested.dateFrom !== "" || requested.dateTo !== "";
  const showAll = !hasPeriod && firstValue(query.todo) === "1";
  // Without a period the screen shows the last 90 days ("ver todo" shows every movement, up
  // to STATEMENT_MAX_ENTRIES lines).
  const recent = { dateFrom: daysBefore(today, STATEMENT_DEFAULT_DAYS), dateTo: null };
  let filterError: string | null = null;
  let statement: AccountStatement;
  try {
    statement = await getAccountStatement(db, id, hasPeriod ? requested : showAll ? {} : recent);
  } catch (error) {
    if (!isDomainError(error) || (error.code !== "invalid_date_filter" && error.code !== "invalid_date_range")) {
      throw error;
    }
    filterError = t(domainErrorKey(error.code));
    statement = await getAccountStatement(db, id, recent);
  }
  const isRecentView = !hasPeriod && !showAll || filterError !== null;
  const period = { dateFrom: statement.dateFrom, dateTo: statement.dateTo };
  const receiptLimit = receiptsToShow(firstValue(query.cobros));
  const [openInvoices, receiptRows, company] = await Promise.all([
    listOpenInvoices(db, id, { today }),
    listReceipts(db, { customerId: id, limit: receiptLimit + 1 }),
    getCompanySettings(db),
  ]);
  const receipts = receiptRows.slice(0, receiptLimit);
  const moreReceipts = receiptRows.length > receiptLimit && receiptLimit < RECEIPTS_MAX;
  const viewState = { dateFrom: hasPeriod ? requested.dateFrom : null, dateTo: hasPeriod ? requested.dateTo : null, all: showAll };

  const balance = toDecimal(summary.balance);
  const balanceKey: TranslationKey = balance.isZero()
    ? "account.summary.settled"
    : balance.isPositive()
      ? "account.summary.owes"
      : "account.summary.inFavor";
  const whatsapp = statementWhatsAppLink(
    {
      customer: { legalName: summary.legalName, phone: summary.phone },
      balance: summary.balance,
      date: today,
      pdfPath: statementPdfPath(id, period),
    },
    { companyName: company.legalName },
  );
  const oldest = summary.oldestOpenInvoice;
  const hasUndocumentedDebt = !toDecimal(summary.undocumentedDebt).isZero();
  const hasCustomerCredit = !toDecimal(summary.customerCredit).isZero();

  return (
    <main className="flex w-full max-w-6xl flex-1 flex-col gap-5 p-4 md:p-8">
      <Link
        href={ACCOUNT_BASE_PATH}
        className="text-sm text-muted-foreground underline-offset-4 hover:underline"
      >
        ← {t("account.back")}
      </Link>

      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex flex-col gap-1">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-2xl font-semibold tracking-tight">{summary.legalName}</h1>
            {summary.active ? null : <Badge variant="outline">{t("customers.inactive")}</Badge>}
          </div>
          <p className="text-sm text-muted-foreground">
            {t(`customers.vatConditions.${summary.vatCondition}`)}
            {summary.docNumber ? ` · ${formatDocNumber(summary.docType, summary.docNumber)}` : ""}
            {" · "}
            <Link href={`/mostrador/clientes/${id}`} className="underline-offset-4 hover:underline">
              {t("account.viewCustomer")}
            </Link>
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <ShortcutLink href={registerPaymentPath(id)} altKey="r">
            {t("account.actions.registerPayment")}
          </ShortcutLink>
          <a
            href={statementPdfPath(id, period)}
            target="_blank"
            rel="noopener"
            className={buttonVariants({ variant: "outline", size: "lg" })}
          >
            {t("account.actions.statementPdf")}
          </a>
          <WhatsAppButton
            href={whatsapp.ok ? whatsapp.url : null}
            disabledReason={whatsapp.ok ? undefined : whatsapp.text}
          />
        </div>
      </header>

      <div className={hasUndocumentedDebt ? "grid gap-4 md:grid-cols-2 xl:grid-cols-4" : "grid gap-4 md:grid-cols-3"}>
        <Card>
          <CardHeader>
            <CardTitle>{t("account.summary.balance")}</CardTitle>
          </CardHeader>
          <CardContent>
            <p className="text-2xl font-semibold tabular-nums">{formatMoney(balance.abs())}</p>
            <p className="text-sm text-muted-foreground">{t(balanceKey)}</p>
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>{t("account.summary.openInvoices")}</CardTitle>
          </CardHeader>
          <CardContent>
            {oldest === null ? (
              <>
                <p className="text-2xl font-semibold tabular-nums">{formatMoney(summary.openTotal)}</p>
                <p className="text-sm text-muted-foreground">{t("account.summary.oldestNone")}</p>
              </>
            ) : (
              <>
                <p className="text-2xl font-semibold tabular-nums">{formatMoney(summary.openTotal)}</p>
                <p className="text-sm text-muted-foreground">
                  {summary.openCount === 1
                    ? t("account.summary.openTotalOne", { total: formatMoney(summary.openTotal) })
                    : t("account.summary.openTotal", {
                        count: summary.openCount,
                        total: formatMoney(summary.openTotal),
                      })}
                </p>
                <p className="text-sm text-muted-foreground">
                  {t("account.summary.oldest")}:{" "}
                  {t("account.summary.oldestDetail", {
                    document: oldest.label,
                    date: formatIsoDate(oldest.date),
                    age: ageText(oldest.ageDays),
                  })}
                </p>
              </>
            )}
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>{t("account.summary.customerCredit")}</CardTitle>
          </CardHeader>
          <CardContent>
            <p className="text-2xl font-semibold tabular-nums">{formatMoney(summary.customerCredit)}</p>
            <p className="text-sm text-muted-foreground">
              {toDecimal(summary.customerCredit).isZero()
                ? t("account.summary.customerCreditNone")
                : t("account.summary.customerCreditHint")}
            </p>
          </CardContent>
        </Card>
        {hasUndocumentedDebt ? (
          <Card>
            <CardHeader>
              <CardTitle>{t("account.summary.undocumentedDebt")}</CardTitle>
            </CardHeader>
            <CardContent>
              <p className="text-2xl font-semibold tabular-nums">{formatMoney(summary.undocumentedDebt)}</p>
              <p className="text-sm text-muted-foreground">{t("account.summary.undocumentedDebtHint")}</p>
            </CardContent>
          </Card>
        ) : null}
      </div>

      <section className="flex flex-col gap-3">
        <h2 className="text-lg font-semibold">{t("account.openInvoices.title")}</h2>
        {openInvoices.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("account.openInvoices.empty")}</p>
        ) : (
          <div className="rounded-xl ring-1 ring-foreground/10">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t("account.openInvoices.columns.document")}</TableHead>
                  <TableHead>{t("account.openInvoices.columns.date")}</TableHead>
                  <TableHead className="text-right">{t("account.openInvoices.columns.age")}</TableHead>
                  <TableHead className="text-right">{t("account.openInvoices.columns.total")}</TableHead>
                  <TableHead className="text-right">{t("account.openInvoices.columns.credited")}</TableHead>
                  <TableHead className="text-right">{t("account.openInvoices.columns.applied")}</TableHead>
                  <TableHead className="text-right">{t("account.openInvoices.columns.open")}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {openInvoices.map((invoice) => (
                  <TableRow key={invoice.id}>
                    <TableCell>
                      <a
                        href={documentPdfPath(invoice.id)}
                        target="_blank"
                        rel="noopener"
                        className="font-medium underline-offset-4 hover:underline"
                      >
                        {invoice.label}
                      </a>
                    </TableCell>
                    <TableCell className="tabular-nums">{formatIsoDate(invoice.date)}</TableCell>
                    <TableCell className="text-right tabular-nums">{ageText(invoice.ageDays)}</TableCell>
                    <TableCell className="text-right tabular-nums">
                      <Money value={invoice.total} />
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      <Money value={invoice.credited} muted={toDecimal(invoice.credited).isZero()} />
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      <Money value={invoice.applied} muted={toDecimal(invoice.applied).isZero()} />
                    </TableCell>
                    <TableCell className="text-right font-semibold tabular-nums">
                      <Money value={invoice.open} />
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
        {hasCustomerCredit || hasUndocumentedDebt ? (
          <dl className="ml-auto flex w-full max-w-md flex-col gap-1 rounded-xl bg-muted/50 p-4 text-sm">
            <div className="flex justify-between gap-4">
              <dt>{t("account.openInvoices.totalLine")}</dt>
              <dd className="tabular-nums">{formatMoney(summary.openTotal)}</dd>
            </div>
            {hasCustomerCredit ? (
              <div className="flex justify-between gap-4 text-emerald-700 dark:text-emerald-400">
                <dt>{t("account.openInvoices.creditLine")}</dt>
                <dd className="tabular-nums">−{formatMoney(summary.customerCredit)}</dd>
              </div>
            ) : null}
            {hasUndocumentedDebt ? (
              <div className="flex justify-between gap-4">
                <dt>{t("account.openInvoices.undocumentedLine")}</dt>
                <dd className="tabular-nums">{formatMoney(summary.undocumentedDebt)}</dd>
              </div>
            ) : null}
            <div className="flex justify-between gap-4 border-t pt-1 font-semibold">
              <dt>{t("account.openInvoices.amountDueLine")}</dt>
              <dd className="tabular-nums">{formatMoney(summary.position.amountDue)}</dd>
            </div>
          </dl>
        ) : null}
      </section>

      <section className="flex flex-col gap-3">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <h2 className="text-lg font-semibold">{t("account.statement.title")}</h2>
          <Form key={`${statement.dateFrom ?? ""}|${statement.dateTo ?? ""}`} action={accountPath(id)} className="flex flex-wrap items-end gap-2">
            <label className="flex flex-col gap-1 text-sm">
              <span className="text-muted-foreground">
                {t("account.statement.from")}
                <DateHint />
              </span>
              <Input type="date" name="desde" defaultValue={statement.dateFrom ?? ""} className="h-9 w-40" />
            </label>
            <label className="flex flex-col gap-1 text-sm">
              <span className="text-muted-foreground">
                {t("account.statement.to")}
                <DateHint />
              </span>
              <Input type="date" name="hasta" defaultValue={statement.dateTo ?? ""} className="h-9 w-40" />
            </label>
            <Button type="submit" variant="outline" size="lg">
              {t("account.statement.filter")}
            </Button>
            {isRecentView ? null : (
              <Link href={accountPath(id)} className={buttonVariants({ variant: "ghost", size: "lg" })}>
                {t("account.statement.clear", { days: STATEMENT_DEFAULT_DAYS })}
              </Link>
            )}
            {showAll ? null : (
              <Link
                href={accountPagePath(id, { all: true })}
                className={buttonVariants({ variant: "ghost", size: "lg" })}
              >
                {t("account.statement.showAll")}
              </Link>
            )}
          </Form>
        </div>
        {filterError ? (
          <p role="alert" className="text-sm text-destructive">
            {filterError}
          </p>
        ) : null}
        {isRecentView ? (
          <p className="text-sm text-muted-foreground">
            {t("account.statement.recentPeriod", { days: STATEMENT_DEFAULT_DAYS })}
          </p>
        ) : showAll ? (
          <p className="text-sm text-muted-foreground">{t("account.statement.allPeriod")}</p>
        ) : null}
        {statement.truncated ? (
          <p role="status" className="text-sm text-muted-foreground">
            {t("account.statement.truncated", { count: statement.entries.length })}
          </p>
        ) : null}
        <StatementTable statement={statement} />
      </section>

      <section className="flex flex-col gap-3">
        <h2 className="text-lg font-semibold">{t("account.receipts.title")}</h2>
        {receipts.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("account.receipts.empty")}</p>
        ) : (
          <div className="rounded-xl ring-1 ring-foreground/10">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t("account.receipts.columns.number")}</TableHead>
                  <TableHead>{t("account.receipts.columns.date")}</TableHead>
                  <TableHead>{t("account.receipts.columns.methods")}</TableHead>
                  <TableHead className="text-right">{t("account.receipts.columns.total")}</TableHead>
                  <TableHead className="text-right">{t("account.receipts.columns.unapplied")}</TableHead>
                  <TableHead>{t("account.receipts.columns.status")}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {receipts.map((receipt) => (
                  <TableRow key={receipt.id}>
                    <TableCell>
                      <Link href={receiptPath(receipt.id)} className="font-medium underline-offset-4 hover:underline">
                        {receipt.label}
                      </Link>
                    </TableCell>
                    <TableCell className="tabular-nums">{formatIsoDate(receipt.date)}</TableCell>
                    <TableCell>{receipt.methods.map((method) => t(`account.methods.${method}`)).join(", ")}</TableCell>
                    <TableCell className="text-right tabular-nums">{formatMoney(receipt.total)}</TableCell>
                    <TableCell className="text-right tabular-nums">
                      <Money
                        value={receipt.unapplied}
                        muted={receipt.status === "voided" || toDecimal(receipt.unapplied).isZero()}
                      />
                    </TableCell>
                    <TableCell>
                      {receipt.status === "voided" ? (
                        <Badge variant="destructive">{t("account.receipts.statuses.voided")}</Badge>
                      ) : (
                        <Badge variant="secondary">{t("account.receipts.statuses.issued")}</Badge>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
        {moreReceipts ? (
          <div>
            <Link
              href={accountPagePath(id, { ...viewState, receipts: receiptLimit + RECEIPTS_PAGE })}
              scroll={false}
              className={buttonVariants({ variant: "outline" })}
            >
              {t("account.receipts.more")}
            </Link>
          </div>
        ) : null}
      </section>
    </main>
  );
}
