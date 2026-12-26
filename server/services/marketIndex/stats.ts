/**
 * Market index statistics (pure functions, no database): quantiles, trimmed mean, spread, the publication rule
 * (owner decision 26 Dec 2026: at least 30 comparable transactions, 10 independent providers, 10 independent buyers,
 * no provider above 20% of the sample, accounts of the same establishment or owner counted as one party), the
 * confidence level, display rounding and complementary suppression.
 */

/** Approved floors. Staff can raise them from the admin page; going below them needs a code change after review. */
export const APPROVED_FLOOR = { minN: 30, minProviders: 10, minBuyers: 10, maxShare: 0.2 } as const;
export type Thresholds = { minN: number; minProviders: number; minBuyers: number; maxShare: number };

/** Linear-interpolated quantile (type 7, as in spreadsheets) on a sorted array. */
export function quantile(sorted: number[], p: number): number {
  if (!sorted.length) throw new Error("empty sample");
  const pos = (sorted.length - 1) * p;
  const lo = Math.floor(pos), hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

/** Mean after dropping `cut` of the values at each end (10% by default). */
export function trimmedMean(sorted: number[], cut = 0.1): number {
  if (!sorted.length) throw new Error("empty sample");
  const k = Math.floor(sorted.length * cut);
  const mid = sorted.slice(k, sorted.length - k);
  return mid.reduce((a, b) => a + b, 0) / mid.length;
}

/** Coefficient of variation (sample standard deviation / mean); 0 for a single value. */
export function cv(values: number[]): number {
  if (values.length < 2) return 0;
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  if (mean === 0) return 0;
  const v = values.reduce((a, b) => a + (b - mean) ** 2, 0) / (values.length - 1);
  return Math.sqrt(v) / mean;
}

/** Splits values into kept and outliers: beyond Q1 − 3·IQR or Q3 + 3·IQR (only with 8 values or more). */
export function splitOutliers<T extends { value: number }>(rows: T[], k = 3): { kept: T[]; outliers: T[] } {
  if (rows.length < 8) return { kept: rows, outliers: [] };
  const s = rows.map((r) => r.value).sort((a, b) => a - b);
  const q1 = quantile(s, 0.25), q3 = quantile(s, 0.75), iqr = q3 - q1;
  const lo = q1 - k * iqr, hi = q3 + k * iqr;
  const kept: T[] = [], outliers: T[] = [];
  for (const r of rows) (r.value < lo || r.value > hi ? outliers : kept).push(r);
  return { kept, outliers };
}

export type HiddenReason = "min_n" | "min_providers" | "min_buyers" | "dominance" | "complementary";

/**
 * Party counts of a sample (each row is one observation = one transaction, P14): distinct providers and buyers, the
 * largest provider's share of the transactions and who it is (for the staff-only monitoring panel).
 */
export function partyCounts(rows: Array<{ providerParty: string; buyerParty: string }>) {
  const byProv = new Map<string, number>();
  const buyers = new Set<string>();
  for (const r of rows) { byProv.set(r.providerParty, (byProv.get(r.providerParty) ?? 0) + 1); buyers.add(r.buyerParty); }
  let top = 0, topParty: string | null = null;
  for (const [p, c] of byProv) if (c > top || (c === top && topParty !== null && p < topParty)) { top = c; topParty = p; }
  return { n: rows.length, providers: byProv.size, buyers: buyers.size, topShare: rows.length ? top / rows.length : 0, topParty };
}

/** The publication rule. Returns null when the cell may be shown, or the first reason it may not. */
export function publishable(c: { n: number; providers: number; buyers: number; topShare: number }, t: Thresholds): HiddenReason | null {
  if (c.n < t.minN) return "min_n";
  if (c.providers < t.minProviders) return "min_providers";
  if (c.buyers < t.minBuyers) return "min_buyers";
  if (c.topShare > t.maxShare + 1e-9) return "dominance";
  return null;
}

/** High: twice the thresholds with a moderate spread; medium: published; hidden otherwise. */
export function confidence(c: { n: number; providers: number; buyers: number; topShare: number; cv: number }, t: Thresholds): "high" | "medium" | "hidden" {
  if (publishable(c, t)) return "hidden";
  return c.n >= 2 * t.minN && c.providers >= 2 * t.minProviders && c.buyers >= 2 * t.minBuyers && c.cv <= 0.5 ? "high" : "medium";
}

/** Rounds a published value so it never reads as one party's exact price: 0.1 under 10, 1 under 100, 5 under 1000, else 10. */
export function roundDisplay(v: number): number {
  const step = v < 10 ? 0.1 : v < 100 ? 1 : v < 1000 ? 5 : 10;
  return Math.round(Math.round(v / step) * step * 100) / 100;
}

export type CellStats = { p05: number; p25: number; p50: number; p75: number; p95: number; trimmedMean: number; cv: number };
export function cellStats(values: number[]): CellStats {
  const s = [...values].sort((a, b) => a - b);
  return { p05: quantile(s, 0.05), p25: quantile(s, 0.25), p50: quantile(s, 0.5), p75: quantile(s, 0.75), p95: quantile(s, 0.95), trimmedMean: trimmedMean(s), cv: cv(s) };
}

/**
 * Complementary suppression across emirates: when the all-emirates cell is shown and exactly one emirate cell under it
 * is hidden, its size could be worked out by subtraction, so the smallest shown sibling is hidden too.
 * `groups` maps the parent key to its emirate cells; mutates `hidden` on the chosen sibling.
 */
export function suppressComplementary<T extends { n: number; hidden: HiddenReason | null }>(parent: T | undefined, children: T[]): number {
  if (!parent || parent.hidden) return 0;
  const hidden = children.filter((c) => c.hidden && c.n > 0);
  if (hidden.length !== 1) return 0;
  const shown = children.filter((c) => !c.hidden).sort((a, b) => a.n - b.n);
  if (!shown.length) return 0;
  shown[0].hidden = "complementary";
  return 1;
}
