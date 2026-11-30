import { and, asc, eq, inArray, ne, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";

import { BUSINESS_TIME_ZONE } from "@/domain/dates";
import { DomainError } from "@/domain/errors";
import { type Decimal, ZERO, formatQuantity, sum, toDecimal, toQuantityString } from "@/domain/money";
import {
  type AllocatedStockpileSource,
  type StockpileCreditReason,
  type StockpileDeliveryLineInput,
  type StockpileSource,
  allocateStockpileSources,
  assertWithinPending,
  normalizeStockpileDeliveryLines,
  stockpileCreditableLines,
} from "@/domain/stockpiles";
import {
  articles,
  auditLog,
  documentItems,
  documents,
  pendingStockpile,
  stockMovements,
  stockpileMovements,
} from "@/server/db/schema";
import type { Db } from "@/server/db/types";

import type { Actor } from "../audit";
import { getCompanySettings } from "../company";

import { loadChain } from "./chain";
import { type StockWarning, writeDeliveryMovements } from "./delivery-notes";
import type { InvoicingHook } from "./fiscal";
import type { ResolvedItem } from "./items";
import { loadCustomer } from "./items";
import { markVoided } from "./lifecycle";
import { lockCustomer } from "./receipts";
import {
  DOCUMENT_ENTITY,
  type DocumentRow,
  insertDocument,
  lockChain,
  movementsWrittenByCaller,
  normalizeNotes,
  resolveDocumentDate,
} from "./write";

// Stockpiles ("acopios", T17). Rules in docs/DECISIONES.md 10, 12 and the T17 entries.
//
// - A stockpile invoice is an invoice with `is_stockpile`. When it is AUTHORIZED (on every
//   authorization path: the registered hook `stockpileHook`) it posts one +quantity
//   `stockpile_movements` row per article. It moves no stock and is never delivered through its
//   chain.
// - A stockpile delivery is a delivery note with `is_stockpile` and NO origin: the pool is per
//   customer + article across all their stockpile invoices and opening balances. In one
//   transaction: the delivery note, its stock out (`delivery_note` movements) and the
//   −quantity stockpile movements.
// - A credit note on a stockpile invoice reverts only what the oldest-first allocation leaves
//   pending on THAT invoice (`stockpileAllocation`, the same one the screen shows); on
//   authorization the same hook posts the −quantity stockpile movements. It never returns goods.
//
// Locks, always in this order (no deadlocks): documents first (the chain being converted or
// authorized, the delivery being voided), then the CUSTOMER row (`FOR NO KEY UPDATE`, same lock
// as receipts), then the numbering counter. Every write that reads "what is pending" for a
// customer takes the customer lock first, so concurrent deliveries cannot both take the same
// pending quantity.

export const STOCKPILES = movementsWrittenByCaller("stockpiles");

/**
 * What the customer can withdraw now per article: the pending balance (`pending_stockpile`, sum
 * of movements) minus what stockpile credit notes still waiting for their CAE (`pending_cae`)
 * will revert when authorized (they are reserved, so the hook never takes the balance below
 * zero). `excludeDocumentId`: a credit note being created does not reserve against itself.
 * Read it holding the customer lock when it decides a write.
 */
export async function availableStockpile(
  tx: Db,
  customerId: number,
  options: { articleIds?: readonly number[]; excludeDocumentId?: number } = {},
): Promise<Map<number, Decimal>> {
  const ids = options.articleIds === undefined ? undefined : [...new Set(options.articleIds)];
  if (ids !== undefined && ids.length === 0) return new Map();
  const pending = await tx
    .select({ articleId: pendingStockpile.articleId, quantity: pendingStockpile.quantity })
    .from(pendingStockpile)
    .where(
      and(
        eq(pendingStockpile.customerId, customerId),
        ids === undefined ? undefined : inArray(pendingStockpile.articleId, ids),
      ),
    );
  const reserved = await tx
    .select({
      articleId: documentItems.articleId,
      quantity: sql<string>`sum(${documentItems.quantity})`,
    })
    .from(documentItems)
    .innerJoin(documents, eq(documents.id, documentItems.documentId))
    .where(
      and(
        eq(documents.customerId, customerId),
        eq(documents.type, "credit_note"),
        eq(documents.isStockpile, true),
        eq(documents.status, "pending_cae"),
        options.excludeDocumentId === undefined ? undefined : ne(documents.id, options.excludeDocumentId),
        ids === undefined ? undefined : inArray(documentItems.articleId, ids),
      ),
    )
    .groupBy(documentItems.articleId);
  const result = new Map<number, Decimal>();
  for (const row of pending) result.set(row.articleId, toDecimal(row.quantity));
  for (const row of reserved) {
    result.set(row.articleId, (result.get(row.articleId) ?? ZERO).minus(toDecimal(row.quantity)));
  }
  return result;
}

export interface StockpileAllocation {
  /** `allocateStockpileSources` over the customer's sources (opening first, then invoices). */
  allocated: AllocatedStockpileSource[];
  /** Per article, the pool minus what credit notes awaiting CAE reserve (= `availableStockpile`). */
  available: Map<number, Decimal>;
}

const invoiceOfCredit = alias(documents, "stockpile_credited_invoice");

/** Day (Argentina) a movement was written: the date of an opening balance. */
const movementDay = sql<string>`to_char((${stockpileMovements.createdAt} at time zone ${BUSINESS_TIME_ZONE})::date, 'YYYY-MM-DD')`;

/**
 * The one oldest-first allocation of a customer's stockpile (DECISIONES 70), shared by the
 * customer screen and the credit-note rule. Sources: one opening balance per article (movements
 * without document), one per (stockpile invoice, article) with its net = invoiced − its
 * authorized credit notes − its credit notes awaiting CAE (reserved: as if already reverted, so
 * deliveries are allocated to what can really leave). Deliveries (net of voided ones) are
 * allocated to them with `allocateStockpileSources`. `excludeDocumentId`: a credit note being
 * validated does not reserve against itself. Read it holding the customer lock when it decides
 * a write.
 */
export async function stockpileAllocation(
  tx: Db,
  customerId: number,
  options: { articleIds?: readonly number[]; excludeDocumentId?: number } = {},
): Promise<StockpileAllocation> {
  const ids = options.articleIds === undefined ? undefined : [...new Set(options.articleIds)];
  if (ids !== undefined && ids.length === 0) return { allocated: [], available: new Map() };
  const movements = await tx
    .select({
      articleId: stockpileMovements.articleId,
      quantity: stockpileMovements.quantity,
      day: movementDay,
      documentId: stockpileMovements.documentId,
      type: documents.type,
      date: documents.date,
      originId: documents.originId,
      originDate: invoiceOfCredit.date,
    })
    .from(stockpileMovements)
    .leftJoin(documents, eq(documents.id, stockpileMovements.documentId))
    .leftJoin(invoiceOfCredit, eq(invoiceOfCredit.id, documents.originId))
    .where(
      and(
        eq(stockpileMovements.customerId, customerId),
        ids === undefined ? undefined : inArray(stockpileMovements.articleId, ids),
      ),
    )
    .orderBy(asc(stockpileMovements.id));
  const reservations = await tx
    .select({
      articleId: documentItems.articleId,
      invoiceId: documents.originId,
      invoiceDate: invoiceOfCredit.date,
      quantity: sql<string>`sum(${documentItems.quantity})::text`,
    })
    .from(documentItems)
    .innerJoin(documents, eq(documents.id, documentItems.documentId))
    .leftJoin(invoiceOfCredit, eq(invoiceOfCredit.id, documents.originId))
    .where(
      and(
        eq(documents.customerId, customerId),
        eq(documents.type, "credit_note"),
        eq(documents.isStockpile, true),
        eq(documents.status, "pending_cae"),
        options.excludeDocumentId === undefined ? undefined : ne(documents.id, options.excludeDocumentId),
        ids === undefined ? undefined : inArray(documentItems.articleId, ids),
      ),
    )
    .groupBy(documentItems.articleId, documents.originId, invoiceOfCredit.date);

  const sources = new Map<string, StockpileSource & { quantity: Decimal }>();
  const addSource = (documentId: number | null, date: string, articleId: number, quantity: Decimal) => {
    const key = `${documentId ?? "opening"}:${articleId}`;
    const entry = sources.get(key) ?? { documentId, date, articleId, quantity: ZERO };
    if (date < entry.date) entry.date = date;
    entry.quantity = entry.quantity.plus(quantity);
    sources.set(key, entry);
  };
  const delivered = new Map<number, Decimal>();
  const available = new Map<number, Decimal>();
  const addAvailable = (articleId: number, quantity: Decimal) =>
    available.set(articleId, (available.get(articleId) ?? ZERO).plus(quantity));

  for (const row of movements) {
    const quantity = toDecimal(row.quantity);
    addAvailable(row.articleId, quantity);
    if (row.documentId === null) addSource(null, row.day, row.articleId, quantity);
    else if (row.type === "invoice") addSource(row.documentId, row.date!, row.articleId, quantity);
    // A credit note reverts its own invoice.
    else if (row.type === "credit_note" && row.originId !== null) {
      addSource(row.originId, row.originDate ?? row.date!, row.articleId, quantity);
    } else delivered.set(row.articleId, (delivered.get(row.articleId) ?? ZERO).minus(quantity));
  }
  for (const row of reservations) {
    const quantity = toDecimal(row.quantity);
    addAvailable(row.articleId, quantity.negated());
    if (row.invoiceId !== null) addSource(row.invoiceId, row.invoiceDate!, row.articleId, quantity.negated());
  }
  return { allocated: allocateStockpileSources([...sources.values()], delivered), available };
}

async function itemsByArticle(tx: Db, documentId: number): Promise<Map<number, Decimal>> {
  const items = await tx
    .select({ articleId: documentItems.articleId, quantity: documentItems.quantity })
    .from(documentItems)
    .where(eq(documentItems.documentId, documentId))
    .orderBy(asc(documentItems.id));
  const result = new Map<number, Decimal>();
  for (const item of items) {
    result.set(item.articleId, (result.get(item.articleId) ?? ZERO).plus(toDecimal(item.quantity)));
  }
  return result;
}

// ---------------------------------------------------------------------------------------------
// Stockpile invoices and their credit notes (called by invoices.ts / credit-notes.ts).
// ---------------------------------------------------------------------------------------------

/**
 * Stockpile rules of an invoice or credit note just created / issued, inside its creating
 * transaction (chain root locked). Called by `finishCreation` (invoices.ts: direct, from an
 * origin, fiscal drafts) and by `issueCreditNote`. Throws:
 *
 * - `stockpile_invalid_origin`: any invoice made from a stockpile delivery note (it was already
 *   invoiced as stockpile), or a stockpile invoice made from anything but a quote.
 * - `stockpile_origin_already_delivered`: a stockpile invoice from a quote of which more was
 *   delivered than what is left to invoice as stockpile (goods cannot be delivered twice).
 * - `stockpile_flag_mismatch`: a credit note whose stockpile flag is not its invoice's.
 * - `stockpile_credit_returns_goods`: a stockpile credit note marked "the goods come back"
 *   (nothing left through the invoice's chain; a returned delivery is voided from Acopios).
 * - `stockpile_credit_exceeds_pending`: a stockpile credit note crediting more on an invoice
 *   line than its `creditableNow` (`stockpileCreditLines`: what the oldest-first allocation
 *   leaves pending on that invoice, minus reservations). Takes the chain and customer locks.
 */
export async function assertStockpileRules(tx: Db, doc: DocumentRow): Promise<void> {
  if (doc.type !== "invoice" && doc.type !== "credit_note") return;
  const [origin] =
    doc.originId === null ? [] : await tx.select().from(documents).where(eq(documents.id, doc.originId));

  if (doc.type === "invoice") {
    if (origin?.isStockpile) throw new DomainError("stockpile_invalid_origin");
    if (!doc.isStockpile || origin === undefined) return;
    if (origin.type !== "quote") throw new DomainError("stockpile_invalid_origin");
    const { root } = await lockChain(tx, doc.id);
    const chain = await loadChain(tx, root.id, { excludeDocumentId: doc.id });
    const items = await tx
      .select({ originItemId: documentItems.originItemId, quantity: documentItems.quantity, code: articles.code })
      .from(documentItems)
      .innerJoin(articles, eq(articles.id, documentItems.articleId))
      .where(eq(documentItems.documentId, doc.id))
      .orderBy(asc(documentItems.id));
    const requested = new Map<number, { total: Decimal; code: string }>();
    for (const item of items) {
      if (item.originItemId === null) continue;
      const entry = requested.get(item.originItemId) ?? { total: ZERO, code: item.code };
      entry.total = entry.total.plus(toDecimal(item.quantity));
      requested.set(item.originItemId, entry);
    }
    for (const [originItemId, { total, code }] of requested) {
      const left = chain.remaining(originItemId, "delivery_note");
      if (total.greaterThan(left)) {
        throw new DomainError("stockpile_origin_already_delivered", { code, remaining: formatQuantity(left) });
      }
    }
    return;
  }

  // Credit note.
  if (origin === undefined) return;
  if (doc.isStockpile !== origin.isStockpile) throw new DomainError("stockpile_flag_mismatch");
  if (!doc.isStockpile) return;
  // Nothing of a stockpile invoice left through its chain: goods cannot come back through it.
  if (doc.returnsGoods) throw new DomainError("stockpile_credit_returns_goods");
  await lockChain(tx, doc.id);
  await lockCustomer(tx, doc.customerId);
  const lines = new Map(
    (await stockpileCreditLines(tx, origin, { excludeDocumentId: doc.id })).map((line) => [line.itemId, line]),
  );
  const items = await tx
    .select({ originItemId: documentItems.originItemId, quantity: documentItems.quantity })
    .from(documentItems)
    .where(eq(documentItems.documentId, doc.id))
    .orderBy(asc(documentItems.id));
  const requested = new Map<number, Decimal>();
  for (const item of items) {
    if (item.originItemId === null) continue;
    requested.set(item.originItemId, (requested.get(item.originItemId) ?? ZERO).plus(toDecimal(item.quantity)));
  }
  for (const [originItemId, quantity] of requested) {
    // An item of another document is rejected by the capacity check.
    const line = lines.get(originItemId);
    if (line === undefined) continue;
    if (quantity.greaterThan(toDecimal(line.creditableNow))) {
      throw new DomainError("stockpile_credit_exceeds_pending", {
        code: line.articleCode,
        pending: formatQuantity(line.creditableNow),
      });
    }
  }
}

/** One line of what a credit note on a stockpile invoice can revert. */
export interface StockpileCreditLine {
  /** `document_items.id` of the invoice line. */
  itemId: number;
  articleId: number;
  articleCode: string;
  description: string;
  /** numeric(14,3) strings. Invoiced on that line. */
  quantity: string;
  /** Left to credit on that line: invoiced − credited − in credit notes awaiting CAE. */
  creditable: string;
  /**
   * What a credit note can revert now: `creditable` capped to what the oldest-first allocation
   * leaves pending on THIS invoice and to what the customer can withdraw (DECISIONES 70).
   */
  creditableNow: string;
  /** Part of `creditable` that was already withdrawn (cannot be credited). */
  alreadyWithdrawn: string;
  /** In credit notes of this line still waiting for their CAE. */
  reservedByPendingNotes: string;
  /** Spanish text: `stockpiles.credit.reasons.<reasonKey>`. */
  reasonKey: StockpileCreditReason;
}

/**
 * Per line of stockpile invoice `invoice`, what a credit note can revert now (DECISIONES 70):
 * `stockpileCreditableLines` over the invoice's share of `stockpileAllocation`. Read it with the
 * chain root and the customer locked when it decides a write. `excludeDocumentId`: the credit
 * note being validated (neither in the chain nor reserving).
 */
export async function stockpileCreditLines(
  tx: Db,
  invoice: DocumentRow,
  options: { excludeDocumentId?: number } = {},
): Promise<StockpileCreditLine[]> {
  const { root } = await lockChain(tx, invoice.id);
  const chain = await loadChain(tx, root.id, { excludeDocumentId: options.excludeDocumentId });
  const items = await tx
    .select({
      id: documentItems.id,
      articleId: documentItems.articleId,
      quantity: documentItems.quantity,
      description: documentItems.description,
      code: articles.code,
    })
    .from(documentItems)
    .innerJoin(articles, eq(articles.id, documentItems.articleId))
    .where(eq(documentItems.documentId, invoice.id))
    .orderBy(asc(documentItems.id));
  const reservedRows = await tx
    .select({
      originItemId: documentItems.originItemId,
      quantity: sql<string>`sum(${documentItems.quantity})::text`,
    })
    .from(documentItems)
    .innerJoin(documents, eq(documents.id, documentItems.documentId))
    .where(
      and(
        eq(documents.originId, invoice.id),
        eq(documents.type, "credit_note"),
        eq(documents.status, "pending_cae"),
        options.excludeDocumentId === undefined ? undefined : ne(documents.id, options.excludeDocumentId),
      ),
    )
    .groupBy(documentItems.originItemId);
  const reserved = new Map(reservedRows.map((row) => [row.originItemId, row.quantity]));
  const { allocated, available } = await stockpileAllocation(tx, invoice.customerId, {
    articleIds: items.map((item) => item.articleId),
    excludeDocumentId: options.excludeDocumentId,
  });
  const invoicePending = new Map<number, Decimal>();
  for (const source of allocated) {
    if (source.documentId !== invoice.id) continue;
    invoicePending.set(source.articleId, (invoicePending.get(source.articleId) ?? ZERO).plus(toDecimal(source.pending)));
  }
  const results = stockpileCreditableLines(
    items.map((item) => ({
      itemId: item.id,
      articleId: item.articleId,
      creditable: chain.remaining(item.id, "credit_note"),
      reserved: reserved.get(item.id) ?? ZERO,
    })),
    invoicePending,
    available,
  );
  return items.map((item, index) => ({
    itemId: item.id,
    articleId: item.articleId,
    articleCode: item.code,
    description: item.description,
    quantity: toQuantityString(item.quantity),
    creditable: toQuantityString(chain.remaining(item.id, "credit_note")),
    creditableNow: results[index]!.creditableNow,
    alreadyWithdrawn: results[index]!.alreadyWithdrawn,
    reservedByPendingNotes: results[index]!.reservedByPendingNotes,
    reasonKey: results[index]!.reasonKey,
  }));
}

/**
 * For the credit note screen (T14): per line of stockpile invoice `invoiceId`, `creditableNow`,
 * `alreadyWithdrawn`, `reservedByPendingNotes` and `reasonKey` (Spanish text:
 * `stockpiles.credit.reasons.<reasonKey>`). A total credit note credits exactly `creditableNow`
 * and a partial one cannot exceed it per line (same function). Throws `document_not_found`,
 * `invalid_conversion` (not an invoice), `stockpile_flag_mismatch` (not a stockpile invoice).
 */
export async function getStockpileCreditPreview(db: Db, invoiceId: number): Promise<StockpileCreditLine[]> {
  return db.transaction(async (tx) => {
    const [invoice] = await tx.select().from(documents).where(eq(documents.id, invoiceId));
    if (invoice === undefined) throw new DomainError("document_not_found");
    if (invoice.type !== "invoice") throw new DomainError("invalid_conversion");
    if (!invoice.isStockpile) throw new DomainError("stockpile_flag_mismatch");
    return stockpileCreditLines(tx, invoice);
  });
}

/**
 * Selection of a TOTAL credit note (no selection given) on stockpile invoice `invoice`: only
 * what was not withdrawn (DECISIONES T17). Inside the creating transaction; takes the chain and
 * customer locks. Throws `stockpile_nothing_pending` when everything was already delivered.
 */
export async function stockpileTotalCreditSelection(
  tx: Db,
  invoice: DocumentRow,
): Promise<{ originItemId: number; quantity: string }[]> {
  await lockChain(tx, invoice.id);
  await lockCustomer(tx, invoice.customerId);
  const lines = await stockpileCreditLines(tx, invoice);
  const selection = lines
    .filter((line) => toDecimal(line.creditableNow).greaterThan(0))
    .map((line) => ({ originItemId: line.itemId, quantity: line.creditableNow }));
  if (selection.length === 0) {
    // Nothing left to credit at all keeps the generic message.
    if (lines.every((line) => !toDecimal(line.creditable).greaterThan(0))) {
      throw new DomainError("nothing_left_to_convert");
    }
    throw new DomainError("stockpile_nothing_pending");
  }
  return selection;
}

/**
 * Registered invoicing hook (./hook-registrations, after `cash_receipt`): when a stockpile
 * invoice is AUTHORIZED it posts +quantity per article to `stockpile_movements`; a stockpile
 * credit note, −quantity. Same article on two lines is summed. Runs inside the authorizing
 * transaction on every path (direct answer, retry, adoption) and posts exactly once: a document
 * that already has stockpile movements gets none.
 */
export const stockpileHook: InvoicingHook = async (tx, document) => {
  if (!document.isStockpile) return;
  const [already] = await tx
    .select({ id: stockpileMovements.id })
    .from(stockpileMovements)
    .where(eq(stockpileMovements.documentId, document.id))
    .limit(1);
  if (already !== undefined) return;
  // Chain already locked by the authorization; customer after (same order as everywhere).
  await lockCustomer(tx, document.customerId);
  const byArticle = await itemsByArticle(tx, document.id);
  const rows = [...byArticle]
    .filter(([, quantity]) => !quantity.isZero())
    .map(([articleId, quantity]) => ({
      customerId: document.customerId,
      articleId,
      quantity: toQuantityString(document.type === "credit_note" ? quantity.negated() : quantity),
      documentId: document.id,
    }));
  if (rows.length > 0) await tx.insert(stockpileMovements).values(rows);
};

// ---------------------------------------------------------------------------------------------
// Stockpile deliveries.
// ---------------------------------------------------------------------------------------------

export interface IssueStockpileDeliveryInput {
  customerId: number;
  /** Articles and quantities to withdraw now (the same article twice is summed; 0 is skipped). */
  items: readonly StockpileDeliveryLineInput[];
  notes?: string | null;
  /** Business date `YYYY-MM-DD`, up to 30 days from today. Defaults to today. */
  date?: string;
  /**
   * Idempotency key generated by the "Entregar" form when it renders and after each successful
   * submit (a UUID, at most `STOCKPILE_CLIENT_REQUEST_ID_MAX_LENGTH` characters). A second
   * submit with the same key for the same customer within 24 h, while the first delivery is
   * still issued, returns that delivery (`reused: true`) and writes nothing. Stored in the
   * delivery note's `create` audit row (`data.clientRequestId`).
   */
  clientRequestId?: string | null;
}

export const STOCKPILE_CLIENT_REQUEST_ID_MAX_LENGTH = 200;
const STOCKPILE_CLIENT_REQUEST_ID_WINDOW_HOURS = 24;

function normalizeClientRequestId(value: string | null | undefined): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") throw new Error("clientRequestId must be a string");
  const text = value.trim();
  if (text === "") return null;
  if (text.length > STOCKPILE_CLIENT_REQUEST_ID_MAX_LENGTH) {
    throw new Error(`clientRequestId is longer than ${STOCKPILE_CLIENT_REQUEST_ID_MAX_LENGTH} characters`);
  }
  return text;
}

