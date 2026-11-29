import { normalizeText } from "./text";

/**
 * Resolution of the names a file uses for existing records (categories, suppliers, price
 * lists) to their ids. Lives in one place so the diff and the writes can never disagree:
 * the diff returns the id, the service writes that id (DECISIONES 47).
 */

export interface NamedEntity {
  id: number;
  name: string;
}

export type NameLookup =
  | { status: "found"; id: number; name: string }
  /** More than one existing record has that name after `normalizeText`. */
  | { status: "ambiguous"; names: string[] }
  /** Does not exist: the import creates it (only categories and suppliers). */
  | { status: "new"; name: string };

/** Company-type suffixes a supplier name may carry or not: "Acme S.A." is "Acme". */
const LEGAL_SUFFIX = /(?:^|\s)(?:s\s?a\s?s|s\s?r\s?l|s\s?a\s?i\s?c|s\s?a\s?c\s?i|s\s?a|s\s?h|s\s?c)$/;

/** `normalizeText` without the legal suffix and without spaces: "ACME S.R.L." -> "acme". */
export function looseNameKey(name: string): string {
  return normalizeText(name).replace(LEGAL_SUFFIX, "").replace(/\s+/g, "");
}

/** Levenshtein distance, giving up (returns `max + 1`) as soon as it exceeds `max`. */
export function editDistance(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i += 1) {
    const current = [i];
    let rowMin = i;
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      const value = Math.min(previous[j]! + 1, current[j - 1]! + 1, previous[j - 1]! + cost);
      current.push(value);
      rowMin = Math.min(rowMin, value);
    }
    if (rowMin > max) return max + 1;
    previous = current;
  }
  return previous[b.length]!;
}

/** Names longer than this (loose key) are also compared by edit distance. */
const MIN_LENGTH_FOR_DISTANCE = 5;
const MAX_DISTANCE = 2;

/**
 * Whether a name the import would create looks like an existing one: equal once punctuation,
 * spaces and legal suffixes are gone, or at most 2 edits apart when longer than 5 characters.
 */
export function namesLookAlike(candidate: string, existing: string): boolean {
  const a = looseNameKey(candidate);
  const b = looseNameKey(existing);
  if (a === "" || b === "") return false;
  if (a === b) return true;
  return a.length > MIN_LENGTH_FOR_DISTANCE && editDistance(a, b, MAX_DISTANCE) <= MAX_DISTANCE;
}

/** Names compared without case, accents or punctuation (`normalizeText`). */
export class NameIndex {
  private readonly groups = new Map<string, NamedEntity[]>();
  private readonly entities: readonly NamedEntity[];
  private readonly addedByKey = new Map<string, string>();
  private readonly similarByName = new Map<string, string[]>();
  /** Names the file uses that do not exist, in order of first appearance. */
  readonly added: string[] = [];

  constructor(entities: readonly NamedEntity[]) {
    this.entities = entities;
    for (const entity of entities) {
      const key = normalizeText(entity.name);
      this.groups.set(key, [...(this.groups.get(key) ?? []), entity]);
    }
  }

  /** Existing records only: `null` when there is none with that name. */
  find(name: string): Exclude<NameLookup, { status: "new" }> | null {
    const group = this.groups.get(normalizeText(name)) ?? [];
    if (group.length > 1) return { status: "ambiguous", names: group.map((entity) => entity.name) };
    const [entity] = group;
    return entity === undefined ? null : { status: "found", id: entity.id, name: entity.name };
  }

  /** Like `find`, but a name that does not exist is registered as one to create. */
  resolve(name: string): NameLookup {
    const found = this.find(name);
    if (found !== null) return found;
    const key = normalizeText(name);
    const spelling = this.addedByKey.get(key);
    if (spelling !== undefined) return { status: "new", name: spelling };
    this.addedByKey.set(key, name);
    this.added.push(name);
    const similar = this.entities
      .filter((entity) => namesLookAlike(name, entity.name))
      .map((entity) => entity.name);
    if (similar.length > 0) this.similarByName.set(name, similar);
    return { status: "new", name };
  }

  /** Existing names that look like a name registered as new (empty if none). */
  similarTo(name: string): string[] {
    return this.similarByName.get(name) ?? [];
  }
}
