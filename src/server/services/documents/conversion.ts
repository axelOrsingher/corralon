import { asc, eq } from "drizzle-orm";

import {
  type ConversionChain,
  type ConversionTarget,
  assertConversion,
} from "@/domain/document-conversion";
import { DomainError } from "@/domain/errors";
import { type Decimal, ZERO, formatQuantity, toDecimal, toQuantityString } from "@/domain/money";
import type { PaymentLine } from "@/domain/payments";
import type { DocumentType, PaymentTerm } from "@/domain/types";
import { articles, documentItems, documents } from "@/server/db/schema";
import type { Db } from "@/server/db/types";

import type { Actor } from "../audit";

import { assertOriginItem, loadChain } from "./chain";
import { loadCustomer, type ResolvedItem } from "./items";
import {
  type InsertedDocument,
  type MovementsWrittenByCaller,
  insertDocument,
  letterFor,
  lockChain,
  normalizeNotes,
  resolveDocumentDate,
} from "./write";

/** Part of one origin item to convert. */
export interface ConversionSelectionLine {
  /** `document_items.id` of the origin. Prices, discount, VAT and description come from it. */
  originItemId: number;
  /** Greater than zero, up to 3 decimals, at most what is left for the target type. */
  quantity: string;
}

/**
 * Items of a new document of type `target` made from `originId`: same article, description,
 * unit, unit price, discount and VAT rate as THAT origin item, and `originItemId` pointing to
 * it; only the quantity can change. What is left comes from `chain` (`ConversionChain`, loaded
 * with the chain root locked).
 *
 * - Without `selection`: every item with what is still left for `target`; items with nothing
 *   left are skipped, and if nothing is left at all it throws `nothing_left_to_convert`.
 * - With `selection`: only those items and quantities (partial conversion). A quantity above
 *   what is left throws `conversion_quantity_exceeded`; an item of another document,
 *   `conversion_item_not_found`.
 *
 * Does not check the origin's status or type: `convertDocument` does (`assertConversion`).
 */
export async function buildItemsFromOrigin(
  tx: Db,
  originId: number,
  target: ConversionTarget,
  chain: ConversionChain,
  selection?: readonly ConversionSelectionLine[],
): Promise<ResolvedItem[]> {
  const originItems = await tx
    .select({
      id: documentItems.id,
      articleId: documentItems.articleId,
      description: documentItems.description,
      unitId: documentItems.unitId,
      unitPrice: documentItems.unitPrice,
      discountPct: documentItems.discountPct,
      vatRate: documentItems.vatRate,
      articleCode: articles.code,
    })
    .from(documentItems)
    .innerJoin(articles, eq(articles.id, documentItems.articleId))
    .where(eq(documentItems.documentId, originId))
    .orderBy(asc(documentItems.id));

  const copy = (item: (typeof originItems)[number], quantity: Decimal): ResolvedItem => ({
    articleId: item.articleId,
    description: item.description,
    quantity: toQuantityString(quantity),
    unitId: item.unitId,
    unitPrice: item.unitPrice,
    discountPct: item.discountPct,
    vatRate: item.vatRate,
    priceSource: "origin",
    listPrice: null,
    originItemId: item.id,
  });

  if (selection === undefined) {
    const items = originItems
      .map((item) => ({ item, left: chain.remaining(item.id, target) }))
      .filter(({ left }) => left.greaterThan(0))
      .map(({ item, left }) => copy(item, left));
    if (items.length === 0) throw new DomainError("nothing_left_to_convert");
    return items;
  }

  const byId = new Map(originItems.map((item) => [item.id, item]));
  // The same origin item may come twice in a selection: what is left is checked on the sum.
  const requested = new Map<number, Decimal>();
  const items = selection.map((line) => {
    const item = byId.get(line.originItemId);
    if (item === undefined) throw new DomainError("conversion_item_not_found");
    assertOriginItem(chain, item.id, originId);
    const quantity = toDecimal(line.quantity);
    if (quantity.lessThanOrEqualTo(0) || quantity.decimalPlaces() > 3) {
      throw new DomainError("invalid_quantity");
    }
    const total = (requested.get(item.id) ?? ZERO).plus(quantity);
    requested.set(item.id, total);
    const left = chain.remaining(item.id, target);
    if (total.greaterThan(left)) {
      throw new DomainError("conversion_quantity_exceeded", {
        code: item.articleCode,
        remaining: formatQuantity(left),
      });
    }
    return copy(item, quantity);
  });
  if (items.length === 0) throw new DomainError("nothing_left_to_convert");
  return items;
}

