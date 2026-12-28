/**
 * Market index — from eligible lines to observations (pure, no database). Phase 2 fixes from the owner's review:
 *
 * - P14: the lines of one transaction that fall in the same indicator group become ONE observation (quantity-weighted
 *   net unit price; a lump-sum group adds its lines up). Counts, provider shares and the publication rule all work
 *   on transactions, so ten identical lines can never look like ten transactions.
 * - Outliers: flagged once per observation, over the widest comparable group (same series, category, kind, basis
 *   and unit, all emirates, buyer types and periods of the look-back), on a log scale (prices are skewed), beyond
 *   3 × IQR, only with 8 observations or more. The same observation is then left out of every group it belongs to,
 *   and counted once.
 * - P7-b: complementary suppression across buyer types (all = individuals + companies) as well as across emirates,
 *   repeated until nothing changes, so no hidden group can be worked out by subtraction.
 */
import { quantile, type HiddenReason } from "./stats";
import type { Basis, Kind } from "./normalize";

export type Dataset = "live" | "demo";
export type Series = "offer" | "award" | "confirmed" | "list";
export type BuyerType = "individual" | "business";

/** One eligible line, normalised. `weight` is its quantity in the line's own unit (1 for list prices). */
export type EligibleLine = {
  dataset: Dataset; series: Series; refType: "award" | "quotation" | "product" | "package"; refId: string;
  categoryId: string; kind: Kind; basis: Basis; unit: string | null; emirateCode: string | null; buyerType: BuyerType | null;
  at: Date; value: number; weight: number; providerParty: string; buyerParty: string;
};

export type Observation = Omit<EligibleLine, "weight"> & { lines: number; txKey: string };

export const groupKey = (r: { series: string; categoryId: string; kind: string; basis: string; unit: string | null }) => `${r.series}|${r.categoryId}|${r.kind}|${r.basis}|${r.unit ?? "-"}`;

/** P14: one observation per transaction and indicator group. */
export function collapse(lines: EligibleLine[]): Observation[] {
  const by = new Map<string, { o: Observation; wsum: number; vsum: number }>();
  for (const l of lines) {
    const txKey = `${l.refType}:${l.refId}`;
    const k = `${l.dataset}#${groupKey(l)}#${txKey}`;
    const w = l.weight > 0 ? l.weight : 1;
    const e = by.get(k);
    if (!e) {
      const { weight: _w, ...rest } = l;
      by.set(k, { o: { ...rest, lines: 1, txKey }, wsum: w, vsum: l.basis === "lump" ? l.value : l.value * w });
    } else {
      e.o.lines++;
      e.wsum += w;
      e.vsum += l.basis === "lump" ? l.value : l.value * w;
      if (l.at > e.o.at) e.o.at = l.at;
    }
  }
  return [...by.values()].map(({ o, wsum, vsum }) => ({ ...o, value: o.basis === "lump" ? vsum : vsum / wsum }));
}

/** Outliers once per observation over its widest comparable group, on a log scale (3 × IQR, 8 observations or more). */
export function flagOutliers(obs: Observation[], k = 3): { kept: Observation[]; outliers: Observation[] } {
  const groups = new Map<string, Observation[]>();
  for (const o of obs) {
    const g = `${o.dataset}#${groupKey(o)}`;
    const arr = groups.get(g);
    if (arr) arr.push(o); else groups.set(g, [o]);
  }
  const kept: Observation[] = [], outliers: Observation[] = [];
  for (const arr of groups.values()) {
    if (arr.length < 8) { kept.push(...arr); continue; }
    const logs = arr.map((o) => Math.log(o.value)).sort((a, b) => a - b);
    const q1 = quantile(logs, 0.25), q3 = quantile(logs, 0.75), iqr = q3 - q1;
    const lo = q1 - k * iqr, hi = q3 + k * iqr;
    for (const o of arr) { const v = Math.log(o.value); (v < lo || v > hi ? outliers : kept).push(o); }
  }
  return { kept, outliers };
}

