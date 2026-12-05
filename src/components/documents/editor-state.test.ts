import { describe, expect, it } from "vitest";

import { toDecimal } from "@/domain/money";
import { calculateDocumentTotals, unitPriceWithVat } from "@/domain/totals";

import {
  type EditorArticle,
  type EditorState,
  MAX_EDITOR_LINES,
  canAddArticle,
  customerEnterDecision,
  editorCommandFor,
  formatTypedPrice,
  entryFlushDecision,
  nearestNetForGross,
  readQuantity,
  editorReducer,
  editorTotals,
  initialEditorState,
  isWholeConversion,
  itemsToSend,
  moveHighlight,
  moveLineFocus,
  parseDiscount,
  parseQuantity,
  parseQuickEntry,
  parseUnitPrice,
  selectionToSend,
} from "./editor-state";

const cement: EditorArticle = {
  id: 1,
  code: "CEM001",
  description: "Cemento Loma Negra 50 kg",
  unitCode: "bag",
  vatRate: "21.00",
  listPrice: "10000.00",
  stock: "40.000",
};
const sand: EditorArticle = {
  id: 2,
  code: "ARE001",
  description: "Arena gruesa",
  unitCode: "m3",
  vatRate: "21.00",
  listPrice: "33333.33",
  stock: "0.000",
};
const noPrice: EditorArticle = { ...cement, id: 3, code: "X1", listPrice: null };

function apply(state: EditorState, ...actions: Parameters<typeof editorReducer>[1][]): EditorState {
  return actions.reduce(editorReducer, state);
}

const empty = (convention: "net" | "gross" = "net") => initialEditorState({ convention });

describe("parsing what the clerk types", () => {
  it("reads quantities with comma decimals, es-AR thousands and at most 3 decimals", () => {
    expect(parseQuantity("2")).toEqual({ ok: true, value: "2.000" });
    expect(parseQuantity("1,5")).toEqual({ ok: true, value: "1.500" });
    expect(parseQuantity("0.25")).toEqual({ ok: true, value: "0.250" });
    expect(parseQuantity("1.000")).toEqual({ ok: true, value: "1000.000" });
    expect(parseQuantity("1,2345").ok).toBe(false);
    expect(parseQuantity("0").ok).toBe(false);
    expect(parseQuantity("-1").ok).toBe(false);
    expect(parseQuantity("abc").ok).toBe(false);
  });

  it("reads discounts from 0 to 100 with up to 2 decimals; empty is no discount", () => {
    expect(parseDiscount("")).toEqual({ ok: true, value: "0.00" });
    expect(parseDiscount("7,5")).toEqual({ ok: true, value: "7.50" });
    expect(parseDiscount("10 %")).toEqual({ ok: true, value: "10.00" });
    expect(parseDiscount("101").ok).toBe(false);
    expect(parseDiscount("1,234").ok).toBe(false);
  });

  it("turns a typed price into the net price: as is for A, without VAT for B", () => {
    expect(parseUnitPrice("1.234,56", "net", "21.00")).toEqual({ ok: true, value: "1234.56" });
    expect(parseUnitPrice("12100", "gross", "21.00")).toEqual({ ok: true, value: "10000.00" });
    expect(parseUnitPrice("100", "gross", "21")).toEqual({ ok: true, value: "82.64" });
    expect(parseUnitPrice("100,01", "gross", "21")).toEqual({ ok: true, value: "82.65" });
    expect(parseUnitPrice("1,234", "net", "21").ok).toBe(false);
    expect(parseUnitPrice("-5", "net", "21").ok).toBe(false);
  });

  it("reads the quick entry quantity*code", () => {
    expect(parseQuickEntry("5*CEM001")).toEqual({ quantity: "5.000", quantityText: "5", code: "CEM001" });
    expect(parseQuickEntry(" 2,5 * ARE001 ")).toEqual({ quantity: "2.500", quantityText: "2,5", code: "ARE001" });
    expect(parseQuickEntry("CEM001")).toBeNull();
    expect(parseQuickEntry("0*CEM001")).toBeNull();
  });
});

