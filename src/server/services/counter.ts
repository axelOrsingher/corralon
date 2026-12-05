import { and, asc, desc, eq, inArray, isNull, like, ne, or, sql, type SQL } from "drizzle-orm";

import { isGenericCustomer } from "@/domain/customer";
import { DomainError } from "@/domain/errors";
import { invoiceLetter } from "@/domain/invoice-letter";
import { type Decimal, ZERO, formatQuantity, toDecimal, toQuantityString } from "@/domain/money";
import { type DocumentTotals, calculateDocumentTotals } from "@/domain/totals";
import type { CustomerDocType, DocumentLetter, DocumentType, InvoiceLetter, PaymentTerm, VatCondition } from "@/domain/types";
import {
  accountBalances,
  articles,
  auditLog,
  currentStock,
  customers,
  documents,
  paymentApplications,
  priceLists,
  units,
} from "@/server/db/schema";
import type { Db } from "@/server/db/types";

import { getCompanySettings } from "./company";
import { searchCustomers } from "./customers";
import {
  customerPriceList,
  getConversionStatus,
  getDocument,
  getStockpileCreditPreview,
} from "./documents";
import { getCurrentPrices } from "./pricing";
import { escapeLike, foldedContains, searchTerms } from "./search";

// Read-only lookups of the counter screens (T14): the customer picker and the article search of
// the document editor. Nothing here writes; prices, letters and balances are read the same way
// the documents service reads them when it saves (it recomputes everything anyway).

/** A customer as the document editor shows it. */
export interface CounterCustomer {
  id: number;
  legalName: string;
  docType: CustomerDocType | null;
  docNumber: string | null;
  vatCondition: VatCondition;
  phone: string | null;
  active: boolean;
  /** The list it buys with: its own, or the default one (DECISIONES 49). */
  priceListId: number;
  priceListName: string;
  /** From `account_balances` (sum of movements). Positive = the customer owes. */
  balance: string;
  /** "Consumidor Final" without document (DECISIONES 38). */
  isGeneric: boolean;
  /**
   * Letter an invoice to this customer gets today (`invoiceLetter`, DECISIONES 19). Shown
   * only: the invoicing service computes it again when it issues.
   */
  invoiceLetter: InvoiceLetter;
}

const customerColumns = {
  id: customers.id,
  legalName: customers.legalName,
  docType: customers.docType,
  docNumber: customers.docNumber,
  vatCondition: customers.vatCondition,
  phone: customers.phone,
  active: customers.active,
  priceListId: customers.priceListId,
};

type CustomerRow = {
  id: number;
  legalName: string;
  docType: CustomerDocType | null;
  docNumber: string | null;
  vatCondition: VatCondition;
  phone: string | null;
  active: boolean;
  priceListId: number | null;
};

/** Adds list, balance, generic flag and invoice letter to customer rows (three queries). */
async function enrichCustomers(db: Db, rows: readonly CustomerRow[]): Promise<CounterCustomer[]> {
  if (rows.length === 0) return [];
  const settings = await getCompanySettings(db);
  const lists = await db.select({ id: priceLists.id, name: priceLists.name }).from(priceLists).orderBy(asc(priceLists.id));
  const defaultList = await customerPriceList(db, { priceListId: null });
  const listName = new Map(lists.map((list) => [list.id, list.name]));
  const balances = await db
    .select({ customerId: accountBalances.customerId, balance: accountBalances.balance })
    .from(accountBalances)
    .where(
      inArray(
        accountBalances.customerId,
        rows.map((row) => row.id),
      ),
    );
  const balanceOf = new Map(balances.map((row) => [row.customerId, row.balance]));
  return rows.map((row) => {
    const priceListId = row.priceListId ?? defaultList.id;
    return {
      id: row.id,
      legalName: row.legalName,
      docType: row.docType,
      docNumber: row.docNumber,
      vatCondition: row.vatCondition,
      phone: row.phone,
      active: row.active,
      priceListId,
      priceListName: listName.get(priceListId) ?? defaultList.name,
      balance: balanceOf.get(row.id) ?? "0.00",
      isGeneric: isGenericCustomer(row),
      invoiceLetter: invoiceLetter(row.vatCondition, {
        companyVatCondition: settings.vatCondition,
        monotaxInvoiceLetter: settings.monotaxInvoiceLetter,
      }),
    };
  });
}

/** One customer for the editor (also inactive ones: a document made from another keeps its customer). */
export async function getCounterCustomer(db: Db, customerId: number): Promise<CounterCustomer | null> {
  const rows = await db.select(customerColumns).from(customers).where(eq(customers.id, customerId)).limit(1);
  const [customer] = await enrichCustomers(db, rows);
  return customer ?? null;
}

