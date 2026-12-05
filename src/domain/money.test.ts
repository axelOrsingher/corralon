import { Decimal } from "decimal.js";
import { describe, expect, it } from "vitest";

import { DomainError } from "./errors";
import {
  add,
  detectDecimalSeparator,
  formatDecimal,
  formatMoney,
  formatPercentage,
  formatQuantity,
  multiply,
  parseLocalizedDecimal,
  roundMoney,
  roundQuantity,
  subtract,
  sum,
  toDecimal,
  toMoneyString,
  toQuantityString,
  tryParseLocalizedDecimal,
  tryParsePercentage,
} from "./money";

function errorCode(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (error) {
    return error instanceof DomainError ? error.code : `not a DomainError: ${String(error)}`;
  }
  return undefined;
}

describe("toDecimal", () => {
  it("accepts canonical strings and Decimals", () => {
    expect(toDecimal("1234.56").toString()).toBe("1234.56");
    expect(toDecimal(" -0.5 ").toString()).toBe("-0.5");
    expect(toDecimal(new Decimal("10.5")).toString()).toBe("10.5");
  });

  it.each(["", "abc", "1,5", "1.2.3", "1e5", "Infinity", "NaN", "0x10", "1.", ".5", "--1"])(
    "rejects %j",
    (value) => {
      expect(errorCode(() => toDecimal(value))).toBe("invalid_number");
    },
  );

  it("rejects non-finite Decimals", () => {
    expect(errorCode(() => toDecimal(new Decimal(NaN)))).toBe("invalid_number");
    expect(errorCode(() => toDecimal(new Decimal(Infinity)))).toBe("invalid_number");
  });

  it("rejects JS numbers at runtime even if the types are bypassed", () => {
    expect(errorCode(() => toDecimal(1.5 as unknown as string))).toBe("invalid_number");
  });
});

describe("arithmetic", () => {
  it("adds without float errors", () => {
    expect(add("0.1", "0.2").toString()).toBe("0.3");
    expect(sum(["0.1", "0.2", "0.7"]).toString()).toBe("1");
    expect(sum([]).toString()).toBe("0");
  });

  it("subtracts and multiplies exactly", () => {
    expect(subtract("1", "0.9").toString()).toBe("0.1");
    expect(multiply("1.15", "100").toString()).toBe("115");
    expect(multiply("0.5", "2.01").toString()).toBe("1.005");
  });
});

describe("rounding", () => {
  it("rounds money half-up to 2 decimals", () => {
    expect(roundMoney("0.005").toString()).toBe("0.01");
    expect(roundMoney("0.004").toString()).toBe("0");
    expect(roundMoney("1.005").toString()).toBe("1.01"); // 1.005 as a float rounds to 1.00
    expect(roundMoney("2.675").toString()).toBe("2.68");
    expect(roundMoney("1.115").toString()).toBe("1.12");
    expect(roundMoney("1.125").toString()).toBe("1.13"); // half-up, not banker's rounding
    expect(roundMoney("0.0049999").toString()).toBe("0");
  });

  it("rounds negative halves away from zero", () => {
    expect(roundMoney("-0.005").toString()).toBe("-0.01");
    expect(roundMoney("-1.004").toString()).toBe("-1");
  });

  it("rounds quantities half-up to 3 decimals", () => {
    expect(roundQuantity("0.0005").toString()).toBe("0.001");
    expect(roundQuantity("1.2344").toString()).toBe("1.234");
    expect(roundQuantity("1.2345").toString()).toBe("1.235");
  });

  it("produces fixed-decimal strings for the database", () => {
    expect(toMoneyString("1234.5")).toBe("1234.50");
    expect(toMoneyString("0.005")).toBe("0.01");
    expect(toMoneyString("-0.001")).toBe("0.00");
    expect(toQuantityString("2")).toBe("2.000");
    expect(toQuantityString("0.3335")).toBe("0.334");
  });
});

