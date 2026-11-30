import { alias } from "drizzle-orm/pg-core";
import { asc, eq } from "drizzle-orm";

import { formatDateTime } from "@/domain/dates";
import { formatDocumentNumber } from "@/domain/document-conversion";
import { toDecimal } from "@/domain/money";
import type { DocumentStatus, DocumentType } from "@/domain/types";
import {
  type KardexKind,
  committedStock,
  kardexKind,
  matchesAllTerms,
  matchesPendingDelivery,
} from "@/domain/warehouse";
import { articles, customers, documentItems, documents, units } from "@/server/db/schema";
import type { Db } from "@/server/db/types";

import { documentLabel } from "./documents";
import {
  getStock,
  listDeliveryNotes,
  listPendingDeliveries,
  listPendingDeliveriesPage,
  listStock,
  listStockMovements,
} from "./stock";
import { getCustomerStockpile, listCustomersWithStockpile, listPendingByArticle } from "./stockpiles";

// Reads of the warehouse screens (T18). The warehouse role NEVER sees prices, costs, amounts,
// account balances or margins (DECISIONES 79): every function here returns its own shape, built
// field by field from reads without money (stock.ts, stockpiles.ts without valuation) or from
// its own queries that select no money column. `findMoneyFields` (src/domain/warehouse.ts) is
// run over all of them in a test. Quantities are numeric strings; labels already in Spanish.

export const WAREHOUSE_PAGE_SIZE = 25;

export interface WarehousePage<T> {
  rows: T[];
  /** How many rows match (all pages). */
  count: number;
  /** 1-based. */
  page: number;
  pageCount: number;
}

function slicePage<T>(all: readonly T[], requested: number | undefined, pageSize = WAREHOUSE_PAGE_SIZE): WarehousePage<T> {
  const pageCount = Math.max(Math.ceil(all.length / pageSize), 1);
  const page = Math.min(Math.max(Math.trunc(requested ?? 1) || 1, 1), pageCount);
  return { rows: all.slice((page - 1) * pageSize, page * pageSize), count: all.length, page, pageCount };
}

// ---------------------------------------------------------------------------------------------
// Home.
// ---------------------------------------------------------------------------------------------

export interface WarehouseSummary {
  /** Authorized invoices with goods still to deliver. */
  pendingInvoices: number;
  /** Customers we owe stockpile goods to. */
  stockpileCustomers: number;
  /** Delivery notes dated `today` (any status). */
  deliveryNotesToday: number;
  /** Active articles below zero. */
  negativeArticles: number;
}

export async function getWarehouseSummary(db: Db, today: string): Promise<WarehouseSummary> {
  const [pending, stockpiles, notes, negative] = await Promise.all([
    listPendingDeliveriesPage(db, { pageSize: 1 }),
    listCustomersWithStockpile(db, { pageSize: 1 }),
    listDeliveryNotes(db, { date: today, pageSize: 1 }),
    listStock(db, { onlyNegative: true, pageSize: 1 }),
  ]);
  return {
    pendingInvoices: pending.total,
    stockpileCustomers: stockpiles.total,
    deliveryNotesToday: notes.total,
    negativeArticles: negative.total,
  };
}

// ---------------------------------------------------------------------------------------------
// Pending deliveries of invoices.
// ---------------------------------------------------------------------------------------------

export interface WarehousePendingLine {
  /** Invoice line (`originItemId` of the delivery). */
  itemId: number;
  articleId: number;
  code: string;
  description: string;
  unitCode: string;
  /** Invoiced quantity. */
  quantity: string;
  delivered: string;
  remaining: string;
}

export interface WarehousePendingInvoice {
  invoiceId: number;
  /** "Factura A 0003-00000012". */
  label: string;
  pointOfSale: number;
  number: number | null;
  date: string;
  customerId: number;
  customerName: string;
  lines: WarehousePendingLine[];
}

function pendingInvoiceOf(row: Awaited<ReturnType<typeof listPendingDeliveries>>[number]): WarehousePendingInvoice {
  return {
    invoiceId: row.invoiceId,
    label: documentLabel({ type: "invoice", letter: row.letter, pointOfSale: row.pointOfSale, number: row.number }),
    pointOfSale: row.pointOfSale,
    number: row.number,
    date: row.date,
    customerId: row.customerId,
    customerName: row.customerName,
    lines: row.items.map((item) => ({
      itemId: item.itemId,
      articleId: item.articleId,
      code: item.articleCode,
      description: item.description,
      unitCode: item.unitCode,
      quantity: item.quantity,
      delivered: item.delivered,
      remaining: item.remaining,
    })),
  };
}

