/**
 * Calendar months in UAE time (UTC+4, no daylight saving): a month's spend is what happened between
 * midnight on the 1st and midnight on the 1st of the next month, Dubai time.
 */
export const UAE_OFFSET_MS = 4 * 3600_000;

export function isMonthKey(v: string): boolean {
  return /^\d{4}-(0[1-9]|1[0-2])$/.test(v);
}

export function monthOf(d: Date | number): string {
  const t = new Date(new Date(d).getTime() + UAE_OFFSET_MS);
  return `${t.getUTCFullYear()}-${String(t.getUTCMonth() + 1).padStart(2, "0")}`;
}

/** [start, end) of a month as real instants. */
export function monthRange(key: string): { start: Date; end: Date } {
  const [y, m] = key.split("-").map(Number);
  return { start: new Date(Date.UTC(y, m - 1, 1) - UAE_OFFSET_MS), end: new Date(Date.UTC(y, m, 1) - UAE_OFFSET_MS) };
}

export function shiftMonth(key: string, by: number): string {
  const [y, m] = key.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1 + by, 1));
  return `${t.getUTCFullYear()}-${String(t.getUTCMonth() + 1).padStart(2, "0")}`;
}

/** The `count` months ending with `last`, oldest first. */
export function monthsEnding(last: string, count: number): string[] {
  return Array.from({ length: count }, (_, i) => shiftMonth(last, i - count + 1));
}

/** Change against the previous month in percent, or null when there is nothing to compare with. */
export function changePct(current: number, previous: number): number | null {
  if (!previous) return null;
  return Math.round(((current - previous) / previous) * 1000) / 10;
}
