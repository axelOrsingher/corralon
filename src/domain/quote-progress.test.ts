import { describe, expect, it } from "vitest";

import { quoteProgress } from "./quote-progress";

describe("quoteProgress", () => {
  it("is invoiced when every line is invoiced in full", () => {
    expect(
      quoteProgress("quote", "issued", [
        { quantity: "10", invoiced: "10.000" },
        { quantity: "2.5", invoiced: "2.500" },
      ]),
    ).toBe("invoiced");
  });

  it("is partly invoiced when something is", () => {
    expect(
      quoteProgress("quote", "issued", [
        { quantity: "10", invoiced: "4" },
        { quantity: "2", invoiced: "0" },
      ]),
    ).toBe("partly_invoiced");
  });

  it("nothing invoiced (or credited back), drafts, voided and other types have none", () => {
    expect(quoteProgress("quote", "issued", [{ quantity: "10", invoiced: "0" }])).toBeNull();
    expect(quoteProgress("quote", "draft", [{ quantity: "10", invoiced: "10" }])).toBeNull();
    expect(quoteProgress("quote", "voided", [{ quantity: "10", invoiced: "10" }])).toBeNull();
    expect(quoteProgress("invoice", "authorized", [{ quantity: "10", invoiced: "10" }])).toBeNull();
    expect(quoteProgress("quote", "issued", [])).toBeNull();
  });
});
