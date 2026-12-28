/**
 * Market index — staff-only API (phases 1 and 2). Nothing here is reachable by buyers, companies, providers or merchants:
 * every procedure is a staffProcedure. Reading needs "reports.view"; changing settings, excluding a transaction and
 * starting a build need "settings.manage". Settings changes and exclusions are written to the audit log with a reason.
 * The user-facing flag (market.index) stays OFF: there is no user screen. The monitoring panel only reads; it never
 * suspends an account, removes a transaction or changes a price.
 */
import { and, desc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import * as s from "../../../drizzle/schema";
import { router } from "../../_core/trpc";
import { FLAGS } from "../../domain/constants";
import { actorLabel, audit, badRequest, db, flagEnabled, rateLimit, staffProcedure } from "../core";
import { runBuild, thresholdsFor } from "./build";
import { datasetForUsers, loadRelease, partsOn, publishRelease } from "./userView";
import { consecutiveChange } from "./observe";
import { APPROVED_FLOOR, roundDisplay } from "./stats";
import { BUILD_HOUR_UAE, BUILD_WINDOW_END_UAE, RETRY_MINUTES, getMarketSettings, saveMarketSettings, scheduleDecision, settingsInput, windowStart } from "./settings";

const dataset = z.enum(["live", "demo"]);
const series = z.enum(["offer", "award", "confirmed", "list"]);
const periodKind = z.enum(["month", "quarter", "year"]);
type MonitorData = {
  nearCap: Array<{ series: string; categoryId: string; kind: string; basis: string; unit: string | null; period: string; n: number; topShare: number; party: string; overCap: boolean }>;
  selfDealing: { count: number; refs: Array<{ series: string; refType: string; refId: string }> };
  outlierProviders: Array<{ party: string; count: number; series: Record<string, number> }>;
  medianJumps: Array<{ series: string; categoryId: string; kind: string; basis: string; unit: string | null; from: string; to: string; pct: number }>;
};
const rows = (r: unknown) => (r as [Array<Record<string, unknown>>])[0];

/** P21: cells keep the calculated values; staff see them rounded with the same display rule as users. */
const shown = (v: string | null) => (v === null ? null : roundDisplay(Number(v)));
const cellView = (c: typeof s.marketIndexCells.$inferSelect) => ({
  id: c.id, dataset: c.dataset, series: c.series, categoryId: c.categoryId, kind: c.kind, basis: c.basis, unit: c.unit,
  emirateCode: c.emirateCode, buyerType: c.buyerType, periodKind: c.periodKind, period: c.period,
  n: c.n, providers: c.providers, buyers: c.buyers, topShare: Number(c.topShare),
  p05: shown(c.p05), p25: shown(c.p25), p50: shown(c.p50), p75: shown(c.p75), p95: shown(c.p95), trimmedMean: shown(c.trimmedMean),
  cv: c.cv === null ? null : Number(c.cv), confidence: c.confidence, suppressedReason: c.suppressedReason, builtAt: c.builtAt,
});

export const marketRouter = router({
  /** Status: settings, the user flag, the last builds and what the current cells hold per dataset. */
  overview: staffProcedure("reports.view").query(async () => {
    const d = db();
    const [settings, userFlag, builds, counts, reasons] = await Promise.all([
      getMarketSettings(d),
      flagEnabled(FLAGS.marketIndex),
      d.select().from(s.marketIndexBuilds).orderBy(desc(s.marketIndexBuilds.startedAt)).limit(1),
      d.execute(sql`SELECT dataset, confidence, COUNT(*) c FROM market_index_cells GROUP BY dataset, confidence`),
      d.execute(sql`SELECT dataset, suppressedReason r, COUNT(*) c FROM market_index_cells WHERE suppressedReason IS NOT NULL GROUP BY dataset, suppressedReason`),
    ]);
    // why cells are hidden, per dataset (the build's own detail mixes real and demo)
    const hiddenByDataset: Record<string, Record<string, number>> = { live: {}, demo: {} };
    for (const r of rows(reasons)) hiddenByDataset[String(r.dataset)][String(r.r)] = Number(r.c);
    const lastOk = (await d.select().from(s.marketIndexBuilds).where(eq(s.marketIndexBuilds.status, "ok")).orderBy(desc(s.marketIndexBuilds.finishedAt)).limit(1))[0] ?? null;
    const todayRuns = await d.select({ status: s.marketIndexBuilds.status, startedAt: s.marketIndexBuilds.startedAt }).from(s.marketIndexBuilds)
      .where(and(eq(s.marketIndexBuilds.trigger, "schedule"), sql`${s.marketIndexBuilds.startedAt} >= ${windowStart(new Date())}`));
    const schedule = { ...scheduleDecision(new Date(), todayRuns, settings.buildEnabled), windowStartHour: BUILD_HOUR_UAE, windowEndHour: BUILD_WINDOW_END_UAE, retryMinutes: RETRY_MINUTES, triesToday: todayRuns.length };
    const byDataset: Record<string, { high: number; medium: number; hidden: number }> = { live: { high: 0, medium: 0, hidden: 0 }, demo: { high: 0, medium: 0, hidden: 0 } };
    for (const r of rows(counts)) byDataset[String(r.dataset)][String(r.confidence) as "high"] = Number(r.c);
    return {
      settings, floor: APPROVED_FLOOR, buildHourUae: BUILD_HOUR_UAE, userFlag, demoDatabase: process.env.LABBIO_DEMO_DATABASE === "yes",
      lastBuild: builds[0] ?? null, lastOk, byDataset, hiddenByDataset, schedule, listThresholds: thresholdsFor("list", settings.thresholds),
      // phase 3: the fixed release users would read (if a flag were on), and which parts are on
      release: await releaseInfo(), usersDataset: datasetForUsers(), parts: { buyer: await partsOn("buyer"), supply: await partsOn("supply") },
    };
  }),

  /** Cells for the list: filter by dataset, series, period kind and (optionally) category or visibility. */
  cells: staffProcedure("reports.view").input(z.object({
    dataset, series, periodKind, period: z.string().max(8).optional(), categoryId: z.string().max(26).optional(),
    emirateCode: z.string().max(8).nullable().optional(), shown: z.enum(["all", "shown", "hidden"]).default("all"), limit: z.number().int().min(1).max(500).default(200),
  })).query(async ({ input }) => {
    const d = db();
    const conds = [eq(s.marketIndexCells.dataset, input.dataset), eq(s.marketIndexCells.series, input.series), eq(s.marketIndexCells.periodKind, input.periodKind)];
    if (input.period) conds.push(eq(s.marketIndexCells.period, input.period));
    if (input.categoryId) conds.push(eq(s.marketIndexCells.categoryId, input.categoryId));
    if (input.emirateCode === null) conds.push(sql`${s.marketIndexCells.emirateCode} IS NULL`);
    else if (input.emirateCode) conds.push(eq(s.marketIndexCells.emirateCode, input.emirateCode));
    if (input.shown === "shown") conds.push(sql`${s.marketIndexCells.confidence} <> 'hidden'`);
    if (input.shown === "hidden") conds.push(eq(s.marketIndexCells.confidence, "hidden"));
    const list = await d.select().from(s.marketIndexCells).where(and(...conds)).orderBy(desc(s.marketIndexCells.period), desc(s.marketIndexCells.n)).limit(input.limit);
    const periods = rows(await d.execute(sql`SELECT DISTINCT period FROM market_index_cells WHERE dataset = ${input.dataset} AND series = ${input.series} AND periodKind = ${input.periodKind} ORDER BY period DESC LIMIT 36`)).map((r) => String(r.period));
    return { cells: list.map(cellView), periods };
  }),

  /** One cell in the reference design: the headline, the trend for all emirates, and the emirate comparison. */
  detail: staffProcedure("reports.view").input(z.object({
    dataset, series, categoryId: z.string().max(26), kind: z.enum(["service", "supply", "rental", "maintenance"]), basis: z.enum(["unit", "lump", "rental_period"]),
    unit: z.string().max(24).nullable(), buyerType: z.enum(["all", "individual", "business"]).default("all"), periodKind, period: z.string().max(8),
    emirateCode: z.string().max(8).nullable(),
  })).query(async ({ input }) => {
    const d = db();
    const base = [eq(s.marketIndexCells.dataset, input.dataset), eq(s.marketIndexCells.series, input.series), eq(s.marketIndexCells.categoryId, input.categoryId),
      eq(s.marketIndexCells.kind, input.kind), eq(s.marketIndexCells.basis, input.basis), input.unit === null ? sql`${s.marketIndexCells.unit} IS NULL` : eq(s.marketIndexCells.unit, input.unit),
      eq(s.marketIndexCells.buyerType, input.buyerType)];
    const emirate = input.emirateCode === null ? sql`${s.marketIndexCells.emirateCode} IS NULL` : eq(s.marketIndexCells.emirateCode, input.emirateCode);
    const [head, trend, emirates] = await Promise.all([
      d.select().from(s.marketIndexCells).where(and(...base, emirate, eq(s.marketIndexCells.periodKind, input.periodKind), eq(s.marketIndexCells.period, input.period))).limit(1),
      d.select().from(s.marketIndexCells).where(and(...base, emirate, eq(s.marketIndexCells.periodKind, "month"))).orderBy(desc(s.marketIndexCells.period)).limit(6),
      d.select().from(s.marketIndexCells).where(and(...base, sql`${s.marketIndexCells.emirateCode} IS NOT NULL`, eq(s.marketIndexCells.periodKind, input.periodKind), eq(s.marketIndexCells.period, input.period))),
    ]);
    const raw = trend.reverse();
    const points = raw.map(cellView);
    // P8-b: the change only between two consecutive published months, computed here (never across a gap or a hidden month);
    // P21: from the calculated medians, not the rounded ones
    const change = consecutiveChange(raw.map((c) => ({ period: c.period, p50: c.p50 === null ? null : Number(c.p50), hidden: c.confidence === "hidden" })));
    return { cell: head[0] ? cellView(head[0]) : null, trend: points, change, emirates: emirates.map(cellView).sort((a, b) => b.n - a.n) };
  }),

  /**
   * Read-only monitoring from the last good build: providers near the share cap, refused self-dealing, providers whose
   * prices are repeatedly outliers, sharp median jumps between consecutive months. No automatic action of any kind.
   */
  monitoring: staffProcedure("reports.view").input(z.object({ dataset })).query(async ({ input }) => {
    const d = db();
    const lastOk = (await d.select().from(s.marketIndexBuilds).where(eq(s.marketIndexBuilds.status, "ok")).orderBy(desc(s.marketIndexBuilds.finishedAt)).limit(1))[0];
    const detail = (typeof lastOk?.detail === "string" ? JSON.parse(lastOk.detail) : lastOk?.detail) as { monitor?: Record<string, MonitorData> } | undefined;
    const m: MonitorData = detail?.monitor?.[input.dataset] ?? { nearCap: [], selfDealing: { count: 0, refs: [] }, outlierProviders: [], medianJumps: [] };
    // names for the parties (staff see every account in the admin panel already)
    const parties = [...new Set([...m.nearCap.map((x) => x.party), ...m.outlierProviders.map((x) => x.party)])];
    const userIds = parties.filter((p) => p.startsWith("u:")).map((p) => Number(p.slice(2))).filter((n) => n > 0);
    const orgIds = parties.filter((p) => p.startsWith("o:")).map((p) => p.slice(2));
    const names = new Map<string, string>();
    if (userIds.length) for (const u of rows(await d.execute(sql`SELECT id, name FROM users WHERE id IN (${sql.join(userIds.map((x) => sql`${x}`), sql`, `)})`))) names.set(`u:${u.id}`, String(u.name ?? `#${u.id}`));
    if (orgIds.length) for (const o of rows(await d.execute(sql`SELECT id, name FROM organizations WHERE id IN (${sql.join(orgIds.map((x) => sql`${x}`), sql`, `)})`))) names.set(`o:${o.id}`, String(o.name));
    const nameOf = (p: string) => names.get(p) ?? p;
    return {
      builtAt: lastOk?.finishedAt ?? null,
      nearCap: m.nearCap.map((x) => ({ ...x, partyName: nameOf(x.party) })),
      selfDealing: m.selfDealing,
      outlierProviders: m.outlierProviders.map((x) => ({ ...x, partyName: nameOf(x.party) })),
      medianJumps: m.medianJumps,
    };
  }),

  builds: staffProcedure("reports.view").query(async () => (await db().select().from(s.marketIndexBuilds).orderBy(desc(s.marketIndexBuilds.startedAt)).limit(30))),

  /** Manual exclusions with who, when and why (from the audit log: the latest entry per transaction wins). */
  exclusions: staffProcedure("reports.view").query(async () => {
    const r = rows(await db().execute(sql`SELECT l.entityType, l.entityId, l.action, l.reason, l.createdAt, l.actorUserId, u.name actorName
      FROM audit_logs l LEFT JOIN users u ON u.id = l.actorUserId WHERE l.action IN ('market.exclude','market.unexclude') ORDER BY l.createdAt, l.id`));
    const last = new Map<string, Record<string, unknown>>();
    for (const e of r) last.set(`${e.entityType}:${e.entityId}`, e);
    return [...last.values()].filter((e) => e.action === "market.exclude").reverse().map((e) => ({
      refType: String(e.entityType) as "award" | "quotation", refId: String(e.entityId), reason: (e.reason as string) ?? "", at: new Date(e.createdAt as string), by: (e.actorName as string) ?? null,
    }));
  }),

  saveSettings: staffProcedure("settings.manage").input(z.object({ settings: settingsInput, reason: z.string().trim().min(5).max(500) })).mutation(async ({ ctx, input }) => {
    const d = db();
    const before = await getMarketSettings(d);
    await saveMarketSettings(d, input.settings, ctx.actor.user.id);
    await audit(d, { actorUserId: ctx.actor.user.id, actorRole: actorLabel(ctx.actor), action: "market.settings", entityType: "system_settings", entityId: "market.settings", reason: input.reason, before, after: input.settings });
    return getMarketSettings(d);
  }),

  /** Leaves one transaction out of the index (with a reason), or puts it back. Takes effect at the next build. */
  setExcluded: staffProcedure("settings.manage").input(z.object({ refType: z.enum(["award", "quotation"]), ref: z.string().trim().min(3).max(40), excluded: z.boolean(), reason: z.string().trim().min(5).max(500) })).mutation(async ({ ctx, input }) => {
    const d = db();
    // accept the id or the document number (LAB-AWD-… / LAB-QTN-…)
    const t = input.refType === "award" ? s.awards : s.quotations;
    const noCol = input.refType === "award" ? s.awards.awardNo : s.quotations.quoteNo;
    const found = (await d.select({ id: t.id }).from(t).where(sql`${t.id} = ${input.ref} OR ${noCol} = ${input.ref}`).limit(1))[0];
    if (!found && input.refType === "award") throw badRequest("No award with this id or number");
    if (!found) throw badRequest("No offer with this id or number");
    await audit(d, { actorUserId: ctx.actor.user.id, actorRole: actorLabel(ctx.actor), action: input.excluded ? "market.exclude" : "market.unexclude", entityType: input.refType, entityId: found.id, reason: input.reason });
    return { id: found.id };
  }),

  /**
   * Phase 3: freeze the last good build of the users' dataset as a new fixed release (owner decision: users never see
   * the internal daily build). Publishing a release shows nothing to anyone while the flags are off.
   */
  publishRelease: staffProcedure("settings.manage").input(z.object({ reason: z.string().trim().min(5).max(500) })).mutation(async ({ ctx, input }) => {
    rateLimit(`market-release:${ctx.actor.user.id}`, 10, 3_600_000);
    const d = db();
    const before = await releaseInfo();
    const r = await publishRelease(d, datasetForUsers(), ctx.actor.user.id);
    await audit(d, { actorUserId: ctx.actor.user.id, actorRole: actorLabel(ctx.actor), action: "market.release", entityType: "system_settings", entityId: `market.release.${datasetForUsers()}`, reason: input.reason, before, after: r });
    return r;
  }),

  rebuild: staffProcedure("settings.manage").mutation(async ({ ctx }) => {
    rateLimit(`market-rebuild:${ctx.actor.user.id}`, 6, 3_600_000);
    const r = await runBuild(db(), { trigger: "manual", userId: ctx.actor.user.id });
    await audit(db(), { actorUserId: ctx.actor.user.id, actorRole: actorLabel(ctx.actor), action: "market.rebuild", entityType: "market_index", entityId: r.buildId ?? "skipped", after: r });
    return r;
  }),
});

async function releaseInfo() {
  const rel = await loadRelease(db(), datasetForUsers());
  return rel ? { version: rel.version, dataset: rel.dataset, buildId: rel.buildId, builtAt: rel.builtAt, publishedAt: rel.publishedAt, cells: rel.cells.length } : null;
}
