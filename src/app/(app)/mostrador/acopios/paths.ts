// URLs of the stockpile screens (T17), in one place.

export const STOCKPILES_BASE_PATH = "/mostrador/acopios";

export function stockpilePath(customerId: number): string {
  return `${STOCKPILES_BASE_PATH}/${customerId}`;
}

/** "Por artículo" tab. */
export const STOCKPILES_BY_ARTICLE_PATH = `${STOCKPILES_BASE_PATH}?vista=articulos`;