/** The generic "Consumidor Final" customer, the editor's default; null if it does not exist. */
export async function getGenericCustomer(db: Db): Promise<CounterCustomer | null> {
  const rows = await db
    .select(customerColumns)
    .from(customers)
    .where(and(isNull(customers.docNumber), eq(customers.active, true)))
    .orderBy(asc(customers.id));
  const generic = rows.find((row) => isGenericCustomer(row));
  if (generic === undefined) return null;
  const [customer] = await enrichCustomers(db, [generic]);
  return customer ?? null;
}

/** Customer picker: active customers by name, document or phone (`searchCustomers`), enriched. */
export async function searchCounterCustomers(
  db: Db,
  query: string,
  limit = 8,
): Promise<CounterCustomer[]> {
  return enrichCustomers(db, await searchCustomers(db, query, limit));
}

/** An article as the editor's search shows it. */
export interface CounterArticle {
  id: number;
  code: string;
  description: string;
  unitCode: string;
  /** Percent, as stored: "21.00". */
  vatRate: string;
  /** Current price WITHOUT VAT in the customer's list; null when the list has none. */
  price: string | null;
  /** From `current_stock`, may be negative (DECISIONES 64). */
  stock: string;
}

export const COUNTER_ARTICLE_SEARCH_LIMIT = 12;

const articleColumns = {
  id: articles.id,
  code: articles.code,
  description: articles.description,
  unitCode: units.code,
  vatRate: articles.vatRate,
  stock: currentStock.quantity,
};

function articleQuery(db: Db) {
  return db
    .select(articleColumns)
    .from(articles)
    .innerJoin(units, eq(units.id, articles.unitId))
    .innerJoin(currentStock, eq(currentStock.articleId, articles.id));
}

async function withCustomerPrices(
  db: Db,
  rows: readonly Omit<CounterArticle, "price">[],
  customerId: number,
): Promise<CounterArticle[]> {
  if (rows.length === 0) return [];
  const [customer] = await db
    .select({ priceListId: customers.priceListId })
    .from(customers)
    .where(eq(customers.id, customerId))
    .limit(1);
  const list = await customerPriceList(db, { priceListId: customer?.priceListId ?? null });
  const prices = await getCurrentPrices(
    db,
    rows.map((row) => row.id),
  );
  return rows.map((row) => ({ ...row, price: prices.get(row.id)?.get(list.id) ?? null }));
}

export interface CounterArticleSearch {
  rows: CounterArticle[];
  /** The article whose code is exactly the query (ignoring case and spaces), when there is one. */
  exactCode: CounterArticle | null;
}

/**
 * Article search of the editor: active articles where every word appears in the code, the
 * description or the supplier code (ignoring case and accents). An exact code match comes
 * first, then codes that start with the query, then by code. Prices are those of the
 * customer's list.
 */
export async function searchCounterArticles(
  db: Db,
  input: { query: string; customerId: number; limit?: number },
): Promise<CounterArticleSearch> {
  const query = input.query.trim();
  const terms = searchTerms(query);
  if (terms.length === 0) return { rows: [], exactCode: null };
  const conditions: SQL[] = [eq(articles.active, true)];
  for (const term of terms) {
    const anyField = or(
      foldedContains(articles.code, term),
      foldedContains(articles.description, term),
      foldedContains(articles.supplierCode, term),
    );
    if (anyField !== undefined) conditions.push(anyField);
  }
  const lowered = query.toLowerCase();
  const limit = Math.min(Math.max(Math.trunc(input.limit ?? COUNTER_ARTICLE_SEARCH_LIMIT) || 1, 1), 50);
  const rows = await articleQuery(db)
    .where(and(...conditions))
    .orderBy(
      desc(sql`lower(${articles.code}) = ${lowered}`),
      desc(sql`lower(${articles.code}) like ${`${escapeLike(lowered)}%`}`),
      asc(articles.code),
      asc(articles.id),
    )
    .limit(limit);
  const priced = await withCustomerPrices(db, rows, input.customerId);
  const exact = priced.find((row) => row.code.toLowerCase() === lowered) ?? null;
  return { rows: priced, exactCode: exact };
}

/** The given articles with the prices of the customer's list (re-pricing after a customer change). */
export async function getCounterArticles(
  db: Db,
  input: { articleIds: readonly number[]; customerId: number },
): Promise<CounterArticle[]> {
  const ids = [...new Set(input.articleIds)];
  if (ids.length === 0) return [];
  const rows = await articleQuery(db).where(inArray(articles.id, ids));
  return withCustomerPrices(db, rows, input.customerId);
}

/**
 * Where the price of each line of a draft came from (`list` / `manual` / `origin`), in line
 * order, read from the draft's latest `create` / `update` audit row (DECISIONES 49). The editor
 * uses it to keep typed prices typed and let list prices follow the list. Null when unknown.
 */
