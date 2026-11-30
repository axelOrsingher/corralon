"use client";

import { useEffect, useRef, useState } from "react";

import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { searchCustomersAction } from "@/app/(app)/mostrador/nuevo/actions";
import { formatDocNumber } from "@/domain/customer";
import { formatMoney, toDecimal } from "@/domain/money";
import { t } from "@/i18n/es";
import { cn } from "@/lib/utils";
import type { CounterCustomer } from "@/server/services/counter";

import { customerEnterDecision, moveHighlight } from "./editor-state";
import { Kbd } from "./kbd";

const SEARCH_DELAY_MS = 200;

function customerDocument(customer: CounterCustomer): string | null {
  if (!customer.docNumber) return null;
  const kind = customer.docType ? t(`customers.docShort.${customer.docType}`) : "";
  return `${kind} ${formatDocNumber(customer.docType, customer.docNumber)}`.trim();
}

/** Saldo de cuenta corriente with a warning color when the customer owes. */
export function BalanceText({ balance }: { balance: string }) {
  const value = toDecimal(balance);
  if (value.isZero()) return <span className="text-muted-foreground">{t("counter.customer.noDebt")}</span>;
  if (value.greaterThan(0)) {
    return (
      <span className="font-semibold text-destructive">
        {t("counter.customer.owes", { amount: formatMoney(balance) })}
      </span>
    );
  }
  return (
    <span className="font-medium text-emerald-700">
      {t("counter.customer.inFavor", { amount: formatMoney(value.negated()) })}
    </span>
  );
}

/** The selected customer's data the clerk needs before typing items. */
export function CustomerFacts({ customer }: { customer: CounterCustomer }) {
  const document = customerDocument(customer);
  return (
    <dl className="flex flex-wrap items-center gap-x-5 gap-y-1 text-sm">
      <div className="flex items-center gap-1.5">
        <dt className="sr-only">{t("counter.customer.vatCondition")}</dt>
        <dd>{t(`customers.vatConditions.${customer.vatCondition}`)}</dd>
        {document ? <dd className="text-muted-foreground tabular-nums">· {document}</dd> : null}
      </div>
      <div className="flex items-center gap-1.5">
        <dt className="text-muted-foreground">{t("counter.customer.invoiceLetter")}</dt>
        <dd>
          <span
            className="inline-flex size-6 items-center justify-center rounded border-2 border-foreground font-bold"
            title={t("counter.customer.letterHint")}
          >
            {customer.invoiceLetter}
          </span>
        </dd>
      </div>
      <div className="flex items-center gap-1.5">
        <dt className="text-muted-foreground">{t("counter.customer.priceList")}</dt>
        <dd className="font-medium">{customer.priceListName}</dd>
      </div>
      <div className="flex items-center gap-1.5">
        <dt className="text-muted-foreground">{t("counter.customer.balance")}</dt>
        <dd className="tabular-nums">
          <BalanceText balance={customer.balance} />
        </dd>
      </div>
    </dl>
  );
}

/**
 * Customer type-ahead: name, CUIT / DNI or phone, debounced server search, arrows to move,
 * Enter to choose (and jump to the articles). Enter with nothing typed keeps the customer.
 */
