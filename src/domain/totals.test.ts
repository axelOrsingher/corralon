import { describe, expect, it } from "vitest";

import { DomainError } from "./errors";
import { multiply } from "./money";
import {
  calculateDocumentTotals,
  calculateItemTotals,
  normalizeVatRate,
  roundUnitPrice,
  unitPriceWithVat,
} from "./totals";

function errorCode(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (error) {
    return error instanceof DomainError ? error.code : `not a DomainError: ${String(error)}`;
  }
  return undefined;
}

describe("calculateItemTotals", () => {
  it("calculates subtotal, VAT and total at 21 %", () => {
    expect(calculateItemTotals({ quantity: "3", unitPrice: "100.00", vatRate: "21" })).toEqual({
      vatRate: "21",
      subtotal: "300.00",
      vatAmount: "63.00",
      total: "363.00",
    });
  });

  it("calculates VAT at 10.5 %", () => {
    expect(calculateItemTotals({ quantity: "1", unitPrice: "100.10", vatRate: "10.5" })).toEqual({
      vatRate: "10.5",
      subtotal: "100.10",
      vatAmount: "10.51", // 10.5105
      total: "110.61",
    });
  });

  it("supports 0 % and 27 %", () => {
    expect(calculateItemTotals({ quantity: "2", unitPrice: "50", vatRate: "0" })).toMatchObject({
      subtotal: "100.00",
      vatAmount: "0.00",
      total: "100.00",
    });
    expect(calculateItemTotals({ quantity: "1", unitPrice: "100", vatRate: "27" })).toMatchObject({
      subtotal: "100.00",
      vatAmount: "27.00",
      total: "127.00",
    });
  });

  it("rounds the subtotal half-up to 2 decimals", () => {
    // 0.5 x 2.01 = 1.005
    expect(calculateItemTotals({ quantity: "0.5", unitPrice: "2.01", vatRate: "21" }).subtotal).toBe(
      "1.01",
    );
    // 1.5 x 0.03 = 0.045
    expect(calculateItemTotals({ quantity: "1.5", unitPrice: "0.03", vatRate: "21" }).subtotal).toBe(
      "0.05",
    );
    // 0.333 x 10 = 3.33
    expect(calculateItemTotals({ quantity: "0.333", unitPrice: "10", vatRate: "21" }).subtotal).toBe(
      "3.33",
    );
    // 0.001 x 4.99 = 0.00499
    expect(calculateItemTotals({ quantity: "0.001", unitPrice: "4.99", vatRate: "21" }).subtotal).toBe(
      "0.00",
    );
  });

  it("rounds VAT half-up to 2 decimals", () => {
    // 0.50 x 21 % = 0.105
    expect(calculateItemTotals({ quantity: "1", unitPrice: "0.50", vatRate: "21" }).vatAmount).toBe(
      "0.11",
    );
    // 1.00 x 10.5 % = 0.105
    expect(calculateItemTotals({ quantity: "1", unitPrice: "1.00", vatRate: "10.5" }).vatAmount).toBe(
      "0.11",
    );
    // 0.10 x 10.5 % = 0.0105
    expect(calculateItemTotals({ quantity: "1", unitPrice: "0.10", vatRate: "10.5" }).vatAmount).toBe(
      "0.01",
    );
  });

  it("applies the per-item discount before rounding", () => {
    // 10 x 1234.56 = 12345.60; less 12.5 % = 10802.40; VAT 21 % = 2268.504
    expect(
      calculateItemTotals({
        quantity: "10",
        unitPrice: "1234.56",
        discountPct: "12.5",
        vatRate: "21",
      }),
    ).toEqual({ vatRate: "21", subtotal: "10802.40", vatAmount: "2268.50", total: "13070.90" });

    // 3 x 33.33 = 99.99; less 15 % = 84.9915
    expect(
      calculateItemTotals({ quantity: "3", unitPrice: "33.33", discountPct: "15", vatRate: "21" })
        .subtotal,
    ).toBe("84.99");

    // 1 x 0.10 less 50 % = 0.05; 1 x 0.01 less 50 % = 0.005
    expect(
      calculateItemTotals({ quantity: "1", unitPrice: "0.01", discountPct: "50", vatRate: "21" })
        .subtotal,
    ).toBe("0.01");
  });

  it("handles 0 % and 100 % discounts", () => {
    const base = { quantity: "2", unitPrice: "10", vatRate: "21" };
    expect(calculateItemTotals({ ...base, discountPct: "0" }).subtotal).toBe("20.00");
    expect(calculateItemTotals({ ...base, discountPct: "100" })).toMatchObject({
      subtotal: "0.00",
      vatAmount: "0.00",
      total: "0.00",
    });
  });

  it("accepts rates and amounts as they come from numeric columns", () => {
    expect(
      calculateItemTotals({
        quantity: "2.000",
        unitPrice: "100.00",
        discountPct: "0.00",
        vatRate: "10.50",
      }),
    ).toEqual({ vatRate: "10.5", subtotal: "200.00", vatAmount: "21.00", total: "221.00" });
  });

  it("rejects invalid input", () => {
    const base = { quantity: "1", unitPrice: "10", vatRate: "21" };
    expect(errorCode(() => calculateItemTotals({ ...base, quantity: "0" }))).toBe("invalid_quantity");
    expect(errorCode(() => calculateItemTotals({ ...base, quantity: "-1" }))).toBe(
      "invalid_quantity",
    );
    expect(errorCode(() => calculateItemTotals({ ...base, unitPrice: "-0.01" }))).toBe(
      "invalid_unit_price",
    );
    expect(errorCode(() => calculateItemTotals({ ...base, discountPct: "-1" }))).toBe(
      "invalid_discount",
    );
    expect(errorCode(() => calculateItemTotals({ ...base, discountPct: "100.01" }))).toBe(
      "invalid_discount",
    );
    expect(errorCode(() => calculateItemTotals({ ...base, vatRate: "19" }))).toBe(
      "unsupported_vat_rate",
    );
    expect(errorCode(() => calculateItemTotals({ ...base, unitPrice: "10,50" }))).toBe(
      "invalid_number",
    );
  });

  it("rejects more decimals than the columns store instead of rounding them away", () => {
    const base = { quantity: "1", unitPrice: "10", vatRate: "21" };
    // quantity: numeric(14,3)
    expect(errorCode(() => calculateItemTotals({ ...base, quantity: "1.0005" }))).toBe(
      "invalid_quantity",
    );
    expect(errorCode(() => calculateItemTotals({ ...base, quantity: "0.0001" }))).toBe(
      "invalid_quantity",
    );
    // unit_price: numeric(14,2)
    expect(errorCode(() => calculateItemTotals({ ...base, unitPrice: "10.005" }))).toBe(
      "invalid_unit_price",
    );
    expect(errorCode(() => calculateItemTotals({ ...base, unitPrice: "0.001" }))).toBe(
      "invalid_unit_price",
    );
    // discount_pct: numeric(6,2)
    expect(errorCode(() => calculateItemTotals({ ...base, discountPct: "12.345" }))).toBe(
      "invalid_discount",
    );
  });

  it("accepts the full precision of the columns, and trailing zeros beyond it", () => {
    expect(
      calculateItemTotals({
        quantity: "1.125",
        unitPrice: "10.55",
        discountPct: "33.33",
        vatRate: "21",
      }).subtotal,
    ).toBe("7.91"); // 11.86875 x 0.6667 = 7.9128...
    expect(
      calculateItemTotals({
        quantity: "1.1250",
        unitPrice: "10.550",
        discountPct: "0.000",
        vatRate: "21",
      }).subtotal,
    ).toBe("11.87"); // 11.86875
  });
});

