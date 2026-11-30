import { and, asc, eq, inArray, lt, sql } from "drizzle-orm";

import { DomainError } from "@/domain/errors";
import { toDecimal, toQuantityString } from "@/domain/money";
import { articles, auditLog, currentStock, documentItems, documents, stockMovements } from "@/server/db/schema";
import type { Db } from "@/server/db/types";

import { type Actor, writeAudit } from "../audit";
import { getCompanySettings } from "../company";

import { type ConversionSelectionLine, convertDocument } from "./conversion";
import { type DocumentItemDraft, loadCustomer, resolveItems } from "./items";
import { issueDraft, markVoided } from "./lifecycle";
import { lockCustomer } from "./receipts";
import { assertReturnsWithinDeliveries } from "./stock-returns";
import {
  DOCUMENT_ENTITY,
  type DocumentRow,
  type MovementsWrittenByCaller,
  insertDocument,
  lockChain,
  movementsWrittenByCaller,
  normalizeNotes,
  resolveDocumentDate,
} from "./write";

// Delivery notes (T12): the only documents that take goods out of the yard. Rules in
// docs/DECISIONES.md 9, 49, 57 and 64. Stock is never stored: every issued delivery note writes
// one negative `stock_movements` row per item in the transaction that issues it, and voiding it
// writes the compensating rows.

export const DELIVERY_NOTES = movementsWrittenByCaller("delivery_notes");

/** An article left below zero by a delivery note (allowed, DECISIONES 64: only a warning). */
export interface StockWarning {
  articleId: number;
  articleCode: string;
  description: string;
  /** Stock after the delivery note, `numeric(18,3)` string, negative. */
  stock: string;
}

interface DeliveryNoteCommon {
  /** Business date `YYYY-MM-DD`, up to 30 days from today. Defaults to today. */
  date?: string;
  notes?: string | null;
  /** `issued` (default): numbered and stock moved now. `draft`: saved without number or movements. */
  status?: "issued" | "draft";
}

/** Delivery note typed at the counter (delivered before invoicing). */
export interface IssueStandaloneDeliveryNoteInput extends DeliveryNoteCommon {
  customerId: number;
  /**
   * Prices are not printed on a delivery note, but each item keeps the customer's list price
   * (or a typed one) as a snapshot for the invoice made from it later.
   */
  items: readonly DocumentItemDraft[];
}

/** Delivery note of a quote or invoice: all that is left to deliver, or `selection`. */
export interface IssueDeliveryNoteFromOriginInput extends DeliveryNoteCommon {
  originId: number;
  selection?: readonly ConversionSelectionLine[];
}

export type IssueDeliveryNoteInput =
  | IssueStandaloneDeliveryNoteInput
  | IssueDeliveryNoteFromOriginInput;

export interface IssuedDeliveryNote {
  id: number;
  status: "issued" | "draft";
  /** Null for a draft. */
  number: number | null;
  date: string;
  customerId: number;
  originId: number | null;
  /** Empty for a draft (it moves nothing), and for a `reused` one (not recomputed). */
  stockWarnings: StockWarning[];
  /**
   * `issueDeliveryNote` only: `clientRequestId` matched a delivery note created before (double
   * click, a retry after a timeout). This is THAT one; nothing was written by this call.
   */
  reused?: boolean;
}

// ---------------------------------------------------------------------------------------------
// Idempotency key of a screen's submit (same pattern as invoices and receipts, DECISIONES 75).
// ---------------------------------------------------------------------------------------------

/** Audit action that stores the key (`data.clientRequestId`), as invoices.ts writes it. */
export const CLIENT_REQUEST_AUDIT_ACTION = "client_request";
export const DOCUMENT_CLIENT_REQUEST_ID_MAX_LENGTH = 200;
/** A repeated key returns the first document only within this window. */
export const DOCUMENT_CLIENT_REQUEST_ID_WINDOW_HOURS = 24;

