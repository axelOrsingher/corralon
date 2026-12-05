import Form from "next/form";
import Link from "next/link";

import { DocumentListTable, ListSearchKeys } from "@/components/documents/document-list-table";
import { Kbd } from "@/components/documents/kbd";
import { PendingBanner } from "@/components/documents/pending-banner";
import { DateHint, NativeSelect } from "@/components/form/field";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { formatIsoDate, isIsoDate } from "@/domain/dates";
import { DOCUMENT_STATUSES, type DocumentStatus, type DocumentType } from "@/domain/types";
import { t } from "@/i18n/es";
import { firstValue, parseRouteId } from "@/lib/params";
import { requireArea } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import { getCounterCustomer } from "@/server/services/counter";
import { listDeliveredNotInvoiced, quoteInvoicingLines } from "@/server/services/stock";
import { quoteProgress } from "@/domain/quote-progress";
import { documentLabel, listDocuments, listPendingAuthorizations } from "@/server/services/documents";

import { receiptPath } from "../cuenta-corriente/paths";

import { DOCUMENTS_BASE_PATH, type DocumentListQuery, documentListPath, documentPath, editorPath } from "./paths";

/** Types the counter works with in Vuelta 1 (orders and debit notes are out, DECISIONES 16). */
const LIST_TYPES = ["quote", "invoice", "delivery_note", "credit_note", "receipt"] as const satisfies readonly DocumentType[];
const SEARCH_ID = "documents-search";