type Suppressible = { n: number; hidden: HiddenReason | null };

/** One parent and its complementary children: if exactly one child is hidden under a shown parent, hide the smallest shown sibling too. */
function suppressOnce<T extends Suppressible>(parent: T | undefined, children: T[]): boolean {
  if (!parent || parent.hidden) return false;
  const hidden = children.filter((c) => c.hidden && c.n > 0);
  if (hidden.length !== 1) return false;
  const shown = children.filter((c) => !c.hidden).sort((a, b) => a.n - b.n);
  if (!shown.length) return false;
  shown[0].hidden = "complementary";
  return true;
}

export type SuppressCell = Suppressible & { dataset: string; series: string; categoryId: string; kind: string; basis: string; unit: string | null; emirateCode: string | null; buyerType: string; periodKind: string; period: string };

/**
 * P7-b: complementary suppression across emirates (all emirates = the sum of the emirates) and across buyer types
 * (all clients = individuals + companies), repeated until stable. Returns how many groups it hid.
 */
export function suppressAll<T extends SuppressCell>(cells: T[]): number {
  const k = (c: T) => `${c.dataset}#${groupKey(c)}#${c.periodKind}#${c.period}`;
  const byEmirate = new Map<string, { parent?: T; children: T[] }>();
  const byBuyer = new Map<string, { parent?: T; children: T[] }>();
  for (const c of cells) {
    const ek = `${k(c)}#${c.buyerType}`;
    const e = byEmirate.get(ek) ?? { children: [] };
    if (c.emirateCode === null) e.parent = c; else e.children.push(c);
    byEmirate.set(ek, e);
    const bk = `${k(c)}#${c.emirateCode ?? "ALL"}`;
    const b = byBuyer.get(bk) ?? { children: [] };
    if (c.buyerType === "all") b.parent = c; else b.children.push(c);
    byBuyer.set(bk, b);
  }
  let total = 0;
  for (let round = 0; round < 10; round++) {
    let changed = 0;
    for (const e of byEmirate.values()) if (suppressOnce(e.parent, e.children)) changed++;
    for (const b of byBuyer.values()) if (suppressOnce(b.parent, b.children)) changed++;
    total += changed;
    if (!changed) break;
  }
  return total;
}

/** The period just before `period` ("2026-12" → "2026-11", "2026-Q1" → "2025-Q4", "2026" → "2025"). */
export function previousPeriod(period: string): string {
  const q = /^(\d{4})-Q([1-4])$/.exec(period);
  if (q) return Number(q[2]) === 1 ? `${Number(q[1]) - 1}-Q4` : `${q[1]}-Q${Number(q[2]) - 1}`;
  const m = /^(\d{4})-(\d{2})$/.exec(period);
  if (m) return Number(m[2]) === 1 ? `${Number(m[1]) - 1}-12` : `${m[1]}-${String(Number(m[2]) - 1).padStart(2, "0")}`;
  return String(Number(period) - 1);
}

/**
 * P8-b: the change of the median between two CONSECUTIVE published periods only (never across a gap or a hidden
 * period). Returns null when the period before is missing or hidden.
 */
export function consecutiveChange(points: Array<{ period: string; p50: number | null; hidden: boolean }>): { from: string; to: string; pct: number } | null {
  if (points.length < 2) return null;
  const sorted = [...points].sort((a, b) => a.period.localeCompare(b.period));
  const last = sorted[sorted.length - 1], prev = sorted[sorted.length - 2];
  if (last.hidden || prev.hidden || last.p50 === null || prev.p50 === null || prev.p50 === 0) return null;
  if (previousPeriod(last.period) !== prev.period) return null;
  return { from: prev.period, to: last.period, pct: Math.round(((last.p50 - prev.p50) / prev.p50) * 1000) / 10 };
}
