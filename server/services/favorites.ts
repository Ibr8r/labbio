import { and, desc, eq, inArray, or, sql } from "drizzle-orm";
import { z } from "zod";
import * as s from "../../drizzle/schema";
import { router } from "../_core/trpc";
import { actorProcedure, audit, actorLabel, badRequest, db, newId, notFound, orgMembership, requireOrgCap, type Actor, type DbOrTx } from "./core";

/**
 * Providers whose identity the actor already knows: those with a contract where the actor, or one of the
 * actor's buyer companies, is the client. Only they can be favourites or be invited by name, so a
 * provider directory never exists before award.
 */
export async function contractPartnerIds(tx: DbOrTx, actor: Actor): Promise<Set<number>> {
  const orgIds = actor.memberships.filter((m) => m.org.type === "buyer_company").map((m) => m.orgId);
  const rows = await tx.selectDistinct({ u: s.contracts.providerUserId }).from(s.contracts)
    .where(and(inArray(s.contracts.status, ["issued", "signed_buyer", "signed_provider", "active", "completed"]), orgIds.length ? or(eq(s.contracts.buyerUserId, actor.user.id), inArray(s.contracts.buyerOrgId, orgIds)) : eq(s.contracts.buyerUserId, actor.user.id)));
  return new Set(rows.map((r) => r.u).filter((u) => u !== actor.user.id));
}


type AwardRow = { requestId: string; amount: string; currency: string; budget: string | null };

/**
 * Savings from real awards (AED only): against the budget and against the average offer on each request.
 * Shared by the dashboard summary and the monthly spend report.
 */
export async function computeSavings(d: DbOrTx, awards: AwardRow[]) {
  const out = { currency: "AED", awards: 0, awardedTotal: 0, budgetTotal: 0, savedVsBudget: 0, withBudget: 0, averageOfferTotal: 0, savedVsAverage: 0, withCompetition: 0, offersPerRequest: 0 };
  if (!awards.length) return out;
  const reqIds = [...new Set(awards.map((a) => a.requestId))];
  const offers = await d.select({ requestId: s.quotations.requestId, avg: sql<string>`AVG(${s.quotations.grandTotal})`, n: sql<number>`COUNT(*)` }).from(s.quotations)
    .where(and(inArray(s.quotations.requestId, reqIds), inArray(s.quotations.status, ["submitted", "revised", "shortlisted", "accepted", "rejected", "expired"]))).groupBy(s.quotations.requestId);
  // a partial award splits one request across several awards: sum them so its budget is counted once
  const perRequest = new Map<string, { amount: number; budget: string | null }>();
  for (const a of awards) {
    if (a.currency !== "AED") continue; // one currency on the summary; other currencies are not mixed in
    const cur = perRequest.get(a.requestId) ?? { amount: 0, budget: a.budget };
    cur.amount += Number(a.amount);
    perRequest.set(a.requestId, cur);
  }
  // one lookup per request (a .find per request was quadratic: 4 s for a buyer with tens of thousands of awards)
  const offersOf = new Map(offers.map((x) => [x.requestId, x]));
  let offerCount = 0;
  for (const [requestId, a] of perRequest) {
    const amt = a.amount;
    out.awards++;
    out.awardedTotal += amt;
    if (a.budget != null && Number(a.budget) > 0) { out.withBudget++; out.budgetTotal += Number(a.budget); out.savedVsBudget += Math.max(0, Number(a.budget) - amt); }
    const o = offersOf.get(requestId);
    if (o) offerCount += Number(o.n);
    if (o && Number(o.n) >= 2) { out.withCompetition++; out.averageOfferTotal += Number(o.avg); out.savedVsAverage += Math.max(0, Number(o.avg) - amt); }
  }
  out.offersPerRequest = out.awards ? Math.round((offerCount / out.awards) * 10) / 10 : 0;
  const r2 = (n: number) => Math.round(n * 100) / 100;
  return { ...out, awardedTotal: r2(out.awardedTotal), budgetTotal: r2(out.budgetTotal), savedVsBudget: r2(out.savedVsBudget), averageOfferTotal: r2(out.averageOfferTotal), savedVsAverage: r2(out.savedVsAverage) };
}

