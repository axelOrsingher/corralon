import { sql, type SQL } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";

// Helpers for the "type anything" search boxes of customers and suppliers.

const ACCENTED = "áéíóúüñ";
const UNACCENTED = "aeiouun";

/** Maximum number of words of a query that are taken into account. */
const MAX_TERMS = 8;

/** Lowercase words of a query, without accents (same folding as `foldedContains`). */
export function searchTerms(query: string): string[] {
  return query
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .split(/\s+/)
    .filter((term) => term !== "")
    .slice(0, MAX_TERMS);
}

/** Escapes the LIKE wildcards so the user's text only matches literally. */
export function escapeLike(text: string): string {
  return text.replace(/[\\%_]/g, (character) => `\\${character}`);
}

/** Case- and accent-insensitive "column contains term". `term` comes from `searchTerms`. */
export function foldedContains(column: AnyPgColumn, term: string): SQL {
  return sql`translate(lower(${column}), ${ACCENTED}, ${UNACCENTED}) like ${`%${escapeLike(term)}%`}`;
}

/**
 * The digits of a term that looks like a number (document, phone), ignoring dots, dashes and
 * similar separators; null when the term has letters or no digits.
 */
export function numericTerm(term: string): string | null {
  if (!/^[\d.\-/()+]+$/.test(term)) return null;
  const digits = term.replace(/\D/g, "");
  return digits === "" ? null : digits;
}

/** "The digits of the column contain these digits" (phones are stored as typed). */
export function digitsContain(column: AnyPgColumn, digits: string): SQL {
  return sql`regexp_replace(coalesce(${column}, ''), '[^0-9]', '', 'g') like ${`%${digits}%`}`;
}

/**
 * The digits of a whole query that is only a number, spaces included ("+54 249 4123456",
 * "0249 412-3456"); null when it has letters or no digits. Lets a phone typed with spaces be
 * searched as one number instead of word by word.
 */
export function numericQuery(query: string): string | null {
  return /^[\d\s.\-/()+]+$/.test(query) ? numericTerm(query.replace(/\s/g, "")) : null;
}

/** Digits of an Argentine phone without country code or leading 0: area code + number. */
const NATIONAL_PHONE_DIGITS = 10;

/**
 * Phone search, kept simple: both sides are compared as digits only, and the phone matches
 * when its digits contain the digits typed. A query longer than a national number (with the
 * +54 country code, or 0 / 54 9 in front) is reduced to its last 10 digits first, so
 * "+54 249 4123456" finds "0249 412-3456" and "(249) 4123456". Mobile numbers stored with
 * the old "15" in the middle are not matched by the full number (only by its tail).
 */
export function phoneMatches(column: AnyPgColumn, digits: string): SQL {
  const tail =
    digits.length > NATIONAL_PHONE_DIGITS ? digits.slice(-NATIONAL_PHONE_DIGITS) : digits;
  return digitsContain(column, tail);
}

/** Trimmed text, or null when it is empty. For optional text columns. */
export function optionalText(value: string | null | undefined): string | null {
  const text = value?.trim() ?? "";
  return text === "" ? null : text;
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function isValidEmail(email: string): boolean {
  return email.length <= 254 && EMAIL.test(email);
}
