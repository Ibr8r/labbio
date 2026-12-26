/**
 * Market index — staff-only API (phase 1). Nothing here is reachable by buyers, companies, providers or merchants:
 * every procedure is a staffProcedure. Reading needs "reports.view"; changing settings, excluding a transaction and
 * starting a build need "settings.manage". Settings changes and exclusions are written to the audit log with a reason.
 * The user-facing flag (market.index) stays OFF: phase 1 has no user screen.
 */
import { and, desc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import * as s from "../../../drizzle/schema";
import { router } from "../../_core/trpc";
import { FLAGS } from "../../domain/constants";
import { actorLabel, audit, badRequest, db, flagEnabled, rateLimit, staffProcedure } from "../core";
import { runBuild } from "./build";
import { APPROVED_FLOOR } from "./stats";
import { BUILD_HOUR_UAE, getMarketSettings, saveMarketSettings, settingsInput } from "./settings";

const dataset = z.enum(["live", "demo"]);
const series = z.enum(["offer", "award"]);
const periodKind = z.enum(["month", "quarter", "year"]);
const rows = (r: unknown) => (r as [Array<Record<string, unknown>>])[0];

const cellView = (c: typeof s.marketIndexCells.$inferSelect) => ({
  id: c.id, dataset: c.dataset, series: c.series, categoryId: c.categoryId, kind: c.kind, basis: c.basis, unit: c.unit,
  emirateCode: c.emirateCode, buyerType: c.buyerType, periodKind: c.periodKind, period: c.period,
  n: c.n, providers: c.providers, buyers: c.buyers, topShare: Number(c.topShare),
  p05: c.p05 === null ? null : Number(c.p05), p25: c.p25 === null ? null : Number(c.p25), p50: c.p50 === null ? null : Number(c.p50),
  p75: c.p75 === null ? null : Number(c.p75), p95: c.p95 === null ? null : Number(c.p95), trimmedMean: c.trimmedMean === null ? null : Number(c.trimmedMean),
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
    const lastOk = (await d.select().from(s.marketIndexBuilds).where(eq(s.marketIndexBuilds.status, "ok")).orderBy(desc(s.marketIndexBuilds.startedAt)).limit(1))[0] ?? null;
    const byDataset: Record<string, { high: number; medium: number; hidden: number }> = { live: { high: 0, medium: 0, hidden: 0 }, demo: { high: 0, medium: 0, hidden: 0 } };
    for (const r of rows(counts)) byDataset[String(r.dataset)][String(r.confidence) as "high"] = Number(r.c);
    return {
      settings, floor: APPROVED_FLOOR, buildHourUae: BUILD_HOUR_UAE, userFlag, demoDatabase: process.env.LABBIO_DEMO_DATABASE === "yes",
      lastBuild: builds[0] ?? null, lastOk, byDataset, hiddenByDataset,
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
    return { cell: head[0] ? cellView(head[0]) : null, trend: trend.reverse().map(cellView), emirates: emirates.map(cellView).sort((a, b) => b.n - a.n) };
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

  rebuild: staffProcedure("settings.manage").mutation(async ({ ctx }) => {
    rateLimit(`market-rebuild:${ctx.actor.user.id}`, 6, 3_600_000);
    const r = await runBuild(db(), { trigger: "manual", userId: ctx.actor.user.id });
    await audit(db(), { actorUserId: ctx.actor.user.id, actorRole: actorLabel(ctx.actor), action: "market.rebuild", entityType: "market_index", entityId: r.buildId ?? "skipped", after: r });
    return r;
  }),
});
