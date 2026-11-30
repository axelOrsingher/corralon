import { eq } from "drizzle-orm";

import { isIsoDate, isoDateDiffInDays } from "@/domain/dates";
import { OUT_OF_SCOPE_DOCUMENT_TYPES } from "@/domain/document-conversion";
import { assertTransition } from "@/domain/document-status";
import { DomainError } from "@/domain/errors";
import { documentLetter } from "@/domain/invoice-letter";
import type { PaymentLine } from "@/domain/payments";
import { calculateDocumentTotals } from "@/domain/totals";
import {
  type DocumentLetter,
  type DocumentStatus,
  type DocumentType,
  type PaymentTerm,
  isFiscalDocumentType,
} from "@/domain/types";
import { serverToday } from "@/server/clock";
import { documentItems, documents } from "@/server/db/schema";
import type { Db } from "@/server/db/types";

import { type Actor, writeAudit } from "../audit";
import { getCompanySettings } from "../company";

import type { CustomerForDocument, ResolvedItem } from "./items";
import { nextInternalNumber } from "./numbering";

/** `audit_log.entity` of every document row. */
export const DOCUMENT_ENTITY = "documents";

export type DocumentRow = typeof documents.$inferSelect;

/**
 * How far from the business date a non-fiscal document can be dated (both ways). The message
 * of `invalid_date` in `src/i18n/es.ts` names this number.
 */
export const DOCUMENT_DATE_WINDOW_DAYS = 30;

/**
 * Business date `YYYY-MM-DD` of a new or edited document of `type`; today in Argentina when
 * omitted. Throws `invalid_date`.
 *
 * - Non-fiscal documents: an existing date at most `DOCUMENT_DATE_WINDOW_DAYS` days before or
 *   after today (a quote typed for last week, a delivery note for the day after tomorrow).
 * - Fiscal documents: only today. The real date of an invoice or credit note is the day it is
 *   authorized, and T11 sets it then (the database lets the date change while `pending_cae`).
 */
export function resolveDocumentDate(date: string | undefined, type: DocumentType): string {
  // The real date, or the seed's simulated one (src/server/clock.ts).
  const today = serverToday();
  if (date === undefined || date.trim() === "") return today;
  const text = date.trim();
  if (!isIsoDate(text)) throw new DomainError("invalid_date");
  if (isFiscalDocumentType(type)) {
    if (text !== today) throw new DomainError("invalid_date");
    return text;
  }
  if (Math.abs(isoDateDiffInDays(today, text)) > DOCUMENT_DATE_WINDOW_DAYS) {
    throw new DomainError("invalid_date");
  }
  return text;
}

/** Same order of magnitude as a long remark on a printed document. */
export const DOCUMENT_NOTES_MAX_LENGTH = 1000;

/** Trimmed notes, null when empty. Throws `document_notes_too_long`. */
export function normalizeNotes(notes: string | null | undefined): string | null {
  const text = notes?.trim() ?? "";
  if (text === "") return null;
  if (text.length > DOCUMENT_NOTES_MAX_LENGTH) {
    throw new DomainError("document_notes_too_long", { max: DOCUMENT_NOTES_MAX_LENGTH });
  }
  return text;
}

// ---------------------------------------------------------------------------------------------
// "Movements written by caller" capability.
//
// A delivery note moves stock, a receipt and an invoice / credit note move the current account,
// a stockpile invoice moves the stockpile. Those documents may only leave `draft` in the same
// transaction that writes their movements, so the generic functions of this folder refuse to
// put them in `issued` / `pending_cae` / `authorized` unless the caller hands over this
// capability. Only the type-specific services (T11 invoices, T12 delivery notes, T16 receipts,
// T17 stockpiles, all in this folder) create one, through `./internal`; it is not exported from
// `./index` and ESLint forbids importing `./internal` from outside this folder.
// ---------------------------------------------------------------------------------------------

declare const movementsCapability: unique symbol;

