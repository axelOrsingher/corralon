import { DomainError } from "./errors";
import type { CustomerDocType } from "./types";

const CUIT_WEIGHTS = [5, 4, 3, 2, 7, 6, 5, 4, 3, 2] as const;

/** Prefixes ARCA assigns: 20, 23, 24 and 27 to people, 30, 33 and 34 to companies. */
export const CUIT_PREFIXES = ["20", "23", "24", "27", "30", "33", "34"] as const;

/** Keeps only the digits when the text is 11 digits with optional dashes/spaces/dots; else null. */
export function normalizeCuit(input: string): string | null {
  const text = input.trim();
  if (!/^[\d\s.-]+$/.test(text)) return null;
  const digits = text.replace(/\D/g, "");
  return digits.length === 11 ? digits : null;
}

/**
 * Check digit (mod 11) for the first 10 digits of a CUIT/CUIL.
 * Returns null when the input is not 10 digits or when no check digit exists for it
 * (the algorithm yields 10; such a number is never assigned).
 */
export function cuitCheckDigit(firstTenDigits: string): number | null {
  if (!/^\d{10}$/.test(firstTenDigits)) return null;
  let total = 0;
  for (let index = 0; index < CUIT_WEIGHTS.length; index += 1) {
    total += Number(firstTenDigits[index]) * (CUIT_WEIGHTS[index] ?? 0);
  }
  const remainder = total % 11;
  if (remainder === 0) return 0;
  if (remainder === 1) return null;
  return 11 - remainder;
}

/**
 * Validates a CUIT/CUIL, with or without dashes: 11 digits, a known prefix, a body
 * (the 8 digits in the middle) that is not all zeros, and the right check digit.
 */
export function isValidCuit(input: string): boolean {
  const digits = normalizeCuit(input);
  if (digits === null) return false;
  if (!(CUIT_PREFIXES as readonly string[]).includes(digits.slice(0, 2))) return false;
  if (digits.slice(2, 10) === "00000000") return false;
  const expected = cuitCheckDigit(digits.slice(0, 10));
  return expected !== null && expected === Number(digits[10]);
}

/** Formats a CUIT/CUIL as XX-XXXXXXXX-X. Throws `invalid_cuit` when it is not 11 digits. */
export function formatCuit(input: string): string {
  const digits = normalizeCuit(input);
  if (digits === null) {
    throw new DomainError("invalid_cuit");
  }
  return `${digits.slice(0, 2)}-${digits.slice(2, 10)}-${digits.slice(10)}`;
}

/** Keeps only the digits when the text is a DNI (7 or 8 digits, optional dots/spaces); else null. */
export function normalizeDni(input: string): string | null {
  const text = input.trim();
  if (!/^[\d\s.]+$/.test(text)) return null;
  const digits = text.replace(/\D/g, "");
  if (digits.length < 7 || digits.length > 8 || /^0+$/.test(digits)) return null;
  return digits;
}

export function isValidDni(input: string): boolean {
  return normalizeDni(input) !== null;
}

export function isValidDocNumber(docType: CustomerDocType, input: string): boolean {
  return docType === "cuit" ? isValidCuit(input) : isValidDni(input);
}

/**
 * Returns the document number as it is stored (digits only) or throws
 * `invalid_cuit` / `invalid_dni`.
 */
export function parseDocNumber(docType: CustomerDocType, input: string): string {
  if (docType === "cuit") {
    const digits = normalizeCuit(input);
    if (digits === null || !isValidCuit(digits)) {
      throw new DomainError("invalid_cuit");
    }
    return digits;
  }
  const digits = normalizeDni(input);
  if (digits === null) {
    throw new DomainError("invalid_dni");
  }
  return digits;
}
