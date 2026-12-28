/**
 * The person in charge of a project on each side. A company (the buyer's, or the provider's / merchant's company)
 * puts one of its team members in charge: that member then gets the project's notifications alongside the party
 * account, and can filter the follow-up board to "my projects". Each side sees only its own person in charge.
 * People without a company are their own person in charge, so there is nothing to assign.
 */
import { and, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import * as s from "../../drizzle/schema";
import { router } from "../_core/trpc";
import { actorProcedure, audit, badRequest, db, notFound, notify, orgMembership, type Actor, type DbOrTx } from "./core";

type P = typeof s.projects.$inferSelect;
export type Side = "buyer" | "provider";

/** Roles that may put someone in charge; and roles that may be put in charge (a read-only member cannot act). */
const ASSIGNERS = ["owner", "manager", "project_manager"];
const NOT_ASSIGNABLE = ["reader"];

/** Recipients of a project notification for one side: the party account and the person in charge. */
export function withOwner(p: Pick<P, "buyerUserId" | "providerUserId" | "buyerOwnerUserId" | "providerOwnerUserId">, side: Side): number[] {
  const ids = side === "buyer" ? [p.buyerUserId, p.buyerOwnerUserId] : [p.providerUserId, p.providerOwnerUserId];
  return [...new Set(ids.filter((x): x is number => typeof x === "number" && x > 0))];
}

/** The caller's side of the project through a company membership (null when the caller is not in either company). */
function companySide(a: Actor, p: P): { side: Side; orgId: string; role: string } | null {
  const b = orgMembership(a, p.buyerOrgId);
  if (b) return { side: "buyer", orgId: b.orgId, role: b.role };
  const v = orgMembership(a, p.providerOrgId);
  if (v) return { side: "provider", orgId: v.orgId, role: v.role };
  return null;
}

async function activeMembers(d: DbOrTx, orgId: string) {
  return d.select({ userId: s.organizationMembers.userId, role: s.organizationMembers.orgRole, name: s.users.name })
    .from(s.organizationMembers).innerJoin(s.users, eq(s.users.id, s.organizationMembers.userId))
    .where(and(eq(s.organizationMembers.orgId, orgId), eq(s.organizationMembers.status, "active")));
}

/** What the project page shows about the caller's own side: who is in charge and whether the caller may change it. */
export async function ownerView(d: DbOrTx, a: Actor, p: P) {
  const cs = companySide(a, p);
  if (!cs) return { company: false, owner: null, canAssign: false };
  const ownerId = cs.side === "buyer" ? p.buyerOwnerUserId : p.providerOwnerUserId;
  const u = ownerId ? (await d.select({ id: s.users.id, name: s.users.name }).from(s.users).where(eq(s.users.id, ownerId)).limit(1))[0] : null;
  return { company: true, owner: u ? { userId: u.id, name: u.name, isMe: u.id === a.user.id } : null, canAssign: ASSIGNERS.includes(cs.role) };
}

/** Names of the people in charge, for lists (each project's own side only). */
export async function ownerNames(d: DbOrTx, ids: number[]) {
  const uniq = [...new Set(ids.filter((x) => x > 0))];
  if (!uniq.length) return new Map<number, string | null>();
  const rows = await d.select({ id: s.users.id, name: s.users.name }).from(s.users).where(inArray(s.users.id, uniq));
  return new Map(rows.map((r) => [r.id, r.name]));
}

async function loadFor(d: DbOrTx, a: Actor, projectId: string) {
  const p = (await d.select().from(s.projects).where(eq(s.projects.id, projectId)).limit(1))[0];
  if (!p) throw notFound("Project");
  const cs = companySide(a, p);
  if (!cs) throw notFound("Project");
  return { p, cs };
}

export const projectOwnerRouter = router({
  /** Team members who can be put in charge of this project on the caller's side. */
  options: actorProcedure.input(z.object({ projectId: z.string().max(26) })).query(async ({ ctx, input }) => {
    const d = db();
    const { cs } = await loadFor(d, ctx.actor, input.projectId);
    if (!ASSIGNERS.includes(cs.role)) throw badRequest("Only the owner, a manager or a project manager can put someone in charge");
    const ms = await activeMembers(d, cs.orgId);
    return { items: ms.filter((m) => !NOT_ASSIGNABLE.includes(m.role)).map((m) => ({ userId: m.userId, name: m.name, role: m.role })) };
  }),

  /** Put a team member in charge (or clear it). The new person in charge is told. */
  set: actorProcedure.input(z.object({ projectId: z.string().max(26), userId: z.number().int().positive().nullable() })).mutation(async ({ ctx, input }) => {
    const a = ctx.actor;
    const d = db();
    return d.transaction(async (tx) => {
      const { p, cs } = await loadFor(tx, a, input.projectId);
      if (!ASSIGNERS.includes(cs.role)) throw badRequest("Only the owner, a manager or a project manager can put someone in charge");
      if (input.userId !== null) {
        const m = (await activeMembers(tx, cs.orgId)).find((x) => x.userId === input.userId);
        if (!m || NOT_ASSIGNABLE.includes(m.role)) throw badRequest("Choose an active member of your company");
      }
      const col = cs.side === "buyer" ? { buyerOwnerUserId: input.userId } : { providerOwnerUserId: input.userId };
      const before = cs.side === "buyer" ? p.buyerOwnerUserId : p.providerOwnerUserId;
      if (before === input.userId) return { ok: true, changed: false };
      await tx.update(s.projects).set(col).where(eq(s.projects.id, p.id));
      if (input.userId && input.userId !== a.user.id) {
        const org = (await tx.select({ type: s.organizations.type }).from(s.organizations).where(eq(s.organizations.id, cs.orgId)).limit(1))[0];
        const base = cs.side === "buyer" ? "/company" : org?.type === "supplier" ? "/supplier" : "/provider";
        await notify(tx, [input.userId], {
          type: "project.owner_assigned", titleAr: "أصبحت مسؤولاً عن مشروع", titleEn: "You are in charge of a project",
          bodyAr: `كُلّفت بمتابعة المشروع ${p.projectNo}. ستصلك إشعاراته.`, bodyEn: `You were put in charge of ${p.projectNo}. You will get its notifications.`,
          link: `${base}/projects/${p.id}`,
        });
      }
      await audit(tx, { actorUserId: a.user.id, actorRole: cs.side, action: "project.set_owner", entityType: "project", entityId: p.id, before: { side: cs.side, userId: before }, after: { side: cs.side, userId: input.userId } });
      return { ok: true, changed: true };
    });
  }),
});
