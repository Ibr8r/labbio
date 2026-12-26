/**
 * Market index build (phase 1, internal). Reads award lines and closed-request offer lines, keeps the eligible ones,
 * normalises them (normalize.ts), groups them into cells (category × kind × basis × unit × emirate × buyer type ×
 * period), applies the publication rule (stats.ts) and writes the cells in one transaction that replaces the previous
 * rows of the same datasets: if anything fails, the last good build stays as it was.
 *
 * Only one build runs at a time (a unique "lock slot" on market_index_builds). Every build is logged with its
 * duration, counts and the reasons lines and cells were left out.
 *
 * Demo isolation: transactions of seeded demo accounts (loginMethod "demo" / openId "demo:...") — and every
 * transaction when the whole database is marked demo-only (LABBIO_DEMO_DATABASE=yes) — go to the "demo" dataset,
 * never to "live". Nothing in phase 1 shows any cell to users.
 */
import { sql } from "drizzle-orm";
import * as s from "../../../drizzle/schema";
import { newId } from "../../domain/ids";
import type { DbOrTx } from "../core";
import { normalizeLine, periodKeys, type Basis, type Kind } from "./normalize";
import { cellStats, confidence, partyCounts, publishable, roundDisplay, splitOutliers, suppressComplementary, type HiddenReason } from "./stats";
import { getMarketSettings, type MarketSettings } from "./settings";

export type Dataset = "live" | "demo";
export type Series = "offer" | "award";
export type BuyerType = "individual" | "business";

export type EligibleRow = {
  dataset: Dataset; series: Series; refType: "award" | "quotation"; refId: string;
  categoryId: string; kind: Kind; basis: Basis; unit: string | null; emirateCode: string; buyerType: BuyerType;
  at: Date; value: number; providerParty: string; buyerParty: string;
};

export type ExcludeReason =
  | "currency" | "no_category" | "no_emirate" | "rfi" | "group_request" | "not_signed" | "cancelled" | "disputed" | "credit_note"
  | "request_open" | "auction_or_tender" | "offer_status" | "offer_excluded" | "alternative" | "suspended_account" | "same_party"
  | "manual" | "category_not_eligible" | "unit_unknown" | "rental_period_unknown" | "non_positive" | "outlier";

const rows = (r: unknown) => (r as [Array<Record<string, unknown>>])[0];
const num = (v: unknown) => (v === null || v === undefined ? 0 : Number(v));
const isDemoDatabase = () => process.env.LABBIO_DEMO_DATABASE === "yes";

/* ------------------------------------------------------------------ context */

export type PartyResolver = { provider(userId: number | null, orgId: string | null): string; buyer(userId: number | null, orgId: string | null): string };

/** One party per owner: an account that belongs to an establishment counts as that establishment's owner. */
export function makePartyResolver(orgs: Array<{ id: string; sourceOrgId: string | null; createdByUserId: number | null }>, owners: Array<{ orgId: string; userId: number }>): PartyResolver {
  const byId = new Map(orgs.map((o) => [o.id, o]));
  const ownerOf = new Map<string, number>();
  for (const o of owners) if (!ownerOf.has(o.orgId)) ownerOf.set(o.orgId, o.userId);
  const root = (id: string) => {
    let cur = byId.get(id); let guard = 0;
    while (cur?.sourceOrgId && byId.has(cur.sourceOrgId) && guard++ < 5) cur = byId.get(cur.sourceOrgId);
    return cur?.id ?? id;
  };
  const party = (userId: number | null, orgId: string | null) => {
    if (orgId) {
      const r = root(orgId);
      const owner = ownerOf.get(r) ?? byId.get(r)?.createdByUserId ?? ownerOf.get(orgId) ?? byId.get(orgId)?.createdByUserId ?? null;
      return owner ? `u:${owner}` : `o:${r}`;
    }
    return userId ? `u:${userId}` : "u:0";
  };
  return { provider: party, buyer: party };
}

export type BuildContext = {
  demoUsers: Set<number>; suspendedUsers: Set<number>; parties: PartyResolver; excluded: Set<string>; settings: MarketSettings; demoDatabase: boolean;
};

