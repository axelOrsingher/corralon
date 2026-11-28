import { cuitCheckDigit } from "../../../src/domain";

/**
 * Builds a CUIT from its prefix and 8-digit body, computing the check digit with the domain
 * helper so no check digit is typed by hand. Throws when the body has no valid check digit
 * (pick another body).
 */
export function buildCuit(prefix: string, body: string): string {
  const checkDigit = cuitCheckDigit(`${prefix}${body}`);
  if (checkDigit === null) {
    throw new Error(`Seed data: ${prefix}-${body} has no valid CUIT check digit.`);
  }
  return `${prefix}${body}${checkDigit}`;
}
