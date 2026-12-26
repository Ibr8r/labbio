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
/** Internal build: every day at 03:00 UAE time (owner decision). */
export const BUILD_HOUR_UAE = 3;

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
