"use client";

import { CircleHelp, Eraser } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import { toast } from "sonner";

import {
  type DeliveryNoteResultView,
  type EditorSource,
  type InvoiceResultView,
  type SavedQuote,
  customerAction,
  deliveryNoteAction,
  invoiceAction,
  priceArticlesAction,
  saveQuoteAction,
} from "@/app/(app)/mostrador/nuevo/actions";
import { deleteDraftAction } from "@/app/(app)/mostrador/comprobantes/actions";
import { EDITOR_PATH, editorPath } from "@/app/(app)/mostrador/comprobantes/paths";
import { Button, buttonVariants } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import type { DocumentType } from "@/domain/types";
import { t } from "@/i18n/es";
import type { CounterCustomer } from "@/server/services/counter";

import { cartContextKey, hasUnsavedWork, parseStoredCart, serializeCart } from "./cart-storage";
import { CustomerPicker } from "./customer-picker";
import {
  EDITOR_SHORTCUTS,
  type EditorAction,
  type EditorArticle,
  type EditorCommand,
  type EditorLine,
  type EditorState,
  MAX_EDITOR_LINES,
  canAddArticle,
  conventionFor,
  editorCommandFor,
  editorReducer,
  editorTotals,
  initialEditorState,
  itemsToSend,
  selectionToSend,
} from "./editor-state";
import { FiscalResult, ShareButtons } from "./fiscal-result";
import { InvoiceDialog, type InvoiceDialogValues } from "./invoice-dialog";
import { ItemEntry, type ItemEntryHandle } from "./item-entry";
import { Kbd } from "./kbd";
import { LinesTable, rowElementId } from "./lines-table";
import { editorScreen } from "./origin-lines";
import { type RequestSlot, lockedValuesFor, markUncertain, slotForSubmit, stableKey } from "./request-slot";
import { ShortcutsHelp } from "./shortcuts-help";
import { TotalsPanel } from "./totals-panel";

export type EditorTarget = "invoice" | "delivery_note";

export interface EditorInitial {
  customer: CounterCustomer;
  mode: "free" | "origin";
  /** Editing a draft quote (`?borrador=`). */
  draftId: number | null;
  /** Converting a document (`?desde=`): only quantities can be lowered and lines removed. */
  origin: {
    id: number;
    type: DocumentType;
    label: string;
    href: string;
    target: EditorTarget;
    /** Lines of the origin with nothing left for the target (not shown). */
    skippedLines: number;
    isStockpile: boolean;
  } | null;
  lines: Omit<EditorLine, "key">[];
  notes: string;
  focus: "customer" | "article" | "lines";
}

type Result =
  | { kind: "quote"; quote: SavedQuote }
  | { kind: "invoice"; result: InvoiceResultView }
  | { kind: "delivery_note"; result: DeliveryNoteResultView };

/** The goods of this cart already left the yard with this delivery note (its invoice was rejected). */
type DeliveredMark = { label: string } | null;

const UNDO_DISCARD_MS = 8000;

