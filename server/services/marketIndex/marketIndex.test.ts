import { describe, expect, it } from "vitest";
import { normalizePeriod, normalizeUnit } from "../../../shared/units";
import { aggregate, bandOf, confirmedBlock, dedupeList, eligible, eligibleList, foldExclusions, makePartyResolver, monitoring, thresholdsFor, type BuildContext, type CandidateLine, type ConfirmedFacts, type ListCandidate } from "./build";
import { collapse, consecutiveChange, flagOutliers, previousPeriod, suppressAll, type EligibleLine, type Observation } from "./observe";
import { demoUserCondition, DEMO_MARKERS } from "./demoMarker";
import { netUnitPrice, normalizeLine, periodKeys, uaeClock } from "./normalize";
import { APPROVED_FLOOR, confidence, cv, partyCounts, publishable, quantile, roundDisplay, splitOutliers, suppressComplementary, trimmedMean } from "./stats";
import { clampToFloor, DEFAULT_SETTINGS, scheduleDecision, settingsInput } from "./settings";

const T = { ...APPROVED_FLOOR };

describe("market index — stats", () => {
  it("quantiles on odd and even samples", () => {
    expect(quantile([1, 2, 3, 4, 5], 0.5)).toBe(3);
    expect(quantile([1, 2, 3, 4], 0.5)).toBe(2.5);
    expect(quantile([10, 20, 30, 40, 50], 0.25)).toBe(20);
    expect(quantile([7], 0.95)).toBe(7);
  });
  it("trimmed mean drops 10% at each end; cv", () => {
    const s = [1, 10, 10, 10, 10, 10, 10, 10, 10, 1000];
    expect(trimmedMean(s)).toBe(10);
    expect(cv([5, 5, 5])).toBe(0);
    expect(cv([1])).toBe(0);
    expect(cv([10, 20])).toBeCloseTo(0.4714, 3);
  });
  it("approved floor is 30 / 10 / 10 / 20%", () => {
    expect(APPROVED_FLOOR).toEqual({ minN: 30, minProviders: 10, minBuyers: 10, maxShare: 0.2 });
  });
  it("publication rule at its edges", () => {
    const ok = { n: 30, providers: 10, buyers: 10, topShare: 0.2 };
    expect(publishable(ok, T)).toBeNull();
    expect(publishable({ ...ok, n: 29 }, T)).toBe("min_n");
    expect(publishable({ ...ok, providers: 9 }, T)).toBe("min_providers");
    expect(publishable({ ...ok, buyers: 9 }, T)).toBe("min_buyers");
    expect(publishable({ ...ok, topShare: 0.21 }, T)).toBe("dominance");
    expect(publishable({ ...ok, topShare: 0.2000000001 }, T)).toBeNull();
  });
  it("confidence: hidden / medium / high", () => {
    expect(confidence({ n: 29, providers: 10, buyers: 10, topShare: 0.1, cv: 0.1 }, T)).toBe("hidden");
    expect(confidence({ n: 30, providers: 10, buyers: 10, topShare: 0.1, cv: 0.1 }, T)).toBe("medium");
    expect(confidence({ n: 60, providers: 20, buyers: 20, topShare: 0.1, cv: 0.4 }, T)).toBe("high");
    expect(confidence({ n: 60, providers: 20, buyers: 20, topShare: 0.1, cv: 0.9 }, T)).toBe("medium");
  });
  it("party counts and top share", () => {
    const rows = [{ providerParty: "a", buyerParty: "x" }, { providerParty: "a", buyerParty: "y" }, { providerParty: "b", buyerParty: "y" }, { providerParty: "c", buyerParty: "z" }];
    expect(partyCounts(rows)).toEqual({ n: 4, providers: 3, buyers: 3, topShare: 0.5, topParty: "a" });
  });
  it("display rounding never shows the exact figure", () => {
    expect(roundDisplay(7.04)).toBe(7);
    expect(roundDisplay(57.4)).toBe(57);
    expect(roundDisplay(173)).toBe(175);
    expect(roundDisplay(1234)).toBe(1230);
  });
  it("outliers only beyond 3×IQR and only with 8+ values", () => {
    const base = [100, 101, 102, 103, 104, 105, 106, 107].map((value) => ({ value }));
    expect(splitOutliers([...base, { value: 5000 }]).outliers.map((r) => r.value)).toEqual([5000]);
    expect(splitOutliers([{ value: 1 }, { value: 5000 }]).outliers).toHaveLength(0);
  });
  it("complementary suppression hides one more sibling when exactly one is hidden", () => {
    const parent = { n: 100, hidden: null };
    const kids = [{ n: 5, hidden: "min_n" as const }, { n: 40, hidden: null }, { n: 55, hidden: null }];
    expect(suppressComplementary(parent, kids)).toBe(1);
    expect(kids[1].hidden).toBe("complementary");
    expect(kids[2].hidden).toBeNull();
    const two = [{ n: 5, hidden: "min_n" as const }, { n: 6, hidden: "min_n" as const }, { n: 89, hidden: null }];
    expect(suppressComplementary(parent, two)).toBe(0);
  });
});

