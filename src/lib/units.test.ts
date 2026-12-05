import { describe, expect, it } from "vitest";

import { formatQuantityWithUnit, unitName } from "./units";

const nbsp = " ";

describe("formatQuantityWithUnit", () => {
  it("uses the singular only for exactly one", () => {
    expect(formatQuantityWithUnit("1.000", "bag")).toBe(`1${nbsp}bolsa`);
    expect(formatQuantityWithUnit("8", "bag")).toBe(`8${nbsp}bolsas`);
    expect(formatQuantityWithUnit("0.500", "bag")).toBe(`0,5${nbsp}bolsas`);
    expect(formatQuantityWithUnit("50", "bar")).toBe(`50${nbsp}barras`);
    expect(formatQuantityWithUnit("1", "u")).toBe(`1${nbsp}unidad`);
    expect(formatQuantityWithUnit("110", "u")).toBe(`110${nbsp}unidades`);
  });

  it("metric units do not change", () => {
    expect(formatQuantityWithUnit("2.5", "m3")).toBe(`2,5${nbsp}m³`);
    expect(formatQuantityWithUnit("1", "m2")).toBe(`1${nbsp}m²`);
    expect(formatQuantityWithUnit("1250", "kg")).toBe(`1.250${nbsp}kg`);
    expect(formatQuantityWithUnit("3", "l")).toBe(`3${nbsp}l`);
    expect(formatQuantityWithUnit("12", "m")).toBe(`12${nbsp}m`);
  });

  it("an unknown unit is shown as is", () => {
    expect(unitName("pallet", "3")).toBe("pallet");
    expect(formatQuantityWithUnit("-1", "bag")).toBe(`-1${nbsp}bolsa`);
  });
});
