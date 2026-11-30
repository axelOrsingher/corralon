"use client";

import { Plus, Trash2 } from "lucide-react";
import { useRef, useState } from "react";

import { NativeSelect } from "@/components/form/field";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { formatDecimal, formatMoney, toDecimal, toMoneyString } from "@/domain/money";
import { parseAmount } from "@/domain/payments";
import { PAYMENT_METHODS, type PaymentMethod, type PaymentTerm } from "@/domain/types";
import { t } from "@/i18n/es";

import { Kbd } from "./kbd";

/** "Entregar ahora" starts checked for cash sales (the usual counter sale); configurable here. */
export const DELIVER_NOW_DEFAULT: Record<PaymentTerm, boolean> = { cash: true, account: false };

export interface InvoiceDialogValues {
  paymentTerm: PaymentTerm;
  cashPayments?: { method: PaymentMethod; amount: string; reference?: string }[];
  deliverNow: boolean;
  isStockpile: boolean;
}

interface PaymentDraft {
  key: number;
  method: PaymentMethod;
  amount: string;
  reference: string;
}

function amountText(value: string): string {
  return formatDecimal(value, 2);
}

/**
 * "Facturar": cuenta corriente or contado (with the means of payment, adding up to the total),
 * "entregar ahora" and "es acopio". Keyboard: arrows switch the payment term, Tab moves,
 * Alt+M adds a payment line, Enter confirms, Esc closes.
 */
interface DialogProps {
  total: string;
  letter: string;
  pending: boolean;
  error: string | null;
  allowStockpile: boolean;
  /**
   * Why "entregar ahora" is off and cannot be checked (Spanish), or null when it is allowed:
   * a stockpile origin, invoicing a delivery note, or a cart whose goods already left.
   */
  deliverNowBlocked: string | null;
  /**
   * Values of a submit whose answer never arrived: shown as they were sent, locked, and Enter
   * retries the same request (same `clientRequestId`).
   */
  locked: InvoiceDialogValues | null;
  onConfirm: (values: InvoiceDialogValues) => void;
}

export function InvoiceDialog({
  open,
  onClose,
  ...props
}: DialogProps & { open: boolean; onClose: () => void }) {
  return (
    <Dialog open={open} onOpenChange={(next) => (next ? null : onClose())}>
      {open ? <InvoiceForm {...props} /> : null}
    </Dialog>
  );
}

function draftsOf(values: InvoiceDialogValues | null, total: string): PaymentDraft[] {
  if (values?.cashPayments && values.cashPayments.length > 0) {
    return values.cashPayments.map((line, index) => ({
      key: index,
      method: line.method,
      amount: amountText(line.amount),
      reference: line.reference ?? "",
    }));
  }
  return [{ key: 0, method: "cash", amount: amountText(total), reference: "" }];
}