describe("market index — units and normalisation", () => {
  it("unit synonyms in Arabic and English", () => {
    for (const u of ["م2", "متر مربع", "sqm", "m²", "Sq M"]) expect(normalizeUnit(u)?.unit).toBe("m2");
    expect(normalizeUnit("10 m")).toEqual({ unit: "m", factor: 10 });
    expect(normalizeUnit("طن")).toEqual({ unit: "kg", factor: 1000 });
    expect(normalizeUnit("بالكرتونة")).toBeNull();
    expect(normalizeUnit("")).toBeNull();
    expect(normalizePeriod("أسبوع")).toBe("week");
    expect(normalizePeriod("2 weeks")).toBeNull();
  });
  it("VAT-inclusive 105 at 5% becomes 100; line discount 10%", () => {
    expect(netUnitPrice({ unitPrice: 105, discountPct: 0, taxRatePct: 5, taxInclusive: true })).toBeCloseTo(100, 6);
    expect(netUnitPrice({ unitPrice: 200, discountPct: 10, taxRatePct: 5, taxInclusive: false })).toBe(180);
  });
  const line = { requestType: "supply", pricingModel: "unit_price", taxInclusive: false, unitPrice: 50, discountPct: 0, taxRatePct: 5, quantity: 20, unit: "متر مربع", rentalPeriodValue: null, rentalPeriodUnit: null };
  it("unit price per standard unit; unknown unit is skipped, never guessed", () => {
    expect(normalizeLine(line)).toEqual({ kind: "supply", basis: "unit", unit: "m2", value: 50 });
    expect(normalizeLine({ ...line, unit: "10 m" })).toEqual({ kind: "supply", basis: "unit", unit: "m", value: 5 });
    expect(normalizeLine({ ...line, unit: "كرتون" })).toEqual({ skip: "unit_unknown" });
  });
  it("lump sum keeps the line's net value; transport and installation are not lines", () => {
    expect(normalizeLine({ ...line, requestType: "service", pricingModel: "fixed", unit: null, quantity: 1, unitPrice: 175 })).toEqual({ kind: "service", basis: "lump", unit: null, value: 175 });
  });
  it("rental: 3 weeks becomes a weekly price per unit", () => {
    expect(normalizeLine({ ...line, requestType: "rental", pricingModel: "unit_rental", unit: "قطعة", unitPrice: 300, rentalPeriodValue: 3, rentalPeriodUnit: "week" })).toEqual({ kind: "rental", basis: "rental_period", unit: "piece/week", value: 100 });
    expect(normalizeLine({ ...line, requestType: "rental", pricingModel: "unit_rental", unit: "قطعة", rentalPeriodValue: null, rentalPeriodUnit: null })).toEqual({ skip: "rental_period_unknown" });
  });
  it("hourly offers are per hour", () => {
    expect(normalizeLine({ ...line, requestType: "service", pricingModel: "hourly", unit: null, unitPrice: 80 })).toMatchObject({ basis: "unit", unit: "hour", value: 80 });
  });
  it("periods in UAE time: 31 Dec 23:30 UAE is still December", () => {
    expect(periodKeys(new Date("2026-12-31T19:30:00Z"))).toEqual({ month: "2026-12", quarter: "2026-Q4", year: "2026" });
    expect(periodKeys(new Date("2026-12-31T20:30:00Z"))).toEqual({ month: "2027-01", quarter: "2027-Q1", year: "2027" });
    expect(uaeClock(new Date("2026-12-25T23:05:00Z"))).toEqual({ day: "2026-12-26", hour: 3 });
  });
});

