import { DomainError } from "./errors";
import { formatCuit, parseDocNumber } from "./tax-id";
import { normalizeName } from "./text";
import type { CustomerDocType, VatCondition } from "./types";

/**
 * Legal name of the generic customer used for anonymous counter sales (DECISIONES 25).
 * The schema has no flag for it: the generic customer is the one with this name and no
 * document (`isGenericCustomer`). It is data, not UI text, so it lives here and not in es.ts.
 */
export const GENERIC_CUSTOMER_NAME = "Consumidor Final";

/** Lowercase, trimmed, single spaces: how names are compared against the generic one. */
function comparableName(name: string): string {
  return normalizeName(name).toLowerCase();
}

export const GENERIC_CUSTOMER_COMPARABLE_NAME = comparableName(GENERIC_CUSTOMER_NAME);

export function isGenericCustomer(customer: {
  legalName: string;
  docNumber: string | null;
}): boolean {
  return (
    customer.docNumber === null &&
    comparableName(customer.legalName) === GENERIC_CUSTOMER_COMPARABLE_NAME
  );
}

/** Registered, monotax and exempt customers are invoiced with their CUIT; it is mandatory. */
export function vatConditionRequiresCuit(vatCondition: VatCondition): boolean {
  return vatCondition !== "final_consumer";
}

export type CustomerDoc = {
  docType: CustomerDocType | null;
  /** Digits only, as stored. */
  docNumber: string | null;
};

/**
 * Validates the identification of a customer against its VAT condition and returns it as it
 * is stored (digits only; both null when the customer has no document).
 *
 * - vat_registered, monotax and vat_exempt need a valid CUIT (`cuit_required`, `invalid_cuit`).
 * - final_consumer may have a CUIT/CUIL, a DNI or nothing.
 * - A number without a type is rejected (`doc_type_required`); a type without a number
 *   means "no document".
 */
export function resolveCustomerDoc(input: {
  vatCondition: VatCondition;
  docType: CustomerDocType | null;
  docNumber: string | null;
}): CustomerDoc {
  const number = input.docNumber?.trim() ?? "";
  const requiresCuit = vatConditionRequiresCuit(input.vatCondition);

  if (number === "") {
    if (requiresCuit) throw new DomainError("cuit_required");
    return { docType: null, docNumber: null };
  }
  if (input.docType === null) throw new DomainError("doc_type_required");
  if (requiresCuit && input.docType !== "cuit") throw new DomainError("cuit_required");

  return { docType: input.docType, docNumber: parseDocNumber(input.docType, number) };
}

/**
 * Document number as shown to the user: CUIT as XX-XXXXXXXX-X, DNI with thousands dots.
 * Values that do not have the expected shape (legacy imports) are returned untouched.
 */
export function formatDocNumber(docType: CustomerDocType | null, docNumber: string): string {
  if (docType === "cuit") {
    return /^\d{11}$/.test(docNumber) ? formatCuit(docNumber) : docNumber;
  }
  if (docType === "dni" && /^\d+$/.test(docNumber)) {
    return docNumber.replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  }
  return docNumber;
}