/** Manual exclusions: the latest market.exclude / market.unexclude audit entry per transaction wins. */
export function foldExclusions(entries: Array<{ entityType: string; entityId: string | null; action: string }>): Set<string> {
  const out = new Set<string>();
  for (const e of entries) {
    if (!e.entityId) continue;
    const k = `${e.entityType}:${e.entityId}`;
    if (e.action === "market.exclude") out.add(k); else out.delete(k);
  }
  return out;
}

export async function loadContext(d: DbOrTx): Promise<BuildContext> {
  const [users, orgs, owners, ex, settings] = await Promise.all([
    d.execute(sql`SELECT id, status, (loginMethod = 'demo' OR openId LIKE 'demo:%') AS demo FROM users WHERE loginMethod = 'demo' OR openId LIKE 'demo:%' OR status <> 'active'`),
    d.execute(sql`SELECT id, sourceOrgId, createdByUserId FROM organizations`),
    d.execute(sql`SELECT orgId, userId FROM organization_members WHERE orgRole = 'owner' AND status = 'active' AND userId IS NOT NULL ORDER BY createdAt`),
    d.execute(sql`SELECT entityType, entityId, action FROM audit_logs WHERE action IN ('market.exclude','market.unexclude') ORDER BY createdAt, id`),
    getMarketSettings(d),
  ]);
  const u = rows(users);
  return {
    demoUsers: new Set(u.filter((x) => Number(x.demo)).map((x) => Number(x.id))),
    suspendedUsers: new Set(u.filter((x) => x.status === "suspended").map((x) => Number(x.id))),
    parties: makePartyResolver(rows(orgs).map((o) => ({ id: String(o.id), sourceOrgId: (o.sourceOrgId as string) ?? null, createdByUserId: o.createdByUserId === null ? null : Number(o.createdByUserId) })), rows(owners).map((o) => ({ orgId: String(o.orgId), userId: Number(o.userId) }))),
    excluded: foldExclusions(rows(ex).map((e) => ({ entityType: String(e.entityType), entityId: (e.entityId as string) ?? null, action: String(e.action) }))),
    settings,
    demoDatabase: isDemoDatabase(),
  };
}

/* ------------------------------------------------------------------ lines */

export type CandidateLine = {
  series: Series; refType: "award" | "quotation"; refId: string; at: Date;
  currency: string; categoryId: string | null; emirateCode: string | null; requestType: string; groupCode: string | null;
  competitionMode: string; requestStatus: string;
  providerUserId: number | null; providerOrgId: string | null; buyerUserId: number | null; buyerOrgId: string | null;
  pricingModel: string | null; taxInclusive: boolean; unitPrice: number; discountPct: number; taxRatePct: number; quantity: number;
  unit: string | null; rentalPeriodValue: number | null; rentalPeriodUnit: string | null;
  // award flags
  signed?: boolean; cancelled?: boolean; disputed?: boolean; creditNote?: boolean;
  // offer flags
  offerStatus?: string; offerExcluded?: boolean; alternative?: boolean;
};

