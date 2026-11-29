"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import type { DomainErrorCode } from "@/domain/errors";
import { CUSTOMER_DOC_TYPES, VAT_CONDITIONS } from "@/domain/types";
import { t } from "@/i18n/es";
import { type ActionResult, domainFailure } from "@/lib/action-result";
import { ID_TEXT } from "@/lib/params";
import { requireArea } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import { createCustomer, type CustomerInput, updateCustomer } from "@/server/services/customers";

export type CustomerField =
  | "legalName"
  | "vatCondition"
  | "docType"
  | "docNumber"
  | "email"
  | "priceListId"
  | "active";

export type SaveCustomerResult = ActionResult<{ id: number }, CustomerField>;

const FIELD_BY_CODE: Partial<Record<DomainErrorCode, CustomerField>> = {
  legal_name_required: "legalName",
  generic_customer_name_reserved: "legalName",
  invalid_email: "email",
  cuit_required: "docNumber",
  invalid_cuit: "docNumber",
  invalid_dni: "docNumber",
  duplicate_doc_number: "docNumber",
  doc_type_required: "docType",
  price_list_not_found: "priceListId",
};

const optionalText = (max: number) => z.string().max(max).nullish();

const customerIdSchema = z.number().int().positive().nullable();

const formSchema = z.object({
  legalName: z.string().max(200),
  vatCondition: z.enum(VAT_CONDITIONS),
  docType: z.union([z.enum(CUSTOMER_DOC_TYPES), z.literal("")]).nullish(),
  docNumber: optionalText(30),
  address: optionalText(300),
  phone: optionalText(60),
  email: optionalText(254),
  priceListId: z.union([z.literal(""), z.string().regex(ID_TEXT)]).nullish(),
  active: z.literal("on").nullish(),
});

/**
 * Creates (`customerId` null) or updates a customer. The business rules (valid CUIT, document
 * required by the VAT condition, duplicates, generic customer) live in the service; this only
 * checks the shape of what the form posts.
 */
export async function saveCustomer(
  customerId: number | null,
  formData: FormData,
): Promise<SaveCustomerResult> {
  const user = await requireArea("counter");

  const id = customerIdSchema.safeParse(customerId);
  const parsed = formSchema.safeParse(Object.fromEntries(formData));
  if (!id.success || !parsed.success) {
    return { ok: false, error: t("customers.form.invalidInput") };
  }
  const form = parsed.data;

  const input: CustomerInput = {
    legalName: form.legalName,
    vatCondition: form.vatCondition,
    docType: form.docType || null,
    docNumber: form.docNumber ?? null,
    address: form.address,
    phone: form.phone,
    email: form.email,
    priceListId: form.priceListId ? Number(form.priceListId) : null,
    // A new customer is always active; the edit form posts the checkbox.
    active: id.data === null ? true : form.active === "on",
  };

  try {
    const actor = { userId: user.id };
    const saved =
      id.data === null
        ? await createCustomer(getDb(), input, actor)
        : await updateCustomer(getDb(), id.data, input, actor);
    revalidatePath("/mostrador/clientes");
    return { ok: true, id: saved.id };
  } catch (error) {
    return domainFailure(error, FIELD_BY_CODE);
  }
}