export function CustomerPicker({
  customer,
  locked,
  inputRef,
  onSelect,
  onDone,
}: {
  customer: CounterCustomer;
  locked: boolean;
  inputRef: React.RefObject<HTMLInputElement | null>;
  onSelect: (customer: CounterCustomer) => void;
  /** Enter / Esc: the clerk is done with the customer. */
  onDone: () => void;
}) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<CounterCustomer[]>([]);
  /** The text `results` belong to (trimmed); null when there are none. */
  const [resultsQuery, setResultsQuery] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [highlight, setHighlight] = useState(-1);
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const requestId = useRef(0);

  /** Searches `text`; the results (or null when a newer search or an error superseded it). */
  async function runSearch(text: string): Promise<CounterCustomer[] | null> {
    const id = ++requestId.current;
    setSearching(true);
    try {
      const result = await searchCustomersAction(text);
      if (id !== requestId.current) return null;
      if (!result.ok) {
        setError(result.error);
        return null;
      }
      setResults(result.customers);
      setResultsQuery(text);
      setHighlight(result.customers.length > 0 ? 0 : -1);
      setError(null);
      return result.customers;
    } catch {
      if (id === requestId.current) setError(t("counter.errors.network"));
      return null;
    } finally {
      if (id === requestId.current) setSearching(false);
    }
  }

  useEffect(() => {
    const text = query.trim();
    if (text === "") return;
    const timer = setTimeout(() => {
      void runSearch(text).then((found) => {
        if (found !== null) setOpen(true);
      });
    }, SEARCH_DELAY_MS);
    return () => clearTimeout(timer);
  }, [query]);

  function clear() {
    requestId.current++;
    setQuery("");
    setResults([]);
    setResultsQuery(null);
    setOpen(false);
    setHighlight(-1);
  }

  function choose(next: CounterCustomer) {
    clear();
    onSelect(next);
    onDone();
  }

  /**
   * Enter never picks from a list of an older text: what is typed now is searched first
   * (`customerEnterDecision`); a single result is chosen, several are shown to pick from.
   */
  async function onEnter() {
    const text = query.trim();
    const decision = customerEnterDecision({ query, resultsQuery, resultCount: results.length, open, highlight });
    if (decision.kind === "done") {
      onDone();
      return;
    }
    if (decision.kind === "choose") {
      choose(results[decision.index]!);
      return;
    }
    if (decision.kind === "open") {
      setOpen(true);
      return;
    }
    const found = await runSearch(text);
    if (found === null) return;
    if (found.length === 1) choose(found[0]!);
    else setOpen(true);
  }

  function onKeyDown(event: React.KeyboardEvent<HTMLInputElement>) {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      if (!open || results.length === 0) return;
      event.preventDefault();
      setHighlight((current) => moveHighlight(current, results.length, event.key as "ArrowDown" | "ArrowUp"));
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      void onEnter();
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      clear();
      onDone();
    }
  }

  const listId = "customer-picker-results";
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <label htmlFor="customer-picker" className="flex items-center gap-2 text-sm font-medium">
          {t("counter.customer.label")}
          <Kbd>Alt+C</Kbd>
        </label>
        <div className="relative min-w-0 flex-1 basis-80">
          <Input
            ref={inputRef}
            id="customer-picker"
            role="combobox"
            aria-expanded={open}
            aria-controls={listId}
            aria-autocomplete="list"
            aria-activedescendant={open && highlight >= 0 ? `customer-option-${results[highlight]?.id}` : undefined}
            autoComplete="off"
            spellCheck={false}
            disabled={locked}
            value={query}
            placeholder={locked ? customer.legalName : t("counter.customer.placeholder", { name: customer.legalName })}
            className="h-10 text-base"
            onChange={(event) => {
              setQuery(event.target.value);
              if (event.target.value.trim() === "") clear();
              // A list of another text is not offered while the new one is searched.
              else if (resultsQuery !== event.target.value.trim()) setOpen(false);
            }}
            onKeyDown={onKeyDown}
            onBlur={() => setOpen(false)}
          />
          {open ? (
            <ul
              id={listId}
              role="listbox"
              className="absolute top-full right-0 left-0 z-30 mt-1 max-h-80 overflow-y-auto rounded-lg bg-popover p-1 shadow-lg ring-1 ring-foreground/10"
            >
              {results.length === 0 ? (
                <li className="px-3 py-2 text-sm text-muted-foreground">
                  {searching ? t("counter.searching") : t("counter.customer.noResults")}
                </li>
              ) : (
                results.map((option, index) => (
                  <li
                    key={option.id}
                    id={`customer-option-${option.id}`}
                    role="option"
                    aria-selected={index === highlight}
                    className={cn(
                      "flex cursor-pointer flex-wrap items-baseline justify-between gap-x-4 rounded-md px-3 py-2 text-sm",
                      index === highlight && "bg-accent text-accent-foreground",
                    )}
                    onMouseDown={(event) => {
                      event.preventDefault();
                      choose(option);
                    }}
                  >
                    <span className="min-w-0 font-medium break-words">
                      {option.legalName}
                      {option.isGeneric ? (
                        <Badge variant="secondary" className="ml-2">
                          {t("customers.generic")}
                        </Badge>
                      ) : null}
                    </span>
                    <span className="flex items-baseline gap-3 text-xs text-muted-foreground tabular-nums">
                      <span>{customerDocument(option) ?? t("customers.noDocument")}</span>
                      <span>{t(`customers.vatConditions.${option.vatCondition}`)}</span>
                      <span className="font-semibold text-foreground">{option.invoiceLetter}</span>
                      <BalanceText balance={option.balance} />
                    </span>
                  </li>
                ))
              )}
            </ul>
          ) : null}
        </div>
      </div>
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <p className="text-lg font-semibold break-words">
          {customer.legalName}
          {customer.isGeneric ? (
            <Badge variant="secondary" className="ml-2 align-middle">
              {t("customers.generic")}
            </Badge>
          ) : null}
        </p>
        <CustomerFacts customer={customer} />
      </div>
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}
