/**
 * Market index phase 3 — the users' read layer (pure parts). What a release may hold, the delay, the count bands,
 * the all-categories index, the cell a card quotes, and that nothing exact or extreme leaves the server.
 */
import { describe, expect, it } from "vitest";
import { nBand, periodEnd, periodSpan, periodVisible, roundDisplay, unitLabel, visibleFrom } from "../../../shared/marketIndex";
import { quantile } from "./stats";
import { audienceOf, detailOf, lastMonthOf, overviewOf, pickCell, relativeIndex, releaseCells, toPublic, visibleCells, type Release, type ReleaseCell } from "./userView";

const row = (over: Record<string, unknown> = {}) => ({
  series: "award", categoryId: "CAT", kind: "service", basis: "unit", unit: "m2", emirateCode: null, buyerType: "all",
  periodKind: "month", period: "2026-06", n: 64, p25: "10.40", p50: "12.35", p75: "14.80", confidence: "medium", ...over,
});
const cell = (over: Partial<ReleaseCell> = {}): ReleaseCell => ({
  series: "award", categoryId: "CAT", kind: "service", basis: "unit", unit: "m2", emirateCode: null, periodKind: "month", period: "2026-06",
  p25: 10.4, p50: 12.35, p75: 14.8, n: { from: 50, to: 99 }, confidence: "medium", ...over,
});
const rel = (cells: ReleaseCell[]): Release => ({ version: 3, dataset: "live", buildId: "B1", builtAt: "2026-12-01T00:00:00Z", publishedAt: "2026-12-02T00:00:00Z", publishedByUserId: 1, cells });
const FORBIDDEN_KEYS = ["p05", "p95", "providers", "buyers", "topShare", "trimmedMean", "cv", "id", "buildId", "suppressedReason", "buyerType"];
const deepKeys = (v: unknown, out = new Set<string>()): Set<string> => {
  if (Array.isArray(v)) v.forEach((x) => deepKeys(x, out));
  else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) { out.add(k); deepKeys(x, out); }
  return out;
};

describe("MI3 — what a release may hold (releaseCells)", () => {
  const minN = () => 30;
  it("keeps awards and list prices only; offers after closing and confirmed transactions stay internal", () => {
    const out = releaseCells([row(), row({ series: "list" }), row({ series: "offer" }), row({ series: "confirmed" })], minN);
    expect(out.map((c) => c.series).sort()).toEqual(["award", "list"]);
  });
  it("drops hidden cells, buyer segments and package units, so none can be compared or subtracted", () => {
    const out = releaseCells([
      row({ confidence: "hidden", p50: null }), row({ buyerType: "individual" }), row({ buyerType: "business" }),
      row({ series: "list", unit: "piece|a1b2c3" }), row({ series: "list", unit: "piece|w50" }),
    ], minN);
    expect(out).toHaveLength(1);
    expect(out[0].unit).toBe("piece|w50"); // wholesale stays (its own group), the package does not
  });
  it("strips every exact or extreme field: no p05/p95, parties, shares, mean, ids; the count becomes a band", () => {
    const [c] = releaseCells([{ ...row(), p05: 1, p95: 99, providers: 12, buyers: 20, topShare: 0.2, trimmedMean: 12, id: "X" } as never], minN);
    for (const k of FORBIDDEN_KEYS) expect(c).not.toHaveProperty(k);
    expect(c.n).toEqual({ from: 50, to: 99 });
    expect(c.p50).toBe(12.35); // unrounded (P21): rounding happens on output only
  });
});

describe("MI3 — count bands (never the exact count)", () => {
  it("bands at 50/100/250/500/1000, the first starting at the approved minimum", () => {
    expect(nBand(30, 30)).toEqual({ from: 30, to: 49 });
    expect(nBand(49, 30)).toEqual({ from: 30, to: 49 });
    expect(nBand(50, 30)).toEqual({ from: 50, to: 99 });
    expect(nBand(99, 30)).toEqual({ from: 50, to: 99 });
    expect(nBand(250, 30)).toEqual({ from: 250, to: 499 });
    expect(nBand(4321, 30)).toEqual({ from: 1000, to: null });
  });
  it("two groups whose counts differ by one show the same band (no differencing by count)", () => {
    expect(nBand(61, 30)).toEqual(nBand(62, 30));
  });
});

