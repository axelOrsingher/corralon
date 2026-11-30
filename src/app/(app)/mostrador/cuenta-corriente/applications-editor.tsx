"use client";

import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { formatIsoDate } from "@/domain/dates";
import { formatDecimal, formatMoney, toDecimal } from "@/domain/money";
import { parseAmount } from "@/domain/payments";
import { t } from "@/i18n/es";

// Moved to src/domain/payments.ts (T14 review); re-exported for the forms that import it from here.
export { parseAmount };

/** An open invoice as the forms need it (plain data from the server). */
export interface OpenInvoiceOption {
  id: number;
  label: string;
  date: string;
  ageText: string;
  total: string;
  /** What is still owed (> 0). */
  open: string;
}

/** What the user typed per invoice id. */
export type ApplicationDrafts = Record<number, string>;

/** Error text of one application input, or null. */
export function applicationError(invoice: OpenInvoiceOption, text: string | undefined): string | null {
  const amount = parseAmount(text);
  if (amount === null) return null;
  if (amount === "invalid") return t("account.form.errors.amount");
  if (toDecimal(amount).greaterThan(toDecimal(invoice.open))) {
    return t("account.form.errors.exceedsOpen", { open: formatMoney(invoice.open) });
  }
  return null;
}

/** Applications ready to send: only the invoices with a valid amount. */
export function applicationsToSend(
  invoices: readonly OpenInvoiceOption[],
  drafts: ApplicationDrafts,
): { documentId: number; amount: string }[] {
  return invoices.flatMap((invoice) => {
    const amount = parseAmount(drafts[invoice.id]);
    return amount === null || amount === "invalid" ? [] : [{ documentId: invoice.id, amount }];
  });
}

/** For an input: "1234.50" -> "1234,50". */
export function amountInputText(amount: string): string {
  return formatDecimal(amount, 2).replace(/\./g, "");
}

/** Table of open invoices with an "apply" input per invoice. */
export function ApplicationsEditor({
  invoices,
  drafts,
  onChange,
  disabled,
}: {
  invoices: readonly OpenInvoiceOption[];
  drafts: ApplicationDrafts;
  onChange: (next: ApplicationDrafts) => void;
  disabled?: boolean;
}) {
  return (
    <div className="rounded-xl ring-1 ring-foreground/10">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>{t("account.openInvoices.columns.document")}</TableHead>
            <TableHead>{t("account.openInvoices.columns.date")}</TableHead>
            <TableHead className="text-right">{t("account.openInvoices.columns.total")}</TableHead>
            <TableHead className="text-right">{t("account.openInvoices.columns.open")}</TableHead>
            <TableHead className="w-48 text-right">{t("account.form.applyAmount")}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {invoices.map((invoice) => {
            const error = applicationError(invoice, drafts[invoice.id]);
            const inputId = `apply-${invoice.id}`;
            return (
              <TableRow key={invoice.id}>
                <TableCell className="font-medium">{invoice.label}</TableCell>
                <TableCell className="tabular-nums">
                  {formatIsoDate(invoice.date)}{" "}
                  <span className="text-muted-foreground">· {invoice.ageText}</span>
                </TableCell>
                <TableCell className="text-right tabular-nums">{formatMoney(invoice.total)}</TableCell>
                <TableCell className="text-right font-medium tabular-nums">
                  {formatMoney(invoice.open)}
                </TableCell>
                <TableCell className="text-right">
                  <div className="flex items-center justify-end gap-1">
                    <Input
                      id={inputId}
                      inputMode="decimal"
                      autoComplete="off"
                      className="h-8 w-28 text-right tabular-nums"
                      aria-label={t("account.form.applyAmountFor", { document: invoice.label })}
                      aria-invalid={error ? true : undefined}
                      value={drafts[invoice.id] ?? ""}
                      disabled={disabled}
                      onChange={(event) => onChange({ ...drafts, [invoice.id]: event.target.value })}
                    />
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      disabled={disabled}
                      title={t("account.form.applyFullFor", { document: invoice.label })}
                      onClick={() => onChange({ ...drafts, [invoice.id]: amountInputText(invoice.open) })}
                    >
                      {t("account.form.applyFull")}
                    </Button>
                  </div>
                  {error ? <p className="mt-1 text-xs text-destructive">{error}</p> : null}
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </div>
  );
}
