import { DomainError } from "./errors";
import { type Decimal, type DecimalInput, ZERO, formatQuantity, toDecimal, toQuantityString } from "./money";

// Stockpiles ("acopios", T17, DECISIONES 12): the customer paid in advance for quantities of
// articles and withdraws them over time. What we owe is never stored: it is the sum of
// `stockpile_movements` per customer and article (the `pending_stockpile` view). The pool is per
// customer + article across all their stockpile invoices (and opening balances): a delivery is
// not attributed to an invoice. Deliveries are allocated oldest-first to the sources (opening
// balance first, then invoices by date) with `allocateStockpileSources`, computed every time:
// the customer screen shows it and the credit-note rule uses the same result.

/** One line of a stockpile delivery as typed: an article and a quantity. */
export interface StockpileDeliveryLineInput {
  articleId: number;
  /** Greater than zero, up to 3 decimals (canonical decimal string). */
  quantity: string;
}

/**
 * Validates the lines of a stockpile delivery and sums the same article given twice. Throws
 * `document_without_items` (no line with a quantity), `invalid_quantity`. Lines with an empty
 * or zero quantity are skipped (the form sends every pending article).
 */
export function normalizeStockpileDeliveryLines(
  lines: readonly StockpileDeliveryLineInput[],
): Map<number, Decimal> {
  const byArticle = new Map<number, Decimal>();
  for (const line of lines) {
    if (!Number.isInteger(line.articleId) || line.articleId <= 0) throw new DomainError("invalid_quantity");
    const text = typeof line.quantity === "string" ? line.quantity.trim() : "";
    if (text === "") continue;
    let quantity: Decimal;
    try {
      quantity = toDecimal(text);
    } catch {
      throw new DomainError("invalid_quantity");
    }
    if (quantity.isNegative() || quantity.decimalPlaces() > 3) throw new DomainError("invalid_quantity");
    if (quantity.isZero()) continue;
    byArticle.set(line.articleId, (byArticle.get(line.articleId) ?? ZERO).plus(quantity));
  }
  if (byArticle.size === 0) throw new DomainError("document_without_items");
  return byArticle;
}

/**
 * Throws `stockpile_delivery_exceeds_pending` for the first article whose requested quantity is
 * above what the customer can withdraw (`available`, a missing article = 0). `codeOf` names the
 * article in the message.
 */
export function assertWithinPending(
  requested: ReadonlyMap<number, Decimal>,
  available: ReadonlyMap<number, DecimalInput>,
  codeOf: (articleId: number) => string,
): void {
  for (const [articleId, quantity] of requested) {
    const left = toDecimal(available.get(articleId) ?? ZERO);
    if (quantity.greaterThan(left)) {
      throw new DomainError("stockpile_delivery_exceeds_pending", {
        code: codeOf(articleId),
        pending: formatQuantity(left.isNegative() ? ZERO : left),
      });
    }
  }
}

/** Where a stockpile balance came from: an opening balance (no document) or a stockpile invoice. */
export interface StockpileSource {
  /** Invoice id; null for the opening balance. */
  documentId: number | null;
  /** `YYYY-MM-DD`; orders the sources (oldest first). */
  date: string;
  articleId: number;
  /** Net quantity owed by this source: invoiced minus credited (or the opening balance). */
  quantity: DecimalInput;
}

export interface AllocatedStockpileSource {
  documentId: number | null;
  date: string;
  articleId: number;
  /** numeric(14,3) strings. */
  quantity: string;
  delivered: string;
  pending: string;
}

/**
 * THE oldest-first allocation (DECISIONES 70): what was delivered of each article is assigned
 * to its sources, the opening balance FIRST (whatever its date: it is what the customer had
 * before the system), then the stockpile invoices by date and id. Used both by the customer
 * screen ("Facturas de acopio con saldo") and by the credit-note rule (an invoice can only be
 * credited for what this allocation leaves pending on it), so they cannot disagree. Nothing of
 * this is stored: the pool is per customer + article.
 *
 * A source's `quantity` is its net: invoiced − credited − reserved by its credit notes awaiting
 * CAE. A source with a negative net (an opening balance adjusted down) is folded into what was
 * delivered, so the pending of the sources always adds up to `sum(quantity) - delivered`.
 * Delivered beyond every source (never in practice) is ignored.
 */