describe("MI3 — publication delay from the end of the period (UAE time)", () => {
  it("a month ends at midnight UAE time of the next month", () => {
    expect(periodEnd("2026-11").toISOString()).toBe("2026-11-30T20:00:00.000Z");
    expect(periodEnd("2026-Q4").toISOString()).toBe("2026-12-31T20:00:00.000Z");
    expect(periodEnd("2026").toISOString()).toBe("2026-12-31T20:00:00.000Z");
  });
  it("buyers after 30 days, providers and merchants after 60, to the minute", () => {
    const at = visibleFrom("2026-10", "buyer");
    expect(at.toISOString()).toBe("2026-11-30T20:00:00.000Z");
    expect(periodVisible("2026-10", "buyer", new Date(at.getTime() - 60_000))).toBe(false);
    expect(periodVisible("2026-10", "buyer", at)).toBe(true);
    expect(visibleFrom("2026-10", "supply").toISOString()).toBe("2026-12-30T20:00:00.000Z");
    expect(periodVisible("2026-10", "supply", new Date("2026-12-26T12:00:00Z"))).toBe(false);
  });
  it("visibleCells applies the audience's delay", () => {
    const r = rel([cell({ period: "2026-10" }), cell({ period: "2026-11" })]);
    const now = new Date("2026-12-26T12:00:00Z");
    expect(visibleCells(r, "buyer", now).map((c) => c.period)).toEqual(["2026-10"]);
    expect(visibleCells(r, "supply", now)).toEqual([]);
    expect(visibleCells(null, "buyer", now)).toEqual([]);
  });
  it("periodSpan names the first and last day", () => {
    expect(periodSpan("2026-Q3")).toEqual({ from: "2026-07-01", to: "2026-09-30" });
    expect(periodSpan("2026-02")).toEqual({ from: "2026-02-01", to: "2026-02-28" });
  });
});

describe("MI3 — output: rounded medians and typical range only", () => {
  it("toPublic rounds for display and holds no forbidden field", () => {
    const p = toPublic(cell({ p25: 1234.4, p50: 1287.6, p75: 1349 }));
    expect(p).toMatchObject({ median: 1290, typicalLow: 1230, typicalHigh: 1350, transactions: { from: 50, to: 99 } });
    for (const k of FORBIDDEN_KEYS) expect(p).not.toHaveProperty(k);
  });
  it("overview and detail outputs never carry p05/p95, parties, shares or exact counts", () => {
    const cells = ["2026-04", "2026-05", "2026-06"].flatMap((period) => ["A", "B", "C"].map((categoryId) => cell({ period, categoryId })));
    const r = rel([...cells, cell({ periodKind: "quarter", period: "2026-Q2" })]);
    const now = new Date("2026-12-26T12:00:00Z");
    const ov = overviewOf(r, "buyer", now, { series: "award", periodKind: "quarter", emirateCode: null });
    const de = detailOf(r, "buyer", now, { series: "award", categoryId: "CAT", kind: "service", basis: "unit", unit: "m2", periodKind: "quarter", emirateCode: null });
    for (const out of [ov, de]) {
      const keys = deepKeys(out);
      for (const k of FORBIDDEN_KEYS) expect(keys.has(k), k).toBe(false);
      expect(keys.has("n")).toBe(false);
    }
    expect(de.emirates).toHaveLength(7); // every emirate listed; missing ones carry no figure
    expect(de.emirates.every((e) => e.cell === null)).toBe(true);
  });
  it("roundDisplay keeps the approved steps", () => {
    expect(roundDisplay(7.04)).toBe(7);
    expect(roundDisplay(57.4)).toBe(57);
    expect(roundDisplay(452)).toBe(450);
    expect(roundDisplay(1287.6)).toBe(1290);
  });
});

describe("MI3 — median method verified (type 7, equal weight per transaction)", () => {
  it("odd and even samples", () => {
    expect(quantile([3, 1, 2].sort((a, b) => a - b), 0.5)).toBe(2);
    expect(quantile([1, 2, 3, 4], 0.5)).toBe(2.5);
    expect(quantile([1, 2, 3, 4], 0.25)).toBe(1.75);
    expect(quantile([1, 2, 3, 4], 0.75)).toBe(3.25);
  });
});

