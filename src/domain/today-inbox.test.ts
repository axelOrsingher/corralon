import { describe, expect, it } from "vitest";

import {
  INBOX_KIND_LIMITS,
  INBOX_LIMIT,
  type InboxEntry,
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

  it("is stable for equal amounts", () => {
    const { shown } = selectInboxEntries([
      entry("cooling_customer", "b", "10"),
      entry("idle_stockpile", "a", "10"),
      entry("cooling_customer", "a", "10"),
    ]);
    expect(shown.map((item) => item.key)).toEqual(["idle_stockpile:a", "cooling_customer:a", "cooling_customer:b"]);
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