export async function loadAwardLines(d: DbOrTx, since: Date): Promise<CandidateLine[]> {
  const r = rows(await d.execute(sql`
    SELECT ai.id lineId, a.id awardId, a.currency, a.createdAt at, a.providerUserId, a.buyerUserId, a.buyerOrgId,
      q.providerOrgId, q.pricingModel, q.taxInclusive,
      r.categoryId, r.emirateCode, r.requestType, r.groupCode, r.competitionMode, r.status requestStatus,
      ai.quantity, ai.unitPrice, ri.unit, ri.rentalPeriodValue, ri.rentalPeriodUnit,
      qi.discountPct, qi.taxRatePct,
      COALESCE(cs.signed, 0) signed, COALESCE(cs.cancelled, 0) OR COALESCE(ps.cancelled, 0) cancelled,
      COALESCE(cs.disputed, 0) OR COALESCE(ps.disputed, 0) disputed, COALESCE(cn.creditNote, 0) creditNote
    FROM award_items ai
    JOIN awards a ON a.id = ai.awardId AND a.status = 'active'
    JOIN quotations q ON q.id = a.quotationId
    JOIN service_requests r ON r.id = a.requestId
    LEFT JOIN request_items ri ON ri.id = ai.requestItemId
    -- each lookup is grouped once and joined (no per-row subquery: contracts/projects have no awardId index, and
    -- phase 1 adds no index to existing tables before the owner approves it)
    LEFT JOIN (SELECT quotationId, requestItemId, MIN(discountPct) discountPct, MIN(taxRatePct) taxRatePct
               FROM quotation_items WHERE isAlternative = 0 AND requestItemId IS NOT NULL GROUP BY quotationId, requestItemId) qi
      ON qi.quotationId = ai.quotationId AND qi.requestItemId = ai.requestItemId
    LEFT JOIN (SELECT awardId, MAX(status IN ('active','completed')) signed, MAX(status = 'cancelled') cancelled, MAX(status = 'disputed') disputed
               FROM contracts WHERE awardId IS NOT NULL GROUP BY awardId) cs ON cs.awardId = a.id
    LEFT JOIN (SELECT awardId, MAX(status = 'cancelled') cancelled, MAX(status = 'disputed') disputed
               FROM projects WHERE awardId IS NOT NULL GROUP BY awardId) ps ON ps.awardId = a.id
    LEFT JOIN (SELECT p.awardId, 1 creditNote FROM invoices i JOIN projects p ON p.id = i.projectId
               WHERE i.type = 'credit_note' AND p.awardId IS NOT NULL GROUP BY p.awardId) cn ON cn.awardId = a.id
    WHERE a.createdAt >= ${since}`));
  return r.map((x) => ({
    series: "award" as const, refType: "award" as const, refId: String(x.awardId), at: new Date(x.at as string),
    currency: String(x.currency), categoryId: (x.categoryId as string) ?? null, emirateCode: (x.emirateCode as string) ?? null,
    requestType: String(x.requestType), groupCode: (x.groupCode as string) ?? null, competitionMode: String(x.competitionMode), requestStatus: String(x.requestStatus),
    providerUserId: x.providerUserId === null ? null : Number(x.providerUserId), providerOrgId: (x.providerOrgId as string) ?? null,
    buyerUserId: x.buyerUserId === null ? null : Number(x.buyerUserId), buyerOrgId: (x.buyerOrgId as string) ?? null,
    pricingModel: (x.pricingModel as string) ?? null, taxInclusive: Boolean(Number(x.taxInclusive)),
    unitPrice: num(x.unitPrice), discountPct: num(x.discountPct), taxRatePct: num(x.taxRatePct), quantity: num(x.quantity),
    unit: (x.unit as string) ?? null, rentalPeriodValue: x.rentalPeriodValue === null || x.rentalPeriodValue === undefined ? null : num(x.rentalPeriodValue), rentalPeriodUnit: (x.rentalPeriodUnit as string) ?? null,
    signed: Boolean(Number(x.signed)), cancelled: Boolean(Number(x.cancelled)), disputed: Boolean(Number(x.disputed)), creditNote: Boolean(Number(x.creditNote)),
  }));
}

export async function loadOfferLines(d: DbOrTx, since: Date): Promise<CandidateLine[]> {
  const r = rows(await d.execute(sql`
    SELECT qi.id lineId, q.id quoteId, q.currency, q.submittedAt at, q.providerUserId, q.providerOrgId, q.pricingModel, q.taxInclusive,
      q.status offerStatus, q.excludedAt IS NOT NULL offerExcluded, qi.isAlternative alternative,
      r.buyerUserId, r.buyerOrgId, r.categoryId, r.emirateCode, r.requestType, r.groupCode, r.competitionMode, r.status requestStatus,
      qi.quantity, qi.unitPrice, qi.discountPct, qi.taxRatePct, COALESCE(ri.unit, qi.unit) unit, ri.rentalPeriodValue, ri.rentalPeriodUnit
    FROM quotation_items qi
    JOIN quotations q ON q.id = qi.quotationId
    JOIN service_requests r ON r.id = q.requestId
    LEFT JOIN request_items ri ON ri.id = qi.requestItemId
    WHERE q.submittedAt IS NOT NULL AND q.submittedAt >= ${since}`));
  return r.map((x) => ({
    series: "offer" as const, refType: "quotation" as const, refId: String(x.quoteId), at: new Date(x.at as string),
    currency: String(x.currency), categoryId: (x.categoryId as string) ?? null, emirateCode: (x.emirateCode as string) ?? null,
    requestType: String(x.requestType), groupCode: (x.groupCode as string) ?? null, competitionMode: String(x.competitionMode), requestStatus: String(x.requestStatus),
    providerUserId: x.providerUserId === null ? null : Number(x.providerUserId), providerOrgId: (x.providerOrgId as string) ?? null,
    buyerUserId: x.buyerUserId === null ? null : Number(x.buyerUserId), buyerOrgId: (x.buyerOrgId as string) ?? null,
    pricingModel: (x.pricingModel as string) ?? null, taxInclusive: Boolean(Number(x.taxInclusive)),
    unitPrice: num(x.unitPrice), discountPct: num(x.discountPct), taxRatePct: num(x.taxRatePct), quantity: num(x.quantity),
    unit: (x.unit as string) ?? null, rentalPeriodValue: x.rentalPeriodValue === null || x.rentalPeriodValue === undefined ? null : num(x.rentalPeriodValue), rentalPeriodUnit: (x.rentalPeriodUnit as string) ?? null,
    offerStatus: String(x.offerStatus), offerExcluded: Boolean(Number(x.offerExcluded)), alternative: Boolean(Number(x.alternative)),
  }));
}