export default async function CounterDocumentsPage({ searchParams }: PageProps<"/mostrador/comprobantes">) {
  await requireArea("counter");
  const params = await searchParams;
  const typeParam = firstValue(params.tipo);
  const statusParam = firstValue(params.estado);
  const type = LIST_TYPES.find((value) => value === typeParam);
  const status = DOCUMENT_STATUSES.find((value) => value === statusParam) as DocumentStatus | undefined;
  const q = firstValue(params.q).trim().slice(0, 100);
  const from = isIsoDate(firstValue(params.desde)) ? firstValue(params.desde) : undefined;
  const to = isIsoDate(firstValue(params.hasta)) ? firstValue(params.hasta) : undefined;
  const customerId = parseRouteId(firstValue(params.cliente)) ?? undefined;
  const requestedPage = Number.parseInt(firstValue(params.pagina), 10);

  const db = getDb();
  const [list, pending, customer, notInvoiced, drafts] = await Promise.all([
    listDocuments(db, {
      type,
      status,
      customerId,
      dateFrom: from,
      dateTo: to,
      search: q,
      page: Number.isFinite(requestedPage) ? requestedPage : 1,
    }),
    listPendingAuthorizations(db),
    customerId === undefined ? Promise.resolve(null) : getCounterCustomer(db, customerId),
    listDeliveredNotInvoiced(db, customerId === undefined ? {} : { customerId }),
    // Saved drafts, so they do not pile up unseen (DECISIONES 89).
    listDocuments(db, { status: "draft", customerId, pageSize: 1 }),
  ]);
  // Derived "Facturado" / "Facturado parcial" of the issued quotes of this page (T21).
  const quoteLines = await quoteInvoicingLines(
    db,
    list.rows.filter((row) => row.type === "quote" && row.status === "issued").map((row) => row.id),
  );

  const query: DocumentListQuery = { type, status, q, from, to, customerId };
  const filtered = Boolean(type || status || q || from || to || customerId);
  const rows = list.rows.map((row) => ({
    progress: quoteProgress(row.type, row.status, quoteLines.get(row.id) ?? []),
    id: row.id,
    // Receipts have their own screen (T16).
    href: row.type === "receipt" ? receiptPath(row.id) : documentPath(row.id),
    label: documentLabel(row),
    date: row.date,
    customerName: row.customerName,
    status: row.status,
    total: row.total,
    isStockpile: row.isStockpile,
  }));

  return (
    <main className="flex w-full max-w-6xl flex-1 flex-col gap-4 p-4 md:p-8">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold tracking-tight">{t("documents.title")}</h1>
        <Link
          href={customerId === undefined ? editorPath() : editorPath({ customerId })}
          className={buttonVariants({ size: "lg" })}
        >
          {t("nav.items.newDocument")}
        </Link>
      </header>

      {pending.length > 0 ? (
        <PendingBanner count={pending.length} listHref={documentListPath({ status: "pending_cae" })} />
      ) : null}

      {drafts.total > 0 && status !== "draft" ? (
        <p className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border px-4 py-3 text-sm">
          <span className="font-medium">
            {drafts.total === 1 ? t("documents.drafts.one") : t("documents.drafts.many", { count: drafts.total })}
          </span>
          <span className="text-muted-foreground">{t("documents.drafts.hint")}</span>
          <Link
            href={documentListPath({ status: "draft", customerId })}
            className="font-medium underline underline-offset-4"
          >
            {t("documents.drafts.show")}
          </Link>
        </p>
      ) : null}

      {notInvoiced.length > 0 ? (
        <details className="rounded-xl border px-4 py-3 text-sm">
          <summary className="cursor-pointer font-medium">
            {notInvoiced.length === 1
              ? t("documents.notInvoiced.one")
              : t("documents.notInvoiced.many", { count: notInvoiced.length })}{" "}
            <span className="font-normal text-muted-foreground">{t("documents.notInvoiced.hint")}</span>
          </summary>
          <ul className="mt-2 flex flex-col gap-1">
            {notInvoiced.slice(0, 20).map((note) => (
              <li key={note.deliveryNoteId} className="flex flex-wrap gap-x-3">
                <Link href={documentPath(note.deliveryNoteId)} className="font-medium underline-offset-4 hover:underline">
                  {documentLabel({ type: "delivery_note", letter: "X", pointOfSale: note.pointOfSale, number: note.number })}
                </Link>
                <span className="tabular-nums text-muted-foreground">{formatIsoDate(note.date)}</span>
                <span className="break-words">{note.customerName}</span>
              </li>
            ))}
          </ul>
        </details>
      ) : null}

      <Form key={JSON.stringify([q, type, status, from, to, customerId])} action={DOCUMENTS_BASE_PATH} className="flex flex-wrap items-end gap-2" role="search">
        {customerId !== undefined ? <input type="hidden" name="cliente" value={customerId} /> : null}
        <div className="flex min-w-0 flex-1 basis-64 flex-col gap-1">
          <label htmlFor={SEARCH_ID} className="text-xs font-medium text-muted-foreground">
            {t("documents.filters.search")}
          </label>
          <Input
            id={SEARCH_ID}
            name="q"
            type="search"
            defaultValue={q}
            placeholder={t("documents.filters.searchPlaceholder")}
            autoFocus
            autoComplete="off"
            className="h-9"
          />
        </div>
        <div className="flex flex-col gap-1">
          <label htmlFor="documents-type" className="text-xs font-medium text-muted-foreground">
            {t("documents.filters.type")}
          </label>
          <NativeSelect id="documents-type" name="tipo" defaultValue={type ?? ""} className="w-44">
            <option value="">{t("documents.filters.all")}</option>
            {LIST_TYPES.map((value) => (
              <option key={value} value={value}>
                {t(`pdf.documentNames.${value}`)}
              </option>
            ))}
          </NativeSelect>
        </div>
        <div className="flex flex-col gap-1">
          <label htmlFor="documents-status" className="text-xs font-medium text-muted-foreground">
            {t("documents.filters.status")}
          </label>
          <NativeSelect id="documents-status" name="estado" defaultValue={status ?? ""} className="w-44">
            <option value="">{t("documents.filters.all")}</option>
            {DOCUMENT_STATUSES.map((value) => (
              <option key={value} value={value}>
                {t(`documents.statuses.${value}`)}
              </option>
            ))}
          </NativeSelect>
        </div>
        <div className="flex flex-col gap-1">
          <label htmlFor="documents-from" className="text-xs font-medium text-muted-foreground">
            {t("documents.filters.from")}
            <DateHint />
          </label>
          <Input id="documents-from" name="desde" type="date" defaultValue={from} className="h-9 w-40" />
        </div>
        <div className="flex flex-col gap-1">
          <label htmlFor="documents-to" className="text-xs font-medium text-muted-foreground">
            {t("documents.filters.to")}
            <DateHint />
          </label>
          <Input id="documents-to" name="hasta" type="date" defaultValue={to} className="h-9 w-40" />
        </div>
        <Button type="submit" variant="outline" size="lg">
          {t("documents.filters.submit")}
        </Button>
        {filtered ? (
          <Link href={DOCUMENTS_BASE_PATH} className={buttonVariants({ variant: "ghost", size: "lg" })}>
            {t("documents.filters.clear")}
          </Link>
        ) : null}
      </Form>
      <ListSearchKeys inputId={SEARCH_ID} />

      {customer ? (
        <p className="text-sm">
          {t("documents.filters.customer", { name: customer.legalName })}{" "}
          <Link href={documentListPath({ ...query, customerId: undefined })} className="underline underline-offset-4">
            {t("documents.filters.removeCustomer")}
          </Link>
        </p>
      ) : null}

      <p className="flex items-center gap-2 text-xs text-muted-foreground">
        <Kbd>↓</Kbd> <Kbd>↑</Kbd> <Kbd>Enter</Kbd> {t("documents.keysHint")}
      </p>

      {rows.length === 0 ? (
        <p className="py-8 text-center text-muted-foreground">
          {filtered ? t("documents.emptyFiltered") : t("documents.empty")}
        </p>
      ) : (
        <DocumentListTable rows={rows} searchInputId={SEARCH_ID} />
      )}

      <footer className="flex flex-wrap items-center justify-between gap-3 text-sm text-muted-foreground">
        <span>{list.total === 1 ? t("documents.countOne") : t("documents.count", { count: list.total })}</span>
        {list.pageCount > 1 ? (
          <nav aria-label={t("customers.pagination.label")} className="flex items-center gap-2">
            {list.page > 1 ? (
              <Link href={documentListPath({ ...query, page: list.page - 1 })} className={buttonVariants({ variant: "outline" })}>
                {t("customers.pagination.previous")}
              </Link>
            ) : null}
            <span>{t("customers.pagination.page", { page: list.page, pages: list.pageCount })}</span>
            {list.page < list.pageCount ? (
              <Link href={documentListPath({ ...query, page: list.page + 1 })} className={buttonVariants({ variant: "outline" })}>
                {t("customers.pagination.next")}
              </Link>
            ) : null}
          </nav>
        ) : null}
      </footer>
    </main>
  );
}
