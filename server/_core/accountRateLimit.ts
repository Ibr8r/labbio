/**
 * Phase 4: one general limit per account per minute, on every procedure, before any work is done.
 * The feature limits (AI, auctions, search, codes…) stay where they are; this one stops a single account or address
 * from flooding the server as a whole. A signed-in person is counted by account, a visitor by address.
 * Reads and changes are counted apart, because a page load sends many reads and a person makes few changes a minute.
 *
 * Defaults (per minute): account 600 reads / 60 changes; visitor address 300 reads / 20 changes.
 * Each can be set with LABBIO_RATE_{USER|ANON}_{QUERY|MUTATION}_PER_MIN (a number; 0 turns that one off).
 * Test runs (APP_ENV=test) skip it unless LABBIO_RATE_LIMIT_IN_TESTS=1, so suites that drive one account fast
 * are not throttled; its own tests turn it on.
 */
import { TRPCError } from "@trpc/server";

export const ACCOUNT_RATE_MESSAGE = "Too many actions from this account in one minute. Wait a moment, then try again.";
const WINDOW_MS = 60_000;
const DEFAULTS = { USER_QUERY: 600, USER_MUTATION: 60, ANON_QUERY: 300, ANON_MUTATION: 20 } as const;
type Kind = keyof typeof DEFAULTS;

const buckets = new Map<string, { count: number; resetAt: number }>();

function limitFor(kind: Kind): number {
  const raw = process.env[`LABBIO_RATE_${kind}_PER_MIN`];
  const n = raw === undefined || raw === "" ? DEFAULTS[kind] : Number(raw);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : DEFAULTS[kind];
}

export function accountRateLimitActive(): boolean {
  return process.env.APP_ENV !== "test" || process.env.LABBIO_RATE_LIMIT_IN_TESTS === "1";
}

/** Counts one call; throws TOO_MANY_REQUESTS once the account (or address) is over its limit for this minute. */
export function countCall(who: { userId?: number | null; ip?: string | null }, type: string, now = Date.now()): void {
  if (!accountRateLimitActive()) return;
  const change = type === "mutation";
  const kind: Kind = who.userId ? (change ? "USER_MUTATION" : "USER_QUERY") : (change ? "ANON_MUTATION" : "ANON_QUERY");
  const limit = limitFor(kind);
  if (limit === 0) return;
  const key = `${kind}:${who.userId ?? who.ip ?? "?"}`;
  const b = buckets.get(key);
  if (!b || b.resetAt <= now) {
    buckets.set(key, { count: 1, resetAt: now + WINDOW_MS });
    if (buckets.size > 50_000) for (const [k, v] of buckets) if (v.resetAt <= now) buckets.delete(k);
    return;
  }
  b.count++;
  if (b.count > limit) throw new TRPCError({ code: "TOO_MANY_REQUESTS", message: ACCOUNT_RATE_MESSAGE });
}

/** For tests: forget every count. */
export function resetAccountRateLimit(): void {
  buckets.clear();
}