/**
 * The stockpile delivery already issued for `clientRequestId` (same customer, not voided,
 * recent). Runs holding the customer lock, so two submits of the same form are serialized and
 * the second one sees the first.
 */
async function deliveryForClientRequest(tx: Db, customerId: number, clientRequestId: string): Promise<number | null> {
  const [row] = await tx
    .select({ id: documents.id })
    .from(documents)
    .innerJoin(
      auditLog,
      and(eq(auditLog.entity, DOCUMENT_ENTITY), eq(auditLog.entityId, documents.id), eq(auditLog.action, "create")),
    )
    .where(
      and(
        eq(documents.customerId, customerId),
        eq(documents.type, "delivery_note"),
        eq(documents.isStockpile, true),
        eq(documents.status, "issued"),
        sql`${documents.createdAt} > now() - make_interval(hours => ${STOCKPILE_CLIENT_REQUEST_ID_WINDOW_HOURS})`,
        sql`${auditLog.data}->>'clientRequestId' = ${clientRequestId}`,
      ),
    )
    .orderBy(asc(documents.id))
    .limit(1);
  return row?.id ?? null;
}

export interface StockpileDeliveryPending {
  articleId: number;
  /** What the customer still has pending after this delivery, numeric(18,3) string. */
  pending: string;
}

