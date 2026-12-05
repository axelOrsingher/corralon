"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import { toast } from "sonner";

import {
  creditNoteAction,
  creditNotePreviewAction,
  deleteDraftAction,
  issueDraftAction,
  retryPendingAction,
  voidDeliveryNoteAction,
  voidQuoteAction,
} from "@/app/(app)/mostrador/comprobantes/actions";
import { DOCUMENTS_BASE_PATH } from "@/app/(app)/mostrador/comprobantes/paths";
import type { ShareLinks } from "@/app/(app)/mostrador/comprobantes/share";
import { Button, buttonVariants } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { formatMoney, formatPercentage, formatQuantity, toDecimal } from "@/domain/money";
import type { VatBreakdownLine } from "@/domain/totals";
import type { DocumentStatus, DocumentType } from "@/domain/types";
import { t } from "@/i18n/es";
import { formatQuantityWithUnit } from "@/lib/units";

import { DETAIL_SHORTCUT_HELP, DETAIL_SHORTCUTS, detailCommandFor } from "./detail-shortcuts";
import { formatQuantityText, parseQuantity } from "./editor-state";
import { ShortcutsHelp } from "./shortcuts-help";
import { FiscalResult, ShareButtons } from "./fiscal-result";
import { Kbd } from "./kbd";
import type { FiscalOutcome } from "./outcomes";
import { type RequestSlot, markUncertain, slotForSubmit, stableKey } from "./request-slot";

export interface CreditableLine {
  itemId: number;
  code: string;
  description: string;
  unitCode: string;
  /** What can be credited now (on a stockpile invoice: `creditableNow`). */
  creditable: string;
  /** Delivered (net of returns): the most that can come back to stock. */
  delivered: string;
  /** Stockpile invoice (`getStockpileCreditPreview`): why the line can be credited or not. */
  stockpile?: {
    withdrawn: string;
    reserved: string;
    reasonKey: "creditable" | "partly_withdrawn" | "withdrawn" | "reserved" | "credited";
  };
}

export interface DocumentActionsProps {
  id: number;
  type: DocumentType;
  status: DocumentStatus;
  isStockpile: boolean;
  links: ShareLinks;
  /** Editor links, present only when that action is valid now. */
  editHref: string | null;
  invoiceHref: string | null;
  deliveryHref: string | null;
  creditLines: CreditableLine[];
}

type Confirm = "delete" | "void_quote" | "void_delivery" | "credit" | null;

