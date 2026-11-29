/** Date helpers for ARCA: our dates are "YYYY-MM-DD", WSFE uses "yyyymmdd". */

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const ARCA_DATE = /^(\d{4})(\d{2})(\d{2})$/;

function isRealDate(year: number, month: number, day: number): boolean {
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
  );
}

export function isIsoDate(value: string): boolean {
  const match = ISO_DATE.exec(value);
  return match !== null && isRealDate(Number(match[1]), Number(match[2]), Number(match[3]));
}

/** "2026-11-29" -> "20261129". Throws on an invalid date (programmer error). */
export function toArcaDate(isoDate: string): string {
  if (!isIsoDate(isoDate)) throw new Error(`Invalid date "${isoDate}", expected YYYY-MM-DD`);
  return isoDate.replace(/-/g, "");
}

/** "20261129" -> "2026-11-29", or null when it is not a valid date. */
export function fromArcaDate(arcaDate: string): string | null {
  const match = ARCA_DATE.exec(arcaDate.trim());
  if (match === null) return null;
  const [, year = "", month = "", day = ""] = match;
  if (!isRealDate(Number(year), Number(month), Number(day))) return null;
  return `${year}-${month}-${day}`;
}

export function addDays(isoDate: string, days: number): string {
  if (!isIsoDate(isoDate)) throw new Error(`Invalid date "${isoDate}", expected YYYY-MM-DD`);
  const [year, month, day] = isoDate.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10);
}
