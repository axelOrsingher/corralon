import { type AnyColumn, and, asc, count, eq, gt, inArray, or, sql, type SQL } from "drizzle-orm";

import { BUSINESS_TIME_ZONE } from "@/domain/dates";
import { type Decimal, ZERO, roundMoney, toDecimal, toMoneyString, toQuantityString } from "@/domain/money";
import type { AllocatedStockpileSource } from "@/domain/stockpiles";
import type {
  CustomerDocType,
  DocumentLetter,
  DocumentStatus,
  DocumentType,
  VatCondition,
} from "@/domain/types";
import {
  articles,
  currentStock,
  customers,
  documents,
  pendingStockpile,
  priceLists,
  stockpileMovements,
  units,
} from "@/server/db/schema";
import type { Db } from "@/server/db/types";

import { documentLabel, stockpileAllocation } from "./documents";
import { getCurrentPrices } from "./pricing";
import { digitsContain, foldedContains, numericTerm, searchTerms } from "./search";

// Stockpile reads (T17): "qué le debemos a cada cliente". Nothing here is stored: pending is the
// `pending_stockpile` view (sum of `stockpile_movements`), the per-invoice split is computed by
// allocating deliveries oldest-first (`stockpileAllocation`, the same the credit rule uses). No read returns
// costs or margins; only `listCustomersWithStockpile({ withValuation: true })` returns an
// amount (today's list price of what we owe), for the counter / admin, never for the warehouse.
// Writes live in ./documents/stockpiles.ts.

export const STOCKPILE_CUSTOMERS_PAGE_SIZE = 25;
const MAX_PAGE_SIZE = 200;

/** Day (Argentina) a movement was written: for movements without document and reversals. */
const happenedOn = sql<string>`to_char((${stockpileMovements.createdAt} at time zone ${BUSINESS_TIME_ZONE})::date, 'YYYY-MM-DD')`;

/**
 * `YYYY-MM-DD` (Argentina) of a customer's last stockpile activity: the ONE definition of the
 * stockpile list's "Último movimiento" and of the idle stockpiles of the "Hoy" inbox (DECISIONES
 * 94). A movement dates by its document's date, so an imported or back-dated history keeps its
 * dates; an opening balance (no document) by when it was written; the reversal written when a
 * stockpile delivery is voided (a POSITIVE movement on a delivery note, `voidStockpileDelivery`)
 * by when it was written, i.e. the day of the void, not the original delivery's date. The same
 * rule dates the customer's history (`kindOf` / `getCustomerStockpile`). Null without movements.
 * `customerId`: the outer query's customer id column or expression.
 */
export function lastStockpileActivityDate(customerId: SQL | AnyColumn): SQL<string | null> {
  return sql<string | null>`(select to_char(max(case
      when lsa_d.id is null or (lsa_d.type = 'delivery_note' and lsa_m.quantity > 0)
        then (lsa_m.created_at at time zone ${BUSINESS_TIME_ZONE})::date
      else lsa_d.date end), 'YYYY-MM-DD')
    from stockpile_movements lsa_m left join documents lsa_d on lsa_d.id = lsa_m.document_id
    where lsa_m.customer_id = ${customerId})`;
}

function customerSearch(query: string): SQL | undefined {
  const conditions = searchTerms(query).map((term) => {
    const digits = numericTerm(term);
    if (digits === null) return foldedContains(customers.legalName, term);
    return or(foldedContains(customers.legalName, term), digitsContain(customers.docNumber, digits))!;
  });
  return conditions.length === 0 ? undefined : and(...conditions);
}

// ---------------------------------------------------------------------------------------------
// Per customer.
// ---------------------------------------------------------------------------------------------

export interface CustomerWithStockpile {
  customerId: number;
  legalName: string;
  docType: CustomerDocType | null;
  docNumber: string | null;
  active: boolean;
  /** Articles with something pending. */
  pendingArticles: number;
  /** `YYYY-MM-DD` (Argentina) of the last stockpile activity (`lastStockpileActivityDate`). */
  lastMovementDate: string;
  /**
   * With `withValuation` only: what we owe valued at TODAY's price of the customer's list, with
   * VAT (informative: the exposure of frozen prices). Articles without price are left out
   * (`unpricedArticles`). Null without `withValuation`.
   */
  valuation: string | null;
  unpricedArticles: number;
}