/** The actions valid for this document's type and status; every one re-validated on the server. */
export function DocumentActions(props: DocumentActionsProps) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<Confirm>(null);
  const [reason, setReason] = useState("");
  const [outcome, setOutcome] = useState<{ outcome: FiscalOutcome; links: ShareLinks } | null>(null);
  // Kept across openings of the credit note dialog: an unconfirmed submit is retried as is.
  const [creditSlot, setCreditSlot] = useState<RequestSlot<CreditValues> | null>(null);
  const { id, type, status } = props;

  function run(task: () => Promise<{ ok: true } | { ok: false; error: string }>, done?: string, after?: () => void) {
    setError(null);
    startTransition(async () => {
      try {
        const result = await task();
        if (!result.ok) {
          setError(result.error);
          return;
        }
        setConfirm(null);
        if (done) toast.success(done);
        if (after) after();
        else router.refresh();
      } catch {
        setError(t("counter.errors.network"));
      }
    });
  }

  function retry() {
    setError(null);
    startTransition(async () => {
      try {
        const result = await retryPendingAction(id);
        if (result.ok) {
          setOutcome({ outcome: result.outcome, links: result.links });
          router.refresh();
        } else setError(result.error);
      } catch {
        setError(t("counter.errors.network"));
      }
    });
  }

  const isDraft = status === "draft";
  const fiscal = type === "invoice" || type === "credit_note";
  const [helpOpen, setHelpOpen] = useState(false);

  // Shortcuts of the detail (T21): F4 facturar, F8 remito, Alt+N nota de crédito, F1 / ? help.
  // Not while a dialog is open (the dialog owns the keyboard then).
  const keyState = useRef({ props, confirm, helpOpen, pending });
  useEffect(() => {
    keyState.current = { props, confirm, helpOpen, pending };
  });
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      const { props: current, confirm: open, helpOpen: helpShown, pending: busy } = keyState.current;
      if (open !== null || helpShown || busy) return;
      const target = event.target as HTMLElement | null;
      const typing = target !== null && target.closest("input, textarea, select") !== null;
      const command = detailCommandFor(event, typing);
      if (command === null) return;
      if (command === "help") {
        event.preventDefault();
        setHelpOpen(true);
      } else if (command === "invoice" && current.invoiceHref) {
        event.preventDefault();
        router.push(current.invoiceHref);
      } else if (command === "delivery_note" && current.deliveryHref) {
        event.preventDefault();
        router.push(current.deliveryHref);
      } else if (command === "credit_note" && current.creditLines.length > 0) {
        event.preventDefault();
        setConfirm("credit");
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [router]);

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        {props.editHref ? (
          <Link href={props.editHref} className={buttonVariants({ size: "lg" })} autoFocus>
            {t("documents.actions.editDraft")}
          </Link>
        ) : null}
        {isDraft && (type === "quote" || type === "delivery_note") ? (
          <Button
            size="lg"
            variant={props.editHref ? "outline" : "default"}
            disabled={pending}
            onClick={() =>
              run(async () => {
                const result = await issueDraftAction(id);
                if (result.ok && result.stockWarnings.length > 0) toast.warning(result.stockWarnings.join(" "));
                return result;
              }, t("documents.done.issued"))
            }
          >
            {t(type === "quote" ? "documents.actions.issueQuote" : "documents.actions.issueDeliveryNote")}
          </Button>
        ) : null}
        {status === "pending_cae" ? (
          <Button size="lg" disabled={pending} onClick={retry} autoFocus>
            {pending ? t("counter.result.retrying") : t("counter.result.retry")}
          </Button>
        ) : null}
        {props.invoiceHref ? (
          <Link
            href={props.invoiceHref}
            className={buttonVariants({ size: "lg" })}
            autoFocus
            aria-keyshortcuts={DETAIL_SHORTCUTS.invoice}
          >
            {t("documents.actions.toInvoice")}
            <Kbd>{DETAIL_SHORTCUTS.invoice}</Kbd>
          </Link>
        ) : null}
        {props.deliveryHref ? (
          <Link
            href={props.deliveryHref}
            className={buttonVariants({ size: "lg", variant: "secondary" })}
            aria-keyshortcuts={DETAIL_SHORTCUTS.delivery_note}
          >
            {t("documents.actions.toDeliveryNote")}
            <Kbd>{DETAIL_SHORTCUTS.delivery_note}</Kbd>
          </Link>
        ) : null}
        {props.creditLines.length > 0 ? (
          <Button
            size="lg"
            variant="outline"
            disabled={pending}
            onClick={() => setConfirm("credit")}
            aria-keyshortcuts={DETAIL_SHORTCUTS.credit_note}
          >
            {t("documents.actions.creditNote")}
            <Kbd>{DETAIL_SHORTCUTS.credit_note}</Kbd>
          </Button>
        ) : null}
        {!isDraft && status !== "voided" && (!fiscal || status === "authorized") ? <ShareButtons links={props.links} /> : null}
        {isDraft && !fiscal ? <ShareButtons links={props.links} /> : null}
        {type === "quote" && status !== "voided" ? (
          <Button size="lg" variant="ghost" disabled={pending} onClick={() => setConfirm("void_quote")}>
            {t("documents.actions.voidQuote")}
          </Button>
        ) : null}
        {type === "delivery_note" && status === "issued" && !props.isStockpile ? (
          <Button size="lg" variant="ghost" disabled={pending} onClick={() => setConfirm("void_delivery")}>
            {t("documents.actions.voidDeliveryNote")}
          </Button>
        ) : null}
        {isDraft ? (
          <Button size="lg" variant="ghost" disabled={pending} onClick={() => setConfirm("delete")}>
            {t("documents.actions.deleteDraft")}
          </Button>
        ) : null}
        <Button variant="ghost" size="lg" onClick={() => setHelpOpen(true)} aria-keyshortcuts="F1">
          {t("counter.help.button")}
          <Kbd>F1</Kbd>
        </Button>
      </div>
      <ShortcutsHelp open={helpOpen} onClose={() => setHelpOpen(false)} shortcuts={DETAIL_SHORTCUT_HELP} />
      {type === "delivery_note" && status === "issued" && props.isStockpile ? (
        <p className="text-sm text-muted-foreground">{t("documents.stockpileDeliveryHint")}</p>
      ) : null}
      {error ? (
        <p role="alert" className="rounded-lg bg-destructive/10 p-3 text-sm font-medium text-destructive">
          {error}
        </p>
      ) : null}
      {outcome ? <FiscalResult outcome={outcome.outcome} links={outcome.links} /> : null}

      <ConfirmDialog
        open={confirm === "delete"}
        title={t("documents.confirm.deleteTitle")}
        body={t("documents.confirm.deleteBody")}
        submit={t("documents.actions.deleteDraft")}
        pending={pending}
        error={error}
        onClose={() => setConfirm(null)}
        onSubmit={() =>
          run(() => deleteDraftAction(id), t("documents.done.deleted"), () => router.push(DOCUMENTS_BASE_PATH))
        }
      />
      <ConfirmDialog
        open={confirm === "void_quote"}
        title={t("documents.confirm.voidQuoteTitle")}
        body={t("documents.confirm.voidQuoteBody")}
        submit={t("documents.actions.voidQuote")}
        pending={pending}
        error={error}
        onClose={() => setConfirm(null)}
        onSubmit={() => run(() => voidQuoteAction(id, reason), t("documents.done.voided"))}
      >
        <label htmlFor="void-quote-reason" className="text-sm font-medium">
          {t("documents.confirm.reason")}
        </label>
        <Input
          id="void-quote-reason"
          autoFocus
          required
          value={reason}
          maxLength={500}
          placeholder={t("documents.confirm.reasonPlaceholder")}
          onChange={(event) => setReason(event.target.value)}
        />
      </ConfirmDialog>
      <ConfirmDialog
        open={confirm === "void_delivery"}
        title={t("documents.confirm.voidDeliveryTitle")}
        body={t("documents.confirm.voidDeliveryBody")}
        submit={t("documents.actions.voidDeliveryNote")}
        pending={pending}
        error={error}
        onClose={() => setConfirm(null)}
        onSubmit={() => run(() => voidDeliveryNoteAction(id, reason), t("documents.done.voided"))}
      >
        <label htmlFor="void-reason" className="text-sm font-medium">
          {t("documents.confirm.reason")}
        </label>
        <Input
          id="void-reason"
          autoFocus
          value={reason}
          maxLength={500}
          placeholder={t("documents.confirm.reasonPlaceholder")}
          onChange={(event) => setReason(event.target.value)}
        />
      </ConfirmDialog>
      {props.creditLines.length > 0 ? (
        <CreditNoteDialog
          open={confirm === "credit"}
          invoiceId={id}
          isStockpile={props.isStockpile}
          slot={creditSlot}
          onSlot={setCreditSlot}
          lines={props.creditLines}
          onClose={() => setConfirm(null)}
          onDone={(result) => {
            setConfirm(null);
            setOutcome(result);
            if (result.reused) toast.info(t("counter.result.reusedCredit"));
            for (const warning of result.warnings) toast.warning(warning);
            router.refresh();
          }}
        />
      ) : null}
    </div>
  );
}

