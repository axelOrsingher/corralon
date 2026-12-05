import {
  type Decimal,
  MONEY_DECIMALS,
  PERCENTAGE_DECIMALS,
  QUANTITY_DECIMALS,
  ZERO,
  formatDecimal,
  roundMoney,
  toDecimal,
  toMoneyString,
  toQuantityString,
  tryParseLocalizedDecimal,
  tryParsePercentage,
} from "@/domain/money";
import {
  type DocumentTotals,
  calculateDocumentTotals,
  normalizeVatRate,
  unitPriceWithVat,
} from "@/domain/totals";
import { vatIncludedLineTotals } from "@/domain/vat-included-lines";
import { formatQuantityWithUnit } from "@/lib/units";
import type { InvoiceLetter } from "@/domain/types";

/**
 * State of the counter's document editor (T14), as a pure reducer so the screen and its tests
 * share it. Lines keep what the clerk TYPED (texts); amounts are derived with the same pure
 * functions the documents service uses (`calculateDocumentTotals`, `vatIncludedLineTotals`),
 * and the server recomputes everything when it saves.
 *
 * Price convention: a customer that gets a B invoice (final consumer, exempt, monotax with the
 * B setting) sees and types prices WITH VAT; an A customer sees and types net prices. Quotes
 * and delivery notes follow the letter the customer's invoice would get.
 */

/** "gross": prices with VAT (B); "net": without VAT (A). */
export type PriceConvention = "net" | "gross";

export function conventionFor(letter: InvoiceLetter): PriceConvention {
  return letter === "B" ? "gross" : "net";
}

/** An article as the editor holds it (plain data from the server). */
export interface EditorArticle {
  id: number;
  code: string;
  description: string;
  unitCode: string;
  /** Percent, as stored: "21.00". */
  vatRate: string;
  /** Net price in the customer's list; null when the list has no price for it. */
  listPrice: string | null;
  /** Current stock (may be negative). */
  stock: string;
}

export interface EditorLine {
  /** Stable key of the line in the editor. */
  key: number;
  article: EditorArticle;
  /** As typed: "2", "1,5", "1.000". */
  quantityText: string;
  /**
   * The ambiguous text ("1.250" for an article sold by kg) the clerk confirmed as thousands
   * (`readQuantity`); any other text is checked again.
   */
  quantityConfirmed?: string | null;
  /** As typed, "" = no discount. */
  discountText: string;
  /**
   * Typed unit price in the line's convention (with VAT for B, net for A); null = the list
   * price. Sent to the server as an audited override (DECISIONES 49).
   */
  priceText: string | null;
  /**
   * Origin mode (`?desde=`): the origin item it converts, and the most that can be converted
   * (what is left). Price, discount and description are those of the origin and locked.
   */
  origin?: {
    itemId: number;
    /** Net unit price of the origin item. */
    unitPrice: string;
    discountPct: string;
    description: string;
    maxQuantity: string;
  };
}

export type EditorMode = "free" | "origin";

export interface EditorState {
  mode: EditorMode;
  convention: PriceConvention;
  lines: EditorLine[];
  nextKey: number;
}

export function initialEditorState(input: {
  mode?: EditorMode;
  convention: PriceConvention;
  lines?: Omit<EditorLine, "key">[];
}): EditorState {
  const lines = (input.lines ?? []).map((line, index) => ({ ...line, key: index + 1 }));
  return {
    mode: input.mode ?? "free",
    convention: input.convention,
    lines,
    nextKey: lines.length + 1,
  };
}

// ---------------------------------------------------------------------------------------------
// Parsing what the clerk types.
// ---------------------------------------------------------------------------------------------

export type Parsed<T> = { ok: true; value: T } | { ok: false };

/**
 * A quantity typed at the counter: comma or dot decimal with the es-AR heuristic of
 * `parseLocalizedDecimal` ("1,5" = 1.5, "1.000" = 1000 ladrillos, "0.5" = 0.5); greater than
 * zero and at most 3 decimals (DECISIONES 33). Canonical result: "1000.000".
 */