describe("market index — parties, settings, exclusions", () => {
  it("accounts of one establishment or owner are one party", () => {
    const p = makePartyResolver(
      [{ id: "co", sourceOrgId: null, createdByUserId: 7 }, { id: "prov", sourceOrgId: "co", createdByUserId: 9 }, { id: "solo", sourceOrgId: null, createdByUserId: null }],
      [{ orgId: "co", userId: 1 }],
    );
    expect(p.provider(5, "prov")).toBe("u:1"); // provider org made from the company → the company's owner
    expect(p.buyer(1, null)).toBe("u:1"); // the owner buying personally is the same party
    expect(p.buyer(2, "co")).toBe("u:1"); // an employee buying for the company is the company
    expect(p.provider(3, "solo")).toBe("o:solo");
    expect(p.provider(4, null)).toBe("u:4");
  });
  it("thresholds never go below the approved floor", () => {
    expect(clampToFloor({ minN: 5, minProviders: 3, minBuyers: 3, maxShare: 0.5 })).toEqual(APPROVED_FLOOR);
    expect(clampToFloor({ minN: 50, minProviders: 12, minBuyers: 15, maxShare: 0.1 })).toEqual({ minN: 50, minProviders: 12, minBuyers: 15, maxShare: 0.1 });
    expect(clampToFloor(undefined)).toEqual(APPROVED_FLOOR);
    expect(settingsInput.safeParse({ ...DEFAULT_SETTINGS, thresholds: { ...APPROVED_FLOOR, minN: 29 } }).success).toBe(false);
    expect(settingsInput.safeParse({ ...DEFAULT_SETTINGS, thresholds: { ...APPROVED_FLOOR, maxShare: 0.25 } }).success).toBe(false);
    expect(settingsInput.safeParse({ ...DEFAULT_SETTINGS, thresholds: { ...APPROVED_FLOOR, minN: 40 } }).success).toBe(true);
  });
  it("latest exclusion entry wins", () => {
    const s = foldExclusions([
      { entityType: "award", entityId: "A", action: "market.exclude" },
      { entityType: "award", entityId: "B", action: "market.exclude" },
      { entityType: "award", entityId: "A", action: "market.unexclude" },
    ]);
    expect([...s]).toEqual(["award:B"]);
  });
});

/* ---------------------------------------------------------------- eligibility + aggregation */

const ctx = (over: Partial<BuildContext> = {}): BuildContext => ({
  demoUsers: new Set(), suspendedUsers: new Set(), suspendedOrgs: new Set(), excluded: new Set(), settings: { ...DEFAULT_SETTINGS }, demoDatabase: false,
  parties: makePartyResolver([], []), ...over,
});
const award = (over: Partial<CandidateLine> = {}): CandidateLine => ({
  series: "award", refType: "award", refId: "A1", at: new Date("2026-11-10T08:00:00Z"), currency: "AED", categoryId: "CAT", emirateCode: "AUH",
  requestType: "service", groupCode: null, competitionMode: "rfq", requestStatus: "awarded", providerUserId: 100, providerOrgId: null, buyerUserId: 200, buyerOrgId: null,
  pricingModel: "fixed", taxInclusive: false, unitPrice: 175, discountPct: 0, taxRatePct: 5, quantity: 1, unit: null, rentalPeriodValue: null, rentalPeriodUnit: null,
  signed: true, cancelled: false, disputed: false, creditNote: false, ...over,
});
const offer = (over: Partial<CandidateLine> = {}): CandidateLine => ({ ...award(), series: "offer", refType: "quotation", refId: "Q1", requestStatus: "closed", offerStatus: "submitted", offerExcluded: false, alternative: false, signed: undefined, ...over });
const reason = (r: ReturnType<typeof eligible>) => ("reason" in r ? r.reason : null);

describe("market index — eligibility", () => {
  it("a signed, active award in AED is eligible", () => {
    const r = eligible(award(), ctx());
    expect(reason(r)).toBeNull();
    expect(r).toMatchObject({ dataset: "live", basis: "lump", value: 175, providerParty: "u:100", buyerParty: "u:200", buyerType: "individual" });
  });
  it("leaves out what the study excludes", () => {
    expect(reason(eligible(award({ currency: "USD" }), ctx()))).toBe("currency");
    expect(reason(eligible(award({ requestType: "rfi" }), ctx()))).toBe("rfi");
    expect(reason(eligible(award({ groupCode: "G1" }), ctx()))).toBe("group_request");
    expect(reason(eligible(award({ signed: false }), ctx()))).toBe("not_signed");
    expect(reason(eligible(award({ cancelled: true }), ctx()))).toBe("cancelled");
    expect(reason(eligible(award({ disputed: true }), ctx()))).toBe("disputed");
    expect(reason(eligible(award({ creditNote: true }), ctx()))).toBe("credit_note");
    expect(reason(eligible(award({ emirateCode: null }), ctx()))).toBe("no_emirate");
    expect(reason(eligible(award(), ctx({ suspendedUsers: new Set([100]) })))).toBe("suspended_account");
    expect(reason(eligible(award(), ctx({ excluded: new Set(["award:A1"]) })))).toBe("manual");
    expect(reason(eligible(award({ buyerUserId: 100 }), ctx()))).toBe("same_party");
    expect(reason(eligible(award(), ctx({ settings: { ...DEFAULT_SETTINGS, categories: ["OTHER"] } })))).toBe("category_not_eligible");
  });
  it("offers only after the request closed, never auctions, tenders, drafts, withdrawn, excluded or alternatives", () => {
    expect(reason(eligible(offer(), ctx()))).toBeNull();
    expect(reason(eligible(offer({ requestStatus: "published" }), ctx()))).toBe("request_open");
    expect(reason(eligible(offer({ competitionMode: "auction" }), ctx()))).toBe("auction_or_tender");
    expect(reason(eligible(offer({ requestType: "tender" }), ctx()))).toBe("auction_or_tender");
    expect(reason(eligible(offer({ offerStatus: "withdrawn" }), ctx()))).toBe("offer_status");
    expect(reason(eligible(offer({ offerStatus: "draft" }), ctx()))).toBe("offer_status");
    expect(reason(eligible(offer({ offerExcluded: true }), ctx()))).toBe("offer_excluded");
    expect(reason(eligible(offer({ alternative: true }), ctx()))).toBe("alternative");
  });
  it("demo isolation: demo accounts, or a demo-only database, go to the demo dataset", () => {
    expect(eligible(award(), ctx({ demoUsers: new Set([200]) }))).toMatchObject({ dataset: "demo" });
    expect(eligible(award(), ctx({ demoDatabase: true }))).toMatchObject({ dataset: "demo" });
    expect(eligible(award(), ctx())).toMatchObject({ dataset: "live" });
  });
});

