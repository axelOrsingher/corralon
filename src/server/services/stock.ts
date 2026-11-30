import { and, asc, count, desc, eq, gte, inArray, lt, lte, or, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";

import { BUSINESS_TIME_ZONE, isIsoDate } from "@/domain/dates";
import { DomainError } from "@/domain/errors";
import { toDecimal, toQuantityString } from "@/domain/money";
import type {
  DocumentLetter,
  DocumentStatus,
  DocumentType,
  StockMovementReason,
} from "@/domain/types";
import {
  articles,
  currentStock,
  customers,
  documentItems,
  documents,
  stockMovements,
  units,
} from "@/server/db/schema";
import type { Db } from "@/server/db/types";

import { foldedContains, searchTerms } from "./search";

// Stock reads (T12; screens in T18). Stock is never stored: it is the `current_stock` view (sum
// of `stock_movements`), and the kardex is the list of those movements with a running balance.
// None of these reads return prices or amounts: the warehouse role uses them (T18).

export const STOCK_PAGE_SIZE = 50;
const MAX_PAGE_SIZE = 200;

interface Page {
  /** 1-based. */
  page?: number;
  pageSize?: number;
}

export interface Paged<T> {
  rows: T[];
  total: number;
  page: number;
  pageSize: number;
  pageCount: number;
}

function pageSizeOf(requested: number | undefined): number {
  return Math.min(Math.max(Math.trunc(requested ?? STOCK_PAGE_SIZE) || 1, 1), MAX_PAGE_SIZE);
}

function pageOf(requested: number | undefined, total: number, pageSize: number) {
  const pageCount = Math.max(Math.ceil(total / pageSize), 1);
  const page = Math.min(Math.max(Math.trunc(requested ?? 1) || 1, 1), pageCount);
  return { page, pageCount, offset: (page - 1) * pageSize };
}

function assertDateFilters(...dates: (string | undefined)[]): void {
  for (const date of dates) {
    if (date !== undefined && !isIsoDate(date)) throw new DomainError("invalid_date_filter");
  }
}

// ---------------------------------------------------------------------------------------------
// Current stock.
// ---------------------------------------------------------------------------------------------

export interface ArticleStock {
  articleId: number;
  code: string;
  description: string;
  unitCode: string;
  active: boolean;
  /** From `current_stock`, `numeric(18,3)` string; may be negative (DECISIONES 64). */
  quantity: string;
}

const stockColumns = {
  articleId: articles.id,
  code: articles.code,
  description: articles.description,
  unitCode: units.code,
  active: articles.active,
  quantity: currentStock.quantity,
};

function stockQuery(db: Db) {
  return db
    .select(stockColumns)
    .from(currentStock)
    .innerJoin(articles, eq(articles.id, currentStock.articleId))
    .innerJoin(units, eq(units.id, articles.unitId));
}

/** Current stock of one article (0.000 without movements); null when the article does not exist. */
export async function getStock(db: Db, articleId: number): Promise<ArticleStock | null> {
  const [row] = await stockQuery(db).where(eq(articles.id, articleId)).limit(1);
  return row ?? null;
}

export interface StockListFilters extends Page {
  /** Every word must appear in the code or the description (no case, no accents). */
  search?: string;
  /** Inactive articles are left out unless this is true. */
  includeInactive?: boolean;
  /** Only articles below zero. */
  onlyNegative?: boolean;
}

/** Current stock per article, sorted by code, paginated. */
export async function listStock(
  db: Db,
  filters: StockListFilters = {},
): Promise<Paged<ArticleStock>> {
  const conditions: SQL[] = [];
  for (const term of searchTerms(filters.search ?? "")) {
    const anyField = or(
      foldedContains(articles.code, term),
      foldedContains(articles.description, term),
    );
    if (anyField !== undefined) conditions.push(anyField);
  }
  if (!filters.includeInactive) conditions.push(eq(articles.active, true));
  if (filters.onlyNegative) conditions.push(lt(currentStock.quantity, "0"));
  const where = and(...conditions);

  const pageSize = pageSizeOf(filters.pageSize);
  const [totals] = await db
    .select({ total: count() })
    .from(currentStock)
    .innerJoin(articles, eq(articles.id, currentStock.articleId))
    .where(where);
  const total = totals?.total ?? 0;
  const { page, pageCount, offset } = pageOf(filters.page, total, pageSize);
  const rows = await stockQuery(db)
    .where(where)
    .orderBy(asc(articles.code), asc(articles.id))
    .limit(pageSize)
    .offset(offset);
  return { rows, total, page, pageSize, pageCount };
}

// ---------------------------------------------------------------------------------------------
// Kardex.
// ---------------------------------------------------------------------------------------------

export interface StockMovementRow {
  id: number;
  createdAt: Date;
  /** Day of the movement in Argentina, `YYYY-MM-DD`. */
  date: string;
  reason: StockMovementReason;
  /** Positive = in, negative = out. */
  quantity: string;
  /** Stock right after this movement (all movements of the article up to it, in order). */
  balance: string;
  document: {
    id: number;
    type: DocumentType;
    letter: DocumentLetter;
    pointOfSale: number;
    number: number | null;
    status: DocumentStatus;
    customerId: number;
    customerName: string;
  } | null;
}

export interface StockMovementFilters extends Page {
  articleId: number;
  /** Inclusive, `YYYY-MM-DD` (day in Argentina). */
  dateFrom?: string;
  dateTo?: string;
}

/**
 * Movements of one article, newest first, with the running balance after each one. The balance
 * is computed in SQL over ALL the movements of the article (window function ordered by
 * `created_at`, then id) before the date filter, so a filtered page still shows real balances.
 * Throws `invalid_date_filter`.
 */
export async function listStockMovements(
  db: Db,
  filters: StockMovementFilters,
): Promise<Paged<StockMovementRow>> {
  assertDateFilters(filters.dateFrom, filters.dateTo);
  const ledger = db
    .select({
      id: stockMovements.id,
      createdAt: stockMovements.createdAt,
      reason: stockMovements.reason,
      quantity: stockMovements.quantity,
      documentId: stockMovements.documentId,
      balance: sql<string>`(sum(${stockMovements.quantity}) over (order by ${stockMovements.createdAt}, ${stockMovements.id}))::numeric(18, 3)`.as(
        "balance",
      ),
      day: sql<string>`((${stockMovements.createdAt} at time zone ${BUSINESS_TIME_ZONE})::date)::text`.as(
        "day",
      ),
    })
    .from(stockMovements)
    .where(eq(stockMovements.articleId, filters.articleId))
    .as("ledger");

  const where = and(
    filters.dateFrom === undefined ? undefined : gte(ledger.day, filters.dateFrom),
    filters.dateTo === undefined ? undefined : lte(ledger.day, filters.dateTo),
  );
  const pageSize = pageSizeOf(filters.pageSize);
  const [totals] = await db.select({ total: count() }).from(ledger).where(where);
  const total = totals?.total ?? 0;
  const { page, pageCount, offset } = pageOf(filters.page, total, pageSize);

  const rows = await db
    .select({
      id: ledger.id,
      createdAt: ledger.createdAt,
      date: ledger.day,
      reason: ledger.reason,
      quantity: ledger.quantity,
      balance: ledger.balance,
      documentId: documents.id,
      documentType: documents.type,
      letter: documents.letter,
      pointOfSale: documents.pointOfSale,
      number: documents.number,
      status: documents.status,
      customerId: customers.id,
      customerName: customers.legalName,
    })
    .from(ledger)
    .leftJoin(documents, eq(documents.id, ledger.documentId))
    .leftJoin(customers, eq(customers.id, documents.customerId))
    .where(where)
    .orderBy(desc(ledger.createdAt), desc(ledger.id))
    .limit(pageSize)
    .offset(offset);

  return {
    rows: rows.map((row) => ({
      id: row.id,
      createdAt: row.createdAt,
      date: row.date,
      reason: row.reason,
      quantity: row.quantity,
      balance: row.balance,
      document:
        row.documentId === null
          ? null
          : {
              id: row.documentId,
              type: row.documentType!,
              letter: row.letter!,
              pointOfSale: row.pointOfSale!,
              number: row.number,
              status: row.status!,
              customerId: row.customerId!,
              customerName: row.customerName!,
            },
    })),
    total,
    page,
    pageSize,
    pageCount,
  };
}

// ---------------------------------------------------------------------------------------------
// Delivery notes for the warehouse.
// ---------------------------------------------------------------------------------------------

export interface DeliveryNoteSummary {
  id: number;
  pointOfSale: number;
  number: number | null;
  date: string;
  status: DocumentStatus;
  customerId: number;
  customerName: string;
  customerAddress: string | null;
  customerPhone: string | null;
  isStockpile: boolean;
  notes: string | null;
  itemCount: number;
  origin: {
    id: number;
    type: DocumentType;
    letter: DocumentLetter;
    pointOfSale: number;
    number: number | null;
    status: DocumentStatus;
  } | null;
}

export interface DeliveryNoteListFilters extends Page {
  /** One day (`YYYY-MM-DD`); shortcut for dateFrom = dateTo. */
  date?: string;
  dateFrom?: string;
  dateTo?: string;
  customerId?: number;
  status?: DocumentStatus;
}

/**
 * Delivery notes, newest first (date, then id), without amounts. Throws `invalid_date_filter`.
 */
export async function listDeliveryNotes(
  db: Db,
  filters: DeliveryNoteListFilters = {},
): Promise<Paged<DeliveryNoteSummary>> {
  assertDateFilters(filters.date, filters.dateFrom, filters.dateTo);
  const dateFrom = filters.date ?? filters.dateFrom;
  const dateTo = filters.date ?? filters.dateTo;
  const where = and(
    eq(documents.type, "delivery_note"),
    filters.status === undefined ? undefined : eq(documents.status, filters.status),
    filters.customerId === undefined ? undefined : eq(documents.customerId, filters.customerId),
    dateFrom === undefined ? undefined : gte(documents.date, dateFrom),
    dateTo === undefined ? undefined : lte(documents.date, dateTo),
  );
  const pageSize = pageSizeOf(filters.pageSize);
  const [totals] = await db.select({ total: count() }).from(documents).where(where);
  const total = totals?.total ?? 0;
  const { page, pageCount, offset } = pageOf(filters.page, total, pageSize);

  const origin = alias(documents, "origin");
  const rows = await db
    .select({
      id: documents.id,
      pointOfSale: documents.pointOfSale,
      number: documents.number,
      date: documents.date,
      status: documents.status,
      customerId: documents.customerId,
      customerName: customers.legalName,
      customerAddress: customers.address,
      customerPhone: customers.phone,
      isStockpile: documents.isStockpile,
      notes: documents.notes,
      itemCount: sql<number>`(select count(*)::int from ${documentItems} where ${documentItems.documentId} = ${documents.id})`,
      originId: origin.id,
      originType: origin.type,
      originLetter: origin.letter,
      originPointOfSale: origin.pointOfSale,
      originNumber: origin.number,
      originStatus: origin.status,
    })
    .from(documents)
    .innerJoin(customers, eq(customers.id, documents.customerId))
    .leftJoin(origin, eq(origin.id, documents.originId))
    .where(where)
    .orderBy(desc(documents.date), desc(documents.id))
    .limit(pageSize)
    .offset(offset);

  return {
    rows: rows.map(({ originId, originType, originLetter, originPointOfSale, originNumber, originStatus, ...row }) => ({
      ...row,
      itemCount: Number(row.itemCount),
      origin:
        originId === null
          ? null
          : {
              id: originId,
              type: originType!,
              letter: originLetter!,
              pointOfSale: originPointOfSale!,
              number: originNumber,
              status: originStatus!,
            },
    })),
    total,
    page,
    pageSize,
    pageCount,
  };
}

// ---------------------------------------------------------------------------------------------
// Pending deliveries and delivered-not-invoiced (chain-aware SQL, DECISIONES 49 and 64).
// ---------------------------------------------------------------------------------------------

/** Rows of a raw query (node-postgres and PGlite both return `{ rows }`). */
async function rowsOf<T>(db: Db, query: SQL): Promise<T[]> {
  const result = (await db.execute(query)) as unknown as { rows: T[] };
  return result.rows;
}

const COUNTING = sql.raw(`('pending_cae', 'authorized')`);

/**
 * `totals(top_id, deliveries, credited, returned, invoiced, stockpiled)` of the subtree of every
 * item in the CTE `tops(top_id)`: the SQL twin of `ConversionChain.totals` (same statuses).
 * Needs `with recursive`.
 */
const SUBTREE_TOTALS = sql`
  sub(top_id, node_id) as (
    select top_id, top_id from tops
    union
    select s.top_id, ch.id from sub s join ${documentItems} ch on ch.origin_item_id = s.node_id
  ),
  totals as (
    select s.top_id,
      coalesce(sum(case when d.type = 'delivery_note' and d.status = 'issued' then i.quantity end), 0) as deliveries,
      coalesce(sum(case when d.type = 'credit_note' and d.status in ${COUNTING} then i.quantity end), 0) as credited,
      coalesce(sum(case when d.type = 'credit_note' and d.status in ${COUNTING} and d.returns_goods then i.quantity end), 0) as returned,
      coalesce(sum(case when d.type = 'invoice' and d.status in ${COUNTING} then i.quantity
                        when d.type = 'credit_note' and d.status in ${COUNTING} then -i.quantity end), 0) as invoiced,
      coalesce(sum(case when d.is_stockpile and d.type = 'invoice' and d.status in ${COUNTING} then i.quantity
                        when d.is_stockpile and d.type = 'credit_note' and d.status in ${COUNTING} then -i.quantity end), 0) as stockpiled
    from sub s
    join ${documentItems} i on i.id = s.node_id
    join ${documents} d on d.id = i.document_id
    group by s.top_id
  )`;

export interface PendingDeliveryItem {
  /** `document_items.id` of the invoice line (the `originItemId` to deliver it). */
  itemId: number;
  articleId: number;
  articleCode: string;
  description: string;
  unitCode: string;
  /** Invoiced quantity of the line. */
  quantity: string;
  /** GROSS, never negative, as `getConversionStatus` reports it (`ConversionChain.deliveredOf`). */
  delivered: string;
  /** What is left to deliver in the whole chain (same rule as `getConversionStatus`). */
  remaining: string;
}

export interface PendingDelivery {
  invoiceId: number;
  letter: DocumentLetter;
  pointOfSale: number;
  number: number | null;
  date: string;
  customerId: number;
  customerName: string;
  /** Only the lines with something left to deliver. */
  items: PendingDeliveryItem[];
}

export interface PendingDeliveryFilters extends Page {
  customerId?: number;
}

/**
 * Per invoice line with something left to deliver: what is left and what was delivered, computed
 * in ONE query with the rule of `ConversionChain.remaining` (minimum of the own capacity of the
 * line and of every ancestor up to the root). Candidates: authorized, non-stockpile invoices
 * whose line passes a cheap pre-filter on its direct children (quantity minus its issued
 * delivery notes minus its credit notes without return > 0: never below the invoice's own
 * capacity, so it loses nothing, and it drops the old fully delivered invoices before the
 * recursive part runs).
 */
async function pendingDeliveryLines(db: Db, customerId: number | undefined) {
  return rowsOf<{ line_id: number; document_id: number; remaining: string; delivered: string }>(
    db,
    sql`with recursive
      lines as (
        select i.id as line_id, i.document_id, i.quantity
        from ${documentItems} i
        join ${documents} d on d.id = i.document_id
        where d.type = 'invoice' and d.status = 'authorized' and not d.is_stockpile
          ${customerId === undefined ? sql`` : sql`and d.customer_id = ${customerId}`}
          and i.quantity - coalesce((
            select sum(ch.quantity) from ${documentItems} ch
            join ${documents} cd on cd.id = ch.document_id
            where ch.origin_item_id = i.id
              and ((cd.type = 'delivery_note' and cd.status = 'issued')
                or (cd.type = 'credit_note' and cd.status in ${COUNTING} and not cd.returns_goods))
          ), 0) > 0
      ),
      anc(line_id, node_id, parent_id) as (
        select l.line_id, i.id, i.origin_item_id
        from lines l join ${documentItems} i on i.id = l.line_id
        union
        select a.line_id, p.id, p.origin_item_id
        from anc a join ${documentItems} p on p.id = a.parent_id
      ),
      tops(top_id) as (select distinct node_id from anc),
      ${SUBTREE_TOTALS},
      cap as (
        select t.top_id, t.deliveries,
          case
            when d.type = 'invoice' and d.is_stockpile then 0
            when d.type = 'invoice' then i.quantity - t.credited - greatest(t.deliveries - t.returned, 0)
            else i.quantity - t.deliveries - t.stockpiled
          end as capacity
        from totals t
        join ${documentItems} i on i.id = t.top_id
        join ${documents} d on d.id = i.document_id
      ),
      result as (
        select a.line_id, min(cap.capacity) as capacity, max(cap.deliveries) as most
        from anc a join cap on cap.top_id = a.node_id
        group by a.line_id
      )
      select l.line_id::int as line_id, l.document_id::int as document_id,
        (r.capacity)::numeric(14, 3)::text as remaining,
        least(r.most, l.quantity)::numeric(14, 3)::text as delivered
      from lines l join result r on r.line_id = l.line_id
      where r.capacity > 0`,
  );
}

/**
 * Authorized, non-stockpile invoices (stockpiles: T17) with goods still to deliver, oldest first
 * (date, then id), one page. The amounts follow the chain rule exactly (what was delivered
 * through the quote or the delivery note the invoice was made from counts; returned goods never
 * reopen capacity), computed in SQL in a bounded number of queries (no per-invoice loop).
 */
export async function listPendingDeliveriesPage(
  db: Db,
  filters: PendingDeliveryFilters = {},
): Promise<Paged<PendingDelivery>> {
  return pendingDeliveriesPage(db, filters, pageSizeOf(filters.pageSize));
}

async function pendingDeliveriesPage(
  db: Db,
  filters: PendingDeliveryFilters,
  pageSize: number,
): Promise<Paged<PendingDelivery>> {
  const pending = await pendingDeliveryLines(db, filters.customerId);
  const invoiceIds = [...new Set(pending.map((row) => row.document_id))];
  if (invoiceIds.length === 0) return { rows: [], total: 0, page: 1, pageSize, pageCount: 1 };

  const headers = await db
    .select({
      id: documents.id,
      letter: documents.letter,
      pointOfSale: documents.pointOfSale,
      number: documents.number,
      date: documents.date,
      customerId: documents.customerId,
      customerName: customers.legalName,
    })
    .from(documents)
    .innerJoin(customers, eq(customers.id, documents.customerId))
    .where(inArray(documents.id, invoiceIds))
    .orderBy(asc(documents.date), asc(documents.id));
  const total = headers.length;
  const { page, pageCount, offset } = pageOf(filters.page, total, pageSize);
  const pageHeaders = headers.slice(offset, offset + pageSize);
  const byLine = new Map(pending.map((row) => [row.line_id, row]));

  const lines = await db
    .select({
      itemId: documentItems.id,
      documentId: documentItems.documentId,
      articleId: documentItems.articleId,
      articleCode: articles.code,
      description: documentItems.description,
      unitCode: units.code,
      quantity: documentItems.quantity,
    })
    .from(documentItems)
    .innerJoin(articles, eq(articles.id, documentItems.articleId))
    .innerJoin(units, eq(units.id, documentItems.unitId))
    .where(inArray(documentItems.documentId, pageHeaders.map((row) => row.id)))
    .orderBy(asc(documentItems.id));

  const rows = pageHeaders.map(({ id, ...header }) => ({
    invoiceId: id,
    ...header,
    items: lines.flatMap(({ documentId, ...line }) => {
      const status = documentId === id ? byLine.get(line.itemId) : undefined;
      return status === undefined
        ? []
        : [{ ...line, delivered: status.delivered, remaining: status.remaining }];
    }),
  }));
  return { rows, total, page, pageSize, pageCount };
}

/**
 * Same as `listPendingDeliveriesPage`, as a plain list: one page when `page` / `pageSize` is
 * given, otherwise every pending invoice (compatibility with the first T12 signature).
 */
export async function listPendingDeliveries(
  db: Db,
  filters: PendingDeliveryFilters = {},
): Promise<PendingDelivery[]> {
  if (filters.page === undefined && filters.pageSize === undefined) {
    return (await pendingDeliveriesPage(db, { ...filters, page: 1 }, Number.MAX_SAFE_INTEGER)).rows;
  }
  return (await listPendingDeliveriesPage(db, filters)).rows;
}

export interface DeliveredNotInvoicedItem {
  /** `document_items.id` of the delivery-note line (`originItemId` to invoice it). */
  itemId: number;
  articleId: number;
  articleCode: string;
  description: string;
  unitCode: string;
  /** Delivered quantity of the line. */
  quantity: string;
  /** What of it no non-voided invoice of its chain covers. */
  notInvoiced: string;
}

export interface DeliveredNotInvoiced {
  deliveryNoteId: number;
  pointOfSale: number;
  number: number | null;
  date: string;
  customerId: number;
  customerName: string;
  /** Document it was made from (e.g. an invoice ARCA rejected, a quote); null when standalone. */
  origin: { id: number; type: DocumentType; status: DocumentStatus } | null;
  /** Only the lines with something not invoiced. */
  items: DeliveredNotInvoicedItem[];
}

/**
 * Issued, non-stockpile delivery notes whose goods are not covered by an invoice
 * (`pending_cae` / `authorized`, minus its credit notes) in their chain, oldest first: delivered
 * before invoicing, delivered by `issueSale` for an invoice ARCA rejected, an invoice credited
 * without the goods coming back. Per chain line (root item), not invoiced =
 * `delivered (deliveries - returned) - invoiced` of the root; per delivery-note line at most
 * `quantity - returned - invoiced` of its own subtree (invoices made from it). When one root line
 * has several delivery notes, what is not invoiced is assigned to the NEWEST ones first (the
 * chain does not say which delivery an invoice of the quote covers). One query plus the
 * details of the delivery notes listed.
 */
export async function listDeliveredNotInvoiced(
  db: Db,
  filters: { customerId?: number } = {},
): Promise<DeliveredNotInvoiced[]> {
  const rows = await rowsOf<{
    line_id: number;
    document_id: number;
    own: string;
    root_id: number;
    root_left: string;
  }>(
    db,
    sql`with recursive
      dn as (
        select i.id as line_id, i.document_id, i.quantity, i.origin_item_id
        from ${documentItems} i
        join ${documents} d on d.id = i.document_id
        where d.type = 'delivery_note' and d.status = 'issued' and not d.is_stockpile
          ${filters.customerId === undefined ? sql`` : sql`and d.customer_id = ${filters.customerId}`}
      ),
      up(line_id, node_id, parent_id) as (
        select line_id, line_id, origin_item_id from dn
        union
        select u.line_id, p.id, p.origin_item_id
        from up u join ${documentItems} p on p.id = u.parent_id
      ),
      roots as (select line_id, node_id as root_id from up where parent_id is null),
      tops(top_id) as (select line_id from dn union select root_id from roots),
      ${SUBTREE_TOTALS}
      select dn.line_id::int as line_id, dn.document_id::int as document_id,
        greatest(dn.quantity - own.returned - own.invoiced, 0)::numeric(14, 3)::text as own,
        r.root_id::int as root_id,
        greatest(root.deliveries - root.returned - root.invoiced, 0)::numeric(14, 3)::text as root_left
      from dn
      join roots r on r.line_id = dn.line_id
      join totals own on own.top_id = dn.line_id
      join totals root on root.top_id = r.root_id
      where root.deliveries - root.returned - root.invoiced > 0
        and dn.quantity - own.returned - own.invoiced > 0`,
  );
  if (rows.length === 0) return [];

  // Assign what each root line has not invoiced to its delivery-note lines, newest first.
  const notInvoiced = new Map<number, string>();
  const byRoot = new Map<number, typeof rows>();
  for (const row of rows) byRoot.set(row.root_id, [...(byRoot.get(row.root_id) ?? []), row]);
  for (const group of byRoot.values()) {
    let left = toDecimal(group[0]!.root_left);
    for (const row of [...group].sort((a, b) => b.document_id - a.document_id || b.line_id - a.line_id)) {
      if (left.lessThanOrEqualTo(0)) break;
      const own = toDecimal(row.own);
      const take = own.lessThan(left) ? own : left;
      notInvoiced.set(row.line_id, toQuantityString(take));
      left = left.minus(take);
    }
  }

  const noteIds = [...new Set(rows.filter((row) => notInvoiced.has(row.line_id)).map((row) => row.document_id))];
  const origin = alias(documents, "origin");
  const headers = await db
    .select({
      id: documents.id,
      pointOfSale: documents.pointOfSale,
      number: documents.number,
      date: documents.date,
      customerId: documents.customerId,
      customerName: customers.legalName,
      originId: origin.id,
      originType: origin.type,
      originStatus: origin.status,
    })
    .from(documents)
    .innerJoin(customers, eq(customers.id, documents.customerId))
    .leftJoin(origin, eq(origin.id, documents.originId))
    .where(inArray(documents.id, noteIds))
    .orderBy(asc(documents.date), asc(documents.id));
  const lines = await db
    .select({
      itemId: documentItems.id,
      documentId: documentItems.documentId,
      articleId: documentItems.articleId,
      articleCode: articles.code,
      description: documentItems.description,
      unitCode: units.code,
      quantity: documentItems.quantity,
    })
    .from(documentItems)
    .innerJoin(articles, eq(articles.id, documentItems.articleId))
    .innerJoin(units, eq(units.id, documentItems.unitId))
    .where(inArray(documentItems.documentId, noteIds))
    .orderBy(asc(documentItems.id));

  return headers.map(({ id, originId, originType, originStatus, ...header }) => ({
    deliveryNoteId: id,
    ...header,
    origin: originId === null ? null : { id: originId, type: originType!, status: originStatus! },
    items: lines.flatMap(({ documentId, ...line }) => {
      const left = documentId === id ? notInvoiced.get(line.itemId) : undefined;
      return left === undefined ? [] : [{ ...line, notInvoiced: left }];
    }),
  }));
}