describe("editor reducer", () => {
  it("adds lines, and adding the same article again adds to its line", () => {
    const state = apply(
      empty(),
      { type: "add_article", article: cement, quantity: "2.000" },
      { type: "add_article", article: sand, quantity: "1.500" },
      { type: "add_article", article: cement, quantity: "3.000" },
    );
    expect(state.lines.map((line) => [line.article.code, line.quantityText])).toEqual([
      ["CEM001", "5"],
      ["ARE001", "1,5"],
    ]);
  });

  it("adds a new line for a repeated article when its line has a typed price or discount", () => {
    let state = apply(empty(), { type: "add_article", article: cement, quantity: "1" });
    state = apply(state, { type: "set_discount", key: state.lines[0]!.key, text: "10" });
    state = apply(state, { type: "add_article", article: cement, quantity: "1" });
    expect(state.lines).toHaveLength(2);
  });

  it("edits quantity, discount and price inline and removes lines", () => {
    let state = apply(empty(), { type: "add_article", article: cement, quantity: "1" });
    const key = state.lines[0]!.key;
    state = apply(
      state,
      { type: "set_quantity", key, text: "4" },
      { type: "set_discount", key, text: "5" },
      { type: "set_price", key, text: "9000" },
    );
    expect(itemsToSend(state)).toEqual([
      { articleId: 1, quantity: "4.000", discountPct: "5.00", unitPrice: "9000.00" },
    ]);
    state = apply(state, { type: "reset_price", key });
    expect(itemsToSend(state)).toEqual([{ articleId: 1, quantity: "4.000", discountPct: "5.00" }]);
    state = apply(state, { type: "remove_line", key });
    expect(state.lines).toEqual([]);
  });

  it("re-prices the lines for a new customer and drops a price typed in the other convention", () => {
    let state = apply(empty("net"), { type: "add_article", article: cement, quantity: "1" });
    state = apply(state, { type: "set_price", key: state.lines[0]!.key, text: "9000" });
    state = apply(state, {
      type: "reprice",
      convention: "gross",
      articles: [{ ...cement, listPrice: "11000.00" }],
    });
    expect(state.convention).toBe("gross");
    expect(state.lines[0]!.priceText).toBeNull();
    expect(state.lines[0]!.article.listPrice).toBe("11000.00");
  });

  it("locks price and discount of a line made from another document", () => {
    const state = initialEditorState({
      mode: "origin",
      convention: "net",
      lines: [
        {
          article: cement,
          quantityText: "10",
          discountText: "",
          priceText: null,
          origin: { itemId: 77, unitPrice: "9500.00", discountPct: "10.00", description: "Cemento", maxQuantity: "10.000" },
        },
      ],
    });
    const key = state.lines[0]!.key;
    const after = apply(state, { type: "set_price", key, text: "1" }, { type: "set_discount", key, text: "50" });
    expect(after).toEqual(state);
    // Articles cannot be added either.
    expect(apply(state, { type: "add_article", article: sand, quantity: "1" })).toEqual(state);
  });
});

