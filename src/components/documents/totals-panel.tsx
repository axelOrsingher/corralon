import { formatMoney, formatPercentage } from "@/domain/money";
import type { DocumentTotals } from "@/domain/totals";
import { t } from "@/i18n/es";

import type { PriceConvention } from "./editor-state";

/**
 * Live totals. A customers: net, VAT per rate and total. B customers: the total with VAT
 * included and the VAT it contains (Ley 27.743), like the printed B invoice.
 */
export function TotalsPanel({
  totals,
  convention,
  invalid,
}: {
  totals: DocumentTotals | null;
  convention: PriceConvention;
  /** A line has an error: totals wait for it. */
  invalid: boolean;
}) {
  if (totals === null) {
    return (
      <div className="rounded-xl bg-muted/50 p-4 text-sm text-muted-foreground" aria-live="polite">
        {invalid ? t("counter.totals.invalid") : t("counter.totals.empty")}
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-1.5 rounded-xl bg-muted/50 p-4 text-sm" aria-live="polite">
      {convention === "net" ? (
        <>
          <div className="flex justify-between gap-4">
            <span className="text-muted-foreground">{t("counter.totals.net")}</span>
            <span className="tabular-nums">{formatMoney(totals.netAmount)}</span>
          </div>
          {totals.vatBreakdown.map((line) => (
            <div key={line.vatRate} className="flex justify-between gap-4">
              <span className="text-muted-foreground">
                {t("counter.totals.vat", { rate: formatPercentage(line.vatRate) })}
              </span>
              <span className="tabular-nums">{formatMoney(line.vatAmount)}</span>
            </div>
          ))}
        </>
      ) : (
        <p className="text-xs text-muted-foreground">{t("counter.totals.vatIncluded")}</p>
      )}
      <div className="mt-1 flex items-baseline justify-between gap-4 border-t pt-2">
        <span className="font-medium">{t("counter.totals.total")}</span>
        <span className="text-2xl font-semibold tabular-nums">{formatMoney(totals.total)}</span>
      </div>
      {convention === "gross" ? (
        <div className="flex justify-between gap-4 text-xs text-muted-foreground">
          <span>{t("counter.totals.vatContained")}</span>
          <span className="tabular-nums">{formatMoney(totals.vatAmount)}</span>
        </div>
      ) : null}
    </div>
  );
}
