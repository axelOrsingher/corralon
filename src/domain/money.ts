import { Decimal } from "decimal.js";

import { DomainError } from "./errors";

/**
 * Decimal arithmetic for money and quantities. Values cross module boundaries as
 * strings (what Postgres `numeric` returns) or `Decimal`, never as JS `number`.
 *
 * Rounding is always half-up, away from zero on negatives: 0.005 -> 0.01, -0.005 -> -0.01.
 */

export type { Decimal };

/** A decimal value: a canonical string ("1234.56", dot as decimal separator) or a Decimal. */
export type DecimalInput = string | Decimal;

export const MONEY_DECIMALS = 2;
export const QUANTITY_DECIMALS = 3;
/** Percentages (VAT rate, margin, discount) are stored as numeric(6,2). */
export const PERCENTAGE_DECIMALS = 2;

// Own constructor so the global Decimal configuration is neither read nor modified.
const D = Decimal.clone({ precision: 40, rounding: Decimal.ROUND_HALF_UP });

const CANONICAL_DECIMAL = /^-?\d+(\.\d+)?$/;

export const ZERO: Decimal = new D(0);

/**
 * Converts a canonical value to Decimal. Strings must use a dot as decimal separator
 * and no thousands separator; for text typed by a person use `parseLocalizedDecimal`.
 */
export function toDecimal(value: DecimalInput): Decimal {
  if (typeof value === "string") {
    const text = value.trim();
    if (!CANONICAL_DECIMAL.test(text)) {
      throw new DomainError("invalid_number", { value });
    }
    return new D(text);
  }
  if (!Decimal.isDecimal(value) || !value.isFinite()) {
    throw new DomainError("invalid_number", { value: String(value) });
  }
  return new D(value);
}

export function add(...values: DecimalInput[]): Decimal {
  return values.reduce<Decimal>((total, value) => total.plus(toDecimal(value)), ZERO);
}

export function sum(values: readonly DecimalInput[]): Decimal {
  return add(...values);
}

export function subtract(a: DecimalInput, b: DecimalInput): Decimal {
  return toDecimal(a).minus(toDecimal(b));
}

/** Exact product, not rounded. Round the result with `roundMoney` / `roundQuantity`. */
export function multiply(...values: DecimalInput[]): Decimal {
  return values.reduce<Decimal>((total, value) => total.times(toDecimal(value)), new D(1));
}

/** Rounds half-up to 2 decimals. */
export function roundMoney(value: DecimalInput): Decimal {
  return toDecimal(value).toDecimalPlaces(MONEY_DECIMALS, Decimal.ROUND_HALF_UP);
}

/** Rounds half-up to 3 decimals. */
export function roundQuantity(value: DecimalInput): Decimal {
  return toDecimal(value).toDecimalPlaces(QUANTITY_DECIMALS, Decimal.ROUND_HALF_UP);
}

/** Canonical string for a `numeric(14,2)` column: "1234.50". */
export function toMoneyString(value: DecimalInput): string {
  return toFixedString(value, MONEY_DECIMALS);
}

/** Canonical string for a `numeric(14,3)` column: "1234.500". */
export function toQuantityString(value: DecimalInput): string {
  return toFixedString(value, QUANTITY_DECIMALS);
}

function toFixedString(value: DecimalInput, decimals: number): string {
  const rounded = toDecimal(value).toDecimalPlaces(decimals, Decimal.ROUND_HALF_UP);
  // Avoid "-0.00" for small negatives that round to zero.
  return (rounded.isZero() ? ZERO : rounded).toFixed(decimals);
}

function groupThousands(digits: string): string {
  return digits.replace(/\B(?=(\d{3})+(?!\d))/g, ".");
}

function formatFixed(fixed: string): string {
  const negative = fixed.startsWith("-");
  const [integerPart, decimalPart] = (negative ? fixed.slice(1) : fixed).split(".");
  const grouped = groupThousands(integerPart ?? "0");
  return `${negative ? "-" : ""}${decimalPart ? `${grouped},${decimalPart}` : grouped}`;
}