describe("formatting (es-AR)", () => {
  it("formats money as $\u00a01.234,56", () => {
    expect(formatMoney("1234.56")).toBe("$\u00a01.234,56");
    expect(formatMoney("0")).toBe("$\u00a00,00");
    expect(formatMoney("5")).toBe("$\u00a05,00");
    expect(formatMoney("999.995")).toBe("$\u00a01.000,00");
    expect(formatMoney("1234567.891")).toBe("$\u00a01.234.567,89");
    expect(formatMoney(new Decimal("100000"))).toBe("$\u00a0100.000,00");
  });

  it("formats negative money with the sign before the symbol", () => {
    expect(formatMoney("-1234.5")).toBe("-$\u00a01.234,50");
    expect(formatMoney("-0.001")).toBe("$\u00a00,00");
  });

  it("formats quantities with up to 3 decimals and no trailing zeros", () => {
    expect(formatQuantity("1234.500")).toBe("1.234,5");
    expect(formatQuantity("2.000")).toBe("2");
    expect(formatQuantity("0.125")).toBe("0,125");
    expect(formatQuantity("1000")).toBe("1.000");
  });

  it("formats plain decimals", () => {
    expect(formatDecimal("10.5")).toBe("10,50");
    expect(formatDecimal("10.50", 2, { trimZeros: true })).toBe("10,5");
    expect(formatDecimal("1234.5678", 0)).toBe("1.235");
  });
});

describe("parseLocalizedDecimal", () => {
  it.each([
    ["1.234,56", "1234.56"],
    ["$ 1.234,56", "1234.56"],
    ["$1.234.567,8", "1234567.8"],
    ["1234,56", "1234.56"],
    ["0,5", "0.5"],
    ["1 234,56", "1234.56"],
    ["1 234,56", "1234.56"],
    ["  12,50  ", "12.5"],
    ["-12,5", "-12.5"],
    ["- $ 1.000,00", "-1000"],
    ["1500", "1500"],
    ["0", "0"],
  ])("parses es-AR input %j", (input, expected) => {
    expect(parseLocalizedDecimal(input).toString()).toBe(expected);
  });

  it.each([
    ["1.234", "1234"],
    ["1.234.567", "1234567"],
    ["12.500", "12500"],
  ])("reads dot groups of three digits as thousands: %j", (input, expected) => {
    expect(parseLocalizedDecimal(input).toString()).toBe(expected);
  });

  it.each([
    ["1234.56", "1234.56"],
    ["1.5", "1.5"],
    ["12.50", "12.5"],
    ["0.500", "0.5"],
    ["1234.567", "1234.567"],
    ["1,234.56", "1234.56"],
    ["1,234,567", "1234567"],
  ])("parses dot-decimal input %j", (input, expected) => {
    expect(parseLocalizedDecimal(input).toString()).toBe(expected);
  });

  it.each([
    ["$ -5", "-5"],
    ["-$5", "-5"],
    ["1.234,56 $", "1234.56"],
    ["1 234 567", "1234567"],
    ["1 234.5", "1234.5"],
    ["1 234,56", "1234.56"], // narrow no-break space, what Intl uses for some locales
  ])("accepts currency, sign and spaces at the edges or as thousands: %j", (input, expected) => {
    expect(parseLocalizedDecimal(input).toString()).toBe(expected);
  });

  it.each([
    "",
    "   ",
    "abc",
    "12a",
    "1,2,3",
    "1.23.4",
    "1.234,56,7",
    "1,23.4,5",
    "12,",
    ",5",
    "$",
    "1-2",
    "1e3",
    // Currency symbol, sign or spaces in the middle of the digits.
    "1$2",
    "12 34x",
    "12 34",
    "1 2",
    "1 2345",
    "1 234,5 6",
    "1 234 56",
    "1,5 0",
    "$ $ 5",
    "$5$",
    "--5",
    "5-",
    "1.234 567",
  ])("rejects %j", (input) => {
    expect(tryParseLocalizedDecimal(input)).toBeNull();
    expect(errorCode(() => parseLocalizedDecimal(input))).toBe("invalid_number");
    expect(tryParseLocalizedDecimal(input, { decimalSeparator: "," })).toBeNull();
    expect(tryParseLocalizedDecimal(input, { decimalSeparator: "." })).toBeNull();
  });
});