export interface IssuedStockpileDelivery {
  id: number;
  pointOfSale: number;
  number: number;
  date: string;
  customerId: number;
  /** Articles that went below zero in stock (allowed with a warning, DECISIONES 64). */
  stockWarnings: StockWarning[];
  /** Per delivered article, what is still pending. */
  pendingAfter: StockpileDeliveryPending[];
  /** True when `clientRequestId` matched a delivery issued before (nothing was written). */
  reused?: boolean;
}

/**
 * Delivers goods from a customer's stockpile (remito de entrega contra acopio): a delivery note
 * flagged `is_stockpile`, letter X, internal number, `issued`, WITHOUT origin (the pool is per
 * customer + article), with in ONE transaction its stock out (one `delivery_note` movement per
 * item) and one −quantity stockpile movement per article.
 *
 * - Cannot withdraw more than what is pending per article (`stockpile_delivery_exceeds_pending`),
 *   checked under the customer lock, so concurrent deliveries never exceed it. What pending
 *   stockpile credit notes will revert is reserved.
 * - Opening balances (no document) are deliverable like any stockpile invoice.
 * - The customer and the articles may be inactive: what was paid is still owed.
 * - Items carry no price (0): the goods were invoiced by the stockpile invoice.
 */
export async function issueStockpileDelivery(
  db: Db,
  input: IssueStockpileDeliveryInput,
  actor: Actor,
): Promise<IssuedStockpileDelivery> {
  const requested = normalizeStockpileDeliveryLines(input.items);
  const date = resolveDocumentDate(input.date, "delivery_note");
  const notes = normalizeNotes(input.notes);
  const clientRequestId = normalizeClientRequestId(input.clientRequestId);
  return db.transaction(async (tx) => {
    const customer = await loadCustomer(tx, input.customerId, { requireActive: false });
    await lockCustomer(tx, customer.id);
    if (clientRequestId !== null) {
      const existing = await deliveryForClientRequest(tx, customer.id, clientRequestId);
      if (existing !== null) return issuedDeliveryResult(tx, existing, [], true);
    }
    const ids = [...requested.keys()];
    const rows = await tx
      .select({
        id: articles.id,
        code: articles.code,
        description: articles.description,
        unitId: articles.unitId,
        vatRate: articles.vatRate,
      })
      .from(articles)
      .where(inArray(articles.id, ids));
    const byId = new Map(rows.map((row) => [row.id, row]));
    for (const id of ids) if (!byId.has(id)) throw new DomainError("article_not_found");
    const available = await availableStockpile(tx, customer.id, { articleIds: ids });
    assertWithinPending(requested, available, (id) => byId.get(id)!.code);

    const settings = await getCompanySettings(tx);
    const items: ResolvedItem[] = [...requested].map(([articleId, quantity]) => {
      const article = byId.get(articleId)!;
      return {
        articleId,
        description: article.description,
        quantity: toQuantityString(quantity),
        unitId: article.unitId,
        unitPrice: "0.00",
        discountPct: "0.00",
        vatRate: article.vatRate,
        // Invoiced by the stockpile invoice: the delivery note carries no price.
        priceSource: "origin",
        listPrice: null,
        originItemId: null,
      };
    });
    const created = await insertDocument(
      tx,
      {
        type: "delivery_note",
        letter: "X",
        status: "issued",
        date,
        customerId: customer.id,
        pointOfSale: settings.arcaPointOfSale,
        originId: null,
        isStockpile: true,
        notes,
        items,
      },
      actor,
      { movements: STOCKPILES, ...(clientRequestId === null ? {} : { extraAudit: { clientRequestId } }) },
    );
    const stockWarnings = await writeDeliveryMovements(tx, created.id);
    await tx.insert(stockpileMovements).values(
      [...requested].map(([articleId, quantity]) => ({
        customerId: customer.id,
        articleId,
        quantity: toQuantityString(quantity.negated()),
        documentId: created.id,
      })),
    );
    return issuedDeliveryResult(tx, created.id, stockWarnings, false);
  });
}

