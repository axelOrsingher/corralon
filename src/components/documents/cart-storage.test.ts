import { describe, expect, it } from "vitest";

import type { CounterCustomer } from "@/server/services/counter";

import { CART_MAX_AGE_MS, cartContextKey, hasUnsavedWork, parseStoredCart, serializeCart } from "./cart-storage";
import { type EditorState, initialEditorState } from "./editor-state";

const customer: CounterCustomer = {
  id: 7,
  legalName: "Consumidor Final",
  docType: null,
  docNumber: null,
  vatCondition: "final_consumer",
  phone: null,
  active: true,
  priceListId: 1,
  priceListName: "General",
  balance: "0.00",
  isGeneric: true,
  invoiceLetter: "B",
};

const state: EditorState = initialEditorState({
  convention: "gross",
  lines: [
    {
      article: {
        id: 1,
        code: "CEM001",
        description: "Cemento",
        unitCode: "bag",
        vatRate: "21.00",
        listPrice: "100.00",
        stock: "5.000",
      },
      quantityText: "3",
      discountText: "",
      priceText: "121",
    },
  ],
});

const NOW = 1_800_000_000_000;

describe("unsaved cart in sessionStorage", () => {
  it("keys the cart by what it is attached to", () => {
    expect(cartContextKey({ originId: null, draftId: null })).toMatch(/:new$/);
    expect(cartContextKey({ originId: null, draftId: 9 })).toMatch(/:draft:9$/);
    expect(cartContextKey({ originId: 4, draftId: 9 })).toMatch(/:origin:4$/);
  });

  it("round-trips a cart, its notes and the delivered mark", () => {
    const text = serializeCart({ customer, draftId: 9, notes: "Entregar en obra", state, delivered: { label: "Remito 0003-00000001" } }, NOW);
    const parsed = parseStoredCart(text, NOW + 1000, "free");
    expect(parsed?.state).toEqual(state);
    expect(parsed?.notes).toBe("Entregar en obra");
    expect(parsed?.draftId).toBe(9);
    expect(parsed?.delivered).toEqual({ label: "Remito 0003-00000001" });
  });

  it("ignores old, malformed, empty or other-mode carts", () => {
    const text = serializeCart({ customer, draftId: null, notes: "", state }, NOW);
    expect(parseStoredCart(text, NOW + CART_MAX_AGE_MS + 1, "free")).toBeNull();
    expect(parseStoredCart(text, NOW, "origin")).toBeNull();
    expect(parseStoredCart("{not json", NOW, "free")).toBeNull();
    expect(parseStoredCart(null, NOW, "free")).toBeNull();
    expect(parseStoredCart(JSON.stringify({ version: 1, savedAt: NOW, state: { lines: [{ key: "x" }] } }), NOW, "free")).toBeNull();
    const empty = serializeCart({ customer, draftId: null, notes: "", state: initialEditorState({ convention: "net" }) }, NOW);
    expect(parseStoredCart(empty, NOW, "free")).toBeNull();
  });

  it("only lines or notes are work worth keeping", () => {
    expect(hasUnsavedWork(initialEditorState({ convention: "net" }), "  ")).toBe(false);
    expect(hasUnsavedWork(initialEditorState({ convention: "net" }), "obra")).toBe(true);
    expect(hasUnsavedWork(state, "")).toBe(true);
  });
});