describe("market index — aggregation", () => {
  const row = (i: number, over: Partial<Observation> = {}): Observation => ({
    lines: 1, txKey: `award:A${i}`, dataset: "live", series: "award", refType: "award", refId: `A${i}`, categoryId: "CAT", kind: "service", basis: "lump", unit: null, emirateCode: i % 2 ? "AUH" : "DXB",
    buyerType: "individual", at: new Date("2026-11-10T08:00:00Z"), value: 150 + (i % 10) * 5, providerParty: `p${i % 12}`, buyerParty: `b${i % 15}`, ...over,
  });
  const find = (cells: ReturnType<typeof aggregate>["cells"], emirate: string | null, periodKind = "month", buyerType = "all") =>
    cells.find((c) => c.emirateCode === emirate && c.periodKind === periodKind && c.buyerType === buyerType)!;

  it("40 lines from 12 providers and 15 buyers: the all-emirates cell is shown, stats stored unrounded (P21)", () => {
    const { cells } = aggregate(Array.from({ length: 40 }, (_, i) => row(i)), ctx());
    const all = find(cells, null);
    expect(all).toMatchObject({ n: 40, providers: 12, buyers: 15, hidden: null });
    expect(all.stats?.p50).toBeGreaterThan(0);
    // P21: kept to the fils; rounding is for display only (roundDisplay at the read layer)
    const p50 = all.stats!.p50;
    expect(Math.round(p50 * 100) / 100).toBe(p50);
    const vals = Array.from({ length: 40 }, (_, i) => row(i)).map((r) => r.value).sort((a, b) => a - b);
    expect(p50).toBeCloseTo(quantile(vals, 0.5), 2);
    expect(find(cells, "AUH").hidden).toBe("min_n"); // 20 lines per emirate: below 30
  });
  it("one provider for every line: hidden for lack of providers, no price", () => {
    const { cells } = aggregate(Array.from({ length: 40 }, (_, i) => row(i, { providerParty: "solo" })), ctx());
    expect(find(cells, null)).toMatchObject({ hidden: "min_providers", stats: null, confidence: "hidden" });
  });
  it("a provider above 20% hides the cell (dominance)", () => {
    const rows = Array.from({ length: 40 }, (_, i) => row(i, { providerParty: i < 9 ? "big" : `p${i % 12}` }));
    expect(find(aggregate(rows, ctx()).cells, null).hidden).toBe("dominance");
  });
  it("demo and live never share a cell", () => {
    const rows = [...Array.from({ length: 40 }, (_, i) => row(i)), ...Array.from({ length: 40 }, (_, i) => row(i, { dataset: "demo" }))];
    const { cells } = aggregate(rows, ctx());
    const allLive = cells.find((c) => c.dataset === "live" && c.emirateCode === null && c.periodKind === "month" && c.buyerType === "all")!;
    const allDemo = cells.find((c) => c.dataset === "demo" && c.emirateCode === null && c.periodKind === "month" && c.buyerType === "all")!;
    expect(allLive.n).toBe(40);
    expect(allDemo.n).toBe(40);
  });
  it("different bases or units are never mixed", () => {
    const rows = [...Array.from({ length: 40 }, (_, i) => row(i)), ...Array.from({ length: 40 }, (_, i) => row(i, { basis: "unit", unit: "m2", value: 20 }))];
    const keys = new Set(aggregate(rows, ctx()).cells.filter((c) => c.emirateCode === null && c.periodKind === "month" && c.buyerType === "all").map((c) => c.cellKey));
    expect(keys.size).toBe(2);
  });
  it("is deterministic", () => {
    const rows = Array.from({ length: 40 }, (_, i) => row(i));
    const strip = (x: ReturnType<typeof aggregate>) => x.cells.map((c) => ({ ...c })).sort((a, b) => (a.cellKey + a.periodKind + a.period).localeCompare(b.cellKey + b.periodKind + b.period));
    expect(strip(aggregate(rows, ctx()))).toEqual(strip(aggregate(rows, ctx())));
  });
});

