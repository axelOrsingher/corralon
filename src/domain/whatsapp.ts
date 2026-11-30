/**
 * WhatsApp "click to chat" links (https://wa.me/<number>?text=<message>). Pure: the message
 * texts live in src/i18n/es.ts and are built by src/server/whatsapp. Rules in DECISIONES.
 */

export const WHATSAPP_BASE_URL = "https://wa.me/";

/**
 * Area code assumed for a number written without one (7-digit local number, or "15" plus
 * 7 digits): the business is in Tandil. Rule in DECISIONES.
 */
export const DEFAULT_AREA_CODE = "249";

/** Argentina's country code and the "9" WhatsApp needs in front of a mobile number. */
const ARGENTINA_MOBILE_PREFIX = "549";

/** Digits of a national significant number (area code + subscriber number). */
const NATIONAL_NUMBER_LENGTH = 10;

export type PhoneNormalizationError = "empty" | "invalid";

export type PhoneNormalization =
  | { ok: true; number: string }
  | { ok: false; reason: PhoneNormalizationError };

const ALLOWED_CHARACTERS = /^\+?[\d\s\-().]+$/;

/** Removes the "15" mobile prefix that follows the area code in a 12-digit national number. */
function removeMobilePrefix(digits: string): string | null {
  // Buenos Aires (11) is the only 2-digit area code; the rest have 3 or 4 digits. For 3 and
  // 4 at most one of them can have "15" right after it (positions 3-4 vs 4-5), so the
  // match is never ambiguous.
  const areaLengths = digits.startsWith("11") ? [2] : [3, 4];
  for (const length of areaLengths) {
    if (digits.slice(length, length + 2) === "15") {
      return digits.slice(0, length) + digits.slice(length + 2);
    }
  }
  return null;
}

/**
 * A plausible national significant number: 10 digits, area code starting with 2 or 3, or
 * Buenos Aires' "11". No area code starts with "15" (nor with any other "1x"), so
 * "15 5555-1234" (a mobile written without its area code) is rejected, not guessed.
 */
const NATIONAL_NUMBER = /^(?:11\d{8}|[23]\d{9})$/;

/** Area code + subscriber number (10 digits) from what is left after country and trunk codes. */
function nationalNumber(digits: string): string | null {
  if (digits.length === NATIONAL_NUMBER_LENGTH) return digits;
  if (digits.length === NATIONAL_NUMBER_LENGTH + 2) return removeMobilePrefix(digits);
  // Local numbers without area code: "442-6130" or "15 412-3456". Only Tandil's own length
  // (7 digits): anything else cannot be completed with the default area code.
  if (digits.length === 7) return DEFAULT_AREA_CODE + digits;
  if (digits.length === 9 && digits.startsWith("15")) return DEFAULT_AREA_CODE + digits.slice(2);
  return null;
}

/** True when the digits read as an Argentine national number (with or without the "15"). */
function looksArgentine(digits: string): boolean {
  const withoutTrunk = digits.startsWith("0") ? digits.slice(1) : digits;
  if (withoutTrunk.length !== NATIONAL_NUMBER_LENGTH && withoutTrunk.length !== NATIONAL_NUMBER_LENGTH + 2) {
    return false;
  }
  const national = nationalNumber(withoutTrunk);
  return national !== null && NATIONAL_NUMBER.test(national);
}

/**
 * Normalizes a phone number as people write it in Argentina to the international format
 * wa.me expects, without "+": `549` + area code + number, without the trunk "0" and without
 * the mobile "15".
 *
 *   "0249 15 412-3456"    -> "5492494123456"
 *   "(0249) 442-6130"     -> "5492494426130" (a landline is assumed to have WhatsApp too)
 *   "+54 9 249 412-3456"  -> "5492494123456"
 *   "+598 99 123 456"     -> "59899123456"   (another country: kept as written)
 *   "15 5555-1234"        -> invalid         (no area code starts with 15: cannot guess it)
 *   "+249 15 412 3456"    -> invalid         (an Argentine number behind a "+", not Sudan)
 *
 * Returns `{ ok: false }` with `empty` for a blank value and `invalid` for anything that does
 * not end up as a 10-digit Argentine number (or a plausible foreign international number).
 */
export function normalizeArgentinePhone(input: string | null | undefined): PhoneNormalization {
  const text = (input ?? "").trim();
  if (text === "") return { ok: false, reason: "empty" };
  if (!ALLOWED_CHARACTERS.test(text)) return { ok: false, reason: "invalid" };

  let digits = text.replace(/\D/g, "");
  let international = text.startsWith("+");
  if (!international && digits.startsWith("00")) {
    digits = digits.slice(2);
    international = true;
  }

  if (international || (digits.startsWith("54") && digits.length >= 12)) {
    if (!digits.startsWith("54")) {
      // No country code starts with 0 ("+0249 ..."), and "+249 15 412 3456" / "+11 ..." is an
      // Argentine number with the "+" written by mistake, not a call to Sudan: an error is
      // better than a valid-looking wrong number.
      if (digits.startsWith("0") || looksArgentine(digits)) {
        return { ok: false, reason: "invalid" };
      }
      // Another country: E.164 allows up to 15 digits.
      return digits.length >= 8 && digits.length <= 15
        ? { ok: true, number: digits }
        : { ok: false, reason: "invalid" };
    }
    digits = digits.slice(2);
    // "+54 9 249 ..." carries the mobile marker (also with a redundant "15" after the area
    // code); "+54 0249 ..." has the trunk zero written by habit, removed below.
    const withMarker = [NATIONAL_NUMBER_LENGTH + 1, NATIONAL_NUMBER_LENGTH + 3];
    if (digits.startsWith("9") && withMarker.includes(digits.length)) {
      digits = digits.slice(1);
    }
  }
  if (digits.startsWith("0")) digits = digits.slice(1);

  const national = nationalNumber(digits);
  if (national === null || !NATIONAL_NUMBER.test(national)) {
    return { ok: false, reason: "invalid" };
  }
  return { ok: true, number: ARGENTINA_MOBILE_PREFIX + national };
}

/**
 * `https://wa.me/<number>?text=<message>`. The phone goes through `normalizeArgentinePhone`;
 * the message is percent-encoded (UTF-8), line breaks included.
 */
export function buildWhatsAppLink(input: {
  phone: string | null | undefined;
  message: string;
}): { ok: true; url: string } | { ok: false; reason: PhoneNormalizationError } {
  const phone = normalizeArgentinePhone(input.phone);
  if (!phone.ok) return phone;
  const query = input.message === "" ? "" : `?text=${encodeURIComponent(input.message)}`;
  return { ok: true, url: `${WHATSAPP_BASE_URL}${phone.number}${query}` };
}