export interface CreateFromOriginInput {
  originId: number;
  type: DocumentType;
  selection?: readonly ConversionSelectionLine[];
  /**
   * Business date. Non-fiscal targets: up to 30 days from today; fiscal targets: today only
   * (T11 dates them when authorized). See `resolveDocumentDate`.
   */
  date?: string;
  /** Defaults to the origin's flag. */
  isStockpile?: boolean;
  /** Not copied from the origin. */
  notes?: string | null;
}

export interface CreatedFromOrigin extends InsertedDocument {
  type: ConversionTarget;
  status: "draft" | "issued" | "pending_cae";
  letter: (typeof documents.$inferSelect)["letter"];
}

export interface ConvertDocumentInput extends CreateFromOriginInput {
  /** `issued` (delivery notes) or `pending_cae` (fiscal) need `movements`. */
  status: "draft" | "issued" | "pending_cae";
  /** Credit notes only: the goods come back (T12 moves the stock). */
  returnsGoods?: boolean;
  /** Invoices only. */
  paymentTerm?: PaymentTerm | null;
  /** Cash invoices only (T16): the means of payment of the sale, normalized. */
  cashPayments?: readonly PaymentLine[] | null;
}

/**
 * Internal (`./internal`): creates a document from another one inside `tx`, locking the chain
 * root first (`lockChain`) so conversions through different branches of the same root are
 * serialized. The type-specific services call it with their capability to create the document
 * already issued and write its movements in the same transaction (T12: a delivery note).
 */
export async function convertDocument(
  tx: Db,
  input: ConvertDocumentInput,
  actor: Actor,
  movements?: MovementsWrittenByCaller,
): Promise<CreatedFromOrigin> {
  const { root, document: origin } = await lockChain(tx, input.originId);
  const target = input.type;
  assertConversion(origin.type, origin.status, target);
  // T17: only an invoice (and its credit note) can be flagged stockpile; a stockpile delivery
  // has no origin and is issued from Acopios.
  if (input.isStockpile === true && target !== "invoice" && target !== "credit_note") {
    throw new DomainError("stockpile_invalid_target");
  }
  const date = resolveDocumentDate(input.date, target);
  const notes = normalizeNotes(input.notes);

  const customer = await loadCustomer(tx, origin.customerId, { requireActive: false });
  const letter = await letterFor(tx, target, customer, origin.letter);
  const chain = await loadChain(tx, root.id);
  const items = await buildItemsFromOrigin(tx, origin.id, target, chain, input.selection);

  const inserted = await insertDocument(
    tx,
    {
      type: target,
      letter,
      status: input.status,
      date,
      customerId: origin.customerId,
      pointOfSale: origin.pointOfSale,
      originId: origin.id,
      isStockpile: input.isStockpile ?? origin.isStockpile,
      notes,
      items,
      returnsGoods: input.returnsGoods,
      paymentTerm: input.paymentTerm,
      cashPayments: input.cashPayments,
    },
    actor,
    { movements },
  );
  return { ...inserted, type: target, status: input.status, letter };
}

/**
 * Creates a DRAFT from another document, copying its items without re-typing anything (all or
 * part, see `buildItemsFromOrigin`) and setting `origin_id` / `origin_item_id`. The customer
 * is the origin's (it may be inactive by now: the sale was already agreed). The letter follows
 * the target type (X internal, by VAT condition for invoices, the origin's for credit notes).
 *
 * Always a draft: a delivery note is issued by T12 (stock), an invoice / credit note is
 * authorized by T11 (current account); both re-check what is left when they do
 * (`assertWithinOriginCapacity`). A draft does not count as converted.
 */
export async function createFromOrigin(
  db: Db,
  input: CreateFromOriginInput,
  actor: Actor,
): Promise<CreatedFromOrigin> {
  return db.transaction((tx) => convertDocument(tx, { ...input, status: "draft" }, actor));
}
