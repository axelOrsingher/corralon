import { toMoneyString, tryParseLocalizedDecimal } from "@/domain/money";
import { AGING_BUCKET_SLUGS, type AgingBucket, agingBucketFromSlug } from "@/domain/reports";
import { firstValue } from "@/lib/params";
import type { DebtorSort } from "@/server/services/reports";

// The debtors report's state lives in the URL (page and CSV route read it the same way):
// ?minimo=10.000&tramo=0-30|31-60|61-90|90&orden=antiguedad

type SearchParamsLike = Record<string, string | string[] | undefined> | URLSearchParams;

export interface DebtorsView {
  /** Canonical decimal, or null. */
  minBalance: string | null;
  /** As typed, to show it back in the input. */
  minBalanceText: string;
  minBalanceInvalid: boolean;
  bucket: AgingBucket | null;
  sort: DebtorSort;
}

export function resolveDebtorsView(params: SearchParamsLike): DebtorsView {
  const get =
    params instanceof URLSearchParams
      ? (name: string) => params.get(name) ?? ""
      : (name: string) => firstValue(params[name]);
  const minBalanceText = get("minimo").trim().slice(0, 30);
  const parsed = minBalanceText === "" ? null : tryParseLocalizedDecimal(minBalanceText);
  const valid = parsed !== null && !parsed.isNegative();
  return {
    minBalance: valid ? toMoneyString(parsed) : null,
    minBalanceText,
    minBalanceInvalid: minBalanceText !== "" && !valid,
    bucket: agingBucketFromSlug(get("tramo")),
    sort: get("orden") === "antiguedad" ? "age" : "balance",
  };
}

export function debtorsViewParams(view: DebtorsView): URLSearchParams {
  const params = new URLSearchParams();
  if (view.minBalance !== null) params.set("minimo", view.minBalanceText);
  if (view.bucket !== null) params.set("tramo", AGING_BUCKET_SLUGS[view.bucket]);
  if (view.sort === "age") params.set("orden", "antiguedad");
  return params;
}