describe("parseLocalizedDecimal with an explicit decimal separator", () => {
  it.each([
    ["1.250", "1.25"], // the heuristic alone reads this as 1250
    ["12.500", "12.5"],
    ["1.234", "1.234"],
    ["0.500", "0.5"],
    ["1234.56", "1234.56"],
    ["1,234.56", "1234.56"],
    ["1,000", "1000"],
    ["1,234,567.891", "1234567.891"],
    ["$ 1,250.5", "1250.5"],
    ["-1.250", "-1.25"],
    ["1 250.5", "1250.5"],
    ["1500", "1500"],
  ])('"." as decimal: %j -> %s', (input, expected) => {
    expect(parseLocalizedDecimal(input, { decimalSeparator: "." }).toString()).toBe(expected);
  });

  it.each([
    ["1,000", "1"], // the US reading would be 1000
    ["1,250", "1.25"],
    ["1.250", "1250"],
    ["1.234,56", "1234.56"],
    ["1234,56", "1234.56"],
    ["1.234.567,891", "1234567.891"],
    ["$ 1.250,5", "1250.5"],
    ["-0,125", "-0.125"],
    ["1 250,5", "1250.5"],
    ["1500", "1500"],
  ])('"," as decimal: %j -> %s', (input, expected) => {
    expect(parseLocalizedDecimal(input, { decimalSeparator: "," }).toString()).toBe(expected);
  });

  it("rejects what is not valid for the given separator instead of guessing", () => {
    const withDot = { decimalSeparator: "." } as const;
    const withComma = { decimalSeparator: "," } as const;
    // The other character is only a thousands separator: groups of exactly three digits.
    expect(tryParseLocalizedDecimal("1,5", withDot)).toBeNull();
    expect(tryParseLocalizedDecimal("1.234,56", withDot)).toBeNull();
    expect(tryParseLocalizedDecimal("1,2345", withDot)).toBeNull();
    expect(tryParseLocalizedDecimal("0,250", withDot)).toBeNull();
    expect(tryParseLocalizedDecimal("1.5", withComma)).toBeNull();
    expect(tryParseLocalizedDecimal("1,234.56", withComma)).toBeNull();
    expect(tryParseLocalizedDecimal("1234.56", withComma)).toBeNull();
    expect(tryParseLocalizedDecimal("0.250", withComma)).toBeNull();
    // A single decimal separator.
    expect(tryParseLocalizedDecimal("1.2.3", withDot)).toBeNull();
    expect(tryParseLocalizedDecimal("1,2,3", withComma)).toBeNull();
    expect(errorCode(() => parseLocalizedDecimal("1,5", withDot))).toBe("invalid_number");
  });

  it("the same text gives different numbers per separator; the heuristic picks es-AR", () => {
    expect(parseLocalizedDecimal("1.250", { decimalSeparator: "." }).toString()).toBe("1.25");
    expect(parseLocalizedDecimal("1.250", { decimalSeparator: "," }).toString()).toBe("1250");
    expect(parseLocalizedDecimal("1.250").toString()).toBe("1250");
    expect(parseLocalizedDecimal("1,000", { decimalSeparator: "," }).toString()).toBe("1");
    expect(parseLocalizedDecimal("1,000", { decimalSeparator: "." }).toString()).toBe("1000");
    expect(parseLocalizedDecimal("1,000").toString()).toBe("1");
  });
});

