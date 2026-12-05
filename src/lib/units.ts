import { type DecimalInput, formatQuantity, toDecimal } from "@/domain/money";
import { type TranslationKey, t } from "@/i18n/es";

/**
 * Unit name for a quantity: singular for exactly 1 ("1 bolsa"), plural otherwise ("8 bolsas",
 * "0,5 bolsas"); metric units do not change ("2,5 m³"). An unknown unit code is shown as is.
 */
export function unitName(unitCode: string, quantity: DecimalInput = "2"): string {
  const one = toDecimal(quantity).abs().equals(1);
  const key = `quantityUnits.${one ? "singular" : "plural"}.${unitCode}` as TranslationKey;
  try {
    return t(key);
  } catch {
    return unitCode;
  }
}

/**
 * A quantity with its unit, es-AR, with a NON-BREAKING space so it never wraps in the middle:
 * "1 bolsa", "8 bolsas", "50 barras", "1 unidad", "2,5 m³", "1.250 kg". Use it everywhere a
 * quantity is shown next to its unit (screens, dialogs, PDFs).
 */
export function formatQuantityWithUnit(quantity: DecimalInput, unitCode: string): string {
  return `${formatQuantity(quantity)} ${unitName(unitCode, quantity)}`;
}

/**
 * Short unit name, the one the PDF prints ("u.", "bolsa", "m³"), for tight columns where the
 * quantity is shown apart. An unknown unit code is shown as is. Usable on server and client.
 */
export function unitText(unitCode: string): string {
  try {
    return t(`pdf.units.${unitCode}` as TranslationKey);
  } catch {
    return unitCode;
  }
}
