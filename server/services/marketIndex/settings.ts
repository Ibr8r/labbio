/**
 * Market index settings, kept in system_settings under "market.settings" (no new table).
 * Thresholds can be raised from the admin page; they never go below the owner-approved floor (stats.ts
 * APPROVED_FLOOR): going lower needs a code change after review and the owner's approval.
 */
import { sql } from "drizzle-orm";
import { z } from "zod";
import type { DbOrTx } from "../core";
import { APPROVED_FLOOR, type Thresholds } from "./stats";

export const MARKET_SETTINGS_KEY = "market.settings";
/** Internal build: every day at 03:00 UAE time (owner decision), only inside 03:00–06:00 (P13). */
export const BUILD_HOUR_UAE = 3;
export const BUILD_WINDOW_END_UAE = 6;
/** After a failed scheduled build, wait this long before the next try (P13), at most MAX_SCHEDULED_TRIES a day. */
export const RETRY_MINUTES = 15;
export const MAX_SCHEDULED_TRIES = 3;

const H = 3_600_000;
/** 03:00 UAE (UTC+4, no daylight saving) of the UAE day that contains `at`, as a UTC moment. */
export function windowStart(at: Date): Date {
  const uaeDay = new Date(at.getTime() + 4 * H).toISOString().slice(0, 10);
  return new Date(Date.parse(`${uaeDay}T00:00:00Z`) - 4 * H + BUILD_HOUR_UAE * H);
}

/**
 * P13: whether the scheduled build should run now, and when the next scheduled run is due. `todayRuns` are the
 * scheduled builds started since today's 03:00 UAE. Pure, so the window and the retry rule are tested on their own.
 */
export function scheduleDecision(now: Date, todayRuns: Array<{ status: string; startedAt: Date }>, enabled: boolean): { run: boolean; next: Date | null } {
  if (!enabled) return { run: false, next: null };
  const start = windowStart(now);
  const end = new Date(start.getTime() + (BUILD_WINDOW_END_UAE - BUILD_HOUR_UAE) * H);
  const tomorrow = new Date(start.getTime() + 24 * H);
  if (now < start) return { run: false, next: start };
  if (todayRuns.some((r) => r.status === "ok" || r.status === "running") || todayRuns.length >= MAX_SCHEDULED_TRIES) return { run: false, next: tomorrow };
  const last = [...todayRuns].sort((a, b) => b.startedAt.getTime() - a.startedAt.getTime())[0];
  const retryAt = last ? new Date(last.startedAt.getTime() + RETRY_MINUTES * 60_000) : start;
  if (now >= end) return { run: false, next: tomorrow };
  if (now < retryAt) return { run: false, next: retryAt < end ? retryAt : tomorrow };
  return { run: true, next: now };
}

export type MarketSettings = {
  /** internal daily build on/off (staff only; nothing is shown to users in phase 1) */
  buildEnabled: boolean;
  thresholds: Thresholds;
  /** "all", or the category ids that may enter the index */
  categories: "all" | string[];
  lookbackMonths: number;
};

export const DEFAULT_SETTINGS: MarketSettings = { buildEnabled: true, thresholds: { ...APPROVED_FLOOR }, categories: "all", lookbackMonths: 24 };

export const settingsInput = z.object({
  buildEnabled: z.boolean(),
  thresholds: z.object({
    minN: z.number().int().min(APPROVED_FLOOR.minN).max(100_000),
    minProviders: z.number().int().min(APPROVED_FLOOR.minProviders).max(10_000),
    minBuyers: z.number().int().min(APPROVED_FLOOR.minBuyers).max(10_000),
    maxShare: z.number().min(0.01).max(APPROVED_FLOOR.maxShare),
  }),
  categories: z.union([z.literal("all"), z.array(z.string().max(26)).min(1).max(2000)]),
  lookbackMonths: z.number().int().min(3).max(60),
});

/** Never below the floor, whatever is stored (a hand-edited row cannot lower the rule). */
export function clampToFloor(t: Partial<Thresholds> | undefined): Thresholds {
  const f = APPROVED_FLOOR;
  const n = (v: unknown, min: number) => (typeof v === "number" && Number.isFinite(v) ? Math.max(min, Math.round(v)) : min);
  const share = typeof t?.maxShare === "number" && Number.isFinite(t.maxShare) && t.maxShare > 0 ? Math.min(f.maxShare, t.maxShare) : f.maxShare;
  return { minN: n(t?.minN, f.minN), minProviders: n(t?.minProviders, f.minProviders), minBuyers: n(t?.minBuyers, f.minBuyers), maxShare: share };
}

export async function getMarketSettings(d: DbOrTx): Promise<MarketSettings> {
  const r = (await d.execute(sql`SELECT value FROM system_settings WHERE \`key\` = ${MARKET_SETTINGS_KEY} LIMIT 1`)) as unknown as [Array<{ value: unknown }>];
  let v = r[0][0]?.value as Partial<MarketSettings> | string | undefined;
  if (typeof v === "string") { try { v = JSON.parse(v) as Partial<MarketSettings>; } catch { v = undefined; } }
  const o = (v ?? {}) as Partial<MarketSettings>;
  return {
    buildEnabled: typeof o.buildEnabled === "boolean" ? o.buildEnabled : DEFAULT_SETTINGS.buildEnabled,
    thresholds: clampToFloor(o.thresholds),
    categories: Array.isArray(o.categories) && o.categories.length ? o.categories.filter((x) => typeof x === "string").slice(0, 2000) : "all",
    lookbackMonths: typeof o.lookbackMonths === "number" && o.lookbackMonths >= 3 && o.lookbackMonths <= 60 ? Math.round(o.lookbackMonths) : DEFAULT_SETTINGS.lookbackMonths,
  };
}

export async function saveMarketSettings(d: DbOrTx, v: MarketSettings, userId: number) {
  const value = JSON.stringify({ ...v, thresholds: clampToFloor(v.thresholds) });
  await d.execute(sql`INSERT INTO system_settings (\`key\`, value, updatedByUserId) VALUES (${MARKET_SETTINGS_KEY}, ${value}, ${userId}) ON DUPLICATE KEY UPDATE value = VALUES(value), updatedByUserId = VALUES(updatedByUserId)`);
}
