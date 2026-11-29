import { DomainError } from "./errors";
import { type Decimal, type DecimalInput, ZERO, toDecimal } from "./money";
import type { DocumentStatus, DocumentType } from "./types";

/**
 * Converting one document into another (quote -> invoice, invoice -> delivery note...) copies
 * its items, sets `documents.origin_id` and, per item, `document_items.origin_item_id`
 * (DECISIONES 49). How much of each item was already invoiced, credited or delivered is never
 * stored: it is summed over the items that descend from it, across the whole chain.
 */

/** Types a document can be converted into in Vuelta 1. */
export const CONVERSION_TARGETS = ["invoice", "delivery_note", "credit_note"] as const;
export type ConversionTarget = (typeof CONVERSION_TARGETS)[number];

/**
 * Orders and debit notes exist in the schema but not in Vuelta 1 (DECISIONES 16): no
 * conversion goes to or from them.
 */
export const OUT_OF_SCOPE_DOCUMENT_TYPES: readonly DocumentType[] = ["order", "debit_note"];

/** Which document types can be created from which. */
const CONVERSIONS: Readonly<Record<DocumentType, readonly ConversionTarget[]>> = {
  quote: ["delivery_note", "invoice"],
  order: [],
  // Delivered before invoicing: the invoice is made from the delivery note.
  delivery_note: ["invoice"],
  invoice: ["delivery_note", "credit_note"],
  credit_note: [],
  debit_note: [],
  receipt: [],
};

export function canConvert(from: DocumentType, to: DocumentType): to is ConversionTarget {
  return (CONVERSIONS[from] as readonly DocumentType[]).includes(to);
}

/**
 * Statuses in which a document can be the origin of another one: it was given to the customer
 * (issued) or sent to / authorized by ARCA. A draft can still change and a voided document
 * does not exist any more. A credit note needs an authorized invoice: a `pending_cae` one does
 * not exist for the customer yet (it can still be delivered: a delivery note needs no CAE).
 */
function originStatusAllowed(status: DocumentStatus, to: DocumentType): boolean {
  if (to === "credit_note") return status === "authorized";
  return status === "issued" || status === "pending_cae" || status === "authorized";
}

export function isConversionAllowed(
  from: DocumentType,
  status: DocumentStatus,
  to: DocumentType,
): boolean {
  return canConvert(from, to) && originStatusAllowed(status, to);
}

/**
 * Throws when `from` (in `status`) cannot be turned into `to`: `document_type_not_available`
 * for orders and debit notes (DECISIONES 16), `invalid_conversion` for anything else.
 */
export function assertConversion(
  from: DocumentType,
  status: DocumentStatus,
  to: DocumentType,
): asserts to is ConversionTarget {
  for (const type of [from, to]) {
    if (OUT_OF_SCOPE_DOCUMENT_TYPES.includes(type)) {
      throw new DomainError("document_type_not_available", { type });
    }
  }
  if (!isConversionAllowed(from, status, to)) {
    throw new DomainError("invalid_conversion", { from, to, status });
  }
}

/** One item of a document of the chain, as the accounting needs it. */
export interface ChainItem {
  id: number;
  /** Item it was copied from; null for the root items (typed, not converted). */
  originItemId: number | null;
  documentId: number;
  documentType: DocumentType;
  documentStatus: DocumentStatus;
  quantity: DecimalInput;
  /**
   * For credit-note items: the credit note brings the goods back (stock `return`). The flag
   * arrives with T12; until then every credit note is false (credited without return).
   */
  returnsGoods: boolean;
}

/** What the subtree of an item holds. Every value is a quantity, never negative in practice. */
export interface ConvertedTotals {
  /** Invoices (pending_cae | authorized) minus credit notes (pending_cae | authorized). */
  invoiced: Decimal;
  /** Credit notes (pending_cae | authorized). */
  credited: Decimal;
  /** Part of `credited` whose credit note brings the goods back. */
  returned: Decimal;
  /** Delivery notes (issued) minus `returned`. */
  delivered: Decimal;
}

/** Statuses in which an item of each type counts. Drafts and voided documents never count. */
function counts(item: ChainItem): "invoice" | "credit_note" | "delivery_note" | null {
  switch (item.documentType) {
    case "invoice":
      return item.documentStatus === "pending_cae" || item.documentStatus === "authorized"
        ? "invoice"
        : null;
    case "credit_note":
      return item.documentStatus === "pending_cae" || item.documentStatus === "authorized"
        ? "credit_note"
        : null;
    case "delivery_note":
      return item.documentStatus === "issued" ? "delivery_note" : null;
    default:
      return null;
  }
}

function minOf(values: readonly Decimal[]): Decimal | null {
  let result: Decimal | null = null;
  for (const value of values) if (result === null || value.lessThan(result)) result = value;
  return result;
}

export interface ConversionChainOptions {
  /**
   * Items of this document are not counted (re-checking a document against what is left of
   * its origin must not count the document itself).
   */
  excludeDocumentId?: number;
}

