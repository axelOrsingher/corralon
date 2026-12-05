"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";

import { FormField } from "@/components/form/field";
import { Kbd } from "@/components/documents/kbd";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { formatMoney, toDecimal } from "@/domain/money";
import { allocateOldestFirst, assertApplicationsWithin } from "@/domain/payments";
import { t } from "@/i18n/es";

import { applyBalance, voidReceiptAction } from "./actions";
import {
  type ApplicationDrafts,
  ApplicationsEditor,
  type OpenInvoiceOption,
  amountInputText,
  applicationError,
  applicationsToSend,
} from "./applications-editor";
import { TotalsStrip } from "./receipt-form";

/** Applies the unapplied remainder of a receipt to open invoices. */
export function ApplyBalanceForm({
  receiptId,
  available,
  invoices,
}: {
  receiptId: number;
  /** What the receipt has left unapplied (> 0). */
  available: string;
  invoices: readonly OpenInvoiceOption[];
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [drafts, setDrafts] = useState<ApplicationDrafts>({});
  const [error, setError] = useState<string | null>(null);

  const applications = applicationsToSend(invoices, drafts);
  const applied = applications.reduce((total, line) => total.plus(line.amount), toDecimal("0"));
  let overAvailable = false;
  try {
    assertApplicationsWithin(applications, available);
  } catch {
    overAvailable = true;
  }
  const hasInvalid = invoices.some((invoice) => applicationError(invoice, drafts[invoice.id]) !== null);

  function autoApply() {
    const next: ApplicationDrafts = {};
    for (const line of allocateOldestFirst(
      available,
      invoices.map((invoice) => ({ documentId: invoice.id, open: invoice.open })),
    )) {
      next[line.documentId] = amountInputText(line.amount);
    }
    setDrafts(next);
  }

  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    if (applications.length === 0) {
      setError(t("account.form.errors.nothingApplied"));
      return;
    }
    if (hasInvalid || overAvailable) {
      setError(overAvailable ? t("account.form.errors.overAvailable") : t("account.form.invalidInput"));
      return;
    }
    startTransition(async () => {
      const result = await applyBalance(receiptId, applications);
      if (result.ok) {
        toast.success(t("account.receipt.applyBalance.done"));
        setDrafts({});
        router.refresh();
      } else {
        setError(result.error);
      }
    });
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-3" noValidate>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-muted-foreground">
          {t("account.receipt.applyBalance.hint", { amount: formatMoney(available) })}
        </p>
        <Button type="button" variant="outline" onClick={autoApply} disabled={pending}>
          {t("account.form.autoApply")}
        </Button>
      </div>
      <ApplicationsEditor invoices={invoices} drafts={drafts} onChange={setDrafts} disabled={pending} />
      <TotalsStrip
        items={[
          { label: t("account.form.totals.available"), value: formatMoney(available), strong: true },
          { label: t("account.form.totals.applied"), value: formatMoney(applied.toFixed(2)) },
        ]}
        warning={overAvailable ? t("account.form.errors.overAvailable") : null}
      />
      {error ? (
        <p role="alert" className="text-sm font-medium text-destructive">
          {error}
        </p>
      ) : null}
      <div>
        <Button type="submit" disabled={pending}>
          {pending ? t("account.receipt.applyBalance.submitting") : t("account.receipt.applyBalance.submit")}
        </Button>
      </div>
    </form>
  );
}

/**
 * "Anular recibo": a button that opens a confirmation with the required reason (T21). Nothing
 * happens until the reason is typed and the dialog confirmed.
 */
export function VoidReceiptForm({ receiptId }: { receiptId: number }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);

  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    startTransition(async () => {
      const result = await voidReceiptAction(receiptId, reason);
      if (result.ok) {
        toast.success(t("account.receipt.void.done"));
        setOpen(false);
        router.refresh();
      } else {
        setError(result.error);
      }
    });
  }

  return (
    <>
      <div className="flex flex-col items-start gap-2">
        <p className="text-sm text-muted-foreground">{t("account.receipt.void.hint")}</p>
        <Button
          type="button"
          variant="outline"
          className="text-destructive"
          onClick={() => {
            setError(null);
            setOpen(true);
          }}
        >
          {t("account.receipt.void.submit")}
        </Button>
      </div>
      <Dialog open={open} onOpenChange={(next) => (next || pending ? null : setOpen(false))}>
        <DialogContent className="sm:max-w-md">
          <form onSubmit={submit} className="flex flex-col gap-3" noValidate>
            <DialogHeader>
              <DialogTitle className="text-lg">{t("account.receipt.void.confirmTitle")}</DialogTitle>
              <DialogDescription>{t("account.receipt.void.hint")}</DialogDescription>
            </DialogHeader>
            <FormField htmlFor="void-reason" label={t("account.receipt.void.reason")}>
              <Input
                id="void-reason"
                autoFocus
                value={reason}
                maxLength={500}
                placeholder={t("account.receipt.void.reasonPlaceholder")}
                aria-invalid={error ? true : undefined}
                disabled={pending}
                onChange={(event) => setReason(event.target.value)}
              />
            </FormField>
            {error ? (
              <p role="alert" className="text-sm font-medium text-destructive">
                {error}
              </p>
            ) : null}
            <DialogFooter>
              <Button type="button" variant="ghost" disabled={pending} onClick={() => setOpen(false)}>
                {t("counter.actions.cancel")} <Kbd>Esc</Kbd>
              </Button>
              <Button type="submit" variant="destructive" disabled={pending}>
                {pending ? t("account.receipt.void.submitting") : t("account.receipt.void.submit")}
                <Kbd>Enter</Kbd>
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}