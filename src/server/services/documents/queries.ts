import { and, asc, count, desc, eq, gte, lte, or, sql, type SQL } from "drizzle-orm";

import { isIsoDate } from "@/domain/dates";
import { DomainError } from "@/domain/errors";
import { calculateDocumentTotals, type VatBreakdownLine } from "@/domain/totals";
import type {
  CustomerDocType,
  DocumentLetter,
  DocumentStatus,
  DocumentType,
  PaymentTerm,
  VatCondition,
} from "@/domain/types";
import {
  articles,
  auditLog,
  customers,
  documentAuthorizationAttempts,
  documentItems,
  documents,
  units,
  users,
} from "@/server/db/schema";
import type { Db } from "@/server/db/types";

import { escapeLike, foldedContains, numericTerm, searchTerms } from "../search";

/** Who voided a document, when and why (from its `void` audit row). */
export interface VoidInfo {
  /** The reason typed by the user; `arca_rejected` when ARCA rejected it; null if none was kept. */
  reason: string | null;
  /** Null for the system (an automatic CAE retry). */
  userName: string | null;
  at: Date;
}

/**
 * The `void` audit row of a document, or null when it was never voided (or the row is missing).
 * Read-only; for the detail page of a voided document (T21).
 */
export async function getVoidInfo(db: Db, documentId: number): Promise<VoidInfo | null> {
  const [row] = await db
    .select({ data: auditLog.data, userName: users.name, at: auditLog.createdAt })
    .from(auditLog)
    .leftJoin(users, eq(users.id, auditLog.userId))
    .where(and(eq(auditLog.entity, "documents"), eq(auditLog.entityId, documentId), eq(auditLog.action, "void")))
    .orderBy(desc(auditLog.id))
    .limit(1);
  if (row === undefined) return null;
  const data = row.data as { reason?: unknown } | null;
  return {
    reason: typeof data?.reason === "string" && data.reason.trim() !== "" ? data.reason : null,
    userName: row.userName,
    at: row.at,
  };
}

export const DOCUMENTS_PAGE_SIZE = 50;
const MAX_PAGE_SIZE = 200;

/** A document in a list (header only). */
export interface DocumentSummary {
  id: number;
  type: DocumentType;
  letter: DocumentLetter;
  pointOfSale: number;
  /** Null for drafts and fiscal documents waiting for the authorizer. */
  number: number | null;
  /** Business date `YYYY-MM-DD`. */
  date: string;
  status: DocumentStatus;
  customerId: number;
  customerName: string;
  netAmount: string;
  vatAmount: string;
  total: string;
  originId: number | null;
  isStockpile: boolean;
}

export interface DocumentItemDetail {
  id: number;
  articleId: number;
  articleCode: string;
  description: string;
  quantity: string;
  unitId: number;
  unitCode: string;
  unitPrice: string;
  discountPct: string;
  vatRate: string;
  subtotal: string;
  /** Item of the origin document it was copied from. */
  originItemId: number | null;
}

export interface DocumentDetail extends DocumentSummary {
  notes: string | null;
  /** Credit notes: the goods come back to the warehouse (T12). */
  returnsGoods: boolean;
  /** Invoices: cash or current account (T16); null for other types. */
  paymentTerm: PaymentTerm | null;
  cae: string | null;
  caeDueDate: string | null;
  userId: number;
  userName: string;
  createdAt: Date;
  customer: {
    id: number;
    legalName: string;
    docType: CustomerDocType | null;
    docNumber: string | null;
    vatCondition: VatCondition;
    address: string | null;
    phone: string | null;
    email: string | null;
  };
  items: DocumentItemDetail[];
  /** Per VAT rate, recomputed from the stored items (PDF, ARCA). */
  vatBreakdown: VatBreakdownLine[];
  /** The document this one was created from. */
  origin: DocumentSummary | null;
  /** Documents created directly from this one, oldest first. */
  derived: DocumentSummary[];
}

const summaryColumns = {
  id: documents.id,
  type: documents.type,
  letter: documents.letter,
  pointOfSale: documents.pointOfSale,
  number: documents.number,
  date: documents.date,
  status: documents.status,
  customerId: documents.customerId,
  customerName: customers.legalName,
  netAmount: documents.netAmount,
  vatAmount: documents.vatAmount,
  total: documents.total,
  originId: documents.originId,
  isStockpile: documents.isStockpile,
};

function summaries(db: Db) {
  return db
    .select(summaryColumns)
    .from(documents)
    .innerJoin(customers, eq(customers.id, documents.customerId));
}

