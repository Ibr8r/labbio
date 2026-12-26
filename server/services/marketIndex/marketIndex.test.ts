import { describe, expect, it } from "vitest";
import { normalizePeriod, normalizeUnit } from "../../../shared/units";
import { aggregate, eligible, foldExclusions, makePartyResolver, type BuildContext, type CandidateLine, type EligibleRow } from "./build";
import { netUnitPrice, normalizeLine, periodKeys, uaeClock } from "./normalize";
import { APPROVED_FLOOR, confidence, cv, partyCounts, publishable, quantile, roundDisplay, splitOutliers, suppressComplementary, trimmedMean } from "./stats";
import { clampToFloor, DEFAULT_SETTINGS, settingsInput } from "./settings";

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
    expect(partyCounts(rows)).toEqual({ n: 4, providers: 3, buyers: 3, topShare: 0.5 });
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
  demoUsers: new Set(), suspendedUsers: new Set(), excluded: new Set(), settings: { ...DEFAULT_SETTINGS }, demoDatabase: false,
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
  const row = (i: number, over: Partial<EligibleRow> = {}): EligibleRow => ({
    dataset: "live", series: "award", refType: "award", refId: `A${i}`, categoryId: "CAT", kind: "service", basis: "lump", unit: null, emirateCode: i % 2 ? "AUH" : "DXB",
    buyerType: "individual", at: new Date("2026-11-10T08:00:00Z"), value: 150 + (i % 10) * 5, providerParty: `p${i % 12}`, buyerParty: `b${i % 15}`, ...over,
  });
  const find = (cells: ReturnType<typeof aggregate>["cells"], emirate: string | null, periodKind = "month", buyerType = "all") =>
    cells.find((c) => c.emirateCode === emirate && c.periodKind === periodKind && c.buyerType === buyerType)!;

  it("40 lines from 12 providers and 15 buyers: the all-emirates cell is shown with rounded stats", () => {
    const { cells } = aggregate(Array.from({ length: 40 }, (_, i) => row(i)), ctx());
    const all = find(cells, null);
    expect(all).toMatchObject({ n: 40, providers: 12, buyers: 15, hidden: null });
    expect(all.stats?.p50).toBeGreaterThan(0);
    expect(all.stats!.p50 % 5).toBe(0);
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