/** A stockpile delivery as `IssuedStockpileDelivery`, with today's pending of its articles. */
async function issuedDeliveryResult(
  tx: Db,
  documentId: number,
  stockWarnings: StockWarning[],
  reused: boolean,
): Promise<IssuedStockpileDelivery> {
  const [row] = await tx
    .select({
      pointOfSale: documents.pointOfSale,
      number: documents.number,
      date: documents.date,
      customerId: documents.customerId,
    })
    .from(documents)
    .where(eq(documents.id, documentId));
  const ids = [
    ...new Set(
      (
        await tx
          .select({ articleId: stockpileMovements.articleId })
          .from(stockpileMovements)
          .where(eq(stockpileMovements.documentId, documentId))
      ).map((movement) => movement.articleId),
    ),
  ];
  const after =
    ids.length === 0
      ? []
      : await tx
          .select({ articleId: pendingStockpile.articleId, quantity: pendingStockpile.quantity })
          .from(pendingStockpile)
          .where(and(eq(pendingStockpile.customerId, row!.customerId), inArray(pendingStockpile.articleId, ids)));
  return {
    id: documentId,
    pointOfSale: row!.pointOfSale,
    number: row!.number!,
    date: row!.date,
    customerId: row!.customerId,
    stockWarnings,
    pendingAfter: after.map((line) => ({ articleId: line.articleId, pending: line.quantity })),
    ...(reused ? { reused: true } : {}),
  };
}