export interface CustomersWithStockpilePage {
  rows: CustomerWithStockpile[];
  total: number;
  page: number;
  pageSize: number;
  pageCount: number;
}

export interface CustomersWithStockpileFilters {
  /** Every word in the name; a numeric word also matches the document digits. */
  search?: string;
  /** 1-based. */
  page?: number;
  pageSize?: number;
  /** Value what we owe at today's list price (counter / admin screens only). */
  withValuation?: boolean;
}

/**
 * Customers we owe goods to (some article with pending > 0), by name, paginated: how many
 * articles, the last movement and, optionally, the valuation at today's list price.
 */
export async function listCustomersWithStockpile(
  db: Db,
  filters: CustomersWithStockpileFilters = {},
): Promise<CustomersWithStockpilePage> {
  const pageSize = Math.min(
    Math.max(Math.trunc(filters.pageSize ?? STOCKPILE_CUSTOMERS_PAGE_SIZE) || 1, 1),
    MAX_PAGE_SIZE,
  );
  const owed = db.$with("owed").as(
    db
      .select({
        customerId: sql<number>`${pendingStockpile.customerId}`.as("owed_customer_id"),
        pendingArticles: sql<number>`count(*)::int`.as("pending_articles"),
      })
      .from(pendingStockpile)
      .where(gt(pendingStockpile.quantity, "0"))
      .groupBy(pendingStockpile.customerId),
  );
  const where = customerSearch(filters.search ?? "");

  const [totals] = await db
    .with(owed)
    .select({ total: count() })
    .from(owed)
    .innerJoin(customers, eq(customers.id, owed.customerId))
    .where(where);
  const total = totals?.total ?? 0;
  const pageCount = Math.max(Math.ceil(total / pageSize), 1);
  const page = Math.min(Math.max(Math.trunc(filters.page ?? 1) || 1, 1), pageCount);

  // A customer in `owed` has movements: never null here.
  const lastMovement = sql<string>`${lastStockpileActivityDate(customers.id)}`;
  const rows = await db
    .with(owed)
    .select({
      customerId: customers.id,
      legalName: customers.legalName,
      docType: customers.docType,
      docNumber: customers.docNumber,
      active: customers.active,
      priceListId: customers.priceListId,
      pendingArticles: owed.pendingArticles,
      lastMovementDate: lastMovement,
    })
    .from(owed)
    .innerJoin(customers, eq(customers.id, owed.customerId))
    .where(where)
    .orderBy(asc(customers.legalName), asc(customers.id))
    .limit(pageSize)
    .offset((page - 1) * pageSize);

  const valuations = filters.withValuation
    ? await valueAtTodaysPrice(db, rows)
    : new Map<number, { valuation: string; unpriced: number }>();
  return {
    rows: rows.map((row) => ({
      customerId: row.customerId,
      legalName: row.legalName,
      docType: row.docType,
      docNumber: row.docNumber,
      active: row.active,
      pendingArticles: row.pendingArticles,
      lastMovementDate: row.lastMovementDate,
      valuation: filters.withValuation ? (valuations.get(row.customerId)?.valuation ?? "0.00") : null,
      unpricedArticles: valuations.get(row.customerId)?.unpriced ?? 0,
    })),
    total,
    page,
    pageSize,
    pageCount,
  };
}

/**
 * Pending × today's price of the customer's list × (1 + VAT), per customer. Also used by the
 * "Hoy" inbox (./today.ts) to value an idle stockpile.
 */
