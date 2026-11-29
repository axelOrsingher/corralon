"use client";

import { useState } from "react";

import { Button } from "@/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import type { DiffStatus } from "@/domain/import";
import { t } from "@/i18n/es";
import { cn } from "@/lib/utils";

import type { PreviewChangeView, PreviewRowView, PreviewView } from "./view-types";

const TAB_ORDER: readonly DiffStatus[] = ["changed", "new", "unchanged", "error", "unmatched"];
/** Rows rendered at once; the rest are behind the pagination. */
const PAGE_SIZE = 50;

function Change({ change }: { change: PreviewChangeView }) {
  const noValue = t("importer.preview.noValue");
  return (
    <div>
      <span className="text-muted-foreground">{change.label}: </span>
      {change.old === change.new || change.old === null ? (
        <span className="font-medium">{change.new ?? noValue}</span>
      ) : (
        <>
          <span className="text-muted-foreground line-through">{change.old}</span>
          {" → "}
          <span className="font-medium">{change.new ?? noValue}</span>
        </>
      )}
    </div>
  );
}

function RowsTable({ rows }: { rows: readonly PreviewRowView[] }) {
  return (
    <div className="rounded-xl ring-1 ring-foreground/10">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead className="w-0 text-right">{t("importer.preview.columns.row")}</TableHead>
            <TableHead>{t("importer.preview.columns.record")}</TableHead>
            <TableHead>{t("importer.preview.columns.change")}</TableHead>
            <TableHead className="text-right">{t("importer.preview.columns.variation")}</TableHead>
            <TableHead>{t("importer.preview.columns.messages")}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((row) => (
            <TableRow key={row.rowNumber} className="align-top">
              <TableCell className="text-right tabular-nums text-muted-foreground">
                {row.rowNumber}
              </TableCell>
              <TableCell className="max-w-80 min-w-48 whitespace-normal">
                {row.key ? <div className="font-mono text-xs">{row.key}</div> : null}
                {row.label ? <div>{row.label}</div> : null}
              </TableCell>
              <TableCell className="min-w-56 whitespace-normal text-sm tabular-nums">
                {row.changes.map((change) => (
                  <Change key={change.label} change={change} />
                ))}
              </TableCell>
              <TableCell className="text-right tabular-nums">{row.variation ?? ""}</TableCell>
              <TableCell className="max-w-96 min-w-48 whitespace-normal text-sm">
                {row.errors.map((error) => (
                  <div key={error} className="text-destructive">
                    {error}
                  </div>
                ))}
                {row.warnings.map((warning) => (
                  <div key={warning} className="text-amber-700">
                    {warning}
                  </div>
                ))}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

export function PreviewStep({
  preview,
  pending,
  abortOnErrors,
  onAbortOnErrors,
  onReplaceWithOperations,
  onConfirm,
  onRecompute,
  onBack,
  stale,
}: {
  preview: PreviewView;
  pending: boolean;
  abortOnErrors: boolean;
  onAbortOnErrors: (value: boolean) => void;
  /** Changes the request: the preview is computed again with the new choice. */
  onReplaceWithOperations: (value: boolean) => void;
  onConfirm: () => void;
  onRecompute: () => void;
  onBack: () => void;
  /** The last confirmation was refused as stale (`import_preview_stale`): offer to recompute. */
  stale: boolean;
}) {
  const { summary } = preview;
  const tabs = TAB_ORDER.filter(
    (status) => status !== "unmatched" || preview.kind === "supplier_price_list",
  );
  const [tab, setTab] = useState<DiffStatus>(
    () => tabs.find((status) => summary[status] > 0) ?? "changed",
  );
  const [page, setPage] = useState(1);

  const rows = preview.rows.filter((row) => row.status === tab);
  const pages = Math.max(Math.ceil(rows.length / PAGE_SIZE), 1);
  const current = Math.min(page, pages);
  const visible = rows.slice((current - 1) * PAGE_SIZE, current * PAGE_SIZE);
  const toApply = summary.new + summary.changed;

  return (
    <section aria-live="polite" className="flex flex-col gap-4">
      <h2 className="text-lg font-semibold">
        {t(`import.kinds.${preview.kind}`)} · {t("importer.preview.title")}
      </h2>

      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        <div className="rounded-xl p-3 ring-1 ring-foreground/10">
          <dt className="text-xs text-muted-foreground">{t("importer.preview.total")}</dt>
          <dd className="text-xl font-semibold tabular-nums">{summary.total}</dd>
        </div>
        {tabs.map((status) => (
          <div key={status} className="rounded-xl p-3 ring-1 ring-foreground/10">
            <dt className="text-xs text-muted-foreground">{t(`import.status.${status}`)}</dt>
            <dd
              className={cn(
                "text-xl font-semibold tabular-nums",
                status === "error" && summary.error > 0 && "text-destructive",
              )}
            >
              {summary[status]}
            </dd>
          </div>
        ))}
      </dl>

      <ul className="flex flex-col gap-1 text-sm">
        {summary.averageCostChangePct ? (
          <li className="font-medium">
            {t("importer.preview.average", { pct: summary.averageCostChangePct })}
          </li>
        ) : null}
        {summary.newCategories.length > 0 ? (
          <li>{t("importer.preview.newCategories", { names: summary.newCategories.join(", ") })}</li>
        ) : null}
        {summary.newSuppliers.length > 0 ? (
          <li>{t("importer.preview.newSuppliers", { names: summary.newSuppliers.join(", ") })}</li>
        ) : null}
        {summary.skippedRows > 0 ? (
          <li className="text-muted-foreground">
            {t("importer.preview.skipped", { count: summary.skippedRows })}
          </li>
        ) : null}
        {toApply === 0 ? <li>{t("importer.preview.nothingToChange")}</li> : null}
      </ul>

      {summary.similarNames.length > 0 ? (
        <div role="note" className="flex flex-col gap-1 rounded-xl bg-amber-50 p-3 text-sm ring-1 ring-amber-300">
          <p className="font-medium text-amber-900">{t("importer.preview.similar.title")}</p>
          <ul className="flex flex-col gap-0.5">
            {summary.similarNames.map((entry) => (
              <li key={`${entry.field}:${entry.name}`}>
                {t(`importer.preview.similar.${entry.field}`, {
                  name: entry.name,
                  existing: entry.existing.join(", "),
                })}
              </li>
            ))}
          </ul>
          <p className="text-muted-foreground">{t("importer.preview.similar.hint")}</p>
        </div>
      ) : null}

      {summary.withOperations > 0 ? (
        <div role="note" className="flex flex-col gap-2 rounded-xl bg-amber-50 p-3 text-sm ring-1 ring-amber-300">
          <p className="font-medium text-amber-900">
            {summary.withOperations === 1
              ? t("importer.preview.operations.warningOne")
              : t("importer.preview.operations.warning", { count: summary.withOperations })}
          </p>
          <p>{t("importer.preview.operations.replaceWarning")}</p>
          <label className="flex items-center gap-2 font-medium">
            <input
              type="checkbox"
              checked={summary.replaceWithOperations}
              disabled={pending}
              onChange={(event) => onReplaceWithOperations(event.target.checked)}
            />
            {t("importer.preview.operations.replace")}
          </label>
        </div>
      ) : null}

      <div role="tablist" className="flex flex-wrap gap-1 border-b border-foreground/10">
        {tabs.map((status) => (
          <button
            key={status}
            type="button"
            role="tab"
            aria-selected={tab === status}
            onClick={() => {
              setTab(status);
              setPage(1);
            }}
            className={cn(
              "-mb-px border-b-2 px-3 py-2 text-sm",
              tab === status
                ? "border-primary font-medium"
                : "border-transparent text-muted-foreground hover:text-foreground",
            )}
          >
            {t(`import.status.${status}`)} ({summary[status]})
          </button>
        ))}
      </div>

      {visible.length === 0 ? (
        <p className="py-4 text-sm text-muted-foreground">{t("importer.preview.empty")}</p>
      ) : (
        <RowsTable rows={visible} />
      )}

      {rows.length < summary[tab] ? (
        <p className="text-sm text-muted-foreground">
          {t("importer.preview.limited", { shown: rows.length, total: summary[tab] })}
        </p>
      ) : null}
      {pages > 1 ? (
        <nav className="flex items-center gap-2 text-sm">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={current <= 1}
            onClick={() => setPage(current - 1)}
          >
            {t("importer.preview.previous")}
          </Button>
          <span className="tabular-nums">
            {t("importer.preview.page", { page: current, pages })}
          </span>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={current >= pages}
            onClick={() => setPage(current + 1)}
          >
            {t("importer.preview.next")}
          </Button>
        </nav>
      ) : null}

      {preview.missingTotal > 0 ? (
        <details className="text-sm">
          <summary className="cursor-pointer font-medium">
            {t("importer.preview.missing.title", { count: preview.missingTotal })}
          </summary>
          <p className="mt-1 text-muted-foreground">{t("importer.preview.missing.hint")}</p>
          <ul className="mt-2 columns-1 gap-6 sm:columns-2">
            {preview.missingFromFile.map((article) => (
              <li key={article.code}>
                <span className="font-mono text-xs">{article.code}</span> {article.description}
                {article.supplierCode ? (
                  <span className="text-muted-foreground"> ({article.supplierCode})</span>
                ) : null}
              </li>
            ))}
          </ul>
          {preview.missingFromFile.length < preview.missingTotal ? (
            <p className="mt-1 text-muted-foreground">
              {t("importer.preview.missing.limited", { shown: preview.missingFromFile.length })}
            </p>
          ) : null}
        </details>
      ) : null}

      <div className="flex flex-col gap-3 border-t border-foreground/10 pt-4">
        {summary.error > 0 ? (
          <>
            <p className="text-sm">
              {summary.error === 1
                ? t("importer.preview.errorsSkippedOne")
                : t("importer.preview.errorsSkipped", { count: summary.error })}
            </p>
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={abortOnErrors}
                onChange={(event) => onAbortOnErrors(event.target.checked)}
              />
              {t("importer.preview.abortOnErrors")}
            </label>
          </>
        ) : null}
        <p className="text-sm text-muted-foreground">{t("importer.preview.recomputed")}</p>
        <div className="flex flex-wrap gap-2">
          {stale ? (
            <Button type="button" size="lg" onClick={onRecompute} disabled={pending}>
              {t("importer.preview.recompute")}
            </Button>
          ) : (
            <Button type="button" size="lg" onClick={onConfirm} disabled={pending}>
              {pending
                ? t("importer.preview.confirming")
                : toApply === 0
                  ? t("importer.preview.confirmNothing")
                  : t("importer.preview.confirm")}
            </Button>
          )}
          <Button type="button" size="lg" variant="ghost" onClick={onBack} disabled={pending}>
            {t("importer.preview.backToMapping")}
          </Button>
        </div>
      </div>
    </section>
  );
}