/* ------------------------------------------------------------------ eligibility (pure) */

const OFFER_CLOSED_REQUEST = new Set(["closed", "awarded", "partially_awarded", "no_award", "in_progress", "completed", "expired"]);
const OFFER_STATUSES = new Set(["submitted", "revised", "shortlisted", "accepted", "rejected", "expired"]);

/** The study's eligibility rules (docs/roadmap/market-intelligence-ar.md §5). Returns the row or why it was left out. */
export function eligible(l: CandidateLine, ctx: BuildContext): EligibleRow | { reason: ExcludeReason } {
  if (l.currency !== "AED") return { reason: "currency" };
  if (!l.categoryId) return { reason: "no_category" };
  if (!l.emirateCode) return { reason: "no_emirate" };
  if (l.requestType === "rfi") return { reason: "rfi" };
  if (l.groupCode) return { reason: "group_request" };
  if (ctx.settings.categories !== "all" && !ctx.settings.categories.includes(l.categoryId)) return { reason: "category_not_eligible" };
  if (l.series === "award") {
    if (l.cancelled) return { reason: "cancelled" };
    if (l.disputed) return { reason: "disputed" };
    if (!l.signed) return { reason: "not_signed" };
    if (l.creditNote) return { reason: "credit_note" };
  } else {
    if (!OFFER_CLOSED_REQUEST.has(l.requestStatus)) return { reason: "request_open" };
    if (l.competitionMode === "auction" || l.requestType === "tender") return { reason: "auction_or_tender" };
    if (!OFFER_STATUSES.has(l.offerStatus ?? "")) return { reason: "offer_status" };
    if (l.offerExcluded) return { reason: "offer_excluded" };
    if (l.alternative) return { reason: "alternative" };
  }
  if ((l.providerUserId && ctx.suspendedUsers.has(l.providerUserId)) || (l.buyerUserId && ctx.suspendedUsers.has(l.buyerUserId))) return { reason: "suspended_account" };
  if (ctx.excluded.has(`${l.refType}:${l.refId}`)) return { reason: "manual" };
  const providerParty = ctx.parties.provider(l.providerUserId, l.providerOrgId);
  const buyerParty = ctx.parties.buyer(l.buyerUserId, l.buyerOrgId);
  if (providerParty === buyerParty) return { reason: "same_party" };
  const n = normalizeLine(l);
  if ("skip" in n) return { reason: n.skip };
  const demo = ctx.demoDatabase || (l.providerUserId !== null && ctx.demoUsers.has(l.providerUserId)) || (l.buyerUserId !== null && ctx.demoUsers.has(l.buyerUserId));
  return {
    dataset: demo ? "demo" : "live", series: l.series, refType: l.refType, refId: l.refId,
    categoryId: l.categoryId, kind: n.kind, basis: n.basis, unit: n.unit, emirateCode: l.emirateCode,
    buyerType: l.buyerOrgId ? "business" : "individual", at: l.at, value: n.value, providerParty, buyerParty,
  };
}

/* ------------------------------------------------------------------ aggregation (pure) */

export type CellOut = {
  dataset: Dataset; cellKey: string; series: Series; categoryId: string; kind: Kind; basis: Basis; unit: string | null;
  emirateCode: string | null; buyerType: "all" | BuyerType; periodKind: "month" | "quarter" | "year"; period: string;
  n: number; providers: number; buyers: number; topShare: number; outliers: number;
  stats: ReturnType<typeof cellStats> | null; confidence: "high" | "medium" | "hidden"; hidden: HiddenReason | null;
};

