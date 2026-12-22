/**
 * Where a provider's offer stood among the request's offers, told to that provider after the decision. Ranks only,
 * never another provider's price or name, and only when there were at least MIN_OFFERS offers in the same currency,
 * so a rank cannot be read back into one competitor's price.
 */
export const POSITION_MIN_OFFERS = 3;

export type OfferPosition = {
  offers: number;
  /** 1 = the lowest price */
  priceRank: number;
  /** 1 = the shortest timeline; null when this offer or too few others gave one */
  timelineRank: number | null;
  timelineOf: number;
};

type Offer = { id: string; total: number; days: number | null; currency: string };

export function positionOf(mine: Offer, all: Offer[]): OfferPosition | null {
  const same = all.filter((o) => o.currency === mine.currency);
  if (same.length < POSITION_MIN_OFFERS || !same.some((o) => o.id === mine.id)) return null;
  // ties share the better rank
  const priceRank = 1 + same.filter((o) => o.total < mine.total).length;
  const timed = same.filter((o) => o.days != null);
  const timelineRank = mine.days != null && timed.length >= POSITION_MIN_OFFERS ? 1 + timed.filter((o) => o.days! < mine.days!).length : null;
  return { offers: same.length, priceRank, timelineRank, timelineOf: timelineRank == null ? 0 : timed.length };
}
