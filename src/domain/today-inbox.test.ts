import { describe, expect, it } from "vitest";

import {
  INBOX_KIND_LIMITS,
  INBOX_LIMIT,
  type InboxEntry,
  type ShortageRank,
  compareShortages,
  dismissedStorageKey,
  parseDismissed,
  selectInboxEntries,
} from "./today-inbox";

const entry = (kind: InboxEntry["kind"], key: string, amount: string | null): InboxEntry => ({
  kind,
  key: `${kind}:${key}`,
  amount,
});

describe("selectInboxEntries", () => {
  it("puts the invoices without CAE first, then by amount, then the ones without amount", () => {
    const { shown } = selectInboxEntries([
      entry("stockpile_shortage", "1", null),
      entry("overdue_debt", "1", "1000.00"),
      entry("stale_quote", "1", "50000.00"),
      entry("pending_cae", "all", "10.00"),
      entry("idle_stockpile", "1", "999.99"),
    ]);
    expect(shown.map((item) => item.key)).toEqual([
      "pending_cae:all",
      "stale_quote:1",
      "overdue_debt:1",
      "idle_stockpile:1",
      "stockpile_shortage:1",
    ]);
  });

  it("caps each kind and the whole inbox, and counts what was left out", () => {
    const candidates = [
      ...Array.from({ length: 10 }, (_, index) => entry("overdue_debt", String(index), String(10_000 - index))),
      ...Array.from({ length: 5 }, (_, index) => entry("stale_quote", String(index), String(100 + index))),
      ...Array.from({ length: 5 }, (_, index) => entry("stockpile_shortage", String(index), null)),
      ...Array.from({ length: 5 }, (_, index) => entry("cooling_customer", String(index), "50")),
    ];
    const { shown, hidden } = selectInboxEntries(candidates);
    expect(shown).toHaveLength(INBOX_LIMIT);
    expect(shown.filter((item) => item.kind === "overdue_debt")).toHaveLength(INBOX_KIND_LIMITS.overdue_debt);
    expect(shown.filter((item) => item.kind === "stale_quote")).toHaveLength(INBOX_KIND_LIMITS.stale_quote);
    // The biggest debts are the ones kept.
    expect(shown.slice(0, 3).map((item) => item.key)).toEqual(["overdue_debt:0", "overdue_debt:1", "overdue_debt:2"]);
    expect(hidden).toBe(candidates.length - INBOX_LIMIT);
  });

  it("lets the next proposal in when one is dismissed", () => {
    const candidates = Array.from({ length: 5 }, (_, index) => entry("overdue_debt", String(index), String(100 - index)));
    const before = selectInboxEntries(candidates);
    expect(before.shown.map((item) => item.key)).toEqual(["overdue_debt:0", "overdue_debt:1", "overdue_debt:2"]);
    const after = selectInboxEntries(candidates, new Set(["overdue_debt:0"]));
    expect(after.shown.map((item) => item.key)).toEqual(["overdue_debt:1", "overdue_debt:2", "overdue_debt:3"]);
    expect(after.hidden).toBe(1);
  });

  it("orders equal amounts by kind and keeps each rule's own order within a kind", () => {
    const { shown } = selectInboxEntries([
      entry("cooling_customer", "b", "10"),
      entry("idle_stockpile", "a", "10"),
      entry("cooling_customer", "a", "10"),
      entry("stockpile_shortage", "z", null),
      entry("stockpile_shortage", "a", null),
    ]);
    expect(shown.map((item) => item.key)).toEqual([
      "idle_stockpile:a",
      "cooling_customer:b",
      "cooling_customer:a",
      "stockpile_shortage:z",
      "stockpile_shortage:a",
    ]);
  });

  it("returns nothing for nothing", () => {
    expect(selectInboxEntries([])).toEqual({ shown: [], hidden: 0 });
  });
});

describe("dismissed storage", () => {
  it("keys the dismissals by day", () => {
    expect(dismissedStorageKey("2026-12-05")).toBe("corralon.hoy.descartados.2026-12-05");
  });

  it("reads a JSON list of keys and ignores anything else", () => {
    expect(parseDismissed('["a","b",3]')).toEqual(new Set(["a", "b"]));
    expect(parseDismissed(null)).toEqual(new Set());
    expect(parseDismissed("{")).toEqual(new Set());
    expect(parseDismissed('{"a":1}')).toEqual(new Set());
  });
});

describe("compareShortages", () => {
  const row = (code: string, pending: string, shortage: string, customers = 1): ShortageRank => ({
    code,
    pending,
    shortage,
    customers,
  });

  it("ranks by the share not covered, not by the raw quantity of different units", () => {
    const bricks = row("LAD", "1000", "100"); // 10 % missing
    const sand = row("ARE", "5", "5"); // all of it missing
    expect([bricks, sand].sort(compareShortages).map((item) => item.code)).toEqual(["ARE", "LAD"]);
  });

  it("breaks ties by customers affected, then by code", () => {
    const sorted = [row("B", "10", "5", 1), row("C", "4", "2", 3), row("A", "2", "1", 1)].sort(compareShortages);
    expect(sorted.map((item) => item.code)).toEqual(["C", "A", "B"]);
  });
});