export function parseQuantity(text: string): Parsed<string> {
  const value = tryParseLocalizedDecimal(text.trim());
  if (value === null || !value.isFinite() || value.lessThanOrEqualTo(0)) return { ok: false };
  if (value.decimalPlaces() > QUANTITY_DECIMALS) return { ok: false };
  return { ok: true, value: toQuantityString(value) };
}

/**
 * Units counted in whole pieces ("u", "bolsa", "barra"): for them "1.250" is always 1250. Every
 * other unit (kg, m, m2, m3, l, and any unit code not listed here) can take decimals, so a
 * "1.250" there is ambiguous (DECISIONES 77).
 */
export const COUNT_UNITS: ReadonlySet<string> = new Set(["u", "bag", "bar"]);

export function isFractionalUnit(unitCode: string): boolean {
  return !COUNT_UNITS.has(unitCode);
}

/** One dot followed by exactly three digits after a 1-3 digit group: "1.250", "12.500". */
const AMBIGUOUS_QUANTITY = /^[1-9]\d{0,2}\.\d{3}$/;

export type QuantityReading =
  | { ok: true; value: string }
  | { ok: false; reason: "invalid" }
  /**
   * "1.250" for an article sold by kg / m / m3...: 1250 (thousands, the es-AR reading) or 1,25?
   * Not accepted silently: the clerk confirms the thousands reading (Enter again) or types the
   * comma ("1,25"). Both canonical values are given for the prompt.
   */
  | { ok: false; reason: "ambiguous"; thousands: string; decimal: string };

/**
 * `parseQuantity` for an article of unit `unitCode`. `confirmed`: the exact text the clerk
 * already confirmed as thousands (second Enter on the prompt), which is then accepted.
 */
export function readQuantity(text: string, unitCode: string, confirmed: string | null = null): QuantityReading {
  const trimmed = text.trim();
  const parsed = parseQuantity(trimmed);
  if (!parsed.ok) return { ok: false, reason: "invalid" };
  if (isFractionalUnit(unitCode) && AMBIGUOUS_QUANTITY.test(trimmed) && confirmed?.trim() !== trimmed) {
    return {
      ok: false,
      reason: "ambiguous",
      thousands: parsed.value,
      decimal: toQuantityString(toDecimal(trimmed)),
    };
  }
  return parsed;
}

/** A discount percentage: "" = 0; 0 to 100 with up to 2 decimals ("7,5", "10 %"). */
export function parseDiscount(text: string): Parsed<string> {
  if (text.trim() === "") return { ok: true, value: "0.00" };
  const value = tryParsePercentage(text);
  if (value === null || value.isNegative() || value.greaterThan(100)) return { ok: false };
  if (value.decimalPlaces() > PERCENTAGE_DECIMALS) return { ok: false };
  return { ok: true, value: toMoneyString(value) };
}

/**
 * The net unit price (2 decimals, what is stored) whose price WITH VAT is nearest to `gross`.
 * Not every gross price can be represented: at 21 % a typed $ 100 is 82,64 (→ $ 99,99) or 82,65
 * (→ $ 100,01). The candidates around round(gross / (1 + rate)) are compared by the absolute
 * difference of their gross price to the typed one; ties go to the lower net (DECISIONES 77).
 */
export function nearestNetForGross(gross: Decimal, vatRate: string): string {
  const rate = toDecimal(normalizeVatRate(vatRate));
  const center = roundMoney(gross.dividedBy(rate.dividedBy(100).plus(1)));
  const cent = toDecimal("0.01");
  let best: Decimal | null = null;
  let bestDiff: Decimal | null = null;
  for (const candidate of [center.minus(cent), center, center.plus(cent)]) {
    if (candidate.isNegative()) continue;
    const diff = toDecimal(unitPriceWithVat(toMoneyString(candidate), vatRate)).minus(gross).abs();
    if (bestDiff === null || diff.lessThan(bestDiff)) {
      best = candidate;
      bestDiff = diff;
    }
  }
  return toMoneyString(best ?? ZERO);
}

