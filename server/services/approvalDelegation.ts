/**
 * Approval stand-ins: while an approver is away, a colleague in the same company decides their approval steps.
 * - The stand-in must already be allowed to approve in that company (owner, manager or approver role).
 * - A person sets their own stand-in; owners and managers (approval-policy managers) can set one for anyone.
 * - Decisions record both people (approval_decisions.onBehalfOfUserId), and the audit log says so.
 * - Self-approval rules still apply: a stand-in cannot approve their own request when the policy forbids it.
 */
import { and, desc, eq, gt, inArray, isNull, lte } from "drizzle-orm";
import { z } from "zod";
import * as s from "../../drizzle/schema";
import { orgCan } from "../domain/permissions";
import type { OrgRole } from "../domain/constants";
import { router } from "../_core/trpc";
import { actorLabel, actorProcedure, audit, badRequest, db, forbidden, newId, notFound, notify, type DbOrTx } from "./core";
import { isStepApproverFor } from "./requests";

const MAX_DAYS = 90;

/** Delegations in force now (or at `at`) for one company. */
export async function activeDelegations(tx: DbOrTx, orgId: string, at = new Date()) {
  return tx.select().from(s.approvalDelegations).where(and(
    eq(s.approvalDelegations.orgId, orgId), isNull(s.approvalDelegations.cancelledAt),
    lte(s.approvalDelegations.startsAt, at), gt(s.approvalDelegations.endsAt, at),
  ));
}

async function activeRoles(tx: DbOrTx, orgId: string, userIds: number[]) {
  if (!userIds.length) return new Map<number, string>();
  const rows = await tx.select({ u: s.organizationMembers.userId, role: s.organizationMembers.orgRole }).from(s.organizationMembers)
    .where(and(eq(s.organizationMembers.orgId, orgId), inArray(s.organizationMembers.userId, userIds), eq(s.organizationMembers.status, "active")));
  return new Map(rows.filter((r) => r.u !== null).map((r) => [r.u as number, r.role as string]));
}

/**
 * Who this member decides the current step as: themselves (null), or the away approver they stand in for.
 * Returns false when neither applies.
 */
export async function decidesAs(tx: DbOrTx, opts: { orgId: string; steps: unknown; currentStep: number; userId: number; role: string }): Promise<number | null | false> {
  if (isStepApproverFor(opts.steps, opts.currentStep, opts.userId, opts.role)) return null;
  if (!orgCan(opts.role as OrgRole, "request.approve")) return false;
  const mine = (await activeDelegations(tx, opts.orgId)).filter((d) => d.toUserId === opts.userId);
  if (!mine.length) return false;
  const roles = await activeRoles(tx, opts.orgId, mine.map((d) => d.fromUserId));
  for (const d of mine) {
    const role = roles.get(d.fromUserId);
    if (role && isStepApproverFor(opts.steps, opts.currentStep, d.fromUserId, role)) return d.fromUserId;
  }
  return false;
}

/** Approvers to notify, with the stand-ins of those who are away added. */
export async function withStandIns(tx: DbOrTx, orgId: string, userIds: number[]): Promise<number[]> {
  const away = (await activeDelegations(tx, orgId)).filter((d) => userIds.includes(d.fromUserId));
  return [...new Set([...userIds, ...away.map((d) => d.toUserId)])];
}

const orgInput = z.string().max(26);