describe("roundUnitPrice", () => {
  it("rounds a computed price half-up to 2 decimals", () => {
    // cost 1234.57 with a 35.5 % margin = 1672.84235
    expect(roundUnitPrice(multiply("1234.57", "1.355"))).toBe("1672.84");
    expect(roundUnitPrice("0.005")).toBe("0.01");
    expect(roundUnitPrice("10.004999")).toBe("10.00");
    expect(roundUnitPrice("100")).toBe("100.00");
    expect(roundUnitPrice("0")).toBe("0.00");
  });

  it("makes a computed price usable as a unit price", () => {
    const computed = multiply("33.33", "1.175"); // 39.16275
    expect(
      errorCode(() =>
        calculateItemTotals({ quantity: "1", unitPrice: computed, vatRate: "21" }),
      ),
    ).toBe("invalid_unit_price");
    expect(
      calculateItemTotals({ quantity: "3", unitPrice: roundUnitPrice(computed), vatRate: "21" })
        .subtotal,
    ).toBe("117.48"); // 3 x 39.16
  });

  it("rejects negative prices and invalid numbers", () => {
    expect(errorCode(() => roundUnitPrice("-0.01"))).toBe("invalid_unit_price");
    expect(errorCode(() => roundUnitPrice("abc"))).toBe("invalid_number");
  });
});

