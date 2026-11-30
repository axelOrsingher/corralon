import type { NextRequest } from "next/server";

import { requireArea } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import { getDebtorsReport } from "@/server/services/reports";

import { csvResponse, debtorsCsv } from "../../csv";
import { resolveDebtorsView } from "../view";

/** The debtors report as CSV, with the screen's filters and order. Admin only. */
export async function GET(request: NextRequest): Promise<Response> {
  await requireArea("admin");

  const view = resolveDebtorsView(request.nextUrl.searchParams);
  const report = await getDebtorsReport(getDb(), {
    minBalance: view.minBalance,
    bucket: view.bucket,
    sort: view.sort,
  });
  return csvResponse(debtorsCsv(report));
}
