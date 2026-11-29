"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import type { DomainErrorCode } from "@/domain/errors";
import { tryParseLocalizedDecimal } from "@/domain/money";
import { VAT_RATES } from "@/domain/types";
import { t } from "@/i18n/es";
import { type ActionResult, domainFailure } from "@/lib/action-result";
import { ID_TEXT } from "@/lib/params";
import { requireArea } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import { type ArticleInput, createArticle, updateArticle } from "@/server/services/articles";
import { setArticlePrice } from "@/server/services/pricing";

const BASE_PATH = "/admin/articulos";

export type ArticleField =
  | "code"
  | "description"
  | "unitId"
  | "categoryId"
  | "supplierId"
  | "vatRate"
  | "cost";

export type SaveArticleResult = ActionResult<{ id: number }, ArticleField>;

const FIELD_BY_CODE: Partial<Record<DomainErrorCode, ArticleField>> = {
  article_code_required: "code",
  article_code_too_long: "code",
  article_code_taken: "code",
  article_description_required: "description",
  article_description_too_long: "description",
  unit_not_found: "unitId",
  category_not_found: "categoryId",
  supplier_not_found: "supplierId",
  unsupported_vat_rate: "vatRate",
  invalid_amount: "cost",
};

const idSchema = z.number().int().positive();
const idText = z.string().regex(ID_TEXT);
const optionalIdText = z.union([z.literal(""), idText]).nullish();

const articleFormSchema = z.object({
  code: z.string().max(100),
  description: z.string().max(500),
  unitId: idText,
  categoryId: optionalIdText,
  supplierId: optionalIdText,
  supplierCode: z.string().max(100).nullish(),
  vatRate: z.enum(VAT_RATES),
  cost: z.string().max(40),
  active: z.literal("on").nullish(),
});

/**
 * Text typed in a money input ("8.300,50", "8300.5") to the canonical decimal the services
 * take, or null when it is not a number. Range and decimals are validated by the service.
 */
function parseAmountText(text: string): string | null {
  return tryParseLocalizedDecimal(text)?.toFixed() ?? null;
}

/**
 * Creates (`articleId` null) or updates an article. The rules (unique code, valid cost, price
 * history, margin lists) live in the services; this only checks the shape of what the form posts.
 */
export async function saveArticle(
  articleId: number | null,
  formData: FormData,
): Promise<SaveArticleResult> {
  const user = await requireArea("admin");

  const id = idSchema.nullable().safeParse(articleId);
  const parsed = articleFormSchema.safeParse(Object.fromEntries(formData));
  if (!id.success || !parsed.success) {
    return { ok: false, error: t("articles.form.invalidInput") };
  }
  const form = parsed.data;
  const cost = parseAmountText(form.cost);
  if (cost === null) {
    return { ok: false, error: t("articles.form.invalidCost"), field: "cost" };
  }

  const input: ArticleInput = {
    code: form.code,
    description: form.description,
    unitId: Number(form.unitId),
    categoryId: form.categoryId ? Number(form.categoryId) : null,
    supplierId: form.supplierId ? Number(form.supplierId) : null,
    supplierCode: form.supplierCode ?? null,
    vatRate: form.vatRate,
    cost,
    // A new article is always active; the edit form posts the checkbox.
    active: id.data === null ? true : form.active === "on",
  };

  try {
    const actor = { userId: user.id };
    const saved =
      id.data === null
        ? await createArticle(getDb(), input, actor)
        : await updateArticle(getDb(), id.data, input, actor);
    revalidatePath(BASE_PATH);
    return { ok: true, id: saved.id };
  } catch (error) {
    return domainFailure(error, FIELD_BY_CODE);
  }
}

export type SaveFixedPriceResult = ActionResult<{ changed: boolean }>;

const fixedPriceSchema = z.object({
  articleId: idSchema,
  priceListId: idSchema,
  price: z.string().max(40),
});

/** Sets the price of an article in a `fixed` list (the service rejects margin lists). */
export async function saveFixedPrice(input: {
  articleId: number;
  priceListId: number;
  price: string;
}): Promise<SaveFixedPriceResult> {
  const user = await requireArea("admin");

  const parsed = fixedPriceSchema.safeParse(input);
  const price = parsed.success ? parseAmountText(parsed.data.price) : null;
  if (!parsed.success || price === null) {
    return { ok: false, error: t("prices.fixed.invalid") };
  }

  try {
    const change = await setArticlePrice(
      getDb(),
      { articleId: parsed.data.articleId, priceListId: parsed.data.priceListId, price },
      { userId: user.id },
    );
    revalidatePath(BASE_PATH);
    return { ok: true, changed: change !== null };
  } catch (error) {
    return domainFailure(error);
  }
}
