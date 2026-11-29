import { describe, expect, it } from "vitest";

import { GENERIC_FINAL_CONSUMER_NAME } from "../../scripts/seed/data/customers";

import {
  formatDocNumber,
  GENERIC_CUSTOMER_NAME,
  isGenericCustomer,
  resolveCustomerDoc,
  vatConditionRequiresCuit,
} from "./customer";
import { DomainError } from "./errors";
import { VAT_CONDITIONS } from "./types";

function errorCode(run: () => unknown): string | null {
  try {
    run();
    return null;
  } catch (error) {
    if (error instanceof DomainError) return error.code;
    throw error;
  }
}

describe("generic customer", () => {
  it("uses the same name the seed creates", () => {
    expect(GENERIC_CUSTOMER_NAME).toBe(GENERIC_FINAL_CONSUMER_NAME);
  });

  it("is the customer with that name and no document", () => {
    expect(isGenericCustomer({ legalName: "Consumidor Final", docNumber: null })).toBe(true);
    expect(isGenericCustomer({ legalName: "  consumidor   FINAL ", docNumber: null })).toBe(true);
    expect(isGenericCustomer({ legalName: "Consumidor Final", docNumber: "12345678" })).toBe(false);
    expect(isGenericCustomer({ legalName: "Juan Pérez", docNumber: null })).toBe(false);
  });
});

describe("vatConditionRequiresCuit", () => {
  it("is true for every condition except final consumer", () => {
    expect(VAT_CONDITIONS.filter(vatConditionRequiresCuit)).toEqual([
      "vat_registered",
      "monotax",
      "vat_exempt",
    ]);
  });
});

describe("resolveCustomerDoc", () => {
  it.each(["vat_registered", "monotax", "vat_exempt"] as const)(
    "%s needs a valid CUIT",
    (vatCondition) => {
      expect(
        resolveCustomerDoc({ vatCondition, docType: "cuit", docNumber: "20-12345678-6" }),
      ).toEqual({ docType: "cuit", docNumber: "20123456786" });

      expect(
        errorCode(() => resolveCustomerDoc({ vatCondition, docType: null, docNumber: null })),
      ).toBe("cuit_required");
      expect(
        errorCode(() => resolveCustomerDoc({ vatCondition, docType: "cuit", docNumber: "  " })),
      ).toBe("cuit_required");
      expect(
        errorCode(() =>
          resolveCustomerDoc({ vatCondition, docType: "dni", docNumber: "12345678" }),
        ),
      ).toBe("cuit_required");
      // Wrong check digit.
      expect(
        errorCode(() =>
          resolveCustomerDoc({ vatCondition, docType: "cuit", docNumber: "20-12345678-5" }),
        ),
      ).toBe("invalid_cuit");
      expect(
        errorCode(() => resolveCustomerDoc({ vatCondition, docType: "cuit", docNumber: "2012" })),
      ).toBe("invalid_cuit");
    },
  );

  it("lets a final consumer have a CUIT, a DNI or nothing", () => {
    const vatCondition = "final_consumer";
    expect(
      resolveCustomerDoc({ vatCondition, docType: "cuit", docNumber: "20123456786" }),
    ).toEqual({ docType: "cuit", docNumber: "20123456786" });
    expect(
      resolveCustomerDoc({ vatCondition, docType: "dni", docNumber: "12.345.678" }),
    ).toEqual({ docType: "dni", docNumber: "12345678" });
    expect(resolveCustomerDoc({ vatCondition, docType: null, docNumber: null })).toEqual({
      docType: null,
      docNumber: null,
    });
    // A type without a number is "no document".
    expect(resolveCustomerDoc({ vatCondition, docType: "dni", docNumber: "" })).toEqual({
      docType: null,
      docNumber: null,
    });
  });

  it("rejects an invalid document of a final consumer", () => {
    const vatCondition = "final_consumer";
    expect(
      errorCode(() => resolveCustomerDoc({ vatCondition, docType: "dni", docNumber: "123" })),
    ).toBe("invalid_dni");
    expect(
      errorCode(() =>
        resolveCustomerDoc({ vatCondition, docType: "cuit", docNumber: "20-12345678-0" }),
      ),
    ).toBe("invalid_cuit");
    expect(
      errorCode(() => resolveCustomerDoc({ vatCondition, docType: null, docNumber: "12345678" })),
    ).toBe("doc_type_required");
  });
});

describe("formatDocNumber", () => {
  it("formats a CUIT as XX-XXXXXXXX-X and a DNI with dots", () => {
    expect(formatDocNumber("cuit", "20123456786")).toBe("20-12345678-6");
    expect(formatDocNumber("dni", "12345678")).toBe("12.345.678");
    expect(formatDocNumber("dni", "5123456")).toBe("5.123.456");
  });

  it("leaves legacy values untouched", () => {
    expect(formatDocNumber("cuit", "123")).toBe("123");
    expect(formatDocNumber(null, "ABC-1")).toBe("ABC-1");
  });
});
