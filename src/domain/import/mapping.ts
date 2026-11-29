import { t } from "@/i18n/es";

import { type FieldKey, IMPORT_FIELDS, IMPORT_REQUIRE_ONE_OF, importFields } from "./fields";
import { normalizeText } from "./text";
import { IMPORT_KINDS, type ImportFieldType, type ImportKind } from "./types";

/** Field key -> column index (0-based) of the sheet. Fields without a column are absent. */
export type ColumnMapping<K extends ImportKind = ImportKind> = Partial<Record<FieldKey<K>, number>>;

/** Below this length an alias only matches a header that is exactly that alias ("u", "iva"). */
const MIN_PARTIAL_ALIAS_LENGTH = 5;

/**
 * How well a normalized header matches a normalized alias; 0 = no match.
 * An exact match always beats a partial one ("cod proveedor" is the supplier code even though
 * it contains "proveedor"). A partial match needs the alias as whole words inside the header.
 */
function matchScore(header: string, alias: string, aliasIndex: number): number {
  if (header === alias) return 1000 - aliasIndex;
  if (alias.length < MIN_PARTIAL_ALIAS_LENGTH) return 0;
  if (!` ${header} `.includes(` ${alias} `)) return 0;
  return 500 + Math.round((100 * alias.length) / header.length) - aliasIndex / 100;
}

interface FieldAliases {
  key: string;
  type: ImportFieldType;
  aliases: string[];
}

const aliasCache = new Map<ImportKind, FieldAliases[]>();

/** Aliases of each field of a kind, the Spanish label first. */
function aliasesOf(kind: ImportKind): FieldAliases[] {
  let cached = aliasCache.get(kind);
  if (cached === undefined) {
    cached = importFields(kind).map((spec) => ({
      key: spec.key,
      type: spec.type,
      aliases: [...new Set([normalizeText(t(spec.labelKey)), ...spec.aliases])],
    }));
    aliasCache.set(kind, cached);
  }
  return cached;
}

/**
 * Normalized headers of a sale price: "Precio venta", "PVP", "P.V.P.", "Precio final",
 * "Precio público", "Contado", "Lista 1", "Mayorista". Loading one of them as the cost would
 * turn every margin into zero, so they are never suggested as a cost.
 */
const SALE_PRICE_HEADER =
  /(?:^| )(?:venta|ventas|pvp|p v p|final|publico|contado|mayorista|minorista|lista ?\d+)(?: |$)/;

/** A field the header must never be suggested for, even if one of its aliases matches. */
function isExcluded(kind: ImportKind, field: FieldAliases, header: string): boolean {
  if (field.type !== "cost") return false;
  if (SALE_PRICE_HEADER.test(header)) return true;
  // In a catalog of our own articles a bare "Precio" is usually the sale price; in a
  // supplier's list it is what we pay.
  return kind === "articles" && header === "precio";
}

function bestScore(header: string, aliases: readonly string[]): number {
  let best = 0;
  aliases.forEach((alias, index) => {
    best = Math.max(best, matchScore(header, alias, index));
  });
  return best;
}

/**
 * Proposes which column holds each field, comparing the headers with the field aliases
 * without accents, case or punctuation ("Cód.", "COD ART", "Precio s/IVA", "CUIT/DNI").
 * Every column goes to at most one field and every field to at most one column; the best
 * matches are assigned first. Fields with no matching header are left out for the user to map.
 */
export function suggestMapping<K extends ImportKind>(
  kind: K,
  headers: readonly string[],
): ColumnMapping<K> {
  const normalizedHeaders = headers.map(normalizeText);
  const candidates: { key: string; column: number; score: number; fieldIndex: number }[] = [];

  aliasesOf(kind).forEach((field, fieldIndex) => {
    const { key, aliases } = field;
    normalizedHeaders.forEach((header, column) => {
      if (header === "" || isExcluded(kind, field, header)) return;
      const score = bestScore(header, aliases);
      if (score > 0) candidates.push({ key, column, score, fieldIndex });
    });
  });

  candidates.sort(
    (a, b) => b.score - a.score || a.fieldIndex - b.fieldIndex || a.column - b.column,
  );

  const mapping: Record<string, number> = {};
  const usedColumns = new Set<number>();
  for (const candidate of candidates) {
    if (candidate.key in mapping || usedColumns.has(candidate.column)) continue;
    mapping[candidate.key] = candidate.column;
    usedColumns.add(candidate.column);
  }
  return mapping as ColumnMapping<K>;
}

const VAT_INCLUDED_HEADER =
  /(?:^| )(?:c iva|con iva|iva incl|iva incluido|iva inc|final)(?: |$)/;
const VAT_EXCLUDED_HEADER = /(?:^| )(?:s iva|sin iva|neto|mas iva)(?: |$)/;

/**
 * What a cost column title says about VAT: true for "Precio c/IVA", "con IVA", "IVA incl.",
 * "final"; false for "s/IVA", "sin IVA", "Neto", "+ IVA" written as "más IVA"; null when it
 * says nothing (or both), so the user has to answer.
 */