/**
 * A typed unit price, returned as the NET price the server stores (2 decimals). In the gross
 * convention the typed price includes VAT and the net is `nearestNetForGross`: the price that is
 * invoiced can still differ by a cent per unit from what was typed (`LineView.typedDiffers`).
 */
export function parseUnitPrice(
  text: string,
  convention: PriceConvention,
  vatRate: string,
): Parsed<string> {
  const value = tryParseLocalizedDecimal(text.trim());
  if (value === null || !value.isFinite() || value.isNegative()) return { ok: false };
  if (value.decimalPlaces() > MONEY_DECIMALS) return { ok: false };
  if (convention === "net") return { ok: true, value: toMoneyString(value) };
  return { ok: true, value: nearestNetForGross(value, vatRate) };
}

/**
 * "5*CEM001": quantity and code in one go (adds the line directly). Null when it is not that.
 * `quantityText` is what was typed, to check it against the article's unit (`readQuantity`).
 */
export function parseQuickEntry(text: string): { quantity: string; quantityText: string; code: string } | null {
  const match = /^\s*([\d.,]+)\s*\*\s*(\S.*?)\s*$/.exec(text);
  if (match === null) return null;
  const quantity = parseQuantity(match[1]!);
  if (!quantity.ok) return null;
  return { quantity: quantity.value, quantityText: match[1]!, code: match[2]! };
}

/** "1.250 kg", "2 bolsas"-style echo of a canonical quantity, es-AR. */
export function quantityEcho(quantity: string, unitCode: string): string {
  return formatQuantityWithUnit(quantity, unitCode);
}

// ---------------------------------------------------------------------------------------------
// Reducer.
// ---------------------------------------------------------------------------------------------

/** Same limit the server actions accept (`itemsSchema`). */
export const MAX_EDITOR_LINES = 200;

/** False when adding `article` would need a new line and the document already has the most. */
export function canAddArticle(state: EditorState, article: EditorArticle): boolean {
  if (state.lines.length < MAX_EDITOR_LINES) return true;
  return state.lines.some((line) => line.article.id === article.id && isPlainLine(line) && parseQuantity(line.quantityText).ok);
}

export type EditorAction =
  /** Adds an article (free mode). Repeating an article adds to its line (see `addArticle`). */
  | { type: "add_article"; article: EditorArticle; quantity: string }
  | { type: "set_quantity"; key: number; text: string }
  /** The clerk confirmed the ambiguous quantity text of a line as thousands. */
  | { type: "confirm_quantity"; key: number; text: string }
  /** Whole state (undo of "descartar", a cart restored after a reload). */
  | { type: "replace"; state: EditorState }
  | { type: "set_discount"; key: number; text: string }
  | { type: "set_price"; key: number; text: string }
  /** Back to the list price. */
  | { type: "reset_price"; key: number }
  | { type: "remove_line"; key: number }
  /** The customer changed: new convention and the new list prices / stock of each article. */
  | { type: "reprice"; convention: PriceConvention; articles: readonly EditorArticle[] }
  | { type: "clear" };

/**
 * A typed unit price as the cell shows it once the clerk leaves it: "48000" → "48.000,00"
 * (T21). Text that is not a valid price with at most 2 decimals stays as typed (the line shows
 * the error), so formatting never changes what the price means.
 */
export function formatTypedPrice(text: string): string {
  const value = tryParseLocalizedDecimal(text.trim());
  if (value === null || !value.isFinite() || value.isNegative() || value.decimalPlaces() > 2) return text;
  return formatDecimal(value, 2);
}

function isPlainLine(line: EditorLine): boolean {
  if (line.priceText !== null || line.origin !== undefined) return false;
  const discount = parseDiscount(line.discountText);
  return discount.ok && toDecimal(discount.value).isZero();
}

/**
 * Adding an article that is already on the document adds the quantity to its line, as long as
 * that line has no typed price or discount and a valid quantity (it is the same thing: "2 bolsas
 * más"); otherwise a new line is added. Documented in DECISIONES (T14).
 */
