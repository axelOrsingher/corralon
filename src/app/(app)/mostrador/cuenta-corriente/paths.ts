// URLs of the current account screens (T16), in one place.

export const ACCOUNT_BASE_PATH = "/mostrador/cuenta-corriente";

export function accountPath(customerId: number): string {
  return `${ACCOUNT_BASE_PATH}/${customerId}`;
}

export function registerPaymentPath(customerId: number): string {
  return `${ACCOUNT_BASE_PATH}/${customerId}/cobro`;
}

export function receiptPath(receiptId: number): string {
  return `${ACCOUNT_BASE_PATH}/recibos/${receiptId}`;
}

export function receiptPdfPath(receiptId: number): string {
  return `${ACCOUNT_BASE_PATH}/recibos/${receiptId}/pdf`;
}

/** Period filters travel as `?desde=YYYY-MM-DD&hasta=YYYY-MM-DD`. */
function periodQuery(period: { dateFrom?: string | null; dateTo?: string | null }): string {
  const params = new URLSearchParams();
  if (period.dateFrom) params.set("desde", period.dateFrom);
  if (period.dateTo) params.set("hasta", period.dateTo);
  const query = params.toString();
  return query ? `?${query}` : "";
}

export function accountPeriodPath(
  customerId: number,
  period: { dateFrom?: string | null; dateTo?: string | null },
): string {
  return `${accountPath(customerId)}${periodQuery(period)}`;
}

/**
 * The account page with its view options: a period (`?desde=&hasta=`), every movement
 * (`?todo=1`) and how many receipts to list (`?cobros=40`).
 */
export function accountPagePath(
  customerId: number,
  view: { dateFrom?: string | null; dateTo?: string | null; all?: boolean; receipts?: number },
): string {
  const params = new URLSearchParams();
  if (view.dateFrom) params.set("desde", view.dateFrom);
  if (view.dateTo) params.set("hasta", view.dateTo);
  if (view.all) params.set("todo", "1");
  if (view.receipts !== undefined) params.set("cobros", String(view.receipts));
  const query = params.toString();
  return `${accountPath(customerId)}${query ? `?${query}` : ""}`;
}

export function statementPdfPath(
  customerId: number,
  period: { dateFrom?: string | null; dateTo?: string | null } = {},
): string {
  return `${accountPath(customerId)}/resumen.pdf${periodQuery(period)}`;
}