/** Trimmed key, or null when absent / empty. Throws (programmer error) when too long. */
export function normalizeDocumentClientRequestId(value: string | null | undefined): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") throw new Error("clientRequestId must be a string");
  const text = value.trim();
  if (text === "") return null;
  if (text.length > DOCUMENT_CLIENT_REQUEST_ID_MAX_LENGTH) {
    throw new Error(`clientRequestId is longer than ${DOCUMENT_CLIENT_REQUEST_ID_MAX_LENGTH} characters`);
  }
  return text;
}

/**
 * The document of `type` already created for `clientRequestId` (same customer, recent, in one of
 * `statuses`), oldest first; null when there is none. The caller serializes concurrent submits
 * (customer lock or sequence lease) before asking.
 */
export async function documentForClientRequest(
  tx: Db,
  input: {
    type: "delivery_note" | "credit_note";
    customerId: number;
    clientRequestId: string;
    statuses: readonly DocumentRow["status"][];
  },
): Promise<number | null> {
  const [row] = await tx
    .select({ id: documents.id })
    .from(documents)
    .innerJoin(
      auditLog,
      and(
        eq(auditLog.entity, DOCUMENT_ENTITY),
        eq(auditLog.entityId, documents.id),
        eq(auditLog.action, CLIENT_REQUEST_AUDIT_ACTION),
      ),
    )
    .where(
      and(
        eq(documents.customerId, input.customerId),
        eq(documents.type, input.type),
        inArray(documents.status, [...input.statuses]),
        sql`${documents.createdAt} > now() - make_interval(hours => ${DOCUMENT_CLIENT_REQUEST_ID_WINDOW_HOURS})`,
        sql`${auditLog.data}->>'clientRequestId' = ${input.clientRequestId}`,
      ),
    )
    .orderBy(asc(documents.id))
    .limit(1);
  return row?.id ?? null;
}

/** Stores the key of a document just created, in its transaction. */
export async function recordClientRequest(
  tx: Db,
  documentId: number,
  clientRequestId: string,
  actor: Actor,
): Promise<void> {
  await writeAudit(tx, actor, {
    entity: DOCUMENT_ENTITY,
    entityId: documentId,
    action: CLIENT_REQUEST_AUDIT_ACTION,
    data: { clientRequestId },
  });
}

export interface DeliveryNoteWriteOptions {
  /** Owner of the movements. Default: this service. T17 passes its own for stockpile deliveries. */
  movements?: MovementsWrittenByCaller;
  /**
   * Stockpile deliveries also move `stockpile_movements` (T17): only the stockpile service may
   * deliver from a stockpile invoice. Default false (`stockpile_delivery_not_available`).
   */
  allowStockpile?: boolean;
}

function assertNotStockpile(doc: Pick<DocumentRow, "isStockpile">, options: DeliveryNoteWriteOptions) {
  if (doc.isStockpile && !options.allowStockpile) {
    throw new DomainError("stockpile_delivery_not_available");
  }
}

/**
 * Writes the stock out of an issued delivery note: one negative `delivery_note` movement per
 * item. Returns the articles that end up below zero. Internal: T17 stockpile deliveries use it too.
 */
export async function writeDeliveryMovements(tx: Db, documentId: number): Promise<StockWarning[]> {
  const items = await tx
    .select({ articleId: documentItems.articleId, quantity: documentItems.quantity })
    .from(documentItems)
    .where(eq(documentItems.documentId, documentId))
    .orderBy(asc(documentItems.id));
  if (items.length === 0) throw new DomainError("document_without_items");
  await tx.insert(stockMovements).values(
    items.map((item) => ({
      articleId: item.articleId,
      quantity: toQuantityString(toDecimal(item.quantity).negated()),
      documentId,
      reason: "delivery_note" as const,
    })),
  );
  return stockBelowZero(tx, [...new Set(items.map((item) => item.articleId))]);
}

async function stockBelowZero(tx: Db, articleIds: readonly number[]): Promise<StockWarning[]> {
  if (articleIds.length === 0) return [];
  return tx
    .select({
      articleId: articles.id,
      articleCode: articles.code,
      description: articles.description,
      stock: currentStock.quantity,
    })
    .from(currentStock)
    .innerJoin(articles, eq(articles.id, currentStock.articleId))
    .where(and(inArray(currentStock.articleId, [...articleIds]), lt(currentStock.quantity, "0")))
    .orderBy(asc(articles.code));
}

