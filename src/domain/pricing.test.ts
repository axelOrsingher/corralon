import { describe, expect, it } from "vitest";

import { DomainError } from "./errors";
import {
  applyPercentage,
  marginPrice,
  parseAmount,
  parseBulkPercentage,
  percentageChange,
  planCostChange,
  planPriceChange,
  type PricingList,
} from "./pricing";

const LISTS: readonly PricingList[] = [
  { id: 1, type: "margin", defaultMargin: "35.00" },
  { id: 2, type: "margin", defaultMargin: "45.00" },
  { id: 3, type: "fixed", defaultMargin: null },
];

function codeOf(run: () => unknown): string | null {
  try {
    run();
    return null;
  } catch (error) {
    return error instanceof DomainError ? error.code : `not a DomainError: ${String(error)}`;
  }
}

describe("marginPrice", () => {
  it("is cost x (1 + margin %), rounded half-up to 2 decimals", () => {
    expect(marginPrice("8300.00", "35.00")).toBe("11205.00");
    expect(marginPrice("0.33", "45.00")).toBe("0.48"); // 0.4785
    expect(marginPrice("1.30", "25.00")).toBe("1.63"); // 1.625
    expect(marginPrice("100.00", "0")).toBe("100.00");
  });
});

describe("applyPercentage", () => {
  it("raises and lowers with decimal arithmetic", () => {
    expect(applyPercentage("100.00", "7.5")).toBe("107.50");
    expect(applyPercentage("100.00", "-7.5")).toBe("92.50");
    expect(applyPercentage("1.10", "2.25")).toBe("1.12"); // 1.12475
    expect(applyPercentage("0.10", "5")).toBe("0.11"); // 0.105 rounds half-up
    expect(applyPercentage("0.01", "10")).toBe("0.01"); // too small to move
  });
});

describe("parseAmount", () => {
  it("returns the canonical 2-decimal string", () => {
    expect(parseAmount("1234.5")).toBe("1234.50");
    expect(parseAmount("0")).toBe("0.00");
  });

  it("rejects negatives, more than 2 decimals and values out of the column range", () => {
    expect(codeOf(() => parseAmount("-0.01"))).toBe("invalid_amount");
    expect(codeOf(() => parseAmount("10.555"))).toBe("invalid_amount");
    expect(codeOf(() => parseAmount("1000000000000"))).toBe("invalid_amount");
    expect(codeOf(() => parseAmount("abc"))).toBe("invalid_number");
  });
});

describe("parseBulkPercentage", () => {
  it("accepts positive and negative percentages with up to 2 decimals", () => {
    expect(parseBulkPercentage("7.50")).toBe("7.5");
    expect(parseBulkPercentage("-3")).toBe("-3");
    expect(parseBulkPercentage("0.01")).toBe("0.01");
    expect(parseBulkPercentage("-99.99")).toBe("-99.99");
    expect(parseBulkPercentage("1000")).toBe("1000");
  });

  it("rejects zero, -100 or less, more than the maximum and more than 2 decimals", () => {
    for (const value of ["0", "0.00", "-100", "-150", "1000.01", "1.234"]) {
      expect(codeOf(() => parseBulkPercentage(value)), value).toBe("invalid_percentage");
    }
  });
});

describe("planCostChange", () => {
  it("changes the cost and every margin list, and leaves fixed lists alone", () => {
    const changes = planCostChange({
      oldCost: "100.00",
      newCost: "110.00",
      currentPrices: new Map([
        [1, "135.00"],
        [2, "145.00"],
        [3, "999.00"],
      ]),
      lists: LISTS,
    });
    expect(changes).toEqual([
      { priceListId: null, oldPrice: "100.00", newPrice: "110.00" },
      { priceListId: 1, oldPrice: "135.00", newPrice: "148.50" },
      { priceListId: 2, oldPrice: "145.00", newPrice: "159.50" },
    ]);
  });

  it("uses null as the old value for a new article", () => {
    const changes = planCostChange({
      oldCost: null,
      newCost: "200",
      currentPrices: new Map(),
      lists: LISTS,
    });
    expect(changes).toEqual([
      { priceListId: null, oldPrice: null, newPrice: "200.00" },
      { priceListId: 1, oldPrice: null, newPrice: "270.00" },
      { priceListId: 2, oldPrice: null, newPrice: "290.00" },
    ]);
  });

  it("plans nothing when the cost and the margin prices are already right", () => {
    expect(
      planCostChange({
        oldCost: "100.00",
        newCost: "100",
        currentPrices: new Map([
          [1, "135.00"],
          [2, "145.00"],
        ]),
        lists: LISTS,
      }),
    ).toEqual([]);
  });

  it("brings a margin list that is missing or out of line back to cost x margin", () => {
    const changes = planCostChange({
      oldCost: "100.00",
      newCost: "100.00",
      currentPrices: new Map([[1, "140.00"]]),
      lists: LISTS,
    });
    expect(changes).toEqual([
      { priceListId: 1, oldPrice: "140.00", newPrice: "135.00" },
      { priceListId: 2, oldPrice: null, newPrice: "145.00" },
    ]);
  });

  it("skips a margin list without a margin", () => {
    expect(
      planCostChange({
        oldCost: "1.00",
        newCost: "2.00",
        currentPrices: new Map(),
        lists: [{ id: 9, type: "margin", defaultMargin: null }],
      }),
    ).toEqual([{ priceListId: null, oldPrice: "1.00", newPrice: "2.00" }]);
  });

  it("rejects an invalid cost", () => {
    expect(
      codeOf(() =>
        planCostChange({ oldCost: "1.00", newCost: "-1", currentPrices: new Map(), lists: LISTS }),
      ),
    ).toBe("invalid_amount");
  });
});

describe("planPriceChange", () => {
  it("returns the change, or null when the price stays the same", () => {
    expect(planPriceChange(3, "10.00", "12.5")).toEqual({
      priceListId: 3,
      oldPrice: "10.00",
      newPrice: "12.50",
    });
    expect(planPriceChange(3, null, "12.5")).toEqual({
      priceListId: 3,
      oldPrice: null,
      newPrice: "12.50",
    });
    expect(planPriceChange(3, "12.50", "12.5")).toBeNull();
  });
});

describe("percentageChange", () => {
  it("is the variation in percent, or null without a previous value", () => {
    expect(percentageChange("100.00", "107.50")).toBe("7.50");
    expect(percentageChange("200.00", "150.00")).toBe("-25.00");
    expect(percentageChange("3.00", "4.00")).toBe("33.33");
    expect(percentageChange(null, "10.00")).toBeNull();
    expect(percentageChange("0.00", "10.00")).toBeNull();
  });
});
