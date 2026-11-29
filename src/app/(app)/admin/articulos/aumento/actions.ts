"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { tryParsePercentage } from "@/domain/money";
import { t } from "@/i18n/es";
import { type ActionFailure, type ActionResult, domainFailure } from "@/lib/action-result";
import { ID_TEXT, ID_TEXT_SOURCE } from "@/lib/params";
import { requireArea } from "@/server/auth/session";
import { getDb } from "@/server/db/client";
import {
  applyBulkIncrease,
  type BulkIncreaseInput,
  type BulkIncreaseRow,
  type BulkIncreaseTotals,
  previewBulkIncrease,
} from "@/server/services/pricing";

/** Rows of the preview sent to the browser; the totals always cover every matched article. */
const PREVIEW_ROWS_LIMIT = 200;

/** What the bulk increase form posts: the raw text of each control. */
export type BulkIncreaseFormValues = {
  /** As typed: "7,5", "-3". */
  percentage: string;
  /** "cost" or "list:<price list id>". */
  target: string;
  /** Supplier id, or "" for all. */
  supplierId: string;
  /** Category id, or "" for all. */
  categoryId: string;
};

export type BulkIncreaseField = "percentage" | "target";

export type BulkPreviewData = {
  /** Canonical percentage that was computed ("7.5"). */
  percentage: string;
  /** Columns of the preview: the lists whose prices this change can move. */
  lists: { id: number; name: string }[];
  /** True when the cost itself is what changes (and is shown as a column). */
  showsCost: boolean;
  /** First `PREVIEW_ROWS_LIMIT` rows, sorted by code. */
  rows: BulkIncreaseRow[];
  totals: BulkIncreaseTotals;
  /** State the preview was computed from; the confirmation sends it back (DECISIONES 43). */
  fingerprint: string;
};

export type BulkPreviewResult = ActionResult<{ preview: BulkPreviewData }, BulkIncreaseField>;
export type BulkApplyResult = ActionResult<{ totals: BulkIncreaseTotals }, BulkIncreaseField>;

const optionalId = z.union([z.literal(""), z.string().regex(ID_TEXT)]);
const LIST_TARGET = new RegExp(`^list:${ID_TEXT_SOURCE}$`);

/** A preview fingerprint: SHA-256 in hex. */
const FINGERPRINT = /^[0-9a-f]{64}$/;

const formSchema = z.object({
  percentage: z.string().trim().min(1).max(20),
  target: z.union([z.literal("cost"), z.string().regex(LIST_TARGET)]),
  supplierId: optionalId,
  categoryId: optionalId,
});

/** Shape check only: ranges, existence of the filters and list type are checked by the service. */
function parseForm(
  values: BulkIncreaseFormValues,
): { ok: true; input: BulkIncreaseInput } | ActionFailure<BulkIncreaseField> {
  const parsed = formSchema.safeParse(values);
  if (!parsed.success) {
    return { ok: false, error: t("prices.bulk.invalidInput") };
  }
  // "7,5" and "7.5" are both 7.5: a percentage has no thousands separator.
  const percentage = tryParsePercentage(parsed.data.percentage);
  if (percentage === null) {
    return { ok: false, error: t("prices.bulk.invalidPercentage"), field: "percentage" };
  }
  const { target, supplierId, categoryId } = parsed.data;
  return {
    ok: true,
    input: {
      percentage: percentage.toFixed(),
      target:
        target === "cost"
          ? { type: "cost" }
          : { type: "price_list", priceListId: Number(target.slice("list:".length)) },
      supplierId: supplierId === "" ? null : Number(supplierId),
      categoryId: categoryId === "" ? null : Number(categoryId),
    },
  };
}

const FIELD_BY_CODE = {
  invalid_percentage: "percentage",
  price_list_not_found: "target",
  price_list_not_fixed: "target",
} as const;

/** Computes what the increase would do. Writes nothing. */
export async function previewBulkIncreaseAction(
  values: BulkIncreaseFormValues,
): Promise<BulkPreviewResult> {
  await requireArea("admin");

  const form = parseForm(values);
  if (!form.ok) return form;

  try {
    const preview = await previewBulkIncrease(getDb(), form.input);
    const target = preview.target;
    return {
      ok: true,
      preview: {
        percentage: preview.percentage,
        lists: preview.lists
          .filter((list) =>
            target.type === "cost" ? list.type === "margin" : list.id === target.priceListId,
          )
          .map((list) => ({ id: list.id, name: list.name })),
        showsCost: target.type === "cost",
        rows: preview.rows.slice(0, PREVIEW_ROWS_LIMIT),
        totals: preview.totals,
        fingerprint: preview.fingerprint,
      },
    };
  } catch (error) {
    return domainFailure(error, FIELD_BY_CODE);
  }
}

/**
 * Applies the increase. Only the form values travel from the browser: every amount is
 * recomputed by the service inside the transaction that writes them.
 */
export async function applyBulkIncreaseAction(
  values: BulkIncreaseFormValues,
  fingerprint: string,
): Promise<BulkApplyResult> {
  const user = await requireArea("admin");

  const form = parseForm(values);
  if (!form.ok) return form;
  if (!FINGERPRINT.test(fingerprint)) {
    return { ok: false, error: t("prices.bulk.invalidInput") };
  }

  try {
    const applied = await applyBulkIncrease(
      getDb(),
      form.input,
      { userId: user.id },
      fingerprint,
    );
    revalidatePath("/admin/articulos");
    return { ok: true, totals: applied.totals };
  } catch (error) {
    return domainFailure(error, FIELD_BY_CODE);
  }
}