/**
 * Invoices with goods still to deliver, oldest first, searchable by customer name or number
 * (`matchesPendingDelivery`). The search runs over the whole pending list in memory: it is
 * bounded by what is still to deliver, not by the history.
 */
export async function searchPendingDeliveries(
  db: Db,
  filters: { search?: string; page?: number } = {},
): Promise<WarehousePage<WarehousePendingInvoice>> {
  const search = filters.search?.trim() ?? "";
  if (search === "") {
    const result = await listPendingDeliveriesPage(db, { page: filters.page, pageSize: WAREHOUSE_PAGE_SIZE });
    return { rows: result.rows.map(pendingInvoiceOf), count: result.total, page: result.page, pageCount: result.pageCount };
  }
  const all = (await listPendingDeliveries(db)).filter((row) => matchesPendingDelivery(row, search));
  const page = slicePage(all, filters.page);
  return { ...page, rows: page.rows.map(pendingInvoiceOf) };
}

export interface WarehouseInvoiceForDelivery extends WarehousePendingInvoice {
  status: DocumentStatus;
  isStockpile: boolean;
  customerAddress: string | null;
  customerPhone: string | null;
}

/**
 * One invoice and its lines still to deliver (empty when everything left). Null when the id is
 * not an invoice.
 */
export async function getInvoiceForDelivery(db: Db, invoiceId: number): Promise<WarehouseInvoiceForDelivery | null> {
  const [header] = await db
    .select({
      id: documents.id,
      type: documents.type,
      letter: documents.letter,
      status: documents.status,
      isStockpile: documents.isStockpile,
      pointOfSale: documents.pointOfSale,
      number: documents.number,
      date: documents.date,
      customerId: documents.customerId,
      customerName: customers.legalName,
      customerAddress: customers.address,
      customerPhone: customers.phone,
    })
    .from(documents)
    .innerJoin(customers, eq(customers.id, documents.customerId))
    .where(eq(documents.id, invoiceId));
  if (header === undefined || header.type !== "invoice") return null;
  const pending =
    header.status === "authorized" && !header.isStockpile
      ? (await listPendingDeliveries(db, { customerId: header.customerId })).find((row) => row.invoiceId === invoiceId)
      : undefined;
  return {
    invoiceId: header.id,
    label: documentLabel({ type: "invoice", letter: header.letter, pointOfSale: header.pointOfSale, number: header.number }),
    pointOfSale: header.pointOfSale,
    number: header.number,
    date: header.date,
    customerId: header.customerId,
    customerName: header.customerName,
    status: header.status,
    isStockpile: header.isStockpile,
    customerAddress: header.customerAddress,
    customerPhone: header.customerPhone,
    lines: pending === undefined ? [] : pendingInvoiceOf(pending).lines,
  };
}

// ---------------------------------------------------------------------------------------------
// Stockpiles.
// ---------------------------------------------------------------------------------------------

export interface WarehouseStockpileCustomer {
  customerId: number;
  legalName: string;
  active: boolean;
  pendingArticles: number;
  lastMovementDate: string;
}

/** Customers we owe stockpile goods to, by name. Never asks for the valuation. */
export async function listWarehouseStockpileCustomers(
  db: Db,
  filters: { search?: string; page?: number } = {},
): Promise<WarehousePage<WarehouseStockpileCustomer>> {
  const result = await listCustomersWithStockpile(db, {
    search: filters.search,
    page: filters.page,
    pageSize: WAREHOUSE_PAGE_SIZE,
    withValuation: false,
  });
  return {
    rows: result.rows.map((row) => ({
      customerId: row.customerId,
      legalName: row.legalName,
      active: row.active,
      pendingArticles: row.pendingArticles,
      lastMovementDate: row.lastMovementDate,
    })),
    count: result.total,
    page: result.page,
    pageCount: result.pageCount,
  };
}

export interface WarehouseStockpileArticle {
  articleId: number;
  code: string;
  description: string;
  unitCode: string;
  pending: string;
  /** What can be delivered now (pending minus what credit notes waiting for CAE reserve). */
  available: string;
  delivered: string;
  lastDeliveryDate: string | null;
}

export interface WarehouseCustomerStockpile {
  customer: { id: number; legalName: string; phone: string | null; address: string | null; active: boolean };
  /** Only articles with something pending. */
  articles: WarehouseStockpileArticle[];
}

