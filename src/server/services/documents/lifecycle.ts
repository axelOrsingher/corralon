import { asc, eq } from "drizzle-orm";

import { assertMutable, assertTransition } from "@/domain/document-status";
import { DomainError } from "@/domain/errors";
import { toDecimal, toQuantityString } from "@/domain/money";
import { calculateDocumentTotals, calculateItemTotals } from "@/domain/totals";
import type { DocumentLetter, DocumentType } from "@/domain/types";
import { serverToday } from "@/server/clock";
import { documentItems, documents } from "@/server/db/schema";
import type { Db } from "@/server/db/types";

import { type Actor, diffFields, writeAudit } from "../audit";
import { getCompanySettings } from "../company";

import { assertWithinOriginCapacity } from "./chain";
import { type DocumentItemDraft, type ResolvedItem, loadCustomer, resolveItems } from "./items";
import { nextInternalNumber } from "./numbering";
import {
  DOCUMENT_ENTITY,
  type DocumentRow,
  type InsertedDocument,
  type MovementsWrittenByCaller,
  assertMovementsCapability,
  assertTypeAvailable,
  auditItems,
  hasMovements,
  insertDocument,
  insertItems,
  letterFor,
  lockChain,
  normalizeNotes,
  resolveDocumentDate,
} from "./write";

export interface CreateQuoteInput {
  customerId: number;
  items: readonly DocumentItemDraft[];
  /** Business date `YYYY-MM-DD`, up to 30 days from today. Defaults to today in Argentina. */
  date?: string;
  /** `issued` (default) numbers it now; `draft` saves it without number to keep editing. */
  status?: "draft" | "issued";
  notes?: string | null;
}

export interface CreatedDocument extends InsertedDocument {
  status: "draft" | "issued";
}

/**
 * Creates a quote (letter X) for an active customer. Each item takes its price from the
 * customer's price list unless one is typed (an override, recorded in the audit row). An
 * issued quote gets the next internal number of (quote, X, company point of sale).
 */
