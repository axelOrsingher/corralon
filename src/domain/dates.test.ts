import { describe, expect, it } from "vitest";

import { formatDateTime } from "./dates";

describe("formatDateTime", () => {
  it("formats in Argentina time (UTC-3), 24 h, with leading zeros", () => {
    expect(formatDateTime(new Date("2026-11-28T17:05:00Z"))).toBe("28/11/2026 14:05");
    expect(formatDateTime(new Date("2026-03-05T12:00:00Z"))).toBe("05/03/2026 09:00");
  });

  it("uses the Argentine day when UTC is already the next day", () => {
    expect(formatDateTime(new Date("2026-12-01T01:30:00Z"))).toBe("30/11/2026 22:30");
    expect(formatDateTime(new Date("2026-12-01T03:00:00Z"))).toBe("01/12/2026 00:00");
  });
});
