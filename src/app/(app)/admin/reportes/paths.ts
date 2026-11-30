// URLs of the admin reports (T20), in one place.

export const REPORTS_BASE_PATH = "/admin/reportes";
export const SALES_REPORT_PATH = `${REPORTS_BASE_PATH}/ventas`;
export const SALES_CSV_PATH = `${SALES_REPORT_PATH}/csv`;
export const DEBTORS_REPORT_PATH = `${REPORTS_BASE_PATH}/deudores`;
export const DEBTORS_CSV_PATH = `${DEBTORS_REPORT_PATH}/csv`;

/** Tables of the sales report that export to CSV (`?tabla=`). */
export const SALES_CSV_TABLES = ["dias", "articulos", "rubros", "clientes", "formas", "vendedores"] as const;
export type SalesCsvTable = (typeof SALES_CSV_TABLES)[number];

export function withQuery(path: string, params: URLSearchParams): string {
  const query = params.toString();
  return query ? `${path}?${query}` : path;
}