export function allocateStockpileSources(
  sources: readonly StockpileSource[],
  deliveredByArticle: ReadonlyMap<number, DecimalInput>,
): AllocatedStockpileSource[] {
  const ordered = [...sources].sort((a, b) => {
    if (a.documentId === null || b.documentId === null) {
      return a.documentId === b.documentId ? 0 : a.documentId === null ? -1 : 1;
    }
    if (a.date !== b.date) return a.date < b.date ? -1 : 1;
    return a.documentId - b.documentId;
  });
  const left = new Map<number, Decimal>();
  for (const [articleId, delivered] of deliveredByArticle) left.set(articleId, toDecimal(delivered));
  for (const source of ordered) {
    const quantity = toDecimal(source.quantity);
    if (quantity.isNegative()) {
      left.set(source.articleId, (left.get(source.articleId) ?? ZERO).plus(quantity.negated()));
    }
  }
  const result: AllocatedStockpileSource[] = [];
  for (const source of ordered) {
    const quantity = toDecimal(source.quantity);
    if (!quantity.greaterThan(0)) continue;
    const available = left.get(source.articleId) ?? ZERO;
    const delivered = available.greaterThan(quantity) ? quantity : available.isNegative() ? ZERO : available;
    left.set(source.articleId, available.minus(delivered));
    result.push({
      documentId: source.documentId,
      date: source.date,
      articleId: source.articleId,
      quantity: toQuantityString(quantity),
      delivered: toQuantityString(delivered),
      pending: toQuantityString(quantity.minus(delivered)),
    });
  }
  return result;
}

/**
 * Why a stockpile invoice line can (or cannot) be credited now. Spanish text:
 * `stockpiles.credit.reasons.<key>`.
 */
export type StockpileCreditReason = "creditable" | "partly_withdrawn" | "withdrawn" | "reserved" | "credited";

export interface StockpileCreditLineInput {
  itemId: number;
  articleId: number;
  /** What is left to credit on the line (invoiced − credited − in credit notes awaiting CAE). */
  creditable: DecimalInput;
  /** In credit notes of this line still waiting for their CAE. */
  reserved: DecimalInput;
}

export interface StockpileCreditLineResult {
  itemId: number;
  /** numeric(14,3) strings. What a credit note can revert now. */
  creditableNow: string;
  /** Part of `creditable` that cannot be credited because it was already withdrawn. */
  alreadyWithdrawn: string;
  reservedByPendingNotes: string;
  reasonKey: StockpileCreditReason;
}

/**
 * The credit rule of a stockpile invoice (DECISIONES 70), per line in line order:
 * `creditableNow = min(creditable, what the oldest-first allocation leaves pending on THIS
 * invoice for the article, what the customer can withdraw now)`. Two lines of one article share
 * the invoice's pending in line order. `invoicePending` is this invoice's `pending` from
 * `allocateStockpileSources`; `available` is the pool minus every reservation (a missing article
 * = 0).
 */
export function stockpileCreditableLines(
  lines: readonly StockpileCreditLineInput[],
  invoicePending: ReadonlyMap<number, DecimalInput>,
  available: ReadonlyMap<number, DecimalInput>,
): StockpileCreditLineResult[] {
  const min = (a: Decimal, b: Decimal) => (a.lessThan(b) ? a : b);
  const atLeastZero = (value: Decimal) => (value.isNegative() ? ZERO : value);
  const budget = new Map<number, Decimal>();
  const budgetOf = (articleId: number): Decimal => {
    const known = budget.get(articleId);
    if (known !== undefined) return known;
    const own = toDecimal(invoicePending.get(articleId) ?? ZERO);
    const pool = toDecimal(available.get(articleId) ?? ZERO);
    const value = atLeastZero(min(own, pool));
    budget.set(articleId, value);
    return value;
  };
  return lines.map((line) => {
    const creditable = atLeastZero(toDecimal(line.creditable));
    const reserved = atLeastZero(toDecimal(line.reserved));
    const left = budgetOf(line.articleId);
    const now = min(creditable, left);
    budget.set(line.articleId, left.minus(now));
    let reasonKey: StockpileCreditReason;
    if (creditable.isZero()) reasonKey = reserved.greaterThan(0) ? "reserved" : "credited";
    else if (now.isZero()) reasonKey = "withdrawn";
    else if (now.lessThan(creditable)) reasonKey = "partly_withdrawn";
    else reasonKey = "creditable";
    return {
      itemId: line.itemId,
      creditableNow: toQuantityString(now),
      alreadyWithdrawn: toQuantityString(creditable.minus(now)),
      reservedByPendingNotes: toQuantityString(reserved),
      reasonKey,
    };
  });
}