/**
 * The space between "$" and the amount: a NON-BREAKING space, so an amount never wraps with
 * the "$" alone at the end of a line (T21). Looks like a normal space everywhere.
 */
export const MONEY_SPACE = " ";

/** Formats an amount for es-AR: `$ 1.234,56`, negatives as `-$ 1.234,56` (non-breaking space). */
export function formatMoney(value: DecimalInput): string {
  const formatted = formatFixed(toMoneyString(value));
  return formatted.startsWith("-")
    ? `-$${MONEY_SPACE}${formatted.slice(1)}`
    : `$${MONEY_SPACE}${formatted}`;
}

/**
 * Formats a number for es-AR with a fixed number of decimals: `1.234,50`.
 * With `trimZeros` the trailing decimal zeros are dropped: `1.234,5`.
 */
export function formatDecimal(
  value: DecimalInput,
  decimals: number = MONEY_DECIMALS,
  { trimZeros = false }: { trimZeros?: boolean } = {},
): string {
  let fixed = toFixedString(value, decimals);
  if (trimZeros && fixed.includes(".")) {
    fixed = fixed.replace(/0+$/, "").replace(/\.$/, "");
  }
  return formatFixed(fixed);
}

/** Formats a quantity for es-AR with up to 3 decimals: `1.234,5`, `2`, `0,125`. */
export function formatQuantity(value: DecimalInput): string {
  return formatDecimal(value, QUANTITY_DECIMALS, { trimZeros: true });
}

/**
 * Formats a percentage for es-AR with up to 2 decimals and the sign after a space:
 * `21 %`, `10,5 %`, `-3 %`. With `signed` a positive value gets a plus: `+7,5 %`.
 */
export function formatPercentage(
  value: DecimalInput,
  { signed = false }: { signed?: boolean } = {},
): string {
  const text = formatDecimal(value, PERCENTAGE_DECIMALS, { trimZeros: true });
  const plus = signed && !text.startsWith("-") && text !== "0" ? "+" : "";
  return `${plus}${text} %`;
}

const PERCENTAGE_TEXT = /^[-+]?\d+(?:[.,]\d+)?$/;

/**
 * Parses a percentage typed by a person: "7,5", "7.5", "-3", "+10", "7,5 %". A percentage has
 * no thousands separator, so a single comma or dot is always the decimal one ("1.250" is 1,25,
 * not 1250). Returns null when the text is not such a number. Range and decimals are checked
 * by whoever uses it.
 */
export function tryParsePercentage(input: string): Decimal | null {
  const text = input.trim().replace(/\s*%$/, "").replace(/^([-+])\s+/, "$1");
  if (!PERCENTAGE_TEXT.test(text)) return null;
  return new D(text.replace(",", ".").replace(/^\+/, ""));
}

// ---------------------------------------------------------------------------
// Parsing of numbers written by a person or read as text from Excel/CSV (DECISIONES 31).
// ---------------------------------------------------------------------------

export type DecimalSeparator = "," | ".";

export interface ParseLocalizedOptions {
  /**
   * Decimal separator of the text. When given, parsing is unambiguous: the other character
   * is only accepted as a thousands separator ("1.250" with "." is 1.25, with "," is 1250).
   * When omitted, the es-AR heuristic described in `tryParseLocalizedDecimal` decides.
   */
  decimalSeparator?: DecimalSeparator;
}

const DIGITS = /^\d+$/;
const DOT_THOUSANDS = /^[1-9]\d{0,2}(\.\d{3})+$/;
const COMMA_THOUSANDS = /^[1-9]\d{0,2}(,\d{3})+$/;
/** Groups of three digits separated by one space (also no-break and narrow no-break space). */
const SPACE_THOUSANDS = /^[1-9]\d{0,2}(\s\d{3})+$/;

