// Parsing of what arrives in URLs and forms: route segments, search params, id fields.

/**
 * A database id written as text: a positive integer of up to 9 digits (fits an `integer`
 * column), no sign, no leading zeros. The one rule for `[id]` segments, `?rubro=` style
 * filters and id fields posted by forms.
 */
export const ID_TEXT = /^[1-9]\d{0,8}$/;

/** `ID_TEXT` without anchors, to compose other patterns (`list:<id>`). */
export const ID_TEXT_SOURCE = ID_TEXT.source.slice(1, -1);

/** Id from a `[id]` route segment or a search param: a positive integer, or null for anything else. */
export function parseRouteId(segment: string): number | null {
  if (!ID_TEXT.test(segment)) return null;
  return Number(segment);
}

/** A search param as one string: the first value when repeated, "" when absent. */
export function firstValue(value: string | string[] | undefined): string {
  return (Array.isArray(value) ? value[0] : value) ?? "";
}
