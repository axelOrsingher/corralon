"use client";

import { Plus, Trash2 } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import { toast } from "sonner";

import { FormField, NativeSelect } from "@/components/form/field";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { formatMoney, toDecimal } from "@/domain/money";
import {
  type AccountPosition,
  allocateOldestFirst,
  positionAfterReceipt,
  receiptTotals,
} from "@/domain/payments";
import { PAYMENT_METHODS, type PaymentMethod } from "@/domain/types";
import { t } from "@/i18n/es";

import { registerPayment } from "./actions";
import {
  type ApplicationDrafts,
  ApplicationsEditor,
  type OpenInvoiceOption,
  amountInputText,
  applicationError,
  applicationsToSend,
  parseAmount,
} from "./applications-editor";
import { receiptPath } from "./paths";

interface PaymentDraft {
  key: number;
  method: PaymentMethod;
  amount: string;
  reference: string;
}

/** Live totals strip: cobro, aplicado, sin aplicar. */
export function TotalsStrip({
  items,
  warning,
}: {
  items: { label: string; value: string; strong?: boolean }[];
  warning?: string | null;
}) {
  return (
    <div className="flex flex-wrap items-end gap-x-8 gap-y-2 rounded-xl bg-muted/50 p-4" aria-live="polite">
      {items.map((item) => (
        <div key={item.label}>
          <p className="text-xs text-muted-foreground">{item.label}</p>
          <p className={item.strong ? "text-xl font-semibold tabular-nums" : "text-lg tabular-nums"}>
            {item.value}
          </p>
        </div>
      ))}
      {warning ? <p className="text-sm font-medium text-destructive">{warning}</p> : null}
    </div>
  );
}

/**
 * A random id for the idempotency key. `crypto.randomUUID` only exists in secure contexts
 * (https or localhost); the counter may open the app by LAN IP over http, where
 * `getRandomValues` still works.
 */
