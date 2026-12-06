import { describe, expect, it } from "vitest";

import {
  QUOTE_VALIDITY_DAYS,
  canSeeDocumentPdf,
  documentPdfPath,
  isDemoAuthorization,
  isQuoteExpired,
  pdfUnavailableReason,
  quoteValidUntil,
} from "./document-pdf";
import { DOCUMENT_TYPES, type DocumentType, USER_ROLES, type UserRole } from "./types";

describe("pdfUnavailableReason", () => {
  it("prints invoices and credit notes only when authorized", () => {
    for (const type of ["invoice", "credit_note"] as const) {
      expect(pdfUnavailableReason(type, "authorized")).toBeNull();
      expect(pdfUnavailableReason(type, "pending_cae")).toBe("fiscal_not_authorized");
      expect(pdfUnavailableReason(type, "draft")).toBe("fiscal_not_authorized");
      expect(pdfUnavailableReason(type, "voided")).toBe("fiscal_not_authorized");
    }
  });

  it("prints quotes and delivery notes unless voided (drafts included)", () => {
    for (const type of ["quote", "delivery_note"] as const) {
      expect(pdfUnavailableReason(type, "issued")).toBeNull();
      expect(pdfUnavailableReason(type, "draft")).toBeNull();
      expect(pdfUnavailableReason(type, "voided")).toBe("voided");
    }
  });

  it("has no layout for orders, debit notes and receipts", () => {
    expect(pdfUnavailableReason("order", "issued")).toBe("unsupported_type");
    expect(pdfUnavailableReason("debit_note", "authorized")).toBe("unsupported_type");
    expect(pdfUnavailableReason("receipt", "issued")).toBe("unsupported_type");
  });
});

describe("canSeeDocumentPdf", () => {
  const expected: Record<UserRole, readonly DocumentType[]> = {
    admin: DOCUMENT_TYPES,
    counter: DOCUMENT_TYPES,
    warehouse: ["delivery_note"],
  };
  it.each(USER_ROLES.flatMap((role) => DOCUMENT_TYPES.map((type) => [role, type] as const)))(
    "%s / %s",
    (role, type) => {
      expect(canSeeDocumentPdf(role, type)).toBe(expected[role].includes(type));
    },
  );

  it("lets counter and admin see receipts, not the warehouse", () => {
    expect(canSeeDocumentPdf("counter", "receipt")).toBe(true);
    expect(canSeeDocumentPdf("admin", "receipt")).toBe(true);
    expect(canSeeDocumentPdf("warehouse", "receipt")).toBe(false);
    expect(canSeeDocumentPdf("warehouse", "invoice")).toBe(false);
  });
});

describe("isDemoAuthorization", () => {
  it("is always demo when the mock issued the CAE, whatever the real environment", () => {
    expect(isDemoAuthorization({ issuedByMock: true, realEnvironment: "production" })).toBe(true);
    expect(isDemoAuthorization({ issuedByMock: true, realEnvironment: "homologation" })).toBe(true);
  });

  it("is demo for a homologation CAE and never for a real production one", () => {
    expect(isDemoAuthorization({ issuedByMock: false, realEnvironment: "homologation" })).toBe(true);
    expect(isDemoAuthorization({ issuedByMock: false, realEnvironment: "production" })).toBe(false);
  });

  it("prefers the authorizer recorded on the attempt over the inference (migration 0005)", () => {
    const real = (environment: "homologation" | "production" | null) => ({ authorizer: "real" as const, environment });
    expect(isDemoAuthorization({ issuedByMock: false, realEnvironment: "production", recorded: { authorizer: "mock", environment: null } })).toBe(true);
    expect(isDemoAuthorization({ issuedByMock: true, realEnvironment: "homologation", recorded: real("production") })).toBe(false);
    expect(isDemoAuthorization({ issuedByMock: false, realEnvironment: "production", recorded: real("homologation") })).toBe(true);
    // Old rows without the columns: the inference decides.
    expect(isDemoAuthorization({ issuedByMock: false, realEnvironment: "production", recorded: null })).toBe(false);
  });
});

describe("documentPdfPath", () => {
  it("points at the PDF route", () => {
    expect(documentPdfPath(42)).toBe("/documentos/42/pdf");
  });
});

describe("quote validity", () => {
  it("holds the prices QUOTE_VALIDITY_DAYS days after the quote's date, that day included", () => {
    expect(QUOTE_VALIDITY_DAYS).toBe(7);
    expect(quoteValidUntil("2026-12-01")).toBe("2026-12-08");
    expect(quoteValidUntil("2026-12-28")).toBe("2027-01-04");
  });

  it("is expired from the day after", () => {
    expect(isQuoteExpired("2026-12-01", "2026-12-01")).toBe(false);
    expect(isQuoteExpired("2026-12-01", "2026-12-08")).toBe(false);
    expect(isQuoteExpired("2026-12-01", "2026-12-09")).toBe(true);
  });
});
