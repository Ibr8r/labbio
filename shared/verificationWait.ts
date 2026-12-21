/**
 * How long an account has been waiting for staff to review its verification documents.
 * Fixed targets: past 24 hours a review is "due soon", past 48 hours it is late.
 */
export const VERIF_WARN_HOURS = 24;
export const VERIF_LATE_HOURS = 48;
/** Below this many recent reviews no "usual time" is claimed; the target is shown instead. */
export const VERIF_MIN_SAMPLES = 5;

export type WaitLevel = "ok" | "warn" | "late";

export function waitHours(since: Date | string | null | undefined, now = Date.now()): number | null {
  if (!since) return null;
  const t = new Date(since).getTime();
  return Number.isFinite(t) ? Math.max(0, (now - t) / 3600_000) : null;
}

export function waitLevel(hours: number | null): WaitLevel {
  if (hours == null || hours < VERIF_WARN_HOURS) return "ok";
  return hours < VERIF_LATE_HOURS ? "warn" : "late";
}

export function median(values: number[]): number | null {
  const v = values.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  if (!v.length) return null;
  const m = Math.floor(v.length / 2);
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
}

/** The usual review time in hours from real reviews, or null when there are too few to say. */
export function typicalReviewHours(samples: number[]): number | null {
  return samples.length >= VERIF_MIN_SAMPLES ? median(samples) : null;
}

const arCount = (n: number, one: string, two: string, few: string, many: string) =>
  n === 1 ? one : n === 2 ? two : n <= 10 ? `${n} ${few}` : `${n} ${many}`;

/**
 * "يومان و4 ساعات" / "2 days 4 h"; under an hour: "أقل من ساعة" / "under an hour".
 * Arabic after a preposition (قبل، منذ، خلال، حوالي) takes the "gen" form: "يومين"، "ساعتين".
 */
export function formatWait(hours: number, locale: "ar" | "en", form: "nom" | "gen" = "nom"): string {
  if (hours < 1) return locale === "ar" ? "أقل من ساعة" : "under an hour";
  const total = Math.floor(hours);
  const days = Math.floor(total / 24);
  const h = total % 24;
  if (locale === "en") {
    const dd = days ? `${days} day${days === 1 ? "" : "s"}` : "";
    const hh = h ? `${h} h` : "";
    return [dd, hh].filter(Boolean).join(" ");
  }
  const gen = form === "gen";
  const dd = days ? arCount(days, "يوم واحد", gen ? "يومين" : "يومان", "أيام", "يوماً") : "";
  const hh = h ? arCount(h, "ساعة واحدة", gen ? "ساعتين" : "ساعتان", "ساعات", "ساعة") : "";
  return [dd, hh].filter(Boolean).join(" و");
}