function readStorage(key: string): string | null {
  try {
    return window.sessionStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStorage(key: string, value: string | null): void {
  try {
    if (value === null) window.sessionStorage.removeItem(key);
    else window.sessionStorage.setItem(key, value);
  } catch {
    // Private mode or storage full: the cart just is not kept across a reload.
  }
}

/**
 * "Nuevo comprobante": keyboard-first document editor of the counter. The wrapper remounts the
 * editor for "nuevo comprobante" so every state starts clean.
 */
export function DocumentEditor({ initial, hasQuery }: { initial: EditorInitial; hasQuery: boolean }) {
  const router = useRouter();
  const [generation, setGeneration] = useState(0);
  const onNew = useCallback(() => {
    if (hasQuery) router.push(EDITOR_PATH);
    else {
      window.history.replaceState(null, "", EDITOR_PATH);
      setGeneration((value) => value + 1);
    }
  }, [hasQuery, router]);
  return <EditorBody key={generation} initial={initial} onNew={onNew} restore={generation === 0} />;
}

function EditorBody({ initial, onNew, restore }: { initial: EditorInitial; onNew: () => void; restore: boolean }) {
  const [customer, setCustomer] = useState(initial.customer);
  const [state, rawDispatch] = useReducer(
    editorReducer,
    { mode: initial.mode, convention: conventionFor(initial.customer.invoiceLetter), lines: initial.lines },
    initialEditorState,
  );
  // The latest cart, updated synchronously on every change: a command that first commits the
  // pending entry line reads the cart right after, before React re-renders.
  const stateRef = useRef<EditorState>(state);
  const dispatch = useCallback((action: EditorAction) => {
    stateRef.current = editorReducer(stateRef.current, action);
    rawDispatch(action);
  }, []);
  useEffect(() => {
    stateRef.current = state;
  }, [state]);
  const [draftId, setDraftId] = useState(initial.draftId);
  const [notes, setNotes] = useState(initial.notes);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [message, setMessage] = useState<string | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const [invoiceOpen, setInvoiceOpen] = useState(false);
  const [invoiceError, setInvoiceError] = useState<string | null>(null);
  const [invoiceLocked, setInvoiceLocked] = useState<InvoiceDialogValues | null>(null);
  const [deliveryOpen, setDeliveryOpen] = useState(false);
  const [deliveryError, setDeliveryError] = useState<string | null>(null);
  const [helpOpen, setHelpOpen] = useState(false);
  const [deleteDraftOpen, setDeleteDraftOpen] = useState(false);
  const [deleteDraftError, setDeleteDraftError] = useState<string | null>(null);
  const [delivered, setDelivered] = useState<DeliveredMark>(null);
  const invoiceSlot = useRef<RequestSlot<InvoiceDialogValues> | null>(null);
  const deliverySlot = useRef<RequestSlot<true> | null>(null);

  const customerRef = useRef<HTMLInputElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const notesRef = useRef<HTMLTextAreaElement>(null);
  const entryRef = useRef<ItemEntryHandle | null>(null);

  const totals = editorTotals(state);
  const origin = initial.origin;
  const isOrigin = state.mode === "origin";
  const canInvoice = !isOrigin || origin?.target === "invoice";
  const canDeliver = !isOrigin || origin?.target === "delivery_note";
  const canQuote = !isOrigin;
  const dialogOpen = invoiceOpen || deliveryOpen || helpOpen || deleteDraftOpen;
  const storageKey = cartContextKey({ originId: origin?.id ?? null, draftId });
  const unsaved = hasUnsavedWork(state, notes);

  const focusSearch = useCallback(() => {
    requestAnimationFrame(() => searchRef.current?.focus());
  }, []);

  // Initial focus: the customer (default), the articles (customer given) or the first line.
  useEffect(() => {
    if (initial.focus === "customer") customerRef.current?.focus();
    else if (initial.focus === "article") searchRef.current?.focus();
    else {
      const first = state.lines[0];
      if (first) document.getElementById(rowElementId(first.key))?.focus();
    }
    // Only on mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** A restored cart gets today's customer data, prices and stock (typed prices stay). */
  async function refreshRestored(customerId: number, restored: EditorState) {
    try {
      const fresh = await customerAction(customerId);
      if (!fresh.ok) return;
      setCustomer(fresh.customer);
      const ids = restored.lines.map((line) => line.article.id);
      if (ids.length === 0) return;
      const priced = await priceArticlesAction(customerId, ids);
      if (priced.ok) {
        dispatch({ type: "reprice", convention: conventionFor(fresh.customer.invoiceLetter), articles: priced.articles });
      }
    } catch {
      // Offline: the restored cart keeps its prices; the server recomputes them anyway.
    }
  }

  /** Brings back the cart a reload interrupted (sessionStorage of this tab), once, on mount. */
  const restoreAttempted = useRef(false);
  function restoreFromStorage() {
    if (restoreAttempted.current) return;
    restoreAttempted.current = true;
    if (!restore) return;
    const stored = parseStoredCart(readStorage(storageKey), Date.now(), initial.mode);
    if (stored === null) return;
    let next = stored.state;
    if (initial.mode === "origin") {
      // Only lines that are still in the conversion, bounded by what is left now.
      const current = new Map(initial.lines.map((line) => [line.origin?.itemId, line]));
      next = {
        ...next,
        lines: next.lines.flatMap((line) => {
          const fresh = current.get(line.origin?.itemId);
          return fresh?.origin ? [{ ...line, origin: fresh.origin, article: fresh.article }] : [];
        }),
      };
      if (next.lines.length === 0) return;
    }
    dispatch({ type: "replace", state: next });
    setNotes(stored.notes);
    setDelivered(stored.delivered ?? null);
    if (initial.mode === "free") {
      setCustomer(stored.customer);
      setDraftId(stored.draftId);
      void refreshRestored(stored.customer.id, next);
    }
    toast.info(t("counter.restored"));
  }
  const restoreRef = useRef(restoreFromStorage);
  useEffect(() => {
    const frame = requestAnimationFrame(() => restoreRef.current());
    return () => cancelAnimationFrame(frame);
  }, []);

  // Keep a copy of the unsaved cart; drop it once there is a result or nothing to lose.
  const lastStorageKey = useRef(storageKey);
  useEffect(() => {
    // Nothing is written (or deleted) before the stored cart had its chance to come back.
    if (!restoreAttempted.current) return;
    if (lastStorageKey.current !== storageKey) {
      writeStorage(lastStorageKey.current, null);
      lastStorageKey.current = storageKey;
    }
    if (result !== null || !unsaved) {
      writeStorage(storageKey, null);
      return;
    }
    writeStorage(storageKey, serializeCart({ customer, draftId, notes, state, delivered }, Date.now()));
  }, [storageKey, result, unsaved, customer, draftId, notes, state, delivered]);

  // Leaving the page with an unsaved cart asks first (native dialog of the browser).
  useEffect(() => {
    if (result !== null || !unsaved) return;
    function onBeforeUnload(event: BeforeUnloadEvent) {
      event.preventDefault();
      // Older browsers need returnValue set.
      event.returnValue = "";
    }
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [result, unsaved]);

  function startBusy(): boolean {
    if (busyRef.current) return false;
    busyRef.current = true;
    setBusy(true);
    return true;
  }

  function endBusy() {
    busyRef.current = false;
    setBusy(false);
  }

  /** Stops an action when a line is invalid or there are none, and shows where. */
  function checkLines(current: EditorState): boolean {
    if (current.lines.length === 0) {
      setMessage(t("counter.errors.noLines"));
      focusSearch();
      return false;
    }
    const index = editorTotals(current).views.findIndex((view) => view.issues.length > 0);
    if (index >= 0) {
      setMessage(t("counter.errors.invalidLine", { line: index + 1 }));
      const line = current.lines[index];
      if (line) document.getElementById(rowElementId(line.key))?.focus();
      return false;
    }
    return true;
  }

  /**
   * The cart a command works on: first whatever is pending in the entry line (an article with
   * its quantity typed is added; something that cannot be added stops the command and says
   * where), then the lines are checked. Null when the command must stop.
   */
  async function prepareCart(): Promise<EditorState | null> {
    if (!isOrigin && entryRef.current !== null) {
      const flushed = await entryRef.current.flush();
      if (!flushed.ok) {
        if (flushed.message) setMessage(flushed.message);
        return null;
      }
    }
    const current = stateRef.current;
    return checkLines(current) ? current : null;
  }

  function sourceOf(current: EditorState): EditorSource | null {
    if (isOrigin && origin) {
      const selection = selectionToSend(current);
      return selection === null ? null : { kind: "origin", originId: origin.id, selection };
    }
    const items = itemsToSend(current);
    if (items === null) return null;
    return draftId === null
      ? { kind: "items", customerId: customer.id, items }
      : { kind: "draft", draftId, customerId: customer.id, items };
  }

  /** What identifies the cart for `clientRequestId` (request-slot.ts). */
  function cartKeyOf(current: EditorState): string {
    return stableKey({ source: sourceOf(current), notes: notes.trim(), customerId: customer.id });
  }

  async function saveQuote(issue: boolean) {
    if (!canQuote || busyRef.current) return;
    const current = await prepareCart();
    if (current === null) return;
    const items = itemsToSend(current);
    if (items === null || !startBusy()) return;
    setMessage(null);
    try {
      const response = await saveQuoteAction({
        draftId: draftId ?? undefined,
        customerId: customer.id,
        items,
        notes,
        issue,
      });
      if (!response.ok) {
        setMessage(response.error);
        return;
      }
      for (const warning of response.quote.warnings) toast.warning(warning);
      if (issue) {
        setResult({ kind: "quote", quote: response.quote });
      } else {
        setDraftId(response.quote.id);
        window.history.replaceState(null, "", editorPath({ draftId: response.quote.id }));
        toast.success(t("counter.draftSaved"));
        focusSearch();
      }
    } catch {
      setMessage(t("counter.errors.network"));
    } finally {
      endBusy();
    }
  }

  async function openInvoice() {
    if (!canInvoice || busyRef.current) return;
    const current = await prepareCart();
    if (current === null) return;
    setMessage(null);
    setInvoiceError(null);
    // Same cart as a submit whose answer never arrived: reopen with its values, locked.
    setInvoiceLocked(lockedValuesFor(invoiceSlot.current, cartKeyOf(current)));
    setInvoiceOpen(true);
  }

  async function confirmInvoice(values: InvoiceDialogValues) {
    const current = stateRef.current;
    const from = sourceOf(current);
    if (from === null || !startBusy()) {
      if (from === null) setInvoiceError(t("counter.errors.invalidInput"));
      return;
    }
    // Goods that already left this cart are never delivered again from here.
    const sent: InvoiceDialogValues = delivered ? { ...values, deliverNow: false } : values;
    const slot = slotForSubmit(invoiceSlot.current, cartKeyOf(current), stableKey(sent));
    invoiceSlot.current = slot;
    setInvoiceError(null);
    try {
      const response = await invoiceAction({
        source: from,
        paymentTerm: sent.paymentTerm,
        cashPayments: sent.cashPayments,
        deliverNow: sent.deliverNow,
        isStockpile: sent.isStockpile,
        notes,
        clientRequestId: slot.id,
      });
      if (!response.ok) {
        // Nothing was written: unlock the fields (the id stays for the same cart and terms).
        invoiceSlot.current = { ...slot, uncertain: null };
        setInvoiceLocked(null);
        setInvoiceError(response.error);
        return;
      }
      invoiceSlot.current = null;
      setInvoiceLocked(null);
      setInvoiceOpen(false);
      if (response.result.draftDiscarded) setDraftId(null);
      setResult({ kind: "invoice", result: response.result });
    } catch {
      // The invoice may or may not exist: same id and values on the next try (no duplicate).
      invoiceSlot.current = markUncertain(slot, sent);
      setInvoiceLocked(sent);
      setInvoiceError(t("counter.errors.networkInvoice"));
    } finally {
      endBusy();
    }
  }

  async function openDelivery() {
    if (!canDeliver || busyRef.current) return;
    const current = await prepareCart();
    if (current === null) return;
    if (delivered) {
      setMessage(t("counter.delivery.alreadyDelivered", { label: delivered.label }));
      return;
    }
    setMessage(null);
    setDeliveryError(
      lockedValuesFor(deliverySlot.current, cartKeyOf(current)) ? t("counter.delivery.uncertainLocked") : null,
    );
    setDeliveryOpen(true);
  }

  async function confirmDelivery() {
    const current = stateRef.current;
    const from = sourceOf(current);
    if (from === null || !startBusy()) return;
    const slot = slotForSubmit(deliverySlot.current, cartKeyOf(current), "delivery");
    deliverySlot.current = slot;
    try {
      const response = await deliveryNoteAction({ source: from, notes, clientRequestId: slot.id });
      if (!response.ok) {
        deliverySlot.current = { ...slot, uncertain: null };
        setDeliveryError(response.error);
        return;
      }
      deliverySlot.current = null;
      setDeliveryOpen(false);
      if (response.result.draftDiscarded) setDraftId(null);
      setResult({ kind: "delivery_note", result: response.result });
    } catch {
      deliverySlot.current = markUncertain(slot, true);
      setDeliveryError(t("counter.errors.networkDelivery"));
    } finally {
      endBusy();
    }
  }

  async function changeCustomer(next: CounterCustomer) {
    if (next.id === customer.id) return;
    setCustomer(next);
    const convention = conventionFor(next.invoiceLetter);
    const ids = stateRef.current.lines.map((line) => line.article.id);
    if (ids.length === 0) {
      dispatch({ type: "reprice", convention, articles: [] });
      return;
    }
    try {
      const response = await priceArticlesAction(next.id, ids);
      if (response.ok) dispatch({ type: "reprice", convention, articles: response.articles });
      else setMessage(response.error);
    } catch {
      setMessage(t("counter.errors.network"));
    }
  }

  function addFromEntry(article: EditorArticle, quantity: string): boolean {
    if (!canAddArticle(stateRef.current, article)) {
      setMessage(t("counter.items.tooManyLines", { max: MAX_EDITOR_LINES }));
      return false;
    }
    setMessage(null);
    dispatch({ type: "add_article", article, quantity });
    return true;
  }

  /** Empties the editor (cart, notes, entry line and its hints) and leaves the draft URL. */
  function clearEditor() {
    dispatch({ type: "replace", state: initialEditorState({ convention: conventionFor(customer.invoiceLetter) }) });
    setNotes("");
    setDelivered(null);
    setMessage(null);
    entryRef.current?.clear();
    invoiceSlot.current = null;
    deliverySlot.current = null;
    if (draftId !== null) {
      setDraftId(null);
      window.history.replaceState(null, "", EDITOR_PATH);
    }
  }

  /** The "Deshacer" of the last discard, while its toast is up (also Alt+Z). */
  const undoDiscardRef = useRef<{ run: () => void; toastId: string | number } | null>(null);

  /**
   * "Descartar": empties the editor, with "deshacer" for a few seconds (button in the toast or
   * Alt+Z). A saved draft is NOT deleted: the editor only lets go of it ("Descartar cambios, el
   * borrador queda guardado"); "Eliminar borrador" deletes it (DECISIONES 89).
   */
  function discard() {
    if (isOrigin || busyRef.current) return;
    if (!hasUnsavedWork(stateRef.current, notes) && draftId === null) return;
    const snapshot = { state: stateRef.current, notes, draftId, customer, delivered };
    clearEditor();
    focusSearch();
    const undo = () => {
      const current = undoDiscardRef.current;
      if (current === null) return;
      undoDiscardRef.current = null;
      toast.dismiss(current.toastId);
      dispatch({ type: "replace", state: snapshot.state });
      setNotes(snapshot.notes);
      setCustomer(snapshot.customer);
      setDelivered(snapshot.delivered);
      setDraftId(snapshot.draftId);
      if (snapshot.draftId !== null) {
        window.history.replaceState(null, "", editorPath({ draftId: snapshot.draftId }));
      }
      focusSearch();
    };
    const toastId = toast(t(snapshot.draftId !== null ? "counter.discardedDraftKept" : "counter.discarded"), {
      duration: UNDO_DISCARD_MS,
      action: { label: t("counter.undoDiscardWithKey", { key: EDITOR_SHORTCUTS.undo_discard }), onClick: undo },
    });
    undoDiscardRef.current = { run: undo, toastId };
    window.setTimeout(() => {
      if (undoDiscardRef.current?.toastId === toastId) undoDiscardRef.current = null;
    }, UNDO_DISCARD_MS);
  }

  /** "Eliminar borrador": deletes the saved draft after a confirmation (no undo after it). */
  async function confirmDeleteDraft() {
    if (draftId === null || !startBusy()) return;
    setDeleteDraftError(null);
    try {
      const response = await deleteDraftAction(draftId);
      if (!response.ok) {
        setDeleteDraftError(response.error);
        return;
      }
      setDeleteDraftOpen(false);
      clearEditor();
      toast.success(t("documents.done.deleted"));
      focusSearch();
    } catch {
      setDeleteDraftError(t("counter.errors.network"));
    } finally {
      endBusy();
    }
  }

  const runCommand = (command: EditorCommand) => {
    switch (command) {
      case "help":
        setHelpOpen(true);
        return;
      case "focus_customer":
        if (!isOrigin) customerRef.current?.focus();
        return;
      case "focus_article":
        if (!isOrigin) searchRef.current?.focus();
        return;
      case "focus_notes":
        notesRef.current?.focus();
        return;
      case "discard":
        discard();
        return;
      case "undo_discard":
        undoDiscardRef.current?.run();
        return;
      case "save_draft":
        void saveQuote(false);
        return;
      case "issue_quote":
        void saveQuote(true);
        return;
      case "invoice":
        void openInvoice();
        return;
      case "delivery_note":
        void openDelivery();
        return;
    }
  };
  const runCommandRef = useRef(runCommand);
  useEffect(() => {
    runCommandRef.current = runCommand;
  });

  // Global shortcuts while editing (not while a dialog or the result screen is up).
  useEffect(() => {
    if (result !== null || dialogOpen) return;
    function onKey(event: KeyboardEvent) {
      const target = event.target as HTMLElement | null;
      const typing = target?.closest("input, textarea, select") !== null && target !== null;
      if (event.key === "?" && !typing) {
        event.preventDefault();
        runCommandRef.current("help");
        return;
      }
      const command = editorCommandFor(event);
      if (command === null) return;
      event.preventDefault();
      runCommandRef.current(command);
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [result, dialogOpen]);

  const screen = editorScreen({
    hasResult: result !== null,
    mode: initial.mode,
    initialLines: initial.lines.length,
    cartLines: state.lines.length,
  });
  if (screen === "nothing_left") {
    return (
      <main className="flex w-full max-w-3xl flex-1 flex-col gap-4 p-4 md:p-8">
        <h1 className="text-2xl font-semibold tracking-tight">{t("nav.items.newDocument")}</h1>
        <p role="alert" className="rounded-lg bg-destructive/10 p-3 text-sm text-destructive">
          {t("domainErrors.nothing_left_to_convert")}
        </p>
        <div>
          <Link href={origin?.href ?? EDITOR_PATH} className={buttonVariants({ variant: "outline", size: "lg" })}>
            {t("counter.back")}
          </Link>
        </div>
      </main>
    );
  }

  if (result !== null) {
    return (
      <main className="flex w-full max-w-5xl flex-1 flex-col gap-4 p-4 md:p-8">
        <ResultView
          result={result}
          onNew={onNew}
          onBack={(deliveredWith) => {
            setResult(null);
            if (deliveredWith !== null) setDelivered({ label: deliveredWith });
            focusSearch();
          }}
        />
      </main>
    );
  }

  const title = isOrigin && origin
    ? t(origin.target === "invoice" ? "counter.titles.invoiceFrom" : "counter.titles.deliveryFrom", { label: origin.label })
    : draftId !== null
      ? t("counter.titles.draft")
      : t("counter.titles.new");

  const fromDeliveryNote = origin?.type === "delivery_note";
  const deliverNowBlocked = delivered
    ? t("counter.invoice.deliverNowAlreadyDelivered", { label: delivered.label })
    : fromDeliveryNote
      ? t("counter.invoice.deliverNowFromDeliveryNote")
      : origin?.isStockpile
        ? t("counter.invoice.deliverNowUnavailable")
        : null;

  return (
    <main className="flex w-full max-w-7xl flex-1 flex-col gap-4 p-4 md:p-6">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 flex-col">
          <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
          {isOrigin && origin ? (
            <p className="text-sm text-muted-foreground">
              {t("counter.originHint")}{" "}
              {origin.skippedLines > 0 ? t("counter.originSkipped", { count: origin.skippedLines }) : null}
            </p>
          ) : (
            <p className="text-sm text-muted-foreground">{t("counter.keyboardHint")}</p>
          )}
        </div>
        <Button variant="outline" onClick={() => setHelpOpen(true)} aria-keyshortcuts="F1">
          <CircleHelp aria-hidden="true" />
          {t("counter.help.button")}
          <Kbd>F1</Kbd>
        </Button>
      </header>

      {delivered ? (
        <p role="status" className="rounded-lg border-2 border-amber-400 bg-amber-50 px-3 py-2 text-sm font-medium text-amber-950">
          {t("counter.alreadyDelivered", { label: delivered.label })}
        </p>
      ) : null}

      <section className="rounded-xl bg-card p-4 ring-1 ring-foreground/10">
        <CustomerPicker
          customer={customer}
          locked={isOrigin}
          inputRef={customerRef}
          onSelect={(next) => void changeCustomer(next)}
          onDone={focusSearch}
        />
      </section>

      <section className="flex flex-col gap-3">
        <LinesTable state={state} totals={totals} dispatch={dispatch} disabled={busy} onLeave={() => {
          if (isOrigin) notesRef.current?.focus();
          else focusSearch();
        }} />
        {isOrigin ? null : (
          <ItemEntry
            customerId={customer.id}
            convention={state.convention}
            disabled={busy}
            searchRef={searchRef}
            handleRef={entryRef}
            onAdd={addFromEntry}
            onArrowUpFromEmpty={() => {
              const last = stateRef.current.lines.at(-1);
              if (last) document.getElementById(rowElementId(last.key))?.focus();
            }}
          />
        )}
      </section>

      <section className="grid gap-4 lg:grid-cols-[1fr_22rem]">
        <div className="flex flex-col gap-1.5">
          <label htmlFor="document-notes" className="flex items-center gap-2 text-sm font-medium">
            {t("counter.notes")}
            <Kbd>Alt+O</Kbd>
          </label>
          <textarea
            ref={notesRef}
            id="document-notes"
            rows={3}
            maxLength={1000}
            value={notes}
            disabled={busy}
            placeholder={t("counter.notesPlaceholder")}
            className="w-full rounded-lg border border-input bg-transparent px-2.5 py-2 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
            onChange={(event) => setNotes(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.preventDefault();
                if (!isOrigin) focusSearch();
              }
            }}
          />
        </div>
        <TotalsPanel totals={totals.totals} convention={state.convention} invalid={!totals.ok && state.lines.length > 0} />
      </section>

      {message ? (
        <p role="alert" className="rounded-lg bg-destructive/10 p-3 text-sm font-medium text-destructive">
          {message}
        </p>
      ) : null}

      <footer className="sticky bottom-0 z-10 -mx-4 flex flex-wrap items-center gap-2 border-t bg-background/95 px-4 py-3 backdrop-blur md:-mx-6 md:px-6">
        {canQuote ? (
          <>
            <Button variant="outline" size="lg" disabled={busy} onClick={() => runCommand("save_draft")} aria-keyshortcuts="F2">
              {t("counter.actions.saveDraft")}
              <Kbd>{EDITOR_SHORTCUTS.save_draft}</Kbd>
            </Button>
            <Button variant="outline" size="lg" disabled={busy} onClick={() => runCommand("issue_quote")} aria-keyshortcuts="F9">
              {t("counter.actions.issueQuote")}
              <Kbd>{EDITOR_SHORTCUTS.issue_quote}</Kbd>
            </Button>
            <Button
              variant="ghost"
              size="lg"
              disabled={busy || (!unsaved && draftId === null)}
              onClick={() => runCommand("discard")}
              aria-keyshortcuts="Alt+Delete"
            >
              <Eraser aria-hidden="true" />
              {draftId !== null ? t("counter.actions.discardChanges") : t("counter.actions.discard")}
              <Kbd>{EDITOR_SHORTCUTS.discard}</Kbd>
            </Button>
            {draftId !== null ? (
              <Button
                variant="ghost"
                size="lg"
                className="text-destructive"
                disabled={busy}
                onClick={() => {
                  setDeleteDraftError(null);
                  setDeleteDraftOpen(true);
                }}
              >
                {t("counter.actions.deleteDraft")}
              </Button>
            ) : null}
          </>
        ) : null}
        <span className="flex-1" />
        {isOrigin && origin ? (
          <Link href={origin.href} className={buttonVariants({ variant: "ghost", size: "lg" })}>
            {t("counter.actions.cancel")}
          </Link>
        ) : null}
        {canDeliver ? (
          <Button variant={isOrigin ? "default" : "secondary"} size="lg" disabled={busy} onClick={() => runCommand("delivery_note")} aria-keyshortcuts="F8">
            {t("counter.actions.deliveryNote")}
            <Kbd>{EDITOR_SHORTCUTS.delivery_note}</Kbd>
          </Button>
        ) : null}
        {canInvoice ? (
          <Button size="lg" disabled={busy} onClick={() => runCommand("invoice")} aria-keyshortcuts="F4">
            {t("counter.actions.invoice")}
            <Kbd>{EDITOR_SHORTCUTS.invoice}</Kbd>
          </Button>
        ) : null}
      </footer>

      <InvoiceDialog
        open={invoiceOpen}
        total={totals.totals?.total ?? "0.00"}
        letter={customer.invoiceLetter}
        pending={busy}
        error={invoiceError}
        allowStockpile={!isOrigin || (!origin?.isStockpile && !fromDeliveryNote)}
        deliverNowBlocked={deliverNowBlocked}
        locked={invoiceLocked}
        onConfirm={(values) => void confirmInvoice(values)}
        onClose={() => {
          if (!busyRef.current) setInvoiceOpen(false);
        }}
      />

      <Dialog open={deliveryOpen} onOpenChange={(next) => (next || busyRef.current ? null : setDeliveryOpen(false))}>
        <DialogContent>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void confirmDelivery();
            }}
            className="flex flex-col gap-4"
          >
            <DialogHeader>
              <DialogTitle className="text-lg">{t("counter.delivery.title")}</DialogTitle>
              <DialogDescription>{t("counter.delivery.body")}</DialogDescription>
            </DialogHeader>
            {deliveryError ? (
              <p role="alert" className="rounded-lg bg-destructive/10 p-3 text-sm font-medium text-destructive">
                {deliveryError}
              </p>
            ) : null}
            <DialogFooter>
              <Button type="submit" size="lg" disabled={busy} autoFocus>
                {busy ? t("counter.delivery.submitting") : t("counter.delivery.submit")}
                <Kbd>Enter</Kbd>
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={deleteDraftOpen} onOpenChange={(next) => (next || busyRef.current ? null : setDeleteDraftOpen(false))}>
        <DialogContent className="sm:max-w-md">
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void confirmDeleteDraft();
            }}
            className="flex flex-col gap-4"
          >
            <DialogHeader>
              <DialogTitle className="text-lg">{t("documents.confirm.deleteTitle")}</DialogTitle>
              <DialogDescription>{t("counter.deleteDraftBody")}</DialogDescription>
            </DialogHeader>
            {deleteDraftError ? (
              <p role="alert" className="rounded-lg bg-destructive/10 p-3 text-sm font-medium text-destructive">
                {deleteDraftError}
              </p>
            ) : null}
            <DialogFooter>
              <Button type="button" variant="ghost" disabled={busy} onClick={() => setDeleteDraftOpen(false)}>
                {t("counter.actions.cancel")} <Kbd>Esc</Kbd>
              </Button>
              <Button type="submit" variant="destructive" size="lg" disabled={busy} autoFocus>
                {t("counter.actions.deleteDraft")} <Kbd>Enter</Kbd>
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <ShortcutsHelp open={helpOpen} onClose={() => setHelpOpen(false)} />
    </main>
  );
}

function ResultView({
  result,
  onNew,
  onBack,
}: {
  result: Result;
  onNew: () => void;
  /** Back to the same cart; with the label of the delivery note that already took its goods. */
  onBack: (deliveredWith: string | null) => void;
}) {
  const newRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (result.kind !== "invoice") newRef.current?.focus();
  }, [result.kind]);

  if (result.kind === "invoice") {
    const view = result.result;
    const outcome = view.outcome;
    const ifRejected = outcome.ifRejected;
    const invoiceNote =
      ifRejected.kind === "invoice_delivery_note" && view.invoiceDeliveryNoteHref !== null
        ? { label: t("counter.result.invoiceDeliveryNote", { label: ifRejected.label }), href: view.invoiceDeliveryNoteHref }
        : null;
    return (
      <FiscalResult
        outcome={outcome.fiscal}
        links={view}
        sale={{
          delivery: outcome.delivery,
          paymentTerm: outcome.paymentTerm,
          receipt: outcome.receipt,
          reused: outcome.reused,
          notices: outcome.notices,
          warnings: view.warnings,
          goodsLeftLabel: ifRejected.kind === "invoice_delivery_note" ? ifRejected.label : null,
          createdLinks: view.createdLinks,
        }}
        primary={{
          label: t("counter.result.new"),
          onClick: onNew,
          // Rejected: the goods that already left are invoiced through their delivery note; the
          // editor only comes back marked as delivered (never a second delivery).
          whenRejected: invoiceNote ?? { label: t("counter.result.backToEditor"), onClick: () => onBack(null) },
          secondaryWhenRejected:
            invoiceNote !== null && ifRejected.kind === "invoice_delivery_note"
              ? { label: t("counter.result.backToEditorDelivered"), onClick: () => onBack(ifRejected.label) }
              : undefined,
        }}
      />
    );
  }

  const isQuote = result.kind === "quote";
  const label = isQuote ? result.quote.label : result.result.label;
  const links = isQuote ? result.quote : result.result;
  const stockWarnings = isQuote ? [] : result.result.stockWarnings;
  const warnings = isQuote ? result.quote.warnings : result.result.warnings;
  const reused = !isQuote && result.result.reused;
  return (
    <section className="flex flex-col gap-4 rounded-xl border-2 border-emerald-300 bg-emerald-50 p-5" aria-live="polite">
      <h2 className="text-xl font-semibold text-emerald-900">
        {t(isQuote ? "counter.result.quoteIssued" : "counter.result.deliveryIssued", { label })}
      </h2>
      {reused ? <p className="text-sm font-medium">{t("counter.result.reusedDelivery")}</p> : null}
      {stockWarnings.length > 0 ? (
        <div className="text-sm text-amber-900">
          <p className="font-medium">{t("stock.negativeStockTitle")}</p>
          <ul className="list-disc pl-5">
            {stockWarnings.map((warning) => (
              <li key={warning}>{warning}</li>
            ))}
          </ul>
        </div>
      ) : null}
      {warnings.length > 0 ? (
        <div className="text-sm text-amber-950">
          <p className="font-medium">{t("counter.result.warningsTitle")}</p>
          <ul className="list-disc pl-5">
            {warnings.map((warning) => (
              <li key={warning}>{warning}</li>
            ))}
          </ul>
        </div>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <Button ref={newRef} size="lg" onClick={onNew}>
          {t("counter.result.new")}
          <Kbd>Enter</Kbd>
        </Button>
        {isQuote ? (
          <Link
            href={editorPath({ originId: result.quote.id, target: "factura" })}
            className={buttonVariants({ variant: "outline", size: "lg" })}
          >
            {t("counter.result.invoiceQuote")}
          </Link>
        ) : null}
        <ShareButtons links={links} />
        <Link href={links.detailHref} className={buttonVariants({ variant: "ghost", size: "lg" })}>
          {t("counter.result.viewDetail")}
        </Link>
      </div>
    </section>
  );
}
