import type { NextRequest } from "next/server";

import { businessDate } from "@/domain/dates";
import { parseRouteId } from "@/lib/params";
import { requireArea } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import {
  pdfErrorResponse,
  pdfTextResponse,
  renderStatementPdf,
  statementPdfFileName,
  toPrintableStatement,
} from "@/server/pdf";
import {
  STATEMENT_PDF_MAX_ENTRIES,
  getAccountStatement,
  getCustomerAccountSummary,
  listOpenInvoices,
} from "@/server/services/accounts";
import { getCompanySettings } from "@/server/services/company";
import { getCustomer } from "@/server/services/customers";

/**
 * `GET /mostrador/cuenta-corriente/<id>/resumen.pdf?desde=&hasta=`: the customer's account
 * statement ("resumen de cuenta") as an A4 PDF, inline: movements of the period with running
 * balance, opening and closing balance, and the open invoices. Counter area (the proxy and
 * `requireArea`). An invalid date filter answers 422 with its message.
 */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  await requireArea("counter");

  const id = parseRouteId((await params).id);
  if (id === null) return pdfTextResponse(404, "account.errors.notFound");
  const db = getDb();
  const customer = await getCustomer(db, id);
  if (customer === null) return pdfTextResponse(404, "account.errors.notFound");

  try {
    const search = request.nextUrl.searchParams;
    const today = businessDate();
    const statement = await getAccountStatement(db, id, {
      dateFrom: search.get("desde"),
      dateTo: search.get("hasta"),
      // A period without limits is allowed, but the PDF stops at the most recent lines (the
      // opening balance sums the rest and the PDF says so).
      maxEntries: STATEMENT_PDF_MAX_ENTRIES,
    });
    const summary = await getCustomerAccountSummary(db, id, { today });
    const printable = toPrintableStatement(
      statement,
      await listOpenInvoices(db, id, { today }),
      summary?.position ?? { openTotal: "0.00", customerCredit: "0.00", undocumentedDebt: "0.00" },
      {
        name: customer.legalName,
        docType: customer.docType,
        docNumber: customer.docNumber,
        vatCondition: customer.vatCondition,
        address: customer.address,
      },
      await getCompanySettings(db),
      today,
    );
    const bytes = await renderStatementPdf(printable);
    return new Response(bytes as Uint8Array<ArrayBuffer>, {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `inline; filename="${statementPdfFileName(id, today)}"`,
        "Cache-Control": "private, no-store",
      },
    });
  } catch (error) {
    const response = pdfErrorResponse(error);
    if (response !== null) return response;
    throw error;
  }
}
