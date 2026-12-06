import { toDecimal } from "./money";

/**
 * The "Hoy" inbox (DECISIONES 94): proposals built by fixed rules over the data, no AI. This
 * module holds the rules' thresholds and the selection of what is shown; the candidates come
 * from `src/server/services/today.ts` and the texts from `src/i18n/es.ts`. Pure: it also runs
 * in the browser, after removing what the user dismissed.
 */

export type InboxKind =
  | "pending_cae"
  | "overdue_debt"
  | "stale_quote"
  | "stockpile_shortage"
  | "idle_stockpile"
  | "cooling_customer";

/** A debt is overdue when its oldest open invoice is older than this (days). */
export const OVERDUE_DEBT_DAYS = 30;

/** An issued quote nobody converted is followed up between these ages (days, both included). */
export const STALE_QUOTE_MIN_DAYS = 3;
export const STALE_QUOTE_MAX_DAYS = 14;

/** A stockpile with something pending and no movement for this long (days). */
export const IDLE_STOCKPILE_DAYS = 45;

/**
 * A customer "cools down" when they bought at least `COOLING_MIN_INVOICES` times in the
 * `COOLING_LOOKBACK_DAYS` before the last `COOLING_QUIET_DAYS`, and nothing since.
 */
export const COOLING_QUIET_DAYS = 21;
export const COOLING_LOOKBACK_DAYS = 60;
export const COOLING_MIN_INVOICES = 3;

/** At most this many proposals a day: more than that and nobody reads them. */
export const INBOX_LIMIT = 8;

/** At most this many proposals of each kind, so one kind cannot fill the inbox. */
export const INBOX_KIND_LIMITS: Readonly<Record<InboxKind, number>> = {
  pending_cae: 1,
  overdue_debt: 3,
  stale_quote: 2,
  stockpile_shortage: 2,
  idle_stockpile: 2,
  cooling_customer: 2,
};

/** What the selection needs to know of a proposal. */
export interface InboxEntry {
  kind: InboxKind;
  /** Stable for the day: what a dismissal remembers (`overdue_debt:12`). */
  key: string;
  /** Money at stake (canonical decimal); null when the proposal has no amount. */
  amount: string | null;
}

export interface InboxSelection<T extends InboxEntry> {
  shown: T[];
  /** Proposals left out by the limits (not counting the dismissed ones). */
  hidden: number;
}

/**
 * What the inbox shows, in order: invoices without CAE first (a fiscal problem), then by money
 * at stake (biggest first), then the proposals without amount; within the same amount, kind
 * order, and within the same kind the order the candidates came in (each rule ranks its own:
 * shortages by `compareShortages`). Dismissed keys are left out before the limits apply, so a
 * dismissed proposal makes room for the next one.
 */
export function selectInboxEntries<T extends InboxEntry>(
  candidates: readonly T[],
  dismissed: ReadonlySet<string> = new Set(),
): InboxSelection<T> {
  const open = candidates.filter((entry) => !dismissed.has(entry.key));
  const sorted = [...open].sort(compareEntries);
  const perKind = new Map<InboxKind, number>();
  const shown: T[] = [];
  for (const entry of sorted) {
    if (shown.length >= INBOX_LIMIT) break;
    const count = perKind.get(entry.kind) ?? 0;
    if (count >= INBOX_KIND_LIMITS[entry.kind]) continue;
    perKind.set(entry.kind, count + 1);
    shown.push(entry);
  }
  return { shown, hidden: open.length - shown.length };
}

const KIND_ORDER: readonly InboxKind[] = [
  "pending_cae",
  "overdue_debt",
  "stale_quote",
  "idle_stockpile",
  "cooling_customer",
  "stockpile_shortage",
];

function compareEntries(a: InboxEntry, b: InboxEntry): number {
  const fiscalA = a.kind === "pending_cae" ? 0 : 1;
  const fiscalB = b.kind === "pending_cae" ? 0 : 1;
  if (fiscalA !== fiscalB) return fiscalA - fiscalB;
  if (a.amount !== null && b.amount !== null) {
    const byAmount = toDecimal(b.amount).comparedTo(toDecimal(a.amount));
    if (byAmount !== 0) return byAmount;
  } else if (a.amount !== b.amount) {
    return a.amount === null ? 1 : -1;
  }
  // Array#sort is stable: equal entries keep the rule's own ranking.
  return KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind);
}

/** What `compareShortages` needs of an article we cannot cover (quantities as decimal strings). */
export interface ShortageRank {
  /** What we owe in stockpiles (> 0). */
  pending: string;
  /** pending − stock, > 0. */
  shortage: string;
  /** Customers we owe the article to. */
  customers: number;
  /** Tie-break. */
  code: string;
}

/**
 * Order of the stockpile shortages, independent of the unit (100 ladrillos are not "more" than
 * 5 m³ of sand): the share of what we owe that the stock does not cover (all of it first), then
 * the customers affected, then the code.
 */
export function compareShortages(a: ShortageRank, b: ShortageRank): number {
  const share = (row: ShortageRank) => toDecimal(row.shortage).dividedBy(toDecimal(row.pending));
  const byShare = share(b).comparedTo(share(a));
  if (byShare !== 0) return byShare;
  if (a.customers !== b.customers) return b.customers - a.customers;
  return a.code < b.code ? -1 : a.code > b.code ? 1 : 0;
}

/** Key of the browser storage that remembers the day's dismissals. */
export function dismissedStorageKey(today: string): string {
  return `corralon.hoy.descartados.${today}`;
}

/** The dismissed keys stored as JSON; anything unreadable counts as none. */
export function parseDismissed(raw: string | null): Set<string> {
  if (raw === null) return new Set();
  try {
    const value: unknown = JSON.parse(raw);
    return Array.isArray(value)
      ? new Set(value.filter((item): item is string => typeof item === "string"))
      : new Set();
  } catch {
    return new Set();
  }
}