/* ---------------------------------------------------------------- phase 2 */

const line = (i: number, over: Partial<EligibleLine> = {}): EligibleLine => ({
  dataset: "live", series: "award", refType: "award", refId: `A${i}`, categoryId: "CAT", kind: "service", basis: "unit", unit: "m2", emirateCode: i % 2 ? "AUH" : "DXB",
  buyerType: "individual", at: new Date("2026-11-10T08:00:00Z"), value: 20 + (i % 10), weight: 1, providerParty: `p${i % 12}`, buyerParty: `b${i % 15}`, ...over,
});

describe("market index phase 2 — P14 one observation per transaction", () => {
  it("ten identical lines of one transaction are one observation, not ten", () => {
    const obs = collapse(Array.from({ length: 10 }, () => line(1, { refId: "T1", value: 50, weight: 3 })));
    expect(obs).toHaveLength(1);
    expect(obs[0]).toMatchObject({ lines: 10, value: 50, txKey: "award:T1" });
  });
  it("lines of one transaction are weighted by quantity; lump-sum lines add up", () => {
    const [u] = collapse([line(1, { refId: "T", value: 10, weight: 1 }), line(1, { refId: "T", value: 20, weight: 3 })]);
    expect(u.value).toBeCloseTo(17.5, 6);
    const [l] = collapse([line(1, { refId: "L", basis: "lump", unit: null, value: 100 }), line(1, { refId: "L", basis: "lump", unit: null, value: 250 })]);
    expect(l.value).toBe(350);
  });
  it("a transaction with many lines cannot dominate: shares and the rule count transactions", () => {
    // provider "big" has 1 transaction of 40 lines; 35 other transactions from 12 providers and 15 buyers
    const lines = [...Array.from({ length: 40 }, () => line(999, { refId: "BIG", providerParty: "big", buyerParty: "bx" })), ...Array.from({ length: 35 }, (_, i) => line(i))];
    const obs = collapse(lines);
    expect(obs).toHaveLength(36);
    const all = aggregate(obs, ctx()).cells.find((c) => c.emirateCode === null && c.buyerType === "all" && c.periodKind === "month")!;
    expect(all.n).toBe(36);
    expect(all.lines).toBe(75);
    expect(all.hidden).toBeNull();
  });
  it("the same transaction in two series stays apart, and overlapping groups do not add up", () => {
    const obs = collapse([line(1, { refId: "X" }), line(1, { refId: "X", series: "confirmed" })]);
    expect(obs.map((o) => o.series).sort()).toEqual(["award", "confirmed"]);
    const cells = aggregate(collapse(Array.from({ length: 40 }, (_, i) => line(i))), ctx()).cells;
    const all = cells.find((c) => c.emirateCode === null && c.buyerType === "all" && c.periodKind === "year")!;
    const sumEmirates = cells.filter((c) => c.emirateCode !== null && c.buyerType === "all" && c.periodKind === "year").reduce((a, c) => a + c.n, 0);
    expect(all.n).toBe(40);
    expect(sumEmirates).toBe(40); // each transaction once per level, never twice
  });
});

describe("market index phase 2 — outliers once, on a log scale", () => {
  it("an extreme price is flagged once over the widest comparable group and left out of every group", () => {
    const obs = collapse([...Array.from({ length: 30 }, (_, i) => line(i)), line(99, { refId: "OUT", value: 5000, providerParty: "odd" })]);
    const { kept, outliers } = flagOutliers(obs);
    expect(outliers.map((o) => o.refId)).toEqual(["OUT"]);
    expect(kept).toHaveLength(30);
    for (const c of aggregate(kept, ctx()).cells) expect(c.n).toBeLessThanOrEqual(30);
  });
  it("a skewed but plausible spread is not cut (log scale), and small groups are never trimmed", () => {
    const skew = collapse(Array.from({ length: 20 }, (_, i) => line(i, { value: 10 * 1.25 ** i })));
    expect(flagOutliers(skew).outliers).toHaveLength(0);
    const small = collapse([...Array.from({ length: 6 }, (_, i) => line(i)), line(9, { value: 9999 })]);
    expect(flagOutliers(small).outliers).toHaveLength(0);
  });
});

