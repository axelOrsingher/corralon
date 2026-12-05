import { type DecimalInput, toDecimal } from "./money";
import type { DocumentStatus, DocumentType } from "./types";

/**
 * A DERIVED display state of an issued quote, computed from its chain every time (nothing is
 * stored, T21): "Facturado" when every line is invoiced in full (invoices minus credit notes,
 * through delivery notes too), "Facturado parcial" when something is. The stored status stays
 * `issued`.
 */
export type QuoteProgress = "invoiced" | "partly_invoiced";

export function quoteProgress(
  type: DocumentType,
  status: DocumentStatus,
  lines: readonly { quantity: DecimalInput; invoiced: DecimalInput }[],
): QuoteProgress | null {
  if (type !== "quote" || status !== "issued" || lines.length === 0) return null;
  const invoiced = lines.map((line) => ({ quantity: toDecimal(line.quantity), invoiced: toDecimal(line.invoiced) }));
  if (invoiced.every((line) => line.invoiced.greaterThanOrEqualTo(line.quantity))) return "invoiced";
  if (invoiced.some((line) => line.invoiced.greaterThan(0))) return "partly_invoiced";
  return null;
}
