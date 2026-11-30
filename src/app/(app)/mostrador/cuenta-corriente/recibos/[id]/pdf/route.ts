import type { NextRequest } from "next/server";

import { parseRouteId } from "@/lib/params";
import { requireArea } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import {
  pdfErrorResponse,
  pdfTextResponse,
  receiptPdfFileName,
  renderReceiptPdf,
  toPrintableReceipt,
} from "@/server/pdf";
import { getReceipt } from "@/server/services/accounts";
import { getCompanySettings } from "@/server/services/company";

/**
 * `GET /mostrador/cuenta-corriente/recibos/<id>/pdf`: the A4 PDF of a receipt, inline. Counter
 * area (the proxy and `requireArea`): the warehouse never sees amounts.
 */
export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  await requireArea("counter");

  const id = parseRouteId((await params).id);
  if (id === null) return pdfTextResponse(404, "account.errors.receiptNotFound");
  const db = getDb();
  const receipt = await getReceipt(db, id);
  if (receipt === null) return pdfTextResponse(404, "account.errors.receiptNotFound");

  try {
    const printable = toPrintableReceipt(receipt, await getCompanySettings(db));
    const bytes = await renderReceiptPdf(printable);
    return new Response(bytes as Uint8Array<ArrayBuffer>, {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `inline; filename="${receiptPdfFileName(printable.number)}"`,
        "Cache-Control": "private, no-store",
      },
    });
  } catch (error) {
    const response = pdfErrorResponse(error);
    if (response !== null) return response;
    throw error;
  }
}
