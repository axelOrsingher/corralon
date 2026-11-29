import { describe, expect, it } from "vitest";

import { firstValue, ID_TEXT, ID_TEXT_SOURCE, parseRouteId } from "./params";

describe("parseRouteId", () => {
  it("accepts positive integers of up to 9 digits", () => {
    expect(parseRouteId("1")).toBe(1);
    expect(parseRouteId("999999999")).toBe(999_999_999);
  });

  it("rejects anything else", () => {
    for (const text of ["", "0", "01", "-1", "1.5", "abc", "1000000000", " 1"]) {
      expect(parseRouteId(text), text).toBeNull();
    }
  });

  it("exposes the same rule for composing patterns", () => {
    expect(new RegExp(`^list:${ID_TEXT_SOURCE}$`).test("list:12")).toBe(true);
    expect(new RegExp(`^list:${ID_TEXT_SOURCE}$`).test("list:012")).toBe(false);
    expect(ID_TEXT.test("12")).toBe(true);
  });
});

describe("firstValue", () => {
  it("returns the first value, or an empty string", () => {
    expect(firstValue("a")).toBe("a");
    expect(firstValue(["b", "c"])).toBe("b");
    expect(firstValue([])).toBe("");
    expect(firstValue(undefined)).toBe("");
  });
});
