"use client";

import { Trash2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import { formatDecimal, formatMoney, formatPercentage, formatQuantity } from "@/domain/money";
import { t } from "@/i18n/es";
import { cn } from "@/lib/utils";

import {
  type EditorAction,
  type EditorState,
  type EditorTotals,
  type LineIssue,
  formatTypedPrice,
  moveLineFocus,
  quantityEcho,
} from "./editor-state";
import { StockText } from "./item-entry";
import { unitText } from "@/lib/units";

type Field = "quantity" | "discount" | "price";

const ISSUE_KEYS: Record<LineIssue, Parameters<typeof t>[0]> = {
  invalid_quantity: "counter.lines.issues.invalid_quantity",
  ambiguous_quantity: "counter.lines.issues.ambiguous_quantity",
  quantity_exceeds_remaining: "counter.lines.issues.quantity_exceeds_remaining",
  invalid_discount: "counter.lines.issues.invalid_discount",
  invalid_price: "counter.lines.issues.invalid_price",
  no_price: "counter.lines.issues.no_price",
};

export function rowElementId(key: number): string {
  return `editor-line-${key}`;
}

function fieldId(key: number, field: Field): string {
  return `editor-line-${key}-${field}`;
}

function focusElement(id: string, select = false) {
  const element = document.getElementById(id) as HTMLInputElement | null;
  element?.focus();
  if (select) element?.select?.();
}

const cellInput =
  "h-8 w-full min-w-0 rounded-md border border-input bg-background px-2 text-right text-sm tabular-nums outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20";

/**
 * The lines of the document. Keyboard: from the empty article search, ArrowUp enters the last
 * line; on a line, ArrowUp / ArrowDown move, Enter (or typing a number) edits the quantity,
 * Supr removes it, Esc goes back to the search. Inside a cell, Enter or Esc goes back to the
 * line, and ArrowUp / ArrowDown move to the same cell of the line above / below.
 */
export function LinesTable({
  state,
  totals,
  dispatch,
  disabled,
  onLeave,
}: {
  state: EditorState;
  totals: EditorTotals;
  dispatch: (action: EditorAction) => void;
  disabled: boolean;
  /** Focus goes back to the article search. */
  onLeave: () => void;
}) {
  const origin = state.mode === "origin";
  const lines = state.lines;

  function focusRow(index: number) {
    const line = lines[index];
    if (line) document.getElementById(rowElementId(line.key))?.focus();
  }

  function move(index: number, key: "ArrowDown" | "ArrowUp", field?: Field) {
    const next = moveLineFocus({ kind: "line", index }, key, lines.length);
    if (next.kind === "search") {
      onLeave();
      return;
    }
    const target = lines[next.index];
    if (!target) return;
    if (field) focusElement(fieldId(target.key, field), true);
    else focusRow(next.index);
  }

  function onRowKeyDown(event: React.KeyboardEvent<HTMLTableRowElement>, index: number) {
    if (event.target !== event.currentTarget || disabled) return;
    const line = lines[index]!;
    if (event.key === "ArrowUp" || event.key === "ArrowDown") {
      event.preventDefault();
      move(index, event.key);
    } else if (event.key === "Enter") {
      event.preventDefault();
      focusElement(fieldId(line.key, "quantity"), true);
    } else if (event.key === "Delete") {
      event.preventDefault();
      dispatch({ type: "remove_line", key: line.key });
      // Stay on the line that takes its place, or go back to the search.
      requestAnimationFrame(() => {
        const rows = document.querySelectorAll<HTMLTableRowElement>("[data-editor-line]");
        const next = rows[Math.min(index, rows.length - 1)];
        if (next) next.focus();
        else onLeave();
      });
    } else if (event.key === "Escape") {
      event.preventDefault();
      onLeave();
    } else if (/^[0-9]$/.test(event.key)) {
      event.preventDefault();
      dispatch({ type: "set_quantity", key: line.key, text: event.key });
      requestAnimationFrame(() => focusElement(fieldId(line.key, "quantity")));
    }
  }

  function onCellKeyDown(event: React.KeyboardEvent<HTMLInputElement>, index: number, field: Field) {
    const line = lines[index]!;
    if (event.key === "Enter" && field === "quantity" && totals.views[index]?.ambiguity) {
      // "1.250" for an article sold by kg: Enter confirms the thousands reading (shown below).
      event.preventDefault();
      event.stopPropagation();
      dispatch({ type: "confirm_quantity", key: line.key, text: line.quantityText });
      return;
    }
    if (event.key === "Enter" || event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      if (field === "price" && line.priceText !== null && line.priceText.trim() === "") {
        dispatch({ type: "reset_price", key: line.key });
      }
      focusRow(index);
    } else if (event.key === "ArrowUp" || event.key === "ArrowDown") {
      event.preventDefault();
      move(index, event.key, field);
    }
  }

  if (lines.length === 0) {
    return (
      <div className="rounded-xl border border-dashed px-4 py-8 text-center text-sm text-muted-foreground">
        {origin ? t("counter.lines.emptyOrigin") : t("counter.lines.empty")}
      </div>
    );
  }

  const priceHeader =
    state.convention === "gross" ? t("counter.lines.columns.priceGross") : t("counter.lines.columns.priceNet");
  const amountHeader =
    state.convention === "gross" ? t("counter.lines.columns.amountGross") : t("counter.lines.columns.amountNet");

  return (
    <div className="overflow-x-auto rounded-xl ring-1 ring-foreground/10">
      <table className="w-full min-w-[56rem] text-sm">
        <thead className="bg-muted/40 text-xs text-muted-foreground">
          <tr className="[&>th]:px-2 [&>th]:py-2 [&>th]:font-medium">
            <th className="w-8 text-right">#</th>
            <th className="w-28 text-left">{t("counter.lines.columns.code")}</th>
            <th className="text-left">{t("counter.lines.columns.description")}</th>
            <th className="w-28 text-right">{t("counter.lines.columns.quantity")}</th>
            <th className="w-16 text-left">{t("counter.lines.columns.unit")}</th>
            <th className="w-32 text-right">{priceHeader}</th>
            <th className="w-20 text-right">{t("counter.lines.columns.discount")}</th>
            <th className="w-32 text-right">{amountHeader}</th>
            <th className="w-20 text-right">{t("counter.lines.columns.stock")}</th>
            <th className="w-10">
              <span className="sr-only">{t("counter.lines.remove")}</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {lines.map((line, index) => {
            const view = totals.views[index]!;
            const amount = totals.lineAmounts[index];
            const gross = totals.grossAmounts[index];
            const invalid = (issue: LineIssue) => (view.issues.includes(issue) ? true : undefined);
            const priceValue =
              line.priceText ?? (view.shownUnitPrice === null ? "" : formatDecimal(view.shownUnitPrice, 2));
            return (
              <tr
                key={line.key}
                id={rowElementId(line.key)}
                data-editor-line=""
                tabIndex={-1}
                aria-label={t("counter.lines.rowLabel", { index: index + 1, description: line.article.description })}
                className={cn(
                  "border-t align-top outline-none focus:bg-accent/60 focus:ring-2 focus:ring-ring focus:ring-inset",
                  view.issues.length > 0 && "bg-destructive/5",
                )}
                onKeyDown={(event) => onRowKeyDown(event, index)}
              >
                <td className="px-2 py-2 text-right text-muted-foreground tabular-nums">{index + 1}</td>
                <td className="px-2 py-2 font-mono text-xs whitespace-nowrap">{line.article.code}</td>
                <td className="px-2 py-2">
                  <p className="break-words">{line.origin?.description ?? line.article.description}</p>
                  {view.issues.length > 0 ? (
                    <p className="mt-0.5 text-xs font-medium text-destructive">
                      {view.issues
                        .map((issue) =>
                          t(ISSUE_KEYS[issue], {
                            max: line.origin ? formatQuantity(line.origin.maxQuantity) : "",
                          }),
                        )
                        .join(" ")}
                    </p>
                  ) : null}
                  {origin && line.origin ? (
                    <p className="mt-0.5 text-xs text-muted-foreground">
                      {t("counter.lines.remaining", { quantity: formatQuantity(line.origin.maxQuantity) })}
                    </p>
                  ) : null}
                </td>
                <td className="px-2 py-1.5">
                  <input
                    id={fieldId(line.key, "quantity")}
                    aria-label={t("counter.lines.columns.quantity")}
                    aria-describedby={`${fieldId(line.key, "quantity")}-echo`}
                    aria-invalid={
                      invalid("invalid_quantity") ?? invalid("ambiguous_quantity") ?? invalid("quantity_exceeds_remaining")
                    }
                    inputMode="decimal"
                    autoComplete="off"
                    disabled={disabled}
                    className={cellInput}
                    value={line.quantityText}
                    onChange={(event) => dispatch({ type: "set_quantity", key: line.key, text: event.target.value })}
                    onKeyDown={(event) => onCellKeyDown(event, index, "quantity")}
                  />
                  {/* What the quantity was read as, so "1.000" vs "1,000" is never a surprise. */}
                  <p
                    id={`${fieldId(line.key, "quantity")}-echo`}
                    className={cn(
                      "mt-0.5 text-right text-[0.7rem] tabular-nums",
                      view.ambiguity ? "font-medium text-destructive" : "text-muted-foreground",
                    )}
                  >
                    {view.ambiguity
                      ? t("counter.lines.ambiguousHint", {
                          decimal: formatQuantity(view.ambiguity.decimal),
                          thousands: formatQuantity(view.ambiguity.thousands),
                          decimalTyped: formatQuantity(view.ambiguity.decimal),
                        })
                      : view.quantity !== null
                        ? quantityEcho(view.quantity, line.article.unitCode)
                        : null}
                  </p>
                </td>
                <td className="px-2 py-2 text-muted-foreground">{unitText(line.article.unitCode)}</td>
                <td className="px-2 py-1.5 text-right">
                  {origin ? (
                    <span className="inline-block pt-1.5 tabular-nums" title={t("counter.lines.lockedHint")}>
                      {view.shownUnitPrice === null ? "—" : formatMoney(view.shownUnitPrice)}
                    </span>
                  ) : (
                    <div className="flex flex-col items-end gap-0.5">
                      <input
                        id={fieldId(line.key, "price")}
                        aria-label={priceHeader}
                        aria-invalid={invalid("invalid_price") ?? invalid("no_price")}
                        inputMode="decimal"
                        autoComplete="off"
                        disabled={disabled}
                        className={cn(cellInput, view.priceOverridden && "border-amber-500 bg-amber-50")}
                        value={priceValue}
                        onChange={(event) => dispatch({ type: "set_price", key: line.key, text: event.target.value })}
                        onBlur={() => {
                          if (line.priceText !== null && line.priceText.trim() === "") {
                            dispatch({ type: "reset_price", key: line.key });
                          } else if (line.priceText !== null) {
                            // "48000" reads "48.000,00" once the cell is left (T21).
                            const formatted = formatTypedPrice(line.priceText);
                            if (formatted !== line.priceText) {
                              dispatch({ type: "set_price", key: line.key, text: formatted });
                            }
                          }
                        }}
                        onKeyDown={(event) => onCellKeyDown(event, index, "price")}
                      />
                      {view.priceOverridden ? (
                        <button
                          type="button"
                          tabIndex={-1}
                          className="text-[0.7rem] font-medium text-amber-800 underline-offset-2 hover:underline"
                          onClick={() => dispatch({ type: "reset_price", key: line.key })}
                        >
                          {t("counter.lines.priceOverridden")}
                        </button>
                      ) : null}
                      {view.priceOverridden && state.convention === "gross" && view.shownUnitPrice !== null ? (
                        // Net prices have 2 decimals: some typed prices with VAT cannot be invoiced exactly.
                        <p
                          role={view.typedDiffers ? "status" : undefined}
                          className={cn(
                            "max-w-48 text-right text-[0.7rem] leading-tight tabular-nums",
                            view.typedDiffers ? "rounded bg-amber-100 px-1 font-semibold text-amber-950" : "text-muted-foreground",
                          )}
                        >
                          {view.typedDiffers && view.typedPrice !== null
                            ? t("counter.lines.invoicedPriceDiffers", {
                                price: formatMoney(view.shownUnitPrice),
                                typed: formatMoney(view.typedPrice),
                                total: gross == null ? "—" : formatMoney(gross),
                              })
                            : t("counter.lines.invoicedPrice", {
                                price: formatMoney(view.shownUnitPrice),
                                total: gross == null ? "—" : formatMoney(gross),
                              })}
                        </p>
                      ) : null}
                    </div>
                  )}
                </td>
                <td className="px-2 py-1.5 text-right">
                  {origin ? (
                    <span className="inline-block pt-1.5 tabular-nums" title={t("counter.lines.lockedHint")}>
                      {view.discountPct === null || view.discountPct === "0.00" ? "—" : formatPercentage(view.discountPct)}
                    </span>
                  ) : (
                    <input
                      id={fieldId(line.key, "discount")}
                      aria-label={t("counter.lines.columns.discount")}
                      aria-invalid={invalid("invalid_discount")}
                      inputMode="decimal"
                      autoComplete="off"
                      placeholder="0"
                      disabled={disabled}
                      className={cellInput}
                      value={line.discountText}
                      onChange={(event) => dispatch({ type: "set_discount", key: line.key, text: event.target.value })}
                      onKeyDown={(event) => onCellKeyDown(event, index, "discount")}
                    />
                  )}
                </td>
                <td className="px-2 py-2 text-right font-medium tabular-nums whitespace-nowrap">
                  {amount == null ? <span className="text-muted-foreground">—</span> : formatMoney(amount)}
                </td>
                <td className="px-2 py-2 text-right">
                  <StockText stock={line.article.stock} wanted={view.quantity} />
                </td>
                <td className="px-1 py-1.5 text-center">
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    tabIndex={-1}
                    disabled={disabled}
                    aria-label={t("counter.lines.remove")}
                    title={t("counter.lines.removeHint")}
                    onClick={() => dispatch({ type: "remove_line", key: line.key })}
                  >
                    <Trash2 aria-hidden="true" />
                  </Button>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