/** Service that writes the movements of a document in the same transaction. */
export type MovementsOwner = "invoices" | "delivery_notes" | "receipts" | "stockpiles";

export interface MovementsWrittenByCaller {
  readonly [movementsCapability]: true;
  readonly owner: MovementsOwner;
}

/**
 * The caller promises to write the movements of the document (stock, current account,
 * stockpile) in the same transaction. Only for the type-specific services of this folder.
 */
export function movementsWrittenByCaller(owner: MovementsOwner): MovementsWrittenByCaller {
  return { owner } as MovementsWrittenByCaller;
}

/** Which services may take each type with movements out of draft. */
const MOVEMENT_OWNERS: Partial<Record<DocumentType, readonly MovementsOwner[]>> = {
  delivery_note: ["delivery_notes", "stockpiles"],
  receipt: ["receipts"],
  invoice: ["invoices", "stockpiles"],
  credit_note: ["invoices", "stockpiles"],
};

/** True when a document of this type has movements, so it needs the capability to leave draft. */
export function hasMovements(type: DocumentType): boolean {
  return MOVEMENT_OWNERS[type] !== undefined;
}

/**
 * Throws (a programming error, not a user one) when a document of `type` would leave draft
 * without its owning service writing the movements.
 */
export function assertMovementsCapability(
  type: DocumentType,
  movements: MovementsWrittenByCaller | undefined,
): void {
  const owners = MOVEMENT_OWNERS[type];
  if (owners === undefined) return;
  if (movements === undefined || !owners.includes(movements.owner)) {
    throw new Error(
      `A ${type} only leaves draft through its own service, which writes its movements in the same transaction`,
    );
  }
}

/** Orders and debit notes are not part of Vuelta 1 (DECISIONES 16). */
export function assertTypeAvailable(type: DocumentType): void {
  if (OUT_OF_SCOPE_DOCUMENT_TYPES.includes(type)) {
    throw new DomainError("document_type_not_available", { type });
  }
}

export interface NewDocument {
  type: DocumentType;
  letter: DocumentLetter;
  /**
   * `draft`, or the first status after draft (`issued` for internal documents; `pending_cae`
   * for fiscal ones, which T11 sets once it asks the authorizer). `authorized` is not
   * accepted here: the row needs the CAE and number that only the authorizer gives.
   */
  status: DocumentStatus;
  /** Business date, `YYYY-MM-DD` (see `businessDate`). */
  date: string;
  customerId: number;
  pointOfSale: number;
  originId: number | null;
  isStockpile: boolean;
  /** Already normalized (`normalizeNotes`). */
  notes: string | null;
  items: readonly ResolvedItem[];
  /** Credit notes only (the database rejects it on other types). Default false. */
  returnsGoods?: boolean;
  /** Invoices only (the database rejects it on other types). Default null. */
  paymentTerm?: PaymentTerm | null;
  /**
   * Cash invoices only (T16, the database rejects it on other documents): the means of payment
   * of the sale, already normalized (`normalizePaymentLines`). Default null.
   */
  cashPayments?: readonly PaymentLine[] | null;
}

export interface InsertedDocument {
  id: number;
  number: number | null;
  netAmount: string;
  vatAmount: string;
  total: string;
}

export interface InsertDocumentOptions {
  /** Required to insert a document with movements in a status other than `draft`. */
  movements?: MovementsWrittenByCaller;
  extraAudit?: Record<string, unknown>;
}

/**
 * Low-level insert of a document with its items and its `create` audit row. Internal to this
 * folder: the public API is `createQuote` / `createFromOrigin`, and the type-specific services
 * call it with their capability.
 *
 * Totals are computed here from the items (per-rate VAT, DECISIONES 29). An `issued` internal
 * document takes its number from `document_sequences` in this same transaction; drafts and
 * fiscal documents stay without number. Items copied from an origin must already have been
 * checked against what is left (`buildItemsFromOrigin`, under the chain lock). Call it inside a
 * transaction (`tx`): the caller usually writes movements too.
 */
