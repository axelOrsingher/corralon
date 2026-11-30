import { formatDocumentNumber } from "./document-conversion";
import { ZERO, toDecimal, toQuantityString, tryParseLocalizedDecimal } from "./money";
import type { StockMovementReason } from "./types";

// Pure helpers of the warehouse screens (T18): quantities typed on a phone, stock committed to
// stockpiles, search over pending deliveries and the "no money for the warehouse" check.

// ---------------------------------------------------------------------------------------------
// Typed quantities.
// ---------------------------------------------------------------------------------------------

export type QuantityState = "empty" | "ok" | "invalid" | "exceeds";

/**
 * State of one quantity typed against what is left (`max`, numeric string): "" and 0 are empty,
 * comma or dot decimals (es-AR heuristic of `tryParseLocalizedDecimal`), up to 3 decimals.
 */
export function deliveryQuantityState(text: string, max: string): QuantityState {
  if (text.trim() === "") return "empty";
  const value = tryParseLocalizedDecimal(text);
  if (value === null || value.isNegative() || value.decimalPlaces() > 3) return "invalid";
  if (value.isZero()) return "empty";
  return value.greaterThan(toDecimal(max)) ? "exceeds" : "ok";
}

/** A quantity as an input shows it: "12,5" (no thousands separator, comma decimals). */
export function quantityInputText(quantity: string): string {
  return toDecimal(quantity).toFixed().replace(".", ",");
}

/** "1.234,5" as typed -> "1234.5"; anything unparseable comes back as is (the service rejects it). */
export function canonicalQuantity(text: string): string {
  const parsed = tryParseLocalizedDecimal(text.trim());
  return parsed === null ? text : parsed.toFixed();
}

export interface PendingLineInput {
  itemId: number;
  /** What is left to deliver, numeric string. */
  remaining: string;
}

export type DeliverySelectionResult =
  | { ok: true; selection: { itemId: number; quantity: string }[] }
  | { ok: false; reason: "invalid" | "exceeds"; itemId: number }
  | { ok: false; reason: "nothing" };

/**
 * What "Entregar" sends: the lines with a quantity > 0, in the order of `lines`. The first line
 * that is invalid or exceeds what is left stops it (the screen shows it next to the line).
 */
export function buildDeliverySelection(
  lines: readonly PendingLineInput[],
  texts: Readonly<Record<number, string>>,
): DeliverySelectionResult {
  const selection: { itemId: number; quantity: string }[] = [];
  for (const line of lines) {
    const text = texts[line.itemId] ?? "";
    const state = deliveryQuantityState(text, line.remaining);
    if (state === "invalid" || state === "exceeds") return { ok: false, reason: state, itemId: line.itemId };
    if (state === "ok") selection.push({ itemId: line.itemId, quantity: canonicalQuantity(text) });
  }
  return selection.length === 0 ? { ok: false, reason: "nothing" } : { ok: true, selection };
}

/** Every line at what is left ("Todo"). */
export function allPendingTexts(lines: readonly PendingLineInput[]): Record<number, string> {
  return Object.fromEntries(lines.map((line) => [line.itemId, quantityInputText(line.remaining)]));
}

// ---------------------------------------------------------------------------------------------
// Stock committed to stockpiles.
// ---------------------------------------------------------------------------------------------

export interface CommittedStock {
  /** stock − committed; may be negative. */
  available: string;
  /**
   * True when something is committed and it is more than the stock (available < 0). A negative
   * stock without stockpiles is not a shortage for stockpiles (the screen shows it as negative).
   */
  short: boolean;
}

/** "Disponible = stock − comprometido en acopios". */
export function committedStock(stock: string, committed: string): CommittedStock {
  const owed = toDecimal(committed);
  const available = toDecimal(stock).minus(owed);
  return { available: toQuantityString(available), short: owed.greaterThan(ZERO) && available.lessThan(ZERO) };
}

// ---------------------------------------------------------------------------------------------
// Search.
// ---------------------------------------------------------------------------------------------

/** Lowercase words without accents (same folding as the server's `searchTerms`). */
export function foldTerms(query: string): string[] {
  return fold(query)
    .split(/\s+/)
    .filter((term) => term !== "")
    .slice(0, 8);
}

function fold(text: string): string {
  return text.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
}

/** Every word of `query` appears in one of `fields` (no case, no accents). */
export function matchesAllTerms(fields: readonly string[], query: string): boolean {
  const haystack = fields.map(fold);
  return foldTerms(query).every((term) => haystack.some((field) => field.includes(term)));
}

/**
 * A pending invoice matches when every word is in the customer's name or matches its number:
 * "12", "00000012", "3-12" and "0003-00000012" all find invoice 0003-00000012.
 */
export function matchesPendingDelivery(
  row: { customerName: string; pointOfSale: number; number: number | null },
  query: string,
): boolean {
  return foldTerms(query).every((term) => {
    if (fold(row.customerName).includes(term)) return true;
    if (row.number === null || !/^[\d-]+$/.test(term)) return false;
    const [first, second] = term.split("-");
    if (second !== undefined) {
      return Number(first) === row.pointOfSale && second !== "" && Number(second) === row.number;
    }
    const digits = term.replace(/\D/g, "");
    if (digits === "") return false;
    return (
      String(row.number) === digits.replace(/^0+/, "") ||
      formatDocumentNumber(row.pointOfSale, row.number).replace("-", "").includes(digits)
    );
  });
}

// ---------------------------------------------------------------------------------------------
// Kardex.
// ---------------------------------------------------------------------------------------------

export type KardexKind = StockMovementReason | "delivery_note_reversal";

/** A positive `delivery_note` movement is the reversal of a voided delivery note (DECISIONES 64). */
export function kardexKind(reason: StockMovementReason, quantity: string): KardexKind {
  return reason === "delivery_note" && toDecimal(quantity).greaterThan(0) ? "delivery_note_reversal" : reason;
}

// ---------------------------------------------------------------------------------------------
// No money for the warehouse.
// ---------------------------------------------------------------------------------------------

/**
 * Object keys that would carry prices, costs, amounts, balances or margins, in English or
 * Spanish (a key named in Spanish by mistake is caught too). The warehouse reads
 * (src/server/services/warehouse.ts) never return one; a test runs every page loader and action
 * result through `findMoneyFields`.
 */
export const MONEY_FIELD_PATTERN = new RegExp(
  [
    // English.
    "price|cost|amount|total|balance|margin|valuation|subtotal|vat|net|discount|money|paid|payment|due|credit|debt|cash|limit",
    // Spanish.
    "precio|importe|saldo|costo|neto|iva|monto|margen|valuaci|valoriz|descuento|deuda|pago|cobr|credito|crédito|limite|límite",
  ].join("|"),
  "i",
);

/** Paths (`rows.0.price`) of every key matching `MONEY_FIELD_PATTERN` inside `value`. */
export function findMoneyFields(value: unknown, path = ""): string[] {
  if (Array.isArray(value)) return value.flatMap((item, index) => findMoneyFields(item, `${path}${index}.`));
  if (value === null || typeof value !== "object" || value instanceof Date) return [];
  return Object.entries(value).flatMap(([key, child]) => [
    ...(MONEY_FIELD_PATTERN.test(key) ? [`${path}${key}`] : []),
    ...findMoneyFields(child, `${path}${key}.`),
  ]);
}
