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
  /**
   * The document is a stockpile ("acopio", T17). A stockpile invoice is delivered from the
   * customer's stockpile pool, never through its chain, so its quantity counts as `stockpiled`
   * for the delivery capacity of its ancestors (a quote invoiced as stockpile cannot also be
   * delivered from the quote). Default false.
   */
  isStockpile?: boolean;
}

/** What the subtree of an item holds. Every value is a quantity, never negative in practice. */
export interface ConvertedTotals {
  /** Invoices (pending_cae | authorized) minus credit notes (pending_cae | authorized). */
  invoiced: Decimal;
  /** Credit notes (pending_cae | authorized). */
  credited: Decimal;
  /** Part of `credited` whose credit note brings the goods back. */
  returned: Decimal;
  /**
   * Delivery notes (issued) minus `returned`: what of the subtree is still out of the yard. Can
   * be negative for a node whose goods left through an ANCESTOR (delivery note -> invoice ->
   * credit note with return): only a root item's value is meaningful on its own
   * (`assertReturnsWithinDeliveries`).
   */
  delivered: Decimal;
  /** Delivery notes (issued) of the subtree, returns NOT subtracted (gross). Never negative. */
  deliveries: Decimal;
  /**
   * T17: stockpile invoices (pending_cae | authorized) minus their credit notes. Their goods go
   * to the customer's stockpile and leave through stockpile deliveries (no origin), so for the
   * ancestors they count as already on their way out.
   */
  stockpiled: Decimal;
  /**
   * Part of `credited` still `pending_cae`: ARCA may reject it, so it does not reopen invoicing
   * yet (`ownCapacity(_, "invoice")` adds it back to `invoiced`).
   */
  pendingCredited: Decimal;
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
 * The rule, defined once (DECISIONES 49 and 87). Every item of every document of a chain is a node
 * and its subtree is the node itself plus every item that descends from it through
 * `origin_item_id`.
 *
 * - `invoiced(X)`, `credited(X)`, `returned(X)`, `delivered(X)`: see `ConvertedTotals`, summed over
 *   the subtree of X.
 * - Own capacity of X for a target:
 *   - invoice (DECISIONES 87):
 *     - invoice item (pending_cae | authorized): `delivered(X) - invoiced(X)`, i.e. what of
 *       its subtree is still with the customer (deliveries - returned) minus what is billed in
 *       it (X itself minus its credit notes, plus the invoices made from its delivery notes
 *       minus theirs). It only limits the delivery notes below X: a live, uncredited invoice
 *       leaves 0; a credit note WITHOUT return on goods already delivered reopens them; a
 *       credit note that cancels the undelivered part, or returns goods, reopens nothing.
 *     - any other item (quote, delivery note, rejected invoice): `X.qty - invoiced(X) -
 *       returned(X)`: goods that came back close that part of the sale at every level.
 *     - In both, a credit note still `pending_cae` is not subtracted from `invoiced(X)` yet
 *       (`pendingCredited`): ARCA may reject it, and then the re-invoice would bill twice.
 *   - delivery_note, with `deliveries(X)` the GROSS issued delivery notes of the subtree:
 *     - invoice item: `invoiced(X) - max(0, deliveries(X) - returned(X))`: what is still sold
 *       (`X.qty - credited(X)` plus the re-invoices below it; a rejected invoice uses
 *       `X.qty - credited(X)`) minus what is still out from it (with no re-invoice below and
 *       the returns within its own deliveries this is
 *       `X.qty - deliveries(X) - (credited(X) - returned(X))`; a fully credited invoice has
 *       nothing left to deliver, and goods returned that left through an ancestor never raise
 *       it above what is still sold); a stockpile invoice item has 0 (T17).
 *     - any other item: `X.qty - deliveries(X) - stockpiled(X)` (T17: what was invoiced as
 *       stockpile leaves through the stockpile pool). Returns are ignored, so goods that came
 *       back never reopen capacity on a quote or delivery note: delivering again after a return
 *       needs a new sale (conservative, DECISIONES 64). A delivery-note item counts itself, so
 *       it has 0.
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