describe("market index phase 2 — P7-b and P8-b", () => {
  it("complementary suppression across buyer types: a shown all-clients group never leaves one hidden segment beside a shown one", () => {
    const base = { dataset: "live", series: "award", categoryId: "C", kind: "service", basis: "lump", unit: null, emirateCode: null, periodKind: "month", period: "2026-11" };
    const all = { ...base, buyerType: "all", n: 45, hidden: null };
    const ind = { ...base, buyerType: "individual", n: 35, hidden: null };
    const biz = { ...base, buyerType: "business", n: 10, hidden: "min_n" as const };
    expect(suppressAll([all, ind, biz])).toBe(1);
    expect(ind.hidden).toBe("complementary");
    expect(all.hidden).toBeNull();
  });
  it("suppression repeats until stable across emirates and buyer types", () => {
    const b = { dataset: "live", series: "award", categoryId: "C", kind: "service", basis: "lump", unit: null, periodKind: "month", period: "2026-11" };
    const cells = [
      { ...b, emirateCode: null, buyerType: "all", n: 90, hidden: null }, { ...b, emirateCode: "DXB", buyerType: "all", n: 60, hidden: null }, { ...b, emirateCode: "AUH", buyerType: "all", n: 30, hidden: null },
      { ...b, emirateCode: "AUH", buyerType: "individual", n: 20, hidden: "min_n" as const }, { ...b, emirateCode: "AUH", buyerType: "business", n: 10, hidden: "min_n" as const },
      { ...b, emirateCode: "DXB", buyerType: "individual", n: 40, hidden: null }, { ...b, emirateCode: "DXB", buyerType: "business", n: 20, hidden: "min_n" as const },
      { ...b, emirateCode: null, buyerType: "individual", n: 60, hidden: null }, { ...b, emirateCode: null, buyerType: "business", n: 30, hidden: null },
    ];
    suppressAll(cells);
    const get = (e: string | null, t: string) => cells.find((c) => c.emirateCode === e && c.buyerType === t)!;
    expect(get("DXB", "individual").hidden).toBe("complementary"); // DXB all − DXB business
    // then, under ALL individuals, DXB individual is hidden next to AUH individual (hidden): no single hidden child remains computable
    const indKids = cells.filter((c) => c.buyerType === "individual" && c.emirateCode !== null);
    expect(indKids.filter((c) => c.hidden).length === 0 || indKids.filter((c) => c.hidden).length !== 1).toBe(true);
  });
  it("the change is computed only between consecutive published periods", () => {
    expect(previousPeriod("2026-01")).toBe("2025-12");
    expect(previousPeriod("2026-Q1")).toBe("2025-Q4");
    expect(consecutiveChange([{ period: "2026-10", p50: 100, hidden: false }, { period: "2026-11", p50: 110, hidden: false }])).toEqual({ from: "2026-10", to: "2026-11", pct: 10 });
    expect(consecutiveChange([{ period: "2026-09", p50: 100, hidden: false }, { period: "2026-11", p50: 110, hidden: false }])).toBeNull(); // a gap
    expect(consecutiveChange([{ period: "2026-10", p50: null, hidden: true }, { period: "2026-11", p50: 110, hidden: false }])).toBeNull(); // hidden month
    expect(consecutiveChange([{ period: "2026-11", p50: 110, hidden: false }])).toBeNull(); // one point: no trend
  });
});

describe("market index phase 2 — P11 demo/test markers, P15 packages, P13 schedule", () => {
  it("creation markers only, never the email domain", () => {
    const where = demoUserCondition("u").queryChunks.map((c) => (typeof c === "object" && c && "value" in c ? ([] as string[]).concat((c as { value: string | string[] }).value).join("") : String(c))).join("");
    expect(DEMO_MARKERS.map((m) => m.key)).toEqual(["login_demo", "login_test", "openid_demo", "openid_seed_demo", "openid_seed_test"]);
    expect(where).toContain("u.loginMethod = 'test'");
    expect(where).toContain("u.openId LIKE 'seed-demo-%'");
    expect(where).toContain("u.openId LIKE 'seed-test-%'");
    expect(where).not.toMatch(/email/i);
  });
  it("a fixed-price package order is not a competition price", () => {
    expect(reason(eligible(award({ packageId: "PKG" }), ctx()))).toBe("package");
    expect(reason(eligible(offer({ packageId: "PKG" }), ctx()))).toBe("package");
    expect(reason(eligible(award({ series: "confirmed", packageId: "PKG", confirmedBlock: null }), ctx()))).toBe("package");
  });
  it("schedule: only inside 03:00–06:00 UAE, a retry 15 minutes after a failure, three tries a day, the next run known", () => {
    const at = (h: number, m = 0) => new Date(Date.UTC(2026, 11, 27, h - 4, m)); // UAE time on 27 Dec 2026
    expect(scheduleDecision(at(2, 30), [], true)).toEqual({ run: false, next: at(3) });
    expect(scheduleDecision(at(3, 1), [], true).run).toBe(true);
    expect(scheduleDecision(at(3, 10), [{ status: "failed", startedAt: at(3, 1) }], true)).toEqual({ run: false, next: at(3, 16) });
    expect(scheduleDecision(at(3, 17), [{ status: "failed", startedAt: at(3, 1) }], true).run).toBe(true);
    const tomorrow = new Date(at(3).getTime() + 86_400_000);
    expect(scheduleDecision(at(4), [{ status: "ok", startedAt: at(3, 1) }], true)).toEqual({ run: false, next: tomorrow });
    expect(scheduleDecision(at(5), [1, 2, 3].map((m) => ({ status: "failed", startedAt: at(3, m * 20) })), true)).toEqual({ run: false, next: tomorrow });
    expect(scheduleDecision(at(22, 59), [], true)).toEqual({ run: false, next: tomorrow }); // after a redeploy late in the day: waits for 03:00
    expect(scheduleDecision(at(3, 30), [], false)).toEqual({ run: false, next: null });
  });
});