function ConfirmDialog({
  open,
  title,
  body,
  submit,
  pending,
  error,
  onClose,
  onSubmit,
  children,
}: {
  open: boolean;
  title: string;
  body: string;
  submit: string;
  pending: boolean;
  error: string | null;
  onClose: () => void;
  onSubmit: () => void;
  children?: React.ReactNode;
}) {
  return (
    <Dialog open={open} onOpenChange={(next) => (next || pending ? null : onClose())}>
      <DialogContent className="sm:max-w-md">
        <form
          className="flex flex-col gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            onSubmit();
          }}
        >
          <DialogHeader>
            <DialogTitle className="text-lg">{title}</DialogTitle>
            <DialogDescription>{body}</DialogDescription>
          </DialogHeader>
          {children}
          {error ? (
            <p role="alert" className="text-sm font-medium text-destructive">
              {error}
            </p>
          ) : null}
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose} disabled={pending}>
              {t("counter.actions.cancel")} <Kbd>Esc</Kbd>
            </Button>
            <Button type="submit" variant="destructive" disabled={pending} autoFocus={children === undefined}>
              {submit} <Kbd>Enter</Kbd>
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** What the credit note dialog submits (kept locked after an unconfirmed submit). */
interface CreditValues {
  quantities: Record<number, string>;
  returnsGoods: boolean;
  reason: string;
}

