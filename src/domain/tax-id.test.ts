import { describe, expect, it } from "vitest";

import { DomainError } from "./errors";
import {
  CUIT_PREFIXES,
  cuitCheckDigit,
  formatCuit,
  isValidCuit,
  isValidDni,
  isValidDocNumber,
  normalizeCuit,
  normalizeDni,
  parseDocNumber,
} from "./tax-id";

function errorCode(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (error) {
    return error instanceof DomainError ? error.code : `not a DomainError: ${String(error)}`;
  }
  return undefined;
}

describe("cuitCheckDigit", () => {
  it("calculates the mod 11 check digit", () => {
    // 2*5+0*4+1*3+2*2+3*7+4*6+5*5+6*4+7*3+8*2 = 148; 148 % 11 = 5; 11 - 5 = 6
    expect(cuitCheckDigit("2012345678")).toBe(6);
    // 142 % 11 = 10; 11 - 10 = 1
    expect(cuitCheckDigit("3071234567")).toBe(1);
    // 64 % 11 = 9; 11 - 9 = 2
    expect(cuitCheckDigit("3050001091")).toBe(2);
  });

  it("returns 0 when the sum is a multiple of 11", () => {
    // 2*5 + 6*2 = 22
    expect(cuitCheckDigit("2000000006")).toBe(0);
  });

  it("returns null when the algorithm yields 10 (unassignable number)", () => {
    // 2*5 + 1*2 = 12; 12 % 11 = 1
    expect(cuitCheckDigit("2000000001")).toBeNull();
  });

  it("returns null for anything that is not 10 digits", () => {
    expect(cuitCheckDigit("201234567")).toBeNull();
    expect(cuitCheckDigit("20123456789")).toBeNull();
    expect(cuitCheckDigit("20-1234567")).toBeNull();
  });
});

describe("isValidCuit", () => {
  it.each([
    "20123456786",
    "20-12345678-6",
    " 20-12345678-6 ",
    "20 12345678 6",
    "30-71234567-1",
    "30500010912",
  ])("accepts %j", (cuit) => {
    expect(isValidCuit(cuit)).toBe(true);
  });

  it("accepts every known prefix: 20, 23, 24, 27, 30, 33, 34", () => {
    expect([...CUIT_PREFIXES]).toEqual(["20", "23", "24", "27", "30", "33", "34"]);
    for (const prefix of CUIT_PREFIXES) {
      const checkDigit = cuitCheckDigit(`${prefix}12345678`);
      // 12345678 happens to have a check digit under every prefix; fail loudly otherwise.
      expect(checkDigit).not.toBeNull();
      expect(isValidCuit(`${prefix}12345678${checkDigit}`)).toBe(true);
    }
  });

  it.each(["00", "10", "11", "21", "22", "25", "26", "28", "31", "32", "35", "50", "99"])(
    "rejects the unknown prefix %s even with a right check digit",
    (prefix) => {
      // Find a body whose check digit exists, so only the prefix can be the reason.
      const body = ["12345678", "12345679", "12345680"].find(
        (candidate) => cuitCheckDigit(`${prefix}${candidate}`) !== null,
      );
      expect(body).toBeDefined();
      const cuit = `${prefix}${body}${cuitCheckDigit(`${prefix}${body}`)}`;
      expect(isValidCuit(cuit)).toBe(false);
    },
  );

  it("rejects an all-zero body even with a known prefix and a right check digit", () => {
    // 2000000000: 2*5 = 10; 11 - 10 = 1. 3000000000: 3*5 = 15; 15 % 11 = 4; 11 - 4 = 7.
    expect(cuitCheckDigit("2000000000")).toBe(1);
    expect(cuitCheckDigit("3000000000")).toBe(7);
    expect(isValidCuit("20000000001")).toBe(false);
    expect(isValidCuit("30-00000000-7")).toBe(false);
    expect(isValidCuit("00000000000")).toBe(false);
    // One non-zero digit in the body is enough for it not to be "all zeros".
    expect(isValidCuit("20000000060")).toBe(true);
  });

  it.each([
    "20123456785", // wrong check digit
    "20-12345678-0",
    "30-71234567-2",
    "20000000010", // no valid check digit exists for 2000000001
    "20000000011",
    "2012345678", // 10 digits
    "201234567866", // 12 digits
    "",
    "abcdefghijk",
    "20-1234567a-6",
    "20/12345678/6",
  ])("rejects %j", (cuit) => {
    expect(isValidCuit(cuit)).toBe(false);
  });

  it("detects a single changed digit and swapped adjacent digits", () => {
    expect(isValidCuit("20123456786")).toBe(true);
    expect(isValidCuit("20123456796")).toBe(false);
    expect(isValidCuit("20123465786")).toBe(false);
  });
});

describe("formatCuit / normalizeCuit", () => {
  it("formats as XX-XXXXXXXX-X", () => {
    expect(formatCuit("20123456786")).toBe("20-12345678-6");
    expect(formatCuit("20-12345678-6")).toBe("20-12345678-6");
    expect(formatCuit(" 30 71234567 1 ")).toBe("30-71234567-1");
  });

  it("throws invalid_cuit when it is not 11 digits", () => {
    expect(errorCode(() => formatCuit("123"))).toBe("invalid_cuit");
    expect(errorCode(() => formatCuit("abc"))).toBe("invalid_cuit");
  });

  it("normalizes to digits only", () => {
    expect(normalizeCuit("20-12345678-6")).toBe("20123456786");
    expect(normalizeCuit("20.12345678.6")).toBe("20123456786");
    expect(normalizeCuit("20-12345678")).toBeNull();
    expect(normalizeCuit("")).toBeNull();
  });
});

describe("DNI", () => {
  it.each(["12345678", "1234567", "12.345.678", "1.234.567", " 30123456 "])(
    "accepts %j",
    (dni) => {
      expect(isValidDni(dni)).toBe(true);
    },
  );

  it.each(["", "123456", "123456789", "12a45678", "12-345-678", "0000000", "00000000", "..."])(
    "rejects %j",
    (dni) => {
      expect(isValidDni(dni)).toBe(false);
    },
  );

  it("normalizes to digits only", () => {
    expect(normalizeDni("12.345.678")).toBe("12345678");
    expect(normalizeDni("x")).toBeNull();
  });
});

describe("document number by type", () => {
  it("validates according to the document type", () => {
    expect(isValidDocNumber("cuit", "20-12345678-6")).toBe(true);
    expect(isValidDocNumber("cuit", "12345678")).toBe(false);
    expect(isValidDocNumber("dni", "12345678")).toBe(true);
    expect(isValidDocNumber("dni", "20-12345678-6")).toBe(false);
  });

  it("parses to the stored form or throws a typed error", () => {
    expect(parseDocNumber("cuit", "20-12345678-6")).toBe("20123456786");
    expect(parseDocNumber("dni", "12.345.678")).toBe("12345678");
    expect(errorCode(() => parseDocNumber("cuit", "20-12345678-5"))).toBe("invalid_cuit");
    expect(errorCode(() => parseDocNumber("cuit", "123"))).toBe("invalid_cuit");
    expect(errorCode(() => parseDocNumber("dni", "123"))).toBe("invalid_dni");
  });
});
