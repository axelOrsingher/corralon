import { describe, expect, it } from "vitest";

import { editorScreen, originEditorLines, type OriginItemForEditor } from "./origin-lines";

const item = (id: number): OriginItemForEditor => ({
  id,
  articleId: id * 10,
  articleCode: `A${id}`,
  description: `Artículo ${id}`,
  unitCode: "bag",
  vatRate: "21.00",
  unitPrice: "100.00",
  discountPct: "0.00",
});

describe("originEditorLines", () => {
  it("keeps only the items with something left, pre-filled with what is left", () => {
    const remaining: Record<number, string> = { 1: "2.500", 2: "0.000" };
    const lines = originEditorLines([item(1), item(2)], (id) => remaining[id] ?? "0.000", () => "5.000");
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ quantityText: "2,5", origin: { itemId: 1, maxQuantity: "2.500" } });
  });

  it("an origin with nothing left gives no lines (not an error)", () => {
    expect(originEditorLines([item(1)], () => "0.000", () => "0.000")).toEqual([]);
  });
});

describe("editorScreen (T21, bug 1)", () => {
  it("the result of a conversion that took everything survives the re-render of the origin", () => {
    // After F4 the page re-renders with the origin used up (no initial lines).
    expect(editorScreen({ hasResult: true, mode: "origin", initialLines: 0, cartLines: 5 })).toBe("result");
  });

  it("opening a used-up origin says there is nothing left", () => {
    expect(editorScreen({ hasResult: false, mode: "origin", initialLines: 0, cartLines: 0 })).toBe("nothing_left");
  });

  it("a cart being edited is kept when someone else uses up the origin", () => {
    expect(editorScreen({ hasResult: false, mode: "origin", initialLines: 0, cartLines: 3 })).toBe("editor");
    expect(editorScreen({ hasResult: false, mode: "free", initialLines: 0, cartLines: 0 })).toBe("editor");
  });
});