export function costIncludesVatFromHeader(header: string): boolean | null {
  const normalized = normalizeText(header);
  const included = VAT_INCLUDED_HEADER.test(normalized);
  const excluded = VAT_EXCLUDED_HEADER.test(normalized);
  if (included === excluded) return null;
  return included;
}

export interface SuggestedOptions {
  /**
   * Whether the costs of the file include VAT, read from the title of the cost column.
   * null = unknown (or the kind has no cost, or the cost is not mapped): ask the user, never
   * assume. Pass the answer to `normalizeRows` as `costsIncludeVat`.
   */
  costsIncludeVat: boolean | null;
}

/**
 * Companion of `suggestMapping`: the import options the headers suggest. `mapping` defaults
 * to the suggested one; pass the mapping the user ended up with to re-evaluate it.
 */
export function suggestOptions<K extends ImportKind>(
  kind: K,
  headers: readonly string[],
  mapping: ColumnMapping<K> = suggestMapping(kind, headers),
): SuggestedOptions {
  const columns = mapping as Readonly<Record<string, number | undefined>>;
  const costField = importFields(kind).find((spec) => spec.type === "cost");
  const column = costField === undefined ? undefined : columns[costField.key];
  const header = column === undefined ? undefined : headers[column];
  return { costsIncludeVat: header === undefined ? null : costIncludesVatFromHeader(header) };
}

export interface MappingProblems<K extends ImportKind = ImportKind> {
  /** Required fields without a column. */
  missingRequired: FieldKey<K>[];
  /** Groups of which at least one field needs a column and none has it. */
  missingOneOf: FieldKey<K>[][];
  /** Groups of fields pointing at the same column. */
  sameColumn: FieldKey<K>[][];
}

/** What stops a mapping from being used. All lists empty = the mapping is valid. */
export function validateMapping<K extends ImportKind>(
  kind: K,
  mapping: ColumnMapping<K>,
): MappingProblems<K> {
  const columns = mapping as Record<string, number | undefined>;
  const isMapped = (key: string) => {
    const column = columns[key];
    return column !== undefined && Number.isInteger(column) && column >= 0;
  };

  const missingRequired = importFields(kind)
    .filter((spec) => spec.required && !isMapped(spec.key))
    .map((spec) => spec.key as FieldKey<K>);

  const groups: readonly (readonly string[])[] = IMPORT_REQUIRE_ONE_OF[kind] ?? [];
  const missingOneOf = groups
    .filter((group) => !group.some(isMapped))
    .map((group) => [...group] as FieldKey<K>[]);

  const byColumn = new Map<number, FieldKey<K>[]>();
  for (const spec of importFields(kind)) {
    const column = columns[spec.key];
    if (column === undefined || !isMapped(spec.key)) continue;
    byColumn.set(column, [...(byColumn.get(column) ?? []), spec.key as FieldKey<K>]);
  }
  const sameColumn = [...byColumn.values()].filter((keys) => keys.length > 1);

  return { missingRequired, missingOneOf, sameColumn };
}

export function isMappingValid<K extends ImportKind>(kind: K, mapping: ColumnMapping<K>): boolean {
  const problems = validateMapping(kind, mapping);
  return (
    problems.missingRequired.length === 0 &&
    problems.missingOneOf.length === 0 &&
    problems.sameColumn.length === 0
  );
}

/** Normalized header -> per kind, the field it matches best (or null). */
const bestFieldCache = new Map<string, (string | null)[]>();

function bestFieldsOf(header: string): (string | null)[] {
  let cached = bestFieldCache.get(header);
  if (cached === undefined) {
    cached = IMPORT_KINDS.map((kind) => {
      let best: string | null = null;
      let bestValue = 0;
      for (const { key, aliases } of aliasesOf(kind)) {
        const score = bestScore(header, aliases);
        if (score > bestValue) {
          best = key;
          bestValue = score;
        }
      }
      return best;
    });
    if (bestFieldCache.size > 10_000) bestFieldCache.clear();
    bestFieldCache.set(header, cached);
  }
  return cached;
}

/**
 * How many distinct fields of one import kind the cells name, for the kind they fit best.
 * Four cells reading "Precio" count once, and so do "Código" and "Cód.". `parseFile` uses it
 * to find the header row below a title block and to choose the csv delimiter.
 */
export function countKnownHeaders(cells: readonly string[]): number {
  const fieldsByKind = IMPORT_KINDS.map(() => new Set<string>());
  for (const cell of cells) {
    const header = normalizeText(cell);
    if (header === "") continue;
    bestFieldsOf(header).forEach((field, kindIndex) => {
      if (field !== null) fieldsByKind[kindIndex]?.add(field);
    });
  }
  return Math.max(0, ...fieldsByKind.map((fields) => fields.size));
}

/** Field keys of a kind, in spec order. */
export function fieldKeys<K extends ImportKind>(kind: K): FieldKey<K>[] {
  return IMPORT_FIELDS[kind].map((spec) => spec.key) as FieldKey<K>[];
}
