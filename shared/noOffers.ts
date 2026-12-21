/**
 * "No offers yet": when a published request with no offer should be flagged to its buyer, to the providers it
 * matched and to staff. After 48 hours, or half of the offer window when that is shorter (so a 2-day request is
 * flagged after a day), and never in its last hour, when the closing notices take over.
 */
export const NO_OFFER_ALERT_MAX_MS = 48 * 3600_000;
const MIN_MS = 3600_000;

export function noOfferAlertAt(publishedAt: Date | string, deadline: Date | string): Date {
  const p = new Date(publishedAt).getTime();
  const window = new Date(deadline).getTime() - p;
  return new Date(p + Math.max(MIN_MS, Math.min(NO_OFFER_ALERT_MAX_MS, window / 2)));
}

export function noOfferAlertDue(publishedAt: Date | string | null, deadline: Date | string, now: Date | number = Date.now()): boolean {
  if (!publishedAt) return false;
  const t = new Date(now).getTime();
  return t >= noOfferAlertAt(publishedAt, deadline).getTime() && t < new Date(deadline).getTime() - MIN_MS;
}