export async function insertDocument(
  tx: Db,
  doc: NewDocument,
  actor: Actor,
  options: InsertDocumentOptions = {},
): Promise<InsertedDocument> {
  assertTypeAvailable(doc.type);
  if (doc.status !== "draft") {
    assertTransition(doc.type, "draft", doc.status);
    if (doc.status !== "issued" && doc.status !== "pending_cae") {
      throw new Error(`insertDocument cannot create a document in status ${doc.status}`);
    }
    assertMovementsCapability(doc.type, options.movements);
  }
  const totals = calculateDocumentTotals(doc.items);

  // Numbered last, right before the insert, so the counter row stays locked as briefly as
  // possible (the lock is held until the transaction ends anyway).
  const number =
    doc.status === "issued" && !isFiscalDocumentType(doc.type)
      ? await nextInternalNumber(tx, doc)
      : null;

  const [row] = await tx
    .insert(documents)
    .values({
      type: doc.type,
      letter: doc.letter,
      pointOfSale: doc.pointOfSale,
      number,
      date: doc.date,
      customerId: doc.customerId,
      userId: actor.userId,
      status: doc.status,
      netAmount: totals.netAmount,
      vatAmount: totals.vatAmount,
      total: totals.total,
      originId: doc.originId,
      isStockpile: doc.isStockpile,
      notes: doc.notes,
      returnsGoods: doc.returnsGoods ?? false,
      paymentTerm: doc.paymentTerm ?? null,
      cashPayments: doc.cashPayments ? [...doc.cashPayments] : null,
    })
    .returning({ id: documents.id, status: documents.status });
  if (row === undefined) throw new Error("documents insert returned no row");

  await insertItems(tx, { id: row.id, status: row.status, freshlyInserted: true }, doc.items, totals.items);

  await writeAudit(tx, actor, {
    entity: DOCUMENT_ENTITY,
    entityId: row.id,
    action: "create",
    data: {
      type: doc.type,
      letter: doc.letter,
      pointOfSale: doc.pointOfSale,
      number,
      status: doc.status,
      date: doc.date,
      customerId: doc.customerId,
      originId: doc.originId,
      isStockpile: doc.isStockpile,
      notes: doc.notes,
      ...(doc.returnsGoods ? { returnsGoods: true } : {}),
      ...(doc.paymentTerm ? { paymentTerm: doc.paymentTerm } : {}),
      ...(doc.cashPayments ? { cashPayments: doc.cashPayments } : {}),
      netAmount: totals.netAmount,
      vatAmount: totals.vatAmount,
      total: totals.total,
      items: auditItems(doc.items),
      ...(options.movements === undefined ? {} : { movementsBy: options.movements.owner }),
      ...options.extraAudit,
    },
  });

  return {
    id: row.id,
    number,
    netAmount: totals.netAmount,
    vatAmount: totals.vatAmount,
    total: totals.total,
  };
}

/** Parent of the items to insert: a draft, or the row `insertDocument` just inserted. */
export interface ItemsParent {
  id: number;
  status: DocumentStatus;
  /** True only when the row was inserted by the same call (`insertDocument`). */
  freshlyInserted: boolean;
}

/**
 * Inserts the items of a document. Internal: only `insertDocument` (fresh row) and
 * `updateDraft` (draft) call it. Items of an issued / sent / authorized document never change
 * (the database also rejects updating or deleting them, migration 0002).
 */
