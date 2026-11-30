import { describe, expect, it } from "vitest";

import { lockedValuesFor, markUncertain, newRequestId, slotForSubmit, stableKey } from "./request-slot";

let minted = 0;
const mint = () => `id-${++minted}`;

describe("clientRequestId lifecycle", () => {
  it("keeps the id for the same cart and terms (closing and reopening the dialog mints nothing)", () => {
    const first = slotForSubmit(null, "cart-1", "cash", mint);
    const again = slotForSubmit(first, "cart-1", "cash", mint);
    expect(again).toBe(first);
  });

  it("mints a new id when the cart, the customer or the terms change", () => {
    const first = slotForSubmit(null, "cart-1", "cash", mint);
    expect(slotForSubmit(first, "cart-2", "cash", mint).id).not.toBe(first.id);
    expect(slotForSubmit(first, "cart-1", "account", mint).id).not.toBe(first.id);
  });

  it("after an unknown answer locks the values with the same id until it is confirmed", () => {
    const slot = markUncertain(slotForSubmit<{ term: string }>(null, "cart-1", "cash", mint), { term: "cash" });
    expect(lockedValuesFor(slot, "cart-1")).toEqual({ term: "cash" });
    // Retrying with the locked values is the same request.
    expect(slotForSubmit(slot, "cart-1", "cash", mint).id).toBe(slot.id);
    // Another cart is another request: nothing locked.
    expect(lockedValuesFor(slot, "cart-2")).toBeNull();
    expect(lockedValuesFor(null, "cart-1")).toBeNull();
  });

  it("builds stable keys whatever the key order, ignoring undefined", () => {
    expect(stableKey({ b: 1, a: [{ y: 2, x: undefined, z: "z" }] })).toBe(stableKey({ a: [{ z: "z", y: 2 }], b: 1 }));
    expect(stableKey({ a: 1 })).not.toBe(stableKey({ a: 2 }));
  });

  it("mints random hex ids long enough for the actions", () => {
    const id = newRequestId();
    expect(id).toMatch(/^[0-9a-f]{32}$/);
    expect(newRequestId()).not.toBe(id);
  });
});
