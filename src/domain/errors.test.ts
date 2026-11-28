import { describe, expect, it } from "vitest";

import { es, t } from "@/i18n/es";

import { DOMAIN_ERROR_CODES, DomainError, domainErrorKey, isDomainError } from "./errors";
import { normalizeVatRate } from "./totals";

describe("DomainError", () => {
  it("carries a code and params", () => {
    const error = new DomainError("unsupported_vat_rate", { rate: "19" });
    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe("DomainError");
    expect(error.code).toBe("unsupported_vat_rate");
    expect(error.message).toBe("unsupported_vat_rate");
    expect(error.params).toEqual({ rate: "19" });
    expect(isDomainError(error)).toBe(true);
    expect(isDomainError(new Error("x"))).toBe(false);
  });

  it("has a Spanish message for every code, and no message without a code", () => {
    expect(Object.keys(es.domainErrors).sort()).toEqual([...DOMAIN_ERROR_CODES].sort());
    for (const code of DOMAIN_ERROR_CODES) {
      expect(t(domainErrorKey(code)).length).toBeGreaterThan(0);
    }
  });

  it("interpolates the params into the message", () => {
    const error = new DomainError("unsupported_vat_rate", { rate: "19" });
    expect(t(domainErrorKey(error.code), error.params)).toBe(
      "La alícuota de IVA 19 % no está soportada.",
    );
  });

  it("shows an unsupported VAT rate with a decimal comma", () => {
    let error: unknown;
    try {
      normalizeVatRate("10.55");
    } catch (caught) {
      error = caught;
    }
    expect(isDomainError(error)).toBe(true);
    const domainError = error as DomainError;
    expect(t(domainErrorKey(domainError.code), domainError.params)).toBe(
      "La alícuota de IVA 10,55 % no está soportada.",
    );
  });
});
