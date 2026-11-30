import Link from "next/link";
import { notFound } from "next/navigation";

import { formatMoney, toDecimal } from "@/domain/money";
import { businessDate } from "@/domain/dates";
import { t } from "@/i18n/es";
import { parseRouteId } from "@/lib/params";
import { requireArea } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import { ageText } from "@/server/pdf";
import { getCustomerAccountSummary, listOpenInvoices } from "@/server/services/accounts";
import { oldestReceiptDate } from "@/server/services/documents";

import { accountPath } from "../../paths";
import { ReceiptForm } from "../../receipt-form";

export default async function RegisterPaymentPage({
  params,
}: PageProps<"/mostrador/cuenta-corriente/[id]/cobro">) {
  await requireArea("counter");

  const id = parseRouteId((await params).id);
  const db = getDb();
  const summary = id === null ? null : await getCustomerAccountSummary(db, id);
  if (id === null || summary === null) notFound();

  const today = businessDate();
  const invoices = await listOpenInvoices(db, id, { today });
  const balance = toDecimal(summary.balance);

  return (
    <main className="flex w-full max-w-5xl flex-1 flex-col gap-5 p-4 md:p-8">
      <Link
        href={accountPath(id)}
        className="text-sm text-muted-foreground underline-offset-4 hover:underline"
      >
        ← {t("account.receipt.backToAccount")}
      </Link>
      <header className="flex flex-col gap-1">
        <h1 className="text-2xl font-semibold tracking-tight">{t("account.form.title")}</h1>
        <p className="text-muted-foreground">
          {summary.legalName} · {t("account.summary.balance")}{" "}
          <span className="font-medium tabular-nums text-foreground">{formatMoney(balance.abs())}</span>{" "}
          ({t(balance.isZero() ? "account.summary.settled" : balance.isPositive() ? "account.summary.owes" : "account.summary.inFavor")})
        </p>
      </header>
      <ReceiptForm
        customerId={id}
        today={today}
        minDate={oldestReceiptDate(today)}
        position={summary.position}
        cancelHref={accountPath(id)}
        invoices={invoices.map((invoice) => ({
          id: invoice.id,
          label: invoice.label,
          date: invoice.date,
          ageText: ageText(invoice.ageDays),
          total: invoice.total,
          open: invoice.open,
        }))}
      />
    </main>
  );
}
