/**
 * Market index — the ONE read layer for users (phase 3). Every price a buyer, company, provider or merchant sees, on any
 * page, in the request card, in the offer comparison or in «اسأل لبيبد», comes from here and from nothing else.
 * It never calculates prices: it reads the engine's cells as frozen in a published release.
 *
 * Gates, in this order (each one tested):
 *  1. the flags: market.index AND the part's flag (OFF by default; checked on the server, not only by hiding the page);
 *  2. the account the person is in (buyer/company = buyers, provider/merchant = supply side);
 *  3. the dataset: the demo database reads the demo release only, any other database the live release only (never mixed);
 *  4. the series users may see (owner decision: awards and list prices; offers after closing and confirmed transactions stay internal);
 *  5. the publication delay from the end of the statistical period (30 days for buyers, 60 for the supply side);
 *  6. published cells only: a hidden cell is not in the release at all, so it gives neither a number nor a hint;
 *  7. what never leaves: exact counts, providers, buyers, the largest share, the 5th/95th percentiles, the mean, ids;
 *  8. display rounding at the moment of output (P21), never in the calculation;
 *  9. no value made by subtraction: the engine's complementary suppression holds, only buyerType "all" is used, and
 *     the all-categories index chains ratios of published medians only;
 * 10. a rate limit per person against systematic extraction.
 *
 * Fixed releases (owner decision): users never see the internal daily build. Staff publish a release from the last good
 * build; it is kept in system_settings ("market.release.<dataset>", data only, no table) and stays until the next one.
 */
import { sql } from "drizzle-orm";
import { FLAGS, UAE_EMIRATES } from "../../domain/constants";
import { type DbOrTx, flagEnabled, forbidden } from "../core";
import type { AccountScope } from "../accountScope";
import { thresholdsFor } from "./build";
import { consecutiveChange, previousPeriod } from "./observe";
import { getMarketSettings } from "./settings";
import { MARKET_DELAY_DAYS, USER_SERIES, isPackageUnit, nBand, periodVisible, roundDisplay, visibleFrom, type MarketAudience, type NBand, type UserPeriodKind, type UserSeries } from "../../../shared/marketIndex";

export type Dataset = "live" | "demo";
export type MarketPart = "analytics" | "price_card" | "offer_context" | "ask";

/* ------------------------------------------------------------------ release (frozen copy of published cells) */

/** A published cell as frozen in a release: medians and the typical range as calculated, the count as a band only. */
export type ReleaseCell = {
  series: UserSeries; categoryId: string; kind: string; basis: "unit" | "lump" | "rental_period"; unit: string | null;
  emirateCode: string | null; periodKind: UserPeriodKind; period: string;
  p25: number; p50: number; p75: number; n: NBand; confidence: "high" | "medium";
};
export type Release = { version: number; dataset: Dataset; buildId: string; builtAt: string; publishedAt: string; publishedByUserId: number; cells: ReleaseCell[] };

export const releaseKey = (ds: Dataset) => `market.release.${ds}`;
export const datasetForUsers = (): Dataset => (process.env.LABBIO_DEMO_DATABASE === "yes" ? "demo" : "live");

type CellRow = {
  series: string; categoryId: string; kind: string; basis: string; unit: string | null; emirateCode: string | null; buyerType: string;
  periodKind: string; period: string; n: number; p25: string | number | null; p50: string | number | null; p75: string | number | null; confidence: string;
};

/** Pure: which engine cells may go into a release, and how they are reduced (no providers, buyers, shares, p05/p95, mean, exact n). */
export function releaseCells(cells: CellRow[], minNFor: (series: UserSeries) => number): ReleaseCell[] {
  const out: ReleaseCell[] = [];
  for (const c of cells) {
    if (!(USER_SERIES as readonly string[]).includes(c.series)) continue;
    if (c.buyerType !== "all") continue; // no split by buyer type: one less pair of groups to compare
    if (c.confidence === "hidden" || c.p50 === null || c.p25 === null || c.p75 === null) continue;
    if (isPackageUnit(c.unit)) continue;
    const series = c.series as UserSeries;
    out.push({
      series, categoryId: c.categoryId, kind: c.kind, basis: c.basis as ReleaseCell["basis"], unit: c.unit, emirateCode: c.emirateCode,
      periodKind: c.periodKind as UserPeriodKind, period: c.period, p25: Number(c.p25), p50: Number(c.p50), p75: Number(c.p75),
      n: nBand(c.n, minNFor(series)), confidence: c.confidence as "high" | "medium",
    });
  }
  return out;
}

let releaseCache = new Map<Dataset, { at: number; value: Release | null }>();
export function invalidateRelease() { releaseCache = new Map(); }