export async function valueAtTodaysPrice(
  db: Db,
  rows: readonly { customerId: number; priceListId: number | null }[],
): Promise<Map<number, { valuation: string; unpriced: number }>> {
  const result = new Map<number, { valuation: string; unpriced: number }>();
  if (rows.length === 0) return result;
  const pending = await db
    .select({
      customerId: pendingStockpile.customerId,
      articleId: pendingStockpile.articleId,
      quantity: pendingStockpile.quantity,
      vatRate: articles.vatRate,
    })
    .from(pendingStockpile)
    .innerJoin(articles, eq(articles.id, pendingStockpile.articleId))
    .where(
      and(
        inArray(pendingStockpile.customerId, rows.map((row) => row.customerId)),
        gt(pendingStockpile.quantity, "0"),
      ),
    );
  const prices = await getCurrentPrices(db, pending.map((row) => row.articleId));
  // One query for the page: a customer without list uses the first one (as `customerPriceList`).
  const [defaultList] = await db
    .select({ id: priceLists.id })
    .from(priceLists)
    .orderBy(asc(priceLists.id))
    .limit(1);
  const listOf = new Map<number, number | undefined>();
  for (const row of rows) listOf.set(row.customerId, row.priceListId ?? defaultList?.id);
  const totals = new Map<number, { amount: Decimal; unpriced: number }>();
  for (const line of pending) {
    const entry = totals.get(line.customerId) ?? { amount: ZERO, unpriced: 0 };
    const listId = listOf.get(line.customerId);
    const price = listId === undefined ? undefined : prices.get(line.articleId)?.get(listId);
    if (price === undefined) {
      entry.unpriced += 1;
    } else {
      const withVat = toDecimal(price).times(toDecimal(line.vatRate).dividedBy(100).plus(1));
      entry.amount = entry.amount.plus(roundMoney(toDecimal(line.quantity).times(withVat)));
    }
    totals.set(line.customerId, entry);
  }
  for (const [customerId, entry] of totals) {
    result.set(customerId, { valuation: toMoneyString(entry.amount), unpriced: entry.unpriced });
  }
  return result;
}

/** One article a customer has (or had) in stockpile. All quantities numeric strings. */
export interface CustomerStockpileArticle {
  articleId: number;
  code: string;
  description: string;
  unitCode: string;
  active: boolean;
  /** Stockpile invoices plus opening balances. */
  invoiced: string;
  /** Stockpile credit notes (what was reverted). */
  credited: string;
  /** Stockpile deliveries, net of voided ones. */
  delivered: string;
  /** invoiced − credited − delivered = the `pending_stockpile` view. */
  pending: string;
  /**
   * What can be delivered now: `pending` minus what stockpile credit notes still waiting for
   * their CAE will revert. The delivery form's maximum.
   */
  available: string;
  /** `YYYY-MM-DD` of the last delivery that is not voided; null when none. */
  lastDeliveryDate: string | null;
}

/** A stockpile invoice (or the opening balance) that still has something to deliver. */
export interface OpenStockpileSource {
  /** Null for the opening balance. */
  documentId: number | null;
  /** "Factura A 0003-00000012"; null for the opening balance. */
  label: string | null;
  date: string;
  lines: (Omit<AllocatedStockpileSource, "documentId" | "date"> & { code: string; description: string; unitCode: string })[];
}

export type StockpileMovementKind = "invoice" | "credit_note" | "delivery" | "delivery_void" | "opening";

export interface StockpileHistoryEntry {
  movementId: number;
  /** The document's date; the day it happened for a reversal or a movement without document. */
  date: string;
  kind: StockpileMovementKind;
  documentId: number | null;
  documentType: DocumentType | null;
  documentStatus: DocumentStatus | null;
  label: string | null;
  articleId: number;
  code: string;
  description: string;
  unitCode: string;
  /** + (invoiced, opening, voided delivery) / − (delivered, credited). */
  quantity: string;
  /** Pending of that article after this movement. */
  pendingAfter: string;
}

export interface CustomerStockpile {
  customer: {
    id: number;
    legalName: string;
    docType: CustomerDocType | null;
    docNumber: string | null;
    vatCondition: VatCondition;
    phone: string | null;
    active: boolean;
  };
  /** Articles with any stockpile movement, pending ones first, then by code. */
  articles: CustomerStockpileArticle[];
  /** Oldest first. */
  openSources: OpenStockpileSource[];
  /** Newest first. */
  history: StockpileHistoryEntry[];
}

interface MovementRow {
  id: number;
  articleId: number;
  quantity: string;
  createdOn: string;
  documentId: number | null;
  documentType: DocumentType | null;
  documentStatus: DocumentStatus | null;
  documentDate: string | null;
  letter: DocumentLetter | null;
  pointOfSale: number | null;
  number: number | null;
  originId: number | null;
  pendingAfter: string;
}

function kindOf(row: Pick<MovementRow, "documentType" | "quantity">): StockpileMovementKind {
  if (row.documentType === null) return "opening";
  if (row.documentType === "invoice") return "invoice";
  if (row.documentType === "credit_note") return "credit_note";
  return toDecimal(row.quantity).isNegative() ? "delivery" : "delivery_void";
}

