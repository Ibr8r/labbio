/**
 * Market index — rules shared by the server's user read layer and the screens (phase 3).
 * Pure: no database. The engine (server/services/marketIndex) computes; this only formats and decides what may be shown.
 */

/** P21: rounding is for display only, never inside the calculation: 0.1 under 10, 1 under 100, 5 under 1000, else 10. */
export function roundDisplay(v: number): number {
  const step = v < 10 ? 0.1 : v < 100 ? 1 : v < 1000 ? 5 : 10;
  return Math.round(Math.round(v / step) * step * 100) / 100;
}

/** Owner decision (phase 3): users see a range of the number of transactions, never the exact count. */
export const N_BANDS = [50, 100, 250, 500, 1000] as const;
export type NBand = { from: number; to: number | null };
export function nBand(n: number, minN: number): NBand {
  let from = minN;
  for (const edge of N_BANDS) {
    if (n < edge) return { from: Math.min(from, edge - 1), to: edge - 1 };
    from = edge;
  }
  return { from, to: null };
}

/** Who reads: buyers (individual and company accounts) or the supply side (providers and merchants). */
export type MarketAudience = "buyer" | "supply";
/** Owner decision: delay after the end of the statistical period before users see it. */
export const MARKET_DELAY_DAYS: Record<MarketAudience, number> = { buyer: 30, supply: 60 };
/** Owner decision: series users may see. Offers after closing are staff-only; confirmed transactions stay internal until P3 and P17 are fixed. */
export const USER_SERIES = ["award", "list"] as const;
export type UserSeries = (typeof USER_SERIES)[number];
export type UserPeriodKind = "month" | "quarter" | "year";

const H = 3_600_000;
/** The first moment after a period (UAE time, UTC+4), e.g. «2026-11» → 1 Dec 2026 00:00 UAE. */
export function periodEnd(period: string): Date {
  const q = /^(\d{4})-Q([1-4])$/.exec(period);
  const m = /^(\d{4})-(\d{2})$/.exec(period);
  let y: number, nextMonth: number;
  if (q) { y = Number(q[1]); nextMonth = Number(q[2]) * 3; }
  else if (m) { y = Number(m[1]); nextMonth = Number(m[2]); }
  else { y = Number(period); nextMonth = 12; }
  return new Date(Date.UTC(y, nextMonth, 1) - 4 * H);
}
/** When a period becomes visible to an audience: the end of the period plus the delay. */
export function visibleFrom(period: string, audience: MarketAudience): Date {
  return new Date(periodEnd(period).getTime() + MARKET_DELAY_DAYS[audience] * 24 * H);
}
export function periodVisible(period: string, audience: MarketAudience, now: Date): boolean {
  return now.getTime() >= visibleFrom(period, audience).getTime();
}

export const UNIT_NAMES: Record<string, [string, string]> = {
  m2: ["م²", "m²"], m: ["متر", "m"], m3: ["م³", "m³"], kg: ["كجم", "kg"], l: ["لتر", "L"], piece: ["قطعة", "piece"], hour: ["ساعة", "hour"], day: ["يوم", "day"],
  week: ["أسبوع", "week"], month: ["شهر", "month"], visit: ["زيارة", "visit"], trip: ["رحلة", "trip"], set: ["مجموعة", "set"],
};

/** A unit as people read it. List series: «unit|w<band>» is wholesale from a minimum quantity; a package signature is never shown. */
export function unitLabel(u: string | null, lang: string): string {
  if (!u) return "";
  const [base, ...tags] = u.split("|");
  const name = base.split("/").map((p) => (UNIT_NAMES[p] ? UNIT_NAMES[p][lang === "ar" ? 0 : 1] : p)).join("/");
  const w = tags.find((t) => /^w\d+$/.test(t));
  const pkg = tags.find((t) => !/^w\d+$/.test(t));
  const parts = [name];
  if (w) parts.push(lang === "ar" ? `جملة من ${w.slice(1)} ${name}` : `wholesale from ${w.slice(1)} ${name}`);
  if (pkg) parts.push(lang === "ar" ? "باقة بسعر ثابت (محتوى ومواصفات واحدة)" : "fixed-price package (one content and spec)");
  return parts.join(" · ");
}
/** Package cells («unit|<signature>») are not shown to users: one package content is too narrow a group to explain. */
export const isPackageUnit = (u: string | null) => !!u && u.split("|").slice(1).some((t) => !/^w\d+$/.test(t));

const QUARTER_AR = ["الأول", "الثاني", "الثالث", "الرابع"];
/** Named periods: «ديسمبر 2026», «الربع الرابع 2026», «2026». */
export function periodName(p: string, lang: string): string {
  const m = /^(\d{4})-(\d{2})$/.exec(p);
  if (m) return new Intl.DateTimeFormat(lang === "ar" ? "ar-AE-u-nu-latn" : "en-GB", { timeZone: "UTC", month: "long", year: "numeric" }).format(new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, 15)));
  const q = /^(\d{4})-Q([1-4])$/.exec(p);
  if (q) return lang === "ar" ? `الربع ${QUARTER_AR[Number(q[2]) - 1]} ${q[1]}` : `Q${q[2]} ${q[1]}`;
  return p;
}
/** First and last day of a period (UAE calendar), for «من … إلى …». */
export function periodSpan(p: string): { from: string; to: string } {
  const end = new Date(periodEnd(p).getTime() + 4 * H - 24 * H);
  const q = /^(\d{4})-Q([1-4])$/.exec(p);
  const m = /^(\d{4})-(\d{2})$/.exec(p);
  const from = q ? `${q[1]}-${String((Number(q[2]) - 1) * 3 + 1).padStart(2, "0")}-01` : m ? `${p}-01` : `${p}-01-01`;
  return { from, to: end.toISOString().slice(0, 10) };
}