/**
 * The rule, defined once (DECISIONES 49). Every item of every document of a chain is a node
 * and its subtree is the node itself plus every item that descends from it through
 * `origin_item_id`.
 *
 * - `invoiced(X)`, `credited(X)`, `returned(X)`, `delivered(X)`: see `ConvertedTotals`, summed over
 *   the subtree of X.
 * - Own capacity of X for a target:
 *   - invoice: `X.qty - invoiced(X)`. An invoice item counts itself, so its capacity is what
 *     was credited: an invoice is never invoiced again.
 *   - delivery_note: `X.qty - delivered(X)`; for an invoice item also minus `credited(X)`
 *     (equivalently: minus what was delivered and minus what was credited without return; a
 *     fully credited invoice has nothing left to deliver). A delivery-note item counts itself,
 *     so its capacity is what came back.
 *   - credit_note: only an invoice item has one, `X.qty - credited(X)`.
 * - What is left to convert from item O to a target is the minimum of the own capacity of O
 *   and of every ancestor of O up to the root item (never below zero). A credit note can only
 *   come from an authorized invoice item: from anything else nothing is left.
 */
export class ConversionChain {
  private readonly byId: Map<number, ChainItem>;
  private readonly children = new Map<number, ChainItem[]>();
  private readonly cache = new Map<number, ConvertedTotals>();
  private readonly excludeDocumentId: number | undefined;

  constructor(items: readonly ChainItem[], options: ConversionChainOptions = {}) {
    this.byId = new Map(items.map((item) => [item.id, item]));
    this.excludeDocumentId = options.excludeDocumentId;
    for (const item of items) {
      if (item.originItemId === null) continue;
      const list = this.children.get(item.originItemId) ?? [];
      list.push(item);
      this.children.set(item.originItemId, list);
    }
  }

  has(itemId: number): boolean {
    return this.byId.has(itemId);
  }

  item(itemId: number): ChainItem {
    const item = this.byId.get(itemId);
    if (item === undefined) throw new Error(`Item ${itemId} is not part of the chain`);
    return item;
  }

  /** The item itself, then its origin item, up to the root item. */
  ancestors(itemId: number): ChainItem[] {
    const result: ChainItem[] = [];
    const seen = new Set<number>();
    let current: ChainItem | undefined = this.item(itemId);
    while (current !== undefined && !seen.has(current.id)) {
      seen.add(current.id);
      result.push(current);
      current = current.originItemId === null ? undefined : this.byId.get(current.originItemId);
    }
    return result;
  }

  totals(itemId: number): ConvertedTotals {
    const cached = this.cache.get(itemId);
    if (cached !== undefined) return cached;

    let invoices = ZERO;
    let credited = ZERO;
    let returned = ZERO;
    let deliveries = ZERO;
    const seen = new Set<number>();
    const stack = [this.item(itemId)];
    while (stack.length > 0) {
      const node = stack.pop()!;
      if (seen.has(node.id)) continue;
      seen.add(node.id);
      stack.push(...(this.children.get(node.id) ?? []));
      if (node.documentId === this.excludeDocumentId) continue;
      const quantity = toDecimal(node.quantity);
      switch (counts(node)) {
        case "invoice":
          invoices = invoices.plus(quantity);
          break;
        case "credit_note":
          credited = credited.plus(quantity);
          if (node.returnsGoods) returned = returned.plus(quantity);
          break;
        case "delivery_note":
          deliveries = deliveries.plus(quantity);
          break;
      }
    }
    const totals: ConvertedTotals = {
      invoiced: invoices.minus(credited),
      credited,
      returned,
      delivered: deliveries.minus(returned),
    };
    this.cache.set(itemId, totals);
    return totals;
  }

  /** Own capacity of one node for `target`; null when the node does not limit that target. */
  ownCapacity(itemId: number, target: ConversionTarget): Decimal | null {
    const node = this.item(itemId);
    const quantity = toDecimal(node.quantity);
    const totals = this.totals(itemId);
    switch (target) {
      case "invoice":
        return quantity.minus(totals.invoiced);
      case "delivery_note":
        return node.documentType === "invoice"
          ? quantity.minus(totals.delivered).minus(totals.credited)
          : quantity.minus(totals.delivered);
      case "credit_note":
        return node.documentType === "invoice" ? quantity.minus(totals.credited) : null;
    }
  }

  /** What is still left to put in a new document of type `target` from item `itemId`. */
  remaining(itemId: number, target: ConversionTarget): Decimal {
    const origin = this.item(itemId);
    if (
      target === "credit_note" &&
      (origin.documentType !== "invoice" || origin.documentStatus !== "authorized")
    ) {
      return ZERO;
    }
    const capacities = this.ancestors(itemId)
      .map((node) => this.ownCapacity(node.id, target))
      .filter((value): value is Decimal => value !== null);
    const left = minOf(capacities) ?? toDecimal(origin.quantity);
    return left.isNegative() ? ZERO : left;
  }
}

/** `0001-00000023`: point of sale (4 digits) and number (8 digits), as on ARCA documents. */
export function formatDocumentNumber(pointOfSale: number, number: number): string {
  return `${String(pointOfSale).padStart(4, "0")}-${String(number).padStart(8, "0")}`;
}
