import { FileTextIcon, InfoIcon } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";

import { DocumentStatusBadge } from "@/components/documents/status-badge";
import { unitText } from "@/components/documents/units";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { formatIsoDate } from "@/domain/dates";
import { documentPdfPath } from "@/domain/document-pdf";
import { formatQuantity } from "@/domain/money";
import { t } from "@/i18n/es";
import { parseRouteId } from "@/lib/params";
import { requireArea } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import { getWarehouseDeliveryNote } from "@/server/services/warehouse";

import { deliveriesPath } from "../../../paths";

/**
 * One delivery note for the yard: who it goes to, what and how much, and its PDF. Voiding is a
 * counter / admin action (/mostrador/comprobantes); here only a hint says so.
 */
export default async function WarehouseDeliveryNotePage({ params }: PageProps<"/deposito/entregas/remitos/[id]">) {
  await requireArea("warehouse");
  const id = parseRouteId((await params).id);
  const note = id === null ? null : await getWarehouseDeliveryNote(getDb(), id);
  if (note === null) notFound();
  const { customer } = note;

  return (
    <main className="flex w-full max-w-3xl flex-1 flex-col gap-4 p-4 md:p-8">
      <Link
        href={deliveriesPath("notes", { fecha: note.date })}
        className="flex min-h-11 items-center text-sm text-muted-foreground underline-offset-4 hover:underline"
      >
        ← {t("warehouse.notes.back")}
      </Link>
      <header className="flex flex-col gap-1">
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="text-xl font-semibold tabular-nums">{note.label}</h1>
          <DocumentStatusBadge status={note.status} />
          {note.isStockpile ? <Badge variant="secondary">{t("warehouse.notes.stockpile")}</Badge> : null}
        </div>
        <p className="text-sm text-muted-foreground tabular-nums">{formatIsoDate(note.date)}</p>
      </header>

      <dl className="grid gap-2 rounded-xl bg-card p-3 text-base ring-1 ring-foreground/10">
        <div>
          <dt className="text-sm text-muted-foreground">{t("warehouse.notes.customer")}</dt>
          <dd className="font-medium break-words">{customer.legalName}</dd>
        </div>
        <div>
          <dt className="text-sm text-muted-foreground">{t("warehouse.notes.address")}</dt>
          <dd className="break-words">{customer.address ?? t("warehouse.notes.noValue")}</dd>
        </div>
        <div>
          <dt className="text-sm text-muted-foreground">{t("warehouse.notes.phone")}</dt>
          <dd>
            {customer.phone ? (
              <a href={`tel:${customer.phone}`} className="underline underline-offset-4">
                {customer.phone}
              </a>
            ) : (
              t("warehouse.notes.noValue")
            )}
          </dd>
        </div>
        <div>
          <dt className="text-sm text-muted-foreground">{t("warehouse.notes.origin")}</dt>
          <dd className="tabular-nums">{note.origin?.label ?? t("warehouse.notes.standalone")}</dd>
        </div>
        {note.notes ? (
          <div>
            <dt className="text-sm text-muted-foreground">{t("warehouse.notes.notes")}</dt>
            <dd className="break-words whitespace-pre-line">{note.notes}</dd>
          </div>
        ) : null}
      </dl>

      <section className="flex flex-col gap-2">
        <h2 className="text-lg font-semibold">{t("warehouse.notes.itemsTitle")}</h2>
        <ul className="flex flex-col divide-y rounded-xl bg-card ring-1 ring-foreground/10">
          {note.items.map((item) => (
            <li key={item.id} className="flex items-center gap-3 p-3">
              <div className="min-w-0 flex-1">
                <p className="font-medium break-words">{item.description}</p>
                <p className="text-sm text-muted-foreground tabular-nums">{item.code}</p>
              </div>
              <p className="shrink-0 text-right text-lg font-semibold tabular-nums">
                {formatQuantity(item.quantity)}{" "}
                <span className="text-sm font-normal text-muted-foreground">{unitText(item.unitCode)}</span>
              </p>
            </li>
          ))}
        </ul>
      </section>

      {note.status !== "draft" ? (
        <a
          href={documentPdfPath(note.id)}
          target="_blank"
          rel="noopener"
          className={buttonVariants({ size: "lg", className: "min-h-12 text-base" })}
        >
          <FileTextIcon aria-hidden />
          {t("warehouse.notes.pdf")}
        </a>
      ) : null}
      {note.status === "issued" ? (
        <p className="flex items-start gap-2 text-sm text-muted-foreground">
          <InfoIcon aria-hidden className="mt-0.5 size-4 shrink-0" />
          {t("warehouse.notes.voidHint")}
        </p>
      ) : null}
    </main>
  );
}