/** What we owe one customer, per article, for the delivery form. Null when the customer does not exist. */
export async function getWarehouseCustomerStockpile(db: Db, customerId: number): Promise<WarehouseCustomerStockpile | null> {
  const stockpile = await getCustomerStockpile(db, customerId);
  if (stockpile === null) return null;
  const [contact] = await db.select({ address: customers.address }).from(customers).where(eq(customers.id, customerId));
  return {
    customer: {
      id: stockpile.customer.id,
      legalName: stockpile.customer.legalName,
      phone: stockpile.customer.phone,
      address: contact?.address ?? null,
      active: stockpile.customer.active,
    },
    articles: stockpile.articles
      .filter((article) => toDecimal(article.pending).greaterThan(0))
      .map((article) => ({
        articleId: article.articleId,
        code: article.code,
        description: article.description,
        unitCode: article.unitCode,
        pending: article.pending,
        available: article.available,
        delivered: article.delivered,
        lastDeliveryDate: article.lastDeliveryDate,
      })),
  };
}

// ---------------------------------------------------------------------------------------------
// Delivery notes.
// ---------------------------------------------------------------------------------------------

export interface WarehouseDeliveryNoteRow {
  id: number;
  /** "Remito 0003-00000042"; without number for a draft. */
  label: string;
  date: string;
  status: DocumentStatus;
  customerName: string;
  customerAddress: string | null;
  isStockpile: boolean;
  itemCount: number;
  /** "Factura A 0003-00000012"; null for a standalone delivery note. */
  originLabel: string | null;
}

/** Delivery notes of one day (`YYYY-MM-DD`), newest first. Throws `invalid_date_filter`. */
export async function listWarehouseDeliveryNotes(
  db: Db,
  filters: { date: string; page?: number },
): Promise<WarehousePage<WarehouseDeliveryNoteRow>> {
  const result = await listDeliveryNotes(db, { date: filters.date, page: filters.page, pageSize: WAREHOUSE_PAGE_SIZE });
  return {
    rows: result.rows.map((row) => ({
      id: row.id,
      label: documentLabel({ type: "delivery_note", letter: "X", pointOfSale: row.pointOfSale, number: row.number }),
      date: row.date,
      status: row.status,
      customerName: row.customerName,
      customerAddress: row.customerAddress,
      isStockpile: row.isStockpile,
      itemCount: row.itemCount,
      originLabel: row.origin === null ? null : documentLabel(row.origin),
    })),
    count: result.total,
    page: result.page,
    pageCount: result.pageCount,
  };
}

export interface WarehouseDeliveryNote {
  id: number;
  label: string;
  number: string | null;
  date: string;
  status: DocumentStatus;
  isStockpile: boolean;
  notes: string | null;
  customer: { id: number; legalName: string; address: string | null; phone: string | null };
  origin: { id: number; type: DocumentType; label: string } | null;
  items: { id: number; articleId: number; code: string; description: string; unitCode: string; quantity: string }[];
}

/** One delivery note with its items and quantities, no prices. Null when the id is not a delivery note. */
export async function getWarehouseDeliveryNote(db: Db, id: number): Promise<WarehouseDeliveryNote | null> {
  const origin = alias(documents, "origin");
  const [row] = await db
    .select({
      id: documents.id,
      type: documents.type,
      pointOfSale: documents.pointOfSale,
      number: documents.number,
      date: documents.date,
      status: documents.status,
      isStockpile: documents.isStockpile,
      notes: documents.notes,
      customerId: customers.id,
      customerName: customers.legalName,
      customerAddress: customers.address,
      customerPhone: customers.phone,
      originId: origin.id,
      originType: origin.type,
      originLetter: origin.letter,
      originPointOfSale: origin.pointOfSale,
      originNumber: origin.number,
    })
    .from(documents)
    .innerJoin(customers, eq(customers.id, documents.customerId))
    .leftJoin(origin, eq(origin.id, documents.originId))
    .where(eq(documents.id, id));
  if (row === undefined || row.type !== "delivery_note") return null;
  const items = await db
    .select({
      id: documentItems.id,
      articleId: documentItems.articleId,
      code: articles.code,
      description: documentItems.description,
      unitCode: units.code,
      quantity: documentItems.quantity,
    })
    .from(documentItems)
    .innerJoin(articles, eq(articles.id, documentItems.articleId))
    .innerJoin(units, eq(units.id, documentItems.unitId))
    .where(eq(documentItems.documentId, id))
    .orderBy(asc(documentItems.id));
  return {
    id: row.id,
    label: documentLabel({ type: "delivery_note", letter: "X", pointOfSale: row.pointOfSale, number: row.number }),
    number: row.number === null ? null : formatDocumentNumber(row.pointOfSale, row.number),
    date: row.date,
    status: row.status,
    isStockpile: row.isStockpile,
    notes: row.notes,
    customer: { id: row.customerId, legalName: row.customerName, address: row.customerAddress, phone: row.customerPhone },
    origin:
      row.originId === null
        ? null
        : {
            id: row.originId,
            type: row.originType!,
            label: documentLabel({
              type: row.originType!,
              letter: row.originLetter!,
              pointOfSale: row.originPointOfSale!,
              number: row.originNumber,
            }),
          },
    items,
  };
}

