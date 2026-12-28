/**
 * Materials sourcing: a service provider buys the materials for one of its projects from merchants & suppliers
 * on the platform. A sourcing request IS an ordinary service request (requestType supply/rental) created through
 * request.publish with `sourcingProjectId` — so offers, comparison, sealed bids, final-offer rounds and award all
 * reuse the existing machinery, and the award becomes a supplier sales order (a project with the supplier org).
 * Only suppliers are matched; the supplier never learns which project the materials are for, and the provider's
 * own client never sees the sourcing.
 *
 * This router only adds the provider's read views: eligible projects, and per project the materials committed
 * against the contract value.
 */
import { and, desc, eq, inArray, notInArray, or, sql } from "drizzle-orm";
import { z } from "zod";
import * as s from "../../drizzle/schema";
import { router } from "../_core/trpc";
import { actorProcedure, db, type Actor } from "./core";
import { D, round2 } from "../domain/money";
import { assertSourcingProject } from "./requests";

const DONE = ["completed", "cancelled"] as const;

/** Projects where the actor delivers the service (not supplier sales orders). */
function myServiceProjects(a: Actor) {
  const orgIds = a.memberships.filter((m) => m.org.type === "buyer_company").map((m) => m.orgId);
  return orgIds.length ? or(eq(s.projects.providerUserId, a.user.id), inArray(s.projects.providerOrgId, orgIds)) : eq(s.projects.providerUserId, a.user.id);
}

async function summarize(projectIds: string[], a: Actor) {
  const d = db();
  if (!projectIds.length) return [];
  const reqs = await d.select().from(s.serviceRequests).where(and(inArray(s.serviceRequests.sourcingProjectId, projectIds), eq(s.serviceRequests.buyerUserId, a.user.id))).orderBy(desc(s.serviceRequests.createdAt));
  const rids = reqs.map((r) => r.id);
  const [awards, quoteCounts, orders] = rids.length ? await Promise.all([
    d.select().from(s.awards).where(and(inArray(s.awards.requestId, rids), eq(s.awards.status, "active"))),
    d.select({ requestId: s.quotations.requestId, c: sql<number>`COUNT(*)` }).from(s.quotations).where(and(inArray(s.quotations.requestId, rids), sql`${s.quotations.status} IN ('submitted','revised','shortlisted','accepted')`)).groupBy(s.quotations.requestId),
    d.select({ id: s.projects.id, projectNo: s.projects.projectNo, requestId: s.projects.requestId, status: s.projects.status }).from(s.projects).where(inArray(s.projects.requestId, rids)),
  ]) : [[], [], []];
  return reqs.map((r) => {
    const aw = awards.filter((x) => x.requestId === r.id);
    return {
      id: r.id, requestNo: r.requestNo, title: r.title, status: r.status, requestType: r.requestType, competitionMode: r.competitionMode,
      projectId: r.sourcingProjectId!,
      // materials from merchants, or a part of the work given to another provider (subcontracting)
      kind: r.requestType === "service" ? ("subcontract" as const) : ("materials" as const), quotesDeadline: r.quotesDeadline, createdAt: r.createdAt, currency: r.currency,
      offers: Number(quoteCounts.find((q) => q.requestId === r.id)?.c ?? 0),
      awarded: aw.length ? round2(aw.reduce((acc, x) => acc.plus(x.amount), D(0))) : null,
      orders: orders.filter((o) => o.requestId === r.id).map((o) => ({ id: o.id, projectNo: o.projectNo, status: o.status })),
    };
  });
}

export const sourcingRouter = router({
  /** Live projects the provider can buy materials for. */
  projects: actorProcedure.query(async ({ ctx }) => {
    const d = db();
    const rows = await d.select({ id: s.projects.id, projectNo: s.projects.projectNo, title: s.projects.title, status: s.projects.status, contractId: s.projects.contractId, emirateCode: s.serviceRequests.emirateCode, city: s.serviceRequests.city })
      .from(s.projects).leftJoin(s.serviceRequests, eq(s.serviceRequests.id, s.projects.requestId))
      .where(and(myServiceProjects(ctx.actor), notInArray(s.projects.status, [...DONE]))).orderBy(desc(s.projects.createdAt)).limit(200);
    return rows;
  }),

  /** All my sourcing requests (provider workspace list). */
  mine: actorProcedure.query(async ({ ctx }) => {
    const d = db();
    const ps = await d.select({ id: s.projects.id, projectNo: s.projects.projectNo, title: s.projects.title }).from(s.projects).where(myServiceProjects(ctx.actor)).limit(1000);
    const rows = await summarize(ps.map((p) => p.id), ctx.actor);
    return rows.map((r) => ({ ...r, project: ps.find((p) => p.id === r.projectId) ?? null }));
  }),

  /** One project: its sourcing requests and materials committed vs. the contract value. */
  forProject: actorProcedure.input(z.object({ projectId: z.string().max(26) })).query(async ({ ctx, input }) => {
    const d = db();
    const p = await assertSourcingProject(d, ctx.actor, input.projectId).catch((e) => {
      // a finished project still shows its history, only new requests are refused
      if (e?.code === "BAD_REQUEST") return null;
      throw e;
    });
    const project = p ?? (await d.select().from(s.projects).where(and(eq(s.projects.id, input.projectId), myServiceProjects(ctx.actor))).limit(1))[0];
    if (!project) return null;
    const contract = (await d.select({ total: s.contracts.total, currency: s.contracts.currency }).from(s.contracts).where(eq(s.contracts.id, project.contractId)).limit(1))[0];
    const requests = await summarize([project.id], ctx.actor);
    const committed = requests.reduce((acc, r) => acc.plus(r.awarded ?? 0), D(0));
    const subcontracted = requests.filter((r) => r.kind === "subcontract").reduce((acc, r) => acc.plus(r.awarded ?? 0), D(0));
    const value = contract ? D(contract.total) : null;
    return {
      canSource: Boolean(p),
      contractValue: value ? round2(value) : null,
      currency: contract?.currency ?? "AED",
      materialsCommitted: round2(committed),
      // the part of «committed» given to other providers (subcontracting); the rest is materials
      subcontracted: round2(subcontracted),
      remaining: value ? round2(value.minus(committed)) : null,
      materialsSharePct: value && value.gt(0) ? Number(committed.div(value).times(100).toFixed(1)) : null,
      requests,
    };
  }),
});
