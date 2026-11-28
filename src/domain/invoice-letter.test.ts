import { describe, expect, it } from "vitest";

import { DomainError } from "./errors";
import {
  type DocumentLetterInput,
  adjustmentNoteLetter,
  documentLetter,
  invoiceLetter,
} from "./invoice-letter";
import { DOCUMENT_TYPES, VAT_CONDITIONS, type DocumentType } from "./types";

const issuer = { companyVatCondition: "vat_registered" } as const;

function errorCode(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (error) {
    return error instanceof DomainError ? error.code : `not a DomainError: ${String(error)}`;
  }
  return undefined;
}

describe("invoiceLetter", () => {
  it.each([
    ["vat_registered", "A", "A"],
    ["vat_registered", "B", "A"],
    ["monotax", "A", "A"],
    ["monotax", "B", "B"],
    ["final_consumer", "A", "B"],
    ["final_consumer", "B", "B"],
    ["vat_exempt", "A", "B"],
    ["vat_exempt", "B", "B"],
  ] as const)(
    "customer %s with monotax letter %s gets %s",
    (customerVatCondition, monotaxInvoiceLetter, expected) => {
      expect(invoiceLetter(customerVatCondition, { ...issuer, monotaxInvoiceLetter })).toBe(
        expected,
      );
    },
  );

  it("covers every VAT condition of the model", () => {
    for (const condition of VAT_CONDITIONS) {
      expect(["A", "B"]).toContain(
        invoiceLetter(condition, { ...issuer, monotaxInvoiceLetter: "A" }),
      );
    }
  });

  it.each(["monotax", "final_consumer", "vat_exempt"] as const)(
    "throws when the issuing company is %s",
    (companyVatCondition) => {
      expect(
        errorCode(() =>
          invoiceLetter("final_consumer", { monotaxInvoiceLetter: "A", companyVatCondition }),
        ),
      ).toBe("issuer_not_vat_registered");
    },
  );
});

describe("adjustmentNoteLetter", () => {
  it("takes the letter of the origin document", () => {
    expect(adjustmentNoteLetter("A", issuer)).toBe("A");
    expect(adjustmentNoteLetter("B", issuer)).toBe("B");
  });

  it("rejects a missing or non-fiscal origin", () => {
    expect(errorCode(() => adjustmentNoteLetter(null, issuer))).toBe("invalid_origin_letter");
    expect(errorCode(() => adjustmentNoteLetter("X", issuer))).toBe("invalid_origin_letter");
  });

  it("throws when the issuing company is not vat_registered", () => {
    expect(errorCode(() => adjustmentNoteLetter("A", { companyVatCondition: "monotax" }))).toBe(
      "issuer_not_vat_registered",
    );
  });
});

describe("documentLetter", () => {
  const input = (overrides: Partial<DocumentLetterInput> = {}): DocumentLetterInput => ({
    ...issuer,
    monotaxInvoiceLetter: "A",
    customerVatCondition: "vat_registered",
    originLetter: null,
    ...overrides,
  });

  it.each(["quote", "order", "delivery_note", "receipt"] as const)(
    "non-fiscal %s uses X for any customer and any origin",
    (type) => {
      for (const customerVatCondition of VAT_CONDITIONS) {
        expect(documentLetter(type, input({ customerVatCondition }))).toBe("X");
      }
      // A delivery note created from an A invoice is still X.
      expect(documentLetter(type, input({ originLetter: "A" }))).toBe("X");
    },
  );

  it("an invoice follows the customer's VAT condition", () => {
    expect(documentLetter("invoice", input({ customerVatCondition: "vat_registered" }))).toBe("A");
    expect(documentLetter("invoice", input({ customerVatCondition: "final_consumer" }))).toBe("B");
    expect(
      documentLetter(
        "invoice",
        input({ customerVatCondition: "monotax", monotaxInvoiceLetter: "B" }),
      ),
    ).toBe("B");
  });

  it("an invoice ignores the letter of its origin (a quote is X)", () => {
    expect(documentLetter("invoice", input({ originLetter: "X" }))).toBe("A");
  });

  it.each(["credit_note", "debit_note"] as const)(
    "%s takes the letter of the document it reverts, not the customer's current one",
    (type) => {
      // Invoiced as B; the customer is vat_registered today (would be A on a new invoice).
      expect(
        documentLetter(type, input({ customerVatCondition: "vat_registered", originLetter: "B" })),
      ).toBe("B");
      // Invoiced as A; the customer is a final consumer today (would be B).
      expect(
        documentLetter(type, input({ customerVatCondition: "final_consumer", originLetter: "A" })),
      ).toBe("A");
      // Invoiced as A while monotax customers got A; the company config changed to B since.
      expect(
        documentLetter(
          type,
          input({ customerVatCondition: "monotax", monotaxInvoiceLetter: "B", originLetter: "A" }),
        ),
      ).toBe("A");
    },
  );

  it.each(["credit_note", "debit_note"] as const)("%s needs a fiscal origin", (type) => {
    expect(errorCode(() => documentLetter(type, input({ originLetter: null })))).toBe(
      "invalid_origin_letter",
    );
    expect(errorCode(() => documentLetter(type, input({ originLetter: "X" })))).toBe(
      "invalid_origin_letter",
    );
  });

  it("only fiscal documents need a vat_registered issuer", () => {
    const monotaxIssuer = input({ companyVatCondition: "monotax", originLetter: "A" });
    expect(documentLetter("quote", monotaxIssuer)).toBe("X");
    for (const type of ["invoice", "credit_note", "debit_note"] as const) {
      expect(errorCode(() => documentLetter(type, monotaxIssuer))).toBe(
        "issuer_not_vat_registered",
      );
    }
  });

  it("classifies every document type", () => {
    const letters = DOCUMENT_TYPES.map((type: DocumentType) =>
      documentLetter(type, input({ originLetter: "B" })),
    );
    expect(letters).toEqual(["X", "X", "X", "A", "B", "B", "X"]);
  });
});