const baseKey = (r: Pick<EligibleRow, "series" | "categoryId" | "kind" | "basis" | "unit">) => `${r.series}|${r.categoryId}|${r.kind}|${r.basis}|${r.unit ?? "-"}`;

export function aggregate(eligibleRows: EligibleRow[], ctx: Pick<BuildContext, "settings">): { cells: CellOut[]; outliers: number } {
  const groups = new Map<string, { meta: Omit<CellOut, "n" | "providers" | "buyers" | "topShare" | "outliers" | "stats" | "confidence" | "hidden">; rows: EligibleRow[] }>();
  for (const r of eligibleRows) {
    const p = periodKeys(r.at);
    for (const emirateCode of [r.emirateCode, null]) for (const buyerType of [r.buyerType, "all"] as const) for (const periodKind of ["month", "quarter", "year"] as const) {
      const cellKey = `${baseKey(r)}|${emirateCode ?? "ALL"}|${buyerType}`;
      const k = `${r.dataset}#${cellKey}#${periodKind}#${p[periodKind]}`;
      let g = groups.get(k);
      if (!g) groups.set(k, g = { meta: { dataset: r.dataset, cellKey, series: r.series, categoryId: r.categoryId, kind: r.kind, basis: r.basis, unit: r.unit, emirateCode, buyerType, periodKind, period: p[periodKind] }, rows: [] });
      g.rows.push(r);
    }
  }
  const t = ctx.settings.thresholds;
  let outliers = 0;
  const cells: CellOut[] = [];
  for (const g of groups.values()) {
    const { kept, outliers: out } = splitOutliers(g.rows);
    if (g.meta.emirateCode === null && g.meta.buyerType === "all" && g.meta.periodKind === "month") outliers += out.length; // count each line once
    const c = partyCounts(kept);
    const hidden = publishable(c, t);
    cells.push({ ...g.meta, ...c, outliers: out.length, stats: null, confidence: "hidden", hidden });
  }
  // complementary suppression: the all-emirates cell vs its emirate cells (same everything else)
  const byParent = new Map<string, { parent?: CellOut; children: CellOut[] }>();
  for (const c of cells) {
    const parentKey = `${c.dataset}#${baseKey(c)}|${c.buyerType}#${c.periodKind}#${c.period}`;
    const e = byParent.get(parentKey) ?? { children: [] };
    if (c.emirateCode === null) e.parent = c; else e.children.push(c);
    byParent.set(parentKey, e);
  }
  for (const e of byParent.values()) suppressComplementary(e.parent, e.children);
  // stats only for shown cells, rounded for display
  const rowsOf = new Map<string, EligibleRow[]>();
  for (const [k, g] of groups) rowsOf.set(k, g.rows);
  for (const c of cells) {
    if (c.hidden) { c.confidence = "hidden"; continue; }
    const k = `${c.dataset}#${c.cellKey}#${c.periodKind}#${c.period}`;
    const vals = splitOutliers(rowsOf.get(k) ?? []).kept.map((r) => r.value);
    const st = cellStats(vals);
    c.stats = { p05: roundDisplay(st.p05), p25: roundDisplay(st.p25), p50: roundDisplay(st.p50), p75: roundDisplay(st.p75), p95: roundDisplay(st.p95), trimmedMean: roundDisplay(st.trimmedMean), cv: Math.round(st.cv * 1000) / 1000 };
    c.confidence = confidence({ ...c, cv: st.cv }, t);
  }
  return { cells, outliers };
}

/* ------------------------------------------------------------------ run */

let inProcess = false;
const STALE_MS = 2 * 3_600_000;

export type BuildResult = { status: "ok" | "failed" | "skipped"; buildId?: string; reason?: string; durationMs?: number; cellsBuilt?: number; cellsPublished?: number };