describe("derived totals", () => {
  it("computes the same totals as the service, net for A customers", () => {
    const state = apply(
      empty("net"),
      { type: "add_article", article: cement, quantity: "3" },
      { type: "add_article", article: sand, quantity: "1.5" },
    );
    const result = editorTotals(state);
    const expected = calculateDocumentTotals([
      { quantity: "3", unitPrice: "10000.00", vatRate: "21.00" },
      { quantity: "1.5", unitPrice: "33333.33", vatRate: "21.00" },
    ]);
    expect(result.ok).toBe(true);
    expect(result.totals).toEqual(expected);
    expect(result.lineAmounts).toEqual(expected.items.map((item) => item.subtotal));
  });

  it("shows VAT-included line amounts for B customers that add up to the total", () => {
    const state = apply(
      empty("gross"),
      { type: "add_article", article: { ...cement, listPrice: "0.83" }, quantity: "1" },
      { type: "add_article", article: { ...sand, listPrice: "0.83" }, quantity: "1" },
      { type: "add_article", article: { ...cement, id: 9, code: "CEM009", listPrice: "0.83" }, quantity: "1" },
    );
    const { totals, lineAmounts, views } = editorTotals(state);
    const sum = lineAmounts.reduce((acc, amount) => acc + Math.round(Number(amount) * 100), 0);
    expect(sum).toBe(Math.round(Number(totals!.total) * 100));
    expect(views[0]!.shownUnitPrice).toBe("1.00");
  });

  it("waits for invalid lines and says why", () => {
    let state = apply(
      empty(),
      { type: "add_article", article: noPrice, quantity: "1" },
      { type: "add_article", article: sand, quantity: "1" },
    );
    state = apply(state, { type: "set_quantity", key: state.lines[1]!.key, text: "1,23456" });
    const result = editorTotals(state);
    expect(result.ok).toBe(false);
    expect(result.totals).toBeNull();
    expect(result.views.map((view) => view.issues)).toEqual([["no_price"], ["invalid_quantity"]]);
    expect(itemsToSend(state)).toBeNull();
  });

  it("warns about stock that is out or short", () => {
    const state = apply(
      empty(),
      { type: "add_article", article: cement, quantity: "50" },
      { type: "add_article", article: sand, quantity: "1" },
    );
    expect(editorTotals(state).views.map((view) => view.stockWarning)).toEqual(["short", "out"]);
  });

  it("caps an origin line at what is left and sends the selection", () => {
    const origin = { itemId: 77, unitPrice: "100.00", discountPct: "0.00", description: "Cemento", maxQuantity: "10.000" };
    let state = initialEditorState({
      mode: "origin",
      convention: "net",
      lines: [{ article: cement, quantityText: "10", discountText: "", priceText: null, origin }],
    });
    expect(isWholeConversion(state, 1)).toBe(true);
    expect(selectionToSend(state)).toEqual([{ originItemId: 77, quantity: "10.000" }]);
    state = apply(state, { type: "set_quantity", key: state.lines[0]!.key, text: "11" });
    expect(editorTotals(state).views[0]!.issues).toEqual(["quantity_exceeds_remaining"]);
    expect(selectionToSend(state)).toBeNull();
    state = apply(state, { type: "set_quantity", key: state.lines[0]!.key, text: "4" });
    expect(isWholeConversion(state, 1)).toBe(false);
    expect(selectionToSend(state)).toEqual([{ originItemId: 77, quantity: "4.000" }]);
    expect(editorTotals(state).totals?.netAmount).toBe("400.00");
  });
});

