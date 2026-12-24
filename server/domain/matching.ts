/**
 * Rule-based matching engine (works without AI). Explainable, no sensitive attributes.
 * A provider is *eligible* when: active + verified + specialized in the category subtree + serves the emirate
 * (+ invited/approved-supplier when visibility is restricted). Score only orders eligible providers.
 */
export type MatchProvider = {
  userId: number;
  /** The competition profile (a person can hold a service profile and one per merchant). */
  profileId?: string;
  verificationStatus: string;
  status: string;
  categoryIds: string[];
  emirates: string[];
  rating: number | null; // null = no reviews (never invented)
  reviewCount: number;
  completedCount: number;
  responseMinutes: number | null;
  capacityNote?: string | null;
  /** Per-specialty attributes; absent for callers that only know category ids (treated as "offers everything"). */
  specialties?: MatchSpecialty[];
};

/** service, sale and rental decide who a request reaches; transport and installation are services a seller or
 * rental provider adds (delivery, fitting, dismantling), shown on the profile and preferred where the request asks for them. */
export type OfferType = "service" | "sale" | "rental" | "transport" | "installation";
export type MatchSpecialty = {
  categoryId: string;
  isPrimary: boolean;
  offerTypes: OfferType[] | null; // null = all
  minOrderValue: number | null;
  capacityQty: number | null;
  capacityUnit: string | null;
  keywords: string[];
};

export type MatchRequest = {
  categoryId: string;
  categoryAncestors: string[]; // parent chain incl. self
  emirateCode: string | null;
  executionMode: "onsite" | "remote" | "hybrid";
  invitedUserIds?: number[] | null;
  supplierOnly?: boolean;
  /** Request type → what the buyer needs (service / sale / rental). Unknown types do not filter. */
  requestType?: string | null;
  /** Stated budget (AED) checked against each specialty's minimum order. Never shown to providers. */
  budget?: number | null;
  /** Title/description/category text used for keyword hits. */
  text?: string | null;
  /** Line quantities, for the soft capacity check. */
  quantities?: Array<{ qty: number; unit: string | null }>;
  /** Admin-tunable rules (system setting matching.rules). */
  rules?: Partial<MatchRules>;
  /** Services the request kind asks for besides the main one (installation, transport): providers who state them rank higher. */
  extras?: OfferType[];
};

export type MatchRules = { requireVerified: boolean; keywordWeight: number; primaryWeight: number; capacityPenalty: number };
export const DEFAULT_MATCH_RULES: MatchRules = { requireVerified: true, keywordWeight: 10, primaryWeight: 5, capacityPenalty: 10 };

/** What a request type asks for. rfq/tender/rfp/rfi are generic and accept any offer type. */
export function neededOfferType(requestType: string | null | undefined): OfferType | null {
  if (requestType === "supply") return "sale";
  if (requestType === "rental") return "rental";
  if (requestType === "service" || requestType === "recurring" || requestType === "multiphase") return "service";
  return null;
}

/** Arabic/Latin normalisation for keyword matching (alef/ya/ta-marbuta forms, diacritics, case). */
export function normalizeText(s: string): string {
  return s
    .toLowerCase()
    .replace(/[\u064B-\u0652\u0640]/g, "")
    .replace(/[أإآ]/g, "ا")
    .replace(/ى/g, "ي")
    .replace(/ة/g, "ه")
    .replace(/\s+/g, " ")
    .trim();
}

const UNIT_ALIASES: Record<string, string> = { "m3": "m3", "م3": "m3", "متر مكعب": "m3", "cbm": "m3", "m2": "m2", "م2": "m2", "متر مربع": "m2", "sqm": "m2", "m": "m", "متر": "m", "م": "m", "pcs": "pcs", "قطعة": "pcs", "piece": "pcs", "ton": "t", "طن": "t", "t": "t", "kg": "kg", "كغ": "kg", "كيلو": "kg" };
const NORMALIZED_UNITS = new Map(Object.entries(UNIT_ALIASES).map(([k, v]) => [normalizeText(k), v]));
export function normalizeUnit(u: string | null | undefined): string | null {
  if (!u) return null;
  const k = normalizeText(u).replace(/[³]/g, "3").replace(/[²]/g, "2");
  return NORMALIZED_UNITS.get(k) ?? k;
}

export type MatchResult = { userId: number; profileId?: string; eligible: boolean; reasons: string[]; score: number };

export const MATCH_WEIGHTS = { category: 30, rating: 25, completed: 20, response: 15, newProviderBoost: 10 };

