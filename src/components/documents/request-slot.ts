/**
 * Lifecycle of the `clientRequestId` the counter screens send with a write that must not be
 * duplicated (invoice, delivery note, credit note: DECISIONES 77). Pure, so the rules are tested.
 *
 * - The id belongs to WHAT is sent: the cart (`cartKey`: source, customer, notes) and the terms
 *   (`termsKey`: payment, "entregar ahora"...). The same cart and terms reuse the id, so closing
 *   and reopening a dialog does not mint a new one.
 * - After a network / unknown error (`markUncertain`) the server may or may not have saved it:
 *   the dialog reopens with the values it was sent with, locked, and the same id (a retry is the
 *   same request; the service returns the saved document instead of a second one).
 * - A confirmed answer (`ok: true`, any state, or `ok: false`: nothing was written) ends it: the
 *   screen drops the slot (null) and the next submit mints a new id.
 * - Changing the cart, the customer or the terms (when not locked) is another request: new id.
 */

import { newRequestId } from "@/lib/request-id";

export interface RequestSlot<Values> {
  id: string;
  cartKey: string;
  termsKey: string;
  /** Values of a submit whose answer never arrived: shown locked until it is confirmed. */
  uncertain: Values | null;
}

export { newRequestId };

/** A stable text key of plain data (object keys sorted), to compare carts and terms. */
export function stableKey(value: unknown): string {
  return JSON.stringify(value, (_key, item: unknown) => {
    if (item === null || typeof item !== "object" || Array.isArray(item)) return item;
    return Object.fromEntries(
      Object.entries(item as Record<string, unknown>)
        .filter(([, entry]) => entry !== undefined)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
    );
  });
}

/** The slot to submit with: the current one when cart and terms are the same, else a new one. */
export function slotForSubmit<Values>(
  slot: RequestSlot<Values> | null,
  cartKey: string,
  termsKey: string,
  mint: () => string = newRequestId,
): RequestSlot<Values> {
  if (slot !== null && slot.cartKey === cartKey && slot.termsKey === termsKey) return slot;
  return { id: mint(), cartKey, termsKey, uncertain: null };
}

/** The answer did not arrive (network, timeout, server crash): lock these values with the id. */
export function markUncertain<Values>(slot: RequestSlot<Values>, values: Values): RequestSlot<Values> {
  return { ...slot, uncertain: values };
}

/** Values the dialog must reopen with (locked), when the cart is still the uncertain one. */
export function lockedValuesFor<Values>(slot: RequestSlot<Values> | null, cartKey: string): Values | null {
  return slot !== null && slot.cartKey === cartKey ? slot.uncertain : null;
}