export async function loadRelease(d: DbOrTx, ds: Dataset): Promise<Release | null> {
  const hit = releaseCache.get(ds);
  if (hit && Date.now() - hit.at < 60_000) return hit.value;
  const r = (await d.execute(sql`SELECT value FROM system_settings WHERE \`key\` = ${releaseKey(ds)} LIMIT 1`)) as unknown as [Array<{ value: unknown }>];
  let v = r[0][0]?.value as Release | string | undefined;
  if (typeof v === "string") { try { v = JSON.parse(v) as Release; } catch { v = undefined; } }
  const value = v && typeof v === "object" && Array.isArray(v.cells) ? v : null;
  releaseCache.set(ds, { at: Date.now(), value });
  return value;
}

/** Staff: freeze the cells of the last good build of a dataset as the next release. */
export async function publishRelease(d: DbOrTx, ds: Dataset, userId: number): Promise<{ version: number; cells: number; buildId: string }> {
  const last = (await d.execute(sql`SELECT id, finishedAt FROM market_index_builds WHERE status = 'ok' ORDER BY finishedAt DESC LIMIT 1`)) as unknown as [Array<{ id: string; finishedAt: string | Date }>];
  const build = last[0][0];
  if (!build) throw forbidden("No completed market index build to publish");
  const settings = await getMarketSettings(d);
  const rows = (await d.execute(sql`SELECT series, categoryId, kind, basis, unit, emirateCode, buyerType, periodKind, period, n, p25, p50, p75, confidence
    FROM market_index_cells WHERE dataset = ${ds}`)) as unknown as [CellRow[]];
  const cells = releaseCells(rows[0], (series) => thresholdsFor(series, settings.thresholds).minN);
  const prev = await loadRelease(d, ds);
  const value: Release = { version: (prev?.version ?? 0) + 1, dataset: ds, buildId: build.id, builtAt: new Date(build.finishedAt).toISOString(), publishedAt: new Date().toISOString(), publishedByUserId: userId, cells };
  await d.execute(sql`INSERT INTO system_settings (\`key\`, value, updatedByUserId) VALUES (${releaseKey(ds)}, ${JSON.stringify(value)}, ${userId}) ON DUPLICATE KEY UPDATE value = VALUES(value), updatedByUserId = VALUES(updatedByUserId)`);
  invalidateRelease();
  return { version: value.version, cells: cells.length, buildId: build.id };
}

/* ------------------------------------------------------------------ gates */

export function audienceOf(scope: AccountScope): MarketAudience {
  return scope.kind === "buyer" || scope.kind === "company" ? "buyer" : "supply";
}

/** Which parts are on for this audience (no throw: the screens use it to show or hide; the server still checks each call). */
export async function partsOn(audience: MarketAudience): Promise<Record<MarketPart, boolean>> {
  const [master, analytics, supply, card, offer, ask] = await Promise.all([
    flagEnabled(FLAGS.marketIndex), flagEnabled(FLAGS.marketAnalytics), flagEnabled(FLAGS.marketAnalyticsSupply),
    flagEnabled(FLAGS.marketPriceCard), flagEnabled(FLAGS.marketOfferContext), flagEnabled(FLAGS.marketAsk),
  ]);
  const page = audience === "buyer" ? analytics : supply;
  return {
    analytics: master && page,
    // the request card and the offer comparison are buyer tools only
    price_card: master && card && audience === "buyer",
    offer_context: master && offer && audience === "buyer",
    // the assistant answers only where that audience's page is open too
    ask: master && ask && page,
  };
}

export async function requirePart(part: MarketPart, audience: MarketAudience) {
  const on = await partsOn(audience);
  if (!on[part]) throw forbidden("Market prices are not available");
}

/* ------------------------------------------------------------------ pure reads over a release */

export type PublicCell = {
  series: UserSeries; categoryId: string; kind: string; basis: ReleaseCell["basis"]; unit: string | null; emirateCode: string | null;
  periodKind: UserPeriodKind; period: string; median: number; typicalLow: number; typicalHigh: number; transactions: NBand; confidence: "high" | "medium";
};
/** Gate 8: rounded only here, at the moment of output. */
export function toPublic(c: ReleaseCell): PublicCell {
  return {
    series: c.series, categoryId: c.categoryId, kind: c.kind, basis: c.basis, unit: c.unit, emirateCode: c.emirateCode, periodKind: c.periodKind, period: c.period,
    median: roundDisplay(c.p50), typicalLow: roundDisplay(c.p25), typicalHigh: roundDisplay(c.p75), transactions: c.n, confidence: c.confidence,
  };
}

/** Gate 5: only periods past the delay for this audience. */
export function visibleCells(rel: Release | null, audience: MarketAudience, now: Date): ReleaseCell[] {
  if (!rel) return [];
  return rel.cells.filter((c) => periodVisible(c.period, audience, now));
}

