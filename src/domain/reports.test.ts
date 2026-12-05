import { describe, expect, it } from "vitest";

import {
  MAX_PERIOD_DAYS,
  addDaysToIsoDate,
  agingBucket,
  agingBucketFromSlug,
  averageOf,
  csvDate,
  csvFileName,
  csvMoney,
  csvPercentage,
  csvQuantity,
  csvText,
  eachDay,
  escapeCsvCell,
  percentChange,
  positiveShare,
  positiveShareBase,
  presetPeriod,
  previousPeriod,
  resolvePeriod,
  shareOf,
  toCsv,
} from "./reports";

describe("dates", () => {
  it("adds days across months and leap years", () => {
    expect(addDaysToIsoDate("2026-11-30", 1)).toBe("2026-12-01");
    expect(addDaysToIsoDate("2028-03-01", -1)).toBe("2028-02-29");
    expect(eachDay("2026-12-30", "2027-01-02")).toEqual(["2026-12-30", "2026-12-31", "2027-01-01", "2027-01-02"]);
    expect(eachDay("2026-01-02", "2026-01-01")).toEqual([]);
  });
});

describe("periods", () => {
  const today = "2026-11-29"; // a Sunday

  it("resolves every preset relative to today", () => {
    expect(presetPeriod("today", today)).toMatchObject({ from: today, to: today, days: 1 });
    expect(presetPeriod("yesterday", today)).toMatchObject({ from: "2026-11-28", to: "2026-11-28" });
    expect(presetPeriod("this_week", today)).toMatchObject({ from: "2026-11-23", to: today, days: 7 });
    expect(presetPeriod("this_week", "2026-11-23")).toMatchObject({ from: "2026-11-23", to: "2026-11-23" });
    expect(presetPeriod("this_month", today)).toMatchObject({ from: "2026-11-01", to: today, days: 29 });
    expect(presetPeriod("last_month", today)).toMatchObject({ from: "2026-10-01", to: "2026-10-31", days: 31 });
    expect(presetPeriod("last_month", "2026-01-15")).toMatchObject({ from: "2025-12-01", to: "2025-12-31" });
    expect(presetPeriod("last_60_days", today)).toMatchObject({ from: "2026-10-01", to: today, days: 60 });
  });

  it("defaults to this month and validates custom periods", () => {
    expect(resolvePeriod({}, today)).toEqual({ period: presetPeriod("this_month", today), error: null });
    expect(resolvePeriod({ preset: "ayer" }, today).period.from).toBe("2026-11-28");
    expect(resolvePeriod({ preset: "nada" }, today).period.preset).toBe("this_month");
    expect(resolvePeriod({ preset: "personalizado", from: "2026-02-01", to: "2026-02-28" }, today)).toEqual({
      period: { preset: "custom", from: "2026-02-01", to: "2026-02-28", days: 28 },
      error: null,
    });
    // Dates without a preset are a custom period too.
    expect(resolvePeriod({ from: "2026-02-01", to: "2026-02-02" }, today).period.preset).toBe("custom");
    expect(resolvePeriod({ preset: "personalizado", from: "2026-02-30", to: "2026-03-01" }, today).error).toBe(
      "invalid_date",
    );
    expect(resolvePeriod({ preset: "personalizado", from: "2026-03-01" }, today).error).toBe("invalid_date");
    const reversed = resolvePeriod({ preset: "personalizado", from: "2026-03-02", to: "2026-03-01" }, today);
    expect(reversed.error).toBe("invalid_range");
    expect(reversed.period.preset).toBe("this_month");
    const tooLong = resolvePeriod({ preset: "personalizado", from: "2025-01-01", to: addDaysToIsoDate("2025-01-01", MAX_PERIOD_DAYS) }, today);
    expect(tooLong.error).toBe("range_too_long");
    expect(
      resolvePeriod({ preset: "personalizado", from: "2025-01-01", to: addDaysToIsoDate("2025-01-01", MAX_PERIOD_DAYS - 1) }, today).error,
    ).toBeNull();
  });

  it("the previous period has the same length and ends the day before", () => {
    expect(previousPeriod({ from: "2026-11-01", to: "2026-11-29" })).toEqual({ from: "2026-10-03", to: "2026-10-31" });
    expect(previousPeriod({ from: "2026-11-29", to: "2026-11-29" })).toEqual({ from: "2026-11-28", to: "2026-11-28" });
  });
});