function InvoiceForm({
  total,
  letter,
  pending,
  error,
  allowStockpile,
  deliverNowBlocked,
  locked,
  onConfirm,
}: DialogProps) {
  const allowDeliverNow = deliverNowBlocked === null;
  const [term, setTerm] = useState<PaymentTerm>(locked?.paymentTerm ?? "cash");
  const [payments, setPayments] = useState<PaymentDraft[]>(() => draftsOf(locked, total));
  const [deliverNow, setDeliverNow] = useState(
    locked ? locked.deliverNow : allowDeliverNow && DELIVER_NOW_DEFAULT.cash,
  );
  const [isStockpile, setIsStockpile] = useState(locked?.isStockpile ?? false);
  const [localError, setLocalError] = useState<string | null>(null);
  const nextKey = useRef(payments.length);
  const termRef = useRef<HTMLInputElement>(null);
  const submitRef = useRef<HTMLButtonElement>(null);
  const isLocked = locked !== null;
  const fieldsDisabled = pending || isLocked;

  const parsed = payments.map((line) => parseAmount(line.amount));
  const paid = parsed.reduce((sum, amount) => (amount === null || amount === "invalid" ? sum : sum.plus(amount)), toDecimal("0"));
  const difference = toDecimal(total).minus(paid);
  const hasInvalid = parsed.some((amount) => amount === "invalid");

  function changeTerm(next: PaymentTerm) {
    setTerm(next);
    if (!isStockpile) setDeliverNow(allowDeliverNow && DELIVER_NOW_DEFAULT[next]);
    setLocalError(null);
  }

  function addPayment() {
    const key = nextKey.current++;
    const left = difference.greaterThan(0) ? amountText(toMoneyString(difference)) : "";
    setPayments((current) => [...current, { key, method: "transfer", amount: left, reference: "" }]);
    requestAnimationFrame(() => document.getElementById(`invoice-payment-${key}`)?.focus());
  }

  function updatePayment(key: number, change: Partial<PaymentDraft>) {
    setPayments((current) => current.map((line) => (line.key === key ? { ...line, ...change } : line)));
  }

  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    setLocalError(null);
    // An unconfirmed submit is retried exactly as it was sent.
    if (locked !== null) {
      onConfirm(locked);
      return;
    }
    if (term === "cash") {
      if (hasInvalid) {
        setLocalError(t("account.form.errors.amount"));
        return;
      }
      if (!difference.isZero()) {
        setLocalError(t("counter.invoice.paymentsMismatch", { total: formatMoney(total) }));
        return;
      }
    }
    onConfirm({
      paymentTerm: term,
      cashPayments:
        term === "cash"
          ? payments.flatMap((line, index) => {
              const amount = parsed[index];
              return amount === null || amount === "invalid"
                ? []
                : [{ method: line.method, amount, reference: line.reference.trim() || undefined }];
            })
          : undefined,
      deliverNow: deliverNow && !isStockpile,
      isStockpile,
    });
  }

  function onKeyDown(event: React.KeyboardEvent<HTMLFormElement>) {
    const target = event.target as HTMLElement;
    // Enter confirms from anywhere, also from a radio, checkbox or select (no implicit submit there).
    if (
      event.key === "Enter" &&
      !event.altKey &&
      (target instanceof HTMLSelectElement ||
        (target instanceof HTMLInputElement && (target.type === "radio" || target.type === "checkbox")))
    ) {
      event.preventDefault();
      event.currentTarget.requestSubmit();
      return;
    }
    if (event.altKey && !event.ctrlKey && event.key.toLowerCase() === "m" && term === "cash" && !fieldsDisabled) {
      event.preventDefault();
      addPayment();
    }
  }

  const message = localError ?? error ?? (isLocked ? t("counter.invoice.uncertainLocked") : null);
  return (
    <DialogContent className="sm:max-w-xl" initialFocus={isLocked ? submitRef : termRef}>
      <form onSubmit={submit} onKeyDown={onKeyDown} className="flex flex-col gap-4" noValidate>
        <DialogHeader>
          <DialogTitle className="text-lg">{t("counter.invoice.title", { letter })}</DialogTitle>
          <DialogDescription>
            {t("counter.invoice.total")}{" "}
            <span className="text-base font-semibold text-foreground tabular-nums">{formatMoney(total)}</span>
          </DialogDescription>
        </DialogHeader>

        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1 text-sm font-medium">{t("counter.invoice.paymentTerm")}</legend>
          <div className="grid grid-cols-2 gap-2">
            {(["cash", "account"] as const).map((value) => (
              <label
                key={value}
                className="flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-2 has-checked:border-primary has-checked:bg-primary/5 has-focus-visible:ring-3 has-focus-visible:ring-ring/50"
              >
                <input
                  ref={value === term ? termRef : undefined}
                  type="radio"
                  name="payment-term"
                  value={value}
                  checked={term === value}
                  disabled={fieldsDisabled}
                  onChange={() => changeTerm(value)}
                  className="size-4 accent-primary"
                />
                <span className="font-medium">{t(`arca.paymentTerms.${value}`)}</span>
              </label>
            ))}
          </div>
          <p className="text-xs text-muted-foreground">{t("counter.invoice.termHint")}</p>
        </fieldset>

        {term === "cash" ? (
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-1 flex items-center gap-2 text-sm font-medium">
              {t("account.form.paymentsTitle")}
            </legend>
            {payments.map((line, index) => (
              <div key={line.key} className="grid grid-cols-[9rem_8rem_1fr_auto] items-start gap-2">
                <NativeSelect
                  aria-label={t("account.form.method")}
                  value={line.method}
                  disabled={fieldsDisabled}
                  onChange={(event) => updatePayment(line.key, { method: event.target.value as PaymentMethod })}
                >
                  {PAYMENT_METHODS.map((method) => (
                    <option key={method} value={method}>
                      {t(`account.methods.${method}`)}
                    </option>
                  ))}
                </NativeSelect>
                <Input
                  id={`invoice-payment-${line.key}`}
                  aria-label={t("account.form.amount")}
                  aria-invalid={parsed[index] === "invalid" ? true : undefined}
                  inputMode="decimal"
                  autoComplete="off"
                  className="text-right tabular-nums"
                  value={line.amount}
                  disabled={fieldsDisabled}
                  onChange={(event) => updatePayment(line.key, { amount: event.target.value })}
                />
                <Input
                  aria-label={t("account.form.reference")}
                  placeholder={t("account.form.reference")}
                  value={line.reference}
                  maxLength={100}
                  disabled={fieldsDisabled}
                  onChange={(event) => updatePayment(line.key, { reference: event.target.value })}
                />
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  tabIndex={-1}
                  aria-label={t("account.form.removePayment")}
                  disabled={fieldsDisabled || payments.length === 1}
                  onClick={() => setPayments((current) => current.filter((item) => item.key !== line.key))}
                >
                  <Trash2 aria-hidden="true" />
                </Button>
              </div>
            ))}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Button type="button" variant="outline" size="sm" onClick={addPayment} disabled={fieldsDisabled}>
                <Plus aria-hidden="true" />
                {t("account.form.addPayment")}
                <Kbd>Alt+M</Kbd>
              </Button>
              <p
                className={
                  difference.isZero() ? "text-sm text-muted-foreground" : "text-sm font-medium text-destructive"
                }
                aria-live="polite"
              >
                {difference.isZero()
                  ? t("counter.invoice.paymentsOk")
                  : difference.greaterThan(0)
                    ? t("counter.invoice.paymentsMissing", { amount: formatMoney(difference) })
                    : t("counter.invoice.paymentsExcess", { amount: formatMoney(difference.negated()) })}
              </p>
            </div>
          </fieldset>
        ) : null}

        <div className="flex flex-col gap-2">
          <label className="flex items-start gap-2 text-sm">
            <input
              type="checkbox"
              className="mt-0.5 size-4 accent-primary"
              checked={deliverNow && !isStockpile}
              disabled={fieldsDisabled || isStockpile || !allowDeliverNow}
              onChange={(event) => setDeliverNow(event.target.checked)}
            />
            <span>
              <span className="font-medium">{t("counter.invoice.deliverNow")}</span>
              <span className="block text-xs text-muted-foreground">
                {deliverNowBlocked ?? t("counter.invoice.deliverNowHint")}
              </span>
            </span>
          </label>
          {allowStockpile ? (
            <label className="flex items-start gap-2 text-sm">
              <input
                type="checkbox"
                className="mt-0.5 size-4 accent-primary"
                checked={isStockpile}
                disabled={fieldsDisabled}
                onChange={(event) => {
                  setIsStockpile(event.target.checked);
                  if (event.target.checked) setDeliverNow(false);
                }}
              />
              <span>
                <span className="font-medium">{t("counter.invoice.stockpile")}</span>
                <span className="block text-xs text-muted-foreground">{t("counter.invoice.stockpileHint")}</span>
              </span>
            </label>
          ) : null}
        </div>

        {message ? (
          <p role="alert" className="rounded-lg bg-destructive/10 p-3 text-sm font-medium text-destructive">
            {message}
          </p>
        ) : null}

        <DialogFooter>
          <p className="mr-auto self-center text-xs text-muted-foreground">{t("counter.invoice.keysHint")}</p>
          <Button ref={submitRef} type="submit" size="lg" disabled={pending}>
            {pending ? t("counter.invoice.submitting") : t("counter.invoice.submit")}
            <Kbd>Enter</Kbd>
          </Button>
        </DialogFooter>
      </form>
    </DialogContent>
  );
}
