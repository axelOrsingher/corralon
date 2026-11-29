import { formatDocNumber } from "@/domain/customer";
import {
  type DiffStatus,
  type ImportDiff,
  type ImportDiffRowByKind,
  type ImportKind,
  type ImportRowError,
  type ImportRowWarning,
  importFields,
  importRowErrorKey,
  importRowWarningKey,
  UNIT_CODES,
  type UnitCode,
} from "@/domain/import";
import { formatMoney, formatPercentage, formatQuantity, toDecimal } from "@/domain/money";
import { t } from "@/i18n/es";
import type { ImportPreview } from "@/server/services/imports";

import type { PreviewChangeView, PreviewRowView, PreviewView } from "./view-types";

/**
 * Turns an `ImportPreview` (the whole diff, possibly thousands of rows) into what the browser
 * shows: Spanish messages, es-AR numbers, and a bounded number of rows per status so the
 * payload and the DOM stay small. The summary always counts every row.
 */

export const PREVIEW_ROWS_PER_STATUS = 500;
export const MISSING_LIMIT = 500;

function specOf(kind: ImportKind, field: string) {
  return importFields(kind).find((spec) => spec.key === field);
}

export function fieldLabel(kind: ImportKind, field: string): string {
  const spec = specOf(kind, field);
  return spec === undefined ? field : t(spec.labelKey);
}

function isUnitCode(value: string): value is UnitCode {
  return (UNIT_CODES as readonly string[]).includes(value);
}

/** A stored value of a field as the user reads it. */
export function formatFieldValue(kind: ImportKind, field: string, value: string | null): string | null {
  if (value === null) return null;
  switch (specOf(kind, field)?.type) {
    case "cost":
    case "amount":
      return formatMoney(value);
    case "quantity":
      return formatQuantity(value);
    case "vat_rate":
      return formatPercentage(value);
    case "unit":
      return isUnitCode(value) ? t(`importer.units.${value}`) : value;
    case "vat_condition":
      return value === "vat_registered" ||
        value === "monotax" ||
        value === "final_consumer" ||
        value === "vat_exempt"
        ? t(`customers.vatConditions.${value}`)
        : value;
    case "doc_type":
      return value === "cuit" || value === "dni" ? t(`customers.docShort.${value}`) : value;
    case "doc_number":
      return formatDocNumber(value.length === 11 ? "cuit" : "dni", value);
    default:
      return value;
  }
}

function message(
  kind: ImportKind,
  entry: ImportRowError | ImportRowWarning,
  text: string,
): string {
  return entry.field === null ? text : `${fieldLabel(kind, entry.field)}: ${text}`;
}

function errorText(kind: ImportKind, error: ImportRowError): string {
  return message(kind, error, t(importRowErrorKey(error.code), error.params));
}

function warningText(kind: ImportKind, warning: ImportRowWarning): string {
  return message(kind, warning, t(importRowWarningKey(warning.code), warning.params));
}

/** "+8,5 %" */
function signedPct(pct: string | null): string | null {
  return pct === null ? null : formatPercentage(pct, { signed: true });
}

/** "+$ 1.250,50", "-3,5" */
function signedDelta(value: string, money: boolean): string {
  const formatted = money ? formatMoney(value) : formatQuantity(value);
  return toDecimal(value).isPositive() && !toDecimal(value).isZero() ? `+${formatted}` : formatted;
}

/** Identifying cells and description of a row, read from the file as it is. */
const KEY_FIELDS: Record<ImportKind, { key: string[]; label: string[] }> = {
  articles: { key: ["code"], label: ["description"] },
  supplier_price_list: { key: ["supplier_code", "code"], label: ["description"] },
  customers: { key: ["doc_number"], label: ["legal_name"] },
  opening_account_balances: { key: ["doc_number"], label: [] },
  opening_stock: { key: ["code"], label: [] },
  opening_stockpile: { key: ["doc_number"], label: ["code"] },
};

type AnyDiffRow = ImportDiffRowByKind[ImportKind];

function changesOf(
  kind: ImportKind,
  row: { changes: readonly { field: string; old: string | null; new: string | null }[] },
): PreviewChangeView[] {
  return row.changes.map((change) => ({
    label: fieldLabel(kind, change.field),
    old: formatFieldValue(kind, change.field, change.old),
    new: formatFieldValue(kind, change.field, change.new),
  }));
}

/** For a new row: the values it is created with. */
function created(kind: ImportKind, values: [string, string | null][]): PreviewChangeView[] {
  return values
    .filter(([, value]) => value !== null && value !== "")
    .map(([field, value]) => ({
      label: fieldLabel(kind, field),
      old: null,
      new: formatFieldValue(kind, field, value),
    }));
}

