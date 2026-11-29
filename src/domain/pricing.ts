import { DomainError } from "./errors";
import {
  add,
  type Decimal,
  type DecimalInput,
  MONEY_DECIMALS,
  multiply,
  PERCENTAGE_DECIMALS,
  toDecimal,
  toMoneyString,
} from "./money";
import { roundUnitPrice } from "./totals";
import type { PriceListType } from "./types";

/**
 * Price rules. Costs and prices are stored WITHOUT VAT (DECISIONES 5); to show a final price
 * use `unitPriceWithVat` from ./totals.
 *
 * - A `margin` list price is always cost x (1 + default margin of the list): it is recomputed
 *   whenever the cost changes and cannot be typed by hand.
 * - A `fixed` list price is typed by hand (or moved by a bulk increase on that list) and does
 *   not follow the cost.
 */

/** Largest value a numeric(14,2) column stores. */
const MAX_AMOUNT = "999999999999.99";

/** A bulk increase goes from just above -100 % (a price cannot become zero or negative) to this. */
export const MAX_BULK_PERCENTAGE = "1000";

/** 1 + pct / 100, exact. */
export function percentageFactor(pct: DecimalInput): Decimal {
  return add("1", toDecimal(pct).dividedBy(100));
}

/** Price of a margin list: cost x (1 + margin %), rounded half-up to 2 decimals (DECISIONES 5, 33). */
export function marginPrice(cost: DecimalInput, marginPct: DecimalInput): string {
  return roundUnitPrice(multiply(cost, percentageFactor(marginPct)));
}

/** An amount with a percentage applied (positive raises, negative lowers), rounded to 2 decimals. */
export function applyPercentage(amount: DecimalInput, pct: DecimalInput): string {
  return roundUnitPrice(multiply(amount, percentageFactor(pct)));
}

/**
 * Validates a cost or a price as it is stored: not negative, at most 2 decimals, within the
 * column range. Returns the canonical string ("1234.50"); throws `invalid_amount` otherwise.
 * It rejects extra decimals instead of rounding them: what the user typed is what is saved.
 */
export function parseAmount(value: DecimalInput): string {
  const amount = toDecimal(value);
  if (
    amount.isNegative() ||
    amount.decimalPlaces() > MONEY_DECIMALS ||
    amount.greaterThan(MAX_AMOUNT)
  ) {
    throw new DomainError("invalid_amount");
  }
  return toMoneyString(amount);
}

/**
 * Validates the percentage of a bulk increase: not zero, greater than -100, at most
 * `MAX_BULK_PERCENTAGE` and with up to 2 decimals. Returns it in canonical form ("7.5", "-3").
 */
export function parseBulkPercentage(value: DecimalInput): string {
  const pct = toDecimal(value);
  if (
    pct.isZero() ||
    pct.lessThanOrEqualTo(-100) ||
    pct.greaterThan(MAX_BULK_PERCENTAGE) ||
    pct.decimalPlaces() > PERCENTAGE_DECIMALS
  ) {
    throw new DomainError("invalid_percentage");
  }
  return pct.toFixed();
}

/** What the pricing rules need to know about a price list. */
export interface PricingList {
  id: number;
  type: PriceListType;
  /** Percent; only meaningful for `margin` lists. A margin list without it gets no prices. */
  defaultMargin: string | null;
}

/** One row of `price_history` to write. `priceListId` null is the cost (DECISIONES 6). */
export interface PriceChange {
  priceListId: number | null;
  /** Null when there was no previous value (new article, first price in a list). */
  oldPrice: string | null;
  newPrice: string;
}

function sameAmount(a: string | null, b: string): boolean {
  return a !== null && toDecimal(a).equals(b);
}

export interface CostChangeInput {
  /** Null for an article that is being created. */
  oldCost: string | null;
  newCost: DecimalInput;
  /** Current price of the article per list id (lists without a price are absent). */
  currentPrices: ReadonlyMap<number, string>;
  lists: readonly PricingList[];
}

/**
 * Everything that changes when the cost of an article becomes `newCost`: the cost itself and
 * the price of every `margin` list. `fixed` lists are left alone. Values that would not change
 * produce no entry, so saving the same cost twice writes no history. A margin list whose
 * stored price is not cost x margin (or is missing) is brought back in line.
 */
export function planCostChange(input: CostChangeInput): PriceChange[] {
  const newCost = parseAmount(input.newCost);
  const changes: PriceChange[] = [];
  if (!sameAmount(input.oldCost, newCost)) {
    changes.push({ priceListId: null, oldPrice: input.oldCost, newPrice: newCost });
  }
  for (const list of input.lists) {
    if (list.type !== "margin" || list.defaultMargin === null) continue;
    const oldPrice = input.currentPrices.get(list.id) ?? null;
    const newPrice = marginPrice(newCost, list.defaultMargin);
    if (!sameAmount(oldPrice, newPrice)) {
      changes.push({ priceListId: list.id, oldPrice, newPrice });
    }
  }
  return changes;
}

/**
 * The change of one price (a `fixed` list price set by hand or moved by a percentage), or null
 * when the price stays the same.
 */
export function planPriceChange(
  priceListId: number,
  oldPrice: string | null,
  newPrice: DecimalInput,
): PriceChange | null {
  const price = parseAmount(newPrice);
  return sameAmount(oldPrice, price) ? null : { priceListId, oldPrice, newPrice: price };
}

/**
 * Variation from `oldPrice` to `newPrice` in percent, rounded to 2 decimals ("7.50", "-3.25"),
 * for display. Null when there is no previous value or it is zero.
 */
export function percentageChange(oldPrice: string | null, newPrice: DecimalInput): string | null {
  if (oldPrice === null) return null;
  const previous = toDecimal(oldPrice);
  if (previous.isZero()) return null;
  return toMoneyString(toDecimal(newPrice).minus(previous).dividedBy(previous).times(100));
}
