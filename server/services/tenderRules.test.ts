import { describe, expect, it } from "vitest";
import { DEFAULT_TECHNICAL_CRITERIA, criteriaValid, eligibilityChecks, rankOffers, technicalScore, tenderStage, weightedTechnical } from "../../shared/tender";

const now = new Date("2026-06-01T10:00:00Z");
const h = (n: number) => new Date(now.getTime() + n * 3600_000);
const base = { participation: "prequal", prequalDeadline: h(24), twoEnvelope: true, technicalClosedAt: null, cancelledAt: null };

describe("tender stage", () => {
  it("follows the request and the deadlines", () => {
    expect(tenderStage(base, { status: "draft", quotesDeadline: h(48) }, now)).toBe("setup");
    expect(tenderStage(base, { status: "published", quotesDeadline: h(48) }, now)).toBe("prequal");
    expect(tenderStage({ ...base, prequalDeadline: h(-1) }, { status: "published", quotesDeadline: h(48) }, now)).toBe("bidding");
    expect(tenderStage({ ...base, participation: "open" }, { status: "published", quotesDeadline: h(48) }, now)).toBe("bidding");
    expect(tenderStage(base, { status: "published", quotesDeadline: h(-1) }, now)).toBe("technical");
    expect(tenderStage({ ...base, technicalClosedAt: h(-1) }, { status: "closed", quotesDeadline: h(-2) }, now)).toBe("financial");
    expect(tenderStage({ ...base, twoEnvelope: false }, { status: "published", quotesDeadline: h(-1) }, now)).toBe("financial");
    expect(tenderStage(base, { status: "awarded", quotesDeadline: h(-1) }, now)).toBe("concluded");
    expect(tenderStage({ ...base, cancelledAt: h(-1) }, { status: "cancelled", quotesDeadline: h(48) }, now)).toBe("cancelled");
  });
});

describe("eligibility checks", () => {
  const req = { minExperienceYears: 5, minAnnualTurnover: "1000000", emirates: ["DXB", "SHJ"], certifications: ["ISO 9001"], documents: [{ key: "license", labelAr: "الرخصة", labelEn: "Licence" }] };
  it("passes when every requirement is met", () => {
    const c = eligibilityChecks(req, { experienceYears: 7, annualTurnover: "2000000", emirates: ["DXB", "SHJ", "AUH"], certifications: ["iso 9001 "] }, [{ key: "license", attachmentId: "x" }]);
    expect(c.map((x) => x.key)).toEqual(["experience", "turnover", "emirates", "certifications", "doc:license"]);
    expect(c.every((x) => x.ok)).toBe(true);
  });
  it("reports each missing requirement", () => {
    const c = eligibilityChecks(req, { experienceYears: 2, emirates: ["DXB"] }, []);
    expect(c.filter((x) => !x.ok).map((x) => x.key)).toEqual(["experience", "turnover", "emirates", "certifications", "doc:license"]);
  });
  it("no requirements, no checks", () => {
    expect(eligibilityChecks({}, {}, [])).toEqual([]);
  });
});

describe("scoring and ranking", () => {
  it("weights the technical criteria and averages evaluators", () => {
    const all90 = { approach: 90, experience: 90, team: 90, hse: 90 };
    expect(weightedTechnical(DEFAULT_TECHNICAL_CRITERIA, all90)).toBe(90);
    expect(weightedTechnical(DEFAULT_TECHNICAL_CRITERIA, { approach: 100, experience: 0, team: 0, hse: 0 })).toBe(35);
    expect(weightedTechnical(DEFAULT_TECHNICAL_CRITERIA, { approach: 150, experience: -5 } as never)).toBe(35);
    expect(technicalScore(DEFAULT_TECHNICAL_CRITERIA, [])).toBeNull();
    expect(technicalScore(DEFAULT_TECHNICAL_CRITERIA, [all90, { approach: 70, experience: 70, team: 70, hse: 70 }])).toBe(80);
  });
  it("ranks by technical and price with the chosen weight; ineligible offers never rank", () => {
    const rows = rankOffers([
      { id: "a", total: 100000, technical: 90, eligible: true },
      { id: "b", total: 80000, technical: 75, eligible: true },
      { id: "c", total: 50000, technical: 40, eligible: false },
    ], 40);
    const a = rows.find((r) => r.id === "a")!;
    const b = rows.find((r) => r.id === "b")!;
    expect(b.priceScore).toBe(100);
    expect(a.priceScore).toBe(80);
    expect(a.finalScore).toBe(86); // 90×0.6 + 80×0.4
    expect(b.finalScore).toBe(85); // 75×0.6 + 100×0.4
    expect(a.rank).toBe(1);
    expect(b.rank).toBe(2);
    expect(rows.find((r) => r.id === "c")!.finalScore).toBeNull();
    expect(rankOffers([{ id: "a", total: 100, technical: null, eligible: true }], 100)[0].finalScore).toBe(100);
  });
  it("validates criteria", () => {
    expect(criteriaValid(DEFAULT_TECHNICAL_CRITERIA)).toBe(true);
    expect(criteriaValid([])).toBe(false);
    expect(criteriaValid([{ key: "a", labelAr: "أ", labelEn: "A", weight: 0 }])).toBe(false);
    expect(criteriaValid([{ key: "a", labelAr: "أ", labelEn: "A", weight: 5 }, { key: "a", labelAr: "ب", labelEn: "B", weight: 5 }])).toBe(false);
  });
});
