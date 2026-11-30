import { type Decimal, ZERO, roundMoney, toDecimal, toMoneyString } from "./money";
import { type DocumentItemInput, calculateDocumentTotals, normalizeVatRate } from "./totals";
import type { VatRate } from "./types";

/**
 * Line totals WITH VAT included, for documents that show final prices (B invoices and credit
 * notes, quotes for B customers). Display only: what is stored and sent to ARCA is still the
 * net subtotal per item and the VAT per rate (DECISIONES 29).
 *
 * The document VAT is computed per rate over the net base of that rate, so rounding each
 * line's `subtotal x (1 + rate)` separately can drift a few cents from the document total.
 * Here the lines of each rate are rounded and then the difference against `base + VAT` of
 * that rate is spread one cent at a time over the lines with the largest rounding remainder
 * (largest remainder method), so the lines of every rate add up exactly to that rate's
 * gross amount and all of them to the document total.
 *
 * Returns one amount per item, in the same order, as canonical money strings.
 */
export function vatIncludedLineTotals(items: readonly DocumentItemInput[]): string[] {
  const totals = calculateDocumentTotals(items);

  interface Line {
    index: number;
    rounded: Decimal;
    remainder: Decimal;
  }
  const linesByRate = new Map<VatRate, Line[]>();
  totals.items.forEach((item, index) => {
    const exact = toDecimal(item.subtotal).times(toDecimal(item.vatRate).dividedBy(100).plus(1));
    const rounded = roundMoney(exact);
    const lines = linesByRate.get(item.vatRate) ?? [];
    lines.push({ index, rounded, remainder: exact.minus(rounded) });
    linesByRate.set(item.vatRate, lines);
  });

  const result: Decimal[] = totals.items.map(() => ZERO);
  for (const breakdown of totals.vatBreakdown) {
    const lines = linesByRate.get(normalizeVatRate(breakdown.vatRate)) ?? [];
    const target = toDecimal(breakdown.netAmount).plus(breakdown.vatAmount);
    const roundedSum = lines.reduce((acc, line) => acc.plus(line.rounded), ZERO);
    // Whole cents to move; positive means the rounded lines fall short of the target.
    let cents = Math.round(target.minus(roundedSum).times(100).toNumber());
    // Lines that lost the most to rounding get the missing cents first (and the other way
    // around for an excess); ties keep the item order so the result is deterministic.
    const order = [...lines].sort((a, b) =>
      cents >= 0
        ? b.remainder.comparedTo(a.remainder) || a.index - b.index
        : a.remainder.comparedTo(b.remainder) || a.index - b.index,
    );
    const step = cents >= 0 ? toDecimal("0.01") : toDecimal("-0.01");
    for (const line of lines) result[line.index] = line.rounded;
    for (let i = 0; cents !== 0 && order.length > 0; i = (i + 1) % order.length) {
      const line = order[i]!;
      result[line.index] = result[line.index]!.plus(step);
      cents += cents > 0 ? -1 : 1;
    }
  }
  return result.map((value) => toMoneyString(value));
}
