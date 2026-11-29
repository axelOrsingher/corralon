import { describe, expect, it } from "vitest";

import { joinWithAnd } from "./preview-view";

describe("joinWithAnd", () => {
  it("joins the last item with the Spanish 'y' from es.ts", () => {
    expect(joinWithAnd([])).toBe("");
    expect(joinWithAnd(["Código"])).toBe("Código");
    expect(joinWithAnd(["Código", "Descripción"])).toBe("Código y Descripción");
    expect(joinWithAnd(["Código", "Descripción", "Costo"])).toBe("Código, Descripción y Costo");
  });
});