function addArticle(state: EditorState, article: EditorArticle, quantity: string): EditorState {
  if (state.mode !== "free" || !canAddArticle(state, article)) return state;
  const existing = state.lines.find((line) => line.article.id === article.id && isPlainLine(line));
  if (existing !== undefined) {
    const current = parseQuantity(existing.quantityText);
    if (current.ok) {
      const total = toDecimal(current.value).plus(toDecimal(quantity));
      return {
        ...state,
        lines: state.lines.map((line) =>
          line.key === existing.key
            ? { ...line, article, quantityText: formatQuantityText(total) }
            : line,
        ),
      };
    }
  }
  return {
    ...state,
    nextKey: state.nextKey + 1,
    lines: [
      ...state.lines,
      {
        key: state.nextKey,
        article,
        quantityText: formatQuantityText(toDecimal(quantity)),
        discountText: "",
        priceText: null,
      },
    ],
  };
}

/** "1.5" -> "1,5", "2.000" -> "2": how a quantity is written back into an input. */
export function formatQuantityText(value: Decimal): string {
  return value.toDecimalPlaces(QUANTITY_DECIMALS).toFixed().replace(".", ",");
}

function updateLine(state: EditorState, key: number, change: Partial<EditorLine>): EditorState {
  return {
    ...state,
    lines: state.lines.map((line) => (line.key === key ? { ...line, ...change } : line)),
  };
}

export function editorReducer(state: EditorState, action: EditorAction): EditorState {
  switch (action.type) {
    case "add_article":
      return addArticle(state, action.article, action.quantity);
    case "set_quantity":
      return updateLine(state, action.key, { quantityText: action.text });
    case "confirm_quantity":
      return updateLine(state, action.key, { quantityConfirmed: action.text });
    case "replace":
      return action.state;
    case "set_discount":
      // Origin lines keep the origin's discount (DECISIONES 49).
      return state.mode === "origin" ? state : updateLine(state, action.key, { discountText: action.text });
    case "set_price":
      return state.mode === "origin" ? state : updateLine(state, action.key, { priceText: action.text });
    case "reset_price":
      return updateLine(state, action.key, { priceText: null });
    case "remove_line":
      return { ...state, lines: state.lines.filter((line) => line.key !== action.key) };
    case "reprice": {
      const byId = new Map(action.articles.map((article) => [article.id, article]));
      return {
        ...state,
        convention: action.convention,
        lines: state.lines.map((line) => {
          const article = byId.get(line.article.id);
          // A typed price was typed in the old convention: it no longer means the same, so it
          // goes back to the list price (the clerk sees it change).
          const priceText = action.convention === state.convention ? line.priceText : null;
          return { ...line, article: article ?? { ...line.article, listPrice: null }, priceText };
        }),
      };
    }
    case "clear":
      return { ...state, lines: [] };
  }
}

// ---------------------------------------------------------------------------------------------
// Derived values.
// ---------------------------------------------------------------------------------------------

export type LineIssue =
  | "invalid_quantity"
  /** "1.250" for an article that takes decimals: Enter confirms 1.250, or type "1,25". */
  | "ambiguous_quantity"
  | "quantity_exceeds_remaining"
  | "invalid_discount"
  | "invalid_price"
  | "no_price";

export interface LineView {
  key: number;
  /** Canonical, when valid. */
  quantity: string | null;
  discountPct: string | null;
  /** Net unit price the line will be saved with, when known. */
  netUnitPrice: string | null;
  /** Unit price as shown in the editor's convention. */
  shownUnitPrice: string | null;
  /** True when the price was typed (an override). */
  priceOverridden: boolean;
  /**
   * Gross convention, typed price: the typed value (canonical) and whether the price that will
   * be invoiced (`shownUnitPrice`, net with 2 decimals plus VAT) differs from it.
   */
  typedPrice: string | null;
  typedDiffers: boolean;
  /** Both readings of an ambiguous quantity ("1.250" kg), for the prompt. */
  ambiguity: { thousands: string; decimal: string } | null;
  issues: LineIssue[];
  /** Stock is zero or negative, or below the quantity of the line. */
  stockWarning: "none" | "short" | "out";
}

