import "server-only";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { t } from "@/i18n/es";
import type { Db } from "@/server/db/types";

import { DOCUMENTS_BASE_PATH, documentPath } from "./paths";
import { type ShareLinks, shareLinksFor } from "./share";

// Shared by the counter's server actions (nuevo/actions.ts, comprobantes/actions.ts, T14).

export const idSchema = z.number().int().positive().max(999_999_999);

export { clientRequestIdSchema } from "@/lib/request-id";

export function invalidInput() {
  return { ok: false as const, error: t("counter.errors.invalidInput") };
}

/** Screens that show documents, balances or customers after a write. */
export function revalidateDocuments() {
  revalidatePath(DOCUMENTS_BASE_PATH, "layout");
  revalidatePath("/mostrador/cuenta-corriente", "layout");
  revalidatePath("/mostrador/clientes", "layout");
  revalidatePath("/mostrador/acopios", "layout");
}

/**
 * After a document is committed nothing may throw back to the screen (it would look like the
 * write failed and invite a second one). Runs `work`; a failure is logged and becomes a Spanish
 * warning on the success result.
 */
export async function afterCommit<T>(
  label: string,
  warnings: string[],
  fallback: T,
  work: () => Promise<T>,
): Promise<T> {
  try {
    return await work();
  } catch (error) {
    console.error(`counter action, after commit (${label})`, error);
    warnings.push(t("counter.warnings.afterCommit"));
    return fallback;
  }
}

/** Revalidation is best effort after a commit. */
export function revalidateAfterCommit(warnings: string[]): void {
  try {
    revalidateDocuments();
  } catch (error) {
    console.error("counter action, revalidate after commit", error);
    warnings.push(t("counter.warnings.afterCommit"));
  }
}

/** Links of a committed document; when they cannot be read, the detail link only (and a warning). */
export async function shareLinksAfterCommit(db: Db, documentId: number, warnings: string[]): Promise<ShareLinks> {
  return afterCommit(
    "share links",
    warnings,
    {
      pointOfSale: 0,
      detailHref: documentPath(documentId),
      pdfHref: null,
      pdfUnavailable: t("counter.warnings.linksUnavailable"),
      whatsapp: { href: null, disabledReason: t("counter.warnings.linksUnavailable") },
    },
    () => shareLinksFor(db, documentId),
  );
}