/** Same limit as voiding a delivery note. */
const VOID_REASON_MAX_LENGTH = 1000;

/**
 * Voids a stockpile delivery: `voided` (audit `void` with the reason) and, in the same
 * transaction, the goods back in stock (one positive `delivery_note` movement per stock movement
 * of the note, same document) and back in the customer's stockpile (one positive movement per
 * stockpile movement of the note). Throws `void_reason_required`, `document_notes_too_long`,
 * `document_not_found`, `not_a_stockpile_delivery`, `invalid_status_transition` (already voided).
 */
export async function voidStockpileDelivery(
  db: Db,
  documentId: number,
  actor: Actor,
  reason: string,
): Promise<{ id: number; status: "voided" }> {
  const text = reason.trim();
  if (text === "") throw new DomainError("void_reason_required");
  if (text.length > VOID_REASON_MAX_LENGTH) {
    throw new DomainError("document_notes_too_long", { max: VOID_REASON_MAX_LENGTH });
  }
  return db.transaction(async (tx) => {
    const { document } = await lockChain(tx, documentId);
    if (document.type !== "delivery_note" || !document.isStockpile) {
      throw new DomainError("not_a_stockpile_delivery");
    }
    await lockCustomer(tx, document.customerId);
    await markVoided(tx, document.id, actor, { movements: STOCKPILES, extraAudit: { reason: text } });
    if (document.status !== "issued") return { id: document.id, status: "voided" as const };

    const stock = await tx
      .select({ articleId: stockMovements.articleId, quantity: stockMovements.quantity })
      .from(stockMovements)
      .where(eq(stockMovements.documentId, document.id))
      .orderBy(asc(stockMovements.id));
    if (stock.length > 0) {
      await tx.insert(stockMovements).values(
        stock.map((movement) => ({
          articleId: movement.articleId,
          quantity: toQuantityString(toDecimal(movement.quantity).negated()),
          documentId: document.id,
          reason: "delivery_note" as const,
        })),
      );
    }
    const pile = await tx
      .select({
        customerId: stockpileMovements.customerId,
        articleId: stockpileMovements.articleId,
        quantity: stockpileMovements.quantity,
      })
      .from(stockpileMovements)
      .where(eq(stockpileMovements.documentId, document.id))
      .orderBy(asc(stockpileMovements.id));
    // Only the original (negative) rows exist: a delivery is voided once.
    const net = sum(pile.map((row) => row.quantity));
    if (pile.length > 0 && net.isNegative()) {
      await tx.insert(stockpileMovements).values(
        pile.map((movement) => ({
          customerId: movement.customerId,
          articleId: movement.articleId,
          quantity: toQuantityString(toDecimal(movement.quantity).negated()),
          documentId: document.id,
        })),
      );
    }
    return { id: document.id, status: "voided" as const };
  });
}