describe("calculateDocumentTotals", () => {
  it("rejects a document without items", () => {
    expect(errorCode(() => calculateDocumentTotals([]))).toBe("document_without_items");
  });

  it("totals a single-rate document", () => {
    const totals = calculateDocumentTotals([
      { quantity: "10", unitPrice: "8500.00", vatRate: "21" }, // 85000.00
      { quantity: "2.5", unitPrice: "1200.40", vatRate: "21" }, // 3001.00
    ]);
    expect(totals.netAmount).toBe("88001.00");
    expect(totals.vatAmount).toBe("18480.21");
    expect(totals.total).toBe("106481.21");
    expect(totals.vatBreakdown).toEqual([
      { vatRate: "21", netAmount: "88001.00", vatAmount: "18480.21" },
    ]);
  });

  it("breaks VAT down by rate in a mixed-rate document", () => {
    const totals = calculateDocumentTotals([
      { quantity: "2", unitPrice: "1000.00", vatRate: "21" }, // 2000.00
      { quantity: "3.5", unitPrice: "199.99", vatRate: "10.5" }, // 699.965 -> 699.97
      { quantity: "1", unitPrice: "50", discountPct: "10", vatRate: "21" }, // 45.00
      { quantity: "1", unitPrice: "100", vatRate: "0" }, // 100.00
    ]);

    expect(totals.items.map((item) => item.subtotal)).toEqual([
      "2000.00",
      "699.97",
      "45.00",
      "100.00",
    ]);
    expect(totals.vatBreakdown).toEqual([
      { vatRate: "0", netAmount: "100.00", vatAmount: "0.00" },
      { vatRate: "10.5", netAmount: "699.97", vatAmount: "73.50" }, // 73.49685
      { vatRate: "21", netAmount: "2045.00", vatAmount: "429.45" },
    ]);
    expect(totals.netAmount).toBe("2844.97");
    expect(totals.vatAmount).toBe("502.95");
    expect(totals.total).toBe("3347.92");
  });

  it("calculates VAT over the base of each rate, not as the sum of item VATs", () => {
    const item = { quantity: "1", unitPrice: "0.50", vatRate: "21" };
    const totals = calculateDocumentTotals([item, item, item]);

    // Each item alone: 0.105 -> 0.11. Over the base: 1.50 x 21 % = 0.315 -> 0.32.
    expect(totals.items.map((line) => line.vatAmount)).toEqual(["0.11", "0.11", "0.11"]);
    expect(totals.vatBreakdown).toEqual([{ vatRate: "21", netAmount: "1.50", vatAmount: "0.32" }]);
    expect(totals.vatAmount).toBe("0.32");
    expect(totals.total).toBe("1.82");
  });

  it("keeps net + VAT = total and breakdown sums = document amounts", () => {
    const totals = calculateDocumentTotals([
      { quantity: "7", unitPrice: "0.07", vatRate: "21" },
      { quantity: "0.333", unitPrice: "999.99", discountPct: "3.33", vatRate: "10.5" },
      { quantity: "12", unitPrice: "45.45", vatRate: "27" },
      { quantity: "1.005", unitPrice: "1.05", vatRate: "21" },
    ]);
    const cents = (value: string) => BigInt(value.replace(".", ""));
    const net = totals.vatBreakdown.reduce((acc, line) => acc + cents(line.netAmount), BigInt(0));
    const vat = totals.vatBreakdown.reduce((acc, line) => acc + cents(line.vatAmount), BigInt(0));

    expect(net).toBe(cents(totals.netAmount));
    expect(vat).toBe(cents(totals.vatAmount));
    expect(cents(totals.netAmount) + cents(totals.vatAmount)).toBe(cents(totals.total));
    expect(totals.items.reduce((acc, item) => acc + cents(item.subtotal), BigInt(0))).toBe(net);
  });

  it("propagates item errors", () => {
    expect(
      errorCode(() =>
        calculateDocumentTotals([
          { quantity: "1", unitPrice: "10", vatRate: "21" },
          { quantity: "1", unitPrice: "10", vatRate: "5" },
        ]),
      ),
    ).toBe("unsupported_vat_rate");
  });
});

describe("normalizeVatRate", () => {
  it("returns the canonical rate", () => {
    expect(normalizeVatRate("21.00")).toBe("21");
    expect(normalizeVatRate("10.50")).toBe("10.5");
    expect(normalizeVatRate("0.00")).toBe("0");
    expect(normalizeVatRate("27")).toBe("27");
  });

  it("rejects unsupported rates", () => {
    expect(errorCode(() => normalizeVatRate("5"))).toBe("unsupported_vat_rate");
    expect(errorCode(() => normalizeVatRate("-21"))).toBe("unsupported_vat_rate");
  });

  it("reports the rejected rate with a decimal comma, for the es-AR message", () => {
    const rateParam = (rate: string) => {
      try {
        normalizeVatRate(rate);
      } catch (error) {
        return (error as DomainError).params.rate;
      }
      return undefined;
    };
    expect(rateParam("10.55")).toBe("10,55");
    expect(rateParam("19")).toBe("19");
    expect(rateParam("2.50")).toBe("2,5");
    expect(rateParam("0.0000001")).toBe("0,0000001"); // never exponent notation
  });
});

describe("unitPriceWithVat", () => {
  it("adds VAT and rounds to 2 decimals", () => {
    expect(unitPriceWithVat("100", "21")).toBe("121.00");
    expect(unitPriceWithVat("100", "10.5")).toBe("110.50");
    expect(unitPriceWithVat("199.99", "10.5")).toBe("220.99"); // 220.98895
    expect(unitPriceWithVat("0.50", "21")).toBe("0.61"); // 0.605
    expect(unitPriceWithVat("100", "0")).toBe("100.00");
    expect(unitPriceWithVat("100", "27.00")).toBe("127.00");
  });

  it("rejects negative prices, prices with more than 2 decimals and unsupported rates", () => {
    expect(errorCode(() => unitPriceWithVat("-1", "21"))).toBe("invalid_unit_price");
    expect(errorCode(() => unitPriceWithVat("1.005", "21"))).toBe("invalid_unit_price");
    expect(errorCode(() => unitPriceWithVat("1", "22"))).toBe("unsupported_vat_rate");
  });
});
