import { toDecimal } from "../money";
import { normalizeVatRate } from "../totals";
import type { CustomerDocType, VatCondition, VatRate } from "../types";
import { normalizeText } from "./text";
import type { UnitCode } from "./types";

/**
 * Spanish spellings accepted in the cells of a file, written already normalized
 * (`normalizeText`). The numeric codes are the ones ARCA uses for the same concept.
 */

const UNIT_WORDS: Record<UnitCode, readonly string[]> = {
  u: ["u", "un", "ud", "uni", "unid", "unidad", "unidades", "c u", "cu", "pieza", "piezas", "pza", "pz"],
  bag: ["bolsa", "bolsas", "bol", "bls", "bsa", "bag"],
  m3: ["m3", "mt3", "mts3", "metro cubico", "metros cubicos", "m cubico", "m cubicos"],
  m2: ["m2", "mt2", "mts2", "metro cuadrado", "metros cuadrados", "m cuadrado", "m cuadrados"],
  m: ["m", "mt", "mts", "ml", "metro", "metros", "metro lineal", "metros lineales"],
  kg: ["kg", "kgs", "k", "kilo", "kilos", "kilogramo", "kilogramos"],
  bar: ["barra", "barras", "bar", "br"],
  l: ["l", "lt", "lts", "litro", "litros"],
};

const VAT_CONDITION_WORDS: Record<VatCondition, readonly string[]> = {
  vat_registered: [
    "responsable inscripto",
    "resp inscripto",
    "resp insc",
    "r inscripto",
    "ri",
    "r i",
    "inscripto",
    "iva responsable inscripto",
    "iva inscripto",
    "1",
  ],
  monotax: [
    "monotributo",
    "monotributista",
    "responsable monotributo",
    "resp monotributo",
    "monotributo social",
    "monotributista social",
    "mono",
    "mt",
    "m",
    "6",
    "13",
  ],
  final_consumer: [
    "consumidor final",
    "cons final",
    "consumidor",
    "cf",
    "c f",
    "c final",
    "5",
  ],
  vat_exempt: [
    "exento",
    "iva exento",
    "sujeto exento",
    "iva sujeto exento",
    "ex",
    "e",
    "4",
  ],
};

const DOC_TYPE_WORDS: Record<CustomerDocType, readonly string[]> = {
  cuit: ["cuit", "cuil", "c u i t", "c u i l", "cuit cuil", "80", "86"],
  dni: ["dni", "d n i", "documento", "doc", "96"],
};

function lookupOf<V extends string>(words: Record<V, readonly string[]>): Map<string, V> {
  const lookup = new Map<string, V>();
  for (const value of Object.keys(words) as V[]) {
    lookup.set(normalizeText(value), value);
    for (const word of words[value]) lookup.set(word, value);
  }
  return lookup;
}

const UNITS = lookupOf(UNIT_WORDS);
const VAT_CONDITIONS = lookupOf(VAT_CONDITION_WORDS);
const DOC_TYPES = lookupOf(DOC_TYPE_WORDS);

/** "bolsa", "Bolsas", "m³", "M2", "Kg.", "barra", "unidad"... -> unit code, or null. */
export function parseUnit(text: string): UnitCode | null {
  return UNITS.get(normalizeText(text)) ?? null;
}

/** "Responsable Inscripto", "RI", "Monotributo", "Cons. Final", "Exento"... or null. */
export function parseVatCondition(text: string): VatCondition | null {
  return VAT_CONDITIONS.get(normalizeText(text)) ?? null;
}

/** "CUIT", "C.U.I.T.", "CUIL", "DNI"... or null. */
export function parseDocType(text: string): CustomerDocType | null {
  return DOC_TYPES.get(normalizeText(text)) ?? null;
}

/**
 * VAT rate of a cell: "21", "21%", "10,5", "10.5 %", "21,00", "exento" (0), or the fraction a
 * percent-formatted Excel cell holds (0.21, 0.105). Null when it is not a supported rate.
 * A rate never has a thousands separator, so comma and dot both read as the decimal mark.
 */
export function parseVatRate(text: string): VatRate | null {
  const normalized = normalizeText(text);
  if (normalized === "exento" || normalized === "no gravado") return "0";
  const canonical = text.replace(/%/g, "").replace(/\s/g, "").replace(",", ".");
  if (!/^\d+(\.\d+)?$/.test(canonical)) return null;
  let rate = toDecimal(canonical);
  if (rate.greaterThan(0) && rate.lessThan(1)) rate = rate.times(100);
  try {
    return normalizeVatRate(rate);
  } catch {
    return null;
  }
}