describe("detectDecimalSeparator", () => {
  it("detects a comma-decimal column (es-AR)", () => {
    expect(detectDecimalSeparator(["1.250", "3,5", "12"])).toBe(",");
    expect(detectDecimalSeparator(["$ 1.234,56", "1.250"])).toBe(",");
    expect(detectDecimalSeparator(["1.234.567", "800"])).toBe(","); // repeated dot = thousands
    expect(detectDecimalSeparator(["0,250", "1,000"])).toBe(",");
    expect(detectDecimalSeparator(["1234,567"])).toBe(",");
  });

  it("detects a dot-decimal column", () => {
    expect(detectDecimalSeparator(["1.250", "0.5", "12"])).toBe(".");
    expect(detectDecimalSeparator(["1,234.56", "1,000"])).toBe(".");
    expect(detectDecimalSeparator(["1,234,567", "800"])).toBe("."); // repeated comma = thousands
    expect(detectDecimalSeparator(["0.250", "1.250"])).toBe(".");
    expect(detectDecimalSeparator(["1234.567"])).toBe(".");
    expect(detectDecimalSeparator(["1 234.5"])).toBe(".");
  });

  it("returns null when no value proves a separator", () => {
    expect(detectDecimalSeparator([])).toBeNull();
    expect(detectDecimalSeparator(["1500", "20", "3"])).toBeNull();
    expect(detectDecimalSeparator(["1.250", "12.500", "100.000"])).toBeNull();
    expect(detectDecimalSeparator(["1,250", "2,000"])).toBeNull();
  });

  it("returns null for a mixed column", () => {
    expect(detectDecimalSeparator(["1,5", "1.5"])).toBeNull();
    expect(detectDecimalSeparator(["1.234,56", "1,234.56"])).toBeNull();
    expect(detectDecimalSeparator(["0,5", "3,75", "1234.56"])).toBeNull();
  });

  it("ignores empty cells and cells that are not numbers", () => {
    expect(detectDecimalSeparator(["", "  ", "Precio", "s/d", "1,5"])).toBe(",");
    expect(detectDecimalSeparator(["1.2.3", "1$2", "12 34x", "0.5"])).toBe(".");
    expect(detectDecimalSeparator(["Precio", "-", "n/a"])).toBeNull();
  });

  it("fixes the misreads of the heuristic when its result is passed to the parser", () => {
    const parseColumn = (column: string[]) => {
      const decimalSeparator = detectDecimalSeparator(column);
      expect(decimalSeparator).not.toBeNull();
      return column.map((cell) =>
        parseLocalizedDecimal(cell, { decimalSeparator: decimalSeparator ?? undefined }).toString(),
      );
    };
    // Quantities in kg written with a dot: the heuristic alone reads "1.250" as 1250.
    expect(parseColumn(["1.250", "0.5", "12.125"])).toEqual(["1.25", "0.5", "12.125"]);
    // Comma decimals with three decimals: a US reader would take "1,000" as 1000.
    expect(parseColumn(["1,000", "0,75", "1.250,5"])).toEqual(["1", "0.75", "1250.5"]);
  });
});

describe("formatPercentage", () => {
  it("formats with up to 2 decimals, comma and a space before the sign", () => {
    expect(formatPercentage("21.00")).toBe("21 %");
    expect(formatPercentage("10.5")).toBe("10,5 %");
    expect(formatPercentage("-3.25")).toBe("-3,25 %");
    expect(formatPercentage("1000")).toBe("1.000 %");
  });

  it("adds a plus to positive values only when signed", () => {
    expect(formatPercentage("7.5", { signed: true })).toBe("+7,5 %");
    expect(formatPercentage("-7.5", { signed: true })).toBe("-7,5 %");
    expect(formatPercentage("0", { signed: true })).toBe("0 %");
    expect(formatPercentage("-0.001", { signed: true })).toBe("0 %");
  });
});

describe("tryParsePercentage", () => {
  it("takes a comma or a dot as the decimal separator", () => {
    expect(tryParsePercentage("7,5")?.toFixed()).toBe("7.5");
    expect(tryParsePercentage("7.5")?.toFixed()).toBe("7.5");
    expect(tryParsePercentage(" -3,25 ")?.toFixed()).toBe("-3.25");
    expect(tryParsePercentage("+10")?.toFixed()).toBe("10");
    expect(tryParsePercentage("7,5 %")?.toFixed()).toBe("7.5");
    expect(tryParsePercentage("- 4")?.toFixed()).toBe("-4");
  });

  it("never reads a dot or a comma as a thousands separator", () => {
    expect(tryParsePercentage("1.250")?.toFixed()).toBe("1.25");
    expect(tryParsePercentage("1,250")?.toFixed()).toBe("1.25");
    expect(tryParsePercentage("1.000,5")).toBeNull();
  });

  it("is null for anything that is not a plain number", () => {
    for (const text of ["", "%", "abc", "7,5,1", "7.", ",5", "$ 5", "5 5"]) {
      expect(tryParsePercentage(text), text).toBeNull();
    }
  });
});
