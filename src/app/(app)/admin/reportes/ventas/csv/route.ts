import type { NextRequest } from "next/server";

import { t } from "@/i18n/es";
import { requireArea } from "@/server/auth/session";
import { getDb } from "@/server/db/client";

import { csvResponse, salesCsv } from "../../csv";
import { SALES_CSV_TABLES, type SalesCsvTable } from "../../paths";
import { resolveSalesView } from "../view";

/** One table of the sales report as CSV: `?tabla=dias|articulos|...` + the screen's filters. Admin only. */
export async function GET(request: NextRequest): Promise<Response> {
  await requireArea("admin");

  const { searchParams } = request.nextUrl;
  const table = searchParams.get("tabla") ?? "";
  if (!(SALES_CSV_TABLES as readonly string[]).includes(table)) {
    return new Response(t("reports.csv.notFound"), {
      status: 404,
      headers: { "Content-Type": "text/plain; charset=utf-8" },
    });
  }
  const db = getDb();
  const view = await resolveSalesView(db, searchParams);
  return csvResponse(await salesCsv(db, table as SalesCsvTable, view.filters));
}
