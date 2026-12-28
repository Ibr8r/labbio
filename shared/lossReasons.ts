/** Why the buyer did not choose an offer. Codes only: the buyer picks from this list, nothing free-form reaches providers. */
export const LOSS_REASONS = ["price", "timeline", "scope", "warranty", "payment_terms", "experience", "communication", "other"] as const;
export type LossReason = (typeof LOSS_REASONS)[number];
export const LOSS_REASONS_MAX = 3;

export const LOSS_REASON_LABELS: Record<LossReason, { ar: string; en: string }> = {
  price: { ar: "السعر", en: "Price" },
  timeline: { ar: "مدة التنفيذ", en: "Timeline" },
  scope: { ar: "العرض لم يغطِّ كل المطلوب", en: "Did not cover the full scope" },
  warranty: { ar: "الضمان", en: "Warranty" },
  payment_terms: { ar: "شروط الدفع", en: "Payment terms" },
  experience: { ar: "الخبرة والتقييمات", en: "Experience and reviews" },
  communication: { ar: "التواصل وسرعة الرد", en: "Communication and response" },
  other: { ar: "سبب آخر", en: "Other reason" },
};

export function isLossReason(x: unknown): x is LossReason {
  return typeof x === "string" && (LOSS_REASONS as readonly string[]).includes(x);
}

/** Stored form: comma-joined codes in list order, unknown and repeated codes dropped, at most LOSS_REASONS_MAX. */
export function packLossReasons(list: readonly string[] | null | undefined): string | null {
  const set = new Set((list ?? []).filter(isLossReason));
  const out = LOSS_REASONS.filter((c) => set.has(c)).slice(0, LOSS_REASONS_MAX);
  return out.length ? out.join(",") : null;
}

export function unpackLossReasons(stored: string | null | undefined): LossReason[] {
  if (!stored) return [];
  return [...new Set(stored.split(",").map((x) => x.trim()).filter(isLossReason))];
}

export function lossReasonText(list: readonly LossReason[], lang: "ar" | "en"): string {
  return list.map((c) => LOSS_REASON_LABELS[c][lang]).join(lang === "ar" ? "، " : ", ");
}

export const LOSS_INSIGHT_DAYS = 180;

/** Counts reasons over a provider's lost offers. `explained` = offers that carried at least one reason. */
export function tallyLossReasons(stored: ReadonlyArray<string | null | undefined>) {
  const counts = new Map<LossReason, number>();
  let explained = 0;
  for (const row of stored) {
    const list = unpackLossReasons(row);
    if (list.length) explained++;
    for (const c of list) counts.set(c, (counts.get(c) ?? 0) + 1);
  }
  const top = [...counts.entries()].sort((a, b) => b[1] - a[1] || LOSS_REASONS.indexOf(a[0]) - LOSS_REASONS.indexOf(b[0])).map(([code, count]) => ({ code, count }));
  return { lost: stored.length, explained, top };
}

/** The reasons shown to one losing offer: "price" is not a reason for the offer that had the lowest price of all. */
export function lossReasonsFor(codes: LossReason[], position: { priceRank: number } | null): LossReason[] {
  return position?.priceRank === 1 ? codes.filter((c) => c !== "price") : codes;
}
