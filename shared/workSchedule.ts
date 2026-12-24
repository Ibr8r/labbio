/**
 * A provider's working days, hours and days off («ساعات العمل والإجازات»), in UAE time (UTC+4, no daylight saving).
 * No schedule means "not stated": the provider is treated as available, as before.
 */
export type WorkDay = { day: number; open: string; close: string };
export type DayOff = { from: string; to: string; note?: string };
export type WorkSchedule = { week: WorkDay[]; off: DayOff[] };

const UAE_OFFSET_MS = 4 * 3600_000;
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const YMD = /^\d{4}-\d{2}-\d{2}$/;

/** UAE wall-clock parts of an instant. */
export function uaeParts(now: Date | number = Date.now()) {
  const d = new Date((typeof now === "number" ? now : now.getTime()) + UAE_OFFSET_MS);
  return { ymd: d.toISOString().slice(0, 10), day: d.getUTCDay(), minutes: d.getUTCHours() * 60 + d.getUTCMinutes() };
}
const mins = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

/** A schedule from stored JSON, dropping anything malformed. */
export function parseSchedule(v: unknown): WorkSchedule | null {
  if (!v || typeof v !== "object") return null;
  const o = v as { week?: unknown; off?: unknown };
  const week = (Array.isArray(o.week) ? o.week : []).filter((w): w is WorkDay => !!w && typeof w === "object" && Number.isInteger((w as WorkDay).day) && (w as WorkDay).day >= 0 && (w as WorkDay).day <= 6 && HHMM.test(String((w as WorkDay).open)) && HHMM.test(String((w as WorkDay).close)));
  const off = (Array.isArray(o.off) ? o.off : []).filter((x): x is DayOff => !!x && typeof x === "object" && YMD.test(String((x as DayOff).from)) && YMD.test(String((x as DayOff).to)) && (x as DayOff).from <= (x as DayOff).to);
  return week.length || off.length ? { week, off } : null;
}

/** The day off that covers today (UAE date), if any. */
export function dayOffNow(s: WorkSchedule | null, now: Date | number = Date.now()): DayOff | null {
  if (!s) return null;
  const { ymd } = uaeParts(now);
  return s.off.find((o) => o.from <= ymd && ymd <= o.to) ?? null;
}

/** Working right now: not on a day off and inside today's hours (a closing time before the opening one runs past midnight). Unknown → true. */
export function workingNow(s: WorkSchedule | null, now: Date | number = Date.now()): boolean {
  if (!s) return true;
  if (dayOffNow(s, now)) return false;
  if (!s.week.length) return true;
  const { day, minutes } = uaeParts(now);
  const yesterday = (day + 6) % 7;
  return s.week.some((w) => {
    const o = mins(w.open), c = mins(w.close);
    if (o === c) return w.day === day; // open all day
    if (o < c) return w.day === day && minutes >= o && minutes < c;
    return (w.day === day && minutes >= o) || (w.day === yesterday && minutes < c);
  });
}

/** Days off that are today or later, soonest first. */
export function upcomingDaysOff(s: WorkSchedule | null, now: Date | number = Date.now()): DayOff[] {
  if (!s) return [];
  const { ymd } = uaeParts(now);
  return s.off.filter((o) => o.to >= ymd).sort((a, b) => a.from.localeCompare(b.from));
}

const DAY_AR = ["الأحد", "الاثنين", "الثلاثاء", "الأربعاء", "الخميس", "الجمعة", "السبت"];
const DAY_EN = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
export const dayName = (day: number, locale: "ar" | "en") => (locale === "ar" ? DAY_AR : DAY_EN)[day] ?? "";

/** Short weekly summary, grouping consecutive days with the same hours ("السبت–الخميس 08:00–18:00"). Saturday-first, as in the UAE work week. */
export function weekSummary(s: WorkSchedule | null, locale: "ar" | "en"): string {
  if (!s?.week.length) return "";
  const order = [6, 0, 1, 2, 3, 4, 5];
  const byDay = new Map(s.week.map((w) => [w.day, `${w.open}–${w.close}`]));
  const parts: string[] = [];
  let i = 0;
  while (i < order.length) {
    const h = byDay.get(order[i]);
    if (!h) { i++; continue; }
    let j = i;
    while (j + 1 < order.length && byDay.get(order[j + 1]) === h) j++;
    const days = i === j ? dayName(order[i], locale) : `${dayName(order[i], locale)}–${dayName(order[j], locale)}`;
    parts.push(`${days} ${h}`);
    i = j + 1;
  }
  return parts.join(locale === "ar" ? "، " : ", ");
}