describe("ratios", () => {
  it("percent change, share and average with decimals", () => {
    expect(percentChange("150", "100")).toBe("50.00");
    expect(percentChange("0", "100")).toBe("-100.00");
    expect(percentChange("-50", "-100")).toBe("50.00");
    expect(percentChange("10", "0")).toBeNull();
    // A previous period with almost no data is not comparable (T21): no "+3.939 %".
    expect(percentChange("3940", "100")).toBeNull();
    expect(percentChange("2000", "100")).toBe("1900.00");
    expect(percentChange("-3940", "100")).toBeNull();
    // Shares over the positive rows; a negative row has none.
    const base = positiveShareBase(["900", "200", "-100"]);
    expect(base).toBe("1100.00");
    expect(["900", "200", "-100"].map((value) => positiveShare(value, base))).toEqual(["81.82", "18.18", null]);
    expect(positiveShareBase(["-5", "0"])).toBe("0.00");
    expect(["-5", "0"].map((value) => positiveShare(value, "0"))).toEqual([null, null]);
    expect(shareOf("1", "3")).toBe("33.33");
    expect(shareOf("1", "0")).toBeNull();
    expect(averageOf("7199.99", 6)).toBe("1200.00");
    expect(averageOf("100", 0)).toBe("0.00");
  });
});

describe("aging", () => {
  it("puts ages in the four buckets", () => {
    expect([0, 30, 31, 60, 61, 90, 91, 400].map(agingBucket)).toEqual([
      "d0_30",
      "d0_30",
      "d31_60",
      "d31_60",
      "d61_90",
      "d61_90",
      "d90_plus",
      "d90_plus",
    ]);
    expect(agingBucketFromSlug("61-90")).toBe("d61_90");
    expect(agingBucketFromSlug("90")).toBe("d90_plus");
    expect(agingBucketFromSlug("x")).toBeNull();
  });
});

describe("CSV", () => {
  it("uses ; with a BOM and CRLF, quoting cells with ; quotes or line breaks", () => {
    const csv = toCsv(["Cliente", "Neto"], [
      ['Constructora; "La Obra" SRL', "1234,50"],
      ["Línea\nnueva", "0,00"],
    ]);
    expect(csv.charCodeAt(0)).toBe(0xfeff);
    expect(csv.slice(1)).toBe(
      'Cliente;Neto\r\n"Constructora; ""La Obra"" SRL";1234,50\r\n"Línea\nnueva";0,00\r\n',
    );
    expect(escapeCsvCell("simple")).toBe("simple");
  });

  it("formats numbers with comma decimals and no thousands separator", () => {
    expect(csvMoney("1234567.5")).toBe("1234567,50");
    expect(csvMoney("-0.004")).toBe("0,00");
    expect(csvMoney("-12")).toBe("-12,00");
    expect(csvQuantity("12.5")).toBe("12,500");
    expect(csvPercentage("33.333")).toBe("33,33");
    expect(csvPercentage(null)).toBe("");
    expect(csvDate("2026-11-28")).toBe("28/11/2026");
    expect(csvDate(null)).toBe("");
  });

  it("neutralizes text Excel would read as a formula", () => {
    expect(csvText("=HYPERLINK(1)")).toBe("'=HYPERLINK(1)");
    expect(csvText("-Juan")).toBe("'-Juan");
    expect(csvText("Juan")).toBe("Juan");
    expect(csvText(null)).toBe("");
  });

  it("leaves phone-like text without the apostrophe, guards everything else", () => {
    expect(csvText("+54 9 249 400-0001")).toBe("+54 9 249 400-0001");
    expect(csvText("+54 (249) 4000001")).toBe("+54 (249) 4000001");
    expect(csvText("-249 4000001")).toBe("-249 4000001");
    expect(csvText("249 4000001")).toBe("249 4000001");
    // Not phone-like: letters, a formula, `@`, a tab, or no digit at all.
    expect(csvText("+54 249 ext 12")).toBe("'+54 249 ext 12");
    expect(csvText("+SUM(1)")).toBe("'+SUM(1)");
    expect(csvText("=1+1")).toBe("'=1+1");
    expect(csvText("-(1)+A1")).toBe("'-(1)+A1");
    expect(csvText("@1")).toBe("'@1");
    expect(csvText("\t+1")).toBe("'\t+1");
    expect(csvText("+-()")).toBe("'+-()");
  });

  it("names the file with the period", () => {
    expect(csvFileName("ventas-dias", { from: "2026-11-01", to: "2026-11-29" })).toBe(
      "ventas-dias_2026-11-01_2026-11-29.csv",
    );
    expect(csvFileName("deudores")).toBe("deudores.csv");
  });
});
