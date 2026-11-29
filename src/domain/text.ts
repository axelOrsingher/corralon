/**
 * Name or description as it is saved: trimmed, with every run of whitespace (line breaks and
 * tabs included) turned into one space. "  Pérez   Hnos.\n" -> "Pérez Hnos.".
 */
export function normalizeName(text: string): string {
  return text.trim().replace(/\s+/g, " ");
}