export function lineView(line: EditorLine, convention: PriceConvention): LineView {
  const issues: LineIssue[] = [];
  const reading = readQuantity(line.quantityText, line.article.unitCode, line.quantityConfirmed ?? null);
  const quantity: Parsed<string> = reading.ok ? reading : { ok: false };
  const ambiguity = !reading.ok && reading.reason === "ambiguous" ? { thousands: reading.thousands, decimal: reading.decimal } : null;
  if (ambiguity !== null) issues.push("ambiguous_quantity");
  else if (!quantity.ok) issues.push("invalid_quantity");
  else if (line.origin && toDecimal(quantity.value).greaterThan(toDecimal(line.origin.maxQuantity))) {
    issues.push("quantity_exceeds_remaining");
  }

  let discountPct: string | null;
  let netUnitPrice: string | null;
  let priceOverridden = false;
  if (line.origin) {
    discountPct = line.origin.discountPct;
    netUnitPrice = line.origin.unitPrice;
  } else {
    const discount = parseDiscount(line.discountText);
    if (!discount.ok) issues.push("invalid_discount");
    discountPct = discount.ok ? discount.value : null;
    if (line.priceText !== null) {
      priceOverridden = true;
      const price = parseUnitPrice(line.priceText, convention, line.article.vatRate);
      if (!price.ok) issues.push("invalid_price");
      netUnitPrice = price.ok ? price.value : null;
    } else {
      netUnitPrice = line.article.listPrice;
      if (netUnitPrice === null) issues.push("no_price");
    }
  }

  const shownUnitPrice =
    netUnitPrice === null
      ? null
      : convention === "gross"
        ? unitPriceWithVat(netUnitPrice, line.article.vatRate)
        : netUnitPrice;

  let typedPrice: string | null = null;
  if (priceOverridden && line.priceText !== null) {
    const typed = tryParseLocalizedDecimal(line.priceText.trim());
    if (typed !== null && typed.isFinite() && !typed.isNegative()) typedPrice = toMoneyString(typed);
  }
  const typedDiffers =
    typedPrice !== null && shownUnitPrice !== null && !toDecimal(typedPrice).equals(toDecimal(shownUnitPrice));

  const stock = toDecimal(line.article.stock);
  const stockWarning = stock.lessThanOrEqualTo(ZERO)
    ? "out"
    : quantity.ok && stock.lessThan(toDecimal(quantity.value))
      ? "short"
      : "none";

  return {
    key: line.key,
    quantity: quantity.ok ? quantity.value : null,
    discountPct,
    netUnitPrice,
    shownUnitPrice,
    priceOverridden,
    typedPrice,
    typedDiffers,
    ambiguity,
    issues,
    stockWarning,
  };
}

export interface EditorTotals {
  /** False while a line is invalid: totals and actions wait for it to be fixed. */
  ok: boolean;
  views: LineView[];
  /** Totals over the valid document; null when it has no lines or a line is invalid. */
  totals: DocumentTotals | null;
  /** Per line, the amount in the editor's convention (net subtotal, or with VAT for B). */
  lineAmounts: (string | null)[];
  /** Per line, the amount WITH VAT as it will be invoiced (adds up to the total). */
  grossAmounts: (string | null)[];
}

/** Line views and document totals, with the same functions the service uses. */
export function editorTotals(state: EditorState): EditorTotals {
  const views = state.lines.map((line) => lineView(line, state.convention));
  const valid = views.every((view) => view.issues.length === 0);
  if (!valid || views.length === 0) {
    return {
      ok: valid && views.length > 0,
      views,
      totals: null,
      lineAmounts: views.map(() => null),
      // Each valid line on its own (the document cannot be added up yet).
      grossAmounts: views.map((view, index) =>
        view.issues.length > 0
          ? null
          : vatIncludedLineTotals([
              {
                quantity: view.quantity!,
                unitPrice: view.netUnitPrice!,
                discountPct: view.discountPct!,
                vatRate: state.lines[index]!.article.vatRate,
              },
            ])[0]!,
      ),
    };
  }
  const items = state.lines.map((line, index) => ({
    quantity: views[index]!.quantity!,
    unitPrice: views[index]!.netUnitPrice!,
    discountPct: views[index]!.discountPct!,
    vatRate: line.article.vatRate,
  }));
  const totals = calculateDocumentTotals(items);
  const grossAmounts = vatIncludedLineTotals(items);
  const lineAmounts = state.convention === "gross" ? grossAmounts : totals.items.map((item) => item.subtotal);
  return { ok: true, views, totals, lineAmounts, grossAmounts };
}