export function evaluateProvider(req: MatchRequest, p: MatchProvider): MatchResult {
  const reasons: string[] = [];
  if (p.status !== "active") return { userId: p.userId, profileId: p.profileId, eligible: false, reasons: ["provider_suspended"], score: 0 };
  const rules = { ...DEFAULT_MATCH_RULES, ...(req.rules ?? {}) };
  if (rules.requireVerified && p.verificationStatus !== "verified") return { userId: p.userId, profileId: p.profileId, eligible: false, reasons: ["not_verified"], score: 0 };
  const catMatch = req.categoryAncestors.find((c) => p.categoryIds.includes(c));
  if (!catMatch) return { userId: p.userId, profileId: p.profileId, eligible: false, reasons: ["category_not_offered"], score: 0 };
  // specialties in the request's category subtree (exact first)
  const specs = (p.specialties ?? []).filter((sp) => req.categoryAncestors.includes(sp.categoryId));
  const need = neededOfferType(req.requestType);
  const fitting = need ? specs.filter((sp) => !sp.offerTypes || sp.offerTypes.length === 0 || sp.offerTypes.includes(need)) : specs;
  if (p.specialties && specs.length && !fitting.length) return { userId: p.userId, profileId: p.profileId, eligible: false, reasons: ["offer_type_not_offered"], score: 0 };
  if (req.budget != null && fitting.length && fitting.every((sp) => sp.minOrderValue != null && req.budget! < sp.minOrderValue)) {
    return { userId: p.userId, profileId: p.profileId, eligible: false, reasons: ["below_minimum_order"], score: 0 };
  }
  if (req.executionMode !== "remote" && req.emirateCode && !p.emirates.includes(req.emirateCode)) {
    return { userId: p.userId, profileId: p.profileId, eligible: false, reasons: ["outside_service_area"], score: 0 };
  }
  if (req.invitedUserIds && !req.invitedUserIds.includes(p.userId)) {
    return { userId: p.userId, profileId: p.profileId, eligible: false, reasons: ["not_invited"], score: 0 };
  }
  let score = MATCH_WEIGHTS.category;
  reasons.push(catMatch === req.categoryId ? "exact_category" : "parent_category");
  if (p.rating !== null && p.reviewCount > 0) {
    score += (p.rating / 5) * MATCH_WEIGHTS.rating;
    reasons.push("rated");
  } else {
    // new providers are not penalized or inflated: neutral boost, clearly labelled
    score += MATCH_WEIGHTS.newProviderBoost / 2;
    reasons.push("new_provider_no_reviews");
  }
  score += Math.min(1, p.completedCount / 10) * MATCH_WEIGHTS.completed;
  if (p.responseMinutes !== null) score += Math.max(0, 1 - p.responseMinutes / 1440) * MATCH_WEIGHTS.response;
  if (req.emirateCode && p.emirates.includes(req.emirateCode)) reasons.push("serves_area");
  if (need && fitting.some((sp) => sp.offerTypes?.includes(need))) reasons.push(`offers_${need}`);
  for (const x of req.extras ?? []) if (fitting.some((sp) => sp.offerTypes?.includes(x))) { score += 3; reasons.push(`offers_${x}`); }
  if (fitting.some((sp) => sp.isPrimary)) { score += rules.primaryWeight; reasons.push("primary_activity"); }
  if (req.text) {
    const hay = normalizeText(req.text);
    const hits = new Set(fitting.flatMap((sp) => sp.keywords).map(normalizeText).filter((k) => k.length >= 2 && hay.includes(k)));
    if (hits.size) { score += Math.min(1, hits.size / 3) * rules.keywordWeight; reasons.push("keyword_match"); }
  }
  if (req.quantities?.length) {
    const short = fitting.some((sp) => sp.capacityQty != null && req.quantities!.some((q) => normalizeUnit(q.unit) === normalizeUnit(sp.capacityUnit) && q.qty > sp.capacityQty!));
    const covers = fitting.some((sp) => sp.capacityQty != null && req.quantities!.every((q) => normalizeUnit(q.unit) !== normalizeUnit(sp.capacityUnit) || q.qty <= sp.capacityQty!));
    if (covers) reasons.push("capacity_covers_quantity");
    else if (short) { score -= rules.capacityPenalty; reasons.push("capacity_below_quantity"); }
  }
  score = Math.max(0, score);
  return { userId: p.userId, profileId: p.profileId, eligible: true, reasons, score: Math.round(score * 100) / 100 };
}

export function rankProviders(req: MatchRequest, providers: MatchProvider[]): MatchResult[] {
  return providers.map((p) => evaluateProvider(req, p)).filter((r) => r.eligible).sort((a, b) => b.score - a.score || a.userId - b.userId);
}