// ---------------------------------------------------------------------------------------------
// Stock.
// ---------------------------------------------------------------------------------------------

export type StockFilter = "all" | "negative" | "stockpile";

export interface WarehouseStockRow {
  articleId: number;
  code: string;
  description: string;
  unitCode: string;
  /** `current_stock`, may be negative. */
  stock: string;
  /** What we owe of it in stockpiles (all customers); "0.000" when nothing. */
  committed: string;
  /** stock − committed. */
  available: string;
  /** available < 0: stockpiles cannot all be delivered today. */
  short: boolean;
}

/**
 * Current stock (the `current_stock` view) by code with what stockpiles commit. `negative`: only
 * below zero; `stockpile`: only articles we owe in stockpiles, biggest shortage first.
 */
export async function listWarehouseStock(
  db: Db,
  filters: { search?: string; filter?: StockFilter; page?: number } = {},
): Promise<WarehousePage<WarehouseStockRow>> {
  const owed = await listPendingByArticle(db);
  const committedOf = new Map(owed.map((row) => [row.articleId, row.pending]));
  const toRow = (row: { articleId: number; code: string; description: string; unitCode: string; stock: string }) => {
    const committed = committedOf.get(row.articleId) ?? "0.000";
    return { ...row, committed, ...committedStock(row.stock, committed) };
  };

  if (filters.filter === "stockpile") {
    const matching = owed.filter((row) => matchesAllTerms([row.code, row.description], filters.search ?? ""));
    const page = slicePage(matching, filters.page);
    return {
      ...page,
      rows: page.rows.map((row) =>
        toRow({ articleId: row.articleId, code: row.code, description: row.description, unitCode: row.unitCode, stock: row.stock }),
      ),
    };
  }
  const result = await listStock(db, {
    search: filters.search,
    onlyNegative: filters.filter === "negative",
    page: filters.page,
    pageSize: WAREHOUSE_PAGE_SIZE,
  });
  return {
    rows: result.rows.map((row) =>
      toRow({ articleId: row.articleId, code: row.code, description: row.description, unitCode: row.unitCode, stock: row.quantity }),
    ),
    count: result.total,
    page: result.page,
    pageCount: result.pageCount,
  };
}

export interface WarehouseKardexRow {
  id: number;
  date: string;
  /** "28/11/2026 14:05" (Argentina). */
  at: string;
  kind: KardexKind;
  /** + in, − out. */
  quantity: string;
  /** Stock right after the movement. */
  stockAfter: string;
  document: {
    id: number;
    type: DocumentType;
    label: string;
    status: DocumentStatus;
    customerName: string;
  } | null;
}

export interface WarehouseKardex {
  article: WarehouseStockRow;
  movements: WarehousePage<WarehouseKardexRow>;
}

/** One article: its stock and movements, newest first. Null when the article does not exist. */
export async function getWarehouseKardex(
  db: Db,
  articleId: number,
  filters: { page?: number } = {},
): Promise<WarehouseKardex | null> {
  const stock = await getStock(db, articleId);
  if (stock === null) return null;
  const owed = (await listPendingByArticle(db)).find((row) => row.articleId === articleId);
  const committed = owed?.pending ?? "0.000";
  const movements = await listStockMovements(db, { articleId, page: filters.page, pageSize: WAREHOUSE_PAGE_SIZE });
  return {
    article: {
      articleId: stock.articleId,
      code: stock.code,
      description: stock.description,
      unitCode: stock.unitCode,
      stock: stock.quantity,
      committed,
      ...committedStock(stock.quantity, committed),
    },
    movements: {
      rows: movements.rows.map((row) => ({
        id: row.id,
        date: row.date,
        at: formatDateTime(row.createdAt),
        kind: kardexKind(row.reason, row.quantity),
        quantity: row.quantity,
        stockAfter: row.balance,
        document:
          row.document === null
            ? null
            : {
                id: row.document.id,
                type: row.document.type,
                label: documentLabel(row.document),
                status: row.document.status,
                customerName: row.document.customerName,
              },
      })),
      count: movements.total,
      page: movements.page,
      pageCount: movements.pageCount,
    },
  };
}