async function loadDocument(tx: Db, documentId: number): Promise<DocumentRow> {
  const [row] = await tx.select().from(documents).where(eq(documents.id, documentId));
  if (row === undefined) throw new DomainError("document_not_found");
  return row;
}

/**
 * Internal (`./internal`): creates a delivery note inside `tx` (the caller's transaction) and,
 * when issued, its stock movements. `issueDeliveryNote` and `issueSale` use it; T17 can call it
 * with `allowStockpile` and its own capability and then write the stockpile movements.
 */
export async function createDeliveryNoteInTransaction(
  tx: Db,
  input: IssueDeliveryNoteInput,
  actor: Actor,
  options: DeliveryNoteWriteOptions = {},
): Promise<IssuedDeliveryNote> {
  const status = input.status ?? "issued";
  const movements = status === "issued" ? (options.movements ?? DELIVERY_NOTES) : undefined;
  let id: number;
  let customerId: number;
  let originId: number | null;
  let number: number | null;

  if ("originId" in input) {
    // Locks the chain root before reading anything that decides the write.
    const { document: origin } = await lockChain(tx, input.originId);
    assertNotStockpile(origin, options);
    const created = await convertDocument(
      tx,
      {
        originId: origin.id,
        type: "delivery_note",
        status,
        selection: input.selection,
        date: input.date,
        notes: input.notes,
      },
      actor,
      movements,
    );
    ({ id, number } = created);
    customerId = origin.customerId;
    originId = origin.id;
  } else {
    const date = resolveDocumentDate(input.date, "delivery_note");
    const notes = normalizeNotes(input.notes);
    const settings = await getCompanySettings(tx);
    const customer = await loadCustomer(tx, input.customerId, { requireActive: true });
    const items = await resolveItems(tx, customer, input.items);
    const created = await insertDocument(
      tx,
      {
        type: "delivery_note",
        letter: "X",
        status,
        date,
        customerId: customer.id,
        pointOfSale: settings.arcaPointOfSale,
        originId: null,
        isStockpile: false,
        notes,
        items,
      },
      actor,
      { movements },
    );
    ({ id, number } = created);
    customerId = customer.id;
    originId = null;
  }

  const stockWarnings = status === "issued" ? await writeDeliveryMovements(tx, id) : [];
  const row = await loadDocument(tx, id);
  return { id, status, number, date: row.date, customerId, originId, stockWarnings };
}

/**
 * Issues a delivery note (letter X, internal number of the company's point of sale) and takes
 * the goods out of stock in the same transaction: one negative `delivery_note` movement per item.
 *
 * - Standalone (`customerId` + `items`): an active customer; each item keeps the list price (or
 *   the typed one) for a later invoice made from it (remito -> factura).
 * - From a quote or invoice (`originId`): copies all that is left to deliver, or the `selection`
 *   per origin line, bounded by the whole chain (DECISIONES 49: `conversion_quantity_exceeded`,
 *   `nothing_left_to_convert`); the origin may be an invoice still `pending_cae` (a delivery note
 *   needs no CAE). From a stockpile invoice: `stockpile_delivery_not_available` (T17).
 * - Stock may go below zero: it is not blocked, the result lists those articles
 *   (`stockWarnings`, DECISIONES 64).
 * - `status: "draft"` saves it without number or movements; `issueDeliveryNoteDraft` issues it.
 * - `clientRequestId` (optional, at most 200 characters, generated by the screen once per
 *   submit): a second submit with the same key for the same customer within 24 h, while the
 *   first delivery note is not voided, returns that one (`reused: true`, no stock moved again)
 *   instead of creating another. Stored in the `client_request` audit row; concurrent submits
 *   are serialized by the customer row lock.
 */
