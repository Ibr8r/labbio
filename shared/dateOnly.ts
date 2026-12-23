/**
 * Calendar dates (a licence expiry, a document expiry) are days, not moments.
 * They are kept as 12:00 UTC of the UAE calendar day, which is the same day in every time zone from UTC-11 to UTC+11,
 * so reading and saving a date never moves it by a day. Older rows saved as local midnight (20:00 UTC the day before)
 * still read as the right UAE day.
 */
const UAE_TZ = "Asia/Dubai";
const fmt = new Intl.DateTimeFormat("en-CA", { timeZone: UAE_TZ, year: "numeric", month: "2-digit", day: "2-digit" });

/** "YYYY-MM-DD" of the UAE calendar day of a stored date ("" when empty or invalid). */
export function uaeDay(v: Date | string | number | null | undefined): string {
  if (v === null || v === undefined || v === "") return "";
  if (typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v)) return v;
  const d = v instanceof Date ? v : new Date(v);
  if (Number.isNaN(d.getTime())) return "";
  return fmt.format(d);
}

/** The stored value for a calendar day given as "YYYY-MM-DD", or any date whose UAE day is meant. */
export function dayToStored(v: Date | string | number): Date {
  const day = uaeDay(v);
  if (!day) return new Date(NaN);
  return new Date(`${day}T12:00:00.000Z`);
}
