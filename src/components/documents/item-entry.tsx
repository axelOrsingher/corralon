"use client";

import { useEffect, useImperativeHandle, useRef, useState } from "react";

import { Input } from "@/components/ui/input";
import { searchArticlesAction } from "@/app/(app)/mostrador/nuevo/actions";
import { formatMoney, formatQuantity, toDecimal } from "@/domain/money";
import { unitPriceWithVat } from "@/domain/totals";
import { t } from "@/i18n/es";
import { cn } from "@/lib/utils";

import {
  type EditorArticle,
  type PriceConvention,
  type QuantityReading,
  entryFlushDecision,
  moveHighlight,
  parseQuickEntry,
  quantityEcho,
  readQuantity,
} from "./editor-state";
import { Kbd } from "./kbd";
import { unitText } from "@/lib/units";

const SEARCH_DELAY_MS = 150;

/** Stock with a hint: red at zero or below, amber when below `wanted`. */
export function StockText({ stock, wanted }: { stock: string; wanted?: string | null }) {
  const value = toDecimal(stock);
  const out = value.lessThanOrEqualTo(0);
  const short = !out && wanted != null && value.lessThan(toDecimal(wanted));
  return (
    <span
      className={cn("tabular-nums", out && "font-semibold text-destructive", short && "font-semibold text-amber-700")}
      title={out ? t("counter.stock.out") : short ? t("counter.stock.short") : undefined}
    >
      {formatQuantity(stock)}
      {out ? <span className="sr-only"> ({t("counter.stock.out")})</span> : null}
    </span>
  );
}

interface SearchState {
  query: string;
  rows: EditorArticle[];
  exactCode: EditorArticle | null;
}

/** What the editor asks the entry line before a command reads the cart (F2/F4/F8/F9). */
export interface ItemEntryHandle {
  /**
   * Waits for a search-and-add in flight, then commits a picked article with a valid quantity.
   * `ok: false` (with a Spanish message, focus on the entry) when something typed cannot be
   * added as is: the command must stop.
   */
  flush: () => Promise<{ ok: true } | { ok: false; message: string }>;
  /** Empties the entry line and its hints ("Agregado: …"): the cart was discarded. */
  clear: () => void;
}

/** Spanish prompt of an ambiguous quantity ("¿1,25 o 1.250 kg?"). */
export function ambiguityText(reading: Extract<QuantityReading, { reason: "ambiguous" }>, unitCode: string): string {
  return t("counter.items.ambiguousQuantity", {
    decimal: formatQuantity(reading.decimal),
    thousands: formatQuantity(reading.thousands),
    decimalTyped: formatQuantity(reading.decimal),
    unit: unitText(unitCode),
  });
}

/**
 * The entry line of the editor: article search (code or description, arrows + Enter) and
 * quantity (Enter adds the line and comes back to the search). "5*CEM001" + Enter adds five
 * units of that code at once. The interpreted quantity is always echoed; "1.250" for an article
 * sold by kg / m / m3... asks "¿1,25 o 1.250?" (Enter again keeps 1.250).
 */
