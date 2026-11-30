import { describe, expect, it } from "vitest";

import { sum, toDecimal } from "./money";
import { calculateDocumentTotals, unitPriceWithVat, type DocumentItemInput } from "./totals";
import { vatIncludedLineTotals } from "./vat-included-lines";

function expectAddsUp(items: DocumentItemInput[]) {
  const lines = vatIncludedLineTotals(items);
  const totals = calculateDocumentTotals(items);
  expect(lines).toHaveLength(items.length);
  expect(sum(lines).toFixed(2)).toBe(totals.total);
  // Per rate too: each rate's lines are that rate's net + VAT.
  for (const breakdown of totals.vatBreakdown) {
    const ofRate = lines.filter((_, index) => totals.items[index]!.vatRate === breakdown.vatRate);
    expect(sum(ofRate).toFixed(2)).toBe(
      toDecimal(breakdown.netAmount).plus(breakdown.vatAmount).toFixed(2),
    );
  }
  // No line moves more than a cent per line away from its own rounded gross.
  lines.forEach((line, index) => {
    const own = toDecimal(totals.items[index]!.total);
    expect(toDecimal(line).minus(own).abs().lessThanOrEqualTo(0.01 * items.length)).toBe(true);
  });
  return { lines, totals };
}

describe("vatIncludedLineTotals", () => {
  it("adds up exactly to the total for awkward prices (3 x 33.33, 7 x 12.99 with 5 %)", () => {
    const { lines } = expectAddsUp([
      { quantity: "3", unitPrice: "33.33", vatRate: "21" },
      { quantity: "7", unitPrice: "12.99", discountPct: "5", vatRate: "21" },
    ]);
    // Naive "unit price with VAT x quantity" would not add up: 40.33 x 3 = 120.99 and
    // 15.72 x 7 x 0.95 = 104.54, sum 225.53, while the document total is 225.51.
    expect(unitPriceWithVat("33.33", "21")).toBe("40.33");
    expect(sum(lines).toFixed(2)).toBe("225.51");
  });

  it("moves the rounding cents when the per-line rounding drifts (many small lines)", () => {
    // 0.05 net at 21 % is 0.0605 gross: each line rounds to 0.06, 30 lines = 1.80, but the
    // document is round(1.50 x 1.21) = 1.82 (net 1.50 + VAT 0.32 (0.315 half-up)).
    const items = Array.from({ length: 30 }, () => ({
      quantity: "1",
      unitPrice: "0.05",
      vatRate: "21",
    }));
    const { lines, totals } = expectAddsUp(items);
    expect(totals.total).toBe("1.82");
    expect(lines.filter((line) => line === "0.07")).toHaveLength(2);
  });

  it("works with several rates and discounts", () => {
    expectAddsUp([
      { quantity: "1.5", unitPrice: "1234.57", discountPct: "7.5", vatRate: "10.5" },
      { quantity: "3", unitPrice: "33.33", vatRate: "21" },
      { quantity: "0.333", unitPrice: "99.99", vatRate: "27" },
      { quantity: "12", unitPrice: "8450", discountPct: "3", vatRate: "21" },
      { quantity: "2", unitPrice: "10", vatRate: "0" },
    ]);
  });

  it("keeps the order of the items", () => {
    const lines = vatIncludedLineTotals([
      { quantity: "1", unitPrice: "100", vatRate: "21" },
      { quantity: "1", unitPrice: "100", vatRate: "10.5" },
    ]);
    expect(lines).toEqual(["121.00", "110.50"]);
  });
});
