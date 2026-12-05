"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef } from "react";

import { formatIsoDate } from "@/domain/dates";
import { formatMoney } from "@/domain/money";
import type { QuoteProgress } from "@/domain/quote-progress";
import type { DocumentStatus } from "@/domain/types";
import { t } from "@/i18n/es";

import { moveHighlight } from "./editor-state";
import { DocumentStatusBadge, QuoteProgressBadge } from "./status-badge";

export interface DocumentListRow {
  id: number;
  href: string;
  label: string;
  date: string;
  customerName: string;
  status: DocumentStatus;
  total: string;
  isStockpile: boolean;
  /** Derived state of an issued quote ("Facturado" / "Facturado parcial"); null otherwise. */
  progress?: QuoteProgress | null;
}

/**
 * The documents of the list, keyboard navigable: ArrowDown from the search enters the table,
 * ArrowUp / ArrowDown move, Enter opens (the rows are links), ArrowUp from the first row goes
 * back to the search.
 */
export function DocumentListTable({ rows, searchInputId }: { rows: DocumentListRow[]; searchInputId: string }) {
  const router = useRouter();
  const tableRef = useRef<HTMLTableElement>(null);

  function rowLinks(): HTMLAnchorElement[] {
    return Array.from(tableRef.current?.querySelectorAll<HTMLAnchorElement>("[data-row-link]") ?? []);
  }

  function onKeyDown(event: React.KeyboardEvent<HTMLTableElement>) {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const links = rowLinks();
    const index = links.findIndex((link) => link === document.activeElement);
    if (index < 0) return;
    event.preventDefault();
    if (event.key === "ArrowUp" && index === 0) {
      document.getElementById(searchInputId)?.focus();
      return;
    }
    links[moveHighlight(index, links.length, event.key)]?.focus();
  }

  return (
    <div className="overflow-x-auto rounded-xl ring-1 ring-foreground/10">
      <table ref={tableRef} className="w-full min-w-[48rem] text-sm" onKeyDown={onKeyDown} id="documents-table">
        <thead className="bg-muted/40 text-xs text-muted-foreground">
          <tr className="[&>th]:px-3 [&>th]:py-2 [&>th]:text-left [&>th]:font-medium">
            <th>{t("documents.columns.document")}</th>
            <th>{t("documents.columns.date")}</th>
            <th>{t("documents.columns.customer")}</th>
            <th>{t("documents.columns.status")}</th>
            <th className="text-right!">{t("documents.columns.total")}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr
              key={row.id}
              className="cursor-pointer border-t hover:bg-muted/40 has-focus-visible:bg-accent"
              onClick={() => router.push(row.href)}
            >
              <td className="px-3 py-2">
                <Link
                  href={row.href}
                  data-row-link=""
                  className="font-medium outline-none underline-offset-4 hover:underline focus-visible:underline focus-visible:ring-2 focus-visible:ring-ring rounded-sm"
                >
                  {row.label}
                </Link>
                {row.isStockpile ? (
                  <span className="ml-2 text-xs font-medium text-sky-800">{t("documents.stockpile")}</span>
                ) : null}
              </td>
              <td className="px-3 py-2 tabular-nums">{formatIsoDate(row.date)}</td>
              <td className="max-w-80 px-3 py-2 break-words">{row.customerName}</td>
              <td className="px-3 py-2">
                <span className="flex flex-wrap gap-1">
                  <DocumentStatusBadge status={row.status} />
                  {row.progress ? <QuoteProgressBadge progress={row.progress} /> : null}
                </span>
              </td>
              <td className="px-3 py-2 text-right tabular-nums">{formatMoney(row.total)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** ArrowDown in the list's search box enters the table. */
export function ListSearchKeys({ inputId }: { inputId: string }) {
  useEffect(() => {
    const input = document.getElementById(inputId);
    if (input === null) return;
    function onKey(event: KeyboardEvent) {
      if (event.key !== "ArrowDown") return;
      const first = document.querySelector<HTMLElement>("#documents-table [data-row-link]");
      if (first) {
        event.preventDefault();
        first.focus();
      }
    }
    input.addEventListener("keydown", onKey);
    return () => input.removeEventListener("keydown", onKey);
  }, [inputId]);
  return null;
}