export const favoritesRouter = router({
  list: actorProcedure.query(async ({ ctx }) => {
    const d = db();
    const favs = await d.select().from(s.favoriteProviders).where(eq(s.favoriteProviders.userId, ctx.actor.user.id)).orderBy(desc(s.favoriteProviders.createdAt));
    if (!favs.length) return [];
    const ids = favs.map((f) => f.providerUserId);
    const [profiles, deals] = await Promise.all([
      d.select({ userId: s.providerProfiles.userId, displayName: s.providerProfiles.displayName, verificationStatus: s.providerProfiles.verificationStatus, status: s.providerProfiles.status, ratingSum: s.providerProfiles.ratingSum, reviewCount: s.providerProfiles.reviewCount, completedCount: s.providerProfiles.completedCount }).from(s.providerProfiles).where(inArray(s.providerProfiles.userId, ids)),
      d.select({ u: s.contracts.providerUserId, n: sql<number>`COUNT(*)`, last: sql<Date>`MAX(${s.contracts.createdAt})` }).from(s.contracts).where(and(inArray(s.contracts.providerUserId, ids), eq(s.contracts.buyerUserId, ctx.actor.user.id))).groupBy(s.contracts.providerUserId),
    ]);
    return favs.map((f) => {
      const p = profiles.find((x) => x.userId === f.providerUserId);
      const c = deals.find((x) => x.u === f.providerUserId);
      return {
        id: f.id, providerUserId: f.providerUserId, note: f.note, createdAt: f.createdAt,
        name: p?.displayName ?? null, verified: p?.verificationStatus === "verified", active: p?.status === "active",
        rating: p && p.reviewCount ? Math.round((p.ratingSum / p.reviewCount) * 10) / 10 : null, reviews: p?.reviewCount ?? 0, completed: p?.completedCount ?? 0,
        contractsWithYou: Number(c?.n ?? 0), lastContractAt: c?.last ?? null,
      };
    });
  }),

  /** Add the provider of a contract the actor is the client of. */
  add: actorProcedure.input(z.object({ contractId: z.string().max(26), note: z.string().trim().max(300).optional() })).mutation(async ({ ctx, input }) => {
    const d = db();
    const c = (await d.select().from(s.contracts).where(eq(s.contracts.id, input.contractId)).limit(1))[0];
    const mine = c && (c.buyerUserId === ctx.actor.user.id || (c.buyerOrgId && orgMembership(ctx.actor, c.buyerOrgId)));
    if (!c || !mine) throw notFound("Contract");
    if (c.providerUserId === ctx.actor.user.id) throw badRequest("You cannot add yourself");
    await d.insert(s.favoriteProviders).values({ id: newId(), userId: ctx.actor.user.id, providerUserId: c.providerUserId, note: input.note || null }).onDuplicateKeyUpdate({ set: { note: input.note || null } });
    await audit(d, { actorUserId: ctx.actor.user.id, actorRole: actorLabel(ctx.actor), action: "favorite.add", entityType: "contract", entityId: c.id });
    return { ok: true, providerUserId: c.providerUserId };
  }),

  remove: actorProcedure.input(z.object({ providerUserId: z.number().int() })).mutation(async ({ ctx, input }) => {
    await db().delete(s.favoriteProviders).where(and(eq(s.favoriteProviders.userId, ctx.actor.user.id), eq(s.favoriteProviders.providerUserId, input.providerUserId)));
    return { ok: true };
  }),

  /** Which of these contracts' providers are already favourites (for the contract page button). */
  isFavorite: actorProcedure.input(z.object({ providerUserId: z.number().int() })).query(async ({ ctx, input }) => {
    const r = await db().select({ id: s.favoriteProviders.id }).from(s.favoriteProviders).where(and(eq(s.favoriteProviders.userId, ctx.actor.user.id), eq(s.favoriteProviders.providerUserId, input.providerUserId))).limit(1);
    return { favorite: r.length > 0 };
  }),

  /**
   * Savings from real awards: against the buyer's budget and against the average of the offers received.
   * Personal (requests in the buyer's own name) or for one company the actor belongs to.
   */
  savings: actorProcedure.input(z.object({ orgId: z.string().max(26).optional() })).query(async ({ ctx, input }) => {
    if (input.orgId) requireOrgCap(ctx.actor, input.orgId, "reports.view");
    const d = db();
    const awards = await d.select({ requestId: s.awards.requestId, amount: s.awards.amount, currency: s.awards.currency, budget: s.serviceRequests.budget, createdAt: s.awards.createdAt })
      .from(s.awards).innerJoin(s.serviceRequests, eq(s.serviceRequests.id, s.awards.requestId))
      .where(and(eq(s.awards.status, "active"), input.orgId ? eq(s.awards.buyerOrgId, input.orgId) : and(eq(s.awards.buyerUserId, ctx.actor.user.id), sql`${s.awards.buyerOrgId} IS NULL`)));
    return computeSavings(d, awards);
  }),
});