export const groupOf = (c: Pick<ReleaseCell, "series" | "categoryId" | "kind" | "basis" | "unit">) => `${c.series}|${c.categoryId}|${c.kind}|${c.basis}|${c.unit ?? "-"}`;

function latestPeriod(cells: ReleaseCell[], kind: UserPeriodKind): string | null {
  let best: string | null = null;
  for (const c of cells) if (c.periodKind === kind && (best === null || c.period > best)) best = c.period;
  return best;
}

/** Change between two consecutive published periods, from the calculated medians (never across a gap). */
function changeOf(cells: ReleaseCell[], c: ReleaseCell): { from: string; to: string; pct: number } | null {
  const prev = cells.find((x) => x.periodKind === c.periodKind && x.period === previousPeriod(c.period) && groupOf(x) === groupOf(c) && x.emirateCode === c.emirateCode);
  if (!prev) return null;
  return consecutiveChange([{ period: prev.period, p50: prev.p50, hidden: false }, { period: c.period, p50: c.p50, hidden: false }]);
}

/**
 * The all-categories index (base 100): month to month, the equally weighted mean of the median ratios of the groups
 * published in BOTH months (at least 3 groups, else the chain stops). Only the latest unbroken run is returned.
 */
export function relativeIndex(cells: ReleaseCell[], series: UserSeries, emirateCode: string | null, months = 12): Array<{ period: string; index: number }> {
  const monthCells = cells.filter((c) => c.series === series && c.periodKind === "month" && c.emirateCode === emirateCode);
  const byPeriod = new Map<string, Map<string, number>>();
  for (const c of monthCells) {
    const m = byPeriod.get(c.period) ?? new Map<string, number>();
    m.set(groupOf(c), c.p50);
    byPeriod.set(c.period, m);
  }
  const periods = [...byPeriod.keys()].sort();
  if (!periods.length) return [];
  const run: Array<{ period: string; ratio: number | null }> = [{ period: periods[0], ratio: null }];
  for (let i = 1; i < periods.length; i++) {
    const p = periods[i], q = periods[i - 1];
    const a = byPeriod.get(q)!, b = byPeriod.get(p)!;
    const ratios: number[] = [];
    if (previousPeriod(p) === q) for (const [g, v] of b) { const u = a.get(g); if (u && u > 0) ratios.push(v / u); }
    if (ratios.length < 3) { run.length = 0; run.push({ period: p, ratio: null }); continue; }
    run.push({ period: p, ratio: ratios.reduce((x, y) => x + y, 0) / ratios.length });
  }
  if (run.length < 2) return [];
  let idx = 100;
  const out = run.map((r) => { if (r.ratio !== null) idx *= r.ratio; return { period: r.period, index: Math.round(idx * 10) / 10 }; });
  return out.slice(-months);
}

export type OverviewInput = { series: UserSeries; periodKind: UserPeriodKind; emirateCode: string | null; period?: string };
export function overviewOf(rel: Release | null, audience: MarketAudience, now: Date, input: OverviewInput) {
  const cells = visibleCells(rel, audience, now).filter((c) => c.series === input.series);
  const kind: UserPeriodKind = input.series === "list" ? "month" : input.periodKind;
  const periods = [...new Set(cells.filter((c) => c.periodKind === kind).map((c) => c.period))].sort().reverse().slice(0, 12);
  const period = input.period && periods.includes(input.period) ? input.period : periods[0] ?? null;
  const rowsAll = period ? cells.filter((c) => c.periodKind === kind && c.period === period && c.emirateCode === input.emirateCode) : [];
  const rows = rowsAll
    .map((c) => ({ ...toPublic(c), change: changeOf(cells, c) }))
    // the band, not the exact count, orders the table; ties keep the category order
    .sort((a, b) => b.transactions.from - a.transactions.from || a.categoryId.localeCompare(b.categoryId));
  const index = relativeIndex(cells, input.series, input.emirateCode);
  const indexChange = index.length >= 2 ? Math.round(((index[index.length - 1].index - index[index.length - 2].index) / index[index.length - 2].index) * 1000) / 10 : null;
  return {
    release: rel ? { version: rel.version, builtAt: rel.builtAt, publishedAt: rel.publishedAt } : null,
    delayDays: MARKET_DELAY_DAYS[audience], periodKind: kind, period, periods, rows, index, indexChange,
    categories: new Set(rowsAll.map((r) => r.categoryId)).size,
  };
}

/** The last calendar month of a period: "2026-Q3" → "2026-09", "2026" → "2026-12", "2026-05" → itself. */
export function lastMonthOf(period: string): string {
  const q = /^(\d{4})-Q([1-4])$/.exec(period);
  if (q) return `${q[1]}-${String(Number(q[2]) * 3).padStart(2, "0")}`;
  if (/^\d{4}$/.test(period)) return `${period}-12`;
  return period;
}

