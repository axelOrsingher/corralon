"use client";

import { CheckCircle2Icon, FileTextIcon, TriangleAlertIcon } from "lucide-react";
import Link from "next/link";
import { useRef, useState, useTransition } from "react";

import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { formatQuantity } from "@/domain/money";
import {
  allPendingTexts,
  buildDeliverySelection,
  deliveryQuantityState,
  quantityInputText,
} from "@/domain/warehouse";
import { t } from "@/i18n/es";
import { formatQuantityWithUnit, unitText } from "@/lib/units";
import type { ActionResult } from "@/lib/action-result";
import { newRequestId } from "@/lib/request-id";

/** One invoice line still to deliver, as the warehouse sees it (quantities only). */
export interface DeliveryFormLine {
  itemId: number;
  code: string;
  description: string;
  unitCode: string;
  quantity: string;
  delivered: string;
  remaining: string;
}

export type InvoiceDeliveryAction = (input: {
  invoiceId: number;
  lines: { itemId: number; quantity: string }[];
  notes?: string;
  clientRequestId: string;
}) => Promise<
  ActionResult<{ id: number; number: string; pdfPath: string; warnings: string[]; reused: boolean }>
>;

interface Issued {
  number: string;
  pdfPath: string;
  warnings: string[];
  reused: boolean;
}

/**
 * "Entregar" one invoice on a phone: one big quantity box per line (default: everything that is
 * left), "Todo" / "Nada" for all lines, numeric keypad, comma decimals. The limit is checked
 * here for feedback and again by the server under the chain lock.
 *
 * Double submit: a second tap while the first one is running is ignored (`busy` ref, set before
 * the transition starts), and every submit carries this form's `clientRequestId`. After a
 * network error the answer is unknown: the id is KEPT and the quantities and notes are locked,
 * so "Entregar" again is the same request (the server returns the delivery note already issued,
 * `reused`, instead of a second one). A confirmed refusal (`ok: false`: nothing was written)
 * unlocks the form and mints a new id. Once issued the form is replaced by the result.
 */