export const delegationRouter = router({
  /** The company's stand-ins: current and coming, plus the last ended ones. */
  list: actorProcedure.input(z.object({ orgId: orgInput })).query(async ({ ctx, input }) => {
    const m = ctx.actor.memberships.find((x) => x.orgId === input.orgId);
    if (!m) throw forbidden("Not a member of this organization");
    const d = db();
    const rows = await d.select().from(s.approvalDelegations).where(eq(s.approvalDelegations.orgId, input.orgId)).orderBy(desc(s.approvalDelegations.startsAt)).limit(50);
    const ids = [...new Set(rows.flatMap((r) => [r.fromUserId, r.toUserId]))];
    const names = ids.length ? await d.select({ id: s.users.id, name: s.users.name }).from(s.users).where(inArray(s.users.id, ids)) : [];
    const name = (id: number) => names.find((n) => n.id === id)?.name ?? null;
    const now = Date.now();
    return rows.map((r) => ({
      ...r, fromName: name(r.fromUserId), toName: name(r.toUserId),
      state: r.cancelledAt ? "cancelled" as const : r.endsAt.getTime() <= now ? "ended" as const : r.startsAt.getTime() > now ? "scheduled" as const : "active" as const,
      canCancel: !r.cancelledAt && r.endsAt.getTime() > now && (r.fromUserId === ctx.actor.user.id || r.createdByUserId === ctx.actor.user.id || orgCan(m.role as OrgRole, "org.approvalPolicies.manage")),
    }));
  }),

  set: actorProcedure.input(z.object({
    orgId: orgInput, fromUserId: z.number().int().positive().optional(), toUserId: z.number().int().positive(),
    startsAt: z.coerce.date(), endsAt: z.coerce.date(), reason: z.string().trim().max(300).optional(),
  })).mutation(async ({ ctx, input }) => {
    const a = ctx.actor;
    const me = a.memberships.find((x) => x.orgId === input.orgId && x.org.type === "buyer_company");
    if (!me) throw forbidden("Not a member of this organization");
    const fromUserId = input.fromUserId ?? a.user.id;
    if (fromUserId !== a.user.id && !orgCan(me.role as OrgRole, "org.approvalPolicies.manage")) throw forbidden("Only owners and managers can set a stand-in for someone else");
    if (fromUserId === input.toUserId) throw badRequest("Choose someone else as the stand-in");
    const now = Date.now();
    // whole seconds, never in the future when "from today" was chosen (the database rounds fractions of a second up)
    const starts = new Date(Math.floor(Math.min(Math.max(input.startsAt.getTime(), now - 60_000), input.startsAt.getTime() <= now ? now - 1000 : Infinity) / 1000) * 1000);
    if (input.endsAt.getTime() <= starts.getTime()) throw badRequest("The end must come after the start");
    if (input.endsAt.getTime() - now > MAX_DAYS * 86_400_000 || starts.getTime() - now > MAX_DAYS * 86_400_000) throw badRequest("Choose dates within the next 90 days");
    const d = db();
    const roles = await activeRoles(d, input.orgId, [fromUserId, input.toUserId]);
    if (!roles.has(fromUserId) || !roles.has(input.toUserId)) throw notFound("Member");
    if (!orgCan(roles.get(fromUserId) as OrgRole, "request.approve")) throw badRequest("This member does not approve requests, so needs no stand-in");
    if (!orgCan(roles.get(input.toUserId) as OrgRole, "request.approve")) throw badRequest("The stand-in must be able to approve requests (owner, manager or approver)");
    // one stand-in at a time for the same person; a stand-in cannot pass it on while away themselves
    const open = await d.select().from(s.approvalDelegations).where(and(eq(s.approvalDelegations.orgId, input.orgId), isNull(s.approvalDelegations.cancelledAt), gt(s.approvalDelegations.endsAt, starts)));
    if (open.some((r) => r.fromUserId === fromUserId && r.startsAt < input.endsAt)) throw badRequest("A stand-in is already set for these dates");
    if (open.some((r) => r.fromUserId === input.toUserId && r.startsAt < input.endsAt)) throw badRequest("The stand-in is away on these dates");
    const id = newId();
    await d.insert(s.approvalDelegations).values({ id, orgId: input.orgId, fromUserId, toUserId: input.toUserId, startsAt: starts, endsAt: input.endsAt, reason: input.reason || null, createdByUserId: a.user.id });
    await audit(d, { actorUserId: a.user.id, actorRole: actorLabel(a), action: "approval.delegation.set", entityType: "approval_delegation", entityId: id, after: { fromUserId, toUserId: input.toUserId, startsAt: starts, endsAt: input.endsAt } });
    const from = (await d.select({ name: s.users.name }).from(s.users).where(eq(s.users.id, fromUserId)).limit(1))[0]?.name ?? "—";
    const until = input.endsAt.toISOString().slice(0, 10);
    await notify(d, [input.toUserId], {
      type: "approval.delegated", titleAr: "صرت بديلاً في الموافقات", titleEn: "You are a stand-in approver",
      bodyAr: `تقرّر موافقات ${from} حتى ${until}.`, bodyEn: `You decide ${from}'s approvals until ${until}.`,
      link: `/company/approvals?org=${encodeURIComponent(input.orgId)}`, dedupeKey: `delegated:${id}`,
    });
    return { id, startsAt: starts, endsAt: input.endsAt };
  }),

  cancel: actorProcedure.input(z.object({ id: z.string().max(26) })).mutation(async ({ ctx, input }) => {
    const a = ctx.actor;
    const d = db();
    const r = (await d.select().from(s.approvalDelegations).where(eq(s.approvalDelegations.id, input.id)).limit(1))[0];
    const me = r && a.memberships.find((x) => x.orgId === r.orgId);
    if (!r || !me) throw notFound("Stand-in");
    if (r.fromUserId !== a.user.id && r.createdByUserId !== a.user.id && !orgCan(me.role as OrgRole, "org.approvalPolicies.manage")) throw forbidden("Only the person, whoever set it, or a manager can end this");
    if (r.cancelledAt || r.endsAt.getTime() <= Date.now()) return { ok: true };
    await d.update(s.approvalDelegations).set({ cancelledAt: new Date() }).where(eq(s.approvalDelegations.id, r.id));
    await audit(d, { actorUserId: a.user.id, actorRole: actorLabel(a), action: "approval.delegation.end", entityType: "approval_delegation", entityId: r.id });
    return { ok: true };
  }),
});