describe("market index phase 2 — confirmed transactions", () => {
  const fin = { invoiceCount: 1, upcoming: "0.00", remaining: "0.00", owed: "0.00", awaitingConfirmation: "0.00", credited: "0.00", refunded: "0.00", creditOwed: "0.00" };
  const facts = (over: Partial<ConfirmedFacts> = {}): ConfirmedFacts => ({ bothSigned: true, contractOk: true, projectCompleted: true, returns: 0, taxInclusive: false, amountMatches: true, finance: fin, ...over });
  it("signed, completed, fully invoiced and fully paid with confirmed payments, no credits: confirmed", () => {
    expect(confirmedBlock(facts())).toBeNull();
  });
  it("every missing condition leaves it out, with its reason", () => {
    expect(confirmedBlock(undefined)).toBe("not_signed");
    expect(confirmedBlock(facts({ bothSigned: false }))).toBe("not_signed");
    expect(confirmedBlock(facts({ projectCompleted: false }))).toBe("not_completed");
    expect(confirmedBlock(facts({ returns: 1 }))).toBe("returns");
    expect(confirmedBlock(facts({ taxInclusive: true }))).toBe("financial_unverified"); // P3/P17
    expect(confirmedBlock(facts({ amountMatches: false }))).toBe("financial_unverified");
    expect(confirmedBlock(facts({ finance: { ...fin, invoiceCount: 0 } }))).toBe("no_invoice"); // no invoice is never "paid"
    expect(confirmedBlock(facts({ finance: { ...fin, upcoming: "500.00" } }))).toBe("not_fully_invoiced"); // issued invoices paid, value not all invoiced
    expect(confirmedBlock(facts({ finance: { ...fin, awaitingConfirmation: "100.00" } }))).toBe("payment_unconfirmed");
    expect(confirmedBlock(facts({ finance: { ...fin, remaining: "10.00", owed: "10.00" } }))).toBe("not_fully_paid");
    expect(confirmedBlock(facts({ finance: { ...fin, credited: "50.00" } }))).toBe("credit_note");
    expect(confirmedBlock(facts({ finance: { ...fin, refunded: "50.00" } }))).toBe("credit_note");
  });
  it("the award checks apply before the confirmation (cancelled, disputed, credit note)", () => {
    expect(reason(eligible(award({ series: "confirmed", disputed: true, confirmedBlock: null }), ctx()))).toBe("disputed");
    expect(reason(eligible(award({ series: "confirmed", confirmedBlock: "not_fully_paid" }), ctx()))).toBe("not_fully_paid");
    expect(eligible(award({ series: "confirmed", confirmedBlock: null }), ctx())).toMatchObject({ series: "confirmed", dataset: "live" });
  });
});