export function ItemEntry({
  customerId,
  convention,
  disabled,
  searchRef,
  handleRef,
  onAdd,
  onArrowUpFromEmpty,
}: {
  customerId: number;
  convention: PriceConvention;
  disabled: boolean;
  searchRef: React.RefObject<HTMLInputElement | null>;
  handleRef: React.RefObject<ItemEntryHandle | null>;
  /** False when the line could not be added (the editor says why). */
  onAdd: (article: EditorArticle, quantity: string) => boolean;
  onArrowUpFromEmpty: () => void;
}) {
  const [query, setQuery] = useState("");
  const [search, setSearch] = useState<SearchState>({ query: "", rows: [], exactCode: null });
  const [open, setOpen] = useState(false);
  const [highlight, setHighlight] = useState(-1);
  const [searching, setSearching] = useState(false);
  const [picked, setPicked] = useState<EditorArticle | null>(null);
  const [quantity, setQuantity] = useState("1");
  /** Ambiguous text confirmed as thousands (second Enter), for the picked article or the quick entry. */
  const [confirmed, setConfirmed] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [lastAdded, setLastAdded] = useState<string | null>(null);
  const quantityInputRef = useRef<HTMLInputElement>(null);
  const requestId = useRef(0);
  /** A search-and-add started by Enter (also the quick entry), awaited by `flush`. */
  const inFlight = useRef<Promise<void> | null>(null);
  // Latest values for `flush`, which runs from an async command.
  const latest = useRef({ query, picked, quantity, confirmed });
  useEffect(() => {
    latest.current = { query, picked, quantity, confirmed };
  });

  async function runSearch(text: string): Promise<SearchState | null> {
    const id = ++requestId.current;
    setSearching(true);
    try {
      const result = await searchArticlesAction(customerId, text);
      if (id !== requestId.current) return null;
      if (!result.ok) {
        setMessage(result.error);
        return null;
      }
      const next = { query: text, rows: result.rows, exactCode: result.exactCode };
      setSearch(next);
      setHighlight(result.rows.length > 0 ? 0 : -1);
      return next;
    } catch {
      if (id === requestId.current) setMessage(t("counter.errors.network"));
      return null;
    } finally {
      if (id === requestId.current) setSearching(false);
    }
  }

  // Debounced search while typing (a quick entry "5*code" searches only on Enter).
  useEffect(() => {
    const text = query.trim();
    if (text === "" || parseQuickEntry(text) !== null) return;
    const timer = setTimeout(() => {
      void runSearch(text).then((next) => {
        if (next !== null) setOpen(true);
      });
    }, SEARCH_DELAY_MS);
    return () => clearTimeout(timer);
    // runSearch only reads the latest props through the action call.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, customerId]);

  function resetSearch() {
    requestId.current++;
    setQuery("");
    latest.current.query = "";
    setOpen(false);
    setHighlight(-1);
    setSearch({ query: "", rows: [], exactCode: null });
  }

  function pick(article: EditorArticle) {
    setPicked(article);
    latest.current.picked = article;
    setQuantity("1");
    latest.current.quantity = "1";
    setConfirmed(null);
    setOpen(false);
    setMessage(null);
    // The quantity input appears with the picked article: focus it on the next frame.
    requestAnimationFrame(() => {
      quantityInputRef.current?.focus();
      quantityInputRef.current?.select();
    });
  }

  /** Adds the line; false when the editor refused it (it shows why). */
  function add(article: EditorArticle, value: string, focus = true): boolean {
    if (!onAdd(article, value)) return false;
    setLastAdded(
      t("counter.items.added", {
        quantity: quantityEcho(value, article.unitCode),
        code: article.code,
        description: article.description,
      }),
    );
    setPicked(null);
    latest.current.picked = null;
    setQuantity("1");
    setConfirmed(null);
    setMessage(null);
    resetSearch();
    if (focus) requestAnimationFrame(() => searchRef.current?.focus());
    return true;
  }

  async function onSearchEnter() {
    const text = query.trim();
    if (text === "") return;
    const quick = parseQuickEntry(text);
    if (quick !== null) {
      const result = await runSearch(quick.code);
      const article = result?.exactCode ?? null;
      if (article === null) {
        setMessage(t("counter.items.codeNotFound", { code: quick.code }));
        return;
      }
      const reading = readQuantity(quick.quantityText, article.unitCode, confirmed);
      if (!reading.ok && reading.reason === "ambiguous") {
        // Enter again on the same text confirms the thousands reading.
        setConfirmed(quick.quantityText);
        setMessage(ambiguityText(reading, article.unitCode));
        return;
      }
      if (!reading.ok) {
        setMessage(t("counter.items.invalidQuantity"));
        return;
      }
      add(article, reading.value);
      return;
    }
    // Results of what is typed now; otherwise search right away (Enter before the debounce).
    const current = search.query === text ? search : await runSearch(text);
    if (current === null) return;
    const chosen = open && current === search ? current.rows[highlight] : undefined;
    if (current.exactCode && (chosen === undefined || chosen.id === current.exactCode.id)) {
      pick(current.exactCode);
    } else if (chosen) {
      pick(chosen);
    } else if (current.rows.length === 1) {
      pick(current.rows[0]!);
    } else {
      setOpen(true);
      if (current.rows.length === 0) setMessage(t("counter.items.noResults"));
    }
  }

  function startSearchEnter() {
    const run = onSearchEnter().finally(() => {
      if (inFlight.current === run) inFlight.current = null;
    });
    inFlight.current = run;
  }

  /** Enter in the quantity box: add, or ask about an ambiguous "1.250". */
  function confirmQuantity(): boolean {
    if (picked === null) return false;
    const reading = readQuantity(quantity, picked.unitCode, confirmed);
    if (reading.ok) return add(picked, reading.value);
    if (reading.reason === "ambiguous") {
      setConfirmed(quantity);
      setMessage(ambiguityText(reading, picked.unitCode));
      return false;
    }
    setMessage(t("counter.items.invalidQuantity"));
    return false;
  }

  useImperativeHandle(handleRef, () => ({
    async flush() {
      // A search-and-add the clerk already pressed Enter on finishes first.
      while (inFlight.current !== null) await inFlight.current;
      const snapshot = latest.current;
      const decision = entryFlushDecision({
        picked: snapshot.picked,
        quantityText: snapshot.quantity,
        quantityConfirmed: snapshot.confirmed,
        query: snapshot.picked === null ? snapshot.query : "",
      });
      if (decision.kind === "none") return { ok: true };
      if (decision.kind === "commit") {
        return add(decision.article, decision.quantity, false) ? { ok: true } : { ok: false, message: "" };
      }
      const target = decision.reason === "unfinished_search" ? searchRef.current : quantityInputRef.current;
      requestAnimationFrame(() => target?.focus());
      return { ok: false, message: t(`counter.errors.pendingEntry.${decision.reason}`, { text: decision.text }) };
    },
    clear() {
      setPicked(null);
      latest.current.picked = null;
      setQuantity("1");
      latest.current.quantity = "1";
      setConfirmed(null);
      setMessage(null);
      setLastAdded(null);
      resetSearch();
    },
  }));

  function onSearchKeyDown(event: React.KeyboardEvent<HTMLInputElement>) {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      if (open && search.rows.length > 0) {
        event.preventDefault();
        setHighlight((current) => moveHighlight(current, search.rows.length, event.key as "ArrowDown" | "ArrowUp"));
      } else if (event.key === "ArrowUp" && query === "") {
        event.preventDefault();
        onArrowUpFromEmpty();
      }
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      startSearchEnter();
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      if (open) setOpen(false);
      else if (query !== "") resetSearch();
    }
  }

  function onQuantityKeyDown(event: React.KeyboardEvent<HTMLInputElement>) {
    if (event.key === "Enter") {
      event.preventDefault();
      confirmQuantity();
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      setPicked(null);
      latest.current.picked = null;
      setMessage(null);
      requestAnimationFrame(() => searchRef.current?.focus());
    }
  }

  // Live echo of the interpreted quantity (and of a quick entry being typed).
  const reading = picked === null ? null : readQuantity(quantity, picked.unitCode, confirmed);
  const quick = picked === null ? parseQuickEntry(query) : null;
  const echo =
    reading?.ok === true && picked !== null
      ? t("counter.items.quantityEcho", { quantity: quantityEcho(reading.value, picked.unitCode) })
      : reading !== null && !reading.ok && reading.reason === "ambiguous" && picked !== null
        ? ambiguityText(reading, picked.unitCode)
        : quick !== null
          ? t("counter.items.quickEcho", { quantity: formatQuantity(quick.quantity), code: quick.code })
          : null;

  const listId = "article-search-results";
  const shownPrice = (article: EditorArticle) => {
    if (article.listPrice === null) return null;
    return {
      net: article.listPrice,
      gross: unitPriceWithVat(article.listPrice, article.vatRate),
    };
  };

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex flex-wrap items-end gap-2">
        <div className="relative min-w-0 flex-1 basis-96">
          <label htmlFor="article-search" className="mb-1 flex items-center gap-2 text-xs font-medium text-muted-foreground">
            {t("counter.items.searchLabel")}
            <Kbd>Alt+A</Kbd>
          </label>
          <Input
            ref={searchRef}
            id="article-search"
            role="combobox"
            aria-expanded={open}
            aria-controls={listId}
            aria-autocomplete="list"
            aria-activedescendant={open && highlight >= 0 ? `article-option-${search.rows[highlight]?.id}` : undefined}
            autoComplete="off"
            spellCheck={false}
            disabled={disabled}
            value={picked ? `${picked.code} · ${picked.description}` : query}
            readOnly={picked !== null}
            placeholder={t("counter.items.searchPlaceholder")}
            className="h-10 text-base"
            onChange={(event) => {
              setQuery(event.target.value);
              setConfirmed(null);
              setMessage(null);
              if (event.target.value.trim() === "") {
                requestId.current++;
                setOpen(false);
              }
            }}
            onFocus={() => {
              if (picked !== null) {
                setPicked(null);
                latest.current.picked = null;
              }
            }}
            onKeyDown={onSearchKeyDown}
            onBlur={() => setOpen(false)}
          />
          {open ? (
            <ul
              id={listId}
              role="listbox"
              className="absolute top-full right-0 left-0 z-30 mt-1 max-h-96 overflow-y-auto rounded-lg bg-popover p-1 shadow-lg ring-1 ring-foreground/10"
            >
              {search.rows.length === 0 ? (
                <li className="px-3 py-2 text-sm text-muted-foreground">
                  {searching ? t("counter.searching") : t("counter.items.noResults")}
                </li>
              ) : (
                <>
                  <li aria-hidden="true" className="grid grid-cols-[7rem_1fr_4rem_7rem_7rem_5rem] gap-3 px-3 pt-1 pb-1.5 text-[0.7rem] font-medium tracking-wide text-muted-foreground uppercase">
                    <span>{t("counter.items.columns.code")}</span>
                    <span>{t("counter.items.columns.description")}</span>
                    <span>{t("counter.items.columns.unit")}</span>
                    <span className={cn("text-right", convention === "net" && "text-foreground")}>
                      {t("counter.items.columns.priceNet")}
                    </span>
                    <span className={cn("text-right", convention === "gross" && "text-foreground")}>
                      {t("counter.items.columns.priceGross")}
                    </span>
                    <span className="text-right">{t("counter.items.columns.stock")}</span>
                  </li>
                  {search.rows.map((article, index) => {
                    const price = shownPrice(article);
                    return (
                      <li
                        key={article.id}
                        id={`article-option-${article.id}`}
                        role="option"
                        aria-selected={index === highlight}
                        className={cn(
                          "grid cursor-pointer grid-cols-[7rem_1fr_4rem_7rem_7rem_5rem] items-baseline gap-3 rounded-md px-3 py-1.5 text-sm",
                          index === highlight && "bg-accent text-accent-foreground",
                        )}
                        onMouseDown={(event) => {
                          event.preventDefault();
                          pick(article);
                        }}
                      >
                        <span className="font-mono text-xs break-all">{article.code}</span>
                        <span className="min-w-0 break-words">{article.description}</span>
                        <span className="text-muted-foreground">{unitText(article.unitCode)}</span>
                        {price === null ? (
                          <span className="col-span-2 text-right text-xs font-medium text-destructive">
                            {t("counter.items.noPrice")}
                          </span>
                        ) : (
                          <>
                            <span className={cn("text-right tabular-nums", convention === "net" ? "font-semibold" : "text-muted-foreground")}>
                              {formatMoney(price.net)}
                            </span>
                            <span className={cn("text-right tabular-nums", convention === "gross" ? "font-semibold" : "text-muted-foreground")}>
                              {formatMoney(price.gross)}
                            </span>
                          </>
                        )}
                        <span className="text-right">
                          <StockText stock={article.stock} />
                        </span>
                      </li>
                    );
                  })}
                </>
              )}
            </ul>
          ) : null}
        </div>
        <div className="w-36">
          <label htmlFor="item-quantity" className="mb-1 block text-xs font-medium text-muted-foreground">
            {t("counter.items.quantity")}
            {picked ? ` (${unitText(picked.unitCode)})` : ""}
          </label>
          <Input
            ref={quantityInputRef}
            id="item-quantity"
            inputMode="decimal"
            autoComplete="off"
            aria-describedby="item-quantity-echo"
            aria-invalid={reading !== null && !reading.ok && reading.reason === "ambiguous" ? true : undefined}
            disabled={disabled || picked === null}
            value={picked ? quantity : ""}
            className="h-10 text-right text-base tabular-nums"
            onChange={(event) => {
              setQuantity(event.target.value);
              setConfirmed(null);
              setMessage(null);
            }}
            onKeyDown={onQuantityKeyDown}
          />
        </div>
      </div>
      <p id="item-quantity-echo" className="text-sm font-medium tabular-nums" aria-live="polite">
        {echo}
      </p>
      {message ? (
        <p role="alert" className="text-sm font-medium text-destructive">
          {message}
        </p>
      ) : (
        <p className="text-xs text-muted-foreground">
          {picked ? t("counter.items.quantityHint") : t("counter.items.searchHint")}
        </p>
      )}
      {lastAdded && !picked ? (
        <p role="status" className="text-xs text-emerald-800">
          {lastAdded}
        </p>
      ) : null}
    </div>
  );
}
