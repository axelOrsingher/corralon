import Link from "next/link";
import { notFound } from "next/navigation";

import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { businessDate, formatDateTime, formatIsoDate } from "@/domain/dates";
import { documentPdfPath } from "@/domain/document-pdf";
import { formatMoney, toDecimal } from "@/domain/money";
import { t } from "@/i18n/es";
import { parseRouteId } from "@/lib/params";
import { requireArea } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import { ageText } from "@/server/pdf";
import { getReceipt, listOpenInvoices } from "@/server/services/accounts";

import { accountPath, receiptPdfPath } from "../../paths";
import { ApplyBalanceForm, VoidReceiptForm } from "../../receipt-actions";

function DataRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[12rem_1fr] gap-2 py-1.5 text-sm">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 break-words">{children}</dd>
    </div>
  );
}

export default async function ReceiptPage({
  params,
}: PageProps<"/mostrador/cuenta-corriente/recibos/[id]">) {
  await requireArea("counter");

  const id = parseRouteId((await params).id);
  const db = getDb();
  const receipt = id === null ? null : await getReceipt(db, id);
  if (receipt === null) notFound();

  const voided = receipt.status === "voided";
  const hasRemainder = !voided && toDecimal(receipt.available).greaterThan(0);
  const usedByDebt = toDecimal(receipt.unapplied).minus(receipt.available);
  const openInvoices = hasRemainder
    ? await listOpenInvoices(db, receipt.customerId, { today: businessDate() })
    : [];

  return (
    <main className="flex w-full max-w-4xl flex-1 flex-col gap-5 p-4 md:p-8">
      <Link
        href={accountPath(receipt.customerId)}
        className="text-sm text-muted-foreground underline-offset-4 hover:underline"
      >
        ← {t("account.receipt.backToAccount")}
      </Link>

      <header className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="text-2xl font-semibold tracking-tight">{receipt.label}</h1>
          {voided ? <Badge variant="destructive">{t("account.receipt.voided")}</Badge> : null}
        </div>
        <a
          href={receiptPdfPath(receipt.id)}
          target="_blank"
          rel="noopener"
          className={buttonVariants({ variant: "outline", size: "lg" })}
        >
          {t("account.receipt.pdf")}
        </a>
      </header>

      {voided ? (
        <div role="status" className="rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-destructive">
          <p className="font-semibold tracking-wide">{t("account.receipt.voidedBanner")}</p>
          {receipt.voidReason ? (
            <p className="text-sm">{t("account.receipt.voidReason", { reason: receipt.voidReason })}</p>
          ) : null}
        </div>
      ) : null}

      <Card>
        <CardContent>
          <dl className="divide-y">
            <DataRow label={t("account.receipt.customer")}>
              <Link href={accountPath(receipt.customerId)} className="underline-offset-4 hover:underline">
                {receipt.customer.legalName}
              </Link>
            </DataRow>
            <DataRow label={t("account.receipt.date")}>{formatIsoDate(receipt.date)}</DataRow>
            <DataRow label={t("account.receipt.user")}>
              {receipt.userName} · {formatDateTime(receipt.createdAt)}
            </DataRow>
            <DataRow label={t("account.receipt.total")}>
              <span className="font-semibold tabular-nums">{formatMoney(receipt.total)}</span>
            </DataRow>
            <DataRow label={t("account.receipt.applied")}>
              <span className="tabular-nums">{formatMoney(receipt.applied)}</span>
            </DataRow>
            <DataRow label={t("account.receipt.unapplied")}>
              <span className="tabular-nums">{formatMoney(receipt.unapplied)}</span>
            </DataRow>
            {voided || toDecimal(receipt.unapplied).isZero() ? null : (
              <DataRow label={t("account.receipt.available")}>
                <span className="font-medium tabular-nums">{formatMoney(receipt.available)}</span>
                {usedByDebt.isPositive() && !usedByDebt.isZero() ? (
                  <span className="block text-xs text-muted-foreground">
                    {t("account.receipt.availableLess", { amount: formatMoney(usedByDebt.toFixed(2)) })}
                  </span>
                ) : null}
              </DataRow>
            )}
            {receipt.notes ? <DataRow label={t("account.receipt.notes")}>{receipt.notes}</DataRow> : null}
          </dl>
        </CardContent>
      </Card>

      <section className="flex flex-col gap-3">
        <h2 className="text-lg font-semibold">{t("account.receipt.payments")}</h2>
        <div className="rounded-xl ring-1 ring-foreground/10">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("account.form.method")}</TableHead>
                <TableHead>{t("account.form.reference")}</TableHead>
                <TableHead className="text-right">{t("account.form.amount")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {receipt.payments.map((payment) => (
                <TableRow key={payment.id}>
                  <TableCell>{t(`account.methods.${payment.method}`)}</TableCell>
                  <TableCell>{payment.reference ?? t("customers.noValue")}</TableCell>
                  <TableCell className="text-right tabular-nums">{formatMoney(payment.amount)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      </section>

      <section className="flex flex-col gap-3">
        <h2 className="text-lg font-semibold">{t("account.receipt.applications")}</h2>
        {receipt.applications.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("account.receipt.noApplications")}</p>
        ) : (
          <div className="rounded-xl ring-1 ring-foreground/10">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t("account.openInvoices.columns.document")}</TableHead>
                  <TableHead>{t("account.openInvoices.columns.date")}</TableHead>
                  <TableHead className="text-right">{t("account.receipt.documentTotal")}</TableHead>
                  <TableHead className="text-right">{t("account.receipt.applied")}</TableHead>
                  <TableHead>{t("account.receipt.appliedOn")}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {receipt.applications.map((application) => (
                  <TableRow key={application.id}>
                    <TableCell>
                      <a
                        href={documentPdfPath(application.documentId)}
                        target="_blank"
                        rel="noopener"
                        className="font-medium underline-offset-4 hover:underline"
                      >
                        {application.label}
                      </a>
                    </TableCell>
                    <TableCell className="tabular-nums">{formatIsoDate(application.documentDate)}</TableCell>
                    <TableCell className="text-right tabular-nums">{formatMoney(application.documentTotal)}</TableCell>
                    <TableCell className="text-right font-medium tabular-nums">{formatMoney(application.amount)}</TableCell>
                    <TableCell className="tabular-nums">{formatDateTime(application.createdAt)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
      </section>

      {hasRemainder && openInvoices.length > 0 ? (
        <Card>
          <CardHeader>
            <CardTitle>{t("account.receipt.applyBalance.title")}</CardTitle>
          </CardHeader>
          <CardContent>
            <ApplyBalanceForm
              receiptId={receipt.id}
              available={receipt.available}
              invoices={openInvoices.map((invoice) => ({
                id: invoice.id,
                label: invoice.label,
                date: invoice.date,
                ageText: ageText(invoice.ageDays),
                total: invoice.total,
                open: invoice.open,
              }))}
            />
          </CardContent>
        </Card>
      ) : null}

      {voided ? null : (
        <Card>
          <CardHeader>
            <CardTitle>{t("account.receipt.void.title")}</CardTitle>
          </CardHeader>
          <CardContent>
            <VoidReceiptForm receiptId={receipt.id} />
          </CardContent>
        </Card>
      )}
    </main>
  );
}