/** Regex for an integer part grouped with the given thousands separator. */
const THOUSANDS_BY_SEPARATOR: Record<DecimalSeparator, RegExp> = {
  ".": DOT_THOUSANDS,
  ",": COMMA_THOUSANDS,
};

/**
 * Splits off what may surround a number: spaces, one minus sign and one `$`, in any order
 * before the digits ("-$ 5", "$ -5"), or the `$` after them ("5 $"). Anything of that kind
 * found again inside the body makes the later steps reject the text ("1$2", "1-2").
 */
function stripEdges(input: string): { negative: boolean; body: string } {
  let body = input.trim();
  let negative = false;
  let currency = false;
  for (;;) {
    if (!negative && body.startsWith("-")) {
      negative = true;
    } else if (!currency && body.startsWith("$")) {
      currency = true;
    } else {
      break;
    }
    body = body.slice(1).trimStart();
  }
  if (!currency && body.endsWith("$")) {
    body = body.slice(0, -1).trimEnd();
  }
  return { negative, body };
}

/**
 * Removes spaces used as thousands separators ("1 234 567,5" -> "1234567,5").
 * Returns null when a space is anywhere else ("12 34", "1 234,5 6").
 */
function removeSpaceGroups(body: string): string | null {
  if (!/\s/.test(body)) return body;
  const match = /^([\d\s]+)([.,]\d+)?$/.exec(body);
  if (match === null) return null;
  const [, integerPart = "", decimalPart = ""] = match;
  if (!SPACE_THOUSANDS.test(integerPart)) return null;
  return `${integerPart.replace(/\s/g, "")}${decimalPart}`;
}

/** Unambiguous parsing: `decimalSeparator` is the decimal mark, the other one groups thousands. */
function normalizeWithSeparator(text: string, decimalSeparator: DecimalSeparator): string | null {
  const groupSeparator: DecimalSeparator = decimalSeparator === "," ? "." : ",";
  const parts = text.split(decimalSeparator);
  if (parts.length > 2) return null;
  const [integerPart = "", decimalPart] = parts;
  if (decimalPart !== undefined && !DIGITS.test(decimalPart)) return null;

  let integer: string;
  if (DIGITS.test(integerPart)) {
    integer = integerPart;
  } else if (THOUSANDS_BY_SEPARATOR[groupSeparator].test(integerPart)) {
    integer = integerPart.split(groupSeparator).join("");
  } else {
    return null;
  }
  return decimalPart === undefined ? integer : `${integer}.${decimalPart}`;
}

/** es-AR heuristic for text whose decimal separator is not known. */
function normalizeByHeuristic(text: string): string | null {
  if (!/^[\d.,]+$/.test(text)) return null;

  const hasDot = text.includes(".");
  const hasComma = text.includes(",");

  if (hasDot && hasComma) {
    // The separator that appears last is the decimal one: "1.234,56" or "1,234.56".
    return normalizeWithSeparator(text, text.lastIndexOf(",") > text.lastIndexOf(".") ? "," : ".");
  }
  if (hasComma) {
    // A single comma is the es-AR decimal separator: "1234,56". Several are US thousands.
    if (/^\d+,\d+$/.test(text)) return text.replace(",", ".");
    return COMMA_THOUSANDS.test(text) ? text.replace(/,/g, "") : null;
  }
  if (hasDot) {
    // es-AR thousands separator: "1.234" is 1234, "1.234.567" is 1234567.
    if (DOT_THOUSANDS.test(text)) return text.replace(/\./g, "");
    return /^\d+\.\d+$/.test(text) ? text : null;
  }
  return text;
}

function normalizeLocalized(input: string, options: ParseLocalizedOptions): string | null {
  const { negative, body } = stripEdges(input);
  const text = removeSpaceGroups(body);
  if (text === null) return null;
  const canonical =
    options.decimalSeparator === undefined
      ? normalizeByHeuristic(text)
      : normalizeWithSeparator(text, options.decimalSeparator);
  if (canonical === null) return null;
  return `${negative ? "-" : ""}${canonical}`;
}

