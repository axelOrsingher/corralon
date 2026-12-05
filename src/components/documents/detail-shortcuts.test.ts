import { describe, expect, it } from "vitest";

import { detailCommandFor } from "./detail-shortcuts";

const key = (k: string, mods: Partial<{ altKey: boolean; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean }> = {}) => ({
  key: k,
  altKey: false,
  ctrlKey: false,
  metaKey: false,
  shiftKey: false,
  ...mods,
});

describe("detailCommandFor", () => {
  it("maps the detail shortcuts", () => {
    expect(detailCommandFor(key("F4"), false)).toBe("invoice");
    expect(detailCommandFor(key("F8"), true)).toBe("delivery_note");
    expect(detailCommandFor(key("n", { altKey: true }), false)).toBe("credit_note");
    expect(detailCommandFor(key("N", { altKey: true }), true)).toBe("credit_note");
    expect(detailCommandFor(key("F1"), true)).toBe("help");
    expect(detailCommandFor(key("?"), false)).toBe("help");
  });

  it("ignores ? while typing and modified keys", () => {
    expect(detailCommandFor(key("?"), true)).toBeNull();
    expect(detailCommandFor(key("F4", { ctrlKey: true }), false)).toBeNull();
    expect(detailCommandFor(key("n", { altKey: true, shiftKey: true }), false)).toBeNull();
    expect(detailCommandFor(key("n"), false)).toBeNull();
    expect(detailCommandFor(key("F5"), false)).toBeNull();
  });
});
