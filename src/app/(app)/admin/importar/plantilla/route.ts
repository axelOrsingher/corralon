import type { NextRequest } from "next/server";

import { buildTemplate } from "@/domain/import/templates";
import { t } from "@/i18n/es";
import { requireArea } from "@/server/auth/session";

import { kindFromSlug } from "../kinds";

/** Downloads the template of an import kind: `?tipo=articulos&formato=xlsx|csv`. Admin only. */
export async function GET(request: NextRequest): Promise<Response> {
  await requireArea("admin");

  const { searchParams } = request.nextUrl;
  const kind = kindFromSlug(searchParams.get("tipo"));
  const format = searchParams.get("formato") === "csv" ? "csv" : "xlsx";
  if (kind === null) {
    return new Response(t("importer.templateNotFound"), {
      status: 404,
      headers: { "Content-Type": "text/plain; charset=utf-8" },
    });
  }

  const template = await buildTemplate(kind, format);
  return new Response(template.bytes as Uint8Array<ArrayBuffer>, {
    headers: {
      "Content-Type": template.mimeType,
      "Content-Disposition": `attachment; filename="${template.fileName}"`,
      "Cache-Control": "no-store",
    },
  });
}