function detailOf(kind: ImportKind, row: AnyDiffRow): Pick<PreviewRowView, "changes" | "variation"> & {
  label?: string;
} {
  switch (kind) {
    case "articles": {
      const article = row as ImportDiffRowByKind["articles"];
      if (article.status === "new" && article.after !== null) {
        const after = article.after;
        return {
          changes: created(kind, [
            ["cost", after.cost],
            ["unit", after.unit],
            ["vat_rate", after.vatRate],
            ["category", after.category],
            ["supplier", after.supplier],
            ["supplier_code", after.supplierCode],
          ]),
          variation: null,
        };
      }
      return { changes: changesOf(kind, article), variation: signedPct(article.costChangePct) };
    }
    case "supplier_price_list": {
      const price = row as ImportDiffRowByKind["supplier_price_list"];
      const label =
        price.articleCode === null ? undefined : `${price.articleCode} · ${price.articleDescription ?? ""}`;
      const changes: PreviewChangeView[] =
        price.oldCost === null || price.newCost === null
          ? []
          : [
              {
                label: fieldLabel(kind, "cost"),
                old: formatMoney(price.oldCost),
                new: formatMoney(price.newCost),
              },
            ];
      return { label, changes, variation: signedPct(price.costChangePct) };
    }
    case "customers": {
      const customer = row as ImportDiffRowByKind["customers"];
      if (customer.status === "new" && customer.after !== null) {
        const after = customer.after;
        return {
          changes: created(kind, [
            ["vat_condition", after.vatCondition],
            ["doc_type", after.docType],
            ["price_list", after.priceList],
            ["phone", after.phone],
            ["email", after.email],
            ["address", after.address],
          ]),
          variation: null,
        };
      }
      return { changes: changesOf(kind, customer), variation: null };
    }
    case "opening_account_balances":
    case "opening_stock":
    case "opening_stockpile": {
      const opening = row as ImportDiffRowByKind["opening_stock"];
      const field = kind === "opening_account_balances" ? "amount" : "quantity";
      if (opening.target === null) return { changes: [], variation: null };
      return {
        changes: [
          {
            label: fieldLabel(kind, field),
            old: formatFieldValue(kind, field, opening.current),
            new: formatFieldValue(kind, field, opening.target),
          },
        ],
        variation:
          opening.delta === null || toDecimal(opening.delta).isZero()
            ? null
            : signedDelta(opening.delta, kind === "opening_account_balances"),
      };
    }
  }
}

/** "A", "A y B", "A, B y C". */
export function joinWithAnd(items: readonly string[]): string {
  if (items.length <= 1) return items.join("");
  return `${items.slice(0, -1).join(", ")}${t("importer.and")}${items.at(-1)}`;
}

export function buildPreviewView(
  preview: ImportPreview,
  kind: ImportKind,
  replaceWithOperations = false,
): PreviewView {
  const diff = preview.diff as ImportDiff;
  const { sheet } = preview;
  const indexByRow = new Map(sheet.rowNumbers.map((rowNumber, index) => [rowNumber, index]));
  const mapping = KEY_FIELDS[kind];
  const columns = preview.mapping as Record<string, number | undefined>;
  const cell = (rowNumber: number, fields: string[]) => {
    const row = sheet.rows[indexByRow.get(rowNumber) ?? -1] ?? [];
    return fields
      .map((field) => {
        const column = columns[field];
        return column === undefined ? "" : (row[column] ?? "").trim();
      })
      .filter((text) => text !== "")
      .join(" · ");
  };

  const shown = new Map<DiffStatus, number>();
  const rows: PreviewRowView[] = [];
  for (const row of diff.rows as AnyDiffRow[]) {
    const count = (shown.get(row.status) ?? 0) + 1;
    shown.set(row.status, count);
    if (count > PREVIEW_ROWS_PER_STATUS) continue;
    const detail = detailOf(kind, row);
    rows.push({
      rowNumber: row.rowNumber,
      status: row.status,
      key: cell(row.rowNumber, mapping.key),
      label: detail.label ?? cell(row.rowNumber, mapping.label),
      changes: detail.changes,
      variation: detail.variation,
      errors: row.errors.map((error) => errorText(kind, error)),
      warnings: row.warnings.map((warning) => warningText(kind, warning)),
    });
  }

  const { summary } = diff;
  return {
    kind,
    fingerprint: preview.fingerprint,
    summary: {
      total: summary.total,
      new: summary.new,
      changed: summary.changed,
      unchanged: summary.unchanged,
      error: summary.error,
      unmatched: summary.unmatched,
      withWarnings: summary.withWarnings,
      skippedRows: preview.skippedRows,
      averageCostChangePct: signedPct(summary.averageCostChangePct),
      newCategories: summary.newCategories,
      newSuppliers: summary.newSuppliers,
      similarNames: summary.similarNames,
      withOperations: summary.withOperations,
      replaceWithOperations,
    },
    rows,
    missingFromFile: summary.missingFromFile
      .slice(0, MISSING_LIMIT)
      .map(({ code, description, supplierCode }) => ({ code, description, supplierCode })),
    missingTotal: summary.missingFromFile.length,
    needsDecimalSeparator: preview.needsDecimalSeparator,
  };
}
