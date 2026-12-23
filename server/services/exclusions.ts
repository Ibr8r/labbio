/**
 * A company keeps a provider away from its requests. The provider is chosen from a project the company had with them
 * (so the company knows who it is), the reason stays inside the company, and the provider is never told: the company's
 * requests simply stop matching them (opportunities, notifications, invitations, new offers). An offer already sent
 * stays the provider's own. Removing an entry keeps the row (removedAt) for the record.
 */
import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import { z } from "zod";
import * as s from "../../drizzle/schema";
import { router } from "../_core/trpc";
import { actorProcedure, audit, badRequest, db, newId, notFound, orgMembership, type Actor, type DbOrTx } from "./core";
import { partyProfileIs } from "./partyProfile";

export const MAX_EXCLUSIONS = 200;

function manager(a: Actor, orgId: string) {
  const m = orgMembership(a, orgId);
  if (!m) throw notFound("Organization");
  if (!["owner", "manager"].includes(m.role)) throw badRequest("Only the company owner or a manager can manage excluded providers");
  return m;
}

/** Provider profiles a company keeps away from its requests. */
export async function excludedProfileIds(d: DbOrTx, orgId: string | null | undefined): Promise<Set<string>> {
  if (!orgId) return new Set();
  const rows = await d.select({ p: s.orgProviderExclusions.providerProfileId }).from(s.orgProviderExclusions)
    .where(and(eq(s.orgProviderExclusions.orgId, orgId), isNull(s.orgProviderExclusions.removedAt)));
  return new Set(rows.map((r) => r.p));
}

/** Companies that keep this provider profile away from their requests. */
export async function orgsExcluding(d: DbOrTx, profileId: string | null | undefined): Promise<Set<string>> {
  if (!profileId) return new Set();
  const rows = await d.select({ o: s.orgProviderExclusions.orgId }).from(s.orgProviderExclusions)
    .where(and(eq(s.orgProviderExclusions.providerProfileId, profileId), isNull(s.orgProviderExclusions.removedAt)));
  return new Set(rows.map((r) => r.o));
}

/** A company cannot invite a provider it excluded (any of that person's provider accounts). */
export async function assertInviteesAllowed(d: DbOrTx, orgId: string | null | undefined, userIds: number[]) {
  if (!orgId || !userIds.length) return;
  const ex = await excludedProfileIds(d, orgId);
  if (!ex.size) return;
  const profiles = await d.select({ id: s.providerProfiles.id }).from(s.providerProfiles).where(inArray(s.providerProfiles.userId, [...new Set(userIds)]));
  if (profiles.some((p) => ex.has(p.id))) throw badRequest("A provider you invited is on your company's excluded list");
}

export const providerExclusionRouter = router({
  list: actorProcedure.input(z.object({ orgId: z.string().max(26) })).query(async ({ ctx, input }) => {
    manager(ctx.actor, input.orgId);
    const d = db();
    const rows = await d.select().from(s.orgProviderExclusions)
      .where(and(eq(s.orgProviderExclusions.orgId, input.orgId), isNull(s.orgProviderExclusions.removedAt))).orderBy(desc(s.orgProviderExclusions.createdAt));
    if (!rows.length) return { items: [] };
    const profs = await d.select({ id: s.providerProfiles.id, name: s.providerProfiles.displayName, legalName: s.providerProfiles.legalName, providerNo: s.providerProfiles.providerNo })
      .from(s.providerProfiles).where(inArray(s.providerProfiles.id, rows.map((r) => r.providerProfileId)));
    const users = await d.select({ id: s.users.id, name: s.users.name }).from(s.users).where(inArray(s.users.id, [...new Set(rows.map((r) => r.createdByUserId))]));
    return {
      items: rows.map((r) => {
        const p = profs.find((x) => x.id === r.providerProfileId);
        return { id: r.id, providerProfileId: r.providerProfileId, providerName: p?.name ?? null, legalName: p?.legalName ?? null, providerNo: p?.providerNo ?? null, reason: r.reason, createdAt: r.createdAt, createdBy: users.find((u) => u.id === r.createdByUserId)?.name ?? null };
      }),
    };
  }),

  /** Exclude the provider of one of the company's projects. */
  add: actorProcedure.input(z.object({ orgId: z.string().max(26), projectId: z.string().max(26), reason: z.string().trim().max(300).optional() })).mutation(async ({ ctx, input }) => {
    const a = ctx.actor;
    manager(a, input.orgId);
    return db().transaction(async (tx) => {
      const p = (await tx.select().from(s.projects).where(eq(s.projects.id, input.projectId)).limit(1))[0];
      if (!p || p.buyerOrgId !== input.orgId) throw notFound("Project");
      const prof = (await tx.select({ id: s.providerProfiles.id }).from(s.providerProfiles).where(partyProfileIs(p.providerUserId, p.providerOrgId)).limit(1))[0];
      if (!prof) throw notFound("Provider");
      const current = await excludedProfileIds(tx, input.orgId);
      if (current.has(prof.id)) return { id: null, already: true };
      if (current.size >= MAX_EXCLUSIONS) throw badRequest(`A company can exclude up to ${MAX_EXCLUSIONS} providers`);
      const id = newId();
      await tx.insert(s.orgProviderExclusions).values({ id, orgId: input.orgId, providerProfileId: prof.id, reason: input.reason || null, createdByUserId: a.user.id });
      await audit(tx, { actorUserId: a.user.id, actorRole: "buyer", action: "provider_exclusion.add", entityType: "organization", entityId: input.orgId, reason: input.reason ?? null, after: { providerProfileId: prof.id, projectId: p.id } });
      return { id, already: false };
    });
  }),

  remove: actorProcedure.input(z.object({ id: z.string().max(26) })).mutation(async ({ ctx, input }) => {
    const a = ctx.actor;
    const d = db();
    const r = (await d.select().from(s.orgProviderExclusions).where(eq(s.orgProviderExclusions.id, input.id)).limit(1))[0];
    if (!r || !orgMembership(a, r.orgId)) throw notFound("Excluded provider");
    manager(a, r.orgId);
    if (r.removedAt) return { ok: true };
    await d.update(s.orgProviderExclusions).set({ removedAt: new Date(), removedByUserId: a.user.id }).where(eq(s.orgProviderExclusions.id, r.id));
    await audit(d, { actorUserId: a.user.id, actorRole: "buyer", action: "provider_exclusion.remove", entityType: "organization", entityId: r.orgId, after: { providerProfileId: r.providerProfileId } });
    return { ok: true };
  }),
});