export async function getDraftPriceSources(db: Db, documentId: number): Promise<string[] | null> {
  const [row] = await db
    .select({ data: auditLog.data })
    .from(auditLog)
    .where(
      and(
        eq(auditLog.entity, "documents"),
        eq(auditLog.entityId, documentId),
        inArray(auditLog.action, ["create", "update"]),
      ),
    )
    .orderBy(desc(auditLog.id))
    .limit(1);
  const items = (row?.data as { items?: { priceSource?: unknown }[] } | null)?.items;
  if (!Array.isArray(items)) return null;
  return items.map((item) => (typeof item.priceSource === "string" ? item.priceSource : "list"));
}

// ---------------------------------------------------------------------------------------------
// What a sale left stored (result screen, reused requests).
// ---------------------------------------------------------------------------------------------

/** A document as the result screens name it (`documentLabel` input). */
export interface DocumentRef {
  id: number;
  type: DocumentType;
  letter: DocumentLetter;
  pointOfSale: number;
  number: number | null;
  status: string;
}

const refColumns = {
  id: documents.id,
  type: documents.type,
  letter: documents.letter,
  pointOfSale: documents.pointOfSale,
  number: documents.number,
  status: documents.status,
};

/** The given documents, in id order (missing ids are left out). */
export async function getDocumentRefs(db: Db, ids: readonly number[]): Promise<DocumentRef[]> {
  if (ids.length === 0) return [];
  return db.select(refColumns).from(documents).where(inArray(documents.id, [...new Set(ids)])).orderBy(asc(documents.id));
}

export interface SaleFacts {
  /** As stored on the invoice. */
  paymentTerm: PaymentTerm | null;
  /** A receipt that is not voided pays (part of) the invoice: the cash sale's cobro. */
  receiptIssued: boolean;
  /** That receipt (the first one), for the link on the result screen; null when none. */
  receiptId: number | null;
  /** Issued delivery notes made from the invoice, oldest first. */
  deliveryNotes: DocumentRef[];
}

/**
 * What exists for invoice `invoiceId` right now: its stored payment term, whether a receipt
 * pays it and its issued delivery notes. The result screen reads it instead of assuming what a
 * submit asked for (a reused request returns the invoice as it was saved the first time).
 */
export async function getSaleFacts(db: Db, invoiceId: number): Promise<SaleFacts> {
  const [invoice] = await db
    .select({ paymentTerm: documents.paymentTerm })
    .from(documents)
    .where(eq(documents.id, invoiceId));
  if (invoice === undefined) throw new DomainError("document_not_found");
  const [receipt] = await db
    .select({ id: paymentApplications.id, receiptId: paymentApplications.receiptId })
    .from(paymentApplications)
    .innerJoin(documents, eq(documents.id, paymentApplications.receiptId))
    .where(and(eq(paymentApplications.documentId, invoiceId), ne(documents.status, "voided")))
    .orderBy(asc(paymentApplications.receiptId))
    .limit(1);
  const deliveryNotes = await db
    .select(refColumns)
    .from(documents)
    .where(and(eq(documents.originId, invoiceId), eq(documents.type, "delivery_note"), eq(documents.status, "issued")))
    .orderBy(asc(documents.id));
  return {
    paymentTerm: invoice.paymentTerm,
    receiptIssued: receipt !== undefined,
    receiptId: receipt?.receiptId ?? null,
    deliveryNotes,
  };
}

// ---------------------------------------------------------------------------------------------
// Drafts turned into a sale from the editor.
// ---------------------------------------------------------------------------------------------

/**
 * `clientRequestId` the counter actions send for a sale or delivery note made from draft quote
 * `draftId`: the draft id travels inside the key stored in the `client_request` audit row, so a
 * draft whose sale exists is recognized even if deleting it failed (DECISIONES 77).
 */
export function draftRequestKey(draftId: number, clientRequestId: string): string {
  return `draft:${draftId}:${clientRequestId}`;
}

/**
 * The sale already made from draft quote `draftId` through the editor: an invoice that exists
 * for the customer (pending or authorized), a delivery note that is not voided, or a rejected
 * invoice whose "entregar ahora" delivery note took the goods. Null when there is none.
 */