export async function issueDeliveryNote(
  db: Db,
  input: IssueDeliveryNoteInput & { clientRequestId?: string | null },
  actor: Actor,
): Promise<IssuedDeliveryNote> {
  const clientRequestId = normalizeDocumentClientRequestId(input.clientRequestId);
  return db.transaction(async (tx) => {
    if (clientRequestId !== null) {
      let customerId: number;
      if ("originId" in input) {
        const [origin] = await tx
          .select({ customerId: documents.customerId })
          .from(documents)
          .where(eq(documents.id, input.originId));
        if (origin === undefined) throw new DomainError("document_not_found");
        customerId = origin.customerId;
      } else {
        customerId = input.customerId;
      }
      await lockCustomer(tx, customerId);
      const existing = await documentForClientRequest(tx, {
        type: "delivery_note",
        customerId,
        clientRequestId,
        statuses: ["draft", "issued"],
      });
      if (existing !== null) {
        const row = await loadDocument(tx, existing);
        return {
          id: row.id,
          status: row.status === "draft" ? "draft" : "issued",
          number: row.number,
          date: row.date,
          customerId: row.customerId,
          originId: row.originId,
          stockWarnings: [],
          reused: true,
        };
      }
    }
    const note = await createDeliveryNoteInTransaction(tx, input, actor);
    if (clientRequestId !== null) await recordClientRequest(tx, note.id, clientRequestId, actor);
    return note;
  });
}

/**
 * Issues a delivery note DRAFT (made with `issueDeliveryNote({ status: "draft" })` or
 * `createFromOrigin`, maybe edited with `updateDraft`): re-checks it against what is left of its
 * origin, numbers it, dates it today and writes its stock movements, in one transaction.
 * Throws `not_a_delivery_note`, `invalid_status_transition` (not a draft),
 * `conversion_quantity_exceeded`, `stockpile_delivery_not_available`.
 */
export async function issueDeliveryNoteDraft(
  db: Db,
  documentId: number,
  actor: Actor,
): Promise<IssuedDeliveryNote> {
  return db.transaction(async (tx) => {
    const { document } = await lockChain(tx, documentId);
    if (document.type !== "delivery_note") throw new DomainError("not_a_delivery_note");
    assertNotStockpile(document, {});
    const issued = await issueDraft(tx, document.id, actor, DELIVERY_NOTES);
    const stockWarnings = await writeDeliveryMovements(tx, document.id);
    return {
      id: document.id,
      status: "issued",
      number: issued.number,
      date: issued.date,
      customerId: document.customerId,
      originId: document.originId,
      stockWarnings,
    };
  });
}

/** Same limit as the notes of a document. */
const VOID_REASON_MAX_LENGTH = 1000;

/**
 * Voids a delivery note: status `voided` (audit `void` with the reason) and, if it was issued,
 * the goods back in stock with one positive `delivery_note` movement per original movement of
 * that delivery note (same reason and document: per delivery note the stock nets to zero), in
 * one transaction. What it had delivered is free again in the chain (voided documents do not
 * count). Nothing is deleted.
 *
 * - Already voided: `invalid_status_transition`. Not a delivery note: `not_a_delivery_note`.
 * - A stockpile delivery is voided by T17: `stockpile_delivery_not_available`.
 * - If goods of the chain already came back with a credit note and voiding would leave more
 *   returned than delivered: `delivery_note_has_returns`.
 * - An invoice made FROM this delivery note stays as it is (DECISIONES 64): it stands on its own,
 *   and its goods show up again as pending delivery.
 */
export async function voidDeliveryNote(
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
    if (document.type !== "delivery_note") throw new DomainError("not_a_delivery_note");
    assertNotStockpile(document, {});
    await markVoided(tx, document.id, actor, {
      movements: DELIVERY_NOTES,
      extraAudit: { reason: text },
    });
    if (document.status === "issued") {
      const written = await tx
        .select({ articleId: stockMovements.articleId, quantity: stockMovements.quantity })
        .from(stockMovements)
        .where(eq(stockMovements.documentId, document.id))
        .orderBy(asc(stockMovements.id));
      if (written.length > 0) {
        await tx.insert(stockMovements).values(
          written.map((movement) => ({
            articleId: movement.articleId,
            quantity: toQuantityString(toDecimal(movement.quantity).negated()),
            documentId: document.id,
            reason: "delivery_note" as const,
          })),
        );
      }
      await assertReturnsWithinDeliveries(tx, document.id, "delivery_note_has_returns");
    }
    return { id: document.id, status: "voided" as const };
  });
}
