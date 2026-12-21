/**
 * Company tenders: pure rules shared by server and client (stage, eligibility checks, scoring).
 * A tender is a company request run with formal procurement rules; these helpers hold no database access.
 */

export const TENDER_PARTICIPATION = ["prequal", "open", "invite"] as const;
export type TenderParticipation = (typeof TENDER_PARTICIPATION)[number];

export const PARTICIPATION_INFO: Record<TenderParticipation, { ar: string; en: string; hintAr: string; hintEn: string }> = {
  prequal: {
    ar: "التأهيل المسبق أولاً",
    en: "Prequalification first",
    hintAr: "يتقدم المزوّدون بطلب تأهيل ومستنداتهم، وتوافق الشركة على من يحق له تقديم عرض.",
    hintEn: "Providers apply with their documents; the company approves who may bid.",
  },
  open: {
    ar: "مفتوحة لكل المزوّدين الموثّقين",
    en: "Open to all verified providers",
    hintAr: "كل مزوّد موثّق في التخصص والمنطقة يستوفي الشروط يقدّم عرضه مباشرة.",
    hintEn: "Any verified provider in the specialty and area who meets the requirements can bid.",
  },
  invite: {
    ar: "بالدعوة فقط",
    en: "Invitation only",
    hintAr: "تختار الشركة المزوّدين المدعوّين، ولا يرى المناقصة غيرهم.",
    hintEn: "Only providers the company invites can see and bid.",
  },
};

export type TenderDocReq = { key: string; labelAr: string; labelEn: string };
export type TenderRequirements = {
  minExperienceYears?: number | null;
  minAnnualTurnover?: string | null;
  minProjectValue?: string | null;
  emirates?: string[];
  certifications?: string[];
  documents?: TenderDocReq[];
  notes?: string | null;
};

export type TenderCriterion = { key: string; labelAr: string; labelEn: string; weight: number };

export const DEFAULT_TECHNICAL_CRITERIA: TenderCriterion[] = [
  { key: "approach", labelAr: "منهجية التنفيذ والخطة", labelEn: "Method statement and plan", weight: 35 },
  { key: "experience", labelAr: "الخبرة والمشاريع المماثلة", labelEn: "Experience and similar projects", weight: 30 },
  { key: "team", labelAr: "الفريق والمعدات", labelEn: "Team and equipment", weight: 20 },
  { key: "hse", labelAr: "الصحة والسلامة والجودة", labelEn: "Health, safety and quality", weight: 15 },
];

export const DEFAULT_PRICE_WEIGHT = 40;
export const DEFAULT_PASS_SCORE = 70;

export type TenderAnswers = {
  experienceYears?: number | null;
  annualTurnover?: string | null;
  largestProjectValue?: string | null;
  emirates?: string[];
  certifications?: string[];
  notes?: string | null;
};

export type EligibilityCheck = { key: string; ok: boolean; required: string; given: string };

/**
 * Compares a provider's declared answers and documents with the tender's requirements. Every requirement
 * the company set produces one check; an empty requirement produces none.
 */
export function eligibilityChecks(req: TenderRequirements | null | undefined, ans: TenderAnswers | null | undefined, docs: Array<{ key: string; attachmentId: string }> = []): EligibilityCheck[] {
  const r = req ?? {};
  const a = ans ?? {};
  const out: EligibilityCheck[] = [];
  const num = (v: unknown) => (v === null || v === undefined || v === "" ? null : Number(v));
  if (num(r.minExperienceYears)) {
    const g = num(a.experienceYears);
    out.push({ key: "experience", ok: g !== null && g >= Number(r.minExperienceYears), required: String(r.minExperienceYears), given: g === null ? "" : String(g) });
  }
  if (num(r.minAnnualTurnover)) {
    const g = num(a.annualTurnover);
    out.push({ key: "turnover", ok: g !== null && g >= Number(r.minAnnualTurnover), required: String(r.minAnnualTurnover), given: g === null ? "" : String(g) });
  }
  if (num(r.minProjectValue)) {
    const g = num(a.largestProjectValue);
    out.push({ key: "projectValue", ok: g !== null && g >= Number(r.minProjectValue), required: String(r.minProjectValue), given: g === null ? "" : String(g) });
  }
  if (r.emirates?.length) {
    const have = new Set(a.emirates ?? []);
    const missing = r.emirates.filter((e) => !have.has(e));
    out.push({ key: "emirates", ok: missing.length === 0, required: r.emirates.join(","), given: (a.emirates ?? []).join(",") });
  }
  if (r.certifications?.length) {
    const have = new Set((a.certifications ?? []).map((c) => c.trim().toLowerCase()));
    const missing = r.certifications.filter((c) => !have.has(c.trim().toLowerCase()));
    out.push({ key: "certifications", ok: missing.length === 0, required: r.certifications.join(","), given: (a.certifications ?? []).join(",") });
  }
  for (const d of r.documents ?? []) {
    const hit = docs.some((x) => x.key === d.key && x.attachmentId);
    out.push({ key: `doc:${d.key}`, ok: hit, required: d.labelEn, given: hit ? "attached" : "" });
  }
  return out;
}

