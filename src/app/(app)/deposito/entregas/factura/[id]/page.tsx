import Link from "next/link";
import { notFound } from "next/navigation";

import { InvoiceDeliveryForm } from "@/components/warehouse/invoice-delivery-form";
import { formatIsoDate } from "@/domain/dates";
import { t } from "@/i18n/es";
import { parseRouteId } from "@/lib/params";
import { requireArea } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import { getInvoiceForDelivery } from "@/server/services/warehouse";

import { deliveriesPath } from "../../../paths";
import { deliverInvoiceAction } from "../../actions";

/** One pending invoice: who it is for and, per line, how much to deliver now. */
export default async function WarehouseInvoiceDeliveryPage({ params }: PageProps<"/deposito/entregas/factura/[id]">) {
  await requireArea("warehouse");
  const id = parseRouteId((await params).id);
  const invoice = id === null ? null : await getInvoiceForDelivery(getDb(), id);
  if (invoice === null) notFound();
  const deliverable = invoice.status === "authorized" && !invoice.isStockpile;
  const back = deliveriesPath("pending");

  return (
    <main className="flex w-full max-w-3xl flex-1 flex-col gap-4 p-4 md:p-8">
      <Link href={back} className="flex min-h-11 items-center text-sm text-muted-foreground underline-offset-4 hover:underline">
        ← {t("warehouse.invoice.back")}
      </Link>
      <header className="flex flex-col gap-1">
        <h1 className="text-xl font-semibold break-words">{invoice.customerName}</h1>
        <p className="text-sm text-muted-foreground tabular-nums">
          {invoice.label} · {formatIsoDate(invoice.date)}
        </p>
        <dl className="mt-1 grid gap-1 text-sm">
          <div className="flex gap-2">
            <dt className="text-muted-foreground">{t("warehouse.invoice.address")}:</dt>
            <dd className="break-words">{invoice.customerAddress ?? t("warehouse.invoice.noValue")}</dd>
          </div>
          <div className="flex gap-2">
            <dt className="text-muted-foreground">{t("warehouse.invoice.phone")}:</dt>
            <dd>
              {invoice.customerPhone ? (
                <a href={`tel:${invoice.customerPhone}`} className="underline underline-offset-4">
                  {invoice.customerPhone}
                </a>
              ) : (
                t("warehouse.invoice.noValue")
              )}
            </dd>
          </div>
        </dl>
      </header>
      {!deliverable ? (
        <p className="rounded-lg bg-muted p-4 text-base">{t("warehouse.invoice.notDeliverable")}</p>
      ) : (
        // Also with no lines left: the form shows "nothing left" itself, so its result screen
        // survives the re-render that follows delivering everything.
        <InvoiceDeliveryForm
          invoiceId={invoice.invoiceId}
          lines={invoice.lines.map((line) => ({
            itemId: line.itemId,
            code: line.code,
            description: line.description,
            unitCode: line.unitCode,
            quantity: line.quantity,
            delivered: line.delivered,
            remaining: line.remaining,
          }))}
          action={deliverInvoiceAction}
          backHref={back}
        />
      )}
    </main>
  );
}
