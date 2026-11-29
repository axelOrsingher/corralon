import { describe, expect, it } from "vitest";

import {
  businessDate,
  formatDateTime,
  formatIsoDate,
  isIsoDate,
  isoDateDiffInDays,
} from "./dates";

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

describe("businessDate", () => {
  it("is the calendar day in Argentina, not in UTC", () => {
    expect(businessDate(new Date("2026-11-28T17:05:00Z"))).toBe("2026-11-28");
    // 22:30 in Tandil on the 30th is already December 1st in UTC.
    expect(businessDate(new Date("2026-12-01T01:30:00Z"))).toBe("2026-11-30");
    expect(businessDate(new Date("2026-12-01T03:00:00Z"))).toBe("2026-12-01");
    expect(businessDate(new Date("2027-01-01T02:59:59Z"))).toBe("2026-12-31");
  });
});

describe("isIsoDate", () => {
  it("accepts existing YYYY-MM-DD dates only", () => {
    expect(isIsoDate("2026-11-28")).toBe(true);
    expect(isIsoDate("2028-02-29")).toBe(true);
    expect(isIsoDate("2026-02-29")).toBe(false);
    expect(isIsoDate("2026-13-01")).toBe(false);
    expect(isIsoDate("28/11/2026")).toBe(false);
    expect(isIsoDate("2026-1-1")).toBe(false);
  });
});

describe("isoDateDiffInDays", () => {
  it("counts calendar days, across months, years and leap days", () => {
    expect(isoDateDiffInDays("2026-11-28", "2026-12-01")).toBe(3);
    expect(isoDateDiffInDays("2026-12-01", "2026-11-28")).toBe(-3);
    expect(isoDateDiffInDays("2026-12-31", "2027-01-01")).toBe(1);
    expect(isoDateDiffInDays("2028-02-28", "2028-03-01")).toBe(2);
    expect(isoDateDiffInDays("2026-11-28", "2026-11-28")).toBe(0);
    expect(() => isoDateDiffInDays("2026-02-30", "2026-03-01")).toThrow();
  });
});

describe("formatIsoDate", () => {
  it("formats a business date for es-AR", () => {
    expect(formatIsoDate("2026-11-28")).toBe("28/11/2026");
  });
});
