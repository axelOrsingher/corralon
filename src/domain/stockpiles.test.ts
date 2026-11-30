import { describe, expect, it } from "vitest";

import { DomainError } from "./errors";
import { toDecimal } from "./money";
import {
  allocateStockpileSources,
  assertWithinPending,
  normalizeStockpileDeliveryLines,
  stockpileCreditableLines,
} from "./stockpiles";

describe("normalizeStockpileDeliveryLines", () => {
  it("sums an article given twice and skips empty or zero lines", () => {
    const lines = normalizeStockpileDeliveryLines([
      { articleId: 1, quantity: "2.5" },
      { articleId: 2, quantity: "" },
      { articleId: 1, quantity: "1" },
      { articleId: 3, quantity: "0" },
    ]);
    expect([...lines].map(([id, q]) => [id, q.toFixed()])).toEqual([[1, "3.5"]]);
  });

  it("rejects nothing to deliver, negatives and more than 3 decimals", () => {
    expect(() => normalizeStockpileDeliveryLines([{ articleId: 1, quantity: "0" }])).toThrow(DomainError);
    expect(() => normalizeStockpileDeliveryLines([{ articleId: 1, quantity: "-1" }])).toThrow("invalid_quantity");
    expect(() => normalizeStockpileDeliveryLines([{ articleId: 1, quantity: "1.0001" }])).toThrow("invalid_quantity");
    expect(() => normalizeStockpileDeliveryLines([{ articleId: 1, quantity: "abc" }])).toThrow("invalid_quantity");
  });
});

describe("assertWithinPending", () => {
  it("names the article and what is left", () => {
    const requested = new Map([[7, toDecimal("5")]]);
    try {
      assertWithinPending(requested, new Map([[7, "4.5"]]), () => "CEM001");
      throw new Error("should throw");
    } catch (error) {
      expect(error).toMatchObject({ code: "stockpile_delivery_exceeds_pending", params: { code: "CEM001", pending: "4,5" } });
    }
    expect(() => assertWithinPending(requested, new Map([[7, "5"]]), () => "x")).not.toThrow();
    expect(() => assertWithinPending(requested, new Map(), () => "x")).toThrow("stockpile_delivery_exceeds_pending");
  });
});

describe("allocateStockpileSources (screen and credit rule)", () => {
  it("allocates deliveries oldest first: opening, then invoices by date and id", () => {
    const result = allocateStockpileSources(
      [
        { documentId: 20, date: "2026-11-10", articleId: 1, quantity: "8" },
        { documentId: 10, date: "2026-11-01", articleId: 1, quantity: "10" },
        { documentId: null, date: "2026-11-01", articleId: 1, quantity: "5" },
        { documentId: 10, date: "2026-11-01", articleId: 2, quantity: "3" },
      ],
      new Map([[1, "9"]]),
    );
    expect(result.map((line) => [line.documentId, line.articleId, line.delivered, line.pending])).toEqual([
      [null, 1, "5.000", "0.000"],
      [10, 1, "4.000", "6.000"],
      [10, 2, "0.000", "3.000"],
      [20, 1, "0.000", "8.000"],
    ]);
  });

  it("the opening balance is consumed first even when it was loaded after the invoices", () => {
    const result = allocateStockpileSources(
      [
        { documentId: 10, date: "2026-11-01", articleId: 1, quantity: "10" },
        { documentId: null, date: "2026-11-20", articleId: 1, quantity: "4" },
      ],
      new Map([[1, "6"]]),
    );
    expect(result.map((line) => [line.documentId, line.delivered, line.pending])).toEqual([
      [null, "4.000", "0.000"],
      [10, "2.000", "8.000"],
    ]);
  });

  it("folds a negative source (opening adjusted down) into what was delivered", () => {
    const result = allocateStockpileSources(
      [
        { documentId: null, date: "2026-11-01", articleId: 1, quantity: "-2" },
        { documentId: 10, date: "2026-11-02", articleId: 1, quantity: "10" },
      ],
      new Map([[1, "3"]]),
    );
    expect(result).toEqual([
      { documentId: 10, date: "2026-11-02", articleId: 1, quantity: "10.000", delivered: "5.000", pending: "5.000" },
    ]);
  });
});

describe("stockpileCreditableLines", () => {
  it("caps each line to the invoice's allocated pending, in line order for an article on two lines", () => {
    const result = stockpileCreditableLines(
      [
        { itemId: 1, articleId: 7, creditable: "10", reserved: "0" },
        { itemId: 2, articleId: 8, creditable: "4", reserved: "0" },
        { itemId: 3, articleId: 7, creditable: "5", reserved: "0" },
      ],
      new Map([
        [7, "12"],
        [8, "4"],
      ]),
      new Map([
        [7, "30"],
        [8, "4"],
      ]),
    );
    expect(result.map((line) => [line.itemId, line.creditableNow, line.alreadyWithdrawn, line.reasonKey])).toEqual([
      [1, "10.000", "0.000", "creditable"],
      [2, "4.000", "0.000", "creditable"],
      [3, "2.000", "3.000", "partly_withdrawn"],
    ]);
  });

  it("never more than the pool; says why a line cannot be credited", () => {
    const result = stockpileCreditableLines(
      [
        { itemId: 1, articleId: 7, creditable: "10", reserved: "0" },
        { itemId: 2, articleId: 8, creditable: "0", reserved: "3" },
        { itemId: 3, articleId: 9, creditable: "0", reserved: "0" },
        { itemId: 4, articleId: 10, creditable: "2", reserved: "1" },
      ],
      new Map([
        [7, "10"],
        [10, "0"],
      ]),
      new Map([
        [7, "6"],
        [10, "5"],
      ]),
    );
    expect(result).toEqual([
      { itemId: 1, creditableNow: "6.000", alreadyWithdrawn: "4.000", reservedByPendingNotes: "0.000", reasonKey: "partly_withdrawn" },
      { itemId: 2, creditableNow: "0.000", alreadyWithdrawn: "0.000", reservedByPendingNotes: "3.000", reasonKey: "reserved" },
      { itemId: 3, creditableNow: "0.000", alreadyWithdrawn: "0.000", reservedByPendingNotes: "0.000", reasonKey: "credited" },
      { itemId: 4, creditableNow: "0.000", alreadyWithdrawn: "2.000", reservedByPendingNotes: "1.000", reasonKey: "withdrawn" },
    ]);
  });
});