/**
 * Everything we owe one customer: per article invoiced / credited / delivered / pending and what
 * can be delivered now, the stockpile invoices still open (deliveries allocated oldest-first,
 * display only) and the movement history with the running pending per article. Null when the
 * customer does not exist. No prices.
 */
export async function getCustomerStockpile(db: Db, customerId: number): Promise<CustomerStockpile | null> {
  const [customer] = await db
    .select({
      id: customers.id,
      legalName: customers.legalName,
      docType: customers.docType,
      docNumber: customers.docNumber,
      vatCondition: customers.vatCondition,
      phone: customers.phone,
      active: customers.active,
    })
    .from(customers)
    .where(eq(customers.id, customerId));
  if (customer === undefined) return null;

  const movements: MovementRow[] = await db
    .select({
      id: stockpileMovements.id,
      articleId: stockpileMovements.articleId,
      quantity: stockpileMovements.quantity,
      createdOn: happenedOn,
      documentId: stockpileMovements.documentId,
      documentType: documents.type,
      documentStatus: documents.status,
      documentDate: documents.date,
      letter: documents.letter,
      pointOfSale: documents.pointOfSale,
      number: documents.number,
      originId: documents.originId,
      pendingAfter: sql<string>`(sum(${stockpileMovements.quantity}) over (partition by ${stockpileMovements.articleId} order by ${stockpileMovements.createdAt}, ${stockpileMovements.id}))::numeric(18, 3)::text`,
    })
    .from(stockpileMovements)
    .leftJoin(documents, eq(documents.id, stockpileMovements.documentId))
    .where(eq(stockpileMovements.customerId, customerId))
    .orderBy(asc(stockpileMovements.createdAt), asc(stockpileMovements.id));

  const articleIds = [...new Set(movements.map((row) => row.articleId))];
  const articleRows =
    articleIds.length === 0
      ? []
      : await db
          .select({
            id: articles.id,
            code: articles.code,
            description: articles.description,
            unitCode: units.code,
            active: articles.active,
          })
          .from(articles)
          .innerJoin(units, eq(units.id, articles.unitId))
          .where(inArray(articles.id, articleIds));
  const articleById = new Map(articleRows.map((row) => [row.id, row]));

  // The same oldest-first allocation and availability (pending − reservations by credit notes
  // awaiting CAE) the credit-note rule and the delivery limit use.
  const { allocated, available } = await stockpileAllocation(db, customerId, { articleIds });

  const totals = new Map<number, { invoiced: Decimal; credited: Decimal; delivered: Decimal; pending: Decimal; lastDelivery: string | null }>();
  for (const row of movements) {
    const quantity = toDecimal(row.quantity);
    const entry = totals.get(row.articleId) ?? { invoiced: ZERO, credited: ZERO, delivered: ZERO, pending: ZERO, lastDelivery: null };
    entry.pending = entry.pending.plus(quantity);
    switch (kindOf(row)) {
      case "opening":
      case "invoice":
        entry.invoiced = entry.invoiced.plus(quantity);
        break;
      case "credit_note":
        entry.credited = entry.credited.minus(quantity);
        break;
      case "delivery":
      case "delivery_void":
        entry.delivered = entry.delivered.minus(quantity);
        if (row.documentStatus === "issued" && quantity.isNegative()) {
          const date = row.documentDate!;
          if (entry.lastDelivery === null || date > entry.lastDelivery) entry.lastDelivery = date;
        }
        break;
    }
    totals.set(row.articleId, entry);
  }

  const articleList: CustomerStockpileArticle[] = [...totals].map(([articleId, entry]) => {
    const article = articleById.get(articleId)!;
    const now = available.get(articleId) ?? ZERO;
    return {
      articleId,
      code: article.code,
      description: article.description,
      unitCode: article.unitCode,
      active: article.active,
      invoiced: toQuantityString(entry.invoiced),
      credited: toQuantityString(entry.credited),
      delivered: toQuantityString(entry.delivered),
      pending: toQuantityString(entry.pending),
      available: toQuantityString(now.isNegative() ? ZERO : now),
      lastDeliveryDate: entry.lastDelivery,
    };
  });
  articleList.sort((a, b) => {
    const pa = toDecimal(a.pending).greaterThan(0);
    const pb = toDecimal(b.pending).greaterThan(0);
    if (pa !== pb) return pa ? -1 : 1;
    return a.code < b.code ? -1 : a.code > b.code ? 1 : a.articleId - b.articleId;
  });

  const labels = new Map<number, string>();
  for (const row of movements) {
    if (row.documentId !== null && row.documentType !== null && !labels.has(row.documentId)) {
      labels.set(row.documentId, documentLabel({ type: row.documentType, letter: row.letter!, pointOfSale: row.pointOfSale!, number: row.number }));
    }
  }
  const openByDocument = new Map<string, OpenStockpileSource>();
  for (const line of allocated) {
    if (!toDecimal(line.pending).greaterThan(0)) continue;
    const key = String(line.documentId ?? "opening");
    const source = openByDocument.get(key) ?? {
      documentId: line.documentId,
      label: line.documentId === null ? null : (labels.get(line.documentId) ?? null),
      date: line.date,
      lines: [],
    };
    const article = articleById.get(line.articleId)!;
    source.lines.push({
      articleId: line.articleId,
      quantity: line.quantity,
      delivered: line.delivered,
      pending: line.pending,
      code: article.code,
      description: article.description,
      unitCode: article.unitCode,
    });
    openByDocument.set(key, source);
  }

  const history: StockpileHistoryEntry[] = movements
    .map((row) => {
      const kind = kindOf(row);
      const article = articleById.get(row.articleId)!;
      return {
        movementId: row.id,
        date: kind === "opening" || kind === "delivery_void" ? row.createdOn : row.documentDate!,
        kind,
        documentId: row.documentId,
        documentType: row.documentType,
        documentStatus: row.documentStatus,
        label: row.documentId === null ? null : (labels.get(row.documentId) ?? null),
        articleId: row.articleId,
        code: article.code,
        description: article.description,
        unitCode: article.unitCode,
        quantity: toQuantityString(row.quantity),
        pendingAfter: toQuantityString(row.pendingAfter),
      };
    })
    .reverse();

  return {
    customer,
    articles: articleList,
    openSources: [...openByDocument.values()],
    history,
  };
}