describe("keyboard intents", () => {
  const key = (value: string, mods: Partial<{ altKey: boolean; ctrlKey: boolean; shiftKey: boolean; metaKey: boolean }> = {}) => ({
    key: value,
    altKey: false,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    ...mods,
  });

  it("maps the global shortcuts and ignores browser ones", () => {
    expect(editorCommandFor(key("F2"))).toBe("save_draft");
    expect(editorCommandFor(key("F4"))).toBe("invoice");
    expect(editorCommandFor(key("F8"))).toBe("delivery_note");
    expect(editorCommandFor(key("F9"))).toBe("issue_quote");
    expect(editorCommandFor(key("F1"))).toBe("help");
    expect(editorCommandFor(key("c", { altKey: true }))).toBe("focus_customer");
    expect(editorCommandFor(key("A", { altKey: true }))).toBe("focus_article");
    expect(editorCommandFor(key("o", { altKey: true }))).toBe("focus_notes");
    expect(editorCommandFor(key("z", { altKey: true }))).toBe("undo_discard");
    for (const browserKey of ["F3", "F5", "F6", "F7", "F11", "F12", "Enter", "a"]) {
      expect(editorCommandFor(key(browserKey))).toBeNull();
    }
    expect(editorCommandFor(key("F4", { ctrlKey: true }))).toBeNull();
    expect(editorCommandFor(key("d", { altKey: true }))).toBeNull();
  });

  it("formats a typed unit price once the cell is left, without changing its value (T21)", () => {
    expect(formatTypedPrice("48000")).toBe("48.000,00");
    expect(formatTypedPrice("48000,5")).toBe("48.000,50");
    expect(formatTypedPrice("1.250,75")).toBe("1.250,75");
    expect(formatTypedPrice("48.000,00")).toBe("48.000,00");
    // Not a valid price (or more decimals than a price has): left as typed, the line shows why.
    expect(formatTypedPrice("abc")).toBe("abc");
    expect(formatTypedPrice("10,125")).toBe("10,125");
    expect(formatTypedPrice("-5")).toBe("-5");
  });

  it("moves the dropdown highlight with wrap-around", () => {
    expect(moveHighlight(-1, 3, "ArrowDown")).toBe(0);
    expect(moveHighlight(2, 3, "ArrowDown")).toBe(0);
    expect(moveHighlight(0, 3, "ArrowUp")).toBe(2);
    expect(moveHighlight(0, 0, "ArrowDown")).toBe(-1);
  });

  it("moves between the search and the lines", () => {
    expect(moveLineFocus({ kind: "search" }, "ArrowUp", 3)).toEqual({ kind: "line", index: 2 });
    expect(moveLineFocus({ kind: "search" }, "ArrowUp", 0)).toEqual({ kind: "search" });
    expect(moveLineFocus({ kind: "line", index: 0 }, "ArrowUp", 3)).toEqual({ kind: "line", index: 0 });
    expect(moveLineFocus({ kind: "line", index: 1 }, "ArrowDown", 3)).toEqual({ kind: "line", index: 2 });
    expect(moveLineFocus({ kind: "line", index: 2 }, "ArrowDown", 3)).toEqual({ kind: "search" });
  });
});

describe("VAT-included typed prices (B customers)", () => {
  it("picks the 2-decimal net whose price with VAT is nearest to the typed one, ties to the lower", () => {
    // $ 100 at 21 %: 82,64 -> 99,99 and 82,65 -> 100,01 are both one cent away: the lower wins.
    expect(nearestNetForGross(toDecimal("100"), "21.00")).toBe("82.64");
    expect(unitPriceWithVat("82.64", "21.00")).toBe("99.99");
    // Exact when it can be.
    expect(nearestNetForGross(toDecimal("121"), "21.00")).toBe("100.00");
    expect(nearestNetForGross(toDecimal("110.5"), "10.50")).toBe("100.00");
    // Never worse than the half-up division it replaces.
    for (const typed of ["1", "7.77", "999.99", "12345.67", "0.01"]) {
      const net = nearestNetForGross(toDecimal(typed), "21.00");
      const diff = toDecimal(unitPriceWithVat(net, "21.00")).minus(typed).abs();
      expect(diff.lessThanOrEqualTo("0.01")).toBe(true);
    }
  });

  it("shows the price that will be invoiced, the line total with VAT and whether it differs", () => {
    let state = apply(empty("gross"), { type: "add_article", article: cement, quantity: "1000" });
    const key = state.lines[0]!.key;
    state = apply(state, { type: "set_price", key, text: "100" });
    const result = editorTotals(state);
    const view = result.views[0]!;
    expect(view.netUnitPrice).toBe("82.64");
    expect(view.shownUnitPrice).toBe("99.99");
    expect(view.typedPrice).toBe("100.00");
    expect(view.typedDiffers).toBe(true);
    // 1000 x 82,64 = 82.640 net, with 21 % = 99.994,40 (not 100.000).
    expect(result.grossAmounts[0]).toBe("99994.40");
    state = apply(state, { type: "set_price", key, text: "121" });
    expect(editorTotals(state).views[0]!.typedDiffers).toBe(false);
  });

  it("gives each valid line its total with VAT even while another line is invalid", () => {
    let state = apply(
      empty("gross"),
      { type: "add_article", article: cement, quantity: "2" },
      { type: "add_article", article: noPrice, quantity: "1" },
    );
    state = apply(state, { type: "set_price", key: state.lines[0]!.key, text: "100" });
    const result = editorTotals(state);
    expect(result.ok).toBe(false);
    expect(result.grossAmounts).toEqual(["199.99", null]);
  });
});

