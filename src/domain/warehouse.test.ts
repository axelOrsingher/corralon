import { describe, expect, it } from "vitest";

import {
  allPendingTexts,
  buildDeliverySelection,
  canonicalQuantity,
  committedStock,
  deliveryQuantityState,
  findMoneyFields,
  kardexKind,
  matchesAllTerms,
  matchesPendingDelivery,
  quantityInputText,
} from "./warehouse";

describe("deliveryQuantityState", () => {
  it("reads comma and dot decimals against what is left", () => {
    expect(deliveryQuantityState("", "5")).toBe("empty");
    expect(deliveryQuantityState("0", "5")).toBe("empty");
    expect(deliveryQuantityState("2,5", "5")).toBe("ok");
    expect(deliveryQuantityState("2.5", "5")).toBe("ok");
    expect(deliveryQuantityState("5", "5.000")).toBe("ok");
    expect(deliveryQuantityState("5,001", "5")).toBe("exceeds");
    expect(deliveryQuantityState("abc", "5")).toBe("invalid");
    expect(deliveryQuantityState("-1", "5")).toBe("invalid");
    expect(deliveryQuantityState("1,2345", "5")).toBe("invalid");
  });
});

describe("quantity texts", () => {
  it("shows quantities with a comma and canonicalizes what was typed", () => {
    expect(quantityInputText("12.500")).toBe("12,5");
    expect(quantityInputText("3.000")).toBe("3");
    expect(canonicalQuantity(" 1,5 ")).toBe("1.5");
    expect(canonicalQuantity("1.000")).toBe("1000");
    expect(canonicalQuantity("x")).toBe("x");
  });

  it("fills every line with what is left", () => {
    expect(allPendingTexts([{ itemId: 1, remaining: "2.500" }, { itemId: 2, remaining: "10.000" }])).toEqual({
      1: "2,5",
      2: "10",
    });
  });
});

describe("buildDeliverySelection", () => {
  const lines = [
    { itemId: 10, remaining: "5.000" },
    { itemId: 11, remaining: "2.000" },
  ];

  it("keeps the lines with a quantity, canonicalized", () => {
    expect(buildDeliverySelection(lines, { 10: "2,5", 11: "" })).toEqual({
      ok: true,
      selection: [{ itemId: 10, quantity: "2.5" }],
    });
  });

  it("stops at the first invalid or exceeding line", () => {
    expect(buildDeliverySelection(lines, { 10: "6", 11: "1" })).toEqual({ ok: false, reason: "exceeds", itemId: 10 });
    expect(buildDeliverySelection(lines, { 10: "1", 11: "x" })).toEqual({ ok: false, reason: "invalid", itemId: 11 });
  });

  it("rejects an empty delivery", () => {
    expect(buildDeliverySelection(lines, {})).toEqual({ ok: false, reason: "nothing" });
    expect(buildDeliverySelection(lines, { 10: "0" })).toEqual({ ok: false, reason: "nothing" });
  });
});

describe("committedStock", () => {
  it("is stock minus what stockpiles owe, short when below zero", () => {
    expect(committedStock("300.000", "800.000")).toEqual({ available: "-500.000", short: true });
    expect(committedStock("10.000", "4.000")).toEqual({ available: "6.000", short: false });
    // Negative stock with nothing committed is not a stockpile shortage.
    expect(committedStock("-2.000", "0.000")).toEqual({ available: "-2.000", short: false });
    expect(committedStock("-2.000", "1.000")).toEqual({ available: "-3.000", short: true });
  });
});

describe("search", () => {
  it("matches every word, without case or accents", () => {
    expect(matchesAllTerms(["CEM001", "Cemento Loma Negra"], "cemento loma")).toBe(true);
    expect(matchesAllTerms(["ARE01", "Arena gruesa"], "árena")).toBe(true);
    expect(matchesAllTerms(["ARE01", "Arena gruesa"], "arena fina")).toBe(false);
    expect(matchesAllTerms(["X"], "")).toBe(true);
  });

  it("finds a pending invoice by customer or number", () => {
    const row = { customerName: "Constructora Núñez SRL", pointOfSale: 3, number: 12 };
    expect(matchesPendingDelivery(row, "nunez")).toBe(true);
    expect(matchesPendingDelivery(row, "12")).toBe(true);
    expect(matchesPendingDelivery(row, "00000012")).toBe(true);
    expect(matchesPendingDelivery(row, "0003-00000012")).toBe(true);
    expect(matchesPendingDelivery(row, "3-12")).toBe(true);
    expect(matchesPendingDelivery(row, "4-12")).toBe(false);
    expect(matchesPendingDelivery(row, "13")).toBe(false);
    expect(matchesPendingDelivery(row, "nunez 12")).toBe(true);
    expect(matchesPendingDelivery({ ...row, number: null }, "12")).toBe(false);
  });
});

describe("kardexKind", () => {
  it("tells a voided delivery note's reversal from the delivery", () => {
    expect(kardexKind("delivery_note", "-3.000")).toBe("delivery_note");
    expect(kardexKind("delivery_note", "3.000")).toBe("delivery_note_reversal");
    expect(kardexKind("return", "3.000")).toBe("return");
    expect(kardexKind("opening", "100.000")).toBe("opening");
  });
});

describe("findMoneyFields", () => {
  it("finds money keys at any depth and ignores quantities", () => {
    expect(
      findMoneyFields({
        rows: [{ quantity: "1", stockAfter: "2", unitPrice: "10.00" }],
        count: 1,
        nested: { totals: { total: "5" } },
        at: new Date(),
      }),
    ).toEqual(["rows.0.unitPrice", "nested.totals", "nested.totals.total"]);
    expect(findMoneyFields({ items: [{ code: "A", quantity: "1" }], label: "Remito" })).toEqual([]);
    expect(findMoneyFields({ balance: "1", valuation: null, costPrice: 1, margin: 2, amountDue: 3 })).toHaveLength(5);
  });

  it("also finds Spanish money keys and credit limits", () => {
    const keys = [
      "precio",
      "precioUnitario",
      "importe",
      "saldo",
      "costo",
      "total",
      "subtotal",
      "neto",
      "iva",
      "montoPendiente",
      "margen",
      "valuacion",
      "deuda",
      "creditLimit",
      "limiteCredito",
    ];
    expect(findMoneyFields(Object.fromEntries(keys.map((key) => [key, "1"])))).toEqual(keys);
    expect(findMoneyFields({ code: "A", description: "Cemento", quantity: "1", stockAfter: "2", unitCode: "u" })).toEqual([]);
  });
});
