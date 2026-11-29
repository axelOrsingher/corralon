/**
 * Dates shown to the user. The business runs on Argentina time whatever the clock of the
 * server or of the database is (both run in UTC).
 */
export const BUSINESS_TIME_ZONE = "America/Argentina/Buenos_Aires";

const DATE_TIME_FORMAT = new Intl.DateTimeFormat("es-AR", {
  timeZone: BUSINESS_TIME_ZONE,
  day: "2-digit",
  month: "2-digit",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

function part(parts: readonly Intl.DateTimeFormatPart[], type: Intl.DateTimeFormatPartTypes) {
  return parts.find((candidate) => candidate.type === type)?.value ?? "";
}

/** `28/11/2026 14:05`, in Argentina time. */
export function formatDateTime(date: Date): string {
  const parts = DATE_TIME_FORMAT.formatToParts(date);
  return `${part(parts, "day")}/${part(parts, "month")}/${part(parts, "year")} ${part(parts, "hour")}:${part(parts, "minute")}`;
}

const ISO_DATE_PARTS = new Intl.DateTimeFormat("en-CA", {
  timeZone: BUSINESS_TIME_ZONE,
  day: "2-digit",
  month: "2-digit",
  year: "numeric",
});

/**
 * Business date (`YYYY-MM-DD`) of a moment: the calendar day in Argentina. What
 * `documents.date` stores: a sale at 22:00 in Tandil is still today, although UTC is tomorrow.
 */
export function businessDate(at: Date = new Date()): string {
  const parts = ISO_DATE_PARTS.formatToParts(at);
  return `${part(parts, "year")}-${part(parts, "month")}-${part(parts, "day")}`;
}

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** True for an existing calendar date written as `YYYY-MM-DD` ("2026-02-30" is false). */
export function isIsoDate(text: string): boolean {
  const match = ISO_DATE.exec(text);
  if (match === null) return false;
  const [, year, month, day] = match.map(Number) as [number, number, number, number];
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
  );
}

/**
 * Calendar days from `from` to `to`, both valid `YYYY-MM-DD` (see `isIsoDate`):
 * `isoDateDiffInDays("2026-11-28", "2026-12-01")` is 3. Throws on an invalid date.
 */
export function isoDateDiffInDays(from: string, to: string): number {
  const toUtc = (text: string) => {
    if (!isIsoDate(text)) throw new Error(`Invalid ISO date: ${text}`);
    const [year, month, day] = text.split("-").map(Number) as [number, number, number];
    return Date.UTC(year, month - 1, day);
  };
  return Math.round((toUtc(to) - toUtc(from)) / 86_400_000);
}

/** `2026-11-28` -> `28/11/2026`. */
export function formatIsoDate(text: string): string {
  const match = ISO_DATE.exec(text);
  return match === null ? text : `${match[3]}/${match[2]}/${match[1]}`;
}
