/**
 * Saved opportunity alerts for a provider or merchant account (its own competition profile).
 * A newly matched opportunity that also fits an alert arrives as a highlighted notice naming the alert.
 * With «only my alerts» on, matched opportunities that fit no alert send no notice (they are still in the list).
 * Alerts only narrow what already reaches the profile: they never show requests the profile does not match.
 * A minimum budget is checked only against budgets the buyer chose to show, so an alert never reveals a hidden budget.
 */
import { and, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import * as s from "../../drizzle/schema";
import { router } from "../_core/trpc";
import { actorLabel, actorProcedure, audit, badRequest, db, forbidden, newId, notFound, type DbOrTx } from "./core";
import { invalidateMatchCache } from "./requests";

const MAX_ALERTS = 10;
const ids = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);

type ReqForAlert = { categoryId: string | null; emirateCode: string | null; budget: string | null; budgetVisible: boolean };
type CatRow = { id: string; path: string };

/** Whether one alert fits a request: a chosen category covers the request's category or one above it. */
export function alertFits(alert: { categoryIds: unknown; emirateCodes: unknown; minBudget: string | null }, req: ReqForAlert, cats: CatRow[]): boolean {
  const want = ids(alert.categoryIds);
  if (want.length) {
    const reqCat = cats.find((c) => c.id === req.categoryId);
    if (!reqCat) return false;
    const covered = want.some((id) => { const c = cats.find((x) => x.id === id); return c && (c.id === reqCat.id || reqCat.path.startsWith(c.path + ".")); });
    if (!covered) return false;
  }
  const em = ids(alert.emirateCodes);
  if (em.length && (!req.emirateCode || !em.includes(req.emirateCode))) return false;
  if (alert.minBudget !== null && Number(alert.minBudget) > 0) {
    if (!req.budgetVisible || req.budget === null || Number(req.budget) < Number(alert.minBudget)) return false;
  }
  return true;
}

/** For the profiles a request reaches: the first alert each one has that fits, and which profiles hear of alerts only. */
export async function alertsFor(tx: DbOrTx, requestId: string, profileIds: string[], cats: CatRow[]) {
  const hits = new Map<string, { id: string; name: string }>();
  const onlyAlerts = new Set<string>();
  if (!profileIds.length) return { hits, onlyAlerts };
  const req = (await tx.select({ categoryId: s.serviceRequests.categoryId, emirateCode: s.serviceRequests.emirateCode, budget: s.serviceRequests.budget, budgetVisible: s.serviceRequests.budgetVisible })
    .from(s.serviceRequests).where(eq(s.serviceRequests.id, requestId)).limit(1))[0];
  if (!req) return { hits, onlyAlerts };
  const [alerts, flags] = await Promise.all([
    tx.select().from(s.opportunityAlerts).where(and(inArray(s.opportunityAlerts.providerProfileId, profileIds), eq(s.opportunityAlerts.isActive, true))),
    tx.select({ id: s.providerProfiles.id }).from(s.providerProfiles).where(and(inArray(s.providerProfiles.id, profileIds), eq(s.providerProfiles.alertsOnly, true))),
  ]);
  for (const f of flags) onlyAlerts.add(f.id);
  for (const a of alerts.sort((x, y) => x.createdAt.getTime() - y.createdAt.getTime())) {
    if (!hits.has(a.providerProfileId) && alertFits(a, req, cats)) hits.set(a.providerProfileId, { id: a.id, name: a.name });
  }
  return { hits, onlyAlerts };
}

/** Counts a hit on each alert that fired. */
export async function recordHits(tx: DbOrTx, alertIds: string[]) {
  if (!alertIds.length) return;
  await tx.update(s.opportunityAlerts).set({ hits: sql`${s.opportunityAlerts.hits} + 1`, lastHitAt: new Date() }).where(inArray(s.opportunityAlerts.id, alertIds));
}

const alertInput = z.object({
  id: z.string().max(26).optional(),
  name: z.string().trim().min(2).max(120),
  categoryIds: z.array(z.string().max(26)).max(20).default([]),
  emirateCodes: z.array(z.string().max(8)).max(7).default([]),
  minBudget: z.string().regex(/^\d{1,14}(\.\d{1,4})?$/).nullable().optional(),
});