describe("market index phase 2 — list prices", () => {
  const cand = (i: number, over: Partial<ListCandidate> = {}): ListCandidate => ({
    refType: "product", refId: `P${i}`, orgId: `O${i % 12}`, ownerUserId: 1000 + (i % 12), orgStatus: "active", categoryId: "CAT", kind: "supply", currency: "AED", status: "active",
    available: true, price: 20 + (i % 7), unit: "kg", minQty: 1, identity: `sku:s${i}`, emirateCode: i % 2 ? "DXB" : "AUH", at: new Date("2026-12-01T00:00:00Z"), ...over,
  });
  const now = new Date("2026-12-26T00:00:00Z");
  const ok = (c: ListCandidate) => { const e = eligibleList(c, ctx(), now); if ("reason" in e) throw new Error(e.reason); return e; };
  it("archived, unavailable, priced on request, foreign currency, unknown pack size: left out", () => {
    const r = (c: ListCandidate) => { const e = eligibleList(c, ctx(), now); return "reason" in e ? e.reason : null; };
    expect(r(cand(1, { status: "archived" }))).toBe("unavailable");
    expect(r(cand(1, { available: false }))).toBe("unavailable");
    expect(r(cand(1, { price: null }))).toBe("no_price");
    expect(r(cand(1, { currency: "USD" }))).toBe("currency");
    expect(r(cand(1, { unit: "box" }))).toBe("unit_unknown");
    expect(r(cand(1, { orgStatus: "suspended" }))).toBe("suspended_account");
    expect(r(cand(1, { ownerUserId: 5 }))).toBeNull();
    expect(eligibleList(cand(1, { ownerUserId: 5 }), ctx({ demoUsers: new Set([5]) }), now)).toMatchObject({ dataset: "demo" });
  });
  it("retail and wholesale never mix: the minimum quantity, unit and basis are in the group", () => {
    expect(ok(cand(1)).unit).toBe("kg");
    expect(ok(cand(1, { minQty: 25 })).unit).toBe("kg|w10");
    expect(ok(cand(1, { unit: "10 kg", minQty: 1, price: 150 }))).toMatchObject({ unit: "kg|w10", value: 15 }); // a 10 kg bag: per kg, from 10 kg
    expect(bandOf(1)).toBeNull();
    expect(bandOf(2)).toBe(2);
    expect(bandOf(1200)).toBe(1000);
  });
  it("packages of different content are never in one group", () => {
    const a = ok(cand(1, { refType: "package", kind: "service", unit: "unit", identity: "pkg:aaaaaa" }));
    const b = ok(cand(2, { refType: "package", kind: "service", unit: "unit", identity: "pkg:bbbbbb" }));
    expect(a.unit).not.toBe(b.unit);
  });
  it("the same product listed twice by one supplier (or two establishments of one owner) counts once", () => {
    const ctxOwner = ctx({ parties: makePartyResolver([{ id: "O1", sourceOrgId: null, createdByUserId: 77 }, { id: "O2", sourceOrgId: null, createdByUserId: 77 }], []) });
    const l1 = eligibleList(cand(1, { orgId: "O1", ownerUserId: 77, identity: "sku:same", price: 30 }), ctxOwner, now);
    const l2 = eligibleList(cand(2, { orgId: "O2", ownerUserId: 77, identity: "sku:same", price: 28 }), ctxOwner, now);
    const { kept, duplicates } = dedupeList([l1, l2] as never);
    expect(kept).toHaveLength(1);
    expect(kept[0].value).toBe(28);
    expect(duplicates).toHaveLength(1);
  });
  it("list thresholds: 30 listings from 10 suppliers, one supplier at most 20%, no buyer rule; one supplier with 30 products is hidden", () => {
    expect(thresholdsFor("list", APPROVED_FLOOR)).toEqual({ ...APPROVED_FLOOR, minBuyers: 0 });
    expect(thresholdsFor("award", APPROVED_FLOOR)).toEqual(APPROVED_FLOOR);
    const spread = collapse(dedupeList(Array.from({ length: 36 }, (_, i) => ok(cand(i)))).kept);
    const shown = aggregate(spread, ctx()).cells.find((c) => c.emirateCode === null && c.unit === "kg")!;
    expect(shown).toMatchObject({ series: "list", periodKind: "month", period: "2026-12", buyerType: "all", n: 36, hidden: null });
    expect(aggregate(spread, ctx()).cells.every((c) => c.periodKind === "month")).toBe(true); // monthly snapshots only
    const solo = collapse(dedupeList(Array.from({ length: 30 }, (_, i) => ok(cand(i, { orgId: "ONE", ownerUserId: 1 })))).kept);
    expect(aggregate(solo, ctx()).cells.find((c) => c.emirateCode === null)!.hidden).toBe("min_providers");
  });
});

describe("market index phase 2 — monitoring is read-only data", () => {
  it("near the cap, self-dealing, repeated outliers and sharp jumps are listed, nothing else", () => {
    const mk = (period: string, p50: number, topShare: number) => ({ dataset: "live" as const, cellKey: "award|C|service|lump|-|ALL|all", series: "award" as const, categoryId: "C", kind: "service" as const, basis: "lump" as const, unit: null,
      emirateCode: null, buyerType: "all" as const, periodKind: "month" as const, period, n: 40, providers: 12, buyers: 15, topShare, topParty: "u:9", lines: 40,
      stats: { p05: 1, p25: 1, p50, p75: 1, p95: 1, trimmedMean: 1, cv: 0.1 }, confidence: "medium" as const, hidden: null });
    const outliers = [1, 2].map((i) => ({ ...line(i), lines: 1, txKey: `award:A${i}`, providerParty: "u:5" }));
    const m = monitoring([mk("2026-10", 100, 0.19), mk("2026-11", 140, 0.1)], outliers as never, [{ dataset: "live", series: "award", refType: "award", refId: "S1" }], APPROVED_FLOOR);
    expect(m.live.nearCap).toHaveLength(1);
    expect(m.live.selfDealing.count).toBe(1);
    expect(m.live.outlierProviders).toEqual([{ party: "u:5", count: 2, series: { award: 2 } }]);
    expect(m.live.medianJumps).toEqual([expect.objectContaining({ from: "2026-10", to: "2026-11", pct: 40 })]);
    expect(m.demo.nearCap).toHaveLength(0);
  });
});