export type DetailInput = { series: UserSeries; categoryId: string; kind: string; basis: ReleaseCell["basis"]; unit: string | null; periodKind: UserPeriodKind; period?: string; emirateCode: string | null };
export function detailOf(rel: Release | null, audience: MarketAudience, now: Date, input: DetailInput) {
  const cells = visibleCells(rel, audience, now).filter((c) => c.series === input.series && c.categoryId === input.categoryId);
  const kind: UserPeriodKind = input.series === "list" ? "month" : input.periodKind;
  const g = groupOf({ series: input.series, categoryId: input.categoryId, kind: input.kind, basis: input.basis, unit: input.unit });
  const mine = cells.filter((c) => groupOf(c) === g);
  const periods = [...new Set(mine.filter((c) => c.periodKind === kind && c.emirateCode === input.emirateCode).map((c) => c.period))].sort().reverse();
  const period = input.period && periods.includes(input.period) ? input.period : periods[0] ?? null;
  const head = period ? mine.find((c) => c.periodKind === kind && c.period === period && c.emirateCode === input.emirateCode) ?? null : null;
  // trend: 6 calendar months ending with the latest visible month; when the user picks a period, they end with that
  // period instead (M-MI1: the chart follows the chosen quarter, year or month, never later than the latest visible
  // month). The chart's title names its months either way. A month without a published cell stays empty (null).
  const lastMonth = latestPeriod(mine.filter((c) => c.emirateCode === input.emirateCode), "month");
  const selEnd = input.period && period === input.period ? lastMonthOf(period) : null;
  const trendEnd = lastMonth && selEnd && selEnd < lastMonth ? selEnd : lastMonth;
  const trend: Array<{ period: string; median: number | null }> = [];
  if (trendEnd) {
    let p = trendEnd;
    for (let i = 0; i < 6; i++) { const c = mine.find((x) => x.periodKind === "month" && x.period === p && x.emirateCode === input.emirateCode); trend.unshift({ period: p, median: c ? roundDisplay(c.p50) : null }); p = previousPeriod(p); }
  }
  const lastCell = trendEnd ? mine.find((x) => x.periodKind === "month" && x.period === trendEnd && x.emirateCode === input.emirateCode) ?? null : null;
  const change = lastCell ? changeOf(mine, lastCell) : null;
  // every emirate is listed; one without a published cell reads «not enough» (each row has its own threshold)
  const emirates = period ? UAE_EMIRATES.map((e) => {
    const c = mine.find((x) => x.periodKind === kind && x.period === period && x.emirateCode === e.code);
    return { emirateCode: e.code, cell: c ? toPublic(c) : null };
  }) : [];
  const groups = [...new Map(cells.map((c) => [groupOf(c), { kind: c.kind, basis: c.basis, unit: c.unit }])).values()];
  return {
    release: rel ? { version: rel.version, builtAt: rel.builtAt, publishedAt: rel.publishedAt } : null,
    delayDays: MARKET_DELAY_DAYS[audience], periodKind: kind, period, periods, cell: head ? toPublic(head) : null, trend, change, emirates, groups,
  };
}

/**
 * The cell to quote for a category: the latest visible quarter, else the latest visible year; the emirate first, else
 * all emirates (said so). With a basis/unit, only that group; otherwise the group with the widest band.
 */
export function pickCell(cells: ReleaseCell[], q: { series: UserSeries; categoryId: string; emirateCode: string | null; kind?: string | null; basis?: string | null; unit?: string | null }): { cell: ReleaseCell; fellBack: boolean } | null {
  const own = cells.filter((c) => c.series === q.series && c.categoryId === q.categoryId && (!q.kind || c.kind === q.kind) && (!q.basis || c.basis === q.basis) && (q.unit === undefined || q.unit === null || c.unit === q.unit)
    && (q.series !== "list" || !(c.unit ?? "").includes("|w"))); // the request card quotes retail list prices only
  const kinds = q.series === "list" ? (["month"] as const) : (["quarter", "year"] as const);
  const places: Array<[string | null, boolean]> = q.emirateCode ? [[q.emirateCode, false], [null, true]] : [[null, false]];
  for (const kind of kinds) {
    const period = latestPeriod(own, kind);
    if (!period) continue;
    for (const [em, fellBack] of places) {
      const pool = own.filter((c) => c.periodKind === kind && c.period === period && c.emirateCode === em).sort((a, b) => b.n.from - a.n.from);
      if (pool[0]) return { cell: pool[0], fellBack };
    }
  }
  return null;
}

export function visibleFromDate(period: string, audience: MarketAudience) { return visibleFrom(period, audience); }
