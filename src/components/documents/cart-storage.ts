import type { CounterCustomer } from "@/server/services/counter";

import type { EditorArticle, EditorLine, EditorState } from "./editor-state";

/**
 * A copy of the editor's unsaved cart in `sessionStorage` (DECISIONES 77): an accidental reload
 * (F5, a crash of the tab) brings it back. Per tab, never shared, cleared after a result or a
 * discard. Pure helpers (the screen does the storage calls inside try/catch).
 */

export const CART_STORAGE_PREFIX = "corralon.counter.cart.v1:";

/** What the cart is attached to: a new document, a draft quote, or a conversion of a document. */
export function cartContextKey(input: { originId: number | null; draftId: number | null }): string {
  if (input.originId !== null) return `${CART_STORAGE_PREFIX}origin:${input.originId}`;
  if (input.draftId !== null) return `${CART_STORAGE_PREFIX}draft:${input.draftId}`;
  return `${CART_STORAGE_PREFIX}new`;
}

export interface StoredCart {
  version: 1;
  savedAt: number;
  customer: CounterCustomer;
  draftId: number | null;
  notes: string;
  state: EditorState;
  /** The cart's goods already left with this delivery note (its invoice was rejected). */
  delivered?: { label: string } | null;
}

/** Carts older than this are not restored (yesterday's half-typed sale). */
export const CART_MAX_AGE_MS = 12 * 60 * 60 * 1000;

export function serializeCart(cart: Omit<StoredCart, "version" | "savedAt">, now: number): string {
  return JSON.stringify({ version: 1, savedAt: now, ...cart } satisfies StoredCart);
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isArticle(value: unknown): value is EditorArticle {
  return (
    isObject(value) &&
    typeof value.id === "number" &&
    typeof value.code === "string" &&
    typeof value.description === "string" &&
    typeof value.unitCode === "string" &&
    typeof value.vatRate === "string" &&
    (value.listPrice === null || typeof value.listPrice === "string") &&
    typeof value.stock === "string"
  );
}

function isLine(value: unknown): value is EditorLine {
  if (!isObject(value)) return false;
  if (typeof value.key !== "number" || !isArticle(value.article)) return false;
  if (typeof value.quantityText !== "string" || typeof value.discountText !== "string") return false;
  if (value.priceText !== null && typeof value.priceText !== "string") return false;
  if (value.origin !== undefined) {
    const origin = value.origin;
    if (
      !isObject(origin) ||
      typeof origin.itemId !== "number" ||
      typeof origin.unitPrice !== "string" ||
      typeof origin.discountPct !== "string" ||
      typeof origin.description !== "string" ||
      typeof origin.maxQuantity !== "string"
    ) {
      return false;
    }
  }
  return true;
}

/**
 * The stored cart, or null when there is none, it is malformed, too old, empty, or of another
 * mode (a conversion's lines are only restored onto the same conversion).
 */
export function parseStoredCart(text: string | null, now: number, mode: EditorState["mode"]): StoredCart | null {
  if (text === null) return null;
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isObject(value) || value.version !== 1 || typeof value.savedAt !== "number") return null;
  if (now - value.savedAt > CART_MAX_AGE_MS || value.savedAt > now + 60_000) return null;
  const state = value.state;
  if (!isObject(state) || state.mode !== mode) return null;
  if (state.convention !== "net" && state.convention !== "gross") return null;
  if (!Array.isArray(state.lines) || !state.lines.every(isLine) || typeof state.nextKey !== "number") return null;
  if (state.lines.length === 0 && (typeof value.notes !== "string" || value.notes === "")) return null;
  const customer = value.customer;
  if (!isObject(customer) || typeof customer.id !== "number" || typeof customer.legalName !== "string") return null;
  if (value.draftId !== null && typeof value.draftId !== "number") return null;
  if (typeof value.notes !== "string") return null;
  const delivered = value.delivered;
  if (delivered !== undefined && delivered !== null && !(isObject(delivered) && typeof delivered.label === "string")) {
    return null;
  }
  return value as unknown as StoredCart;
}

/** Worth keeping: there is something the clerk would lose. */
export function hasUnsavedWork(state: EditorState, notes: string): boolean {
  return state.lines.length > 0 || notes.trim() !== "";
}