/** An item as the server actions take it (free mode). Never a total or a letter. */
export interface ItemToSend {
  articleId: number;
  quantity: string;
  discountPct?: string;
  /** Only when typed: an audited override of the list price, net. */
  unitPrice?: string;
}

/** A line of a conversion as the server actions take it (origin mode). */
export interface SelectionToSend {
  originItemId: number;
  quantity: string;
}

/** What to send for a valid free-mode document; null when a line is invalid. */
export function itemsToSend(state: EditorState): ItemToSend[] | null {
  const { ok, views } = editorTotals(state);
  if (!ok || state.mode !== "free") return null;
  return state.lines.map((line, index) => {
    const view = views[index]!;
    return {
      articleId: line.article.id,
      quantity: view.quantity!,
      ...(view.discountPct !== null && !toDecimal(view.discountPct).isZero()
        ? { discountPct: view.discountPct }
        : {}),
      ...(view.priceOverridden ? { unitPrice: view.netUnitPrice! } : {}),
    };
  });
}

/** What to send for a valid origin-mode document; null when a line is invalid. */
export function selectionToSend(state: EditorState): SelectionToSend[] | null {
  const { ok, views } = editorTotals(state);
  if (!ok || state.mode !== "origin") return null;
  return state.lines.map((line, index) => ({
    originItemId: line.origin!.itemId,
    quantity: views[index]!.quantity!,
  }));
}

/** True when the origin document is converted entirely (every line with all that is left). */
export function isWholeConversion(state: EditorState, originLineCount: number): boolean {
  if (state.mode !== "origin" || state.lines.length !== originLineCount) return false;
  return state.lines.every((line) => {
    const quantity = parseQuantity(line.quantityText);
    return quantity.ok && toDecimal(quantity.value).equals(toDecimal(line.origin!.maxQuantity));
  });
}

// ---------------------------------------------------------------------------------------------
// Keyboard.
// ---------------------------------------------------------------------------------------------

/** Commands of the editor reachable from anywhere on the screen. */
export type EditorCommand =
  | "save_draft"
  | "issue_quote"
  | "invoice"
  | "delivery_note"
  | "help"
  | "discard"
  | "undo_discard"
  | "focus_customer"
  | "focus_article"
  | "focus_notes";

export interface KeyInput {
  key: string;
  altKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
}

/**
 * Global shortcuts. Function keys the browsers keep for themselves are avoided (F3 find, F5
 * reload, F6 address bar, F7 caret browsing, F11 full screen, F12 devtools), and so are Alt
 * letters that open browser menus (Alt+D/E/F in Chrome, Alt+B/H/S/T/V in Firefox).
 */
export const EDITOR_SHORTCUTS = {
  save_draft: "F2",
  invoice: "F4",
  delivery_note: "F8",
  issue_quote: "F9",
  help: "F1",
  discard: "Alt+Supr",
  undo_discard: "Alt+Z",
  focus_customer: "Alt+C",
  focus_article: "Alt+A",
  focus_notes: "Alt+O",
} as const satisfies Record<EditorCommand, string>;

export function editorCommandFor(event: KeyInput): EditorCommand | null {
  if (event.ctrlKey || event.metaKey) return null;
  if (event.altKey) {
    if (event.shiftKey) return null;
    if (event.key === "Delete") return "discard";
    switch (event.key.toLowerCase()) {
      case "c":
        return "focus_customer";
      case "a":
        return "focus_article";
      case "o":
        return "focus_notes";
      case "z":
        return "undo_discard";
      default:
        return null;
    }
  }
  if (event.shiftKey) return null;
  switch (event.key) {
    case "F1":
      return "help";
    case "F2":
      return "save_draft";
    case "F4":
      return "invoice";
    case "F8":
      return "delivery_note";
    case "F9":
      return "issue_quote";
    default:
      return null;
  }
}