describe("quantities: echo and the 1.250 ambiguity", () => {
  it("reads d.ddd as thousands for unit counts and asks for kg, m, m2, m3, l", () => {
    expect(readQuantity("1.250", "bag")).toEqual({ ok: true, value: "1250.000" });
    expect(readQuantity("1.250", "u")).toEqual({ ok: true, value: "1250.000" });
    for (const unit of ["kg", "m", "m2", "m3", "l"]) {
      expect(readQuantity("1.250", unit)).toEqual({ ok: false, reason: "ambiguous", thousands: "1250.000", decimal: "1.250" });
    }
    expect(readQuantity("12.500", "kg")).toMatchObject({ reason: "ambiguous", decimal: "12.500" });
    // Unambiguous texts pass: comma decimals, leading zero, several groups, no separator.
    expect(readQuantity("1,25", "kg")).toEqual({ ok: true, value: "1.250" });
    expect(readQuantity("0.250", "kg")).toEqual({ ok: true, value: "0.250" });
    expect(readQuantity("1.250.000", "kg")).toEqual({ ok: true, value: "1250000.000" });
    expect(readQuantity("1250", "kg")).toEqual({ ok: true, value: "1250.000" });
    expect(readQuantity("1.5", "kg")).toEqual({ ok: true, value: "1.500" });
    // Confirmed as thousands (second Enter) it is accepted; another text is checked again.
    expect(readQuantity("1.250", "kg", "1.250")).toEqual({ ok: true, value: "1250.000" });
    expect(readQuantity("2.250", "kg", "1.250")).toMatchObject({ reason: "ambiguous" });
    expect(readQuantity("abc", "kg")).toEqual({ ok: false, reason: "invalid" });
  });

  it("marks an ambiguous line until it is confirmed or typed with a comma", () => {
    let state = apply(empty(), { type: "add_article", article: sand, quantity: "1" });
    const key = state.lines[0]!.key;
    state = apply(state, { type: "set_quantity", key, text: "1.250" });
    let view = editorTotals(state).views[0]!;
    expect(view.issues).toEqual(["ambiguous_quantity"]);
    expect(view.ambiguity).toEqual({ thousands: "1250.000", decimal: "1.250" });
    expect(itemsToSend(state)).toBeNull();
    const confirmed = apply(state, { type: "confirm_quantity", key, text: "1.250" });
    expect(itemsToSend(confirmed)).toEqual([{ articleId: 2, quantity: "1250.000" }]);
    const decimal = apply(state, { type: "set_quantity", key, text: "1,25" });
    view = editorTotals(decimal).views[0]!;
    expect(view.issues).toEqual([]);
    expect(view.quantity).toBe("1.250");
  });
});

