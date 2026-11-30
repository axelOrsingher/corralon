"use server";

import type { ActionResult } from "@/lib/action-result";
import {
  type StockpileDeliveryFormInput,
  type StockpileDeliveryResult,
  type VoidStockpileDeliveryInput,
  deliverStockpileFor,
  voidStockpileDeliveryFor,
} from "@/server/stockpile-delivery";

/**
 * "Entregar" from the counter (/mostrador/acopios). The warehouse (T18) gets its own thin action
 * under /deposito calling `deliverStockpileFor("warehouse", …)`.
 */
export async function deliverStockpileFromCounter(
  input: StockpileDeliveryFormInput,
): Promise<StockpileDeliveryResult> {
  return deliverStockpileFor("counter", input);
}

/** "Anular entrega" from the customer's stockpile page (counter and admin only). */
export async function voidStockpileDeliveryFromCounter(input: VoidStockpileDeliveryInput): Promise<ActionResult> {
  return voidStockpileDeliveryFor("counter", input);
}
