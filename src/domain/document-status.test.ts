import { describe, expect, it } from "vitest";

import {
  allowedTransitions,
  assertMutable,
  assertTransition,
  canTransition,
  isImmutable,
  requiresCreditNoteToVoid,
} from "./document-status";
import { DomainError } from "./errors";
import {
  DOCUMENT_STATUSES,
  DOCUMENT_TYPES,
  type DocumentStatus,
  type DocumentType,
} from "./types";

const NON_FISCAL: DocumentType[] = ["quote", "order", "delivery_note", "receipt"];
const FISCAL: DocumentType[] = ["invoice", "credit_note", "debit_note"];

function errorCode(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (error) {
    return error instanceof DomainError ? error.code : `not a DomainError: ${String(error)}`;
  }
  return undefined;
}

/** Every allowed (from, to) pair of a type, as "from>to". */
function allowedPairs(type: DocumentType): string[] {
  const pairs: string[] = [];
  for (const from of DOCUMENT_STATUSES) {
    for (const to of DOCUMENT_STATUSES) {
      if (canTransition(type, from, to)) pairs.push(`${from}>${to}`);
    }
  }
  return pairs;
}

describe("document transitions", () => {
  it.each(NON_FISCAL)("non-fiscal %s: draft -> issued -> voided", (type) => {
    expect(allowedPairs(type)).toEqual(["draft>issued", "draft>voided", "issued>voided"]);
  });

  it.each(FISCAL)("fiscal %s: draft -> pending_cae -> authorized", (type) => {
    expect(allowedPairs(type)).toEqual([
      "draft>pending_cae",
      "draft>authorized",
      "draft>voided",
      "pending_cae>authorized",
      "pending_cae>voided",
    ]);
  });

  it("covers every document type", () => {
    expect([...NON_FISCAL, ...FISCAL].sort()).toEqual([...DOCUMENT_TYPES].sort());
  });

  it("never allows staying in the same status", () => {
    for (const type of DOCUMENT_TYPES) {
      for (const status of DOCUMENT_STATUSES) {
        expect(canTransition(type, status, status)).toBe(false);
      }
    }
  });

  it("makes authorized and voided terminal for every type", () => {
    for (const type of DOCUMENT_TYPES) {
      expect(allowedTransitions(type, "authorized")).toEqual([]);
      expect(allowedTransitions(type, "voided")).toEqual([]);
    }
  });

  it("never lets a document go back to draft", () => {
    for (const type of DOCUMENT_TYPES) {
      for (const status of DOCUMENT_STATUSES) {
        expect(canTransition(type, status, "draft")).toBe(false);
      }
    }
  });
});

describe("assertTransition", () => {
  it("passes on allowed transitions", () => {
    expect(() => assertTransition("quote", "draft", "issued")).not.toThrow();
    expect(() => assertTransition("delivery_note", "issued", "voided")).not.toThrow();
    expect(() => assertTransition("invoice", "draft", "pending_cae")).not.toThrow();
    expect(() => assertTransition("invoice", "pending_cae", "authorized")).not.toThrow();
    expect(() => assertTransition("credit_note", "draft", "authorized")).not.toThrow();
  });

  it.each<[DocumentType, DocumentStatus, DocumentStatus]>([
    ["invoice", "draft", "issued"], // fiscal documents are never just "issued"
    ["invoice", "authorized", "draft"],
    ["invoice", "authorized", "pending_cae"],
    ["invoice", "pending_cae", "draft"],
    ["invoice", "voided", "authorized"],
    ["credit_note", "voided", "draft"],
    ["quote", "draft", "authorized"], // non-fiscal documents never get a CAE
    ["quote", "draft", "pending_cae"],
    ["quote", "issued", "draft"],
    ["delivery_note", "voided", "issued"],
    ["receipt", "issued", "authorized"],
    ["quote", "draft", "draft"],
    // A credit note is not reverted with another credit note.
    ["credit_note", "authorized", "voided"],
    // Non-fiscal documents are never authorized: no credit note to ask for.
    ["quote", "authorized", "voided"],
    ["delivery_note", "authorized", "voided"],
    ["receipt", "authorized", "voided"],
  ])("rejects %s %s -> %s", (type, from, to) => {
    expect(errorCode(() => assertTransition(type, from, to))).toBe("invalid_status_transition");
  });

  it.each(["invoice", "debit_note"] as const)(
    "voiding an authorized %s asks for a credit note",
    (type) => {
      expect(errorCode(() => assertTransition(type, "authorized", "voided"))).toBe(
        "authorized_document_requires_credit_note",
      );
    },
  );

  it("asks for a credit note only when voiding, not on other transitions", () => {
    expect(errorCode(() => assertTransition("invoice", "authorized", "draft"))).toBe(
      "invalid_status_transition",
    );
    expect(errorCode(() => assertTransition("debit_note", "authorized", "pending_cae"))).toBe(
      "invalid_status_transition",
    );
  });

  it("reports type, from and to in the error params", () => {
    try {
      assertTransition("quote", "voided", "issued");
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(DomainError);
      expect((error as DomainError).params).toEqual({ type: "quote", from: "voided", to: "issued" });
    }
  });
});

describe("immutability", () => {
  it("only drafts are mutable", () => {
    expect(isImmutable("draft")).toBe(false);
    expect(isImmutable("issued")).toBe(true);
    expect(isImmutable("pending_cae")).toBe(true);
    expect(isImmutable("authorized")).toBe(true);
    expect(isImmutable("voided")).toBe(true);
  });

  it("assertMutable throws for anything but a draft", () => {
    for (const type of DOCUMENT_TYPES) {
      expect(() => assertMutable(type, "draft")).not.toThrow();
      expect(errorCode(() => assertMutable(type, "voided"))).toBe("document_not_editable");
    }
    expect(errorCode(() => assertMutable("quote", "issued"))).toBe("document_not_editable");
    expect(errorCode(() => assertMutable("invoice", "pending_cae"))).toBe("document_not_editable");
  });

  it("assertMutable asks for a credit note only for authorized invoices and debit notes", () => {
    expect(errorCode(() => assertMutable("invoice", "authorized"))).toBe(
      "authorized_document_requires_credit_note",
    );
    expect(errorCode(() => assertMutable("debit_note", "authorized"))).toBe(
      "authorized_document_requires_credit_note",
    );
    expect(errorCode(() => assertMutable("credit_note", "authorized"))).toBe(
      "document_not_editable",
    );
    expect(errorCode(() => assertMutable("quote", "authorized"))).toBe("document_not_editable");
  });

  it("only an authorized invoice or debit note is reverted with a credit note", () => {
    expect(requiresCreditNoteToVoid("invoice", "authorized")).toBe(true);
    expect(requiresCreditNoteToVoid("debit_note", "authorized")).toBe(true);
    expect(requiresCreditNoteToVoid("credit_note", "authorized")).toBe(false);
    expect(requiresCreditNoteToVoid("quote", "authorized")).toBe(false);
    expect(requiresCreditNoteToVoid("invoice", "pending_cae")).toBe(false);
    expect(requiresCreditNoteToVoid("invoice", "draft")).toBe(false);
    expect(requiresCreditNoteToVoid("delivery_note", "issued")).toBe(false);
  });
});