  /** Every item of the chain (all roots), in no particular order. */
  items(): ChainItem[] {
    return [...this.byId.values()];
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
    let stockpiled = ZERO;
    let pendingCredited = ZERO;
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
          if (node.isStockpile) stockpiled = stockpiled.plus(quantity);
          break;
        case "credit_note":
          credited = credited.plus(quantity);
          if (node.documentStatus === "pending_cae") pendingCredited = pendingCredited.plus(quantity);
          if (node.returnsGoods) returned = returned.plus(quantity);
          if (node.isStockpile) stockpiled = stockpiled.minus(quantity);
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
      deliveries,
      stockpiled,
      pendingCredited,
    };
    this.cache.set(itemId, totals);
    return totals;
  }

  /** Own capacity of one node for `target`; null when the node does not limit that target. */
  ownCapacity(itemId: number, target: ConversionTarget): Decimal | null {
    const node = this.item(itemId);
    const quantity = toDecimal(node.quantity);
    const totals = this.totals(itemId);
    // Invoiced for re-invoicing purposes: credit notes count only once authorized.
    const billed = totals.invoiced.plus(totals.pendingCredited);
    switch (target) {
      case "invoice":
        // An invoice (pending_cae | authorized) limits what hangs below it (its delivery notes)
        // to the goods that are still with the customer and not billed: delivered net of
        // returns minus invoiced net (itself minus its credit notes, plus the re-invoices made
        // from its delivery notes minus their own credit notes). A live, uncredited invoice
        // leaves 0; a credit note WITHOUT return on delivered goods reopens them (DECISIONES 87).
        // A credit note still `pending_cae` reopens nothing yet: ARCA may reject it.
        if (counts(node) === "invoice") return totals.delivered.minus(billed);
        // Anything else (quote, delivery note, rejected invoice): what was not invoiced yet,
        // minus what came back with a credit note. Returned goods close that part of the sale
        // at every level: billing them again needs a new sale (DECISIONES 49 / 64 / 87).
        return quantity.minus(billed).minus(totals.returned);
      case "delivery_note":
        // A stockpile invoice is never delivered through its chain (T17).
        if (node.documentType === "invoice" && node.isStockpile) return ZERO;
        // Invoice: what is still sold minus what is still out from it (deliveries - returned,
        // never below zero). "Still sold" is `invoiced(X)`: `qty - credited` plus the
        // re-invoices made from its delivery notes (DECISIONES 87), so voiding a delivery note
        // that was invoiced again never strands that invoice. While the returns are within its
        // own deliveries and nothing was re-invoiced this is
        // `qty - deliveries - (credited - returned)`; goods returned that left through an
        // ancestor (delivery note -> invoice -> credit note) can never raise it above
        // `qty - credited` (nor above `qty - deliveries`).
        // Anything else (quote, delivery note): GROSS deliveries, returns ignored, so goods that
        // come back never reopen capacity on an ancestor (DECISIONES 49 and 64).
        if (node.documentType === "invoice") {
          const out = totals.deliveries.minus(totals.returned);
          // A rejected / draft invoice does not count itself: keep `qty - credited` for it.
          const sold = counts(node) === "invoice" ? totals.invoiced : quantity.minus(totals.credited);
          return sold.minus(out.isNegative() ? ZERO : out);
        }
        return quantity.minus(totals.deliveries).minus(totals.stockpiled);
      case "credit_note":
        return node.documentType === "invoice" ? quantity.minus(totals.credited) : null;
    }
  }

  /**
   * What of item `itemId` already left the yard, for reports (GROSS, returns not subtracted,
   * never negative): the most that the item itself or any ancestor shows as delivered in its
   * subtree, capped at the item's quantity. So an invoice made from a delivery note shows the
   * delivery note's goods, and an invoice of a quote shows what was delivered from the quote.
   * When one quote has several invoices, what left from the quote is shown on each of them
   * (capped): the chain does not say which invoice those goods belong to.
   */
  deliveredOf(itemId: number): Decimal {
    let most = ZERO;
    for (const node of this.ancestors(itemId)) {
      const deliveries = this.totals(node.id).deliveries;
      if (deliveries.greaterThan(most)) most = deliveries;
    }
    const quantity = toDecimal(this.item(itemId).quantity);
    return most.greaterThan(quantity) ? quantity : most;
  }

  /**
   * What of item `itemId` is billed, for display, never negative and never above its quantity.
   * A delivery note made from an invoice (pending_cae | authorized) is billed by it: its
   * quantity minus what came back below it minus what is still open to invoice through it and
   * through the invoices above it (the minimum of their own capacities), so it shows its whole
   * quantity under a live, uncredited invoice and `invoiced + remaining.invoice` adds up to its
   * quantity when the invoice above was credited without return. Anything else shows
   * `totals(itemId).invoiced` (invoices minus credit notes of its subtree).
   */
  invoicedOf(itemId: number): Decimal {
    const item = this.item(itemId);
    const quantity = toDecimal(item.quantity);
    const invoicesAbove = this.ancestors(itemId).filter(
      (node) => node.id !== itemId && counts(node) === "invoice",
    );
    let billed: Decimal;
    if (item.documentType === "delivery_note" && invoicesAbove.length > 0) {
      const open = minOf(
        [item, ...invoicesAbove].map((node) => this.ownCapacity(node.id, "invoice") ?? ZERO),
      )!;
      billed = quantity.minus(this.totals(itemId).returned).minus(open.isNegative() ? ZERO : open);
    } else {
      billed = this.totals(itemId).invoiced;
    }
    if (billed.isNegative()) return ZERO;
    return billed.greaterThan(quantity) ? quantity : billed;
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

/**
 * What of each delivery-note line of ONE chain is still to invoice, shared out so that the
 * amounts add up to what can really be invoiced: lines in `lineIds` order (the caller puts the
 * newest first), each gets `remaining(line, "invoice")` of the chain as it would be after
 * invoicing what the lines before it got. So the first line with something left gets exactly
 * its `remaining`, and every line gets at most its `remaining` (less when an ancestor they share,
 * e.g. the quote, cannot bill all of them). Lines with nothing left are not in the result.
 * This is the one rule behind `listDeliveredNotInvoiced` (same `ConversionChain` as
 * `getConversionStatus` and the conversion checks).
 */
export function allocateInvoiceable(
  items: readonly ChainItem[],
  lineIds: readonly number[],
): Map<number, Decimal> {
  const result = new Map<number, Decimal>();
  const simulated: ChainItem[] = [...items];
  let chain = new ConversionChain(simulated);
  for (const lineId of lineIds) {
    if (!chain.has(lineId)) continue;
    const left = chain.remaining(lineId, "invoice");
    if (!left.greaterThan(0)) continue;
    result.set(lineId, left);
    // As if that much had been invoiced from the line (ids below 0 never clash with real ones).
    const id = -(result.size);
    simulated.push({
      id,
      originItemId: lineId,
      documentId: id,
      documentType: "invoice",
      documentStatus: "authorized",
      quantity: left.toFixed(3),
      returnsGoods: false,
    });
    chain = new ConversionChain(simulated);
  }
  return result;
}

/** `0001-00000023`: point of sale (4 digits) and number (8 digits), as on ARCA documents. */
export function formatDocumentNumber(pointOfSale: number, number: number): string {
  return `${String(pointOfSale).padStart(4, "0")}-${String(number).padStart(8, "0")}`;
}