export async function insertItems(
  tx: Db,
  parent: ItemsParent,
  items: readonly ResolvedItem[],
  totals: readonly { subtotal: string }[],
): Promise<void> {
  if (!parent.freshlyInserted) {
    const [row] = await tx
      .select({ status: documents.status })
      .from(documents)
      .where(eq(documents.id, parent.id));
    if (row === undefined) throw new DomainError("document_not_found");
    if (row.status !== "draft") {
      throw new Error(`Items can only be added to a draft (document ${parent.id} is ${row.status})`);
    }
  }
  await tx.insert(documentItems).values(
    items.map((item, index) => ({
      documentId: parent.id,
      articleId: item.articleId,
      description: item.description,
      quantity: item.quantity,
      unitId: item.unitId,
      unitPrice: item.unitPrice,
      discountPct: item.discountPct,
      vatRate: item.vatRate,
      subtotal: totals[index]!.subtotal,
      originItemId: item.originItemId,
    })),
  );
}

/** What the audit row keeps of each item: enough to see who changed a list price. */
export function auditItems(items: readonly ResolvedItem[]) {
  return items.map((item) => ({
    articleId: item.articleId,
    description: item.description,
    quantity: item.quantity,
    unitPrice: item.unitPrice,
    discountPct: item.discountPct,
    vatRate: item.vatRate,
    priceSource: item.priceSource,
    listPrice: item.listPrice,
    originItemId: item.originItemId,
  }));
}

/** Locks the document row (`FOR UPDATE`) and returns it. Throws `document_not_found`. */
export async function lockDocument(tx: Db, documentId: number): Promise<DocumentRow> {
  const [row] = await tx
    .select()
    .from(documents)
    .where(eq(documents.id, documentId))
    .limit(1)
    .for("update");
  if (row === undefined) throw new DomainError("document_not_found");
  return row;
}

/**
 * Id of the root of the chain of `documentId`: following `origin_id` up to the document that
 * has none (the document itself when it has no origin). `origin_id` never changes once set
 * (the database freezes it outside drafts and the services never change it), so it can be
 * read without locks. Throws `document_not_found`.
 */
export async function findRootDocumentId(tx: Db, documentId: number): Promise<number> {
  const seen = new Set<number>();
  let currentId = documentId;
  for (;;) {
    if (seen.has(currentId)) throw new Error(`Cycle in documents.origin_id at ${currentId}`);
    seen.add(currentId);
    const [row] = await tx
      .select({ originId: documents.originId })
      .from(documents)
      .where(eq(documents.id, currentId));
    if (row === undefined) throw new DomainError("document_not_found");
    if (row.originId === null) return currentId;
    currentId = row.originId;
  }
}

export interface LockedChain {
  /** Root document of the chain, locked. */
  root: DocumentRow;
  /** The requested document, locked (the same row as `root` when it has no origin). */
  document: DocumentRow;
}

/**
 * Locks the ROOT document of the chain of `documentId` (`SELECT ... FOR UPDATE`) and then the
 * document itself. Every conversion, issue or re-check in a chain takes the root first, so
 * conversions through different branches of the same quote are serialized and cannot both
 * take what is left (DECISIONES 49). Always lock the root before any other document of the
 * chain, never the other way round (that would deadlock).
 */
export async function lockChain(tx: Db, documentId: number): Promise<LockedChain> {
  const rootId = await findRootDocumentId(tx, documentId);
  const root = await lockDocument(tx, rootId);
  const document = rootId === documentId ? root : await lockDocument(tx, documentId);
  return { root, document };
}

/**
 * Letter of a new document of `type` for `customer` (DECISIONES 19 and 30): X for internal
 * documents, by VAT condition for invoices, the origin's letter for credit / debit notes.
 */
export async function letterFor(
  tx: Db,
  type: DocumentType,
  customer: Pick<CustomerForDocument, "vatCondition">,
  originLetter: DocumentLetter | null,
): Promise<DocumentLetter> {
  if (!isFiscalDocumentType(type)) return "X";
  const settings = await getCompanySettings(tx);
  return documentLetter(type, {
    customerVatCondition: customer.vatCondition,
    companyVatCondition: settings.vatCondition,
    monotaxInvoiceLetter: settings.monotaxInvoiceLetter,
    originLetter,
  });
}