export const opportunityAlertsRouter = router({
  /** The alerts of the account in use (its provider or merchant profile), and its «only my alerts» switch. */
  list: actorProcedure.query(async ({ ctx }) => {
    const p = ctx.actor.provider;
    if (!p) return { alertsOnly: false, items: [] };
    const d = db();
    const [items, prof] = await Promise.all([
      d.select().from(s.opportunityAlerts).where(and(eq(s.opportunityAlerts.providerProfileId, p.id), eq(s.opportunityAlerts.isActive, true))).orderBy(s.opportunityAlerts.createdAt),
      d.select({ alertsOnly: s.providerProfiles.alertsOnly }).from(s.providerProfiles).where(eq(s.providerProfiles.id, p.id)).limit(1),
    ]);
    return { alertsOnly: Boolean(prof[0]?.alertsOnly), items: items.map((a) => ({ ...a, categoryIds: ids(a.categoryIds), emirateCodes: ids(a.emirateCodes) })) };
  }),

  save: actorProcedure.input(alertInput).mutation(async ({ ctx, input }) => {
    const a = ctx.actor;
    const p = a.provider;
    if (!p) throw forbidden("No provider profile");
    const d = db();
    if (input.categoryIds.length) {
      const known = await d.select({ id: s.categories.id }).from(s.categories).where(inArray(s.categories.id, input.categoryIds));
      if (known.length !== new Set(input.categoryIds).size) throw badRequest("Unknown category");
    }
    const vals = { name: input.name, categoryIds: [...new Set(input.categoryIds)], emirateCodes: [...new Set(input.emirateCodes)], minBudget: input.minBudget || null };
    let id = input.id;
    if (id) {
      const row = (await d.select().from(s.opportunityAlerts).where(and(eq(s.opportunityAlerts.id, id), eq(s.opportunityAlerts.providerProfileId, p.id), eq(s.opportunityAlerts.isActive, true))).limit(1))[0];
      if (!row) throw notFound("Alert");
      await d.update(s.opportunityAlerts).set(vals).where(eq(s.opportunityAlerts.id, id));
    } else {
      const n = (await d.select({ c: sql<number>`COUNT(*)` }).from(s.opportunityAlerts).where(and(eq(s.opportunityAlerts.providerProfileId, p.id), eq(s.opportunityAlerts.isActive, true))))[0]?.c ?? 0;
      if (Number(n) >= MAX_ALERTS) throw badRequest("You can keep up to 10 alerts");
      id = newId();
      await d.insert(s.opportunityAlerts).values({ id, userId: a.user.id, providerProfileId: p.id, ...vals });
    }
    await audit(d, { actorUserId: a.user.id, actorRole: actorLabel(a), action: input.id ? "opportunity_alert.update" : "opportunity_alert.create", entityType: "opportunity_alert", entityId: id, after: vals });
    return { id };
  }),

  remove: actorProcedure.input(z.object({ id: z.string().max(26) })).mutation(async ({ ctx, input }) => {
    const p = ctx.actor.provider;
    if (!p) throw forbidden("No provider profile");
    const d = db();
    const row = (await d.select().from(s.opportunityAlerts).where(and(eq(s.opportunityAlerts.id, input.id), eq(s.opportunityAlerts.providerProfileId, p.id))).limit(1))[0];
    if (!row) throw notFound("Alert");
    // removed alerts are kept switched off (their hit counts stay on record); the last one turns «only my alerts» off
    await d.update(s.opportunityAlerts).set({ isActive: false }).where(eq(s.opportunityAlerts.id, row.id));
    const left = (await d.select({ id: s.opportunityAlerts.id }).from(s.opportunityAlerts).where(and(eq(s.opportunityAlerts.providerProfileId, p.id), eq(s.opportunityAlerts.isActive, true))).limit(1))[0];
    if (!left) await d.update(s.providerProfiles).set({ alertsOnly: false }).where(eq(s.providerProfiles.id, p.id));
    return { ok: true };
  }),

  setAlertsOnly: actorProcedure.input(z.object({ on: z.boolean() })).mutation(async ({ ctx, input }) => {
    const p = ctx.actor.provider;
    if (!p) throw forbidden("No provider profile");
    const d = db();
    if (input.on) {
      const active = (await d.select({ id: s.opportunityAlerts.id }).from(s.opportunityAlerts).where(and(eq(s.opportunityAlerts.providerProfileId, p.id), eq(s.opportunityAlerts.isActive, true))).limit(1))[0];
      if (!active) throw badRequest("Save an alert first");
    }
    await d.update(s.providerProfiles).set({ alertsOnly: input.on }).where(eq(s.providerProfiles.id, p.id));
    invalidateMatchCache();
    return { alertsOnly: input.on };
  }),
});
