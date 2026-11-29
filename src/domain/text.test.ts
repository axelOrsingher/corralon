import { describe, expect, it } from "vitest";

import { normalizeName } from "./text";

describe("normalizeName", () => {
  it("trims and collapses inner whitespace, line breaks included", () => {
    expect(normalizeName("  Pérez   Hnos.\n\tS.A. ")).toBe("Pérez Hnos. S.A.");
  });

  it("returns an empty string for blank text", () => {
    expect(normalizeName(" \n ")).toBe("");
  });
});
