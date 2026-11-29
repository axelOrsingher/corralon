"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import type { DomainErrorCode } from "@/domain/errors";
import { t } from "@/i18n/es";
import { type ActionResult, domainFailure } from "@/lib/action-result";
import { requireArea } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import { createSupplier, type SupplierInput, updateSupplier } from "@/server/services/suppliers";

export type SupplierField = "legalName" | "taxId" | "email";

export type SaveSupplierResult = ActionResult<{ id: number }, SupplierField>;

const FIELD_BY_CODE: Partial<Record<DomainErrorCode, SupplierField>> = {
  legal_name_required: "legalName",
  invalid_email: "email",
  invalid_cuit: "taxId",
  duplicate_supplier_tax_id: "taxId",
};

const supplierIdSchema = z.number().int().positive().nullable();

const formSchema = z.object({
  legalName: z.string().max(200),
  taxId: z.string().max(30).nullish(),
  phone: z.string().max(60).nullish(),
  email: z.string().max(254).nullish(),
});

/**
 * Creates (`supplierId` null) or updates a supplier. The rules (valid CUIT, repeated CUIT)
 * live in the service; this only checks the shape of what the form posts.
 */
export async function saveSupplier(
  supplierId: number | null,
  formData: FormData,
): Promise<SaveSupplierResult> {
  const user = await requireArea("admin");

  const id = supplierIdSchema.safeParse(supplierId);
  const parsed = formSchema.safeParse(Object.fromEntries(formData));
  if (!id.success || !parsed.success) {
    return { ok: false, error: t("suppliers.form.invalidInput") };
  }
  const input: SupplierInput = parsed.data;

  try {
    const actor = { userId: user.id };
    const saved =
      id.data === null
        ? await createSupplier(getDb(), input, actor)
        : await updateSupplier(getDb(), id.data, input, actor);
    revalidatePath("/admin/proveedores");
    return { ok: true, id: saved.id };
  } catch (error) {
    return domainFailure(error, FIELD_BY_CODE);
  }
}