export async function findSaleOfDraft(db: Db, draftId: number): Promise<DocumentRef | null> {
  const rows = await db
    .select(refColumns)
    .from(documents)
    .innerJoin(
      auditLog,
      and(eq(auditLog.entity, "documents"), eq(auditLog.entityId, documents.id), eq(auditLog.action, "client_request")),
    )
    .where(
      and(
        inArray(documents.type, ["invoice", "delivery_note"]),
        like(sql<string>`${auditLog.data}->>'clientRequestId'`, `draft:${draftId}:%`),
      ),
    )
    .orderBy(asc(documents.id));
  for (const row of rows) {
    if (row.type === "invoice" && (row.status === "pending_cae" || row.status === "authorized")) return row;
    if (row.type === "delivery_note" && row.status !== "voided") return row;
  }
  for (const row of rows) {
    if (row.type !== "invoice") continue;
    const [note] = await db
      .select(refColumns)
      .from(documents)
      .where(and(eq(documents.originId, row.id), eq(documents.type, "delivery_note"), eq(documents.status, "issued")))
      .orderBy(asc(documents.id))
      .limit(1);
    if (note !== undefined) return note;
  }
  return null;
}

// ---------------------------------------------------------------------------------------------
// Credit note preview.
// ---------------------------------------------------------------------------------------------

export interface CreditNotePreview {
  /** What the credit note would copy: invoice item and quantity (canonical). */
  lines: { itemId: number; quantity: string }[];
  totals: DocumentTotals;
}

/**
 * The amounts (net, VAT per rate, total) a credit note on authorized invoice `invoiceId` would
 * carry for `selection` (omitted: the whole credit note, which on a stockpile invoice is only
 * what was not withdrawn). Same items, prices and functions the service copies and adds up; it
 * re-checks each line against what can still be credited. Read-only. Throws
 * `document_not_found`, `invalid_conversion`, `nothing_left_to_convert`,
 * `stockpile_nothing_pending`, `conversion_quantity_exceeded`,
 * `stockpile_credit_exceeds_pending`, `invalid_quantity`.
 */
export async function previewCreditNote(
  db: Db,
  input: { invoiceId: number; selection?: readonly { originItemId: number; quantity: string }[] },
): Promise<CreditNotePreview> {
  const invoice = await getDocument(db, input.invoiceId);
  if (invoice === null) throw new DomainError("document_not_found");
  if (invoice.type !== "invoice" || invoice.status !== "authorized") throw new DomainError("invalid_conversion");

  const creditable = new Map<number, Decimal>();
  /** Stockpile: something is left to credit, but it was withdrawn. */
  let stockpileWithdrawn = false;
  if (invoice.isStockpile) {
    for (const line of await getStockpileCreditPreview(db, invoice.id)) {
      creditable.set(line.itemId, toDecimal(line.creditableNow));
      if (toDecimal(line.creditable).greaterThan(0)) stockpileWithdrawn = true;
    }
  } else {
    for (const line of await getConversionStatus(db, invoice.id)) {
      creditable.set(line.itemId, toDecimal(line.remaining.credit_note));
    }
  }

  const byId = new Map(invoice.items.map((item) => [item.id, item]));
  let requested: { itemId: number; quantity: Decimal }[];
  if (input.selection === undefined) {
    requested = invoice.items
      .map((item) => ({ itemId: item.id, quantity: creditable.get(item.id) ?? ZERO }))
      .filter((line) => line.quantity.greaterThan(0));
    if (requested.length === 0) {
      throw new DomainError(stockpileWithdrawn ? "stockpile_nothing_pending" : "nothing_left_to_convert");
    }
  } else {
    const sums = new Map<number, Decimal>();
    for (const line of input.selection) {
      if (!byId.has(line.originItemId)) throw new DomainError("invalid_conversion");
      let quantity: Decimal;
      try {
        quantity = toDecimal(line.quantity);
      } catch {
        throw new DomainError("invalid_quantity");
      }
      if (!quantity.isFinite() || quantity.lessThanOrEqualTo(0) || quantity.decimalPlaces() > 3) {
        throw new DomainError("invalid_quantity");
      }
      sums.set(line.originItemId, (sums.get(line.originItemId) ?? ZERO).plus(quantity));
    }
    requested = [];
    for (const item of invoice.items) {
      const quantity = sums.get(item.id);
      if (quantity === undefined) continue;
      const left = creditable.get(item.id) ?? ZERO;
      if (quantity.greaterThan(left)) {
        throw invoice.isStockpile
          ? new DomainError("stockpile_credit_exceeds_pending", { code: item.articleCode, pending: formatQuantity(left) })
          : new DomainError("conversion_quantity_exceeded", { code: item.articleCode, remaining: formatQuantity(left) });
      }
      requested.push({ itemId: item.id, quantity });
    }
  }

  const totals = calculateDocumentTotals(
    requested.map((line) => {
      const item = byId.get(line.itemId)!;
      return {
        quantity: toQuantityString(line.quantity),
        unitPrice: item.unitPrice,
        discountPct: item.discountPct,
        vatRate: item.vatRate,
      };
    }),
  );
  return {
    lines: requested.map((line) => ({ itemId: line.itemId, quantity: toQuantityString(line.quantity) })),
    totals,
  };
}
