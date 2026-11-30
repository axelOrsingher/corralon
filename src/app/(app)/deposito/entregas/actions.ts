"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { documentPdfPath } from "@/domain/document-pdf";
import { formatQuantity, tryParseLocalizedDecimal } from "@/domain/money";
import { t } from "@/i18n/es";
import { type ActionResult, domainFailure } from "@/lib/action-result";
import { clientRequestIdSchema } from "@/lib/request-id";
import { requireArea } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import { issueDeliveryNote } from "@/server/services/documents";
import { getInvoiceForDelivery, getWarehouseDeliveryNote } from "@/server/services/warehouse";
import {
  type StockpileDeliveryFormInput,
  type StockpileDeliveryResult,
  deliverStockpileFor,
} from "@/server/stockpile-delivery";

// Server actions of /deposito/entregas (T18). Every result carries quantities and numbers only:
// the warehouse never receives a price, amount or balance (tested in actions.test.ts).

const idSchema = z.number().int().positive().max(999_999_999);

const deliverInvoiceSchema = z.object({
  invoiceId: idSchema,
  lines: z
    .array(z.object({ itemId: idSchema, quantity: z.string().trim().min(1).max(40) }))
    .min(1)
    .max(500),
  notes: z.string().max(1000).optional(),
  /** Minted by the form once per delivery and resent on a retry (DECISIONES 79). */
  clientRequestId: clientRequestIdSchema,
});

export type DeliverInvoiceInput = z.infer<typeof deliverInvoiceSchema>;

export type DeliverInvoiceResult = ActionResult<{
  id: number;
  /** "0003-00000042". */
  number: string;
  pdfPath: string;
  /** Spanish warnings, quantities only (articles left below zero). */
  warnings: string[];
  /** The request id had already been registered: this is THAT delivery note, nothing new moved. */
  reused: boolean;
}>;

/** Paths whose data a delivery changes. */
const REVALIDATE = ["/deposito", "/mostrador/comprobantes", "/mostrador/acopios"] as const;

/**
 * "Entregar" a pending invoice: a delivery note from it for the chosen quantities. The service
 * re-checks each line against the whole chain under the chain lock (DECISIONES 49), so another
 * device delivering at the same time cannot take out more than was invoiced; the same
 * `clientRequestId` (a second tap, a retry after a network error) returns the delivery note
 * already issued (`reused`) instead of a second one.
 */
export async function deliverInvoiceAction(input: DeliverInvoiceInput): Promise<DeliverInvoiceResult> {
  const user = await requireArea("warehouse");
  const parsed = deliverInvoiceSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: t("warehouse.deliver.invalidInput") };
  const form = parsed.data;

  const selection: { originItemId: number; quantity: string }[] = [];
  for (const line of form.lines) {
    const quantity = tryParseLocalizedDecimal(line.quantity);
    if (quantity === null || !quantity.greaterThan(0) || quantity.decimalPlaces() > 3) {
      return { ok: false, error: t("domainErrors.invalid_quantity") };
    }
    selection.push({ originItemId: line.itemId, quantity: quantity.toFixed() });
  }

  const db = getDb();
  const invoice = await getInvoiceForDelivery(db, form.invoiceId);
  if (invoice === null || invoice.status !== "authorized" || invoice.isStockpile) {
    return { ok: false, error: t("warehouse.deliver.notAvailable") };
  }
  try {
    const note = await issueDeliveryNote(
      db,
      {
        originId: invoice.invoiceId,
        selection,
        notes: form.notes?.trim() ? form.notes : null,
        clientRequestId: form.clientRequestId,
      },
      { userId: user.id },
    );
    for (const path of REVALIDATE) revalidatePath(path, "layout");
    const issued = await getWarehouseDeliveryNote(db, note.id);
    return {
      ok: true,
      id: note.id,
      number: issued?.number ?? "",
      pdfPath: documentPdfPath(note.id),
      warnings: note.stockWarnings.map((warning) =>
        t("stock.negativeStockWarning", {
          code: warning.articleCode,
          description: warning.description,
          stock: formatQuantity(warning.stock),
        }),
      ),
      reused: note.reused === true,
    };
  } catch (error) {
    return domainFailure(error);
  }
}

/** "Entregar" a stockpile from the warehouse (/deposito/entregas/acopios/<cliente>). */
export async function deliverStockpileFromWarehouse(
  input: StockpileDeliveryFormInput,
): Promise<StockpileDeliveryResult> {
  return deliverStockpileFor("warehouse", input);
}
