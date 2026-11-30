import type { NextRequest } from "next/server";

import { canSeeDocumentPdf } from "@/domain/document-pdf";
import { parseRouteId } from "@/lib/params";
import { requireUser } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import {
  buildDocumentPdf,
  pdfErrorResponse,
  pdfFileName,
  pdfTextResponse,
  renderDocumentPdf,
} from "@/server/pdf";
import { getDocument } from "@/server/services/documents";

/**
 * `GET /documentos/<id>/pdf`: the A4 PDF of a quote, delivery note, invoice or credit note,
 * inline. Outside the three areas, so the proxy only asks for a session; the role rule is
 * `canSeeDocumentPdf`. An invoice without CAE answers 409 (it does not exist for the customer);
 * a business rule that stops the printout answers 422 (`pdfErrorResponse`).
 */
export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const user = await requireUser();

  const id = parseRouteId((await params).id);
  if (id === null) return pdfTextResponse(404, "pdf.errors.not_found");

  const db = getDb();
  const document = await getDocument(db, id);
  if (document === null) return pdfTextResponse(404, "pdf.errors.not_found");
  // 404 rather than 403: a warehouse user does not learn which ids are invoices.
  if (!canSeeDocumentPdf(user.role, document.type)) {
    return pdfTextResponse(404, "pdf.errors.not_found");
  }

  try {
    const printable = await buildDocumentPdf(db, document);
    const bytes = await renderDocumentPdf(printable);
    return new Response(bytes as Uint8Array<ArrayBuffer>, {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `inline; filename="${pdfFileName(printable)}"`,
        "Cache-Control": "private, no-store",
      },
    });
  } catch (error) {
    const response = pdfErrorResponse(error);
    if (response !== null) return response;
    throw error;
  }
}