/**
 * Parses a number typed by a person or read as text from Excel/CSV.
 * Returns null when the text is not a number. Rules in DECISIONES 31.
 *
 * A `$` and a minus sign are accepted only around the number, and spaces only around it or
 * as thousands separators: "$ 1.234,56", "- $ 1.000", "1 234,56"; never "1$2" or "12 34".
 *
 * With `decimalSeparator` (what an importer must pass, after detecting the separator of the
 * whole column with `detectDecimalSeparator`) the result does not depend on any guess:
 * - "," : "1.234,56" -> 1234.56, "1.250" -> 1250, "1,000" -> 1
 * - "." : "1,234.56" -> 1234.56, "1.250" -> 1.25, "1,000" -> 1000
 *
 * Without it, the es-AR heuristic for a single value typed in a form applies:
 * - "1.234,56", "$ 1.234,56", "1234,56", "1 234,56" -> 1234.56
 * - "1,234.56" (US style) -> 1234.56
 * - "1.234" / "1.234.567" -> 1234 / 1234567 (dot groups of three digits are thousands)
 * - "1234.56", "1.5", "0.500" -> dot as decimal separator
 *
 * Numeric Excel cells (already a JS number) must NOT go through here: convert them
 * with `toDecimal(String(cell))`, otherwise 1.234 would be read as 1234.
 */
export function tryParseLocalizedDecimal(
  input: string,
  options: ParseLocalizedOptions = {},
): Decimal | null {
  const canonical = normalizeLocalized(input, options);
  return canonical === null ? null : new D(canonical);
}

/** Same as `tryParseLocalizedDecimal` but throws `invalid_number` on invalid input. */
export function parseLocalizedDecimal(input: string, options: ParseLocalizedOptions = {}): Decimal {
  const parsed = tryParseLocalizedDecimal(input, options);
  if (parsed === null) {
    throw new DomainError("invalid_number", { value: input });
  }
  return parsed;
}

/**
 * The decimal separator one text proves, or null when it proves nothing: no separator
 * ("1500"), not a number, or a single separator followed by exactly three digits after a
 * 1-3 digit group ("1.250", "12,500"), which reads as thousands or as decimals.
 */
function decimalSeparatorEvidence(sample: string): DecimalSeparator | null {
  const text = removeSpaceGroups(stripEdges(sample).body);
  if (text === null) return null;

  const dots = text.split(".").length - 1;
  const commas = text.split(",").length - 1;
  let candidate: DecimalSeparator;

  if (dots > 0 && commas > 0) {
    candidate = text.lastIndexOf(",") > text.lastIndexOf(".") ? "," : ".";
  } else if (dots + commas > 1) {
    // Repeated, so it groups thousands; the decimal separator is the other one.
    candidate = dots > 0 ? "," : ".";
  } else if (dots + commas === 1) {
    const present: DecimalSeparator = dots === 1 ? "." : ",";
    const [integerPart = "", decimalPart = ""] = text.split(present);
    if (decimalPart.length === 3 && /^[1-9]\d{0,2}$/.test(integerPart)) return null;
    candidate = present;
  } else {
    return null;
  }

  return normalizeWithSeparator(text, candidate) === null ? null : candidate;
}

/**
 * Decimal separator of a column of raw texts (a price or quantity column of a supplier
 * file), to be passed to `parseLocalizedDecimal` for every cell of that column.
 *
 * Returns null when the column is ambiguous: no cell proves a separator (every value is like
 * "1500" or "1.250") or the cells contradict each other ("1,5" and "1.5"). The caller must
 * then ask the user instead of guessing. Empty cells and cells that are not numbers are ignored.
 */
export function detectDecimalSeparator(samples: readonly string[]): DecimalSeparator | null {
  let detected: DecimalSeparator | null = null;
  for (const sample of samples) {
    const evidence = decimalSeparatorEvidence(sample);
    if (evidence === null) continue;
    if (detected !== null && detected !== evidence) return null;
    detected = evidence;
  }
  return detected;
}

