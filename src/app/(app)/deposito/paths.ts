// URLs of the warehouse screens (T18), in one place. Search params are in Spanish (the user
// sees them): `vista`, `q`, `pagina`, `fecha`, `filtro`.

export const WAREHOUSE_HOME_PATH = "/deposito";
export const DELIVERIES_PATH = "/deposito/entregas";
export const STOCK_PATH = "/deposito/stock";

export type DeliveriesTab = "pending" | "stockpiles" | "notes";

const TAB_PARAM: Record<DeliveriesTab, string | null> = {
  pending: null,
  stockpiles: "acopios",
  notes: "remitos",
};

export function deliveriesTabOf(value: string): DeliveriesTab {
  if (value === "acopios") return "stockpiles";
  if (value === "remitos") return "notes";
  return "pending";
}

/** A URL with its search params; empty values are left out. */
export function withParams(path: string, params: Record<string, string | number | null | undefined>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== null && value !== undefined && value !== "") search.set(key, String(value));
  }
  const text = search.toString();
  return text ? `${path}?${text}` : path;
}

export function deliveriesPath(tab: DeliveriesTab, params: Record<string, string | number | null | undefined> = {}): string {
  return withParams(DELIVERIES_PATH, { vista: TAB_PARAM[tab], ...params });
}

export function invoiceDeliveryPath(invoiceId: number): string {
  return `${DELIVERIES_PATH}/factura/${invoiceId}`;
}

export function stockpileDeliveryPath(customerId: number): string {
  return `${DELIVERIES_PATH}/acopios/${customerId}`;
}

export function deliveryNotePath(deliveryNoteId: number): string {
  return `${DELIVERIES_PATH}/remitos/${deliveryNoteId}`;
}

export function kardexPath(articleId: number): string {
  return `${STOCK_PATH}/${articleId}`;
}

/** `?pagina=` as a page number (1 when absent or invalid). */
export function pageParam(value: string): number {
  return Math.max(Number.parseInt(value, 10) || 1, 1);
}