describe("commands never drop what is typed in the entry line", () => {
  const entry = (change: Partial<Parameters<typeof entryFlushDecision>[0]> = {}) => ({
    picked: null,
    quantityText: "1",
    quantityConfirmed: null,
    query: "",
    ...change,
  });

  it("commits a picked article with a valid quantity before the command reads the cart", () => {
    expect(entryFlushDecision(entry())).toEqual({ kind: "none" });
    expect(entryFlushDecision(entry({ picked: cement, quantityText: "3" }))).toEqual({
      kind: "commit",
      article: cement,
      quantity: "3.000",
    });
    // The committed line is there for the command (the "agregá al menos un renglón" race).
    const decision = entryFlushDecision(entry({ picked: cement, quantityText: "3" }));
    if (decision.kind !== "commit") throw new Error("expected a commit");
    const state = apply(empty(), { type: "add_article", article: decision.article, quantity: decision.quantity });
    expect(itemsToSend(state)).toEqual([{ articleId: 1, quantity: "3.000" }]);
  });

  it("blocks the command on an invalid or ambiguous quantity, or a search not turned into a line", () => {
    expect(entryFlushDecision(entry({ picked: cement, quantityText: "0" }))).toMatchObject({
      kind: "blocked",
      reason: "invalid_quantity",
    });
    expect(entryFlushDecision(entry({ picked: sand, quantityText: "1.250" }))).toMatchObject({
      kind: "blocked",
      reason: "ambiguous_quantity",
    });
    expect(entryFlushDecision(entry({ picked: sand, quantityText: "1.250", quantityConfirmed: "1.250" }))).toMatchObject({
      kind: "commit",
      quantity: "1250.000",
    });
    expect(entryFlushDecision(entry({ query: " cemento " }))).toEqual({
      kind: "blocked",
      reason: "unfinished_search",
      text: "cemento",
    });
  });
});

describe("customer picker Enter", () => {
  const base = { query: "perez", resultsQuery: "perez", resultCount: 3, open: true, highlight: 1 };

  it("never picks from the results of an older text", () => {
    expect(customerEnterDecision({ ...base, resultsQuery: "per" })).toEqual({ kind: "search" });
    expect(customerEnterDecision({ ...base, resultsQuery: null })).toEqual({ kind: "search" });
  });

  it("picks the highlighted one of the current results, a single result, or shows the list", () => {
    expect(customerEnterDecision(base)).toEqual({ kind: "choose", index: 1 });
    expect(customerEnterDecision({ ...base, open: false, resultCount: 1, highlight: 0 })).toEqual({ kind: "choose", index: 0 });
    expect(customerEnterDecision({ ...base, open: false })).toEqual({ kind: "open" });
    expect(customerEnterDecision({ ...base, query: "  " })).toEqual({ kind: "done" });
  });
});

describe("limits and commands", () => {
  it("does not add a line beyond the limit, but still adds to an existing plain line", () => {
    const lines = Array.from({ length: MAX_EDITOR_LINES }, (_, index) => ({
      article: { ...cement, id: index + 100, code: `A${index}` },
      quantityText: "1",
      discountText: "",
      priceText: null,
    }));
    const full = initialEditorState({ convention: "net", lines });
    expect(canAddArticle(full, sand)).toBe(false);
    expect(apply(full, { type: "add_article", article: sand, quantity: "1" })).toBe(full);
    const repeated = lines[0]!.article;
    expect(canAddArticle(full, repeated)).toBe(true);
    expect(apply(full, { type: "add_article", article: repeated, quantity: "2" }).lines[0]!.quantityText).toBe("3");
  });

  it("maps Alt+Supr to the discard command and restores a whole state", () => {
    expect(editorCommandFor({ key: "Delete", altKey: true, ctrlKey: false, metaKey: false, shiftKey: false })).toBe("discard");
    expect(editorCommandFor({ key: "Delete", altKey: false, ctrlKey: false, metaKey: false, shiftKey: false })).toBeNull();
    const before = apply(empty(), { type: "add_article", article: cement, quantity: "2" });
    const cleared = apply(before, { type: "replace", state: empty() });
    expect(cleared.lines).toEqual([]);
    expect(apply(cleared, { type: "replace", state: before })).toBe(before);
  });
});