/**
 * "Nota de crédito": total or partial per item (at most what can still be credited), optionally
 * returning the goods to stock (only what was delivered can come back), with a reason. On a
 * stockpile invoice the lines are what the customer has not withdrawn (`getStockpileCreditPreview`)
 * and goods never come back through it. The amounts shown are the server's for the selection.
 */
function CreditNoteDialog({
  open,
  invoiceId,
  isStockpile,
  slot,
  onSlot,
  lines,
  onClose,
  onDone,
}: {
  open: boolean;
  invoiceId: number;
  isStockpile: boolean;
  slot: RequestSlot<CreditValues> | null;
  onSlot: (slot: RequestSlot<CreditValues> | null) => void;
  lines: CreditableLine[];
  onClose: () => void;
  onDone: (result: { outcome: FiscalOutcome; links: ShareLinks; reused: boolean; warnings: string[] }) => void;
}) {
  const [pending, setPending] = useState(false);
  return (
    <Dialog open={open} onOpenChange={(next) => (next || pending ? null : onClose())}>
      {open ? (
        <CreditNoteForm
          invoiceId={invoiceId}
          isStockpile={isStockpile}
          slot={slot}
          onSlot={onSlot}
          lines={lines}
          onPending={setPending}
          onDone={onDone}
        />
      ) : null}
    </Dialog>
  );
}

function fullQuantities(lines: readonly CreditableLine[]): Record<number, string> {
  return Object.fromEntries(
    lines.map((line) => [
      line.itemId,
      toDecimal(line.creditable).greaterThan(0) ? formatQuantityText(toDecimal(line.creditable)) : "",
    ]),
  );
}

const PREVIEW_DELAY_MS = 250;

