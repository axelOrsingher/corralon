"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { MONOTAX_INVOICE_LETTERS, type MonotaxInvoiceLetter } from "@/domain/types";
import { t } from "@/i18n/es";
import { type ActionResult, domainFailure } from "@/lib/action-result";
import { requireArea } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import { setMonotaxInvoiceLetter } from "@/server/services/company";

export type SaveMonotaxLetterResult = ActionResult<{ letter: MonotaxInvoiceLetter }>;

const letterSchema = z.object({ letter: z.enum(MONOTAX_INVOICE_LETTERS) });

/** Changes the letter of the invoices issued to monotax customers (DECISIONES 19). Audited. */
export async function saveMonotaxInvoiceLetter(
  formData: FormData,
): Promise<SaveMonotaxLetterResult> {
  const user = await requireArea("admin");

  const parsed = letterSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) {
    return { ok: false, error: t("settings.monotaxLetter.invalidInput") };
  }

  try {
    const settings = await setMonotaxInvoiceLetter(getDb(), parsed.data, { userId: user.id });
    revalidatePath("/admin/configuracion");
    return { ok: true, letter: settings.monotaxInvoiceLetter };
  } catch (error) {
    return domainFailure(error);
  }
}
