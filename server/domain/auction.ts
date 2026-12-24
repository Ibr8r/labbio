import Decimal from "decimal.js";

/** Pure auction rules: all time decisions take `serverNow` (never the client clock). */
export type AuctionState = {
  status: "scheduled" | "running" | "closed" | "cancelled";
  startAt: Date;
  endAt: Date;
  decrementType: "amount" | "percent";
  decrementValue: string;
  minBid: string | null;
  maxBid: string | null;
  antiSnipeEnabled: boolean;
  antiSnipeWindowSec: number;
  antiSnipeExtendSec: number;
  maxExtensions: number;
  extensionsUsed: number;
};

export type BidCheck =
  | { ok: true; extension?: { newEndAt: Date } }
  | { ok: false; code: "NOT_STARTED" | "CLOSED" | "CANCELLED" | "BELOW_MIN_DECREMENT" | "ABOVE_MAX_BID" | "BELOW_MIN_BID" | "SAME_PROVIDER_HIGHER" | "SAME_AS_CURRENT"; message: string };

export type PreviousBid = { providerUserId: number; amount: string } | null;

/** Effective auction status from the server clock (scheduled→running when start passed). */
export function effectiveStatus(a: AuctionState, serverNow: Date): AuctionState["status"] {
  if (a.status === "closed" || a.status === "cancelled") return a.status;
  if (serverNow >= a.endAt) return "closed";
  if (serverNow < a.startAt) return "scheduled";
  return "running";
}

/**
 * Validate a new total bid amount (the provider's total offer in the request currency).
 * Rules (announced before start):
 * - only inside [startAt, endAt) on server time
 * - first bid by a provider must be ≤ maxBid (if set) and ≥ minBid (if set)
 * - a new bid must be strictly lower than the provider's own active bid
 * - improvement: by at least decrementValue (absolute or % of own previous bid); the first bid only needs min/max bounds
 * - anti-sniping: a valid bid inside the last window extends endAt by extendSec, up to maxExtensions
 */
export function checkBid(a: AuctionState, p: PreviousBid, amount: string, serverNow: Date): BidCheck {
  const st = effectiveStatus(a, serverNow);
  if (st === "cancelled") return { ok: false, code: "CANCELLED", message: "Auction was cancelled" };
  if (st === "scheduled") return { ok: false, code: "NOT_STARTED", message: "Auction has not started" };
  if (st === "closed") return { ok: false, code: "CLOSED", message: "Auction is closed" };
  const amt = new Decimal(amount);
  if (!amt.isFinite() || amt.lte(0)) return { ok: false, code: "BELOW_MIN_BID", message: "Invalid amount" };
  if (a.minBid && amt.lt(new Decimal(a.minBid))) return { ok: false, code: "BELOW_MIN_BID", message: `Bid below minimum ${a.minBid}` };
  if (a.maxBid && amt.gt(new Decimal(a.maxBid))) return { ok: false, code: "ABOVE_MAX_BID", message: `Bid above maximum ${a.maxBid}` };
  if (p) {
    const prev = new Decimal(p.amount);
    if (amt.eq(prev)) return { ok: false, code: "SAME_AS_CURRENT", message: "This is already your current bid; enter a lower amount" };
    if (amt.gt(prev)) return { ok: false, code: "SAME_PROVIDER_HIGHER", message: "A confirmed bid cannot be raised; withdraw it through the documented request instead" };
    const step = a.decrementType === "percent" ? prev.times(new Decimal(a.decrementValue).div(100)) : new Decimal(a.decrementValue);
    if (prev.minus(amt).lt(step.minus(new Decimal("0.000001")))) {
      return { ok: false, code: "BELOW_MIN_DECREMENT", message: `Improvement must be at least ${step.toFixed(2)}` };
    }
  }
  const msToEnd = a.endAt.getTime() - serverNow.getTime();
  if (a.antiSnipeEnabled && msToEnd <= a.antiSnipeWindowSec * 1000 && a.extensionsUsed < a.maxExtensions) {
    return { ok: true, extension: { newEndAt: new Date(a.endAt.getTime() + a.antiSnipeExtendSec * 1000) } };
  }
  return { ok: true };
}

/** Rank bids: lowest total first, ties broken by earlier submission. Returns positions (1-based) per provider. */
export function rankBids<T extends { providerUserId: number; amount: string; createdAt: Date | string; seq: number }>(bids: T[]): Array<T & { rank: number }> {
  const sorted = [...bids].sort((x, y) => {
    const c = new Decimal(x.amount).cmp(new Decimal(y.amount));
    if (c !== 0) return c;
    return x.seq - y.seq;
  });
  return sorted.map((b, i) => ({ ...b, rank: i + 1 }));
}
