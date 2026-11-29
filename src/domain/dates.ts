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
