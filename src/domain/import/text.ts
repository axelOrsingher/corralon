/**
 * Text normalization shared by header matching and by the Spanish vocabularies:
 * no accents, lower case, anything that is not a letter or digit becomes one space.
 * "Cód." -> "cod", "Precio s/IVA" -> "precio s iva", "CUIT/DNI" -> "cuit dni", "m²" -> "m2".
 */
export function normalizeText(input: string): string {
  return input
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/**
 * Key an article code or a supplier code is compared by: trimmed, without case. "CEM001" and
 * " cem001" are the same article. Codes are stored as they come; only comparisons use this
 * (DECISIONES 41).
 */
export function codeKey(code: string): string {
  return code.trim().toLowerCase();
}

/** Trims and collapses inner whitespace (line breaks inside a cell included). */
export function cleanText(input: string): string {
  return input.replace(/\s+/g, " ").trim();
}