describe("MI3 — trend and the all-categories index", () => {
  const now = new Date("2026-12-26T12:00:00Z");
  it("the trend leaves a gap empty and gives no change across it", () => {
    const r = rel([cell({ period: "2026-04" }), cell({ period: "2026-06", p50: 14 })]);
    const d = detailOf(r, "buyer", now, { series: "award", categoryId: "CAT", kind: "service", basis: "unit", unit: "m2", periodKind: "quarter", emirateCode: null });
    expect(d.trend.map((t) => t.median)).toEqual([null, null, null, 12, null, 14]);
    expect(d.change).toBeNull();
  });
  it("M-MI1: the trend ends with the selected period, never later than the latest visible month", () => {
    expect([lastMonthOf("2026-Q3"), lastMonthOf("2026-Q1"), lastMonthOf("2025"), lastMonthOf("2026-05")]).toEqual(["2026-09", "2026-03", "2025-12", "2026-05"]);
    const months = ["2026-01", "2026-02", "2026-03", "2026-04", "2026-05", "2026-06", "2026-07", "2026-08", "2026-09", "2026-10"].map((period, i) => cell({ period, p50: 10 + i }));
    const r = rel([...months, cell({ periodKind: "quarter", period: "2026-Q2" }), cell({ periodKind: "quarter", period: "2026-Q3" })]);
    const q = { series: "award" as const, categoryId: "CAT", kind: "service", basis: "unit" as const, unit: "m2", periodKind: "quarter" as const, emirateCode: null };
    expect(detailOf(r, "buyer", now, { ...q, period: "2026-Q2" }).trend.map((t) => t.period)).toEqual(["2026-01", "2026-02", "2026-03", "2026-04", "2026-05", "2026-06"]);
    expect(detailOf(r, "buyer", now, { ...q, period: "2026-Q3" }).trend.at(-1)?.period).toBe("2026-09");
    // with no period chosen the trend keeps the latest visible month (October, after the last complete quarter)
    expect(detailOf(r, "buyer", now, q).trend.at(-1)?.period).toBe("2026-10");
  });
  it("needs 3 groups in two consecutive months; chains equal-weight median ratios", () => {
    const g = (period: string, f: number) => ["A", "B", "C"].map((categoryId) => cell({ period, categoryId, p50: 10 * f }));
    expect(relativeIndex([...g("2026-05", 1), ...g("2026-06", 1.1)], "award", null)).toEqual([{ period: "2026-05", index: 100 }, { period: "2026-06", index: 110 }]);
    // only two groups: no index
    expect(relativeIndex([cell({ period: "2026-05", categoryId: "A" }), cell({ period: "2026-06", categoryId: "A" }), cell({ period: "2026-05", categoryId: "B" }), cell({ period: "2026-06", categoryId: "B" })], "award", null)).toEqual([]);
    // a missing month breaks the chain; only the latest unbroken run remains
    expect(relativeIndex([...g("2026-03", 1), ...g("2026-04", 1.2), ...g("2026-06", 1), ...g("2026-07", 1)], "award", null).map((p) => p.period)).toEqual(["2026-06", "2026-07"]);
  });
});

describe("MI3 — the cell a card quotes (pickCell)", () => {
  const cells = [
    cell({ periodKind: "quarter", period: "2026-Q2", emirateCode: "DXB", p50: 20 }),
    cell({ periodKind: "quarter", period: "2026-Q2", emirateCode: null, p50: 18 }),
    cell({ periodKind: "year", period: "2025", emirateCode: null, p50: 15 }),
    cell({ series: "list", periodKind: "month", period: "2026-06", unit: "piece", basis: "unit", p50: 30 }),
    cell({ series: "list", periodKind: "month", period: "2026-06", unit: "piece|w50", basis: "unit", p50: 22, n: { from: 250, to: 499 } }),
  ];
  it("the emirate first, else all emirates said so", () => {
    expect(pickCell(cells, { series: "award", categoryId: "CAT", emirateCode: "DXB" })).toMatchObject({ cell: { p50: 20 }, fellBack: false });
    expect(pickCell(cells, { series: "award", categoryId: "CAT", emirateCode: "SHJ" })).toMatchObject({ cell: { p50: 18 }, fellBack: true });
  });
  it("retail list prices only on the request card (wholesale never quoted there)", () => {
    expect(pickCell(cells, { series: "list", categoryId: "CAT", emirateCode: null })?.cell.unit).toBe("piece");
  });
  it("nothing for another category or kind", () => {
    expect(pickCell(cells, { series: "award", categoryId: "OTHER", emirateCode: null })).toBeNull();
    expect(pickCell(cells, { series: "award", categoryId: "CAT", emirateCode: null, kind: "supply" })).toBeNull();
  });
});

describe("MI3 — accounts and units", () => {
  it("buyers and companies read as buyers; providers and merchants as the supply side", () => {
    expect(audienceOf({ kind: "buyer" } as never)).toBe("buyer");
    expect(audienceOf({ kind: "company", orgId: "O" } as never)).toBe("buyer");
    expect(audienceOf({ kind: "provider" } as never)).toBe("supply");
    expect(audienceOf({ kind: "supplier", orgId: "S" } as never)).toBe("supply");
  });
  it("a package signature is never shown in a unit name", () => {
    expect(unitLabel("piece|w50", "en")).toBe("piece · wholesale from 50 piece");
    expect(unitLabel("m2", "ar")).toBe("م²");
  });
});