/** Runs one build. Refuses (status "skipped") while another build is running, in this process or another one. */
export async function runBuild(d: DbOrTx, opts: { trigger: "schedule" | "manual"; userId?: number | null; now?: Date }): Promise<BuildResult> {
  if (inProcess) return { status: "skipped", reason: "running" };
  inProcess = true;
  const now = opts.now ?? new Date();
  const buildId = newId();
  try {
    // a build that died without finishing (process killed) frees the slot after two hours
    await d.update(s.marketIndexBuilds).set({ status: "failed", lockSlot: null, finishedAt: now, error: "stale: did not finish" })
      .where(sql`${s.marketIndexBuilds.lockSlot} = 'run' AND ${s.marketIndexBuilds.startedAt} < ${new Date(now.getTime() - STALE_MS)}`);
    try {
      await d.insert(s.marketIndexBuilds).values({ id: buildId, lockSlot: "run", status: "running", trigger: opts.trigger, triggeredByUserId: opts.userId ?? null, startedAt: now });
    } catch (e) {
      if (/Duplicate entry/i.test(String((e as Error).message) + String((e as { cause?: Error }).cause?.message ?? ""))) return { status: "skipped", reason: "running" };
      throw e;
    }
    const t0 = Date.now();
    try {
      const ctx = await loadContext(d);
      const since = new Date(now.getTime() - ctx.settings.lookbackMonths * 31 * 86_400_000);
      const lines = [...await loadAwardLines(d, since), ...await loadOfferLines(d, since)];
      const reasons: Record<string, number> = {};
      const ok: EligibleRow[] = [];
      for (const l of lines) {
        const e = eligible(l, ctx);
        if ("reason" in e) reasons[e.reason] = (reasons[e.reason] ?? 0) + 1; else ok.push(e);
      }
      const { cells, outliers } = aggregate(ok, ctx);
      if (outliers) reasons.outlier = outliers;
      const hiddenReasons: Record<string, number> = {};
      for (const c of cells) if (c.hidden) hiddenReasons[c.hidden] = (hiddenReasons[c.hidden] ?? 0) + 1;
      const builtAt = new Date();
      const values = cells.map((c) => ({
        id: newId(), buildId, dataset: c.dataset, cellKey: c.cellKey.slice(0, 191), series: c.series, categoryId: c.categoryId, kind: c.kind, basis: c.basis,
        unit: c.unit, emirateCode: c.emirateCode, buyerType: c.buyerType, periodKind: c.periodKind, period: c.period,
        n: c.n, providers: c.providers, buyers: c.buyers, topShare: c.topShare.toFixed(4),
        p05: c.stats ? c.stats.p05.toFixed(2) : null, p25: c.stats ? c.stats.p25.toFixed(2) : null, p50: c.stats ? c.stats.p50.toFixed(2) : null,
        p75: c.stats ? c.stats.p75.toFixed(2) : null, p95: c.stats ? c.stats.p95.toFixed(2) : null, trimmedMean: c.stats ? c.stats.trimmedMean.toFixed(2) : null,
        cv: c.stats ? c.stats.cv.toFixed(3) : null, confidence: c.confidence, suppressedReason: c.hidden, builtAt,
      }));
      // replace this index's own derived rows in one transaction (keeps the last good build if anything fails)
      await d.transaction(async (tx) => {
        await tx.delete(s.marketIndexCells);
        for (let i = 0; i < values.length; i += 500) await tx.insert(s.marketIndexCells).values(values.slice(i, i + 500));
      });
      const durationMs = Date.now() - t0;
      const cellsPublished = cells.filter((c) => !c.hidden).length;
      const byDataset = { live: ok.filter((r) => r.dataset === "live").length, demo: ok.filter((r) => r.dataset === "demo").length };
      await d.update(s.marketIndexBuilds).set({
        status: "ok", lockSlot: null, finishedAt: new Date(), durationMs, linesRead: lines.length, linesEligible: ok.length, cellsBuilt: cells.length, cellsPublished,
        detail: { excluded: reasons, hidden: hiddenReasons, thresholds: ctx.settings.thresholds, lookbackMonths: ctx.settings.lookbackMonths, eligibleByDataset: byDataset, demoDatabase: ctx.demoDatabase },
      }).where(sql`${s.marketIndexBuilds.id} = ${buildId}`);
      return { status: "ok", buildId, durationMs, cellsBuilt: cells.length, cellsPublished };
    } catch (e) {
      const msg = String((e as Error).message ?? e).slice(0, 480);
      await d.update(s.marketIndexBuilds).set({ status: "failed", lockSlot: null, finishedAt: new Date(), durationMs: Date.now() - t0, error: msg }).where(sql`${s.marketIndexBuilds.id} = ${buildId}`).catch(() => undefined);
      console.error("[market-index] build failed", msg);
      return { status: "failed", buildId, reason: msg };
    }
  } finally {
    inProcess = false;
  }
}
