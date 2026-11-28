import { DomainError } from "./errors";
import {
  type Decimal,
  type DecimalInput,
  MONEY_DECIMALS,
  PERCENTAGE_DECIMALS,
  QUANTITY_DECIMALS,
  ZERO,
  multiply,
  roundMoney,
  toDecimal,
  toMoneyString,
} from "./money";
import { VAT_RATES, type VatRate } from "./types";

/**
 * Totals of a document. Prices are stored WITHOUT VAT (DECISIONES 5).
 *
 * - Item subtotal (net) = quantity x unit_price x (1 - discount_pct / 100), rounded to 2 decimals.
 * - Document net = sum of item subtotals.
 * - Document VAT is calculated per rate over the net base of that rate
 *   (round(base x rate)), not as the sum of each item's rounded VAT: ARCA validates
 *   VAT amount against base x rate for every rate (DECISIONES 29).
 * - Document total = net + VAT.
 */

export interface DocumentItemInput {
  /** Greater than zero, at most 3 decimals. */
  quantity: DecimalInput;
  /** Unit price without VAT, at most 2 decimals (round computed prices with `roundUnitPrice`). */
  unitPrice: DecimalInput;
  /** Discount percentage, 0 to 100, at most 2 decimals. Defaults to 0. */
  discountPct?: DecimalInput;
  /** VAT rate in percent: 0, 10.5, 21 or 27 (also accepts "21.00", "10.50"). */
  vatRate: DecimalInput;
}

export interface ItemTotals {
  vatRate: VatRate;
  /** Net amount of the item, what `document_items.subtotal` stores. */
  subtotal: string;
  /**
   * VAT of this item alone, for display (e.g. lines of a B invoice). The document VAT
   * is calculated per rate, so the sum of these can differ from it by a few cents.
   */
  vatAmount: string;
  /** subtotal + vatAmount. */
  total: string;
}

export interface VatBreakdownLine {
  vatRate: VatRate;
  /** Net base taxed at this rate. */
  netAmount: string;
  vatAmount: string;
}

export interface DocumentTotals {
  items: ItemTotals[];
  netAmount: string;
  vatAmount: string;
  total: string;
  /** One line per rate present in the document, ascending by rate. */
  vatBreakdown: VatBreakdownLine[];
}

/** Returns the canonical rate ("21", "10.5") or throws `unsupported_vat_rate`. */
export function normalizeVatRate(rate: DecimalInput): VatRate {
  const value = toDecimal(rate);
  const match = VAT_RATES.find((candidate) => value.equals(candidate));
  if (match === undefined) {
    // The param is shown to the user as is: es-AR decimal comma, nothing rounded away.
    throw new DomainError("unsupported_vat_rate", { rate: value.toFixed().replace(".", ",") });
  }
  return match;
}

/**
 * Rounds a computed price (cost x margin, a price with a bulk percentage applied...) half-up
 * to the 2 decimals a price column stores. `calculateItemTotals` rejects a unit price with
 * more decimals instead of rounding it silently, so every computed price goes through here
 * before it is stored or used as a unit price.
 */
export function roundUnitPrice(value: DecimalInput): string {
  const price = toDecimal(value);
  if (price.isNegative()) {
    throw new DomainError("invalid_unit_price");
  }
  return toMoneyString(price);
}

/** Unit price as stored: not negative, at most 2 decimals. */
function parseUnitPrice(value: DecimalInput): Decimal {
  const unitPrice = toDecimal(value);
  if (unitPrice.isNegative() || unitPrice.decimalPlaces() > MONEY_DECIMALS) {
    throw new DomainError("invalid_unit_price");
  }
  return unitPrice;
}

function vatOf(netAmount: Decimal, vatRate: VatRate): Decimal {
  return roundMoney(multiply(netAmount, vatRate).dividedBy(100));
}

function itemSubtotal(item: DocumentItemInput): Decimal {
  // Inputs must fit the columns that store them (numeric(14,3) / (14,2) / (6,2)): with more
  // decimals the stored row would no longer reproduce the stored subtotal.
  const quantity = toDecimal(item.quantity);
  if (
    !quantity.isPositive() ||
    quantity.isZero() ||
    quantity.decimalPlaces() > QUANTITY_DECIMALS
  ) {
    throw new DomainError("invalid_quantity");
  }
  const unitPrice = parseUnitPrice(item.unitPrice);
  const discountPct = toDecimal(item.discountPct ?? ZERO);
  if (
    discountPct.isNegative() ||
    discountPct.greaterThan(100) ||
    discountPct.decimalPlaces() > PERCENTAGE_DECIMALS
  ) {
    throw new DomainError("invalid_discount");
  }

  const factor = toDecimal("1").minus(discountPct.dividedBy(100));
  return roundMoney(quantity.times(unitPrice).times(factor));
}

export function calculateItemTotals(item: DocumentItemInput): ItemTotals {
  const vatRate = normalizeVatRate(item.vatRate);
  const subtotal = itemSubtotal(item);
  const vatAmount = vatOf(subtotal, vatRate);
  return {
    vatRate,
    subtotal: toMoneyString(subtotal),
    vatAmount: toMoneyString(vatAmount),
    total: toMoneyString(subtotal.plus(vatAmount)),
  };
}

/** Throws `document_without_items` for an empty list: a document always has at least one item. */
export function calculateDocumentTotals(items: readonly DocumentItemInput[]): DocumentTotals {
  if (items.length === 0) {
    throw new DomainError("document_without_items");
  }
  const itemTotals = items.map(calculateItemTotals);

  const baseByRate = new Map<VatRate, Decimal>();
  for (const item of itemTotals) {
    baseByRate.set(item.vatRate, (baseByRate.get(item.vatRate) ?? ZERO).plus(item.subtotal));
  }

  let netAmount = ZERO;
  let vatAmount = ZERO;
  const vatBreakdown: VatBreakdownLine[] = [];
  // VAT_RATES is already in ascending order.
  for (const vatRate of VAT_RATES) {
    const base = baseByRate.get(vatRate);
    if (base === undefined) continue;
    const vat = vatOf(base, vatRate);
    netAmount = netAmount.plus(base);
    vatAmount = vatAmount.plus(vat);
    vatBreakdown.push({
      vatRate,
      netAmount: toMoneyString(base),
      vatAmount: toMoneyString(vat),
    });
  }

  return {
    items: itemTotals,
    netAmount: toMoneyString(netAmount),
    vatAmount: toMoneyString(vatAmount),
    total: toMoneyString(netAmount.plus(vatAmount)),
    vatBreakdown,
  };
}

/**
 * Unit price with VAT included, rounded to 2 decimals. For showing final prices
 * (mostrador, B invoices); never store it or use it to calculate totals.
 */
export function unitPriceWithVat(unitPrice: DecimalInput, vatRate: DecimalInput): string {
  const rate = normalizeVatRate(vatRate);
  const price = parseUnitPrice(unitPrice);
  return toMoneyString(price.plus(multiply(price, rate).dividedBy(100)));
}