// ---------------------------------------------------------------------------------------------
// Per article (the owner's key report).
// ---------------------------------------------------------------------------------------------

export interface PendingByArticle {
  articleId: number;
  code: string;
  description: string;
  unitCode: string;
  active: boolean;
  /** What we owe of this article, all customers. */
  pending: string;
  /** Customers we owe it to. */
  customers: number;
  /** `current_stock`; may be negative. */
  stock: string;
  /** max(0, pending − stock): what is missing to deliver every stockpile today. */
  shortage: string;
}

/**
 * Per article, everything we owe across customers against the current stock ("debemos 800
 * bolsas de cemento y tenemos 300"), biggest shortage first, then by code. No prices.
 */
export async function listPendingByArticle(db: Db): Promise<PendingByArticle[]> {
  // Both views name their columns `article_id` / `quantity`: aggregate the pending first.
  const owed = db.$with("owed").as(
    db
      .select({
        articleId: sql<number>`${pendingStockpile.articleId}`.as("owed_article_id"),
        pending: sql<string>`sum(${pendingStockpile.quantity})::numeric(18, 3)::text`.as("owed_pending"),
        customers: sql<number>`count(*)::int`.as("owed_customers"),
      })
      .from(pendingStockpile)
      .where(gt(pendingStockpile.quantity, "0"))
      .groupBy(pendingStockpile.articleId),
  );
  const rows = await db
    .with(owed)
    .select({
      articleId: articles.id,
      code: articles.code,
      description: articles.description,
      unitCode: units.code,
      active: articles.active,
      pending: owed.pending,
      customers: owed.customers,
      stock: sql<string>`(select cs.quantity::text from ${currentStock} cs where cs.article_id = ${articles.id})`,
    })
    .from(owed)
    .innerJoin(articles, eq(articles.id, owed.articleId))
    .innerJoin(units, eq(units.id, articles.unitId));
  return rows
    .map((row) => {
      const missing = toDecimal(row.pending).minus(toDecimal(row.stock));
      return {
        ...row,
        pending: toQuantityString(row.pending),
        stock: toQuantityString(row.stock),
        shortage: toQuantityString(missing.isNegative() ? ZERO : missing),
      };
    })
    .sort((a, b) => {
      const diff = toDecimal(b.shortage).comparedTo(toDecimal(a.shortage));
      if (diff !== 0) return diff;
      return a.code < b.code ? -1 : a.code > b.code ? 1 : a.articleId - b.articleId;
    });
}