export async function createQuote(
  db: Db,
  input: CreateQuoteInput,
  actor: Actor,
): Promise<CreatedDocument> {
  const status = input.status ?? "issued";
  const date = resolveDocumentDate(input.date, "quote");
  const notes = normalizeNotes(input.notes);
  return db.transaction(async (tx) => {
    const settings = await getCompanySettings(tx);
    const customer = await loadCustomer(tx, input.customerId, { requireActive: true });
    const items = await resolveItems(tx, customer, input.items);
    const inserted = await insertDocument(
      tx,
      {
        type: "quote",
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
    );
    return { ...inserted, status };
  });
}

export interface UpdateDraftInput {
  documentId: number;
  /**
   * New customer. Not allowed on a document made from another one (it keeps the origin's
   * customer): `derived_document_customer_locked`.
   */
  customerId?: number;
  /**
   * Replaces every item. Prices are taken from the list again unless typed.
   *
   * On a draft made from another document only the quantities of its existing lines may
   * change (each item gives the `itemId` of the line; at most what is left of the origin item)
   * and lines may be left out (removed). Adding articles, or changing price, discount or
   * description, throws `derived_document_item_locked`.
   */
  items: readonly DocumentItemDraft[];
  date?: string;
  /** `undefined` keeps the current notes; `null` or "" clears them. */
  notes?: string | null;
}

/** True when nothing was typed or the typed number is the stored one (derived drafts). */
function sameDecimal(typed: string | undefined, stored: string): boolean {
  if (typed === undefined || typed.trim() === "") return true;
  try {
    return toDecimal(typed.trim()).equals(stored);
  } catch {
    return false;
  }
}

/**
 * New items of a draft made from another document: the existing lines with the new quantities,
 * checked against what is left of each origin item (the chain root is locked by the caller).
 */
async function derivedDraftItems(
  tx: Db,
  current: DocumentRow,
  drafts: readonly DocumentItemDraft[],
): Promise<ResolvedItem[]> {
  const lines = await tx
    .select()
    .from(documentItems)
    .where(eq(documentItems.documentId, current.id))
    .orderBy(asc(documentItems.id));
  const byId = new Map(lines.map((line) => [line.id, line]));
  const used = new Set<number>();
  return drafts.map((draft) => {
    const line = draft.itemId === undefined ? undefined : byId.get(draft.itemId);
    if (
      line === undefined ||
      used.has(line.id) ||
      line.articleId !== draft.articleId ||
      !sameDecimal(draft.unitPrice, line.unitPrice) ||
      !sameDecimal(draft.discountPct, line.discountPct) ||
      (draft.description !== undefined &&
        draft.description.trim() !== "" &&
        draft.description.trim() !== line.description)
    ) {
      throw new DomainError("derived_document_item_locked");
    }
    used.add(line.id);
    // Validates the quantity exactly as it will be stored (DECISIONES 33).
    calculateItemTotals({
      quantity: draft.quantity,
      unitPrice: line.unitPrice,
      discountPct: line.discountPct,
      vatRate: line.vatRate,
    });
    return {
      articleId: line.articleId,
      description: line.description,
      quantity: toQuantityString(draft.quantity),
      unitId: line.unitId,
      unitPrice: line.unitPrice,
      discountPct: line.discountPct,
      vatRate: line.vatRate,
      priceSource: "origin",
      listPrice: null,
      originItemId: line.originItemId,
    };
  });
}

/**
 * Replaces the content of a draft (any type). Anything that is not a draft throws
 * (`document_not_editable` / `authorized_document_requires_credit_note`). A draft made from
 * another document keeps its customer and the prices of its origin; its quantities are
 * re-checked against what is left of the origin, with the chain root locked.
 */
export async function updateDraft(
  db: Db,
  input: UpdateDraftInput,
  actor: Actor,
): Promise<InsertedDocument> {
  return db.transaction(async (tx) => {
    const { document: current } = await lockChain(tx, input.documentId);
    assertMutable(current.type, current.status);
    const derived = current.originId !== null;

    const customerId = input.customerId ?? current.customerId;
    if (derived && customerId !== current.customerId) {
      throw new DomainError("derived_document_customer_locked");
    }
    const customer = await loadCustomer(tx, customerId, { requireActive: !derived });
    const date =
      input.date === undefined ? current.date : resolveDocumentDate(input.date, current.type);
    const notes = input.notes === undefined ? current.notes : normalizeNotes(input.notes);

    let originLetter: DocumentLetter | null = null;
    if (current.originId !== null) {
      const [origin] = await tx
        .select({ letter: documents.letter })
        .from(documents)
        .where(eq(documents.id, current.originId));
      originLetter = origin?.letter ?? null;
    }
    const letter = await letterFor(tx, current.type, customer, originLetter);

    const items = derived
      ? await derivedDraftItems(tx, current, input.items)
      : await resolveItems(tx, customer, input.items);
    const totals = calculateDocumentTotals(items);

    const previousItems = await tx
      .select()
      .from(documentItems)
      .where(eq(documentItems.documentId, current.id));
    await tx.delete(documentItems).where(eq(documentItems.documentId, current.id));
    await insertItems(
      tx,
      { id: current.id, status: current.status, freshlyInserted: false },
      items,
      totals.items,
    );

    const header = {
      customerId,
      letter,
      date,
      notes,
      netAmount: totals.netAmount,
      vatAmount: totals.vatAmount,
      total: totals.total,
    };
    await tx.update(documents).set(header).where(eq(documents.id, current.id));

    // The new quantities of a derived draft, with the new rows in place.
    if (derived) await assertWithinOriginCapacity(tx, current.id);

    await writeAudit(tx, actor, {
      entity: DOCUMENT_ENTITY,
      entityId: current.id,
      action: "update",
      data: {
        changes: diffFields(
          {
            customerId: current.customerId,
            letter: current.letter,
            date: current.date,
            notes: current.notes,
            netAmount: current.netAmount,
            vatAmount: current.vatAmount,
            total: current.total,
          },
          header,
        ),
        previousItems: previousItems.map((item) => ({
          articleId: item.articleId,
          description: item.description,
          quantity: item.quantity,
          unitPrice: item.unitPrice,
          discountPct: item.discountPct,
          vatRate: item.vatRate,
          originItemId: item.originItemId,
        })),
        items: auditItems(items),
      },
    });

    return { id: current.id, number: null, ...totals };
  });
}

/**
 * Deletes a draft and its items. Only drafts: anything issued, sent to ARCA or authorized is
 * never deleted (the database rejects it too). The audit row keeps a copy of what was deleted.
 */
export async function deleteDraft(db: Db, documentId: number, actor: Actor): Promise<void> {
  await db.transaction(async (tx) => {
    const { document: current } = await lockChain(tx, documentId);
    assertMutable(current.type, current.status);

    const items = await tx
      .select()
      .from(documentItems)
      .where(eq(documentItems.documentId, current.id));
    await tx.delete(documentItems).where(eq(documentItems.documentId, current.id));
    await tx.delete(documents).where(eq(documents.id, current.id));

    await writeAudit(tx, actor, {
      entity: DOCUMENT_ENTITY,
      entityId: current.id,
      action: "delete",
      data: {
        type: current.type,
        customerId: current.customerId,
        date: current.date,
        total: current.total,
        originId: current.originId,
        notes: current.notes,
        items: items.map((item) => ({
          articleId: item.articleId,
          description: item.description,
          quantity: item.quantity,
          unitPrice: item.unitPrice,
          discountPct: item.discountPct,
          vatRate: item.vatRate,
          originItemId: item.originItemId,
        })),
      },
    });
  });
}

/**
 * Internal (`./internal`): issues an internal draft inside `tx`: locks the chain root,
 * re-checks it against what is left of its origin (`assertWithinOriginCapacity`), takes its
 * number and dates it today (the day it is handed to the customer); prices stay as saved.
 * A delivery note or receipt needs `movements` (its service writes stock / current account in
 * the same `tx`). Fiscal documents are never issued (`invalid_status_transition`): T11 takes
 * them to the authorizer.
 */
export async function issueDraft(
  tx: Db,
  documentId: number,
  actor: Actor,
  movements?: MovementsWrittenByCaller,
): Promise<{ id: number; number: number; date: string }> {
  const { document: current } = await lockChain(tx, documentId);
  assertTypeAvailable(current.type);
  assertTransition(current.type, current.status, "issued");
  assertMovementsCapability(current.type, movements);
  await assertWithinOriginCapacity(tx, current.id);

  const date = serverToday();
  const number = await nextInternalNumber(tx, current);
  await tx
    .update(documents)
    .set({ status: "issued", number, date })
    .where(eq(documents.id, current.id));
  await writeAudit(tx, actor, {
    entity: DOCUMENT_ENTITY,
    entityId: current.id,
    action: "issue",
    data: {
      number,
      date,
      from: current.status,
      ...(movements === undefined ? {} : { movementsBy: movements.owner }),
    },
  });
  return { id: current.id, number, date };
}

/**
 * Issues a draft quote: number and today's date. A delivery note or receipt is issued by its
 * own service (T12, T16), which writes its movements; here it throws.
 */
export async function issueDocument(
  db: Db,
  documentId: number,
  actor: Actor,
): Promise<{ id: number; number: number; date: string }> {
  return db.transaction((tx) => issueDraft(tx, documentId, actor));
}

/**
 * Types the generic void handles: they move no balance. A delivery note (stock), a receipt
 * (current account) or a stockpile need their movements reversed in the same transaction, so
 * their tasks (T12, T16, T17) call `markVoided` with their capability.
 */
export const VOIDABLE_WITHOUT_MOVEMENTS: readonly DocumentType[] = ["quote"];

/**
 * Internal (`./internal`): sets `voided` after checking the state machine and writes the
 * `void` audit row, with the chain root locked. A type with movements needs `movements`: the
 * caller reverses them in the same `tx`. Never call it on a `pending_cae` document without an
 * explicit ARCA rejection (DECISIONES 30).
 */
export async function markVoided(
  tx: Db,
  documentId: number,
  actor: Actor,
  options: { movements?: MovementsWrittenByCaller; extraAudit?: Record<string, unknown> } = {},
) {
  const { document: current } = await lockChain(tx, documentId);
  assertTransition(current.type, current.status, "voided");
  if (current.status !== "draft" && hasMovements(current.type)) {
    assertMovementsCapability(current.type, options.movements);
  }
  await tx.update(documents).set({ status: "voided" }).where(eq(documents.id, current.id));
  await writeAudit(tx, actor, {
    entity: DOCUMENT_ENTITY,
    entityId: current.id,
    action: "void",
    data: {
      from: current.status,
      ...(options.movements === undefined ? {} : { movementsBy: options.movements.owner }),
      ...options.extraAudit,
    },
  });
  return { ...current, status: "voided" as const };
}

/** Longest void reason a quote accepts (same as delivery notes and stockpile deliveries). */
const QUOTE_VOID_REASON_MAX_LENGTH = 1000;

/**
 * Voids a quote (draft or issued). It stays in the database with status `voided`; nothing is
 * deleted. The reason is required (`void_reason_required`, every void asks for one: T21) and
 * goes to the `void` audit row. An authorized invoice is reverted with a credit note
 * (`authorized_document_requires_credit_note`); any other type is voided by its own service.
 */
export async function voidDocument(
  db: Db,
  documentId: number,
  actor: Actor,
  reason: string,
): Promise<{ id: number }> {
  const text = reason.trim();
  if (text === "") throw new DomainError("void_reason_required");
  if (text.length > QUOTE_VOID_REASON_MAX_LENGTH) {
    throw new DomainError("document_notes_too_long", { max: QUOTE_VOID_REASON_MAX_LENGTH });
  }
  return db.transaction(async (tx) => {
    const { document: current } = await lockChain(tx, documentId);
    // The state machine first, so an authorized invoice gets its specific error.
    assertTransition(current.type, current.status, "voided");
    if (!VOIDABLE_WITHOUT_MOVEMENTS.includes(current.type)) {
      throw new Error(
        `Voiding a ${current.type} must reverse its movements: use the ${current.type} service`,
      );
    }
    await markVoided(tx, current.id, actor, { extraAudit: { reason: text } });
    return { id: current.id };
  });
}