function CreditNoteForm({
  invoiceId,
  isStockpile,
  slot: currentSlot,
  onSlot,
  lines,
  onPending,
  onDone,
}: {
  invoiceId: number;
  isStockpile: boolean;
  slot: RequestSlot<CreditValues> | null;
  onSlot: (slot: RequestSlot<CreditValues> | null) => void;
  lines: CreditableLine[];
  onPending: (pending: boolean) => void;
  onDone: (result: { outcome: FiscalOutcome; links: ShareLinks; reused: boolean; warnings: string[] }) => void;
}) {
  // An unconfirmed earlier submit of this invoice reopens with its values, locked.
  const locked = currentSlot?.uncertain ?? null;
  const [quantities, setQuantities] = useState<Record<number, string>>(() => locked?.quantities ?? fullQuantities(lines));
  const [returnsGoods, setReturnsGoods] = useState(locked?.returnsGoods ?? false);
  const [reason, setReason] = useState(locked?.reason ?? "");
  const [error, setError] = useState<string | null>(locked ? t("counter.errors.networkCredit") : null);
  const [pending, setPending] = useState(false);
  /** The server's answer for one selection (key); shown only while it is the current one. */
  const [fetched, setFetched] = useState<{ key: string; preview: PreviewState } | null>(null);
  const previewSeq = useRef(0);
  const isLocked = locked !== null;

  const parsed = lines.map((line) => {
    const text = quantities[line.itemId] ?? "";
    if (text.trim() === "" || text.trim() === "0") return { line, quantity: null, invalid: false, overReturn: false };
    const value = parseQuantity(text);
    const invalid = !value.ok || toDecimal(value.value).greaterThan(toDecimal(line.creditable));
    const overReturn =
      value.ok && returnsGoods && !isStockpile && toDecimal(value.value).greaterThan(toDecimal(line.delivered));
    return { line, quantity: value.ok ? value.value : null, invalid, overReturn };
  });
  const selected = parsed.filter((entry) => entry.quantity !== null && !entry.invalid);
  const anyInvalid = parsed.some((entry) => entry.invalid);
  const creditableLines = parsed.filter((entry) => toDecimal(entry.line.creditable).greaterThan(0));
  const whole =
    creditableLines.length > 0 &&
    creditableLines.every(
      (entry) => entry.quantity !== null && toDecimal(entry.quantity).equals(toDecimal(entry.line.creditable)),
    ) &&
    parsed.every((entry) => entry.quantity === null || toDecimal(entry.line.creditable).greaterThan(0));
  const selection = whole
    ? undefined
    : selected.map((entry) => ({ originItemId: entry.line.itemId, quantity: entry.quantity! }));
  const selectionKey = stableKey(selection ?? "whole");

  const canPreview = !anyInvalid && selected.length > 0;
  const preview: PreviewState = !canPreview
    ? { state: "none" }
    : fetched !== null && fetched.key === selectionKey
      ? fetched.preview
      : { state: "loading" };

  // The amounts come from the server for exactly what will be sent.
  useEffect(() => {
    if (!canPreview) return;
    const seq = ++previewSeq.current;
    const key = selectionKey;
    const timer = setTimeout(() => {
      creditNotePreviewAction({ invoiceId, selection })
        .then((result) => {
          if (seq !== previewSeq.current) return;
          setFetched({
            key,
            preview: result.ok
              ? { state: "ready", netAmount: result.netAmount, vatBreakdown: result.vatBreakdown, total: result.total }
              : { state: "error", message: result.error },
          });
        })
        .catch(() => {
          if (seq === previewSeq.current) setFetched({ key, preview: { state: "error", message: t("counter.errors.network") } });
        });
    }, PREVIEW_DELAY_MS);
    return () => clearTimeout(timer);
    // selection is represented by selectionKey.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [invoiceId, selectionKey, canPreview]);

  function setAll(full: boolean) {
    setQuantities(full ? fullQuantities(lines) : Object.fromEntries(lines.map((line) => [line.itemId, ""])));
  }

  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    setError(null);
    if (anyInvalid) {
      setError(t("documents.creditNote.invalidQuantity"));
      return;
    }
    if (selected.length === 0) {
      setError(t("documents.creditNote.nothingSelected"));
      return;
    }
    if (reason.trim() === "") {
      setError(t("documents.creditNote.reasonRequired"));
      return;
    }
    const values: CreditValues = { quantities, returnsGoods: returnsGoods && !isStockpile, reason };
    const slot = slotForSubmit<CreditValues>(
      currentSlot,
      stableKey({ invoiceId, selection: selection ?? "whole" }),
      stableKey({ returnsGoods: values.returnsGoods, reason: reason.trim() }),
    );
    onSlot(slot);
    setPending(true);
    onPending(true);
    void (async () => {
      try {
        const result = await creditNoteAction({
          invoiceId,
          selection,
          returnsGoods: values.returnsGoods,
          reason,
          clientRequestId: slot.id,
        });
        if (result.ok) {
          // Confirmed: the next submit is a new request.
          onSlot(null);
          onDone({ outcome: result.outcome, links: result.links, reused: result.reused, warnings: result.warnings });
        } else {
          // Nothing was written: unlocked, same id for the same selection.
          onSlot({ ...slot, uncertain: null });
          setError(result.error);
        }
      } catch {
        onSlot(markUncertain(slot, values));
        setError(t("counter.errors.networkCredit"));
      } finally {
        setPending(false);
        onPending(false);
      }
    })();
  }

  const disabled = pending || isLocked;
  return (
    <DialogContent className="sm:max-w-2xl">
      <form className="flex flex-col gap-4" onSubmit={submit} noValidate>
        <DialogHeader>
          <DialogTitle className="text-lg">{t("documents.creditNote.title")}</DialogTitle>
          <DialogDescription>
            {isStockpile ? t("documents.creditNote.stockpileHint") : t("documents.creditNote.hint")}
          </DialogDescription>
        </DialogHeader>
        <div className="flex gap-2">
          <Button type="button" variant="outline" size="sm" onClick={() => setAll(true)} disabled={disabled}>
            {t("documents.creditNote.all")}
          </Button>
          <Button type="button" variant="ghost" size="sm" onClick={() => setAll(false)} disabled={disabled}>
            {t("documents.creditNote.none")}
          </Button>
        </div>
        <div className="max-h-80 overflow-y-auto rounded-lg ring-1 ring-foreground/10">
          <table className="w-full text-sm">
            <thead className="bg-muted/40 text-xs text-muted-foreground">
              <tr className="[&>th]:px-2 [&>th]:py-1.5 [&>th]:font-medium">
                <th className="text-left">{t("counter.lines.columns.description")}</th>
                <th className="text-right">{t("documents.creditNote.creditable")}</th>
                {isStockpile ? (
                  <>
                    <th className="text-right">{t("documents.creditNote.withdrawn")}</th>
                    <th className="text-right">{t("documents.creditNote.reserved")}</th>
                  </>
                ) : (
                  <th className="text-right">{t("documents.creditNote.delivered")}</th>
                )}
                <th className="w-28 text-right">{t("documents.creditNote.quantity")}</th>
              </tr>
            </thead>
            <tbody>
              {parsed.map((entry, index) => {
                const canCredit = toDecimal(entry.line.creditable).greaterThan(0);
                return (
                  <tr key={entry.line.itemId} className="border-t align-top">
                    <td className="px-2 py-1.5">
                      <span className="font-mono text-xs">{entry.line.code}</span>{" "}
                      <span className="break-words">{entry.line.description}</span>
                      {entry.line.stockpile ? (
                        <p className="text-xs text-muted-foreground">
                          {t(`stockpiles.credit.reasons.${entry.line.stockpile.reasonKey}`)}
                        </p>
                      ) : null}
                      {entry.overReturn ? (
                        <p className="text-xs font-medium text-destructive">{t("documents.creditNote.overReturn")}</p>
                      ) : null}
                    </td>
                    <td className="px-2 py-1.5 text-right tabular-nums">
                      {formatQuantityWithUnit(entry.line.creditable, entry.line.unitCode)}
                    </td>
                    {entry.line.stockpile ? (
                      <>
                        <td className="px-2 py-1.5 text-right tabular-nums">{formatQuantity(entry.line.stockpile.withdrawn)}</td>
                        <td className="px-2 py-1.5 text-right tabular-nums">{formatQuantity(entry.line.stockpile.reserved)}</td>
                      </>
                    ) : (
                      <td className="px-2 py-1.5 text-right tabular-nums">{formatQuantity(entry.line.delivered)}</td>
                    )}
                    <td className="px-2 py-1">
                      <Input
                        aria-label={t("documents.creditNote.quantityFor", { description: entry.line.description })}
                        aria-invalid={entry.invalid ? true : undefined}
                        inputMode="decimal"
                        autoComplete="off"
                        autoFocus={index === 0}
                        disabled={disabled || !canCredit}
                        className="h-8 text-right tabular-nums"
                        value={quantities[entry.line.itemId] ?? ""}
                        onChange={(event) =>
                          setQuantities((current) => ({ ...current, [entry.line.itemId]: event.target.value }))
                        }
                      />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {isStockpile ? (
          <p className="text-xs text-muted-foreground">{t("documents.creditNote.stockpileNoReturn")}</p>
        ) : (
          <label className="flex items-start gap-2 text-sm">
            <input
              type="checkbox"
              className="mt-0.5 size-4 accent-primary"
              checked={returnsGoods}
              disabled={disabled}
              onChange={(event) => setReturnsGoods(event.target.checked)}
            />
            <span>
              <span className="font-medium">{t("documents.creditNote.returnsGoods")}</span>
              <span className="block text-xs text-muted-foreground">{t("documents.creditNote.returnsGoodsHint")}</span>
            </span>
          </label>
        )}
        <div className="flex flex-col gap-1">
          <label htmlFor="credit-reason" className="text-sm font-medium">
            {t("documents.creditNote.reason")}
          </label>
          <Input
            id="credit-reason"
            value={reason}
            maxLength={1000}
            disabled={disabled}
            placeholder={t("documents.creditNote.reasonPlaceholder")}
            onChange={(event) => setReason(event.target.value)}
          />
        </div>
        <CreditPreview preview={preview} />
        {error ? (
          <p role="alert" className="rounded-lg bg-destructive/10 p-3 text-sm font-medium text-destructive">
            {error}
          </p>
        ) : null}
        <DialogFooter>
          <p className="mr-auto self-center text-xs text-muted-foreground">
            {whole
              ? isStockpile
                ? t("documents.creditNote.stockpileWhole")
                : t("documents.creditNote.whole")
              : t("documents.creditNote.partial")}
          </p>
          <Button type="submit" size="lg" disabled={pending}>
            {pending ? t("counter.invoice.submitting") : t("documents.creditNote.submit")}
            <Kbd>Enter</Kbd>
          </Button>
        </DialogFooter>
      </form>
    </DialogContent>
  );
}

type PreviewState =
  | { state: "none" }
  | { state: "loading" }
  | { state: "ready"; netAmount: string; vatBreakdown: VatBreakdownLine[]; total: string }
  | { state: "error"; message: string };

function CreditPreview({ preview }: { preview: PreviewState }) {
  return (
    <section aria-live="polite" className="rounded-lg bg-muted/40 p-3 text-sm">
      <h3 className="mb-1 font-medium">{t("documents.creditNote.preview.title")}</h3>
      {preview.state === "none" ? (
        <p className="text-muted-foreground">{t("documents.creditNote.preview.none")}</p>
      ) : preview.state === "loading" ? (
        <p className="text-muted-foreground">{t("documents.creditNote.preview.loading")}</p>
      ) : preview.state === "error" ? (
        <p className="font-medium text-destructive">{preview.message}</p>
      ) : (
        <dl className="grid grid-cols-[1fr_auto] gap-x-6 gap-y-0.5">
          <dt className="text-muted-foreground">{t("documents.creditNote.preview.net")}</dt>
          <dd className="text-right tabular-nums">{formatMoney(preview.netAmount)}</dd>
          {preview.vatBreakdown.map((line) => (
            <div key={line.vatRate} className="contents">
              <dt className="text-muted-foreground">
                {t("documents.creditNote.preview.vat", { rate: formatPercentage(line.vatRate) })}
              </dt>
              <dd className="text-right tabular-nums">{formatMoney(line.vatAmount)}</dd>
            </div>
          ))}
          <dt className="font-semibold">{t("documents.creditNote.preview.total")}</dt>
          <dd className="text-right font-semibold tabular-nums">{formatMoney(preview.total)}</dd>
        </dl>
      )}
    </section>
  );
}