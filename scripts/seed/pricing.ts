import {
  add,
  type DecimalInput,
  multiply,
  type PriceHistorySource,
  roundUnitPrice,
  toDecimal,
} from "../../src/domain";

/** 1 + pct / 100, exact. */
function factor(pct: DecimalInput) {
  return add("1", toDecimal(pct).dividedBy(100));
}

/** Price of a margin list: cost × (1 + margin %), rounded half-up to 2 decimals (DECISIONES 5, 33). */
export function marginPrice(cost: DecimalInput, marginPct: DecimalInput): string {
  return roundUnitPrice(multiply(cost, factor(marginPct)));
}

/** The cost an article had before an increase of `pct` percent left it at `cost`. */
export function costBeforeIncrease(cost: DecimalInput, pct: DecimalInput): string {
  return roundUnitPrice(toDecimal(cost).dividedBy(factor(pct)));
}

export interface CostEvent {
  at: Date;
  source: PriceHistorySource;
  /** Percent increase applied at this moment; null for the first load. */
  pct: string | null;
}

export interface CostStep {
  at: Date;
  source: PriceHistorySource;
  cost: string;
}

/**
 * Rebuilds the cost history of an article from its current cost: walks the events backwards
 * undoing each increase, so the last step is exactly `currentCost`. `events` must be sorted
 * from oldest to newest and start with the first load. An increase too small to change the
 * rounded cost is dropped.
 */
export function buildCostSteps(currentCost: string, events: readonly CostEvent[]): CostStep[] {
  const steps: CostStep[] = [];
  let cost = roundUnitPrice(currentCost);
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index];
    if (event === undefined) continue;
    if (event.pct === null) {
      steps.unshift({ at: event.at, source: event.source, cost });
      break;
    }
    const previous = costBeforeIncrease(cost, event.pct);
    if (previous === cost) continue;
    steps.unshift({ at: event.at, source: event.source, cost });
    cost = previous;
  }
  return steps;
}
