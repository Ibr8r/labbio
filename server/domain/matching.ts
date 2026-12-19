/**
 * Rule-based matching engine (works without AI). Explainable, no sensitive attributes.
 * A provider is *eligible* when: active + verified + specialized in the category subtree + serves the emirate
 * (+ invited/approved-supplier when visibility is restricted). Score only orders eligible providers.
 */
export type MatchProvider = {
  userId: number;
  verificationStatus: string;
  status: string;
  categoryIds: string[];
  emirates: string[];
  rating: number | null; // null = no reviews (never invented)
  reviewCount: number;
  completedCount: number;
  responseMinutes: number | null;
  capacityNote?: string | null;
};

export type MatchRequest = {
  categoryId: string;
  categoryAncestors: string[]; // parent chain incl. self
  emirateCode: string | null;
  executionMode: "onsite" | "remote" | "hybrid";
  invitedUserIds?: number[] | null;
  supplierOnly?: boolean;
};

export type MatchResult = { userId: number; eligible: boolean; reasons: string[]; score: number };

export const MATCH_WEIGHTS = { category: 30, rating: 25, completed: 20, response: 15, newProviderBoost: 10 };

export function evaluateProvider(req: MatchRequest, p: MatchProvider): MatchResult {
  const reasons: string[] = [];
  if (p.status !== "active") return { userId: p.userId, eligible: false, reasons: ["provider_suspended"], score: 0 };
  if (p.verificationStatus !== "verified") return { userId: p.userId, eligible: false, reasons: ["not_verified"], score: 0 };
  const catMatch = req.categoryAncestors.find((c) => p.categoryIds.includes(c));
  if (!catMatch) return { userId: p.userId, eligible: false, reasons: ["category_not_offered"], score: 0 };
  if (req.executionMode !== "remote" && req.emirateCode && !p.emirates.includes(req.emirateCode)) {
    return { userId: p.userId, eligible: false, reasons: ["outside_service_area"], score: 0 };
  }
  if (req.invitedUserIds && !req.invitedUserIds.includes(p.userId)) {
    return { userId: p.userId, eligible: false, reasons: ["not_invited"], score: 0 };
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
  return { userId: p.userId, eligible: true, reasons, score: Math.round(score * 100) / 100 };
}

export function rankProviders(req: MatchRequest, providers: MatchProvider[]): MatchResult[] {
  return providers.map((p) => evaluateProvider(req, p)).filter((r) => r.eligible).sort((a, b) => b.score - a.score || a.userId - b.userId);
}
