/**
 * "You looked but did not send an offer": one reminder per request to providers who opened it (or were invited)
 * and have not submitted, in the last 24 hours before the offers deadline. Someone who opened the request in the
 * last 2 hours is still working on it and is not nagged; the last 30 minutes are left to the closing notices.
 */
export const QUOTE_REMIND_BEFORE_MS = 24 * 3600_000;
export const QUOTE_REMIND_QUIET_MS = 2 * 3600_000;
export const QUOTE_REMIND_LAST_MS = 30 * 60_000;

export function quoteReminderWindow(deadline: Date | string | null, now: Date | number = Date.now()): boolean {
  if (!deadline) return false;
  const left = new Date(deadline).getTime() - new Date(now).getTime();
  return left > QUOTE_REMIND_LAST_MS && left <= QUOTE_REMIND_BEFORE_MS;
}

/** An invitation counts as soon as it was sent; a view only once it is older than the quiet period. */
export function viewerIsDue(lastViewedAt: Date | string | null, now: Date | number = Date.now()): boolean {
  if (!lastViewedAt) return false;
  return new Date(now).getTime() - new Date(lastViewedAt).getTime() >= QUOTE_REMIND_QUIET_MS;
}

/** Hours left, rounded down, at least 1: for "closes in N hours". */
export function hoursLeft(deadline: Date | string, now: Date | number = Date.now()): number {
  return Math.max(1, Math.floor((new Date(deadline).getTime() - new Date(now).getTime()) / 3600_000));
}