/** Document with items, customer, origin and the documents made from it; null if missing. */
export async function getDocument(db: Db, id: number): Promise<DocumentDetail | null> {
  const [row] = await db
    .select({
      ...summaryColumns,
      notes: documents.notes,
      returnsGoods: documents.returnsGoods,
      paymentTerm: documents.paymentTerm,
      cae: documents.cae,
      caeDueDate: documents.caeDueDate,
      userId: documents.userId,
      userName: users.name,
      createdAt: documents.createdAt,
      customer: {
        id: customers.id,
        legalName: customers.legalName,
        docType: customers.docType,
        docNumber: customers.docNumber,
        vatCondition: customers.vatCondition,
        address: customers.address,
        phone: customers.phone,
        email: customers.email,
      },
    })
    .from(documents)
    .innerJoin(customers, eq(customers.id, documents.customerId))
    .innerJoin(users, eq(users.id, documents.userId))
    .where(eq(documents.id, id))
    .limit(1);
  if (row === undefined) return null;

  const items = await db
    .select({
      id: documentItems.id,
      articleId: documentItems.articleId,
      articleCode: articles.code,
      description: documentItems.description,
      quantity: documentItems.quantity,
      unitId: documentItems.unitId,
      unitCode: units.code,
      unitPrice: documentItems.unitPrice,
      discountPct: documentItems.discountPct,
      vatRate: documentItems.vatRate,
      subtotal: documentItems.subtotal,
      originItemId: documentItems.originItemId,
    })
    .from(documentItems)
    .innerJoin(articles, eq(articles.id, documentItems.articleId))
    .innerJoin(units, eq(units.id, documentItems.unitId))
    .where(eq(documentItems.documentId, id))
    .orderBy(asc(documentItems.id));

  const [origin] =
    row.originId === null ? [] : await summaries(db).where(eq(documents.id, row.originId));
  const derived = await summaries(db)
    .where(eq(documents.originId, id))
    .orderBy(asc(documents.id));

  return {
    ...row,
    items,
    vatBreakdown: items.length === 0 ? [] : calculateDocumentTotals(items).vatBreakdown,
    origin: origin ?? null,
    derived,
  };
}

export interface DocumentListFilters {
  type?: DocumentType;
  status?: DocumentStatus;
  customerId?: number;
  /** Inclusive, `YYYY-MM-DD`. */
  dateFrom?: string;
  /** Inclusive, `YYYY-MM-DD`. */
  dateTo?: string;
  /**
   * Words of the customer name (ignoring case and accents); a number matches the document
   * number ("23", "0001-00000023") or the customer's document.
   */
  search?: string;
  /** 1-based. */
  page?: number;
  pageSize?: number;
}

export interface DocumentListResult {
  rows: DocumentSummary[];
  total: number;
  page: number;
  pageSize: number;
  pageCount: number;
}

/** `0001-00000023` or `1-23`: point of sale and number. */
const FULL_NUMBER = /^(\d{1,5})-(\d{1,8})$/;

function searchCondition(search: string): SQL | undefined {
  const conditions = searchTerms(search).map((term) => {
    const full = FULL_NUMBER.exec(term);
    if (full !== null) {
      return and(
        eq(documents.pointOfSale, Number(full[1])),
        eq(documents.number, Number(full[2])),
      );
    }
    const digits = numericTerm(term);
    if (digits === null) return foldedContains(customers.legalName, term);
    const byNumber =
      digits.length <= 8 ? [eq(documents.number, Number(digits))] : [];
    return or(
      ...byNumber,
      sql`${customers.docNumber} like ${`%${escapeLike(digits)}%`}`,
      foldedContains(customers.legalName, term),
    );
  });
  return conditions.length === 0 ? undefined : and(...conditions);
}

/**
 * Documents, newest first (date, then id), with filters, paginated. A `dateFrom` / `dateTo`
 * that is not an existing `YYYY-MM-DD` throws `invalid_date_filter`.
 */
export async function listDocuments(
  db: Db,
  filters: DocumentListFilters = {},
): Promise<DocumentListResult> {
  for (const date of [filters.dateFrom, filters.dateTo]) {
    if (date !== undefined && !isIsoDate(date)) throw new DomainError("invalid_date_filter");
  }
  const pageSize = Math.min(
    Math.max(Math.trunc(filters.pageSize ?? DOCUMENTS_PAGE_SIZE) || 1, 1),
    MAX_PAGE_SIZE,
  );
  const where = and(
    filters.type === undefined ? undefined : eq(documents.type, filters.type),
    filters.status === undefined ? undefined : eq(documents.status, filters.status),
    filters.customerId === undefined ? undefined : eq(documents.customerId, filters.customerId),
    filters.dateFrom === undefined ? undefined : gte(documents.date, filters.dateFrom),
    filters.dateTo === undefined ? undefined : lte(documents.date, filters.dateTo),
    searchCondition(filters.search ?? ""),
  );

  const [totals] = await db
    .select({ total: count() })
    .from(documents)
    .innerJoin(customers, eq(customers.id, documents.customerId))
    .where(where);
  const total = totals?.total ?? 0;
  const pageCount = Math.max(Math.ceil(total / pageSize), 1);
  const page = Math.min(Math.max(Math.trunc(filters.page ?? 1) || 1, 1), pageCount);

  // Newest first: business date, then when it was issued — for a fiscal document the attempt
  // that got its CAE (a pending invoice retried today sorts by its authorization, not by when it
  // was first saved), otherwise its creation — then id (T21).
  const issuedAt = sql`coalesce((select max(a.created_at) from ${documentAuthorizationAttempts} a
    where a.document_id = ${documents.id} and a.cae is not null), ${documents.createdAt})`;
  const rows = await summaries(db)
    .where(where)
    .orderBy(desc(documents.date), desc(issuedAt), desc(documents.id))
    .limit(pageSize)
    .offset((page - 1) * pageSize);

  return { rows, total, page, pageSize, pageCount };
}