function newRequestId(): string {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return `receipt-${Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}

/** "Registrar cobro": payment lines + applications to open invoices, with live totals. */
export function ReceiptForm({
  customerId,
  invoices,
  position,
  today,
  minDate,
  cancelHref,
}: {
  customerId: number;
  /** Open invoices, oldest first. */
  invoices: readonly OpenInvoiceOption[];
  /** The customer's account position now (`accountPosition`). */
  position: AccountPosition;
  today: string;
  /** Oldest date a receipt can have (today − 30). */
  minDate: string;
  cancelHref: string;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  // Idempotency key of this form: a double submit (or a retry after a timeout) returns the
  // receipt registered by the first one. A new key only when the page is opened again.
  const [clientRequestId] = useState(newRequestId);
  const nextKey = useRef(1);
  const [lines, setLines] = useState<PaymentDraft[]>([
    { key: 0, method: "cash", amount: "", reference: "" },
  ]);
  const [drafts, setDrafts] = useState<ApplicationDrafts>({});
  const [date, setDate] = useState(today);
  const [notes, setNotes] = useState("");
  const focusKey = useRef<number | null>(null);

  const paymentAmounts = lines.map((line) => parseAmount(line.amount));
  const validPayments = paymentAmounts.flatMap((amount) =>
    amount === null || amount === "invalid" ? [] : [{ amount }],
  );
  const applications = applicationsToSend(invoices, drafts);
  const totals = receiptTotals(validPayments, applications);
  const after = positionAfterReceipt(position, totals);
  const overApplied = toDecimal(totals.unapplied).isNegative();
  /** There are open invoices and nothing was applied to them yet. */
  const notAppliedYet =
    invoices.length > 0 && toDecimal(totals.applied).isZero() && toDecimal(totals.unapplied).greaterThan(0);
  const amountDue = toDecimal(position.amountDue);

  function collectAll() {
    setLines((current) => {
      const [firstLine, ...rest] = current;
      if (firstLine === undefined) return current;
      return [{ ...firstLine, amount: amountInputText(position.amountDue) }, ...rest];
    });
  }
  const hasInvalid =
    paymentAmounts.some((amount) => amount === "invalid") ||
    invoices.some((invoice) => applicationError(invoice, drafts[invoice.id]) !== null);

  function addLine() {
    const key = nextKey.current++;
    focusKey.current = key;
    setLines((current) => [...current, { key, method: "transfer", amount: "", reference: "" }]);
  }

  function updateLine(key: number, change: Partial<PaymentDraft>) {
    setLines((current) => current.map((line) => (line.key === key ? { ...line, ...change } : line)));
  }

  function removeLine(key: number) {
    setLines((current) => (current.length === 1 ? current : current.filter((line) => line.key !== key)));
  }

  function autoApply() {
    const allocation = allocateOldestFirst(
      totals.total,
      invoices.map((invoice) => ({ documentId: invoice.id, open: invoice.open })),
    );
    const next: ApplicationDrafts = {};
    for (const line of allocation) next[line.documentId] = amountInputText(line.amount);
    setDrafts(next);
  }

  // Keyboard: Alt+M adds a payment line, Alt+A applies to the oldest invoices.
  const autoApplyRef = useRef(autoApply);
  useEffect(() => {
    autoApplyRef.current = autoApply;
  });
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (!event.altKey || event.ctrlKey || event.metaKey) return;
      const key = event.key.toLowerCase();
      if (key === "m") {
        event.preventDefault();
        addLine();
      } else if (key === "a" && invoices.length > 0) {
        event.preventDefault();
        autoApplyRef.current();
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [invoices.length]);

  useEffect(() => {
    if (focusKey.current === null) return;
    document.getElementById(`payment-amount-${focusKey.current}`)?.focus();
    focusKey.current = null;
  }, [lines.length]);

  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    if (validPayments.length === 0) {
      setError(t("account.form.errors.noPayments"));
      return;
    }
    if (hasInvalid || overApplied) {
      setError(overApplied ? t("account.form.errors.overApplied") : t("account.form.invalidInput"));
      return;
    }
    startTransition(async () => {
      const result = await registerPayment(customerId, {
        date,
        payments: lines
          .filter((line) => parseAmount(line.amount) !== null)
          .map((line) => ({ method: line.method, amount: line.amount, reference: line.reference })),
        applications,
        notes,
        clientRequestId,
      });
      if (result.ok) {
        toast.success(
          t(result.reused ? "account.form.alreadySaved" : "account.form.saved", { document: result.label }),
        );
        router.push(receiptPath(result.id));
      } else {
        setError(result.error);
      }
    });
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-6" noValidate>
      <section className="flex flex-col gap-3">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <h2 className="text-lg font-semibold">{t("account.form.paymentsTitle")}</h2>
          <FormField
            htmlFor="receipt-date"
            label={t("account.form.date")}
            hint={t("common.dateHint")}
            className="w-44"
          >
            <Input
              id="receipt-date"
              type="date"
              min={minDate}
              max={today}
              value={date}
              onChange={(event) => setDate(event.target.value)}
              disabled={pending}
            />
          </FormField>
        </div>
        <div className="flex flex-col gap-2">
          {lines.map((line, index) => {
            const amount = paymentAmounts[index];
            return (
              <div key={line.key} className="grid grid-cols-[10rem_9rem_1fr_auto] items-start gap-2">
                <NativeSelect
                  aria-label={t("account.form.method")}
                  value={line.method}
                  disabled={pending}
                  onChange={(event) => updateLine(line.key, { method: event.target.value as PaymentMethod })}
                >
                  {PAYMENT_METHODS.map((method) => (
                    <option key={method} value={method}>
                      {t(`account.methods.${method}`)}
                    </option>
                  ))}
                </NativeSelect>
                <div>
                  <Input
                    id={`payment-amount-${line.key}`}
                    inputMode="decimal"
                    autoComplete="off"
                    autoFocus={index === 0}
                    placeholder={t("account.form.amount")}
                    aria-label={t("account.form.amount")}
                    aria-invalid={amount === "invalid" ? true : undefined}
                    className="text-right tabular-nums"
                    value={line.amount}
                    disabled={pending}
                    onChange={(event) => updateLine(line.key, { amount: event.target.value })}
                  />
                  {amount === "invalid" ? (
                    <p className="mt-1 text-xs text-destructive">{t("account.form.errors.amount")}</p>
                  ) : null}
                </div>
                <Input
                  aria-label={t("account.form.reference")}
                  placeholder={t("account.form.referencePlaceholder")}
                  value={line.reference}
                  maxLength={100}
                  disabled={pending}
                  onChange={(event) => updateLine(line.key, { reference: event.target.value })}
                />
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label={t("account.form.removePayment")}
                  title={t("account.form.removePayment")}
                  disabled={pending || lines.length === 1}
                  onClick={() => removeLine(line.key)}
                >
                  <Trash2 aria-hidden="true" />
                </Button>
              </div>
            );
          })}
        </div>
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="outline" onClick={addLine} disabled={pending}>
            <Plus aria-hidden="true" />
            {t("account.form.addPayment")}
          </Button>
          {amountDue.isPositive() && !amountDue.isZero() ? (
            <Button
              type="button"
              variant="ghost"
              onClick={collectAll}
              disabled={pending}
              title={t("account.form.collectAllTitle", { amount: formatMoney(position.amountDue) })}
            >
              {t("account.form.collectAll")} ({formatMoney(position.amountDue)})
            </Button>
          ) : null}
        </div>
        {toDecimal(position.customerCredit).isZero() ? null : (
          <p className="text-sm text-muted-foreground">
            {t("account.form.creditHint", { amount: formatMoney(position.customerCredit) })}
          </p>
        )}
        {toDecimal(position.undocumentedDebt).isZero() ? null : (
          <p className="text-sm text-muted-foreground">
            {t("account.form.debtHint", { amount: formatMoney(position.undocumentedDebt) })}
          </p>
        )}
      </section>

      <section className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold">{t("account.form.applyTitle")}</h2>
            <p className="text-sm text-muted-foreground">{t("account.form.applyHint")}</p>
          </div>
          {invoices.length > 0 ? (
            <div className="flex gap-2">
              <Button type="button" variant="outline" onClick={autoApply} disabled={pending || toDecimal(totals.total).isZero()}>
                {t("account.form.autoApply")}
              </Button>
              <Button type="button" variant="ghost" onClick={() => setDrafts({})} disabled={pending}>
                {t("account.form.clearApplications")}
              </Button>
            </div>
          ) : null}
        </div>
        {invoices.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("account.form.noOpenInvoices")}</p>
        ) : (
          <ApplicationsEditor invoices={invoices} drafts={drafts} onChange={setDrafts} disabled={pending} />
        )}
      </section>

      <FormField htmlFor="receipt-notes" label={t("account.form.notes")}>
        <Input
          id="receipt-notes"
          value={notes}
          maxLength={1000}
          disabled={pending}
          onChange={(event) => setNotes(event.target.value)}
        />
      </FormField>

      <TotalsStrip
        items={[
          { label: t("account.form.totals.due"), value: formatMoney(position.amountDue) },
          { label: t("account.form.totals.total"), value: formatMoney(totals.total), strong: true },
          { label: t("account.form.totals.applied"), value: formatMoney(totals.applied) },
          // Before choosing what to apply, the money is not "a favor" of a customer who still
          // owes: it is just not applied yet (T21). Only one of the two lines is shown then.
          ...(notAppliedYet
            ? []
            : [{ label: t("account.form.totals.unapplied"), value: formatMoney(totals.unapplied) }]),
          ...(toDecimal(position.undocumentedDebt).isZero()
            ? []
            : [{ label: t("account.form.totals.undocumentedAfter"), value: formatMoney(after.undocumentedDebt) }]),
          { label: t("account.form.totals.debtAfter"), value: formatMoney(after.amountDue), strong: true },
          {
            label: notAppliedYet ? t("account.form.totals.notAppliedYet") : t("account.form.totals.creditAfter"),
            value: formatMoney(notAppliedYet ? totals.unapplied : after.customerCredit),
          },
        ]}
        warning={overApplied ? t("account.form.errors.overApplied") : null}
      />

      {error ? (
        <p role="alert" className="text-sm font-medium text-destructive">
          {error}
        </p>
      ) : null}

      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" size="lg" disabled={pending}>
          {pending ? t("account.form.submitting") : t("account.form.submit")}
        </Button>
        <Link href={cancelHref} className={buttonVariants({ variant: "ghost", size: "lg" })}>
          {t("account.form.cancel")}
        </Link>
        <p className="text-xs text-muted-foreground">{t("account.form.shortcuts")}</p>
      </div>
    </form>
  );
}
