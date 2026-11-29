import { describe, expect, it } from "vitest";

import {
  escapeLike,
  isValidEmail,
  numericQuery,
  numericTerm,
  optionalText,
  searchTerms,
} from "./search";

describe("searchTerms", () => {
  it("lowercases, strips accents and splits on whitespace", () => {
    expect(searchTerms("  Pérez   CONSTRUCCIÓN ñandú ")).toEqual(["perez", "construccion", "nandu"]);
  });

  it("returns no terms for an empty query", () => {
    expect(searchTerms("   ")).toEqual([]);
  });

  it("keeps at most eight words", () => {
    expect(searchTerms("a b c d e f g h i j")).toHaveLength(8);
  });
});

describe("escapeLike", () => {
  it("escapes LIKE wildcards and the escape character", () => {
    expect(escapeLike("50%_a\\b")).toBe("50\\%\\_a\\\\b");
  });
});

describe("numericTerm", () => {
  it("keeps the digits of documents and phones typed with separators", () => {
    expect(numericTerm("20-12345678-6")).toBe("20123456786");
    expect(numericTerm("30.123.456")).toBe("30123456");
    expect(numericTerm("(0249)")).toBe("0249");
    expect(numericTerm("+54")).toBe("54");
  });

  it("is null for words with letters or without digits", () => {
    expect(numericTerm("a123")).toBeNull();
    expect(numericTerm("--")).toBeNull();
  });
});

describe("numericQuery", () => {
  it("joins the digits of a query that is only a number, spaces included", () => {
    expect(numericQuery("+54 249 412-3456")).toBe("542494123456");
    expect(numericQuery(" (0249) 412 3456 ")).toBe("02494123456");
  });

  it("is null when the query has letters or no digits", () => {
    expect(numericQuery("perez 4123")).toBeNull();
    expect(numericQuery(" - ")).toBeNull();
  });
});

describe("optionalText", () => {
  it("trims and turns empty values into null", () => {
    expect(optionalText("  hola ")).toBe("hola");
    expect(optionalText("   ")).toBeNull();
    expect(optionalText(null)).toBeNull();
    expect(optionalText(undefined)).toBeNull();
  });
});

describe("isValidEmail", () => {
  it("accepts a plain address and rejects malformed ones", () => {
    expect(isValidEmail("ventas@corralon.com.ar")).toBe(true);
    expect(isValidEmail("ventas@corralon")).toBe(false);
    expect(isValidEmail("ventas corralon@x.com")).toBe(false);
    expect(isValidEmail(`${"a".repeat(250)}@x.com`)).toBe(false);
  });
});
