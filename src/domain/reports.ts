import { isIsoDate, isoDateDiffInDays } from "./dates";
import { type DecimalInput, ZERO, toDecimal, toMoneyString, toQuantityString } from "./money";

// Pure helpers of the admin reports (T20): periods, comparisons, shares, aging buckets and the
// CSV format Excel in es-AR opens right. Rules in docs/DECISIONES.md (T20 entry).

// ---------------------------------------------------------------------------------------------
// ISO dates.
// ---------------------------------------------------------------------------------------------

function utcOf(date: string): Date {
  if (!isIsoDate(date)) throw new Error(`Invalid ISO date: ${date}`);
  const [year, month, day] = date.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(year, month - 1, day));
}

function isoOf(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/** `addDaysToIsoDate("2026-11-30", 1)` is `2026-12-01`. */
export function addDaysToIsoDate(date: string, days: number): string {
  const utc = utcOf(date);
  utc.setUTCDate(utc.getUTCDate() + days);
  return isoOf(utc);
}

/** Every day from `from` to `to`, both included (empty when `from` > `to`). */
export function eachDay(from: string, to: string): string[] {
  const days: string[] = [];
  for (let day = from; day <= to; day = addDaysToIsoDate(day, 1)) days.push(day);
  return days;
}

// ---------------------------------------------------------------------------------------------
// Periods.
// ---------------------------------------------------------------------------------------------

export const PERIOD_PRESETS = [
  "today",
  "yesterday",
  "this_week",
  "this_month",
  "last_month",
  "last_60_days",
  "custom",
] as const;
export type PeriodPreset = (typeof PERIOD_PRESETS)[number];

/** What each preset is called in the URL (`?periodo=mes`). */
export const PERIOD_SLUGS: Record<PeriodPreset, string> = {
  today: "hoy",
  yesterday: "ayer",
  this_week: "semana",
  this_month: "mes",
  last_month: "mes-pasado",
  last_60_days: "60-dias",
  custom: "personalizado",
};

export const DEFAULT_PERIOD_PRESET = "this_month" satisfies PeriodPreset;

/** A custom period can span at most this many days (the by-day table lists every day). */
export const MAX_PERIOD_DAYS = 366;

export interface ReportPeriod {
  preset: PeriodPreset;
  /** `YYYY-MM-DD`, business date (Argentina), both included. */
  from: string;
  to: string;
  /** Days in the period, `to − from + 1`. */
  days: number;
}

export type PeriodError = "invalid_date" | "invalid_range" | "range_too_long";

export function presetFromSlug(slug: string): PeriodPreset | null {
  const entry = Object.entries(PERIOD_SLUGS).find(([, value]) => value === slug);
  return entry === undefined ? null : (entry[0] as PeriodPreset);
}

function period(preset: PeriodPreset, from: string, to: string): ReportPeriod {
  return { preset, from, to, days: isoDateDiffInDays(from, to) + 1 };
}

/** The dates of a preset relative to `today` (business date). Weeks start on Monday. */
export function presetPeriod(preset: Exclude<PeriodPreset, "custom">, today: string): ReportPeriod {
  switch (preset) {
    case "today":
      return period(preset, today, today);
    case "yesterday": {
      const yesterday = addDaysToIsoDate(today, -1);
      return period(preset, yesterday, yesterday);
    }
    case "this_week": {
      const weekday = (utcOf(today).getUTCDay() + 6) % 7; // Monday 0 ... Sunday 6
      return period(preset, addDaysToIsoDate(today, -weekday), today);
    }
    case "this_month":
      return period(preset, `${today.slice(0, 7)}-01`, today);
    case "last_month": {
      const lastDay = addDaysToIsoDate(`${today.slice(0, 7)}-01`, -1);
      return period(preset, `${lastDay.slice(0, 7)}-01`, lastDay);
    }
    case "last_60_days":
      return period(preset, addDaysToIsoDate(today, -59), today);
  }
}

/**
 * The period asked for in the URL. Unknown preset or nothing → this month. A custom period
 * needs both dates, valid, `desde` ≤ `hasta`, at most `MAX_PERIOD_DAYS`; otherwise `error` says
 * why and `period` falls back to the default (so the screen still renders).
 */
export function resolvePeriod(
  input: { preset?: string; from?: string; to?: string },
  today: string,
): { period: ReportPeriod; error: PeriodError | null } {
  const fallback = presetPeriod(DEFAULT_PERIOD_PRESET, today);
  const from = input.from?.trim() ?? "";
  const to = input.to?.trim() ?? "";
  const slug = input.preset?.trim() ?? "";
  // Dates typed without choosing "personalizado" still mean a custom period.
  const preset: PeriodPreset =
    presetFromSlug(slug) ?? (from !== "" || to !== "" ? "custom" : DEFAULT_PERIOD_PRESET);
  if (preset !== "custom") return { period: presetPeriod(preset, today), error: null };
  if (!isIsoDate(from) || !isIsoDate(to)) return { period: fallback, error: "invalid_date" };
  if (from > to) return { period: fallback, error: "invalid_range" };
  if (isoDateDiffInDays(from, to) + 1 > MAX_PERIOD_DAYS) {
    return { period: fallback, error: "range_too_long" };
  }
  return { period: period("custom", from, to), error: null };
}

/** The period of equal length right before `current` (the comparison of the KPIs). */
export function previousPeriod(current: { from: string; to: string }): { from: string; to: string } {
  const days = isoDateDiffInDays(current.from, current.to) + 1;
  return { from: addDaysToIsoDate(current.from, -days), to: addDaysToIsoDate(current.from, -1) };
}

// ---------------------------------------------------------------------------------------------
// Ratios.
// ---------------------------------------------------------------------------------------------

/**
 * Below this share of the current value, the previous period is not a base to compare with
 * (a period with almost no data gives "+3.939 %"): no comparison is shown (T21).
 */
export const MIN_COMPARABLE_BASE = "0.05";

/**
 * Change from `previous` to `current` as a percentage with 2 decimals ("12.50", "-100.00");
 * null ("sin datos comparables") when `previous` is 0 or smaller than `MIN_COMPARABLE_BASE` of
 * `current` (in absolute value).
 */
export function percentChange(current: DecimalInput, previous: DecimalInput): string | null {
  const base = toDecimal(previous);
  const now = toDecimal(current);
  if (base.isZero()) return null;
  if (base.abs().lessThan(now.abs().times(MIN_COMPARABLE_BASE))) return null;
  return toMoneyString(now.minus(base).dividedBy(base.abs()).times(100));
}

/** `part` as a percentage of `whole`, 2 decimals; null when `whole` is 0. */
export function shareOf(part: DecimalInput, whole: DecimalInput): string | null {
  const total = toDecimal(whole);
  if (total.isZero()) return null;
  return toMoneyString(toDecimal(part).dividedBy(total).times(100));
}

/**
 * Base of the shares of a breakdown where some rows can be negative (a user who only issued
 * credit notes): the sum of the POSITIVE rows, so the positive shares add up to 100 % and none
 * goes over it. T21.
 */
export function positiveShareBase(values: readonly DecimalInput[]): string {
  return toMoneyString(
    values.reduce<ReturnType<typeof toDecimal>>(
      (total, value) => (toDecimal(value).greaterThan(0) ? total.plus(toDecimal(value)) : total),
      ZERO,
    ),
  );
}

/** Share of one row over `positiveShareBase`: a zero or negative row has none (null). T21. */
export function positiveShare(value: DecimalInput, base: DecimalInput): string | null {
  return toDecimal(value).greaterThan(0) ? shareOf(value, base) : null;
}

/** `total / count` rounded to cents; "0.00" when `count` is 0. */
export function averageOf(total: DecimalInput, count: number): string {
  if (count <= 0) return toMoneyString(ZERO);
  return toMoneyString(toDecimal(total).dividedBy(count));
}

// ---------------------------------------------------------------------------------------------
// Aging of open invoices.
// ---------------------------------------------------------------------------------------------

export const AGING_BUCKETS = ["d0_30", "d31_60", "d61_90", "d90_plus"] as const;
export type AgingBucket = (typeof AGING_BUCKETS)[number];

/** Bucket of an open invoice by its age in days (today − invoice date). */
export function agingBucket(ageDays: number): AgingBucket {
  if (ageDays <= 30) return "d0_30";
  if (ageDays <= 60) return "d31_60";
  if (ageDays <= 90) return "d61_90";
  return "d90_plus";
}

/** How a bucket travels in the URL (`?tramo=61-90`). */
export const AGING_BUCKET_SLUGS: Record<AgingBucket, string> = {
  d0_30: "0-30",
  d31_60: "31-60",
  d61_90: "61-90",
  d90_plus: "90",
};

export function agingBucketFromSlug(slug: string): AgingBucket | null {
  const entry = Object.entries(AGING_BUCKET_SLUGS).find(([, value]) => value === slug);
  return entry === undefined ? null : (entry[0] as AgingBucket);
}

// ---------------------------------------------------------------------------------------------
// CSV for Excel in es-AR: `;` separator, comma decimals, UTF-8 with BOM, CRLF.
// ---------------------------------------------------------------------------------------------

export const CSV_SEPARATOR = ";";
const BOM = "﻿";

/** A cell that has the separator, quotes or line breaks goes between quotes, quotes doubled. */
export function escapeCsvCell(value: string): string {
  if (/[;"\r\n]/.test(value)) return `"${value.replace(/"/g, '""')}"`;
  return value;
}

/** Header + rows as one CSV text, starting with the BOM (Excel then reads it as UTF-8). */
export function toCsv(header: readonly string[], rows: readonly (readonly string[])[]): string {
  const lines = [header, ...rows].map((row) => row.map(escapeCsvCell).join(CSV_SEPARATOR));
  return `${BOM}${lines.join("\r\n")}\r\n`;
}

/**
 * Phone-like text: digits, spaces, `+`, `-` and parentheses only, with at least one digit
 * ("+54 249 400-0001"). It cannot call a function or reference a cell, so it is left as typed.
 */
const PHONE_LIKE = /^(?=.*\d)[\d +\-()]+$/;

/**
 * Free text (a name, a description). A text starting with `=`, `+`, `-`, `@` or a tab would be
 * read by Excel as a formula: it gets a leading apostrophe, unless it is phone-like (a phone
 * "+54 9 249..." keeps its `+`).
 */
export function csvText(value: string | null | undefined): string {
  const text = value ?? "";
  if (PHONE_LIKE.test(text)) return text;
  return /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
}

function commaDecimal(fixed: string): string {
  return fixed.replace(".", ",");
}

/** "1234.5" → "1234,50": no thousands separator, so Excel reads it as a number. */
export function csvMoney(value: DecimalInput): string {
  return commaDecimal(toMoneyString(value));
}

/** Quantities with 3 decimals: "12.5" → "12,500". */
export function csvQuantity(value: DecimalInput): string {
  return commaDecimal(toQuantityString(value));
}

/** A percentage with 2 decimals ("12,50"), empty when null. */
export function csvPercentage(value: string | null): string {
  return value === null ? "" : commaDecimal(toMoneyString(value));
}

/** `2026-11-28` → `28/11/2026`; empty when null. */
export function csvDate(value: string | null): string {
  if (value === null) return "";
  const [year, month, day] = value.split("-");
  return `${day}/${month}/${year}`;
}

/** `ventas-articulos_2026-11-01_2026-11-29.csv`. */
export function csvFileName(name: string, period?: { from: string; to: string }): string {
  return period === undefined ? `${name}.csv` : `${name}_${period.from}_${period.to}.csv`;
}