export function InvoiceDeliveryForm({
  invoiceId,
  lines,
  action,
  backHref,
}: {
  invoiceId: number;
  lines: readonly DeliveryFormLine[];
  action: InvoiceDeliveryAction;
  backHref: string;
}) {
  const [texts, setTexts] = useState<Record<number, string>>(() => allPendingTexts(lines));
  const [notes, setNotes] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [issued, setIssued] = useState<Issued | null>(null);
  const [pending, startTransition] = useTransition();
  const busy = useRef(false);
  // Idempotency key of this delivery: one per form instance, new only after a confirmed refusal.
  const [clientRequestId, setClientRequestId] = useState(newRequestId);
  // The last submit's answer never arrived: its values stay locked until a confirmed answer.
  const [uncertain, setUncertain] = useState(false);
  const locked = pending || uncertain;

  const selected = lines.filter((line) => deliveryQuantityState(texts[line.itemId] ?? "", line.remaining) === "ok").length;

  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy.current) return;
    setError(null);
    const result = buildDeliverySelection(lines, texts);
    if (!result.ok) {
      if (result.reason === "nothing") {
        setError(t("warehouse.invoice.nothing"));
      } else {
        const line = lines.find((candidate) => candidate.itemId === result.itemId)!;
        setError(
          result.reason === "exceeds"
            ? `${line.code}: ${t("warehouse.invoice.exceeds", { quantity: formatQuantity(line.remaining) })}`
            : `${line.code}: ${t("warehouse.invoice.invalid")}`,
        );
        document.getElementById(`delivery-qty-${line.itemId}`)?.focus();
      }
      return;
    }
    busy.current = true;
    startTransition(async () => {
      try {
        const response = await action({
          invoiceId,
          lines: result.selection,
          notes: notes.trim() === "" ? undefined : notes,
          clientRequestId,
        });
        if (!response.ok) {
          // Confirmed: nothing was written. The next submit is another request.
          setError(response.error);
          setUncertain(false);
          setClientRequestId(newRequestId());
          busy.current = false;
          return;
        }
        setIssued({
          number: response.number,
          pdfPath: response.pdfPath,
          warnings: response.warnings,
          reused: response.reused,
        });
      } catch {
        // Unknown outcome: keep the id and lock the values, so a retry is the same request.
        setError(t("warehouse.deliver.failed"));
        setUncertain(true);
        busy.current = false;
      }
    });
  }

  if (issued !== null) {
    return (
      <section className="flex flex-col gap-4 rounded-xl bg-emerald-50 p-4 ring-1 ring-emerald-200" aria-live="polite">
        <div className="flex items-start gap-3">
          <CheckCircle2Icon className="mt-0.5 size-7 shrink-0 text-emerald-700" aria-hidden />
          <div>
            <h2 className="text-lg font-semibold">
              {issued.reused ? t("warehouse.deliver.reusedTitle") : t("warehouse.deliver.doneTitle")}
            </h2>
            <p className="text-base">
              {issued.reused ? t("warehouse.deliver.reused") : t("warehouse.deliver.done")}{" "}
              <span className="font-semibold whitespace-nowrap tabular-nums">{issued.number}</span>
            </p>
            {issued.reused ? (
              <p className="mt-1 text-sm text-muted-foreground">{t("warehouse.deliver.reusedHint")}</p>
            ) : null}
          </div>
        </div>
        {issued.warnings.length > 0 ? (
          <div className="rounded-lg bg-amber-50 p-3 text-sm text-amber-900 ring-1 ring-amber-200" role="alert">
            <p className="flex items-center gap-2 font-medium">
              <TriangleAlertIcon className="size-4 shrink-0" aria-hidden />
              {t("warehouse.deliver.warningsTitle")}
            </p>
            <ul className="mt-1 list-disc pl-5">
              {issued.warnings.map((warning) => (
                <li key={warning}>{warning}</li>
              ))}
            </ul>
          </div>
        ) : null}
        <a
          href={issued.pdfPath}
          target="_blank"
          rel="noopener"
          className={buttonVariants({ size: "lg", className: "min-h-12 text-base" })}
        >
          <FileTextIcon aria-hidden />
          {t("warehouse.deliver.pdf")}
        </a>
        <Link href={backHref} className={buttonVariants({ variant: "outline", size: "lg", className: "min-h-12 text-base" })}>
          {t("warehouse.deliver.backToPending")}
        </Link>
      </section>
    );
  }

  // Nothing left to deliver. Rendered here (not by the page) so the result above survives the
  // re-render that follows a delivery of everything (T21, bug 1).
  if (lines.length === 0) {
    return <p className="rounded-lg bg-muted p-4 text-base">{t("warehouse.invoice.nothingLeft")}</p>;
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
      <div className="grid grid-cols-2 gap-2">
        <Button
          type="button"
          variant="outline"
          className="min-h-12 text-base"
          disabled={locked}
          onClick={() => setTexts(allPendingTexts(lines))}
        >
          {t("warehouse.invoice.all")}
        </Button>
        <Button
          type="button"
          variant="outline"
          className="min-h-12 text-base"
          disabled={locked}
          onClick={() => setTexts({})}
        >
          {t("warehouse.invoice.none")}
        </Button>
      </div>

      <ul className="flex flex-col gap-3">
        {lines.map((line) => {
          const text = texts[line.itemId] ?? "";
          const state = deliveryQuantityState(text, line.remaining);
          const id = `delivery-qty-${line.itemId}`;
          const unit = unitText(line.unitCode);
          return (
            <li key={line.itemId} className="flex flex-col gap-2 rounded-xl bg-card p-3 ring-1 ring-foreground/10">
              <label htmlFor={id} className="flex flex-col">
                <span className="text-base font-medium break-words">{line.description}</span>
                <span className="text-sm text-muted-foreground tabular-nums">{line.code}</span>
              </label>
              <dl className="grid grid-cols-3 gap-2 text-sm">
                <div>
                  <dt className="text-muted-foreground">{t("warehouse.invoice.invoiced")}</dt>
                  <dd className="tabular-nums">{formatQuantity(line.quantity)}</dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">{t("warehouse.invoice.delivered")}</dt>
                  <dd className="tabular-nums">{formatQuantity(line.delivered)}</dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">{t("warehouse.invoice.remaining")}</dt>
                  <dd className="font-semibold tabular-nums">
                    {formatQuantityWithUnit(line.remaining, line.unitCode)}
                  </dd>
                </div>
              </dl>
              <div className="flex items-center gap-2">
                <Input
                  id={id}
                  inputMode="decimal"
                  autoComplete="off"
                  enterKeyHint="done"
                  aria-label={t("warehouse.invoice.quantityLabel", { code: line.code })}
                  aria-invalid={state === "invalid" || state === "exceeds" ? true : undefined}
                  value={text}
                  onChange={(event) => setTexts((current) => ({ ...current, [line.itemId]: event.target.value }))}
                  onFocus={(event) => event.target.select()}
                  disabled={locked}
                  className="h-12 min-w-0 flex-1 text-right text-lg tabular-nums md:text-lg"
                />
                <span className="w-12 shrink-0 text-sm text-muted-foreground">{unit}</span>
                <Button
                  type="button"
                  variant="outline"
                  className="min-h-12 px-3 text-base"
                  disabled={locked}
                  onClick={() => setTexts((current) => ({ ...current, [line.itemId]: quantityInputText(line.remaining) }))}
                >
                  {t("warehouse.invoice.lineAll")}
                </Button>
              </div>
              {state === "exceeds" ? (
                <p className="text-sm text-destructive">
                  {t("warehouse.invoice.exceeds", { quantity: formatQuantity(line.remaining) })}
                </p>
              ) : state === "invalid" ? (
                <p className="text-sm text-destructive">{t("warehouse.invoice.invalid")}</p>
              ) : null}
            </li>
          );
        })}
      </ul>

      <label className="flex flex-col gap-1 text-sm">
        <span className="text-muted-foreground">{t("warehouse.invoice.notes")}</span>
        <Input
          value={notes}
          maxLength={1000}
          onChange={(event) => setNotes(event.target.value)}
          placeholder={t("warehouse.invoice.notesPlaceholder")}
          disabled={locked}
          className="h-12 text-base md:text-base"
        />
      </label>

      <div className="sticky bottom-0 -mx-4 flex flex-col gap-1 border-t bg-background/95 px-4 py-3 backdrop-blur">
        {error ? (
          <p role="alert" className="rounded-lg bg-destructive/10 p-3 text-sm font-medium text-destructive">
            {error}
          </p>
        ) : null}
        <p className="text-sm text-muted-foreground">
          {selected === 1 ? t("warehouse.invoice.selectedOne") : t("warehouse.invoice.selected", { count: selected })}
        </p>
        <Button type="submit" size="lg" className="min-h-14 text-lg" disabled={pending}>
          {pending ? t("warehouse.invoice.submitting") : t("warehouse.invoice.submit")}
        </Button>
      </div>
    </form>
  );
}