export type TenderStage = "setup" | "prequal" | "bidding" | "technical" | "financial" | "concluded" | "cancelled";

export const STAGE_LABELS: Record<TenderStage, { ar: string; en: string }> = {
  setup: { ar: "إعداد", en: "Setup" },
  prequal: { ar: "التأهيل المسبق", en: "Prequalification" },
  bidding: { ar: "استقبال العروض", en: "Receiving bids" },
  technical: { ar: "التقييم الفني", en: "Technical evaluation" },
  financial: { ar: "التقييم المالي", en: "Financial evaluation" },
  concluded: { ar: "منتهية", en: "Concluded" },
  cancelled: { ar: "ملغاة", en: "Cancelled" },
};

/** Stage derived from the request and the tender, never stored. */
export function tenderStage(
  t: { participation: string; prequalDeadline: Date | string | null; twoEnvelope: boolean; technicalClosedAt: Date | string | null; cancelledAt: Date | string | null },
  r: { status: string; quotesDeadline: Date | string },
  now: Date = new Date(),
): TenderStage {
  if (t.cancelledAt || r.status === "cancelled") return "cancelled";
  if (r.status === "draft" || r.status === "pending_approval") return "setup";
  if (["awarded", "partially_awarded", "in_progress", "completed", "no_award", "expired", "disputed"].includes(r.status)) return "concluded";
  const before = new Date(r.quotesDeadline).getTime() > now.getTime();
  if (before && r.status === "published") {
    if (t.participation === "prequal" && t.prequalDeadline && new Date(t.prequalDeadline).getTime() > now.getTime()) return "prequal";
    return "bidding";
  }
  if (t.twoEnvelope && !t.technicalClosedAt) return "technical";
  return "financial";
}

/** Average of one evaluator's criterion scores (0..100) weighted by the criteria weights. */
export function weightedTechnical(criteria: TenderCriterion[], scores: Record<string, number>): number {
  const wSum = criteria.reduce((s, c) => s + c.weight, 0);
  if (!wSum) return 0;
  const v = criteria.reduce((s, c) => s + c.weight * clampScore(scores[c.key]), 0) / wSum;
  return Math.round(v * 10) / 10;
}

export function clampScore(v: unknown): number {
  const n = Number(v);
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(100, n));
}

/** Technical score of one offer: the mean of all evaluators' weighted scores; null while nobody has scored it. */
export function technicalScore(criteria: TenderCriterion[], evaluations: Array<Record<string, number>>): number | null {
  if (!evaluations.length) return null;
  const v = evaluations.reduce((s, e) => s + weightedTechnical(criteria, e), 0) / evaluations.length;
  return Math.round(v * 10) / 10;
}

/**
 * Final ranking: price score = lowest total / this total × 100; final = technical × (100 − priceWeight)% + price × priceWeight%.
 * Offers without a technical score count it as 0, so they cannot rank on price alone.
 */
export function rankOffers<T extends { id: string; total: number | null; technical: number | null; eligible: boolean }>(offers: T[], priceWeight: number) {
  const pw = Math.max(0, Math.min(100, priceWeight)) / 100;
  const priced = offers.filter((o) => o.eligible && o.total !== null && o.total > 0);
  const minT = priced.length ? Math.min(...priced.map((o) => o.total!)) : null;
  const rows = offers.map((o) => {
    const price = o.eligible && minT && o.total ? Math.round(Math.min(100, (minT / o.total) * 100) * 10) / 10 : null;
    const final = o.eligible && price !== null ? Math.round(((o.technical ?? 0) * (1 - pw) + price * pw) * 10) / 10 : null;
    return { ...o, priceScore: price, finalScore: final, rank: 0 };
  });
  const ranked = rows.filter((r) => r.finalScore !== null).sort((a, b) => b.finalScore! - a.finalScore! || (a.total ?? 0) - (b.total ?? 0));
  ranked.forEach((r, i) => (r.rank = i + 1));
  return rows;
}

export function criteriaValid(c: TenderCriterion[]): boolean {
  return c.length > 0 && c.every((x) => x.weight > 0 && x.key && x.labelAr && x.labelEn) && new Set(c.map((x) => x.key)).size === c.length;
}