/** What the article entry line holds when a command (F2/F4/F8/F9) wants to read the cart. */
export interface EntrySnapshot {
  /** Article picked, waiting for its quantity to be confirmed with Enter. */
  picked: EditorArticle | null;
  quantityText: string;
  /** Ambiguous quantity text already confirmed as thousands. */
  quantityConfirmed: string | null;
  /** Text typed in the search box (nothing picked). */
  query: string;
}

export type EntryFlush =
  /** Nothing pending: the command reads the cart as it is. */
  | { kind: "none" }
  /** An article with a valid quantity: add it first, then run the command. */
  | { kind: "commit"; article: EditorArticle; quantity: string }
  /** Something typed that cannot be added as is: the command stops and points at it. */
  | { kind: "blocked"; reason: "invalid_quantity" | "ambiguous_quantity" | "unfinished_search"; text: string };

/**
 * Commands never drop what the clerk typed: a picked article with a valid quantity is
 * committed before the command reads the cart; an invalid or ambiguous quantity, or a search
 * text that was not turned into a line, blocks the command with a message pointing at it.
 * (A search-and-add already in flight is awaited by the screen before asking this.)
 */
export function entryFlushDecision(entry: EntrySnapshot): EntryFlush {
  if (entry.picked !== null) {
    const reading = readQuantity(entry.quantityText, entry.picked.unitCode, entry.quantityConfirmed);
    if (reading.ok) return { kind: "commit", article: entry.picked, quantity: reading.value };
    return {
      kind: "blocked",
      reason: reading.reason === "ambiguous" ? "ambiguous_quantity" : "invalid_quantity",
      text: entry.picked.description,
    };
  }
  const query = entry.query.trim();
  if (query !== "") return { kind: "blocked", reason: "unfinished_search", text: query };
  return { kind: "none" };
}

/** What Enter does in the customer picker. */
export type CustomerEnter =
  /** Nothing typed: keep the customer and move on. */
  | { kind: "done" }
  | { kind: "choose"; index: number }
  /** The results on screen are of another (older) text: search what is typed now first. */
  | { kind: "search" }
  /** Several results for the current text: show them, the clerk picks with the arrows. */
  | { kind: "open" };

export function customerEnterDecision(input: {
  query: string;
  /** Text the results on screen belong to; null when there are none. */
  resultsQuery: string | null;
  resultCount: number;
  open: boolean;
  highlight: number;
}): CustomerEnter {
  const query = input.query.trim();
  if (query === "") return { kind: "done" };
  if (input.resultsQuery !== query) return { kind: "search" };
  if (input.open && input.highlight >= 0 && input.highlight < input.resultCount) {
    return { kind: "choose", index: input.highlight };
  }
  if (input.resultCount === 1) return { kind: "choose", index: 0 };
  return { kind: "open" };
}

/** Highlight movement in a dropdown list: wraps around; -1 = nothing highlighted. */
export function moveHighlight(current: number, count: number, key: "ArrowDown" | "ArrowUp"): number {
  if (count === 0) return -1;
  if (key === "ArrowDown") return current < 0 || current >= count - 1 ? 0 : current + 1;
  return current <= 0 ? count - 1 : current - 1;
}

/**
 * Moving between the lines of the document with the arrows. From the empty article search,
 * ArrowUp enters the last line; ArrowDown from the last line goes back to the search.
 */
export type LineFocus = { kind: "search" } | { kind: "line"; index: number };

export function moveLineFocus(
  focus: LineFocus,
  key: "ArrowDown" | "ArrowUp",
  lineCount: number,
): LineFocus {
  if (lineCount === 0) return { kind: "search" };
  if (focus.kind === "search") {
    return key === "ArrowUp" ? { kind: "line", index: lineCount - 1 } : focus;
  }
  if (key === "ArrowUp") return { kind: "line", index: Math.max(focus.index - 1, 0) };
  return focus.index >= lineCount - 1 ? { kind: "search" } : { kind: "line", index: focus.index + 1 };
}
