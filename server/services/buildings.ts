/**
 * «حارتي» building account (item 4 of the owner's «حارتي» list).
 *
 * The owners' committee or the building manager creates the building and invites residents with a link. The manager
 * shares any of their own requests with the building (water tanks, lifts, façade cleaning, or a group request each
 * apartment joins with its own units). Residents see the building's requests, their status, how many offers came and,
 * after award, the chosen provider; they join group requests through the usual group link and write notes and questions
 * under each request. The request itself stays the manager's ordinary request: nothing changes for providers.
 *
 * Residents see each other only as first names next to their notes, never a unit or contact; only the manager sees the
 * list of residents and the unit label each one gave.
 */
import { randomBytes } from "node:crypto";
import { and, asc, desc, eq, inArray, isNull, ne, sql } from "drizzle-orm";
import { z } from "zod";
import * as s from "../../drizzle/schema";
import { router } from "../_core/trpc";
import { actorProcedure, actorLabel, audit, badRequest, db, forbidden, newId, notFound, notify, rateLimit, type DbOrTx } from "./core";
import { UAE_EMIRATES } from "../domain/constants";
import { groupJoinable } from "./groupRequests";

const MAX_BUILDINGS_PER_PERSON = 5;
const MAX_MEMBERS = 500;
const newCode = () => randomBytes(8).toString("base64url").replace(/[-_]/g, "").slice(0, 8).toUpperCase().padEnd(8, "X");
const firstName = (n: string | null | undefined) => (n ?? "").trim().split(/\s+/)[0] || null;

type Building = typeof s.buildings.$inferSelect;

async function membership(d: DbOrTx, buildingId: string, userId: number) {
  return (await d.select().from(s.buildingMembers).where(and(eq(s.buildingMembers.buildingId, buildingId), eq(s.buildingMembers.userId, userId), eq(s.buildingMembers.status, "active"))).limit(1))[0] ?? null;
}

/** The building, if I am an active member of it (any role). */
async function memberBuilding(d: DbOrTx, buildingId: string, userId: number) {
  const b = (await d.select().from(s.buildings).where(eq(s.buildings.id, buildingId)).limit(1))[0];
  const m = b ? await membership(d, b.id, userId) : null;
  if (!b || !m || b.status !== "active") throw notFound("Building");
  return { b, m };
}

async function managedBuilding(d: DbOrTx, buildingId: string, userId: number) {
  const r = await memberBuilding(d, buildingId, userId);
  if (r.m.role !== "manager") throw forbidden("Only the building manager can do this");
  return r;
}

async function activeCount(d: DbOrTx, buildingId: string) {
  return Number((await d.select({ n: sql<number>`count(*)` }).from(s.buildingMembers).where(and(eq(s.buildingMembers.buildingId, buildingId), eq(s.buildingMembers.status, "active"))))[0]?.n ?? 0);
}

async function myActiveBuildings(d: DbOrTx, userId: number) {
  return d.select({ id: s.buildingMembers.buildingId }).from(s.buildingMembers).where(and(eq(s.buildingMembers.userId, userId), eq(s.buildingMembers.status, "active")));
}

const summary = (b: Building, role: string, members: number) => ({
  id: b.id, name: b.name, emirateCode: b.emirateCode, area: b.area, communityName: b.communityName, role, members,
  code: role === "manager" ? b.code : null,
});

const buildingInput = z.object({
  name: z.string().trim().min(3).max(160),
  emirateCode: z.string().max(8),
  area: z.string().trim().max(200).optional(),
  community: z.string().trim().max(120).optional(),
  unitLabel: z.string().trim().max(60).optional(),
});

export const buildingRouter = router({
  /** My buildings (as manager or resident). */
  mine: actorProcedure.query(async ({ ctx }) => {
    const d = db();
    const ms = await d.select().from(s.buildingMembers).where(and(eq(s.buildingMembers.userId, ctx.actor.user.id), eq(s.buildingMembers.status, "active")));
    if (!ms.length) return [];
    const bs = await d.select().from(s.buildings).where(and(inArray(s.buildings.id, ms.map((m) => m.buildingId)), eq(s.buildings.status, "active")));
    const counts = await d.select({ b: s.buildingMembers.buildingId, n: sql<number>`count(*)` }).from(s.buildingMembers).where(and(inArray(s.buildingMembers.buildingId, bs.map((b) => b.id).concat(["-"])), eq(s.buildingMembers.status, "active"))).groupBy(s.buildingMembers.buildingId);
    return bs.map((b) => summary(b, ms.find((m) => m.buildingId === b.id)!.role, Number(counts.find((c) => c.b === b.id)?.n ?? 0)))
      .sort((x, y) => (x.role === y.role ? x.name.localeCompare(y.name) : x.role === "manager" ? -1 : 1));
  }),

  /** Create a building: I become its manager. */
  create: actorProcedure.input(buildingInput).mutation(async ({ ctx, input }) => {
    const a = ctx.actor;
    rateLimit(`building-create:${a.user.id}`, 10, 86_400_000);
    if (!UAE_EMIRATES.some((e) => e.code === input.emirateCode)) throw badRequest("Choose the building's emirate");
    return db().transaction(async (tx) => {
      if ((await myActiveBuildings(tx, a.user.id)).length >= MAX_BUILDINGS_PER_PERSON) throw badRequest(`You can be in up to ${MAX_BUILDINGS_PER_PERSON} buildings`);
      const id = newId();
      await tx.insert(s.buildings).values({ id, code: newCode(), name: input.name, emirateCode: input.emirateCode, area: input.area || null, communityName: input.community || null, managerUserId: a.user.id });
      await tx.insert(s.buildingMembers).values({ id: newId(), buildingId: id, userId: a.user.id, role: "manager", unitLabel: input.unitLabel || null });
      await audit(tx, { actorUserId: a.user.id, actorRole: actorLabel(a), action: "building.create", entityType: "building", entityId: id, after: { name: input.name, emirateCode: input.emirateCode } });
      return { id };
    });
  }),

  /** Manager: rename or move the building. */
  update: actorProcedure.input(buildingInput.omit({ unitLabel: true }).extend({ id: z.string().max(26) })).mutation(async ({ ctx, input }) => {
    const d = db();
    const { b } = await managedBuilding(d, input.id, ctx.actor.user.id);
    if (!UAE_EMIRATES.some((e) => e.code === input.emirateCode)) throw badRequest("Choose the building's emirate");
    await d.update(s.buildings).set({ name: input.name, emirateCode: input.emirateCode, area: input.area || null, communityName: input.community || null }).where(eq(s.buildings.id, b.id));
    return { ok: true };
  }),

  /** Manager: a new invitation link (the old one stops working). */
  newCode: actorProcedure.input(z.object({ id: z.string().max(26) })).mutation(async ({ ctx, input }) => {
    const d = db();
    const { b } = await managedBuilding(d, input.id, ctx.actor.user.id);
    const code = newCode();
    await d.update(s.buildings).set({ code }).where(eq(s.buildings.id, b.id));
    return { code };
  }),

  /** Anyone signed in: what an invitation link opens (name and place only). */
  byCode: actorProcedure.input(z.object({ code: z.string().trim().min(4).max(16) })).query(async ({ ctx, input }) => {
    rateLimit(`building-code:${ctx.actor.user.id}`, 60, 600_000);
    const d = db();
    const b = (await d.select().from(s.buildings).where(and(eq(s.buildings.code, input.code.toUpperCase()), eq(s.buildings.status, "active"))).limit(1))[0];
    if (!b) return null;
    const m = await membership(d, b.id, ctx.actor.user.id);
    return { id: b.id, name: b.name, emirateCode: b.emirateCode, area: b.area, communityName: b.communityName, members: await activeCount(d, b.id), joined: Boolean(m) };
  }),

  /** Join a building with its invitation link. */
  join: actorProcedure.input(z.object({ code: z.string().trim().min(4).max(16), unitLabel: z.string().trim().max(60).optional() })).mutation(async ({ ctx, input }) => {
    const a = ctx.actor;
    rateLimit(`building-join:${a.user.id}`, 20, 3600_000);
    return db().transaction(async (tx) => {
      const b = (await tx.select().from(s.buildings).where(and(eq(s.buildings.code, input.code.toUpperCase()), eq(s.buildings.status, "active"))).for("update"))[0];
      if (!b) throw notFound("Building");
      const prior = (await tx.select().from(s.buildingMembers).where(and(eq(s.buildingMembers.buildingId, b.id), eq(s.buildingMembers.userId, a.user.id))).limit(1))[0];
      if (prior?.status === "active") return { id: b.id, already: true };
      if (prior?.status === "removed") throw badRequest("The building manager removed you from this building");
      if ((await myActiveBuildings(tx, a.user.id)).length >= MAX_BUILDINGS_PER_PERSON) throw badRequest(`You can be in up to ${MAX_BUILDINGS_PER_PERSON} buildings`);
      if ((await activeCount(tx, b.id)) >= MAX_MEMBERS) throw badRequest("This building is full");
      if (prior) await tx.update(s.buildingMembers).set({ status: "active", role: "resident", unitLabel: input.unitLabel || null }).where(eq(s.buildingMembers.id, prior.id));
      else await tx.insert(s.buildingMembers).values({ id: newId(), buildingId: b.id, userId: a.user.id, role: "resident", unitLabel: input.unitLabel || null });
      await notify(tx, [b.managerUserId], { type: "building.joined", titleAr: "انضم ساكن إلى بنايتك", titleEn: "A resident joined your building", bodyAr: `${firstName(a.user.name) ?? "ساكن"} انضم إلى ${b.name.slice(0, 80)}${input.unitLabel ? ` (${input.unitLabel})` : ""}.`, bodyEn: `${firstName(a.user.name) ?? "A resident"} joined ${b.name.slice(0, 80)}${input.unitLabel ? ` (${input.unitLabel})` : ""}.`, link: "/app/neighbourhood?tab=building", scope: "buyer" });
      await audit(tx, { actorUserId: a.user.id, actorRole: actorLabel(a), action: "building.join", entityType: "building", entityId: b.id });
      return { id: b.id, already: false };
    });
  }),

  /** Leave a building (a manager hands it over first, unless they are the last member). */
  leave: actorProcedure.input(z.object({ id: z.string().max(26) })).mutation(async ({ ctx, input }) => {
    const a = ctx.actor;
    return db().transaction(async (tx) => {
      const { b, m } = await memberBuilding(tx, input.id, a.user.id);
      if (m.role === "manager") {
        if ((await activeCount(tx, b.id)) > 1) throw badRequest("Hand the building over to another resident before you leave");
        await tx.update(s.buildings).set({ status: "closed" }).where(eq(s.buildings.id, b.id));
      }
      await tx.update(s.buildingMembers).set({ status: "left" }).where(eq(s.buildingMembers.id, m.id));
      await audit(tx, { actorUserId: a.user.id, actorRole: actorLabel(a), action: "building.leave", entityType: "building", entityId: b.id });
      return { ok: true };
    });
  }),

  /** Manager: the residents and the unit each one gave. */
  members: actorProcedure.input(z.object({ id: z.string().max(26) })).query(async ({ ctx, input }) => {
    const d = db();
    const { b } = await managedBuilding(d, input.id, ctx.actor.user.id);
    const rows = await d.select({ id: s.buildingMembers.id, userId: s.buildingMembers.userId, role: s.buildingMembers.role, unitLabel: s.buildingMembers.unitLabel, joinedAt: s.buildingMembers.createdAt, name: s.users.name })
      .from(s.buildingMembers).innerJoin(s.users, eq(s.users.id, s.buildingMembers.userId))
      .where(and(eq(s.buildingMembers.buildingId, b.id), eq(s.buildingMembers.status, "active"))).orderBy(asc(s.buildingMembers.createdAt));
    return rows.map((r) => ({ id: r.id, name: r.name, role: r.role, unitLabel: r.unitLabel, joinedAt: r.joinedAt, me: r.userId === ctx.actor.user.id }));
  }),

  /** Manager: remove a resident (they cannot rejoin with the link). */
  removeMember: actorProcedure.input(z.object({ id: z.string().max(26), memberId: z.string().max(26) })).mutation(async ({ ctx, input }) => {
    const a = ctx.actor;
    const d = db();
    const { b } = await managedBuilding(d, input.id, a.user.id);
    const m = (await d.select().from(s.buildingMembers).where(and(eq(s.buildingMembers.id, input.memberId), eq(s.buildingMembers.buildingId, b.id))).limit(1))[0];
    if (!m || m.status !== "active") throw notFound("Resident");
    if (m.role === "manager") throw badRequest("Hand the building over to another resident before you leave");
    await d.update(s.buildingMembers).set({ status: "removed" }).where(eq(s.buildingMembers.id, m.id));
    await audit(d, { actorUserId: a.user.id, actorRole: actorLabel(a), action: "building.removeMember", entityType: "building", entityId: b.id, after: { memberId: m.id } });
    return { ok: true };
  }),

  /** Manager: hand the building over to a resident (I stay a resident). */
  handOver: actorProcedure.input(z.object({ id: z.string().max(26), memberId: z.string().max(26) })).mutation(async ({ ctx, input }) => {
    const a = ctx.actor;
    return db().transaction(async (tx) => {
      const { b, m: me } = await managedBuilding(tx, input.id, a.user.id);
      const to = (await tx.select().from(s.buildingMembers).where(and(eq(s.buildingMembers.id, input.memberId), eq(s.buildingMembers.buildingId, b.id), eq(s.buildingMembers.status, "active"))).limit(1))[0];
      if (!to || to.id === me.id) throw notFound("Resident");
      await tx.update(s.buildingMembers).set({ role: "resident" }).where(eq(s.buildingMembers.id, me.id));
      await tx.update(s.buildingMembers).set({ role: "manager" }).where(eq(s.buildingMembers.id, to.id));
      await tx.update(s.buildings).set({ managerUserId: to.userId }).where(eq(s.buildings.id, b.id));
      await notify(tx, [to.userId], { type: "building.manager", titleAr: "أصبحت مدير البناية", titleEn: "You are now the building manager", bodyAr: b.name.slice(0, 120), bodyEn: b.name.slice(0, 120), link: "/app/neighbourhood?tab=building", scope: "buyer" });
      await audit(tx, { actorUserId: a.user.id, actorRole: actorLabel(a), action: "building.handOver", entityType: "building", entityId: b.id, after: { to: to.userId } });
      return { ok: true };
    });
  }),

  /** Manager: my own personal requests that can be shared with the building (open and not shared elsewhere). */
  shareable: actorProcedure.input(z.object({ id: z.string().max(26) })).query(async ({ ctx, input }) => {
    const d = db();
    await managedBuilding(d, input.id, ctx.actor.user.id);
    return d.select({ id: s.serviceRequests.id, requestNo: s.serviceRequests.requestNo, title: s.serviceRequests.title, status: s.serviceRequests.status })
      .from(s.serviceRequests)
      .where(and(eq(s.serviceRequests.buyerUserId, ctx.actor.user.id), isNull(s.serviceRequests.buyerOrgId), isNull(s.serviceRequests.buildingId), inArray(s.serviceRequests.status, ["draft", "pending_approval", "published", "closed", "awarded", "in_progress"])))
      .orderBy(desc(s.serviceRequests.createdAt)).limit(50);
  }),

  /** Manager: share one of my requests with the building (residents are told), or stop sharing it. */
  share: actorProcedure.input(z.object({ id: z.string().max(26), requestId: z.string().max(26), shared: z.boolean() })).mutation(async ({ ctx, input }) => {
    const a = ctx.actor;
    return db().transaction(async (tx) => {
      const { b } = await managedBuilding(tx, input.id, a.user.id);
      const r = (await tx.select().from(s.serviceRequests).where(eq(s.serviceRequests.id, input.requestId)).for("update"))[0];
      if (!r || r.buyerUserId !== a.user.id) throw notFound("Request");
      if (r.buyerOrgId) throw badRequest("Only a personal request can be shared with a building");
      if (!input.shared) {
        if (r.buildingId === b.id) await tx.update(s.serviceRequests).set({ buildingId: null }).where(eq(s.serviceRequests.id, r.id));
        return { ok: true };
      }
      if (r.buildingId && r.buildingId !== b.id) throw badRequest("This request is already shared with another building");
      if (r.buildingId === b.id) return { ok: true };
      await tx.update(s.serviceRequests).set({ buildingId: b.id }).where(eq(s.serviceRequests.id, r.id));
      const residents = await tx.select({ u: s.buildingMembers.userId }).from(s.buildingMembers).where(and(eq(s.buildingMembers.buildingId, b.id), eq(s.buildingMembers.status, "active"), ne(s.buildingMembers.userId, a.user.id)));
      await notify(tx, residents.map((x) => x.u), { type: "building.request", titleAr: `طلب جديد لبنايتك: ${b.name.slice(0, 60)}`, titleEn: `A new request for your building: ${b.name.slice(0, 60)}`, bodyAr: r.title.slice(0, 140), bodyEn: r.title.slice(0, 140), link: "/app/neighbourhood?tab=building", scope: "buyer", dedupeKey: `building-req:${b.id}:${r.id}` });
      await audit(tx, { actorUserId: a.user.id, actorRole: actorLabel(a), action: "building.share", entityType: "building", entityId: b.id, requestId: r.id, after: { notified: residents.length } });
      return { ok: true };
    });
  }),

  /** Members: the building's requests — status, offers, the chosen provider after award, and the group link if open. */
  requests: actorProcedure.input(z.object({ id: z.string().max(26) })).query(async ({ ctx, input }) => {
    const d = db();
    const { b } = await memberBuilding(d, input.id, ctx.actor.user.id);
    const rows = await d.select().from(s.serviceRequests).where(eq(s.serviceRequests.buildingId, b.id)).orderBy(desc(s.serviceRequests.createdAt)).limit(100);
    if (!rows.length) return [];
    const ids = rows.map((r) => r.id);
    const [offers, projects, cats, notes, members] = await Promise.all([
      d.select({ r: s.quotations.requestId, n: sql<number>`count(*)` }).from(s.quotations).where(and(inArray(s.quotations.requestId, ids), inArray(s.quotations.status, ["submitted", "revised", "shortlisted", "accepted", "rejected"]))).groupBy(s.quotations.requestId),
      d.select({ r: s.projects.requestId, status: s.projects.status, providerUserId: s.projects.providerUserId, buyerUserId: s.projects.buyerUserId }).from(s.projects).where(inArray(s.projects.requestId, ids)),
      d.select({ id: s.categories.id, nameAr: s.categories.nameAr, nameEn: s.categories.nameEn }).from(s.categories).where(inArray(s.categories.id, [...new Set(rows.map((r) => r.categoryId).filter((x): x is string => Boolean(x)))].concat(["-"]))),
      d.select({ r: s.buildingRequestNotes.requestId, n: sql<number>`count(*)` }).from(s.buildingRequestNotes).where(and(eq(s.buildingRequestNotes.buildingId, b.id), inArray(s.buildingRequestNotes.requestId, ids))).groupBy(s.buildingRequestNotes.requestId),
      d.select({ r: s.requestGroupMembers.requestId, userId: s.requestGroupMembers.userId }).from(s.requestGroupMembers).where(and(inArray(s.requestGroupMembers.requestId, ids), eq(s.requestGroupMembers.status, "joined"))),
    ]);
    const provIds = [...new Set(projects.map((p) => p.providerUserId))];
    const provs = provIds.length ? await d.select({ userId: s.providerProfiles.userId, id: s.providerProfiles.id, name: s.providerProfiles.displayName }).from(s.providerProfiles).where(inArray(s.providerProfiles.userId, provIds)) : [];
    const now = new Date();
    return rows.map((r) => {
      const ps = projects.filter((p) => p.r === r.id);
      // the manager's own project (the building's work) or, for a group request, any member's: same provider
      const prj = ps.find((p) => p.buyerUserId === r.buyerUserId) ?? ps[0] ?? null;
      const prov = prj ? provs.find((p) => p.userId === prj.providerUserId) ?? null : null;
      return {
        id: r.id, requestNo: r.requestNo, title: r.title, status: r.status, category: cats.find((c) => c.id === r.categoryId) ?? null,
        quotesDeadline: r.quotesDeadline, offers: Number(offers.find((o) => o.r === r.id)?.n ?? 0),
        provider: prov ? { id: prov.id, name: prov.name } : null, projectStatus: prj?.status ?? null,
        groupCode: r.groupCode && groupJoinable(r, now) ? r.groupCode : null, groupMembers: members.filter((m) => m.r === r.id).length,
        joined: members.some((m) => m.r === r.id && m.userId === ctx.actor.user.id),
        notes: Number(notes.find((n) => n.r === r.id)?.n ?? 0), mine: r.buyerUserId === ctx.actor.user.id,
      };
    });
  }),

  /** Members: the notes under one of the building's requests (first names only, the manager marked). */
  notes: actorProcedure.input(z.object({ id: z.string().max(26), requestId: z.string().max(26) })).query(async ({ ctx, input }) => {
    const d = db();
    const { b } = await memberBuilding(d, input.id, ctx.actor.user.id);
    const rows = await d.select({ id: s.buildingRequestNotes.id, userId: s.buildingRequestNotes.userId, body: s.buildingRequestNotes.body, at: s.buildingRequestNotes.createdAt, name: s.users.name })
      .from(s.buildingRequestNotes).innerJoin(s.users, eq(s.users.id, s.buildingRequestNotes.userId))
      .where(and(eq(s.buildingRequestNotes.buildingId, b.id), eq(s.buildingRequestNotes.requestId, input.requestId))).orderBy(asc(s.buildingRequestNotes.createdAt)).limit(200);
    return rows.map((n) => ({ id: n.id, body: n.body, at: n.at, name: firstName(n.name), manager: n.userId === b.managerUserId, me: n.userId === ctx.actor.user.id }));
  }),

  /** Members: write a note or question under one of the building's requests; the manager (or, for the manager's note, the residents) are told. */
  addNote: actorProcedure.input(z.object({ id: z.string().max(26), requestId: z.string().max(26), body: z.string().trim().min(2).max(1000) })).mutation(async ({ ctx, input }) => {
    const a = ctx.actor;
    rateLimit(`building-note:${a.user.id}`, 30, 600_000);
    return db().transaction(async (tx) => {
      const { b } = await memberBuilding(tx, input.id, a.user.id);
      const r = (await tx.select({ id: s.serviceRequests.id, title: s.serviceRequests.title, buildingId: s.serviceRequests.buildingId }).from(s.serviceRequests).where(eq(s.serviceRequests.id, input.requestId)).limit(1))[0];
      if (!r || r.buildingId !== b.id) throw notFound("Request");
      const id = newId();
      await tx.insert(s.buildingRequestNotes).values({ id, buildingId: b.id, requestId: r.id, userId: a.user.id, body: input.body });
      const fromManager = a.user.id === b.managerUserId;
      const to = fromManager
        ? (await tx.select({ u: s.buildingMembers.userId }).from(s.buildingMembers).where(and(eq(s.buildingMembers.buildingId, b.id), eq(s.buildingMembers.status, "active"), ne(s.buildingMembers.userId, a.user.id)))).map((x) => x.u)
        : [b.managerUserId];
      await notify(tx, to, { type: "building.note", titleAr: fromManager ? "ملاحظة من مدير البناية" : "ملاحظة جديدة من ساكن", titleEn: fromManager ? "A note from the building manager" : "A new note from a resident", bodyAr: `${r.title.slice(0, 60)}: ${input.body.slice(0, 100)}`, bodyEn: `${r.title.slice(0, 60)}: ${input.body.slice(0, 100)}`, link: "/app/neighbourhood?tab=building", scope: "buyer" });
      return { id };
    });
  }),
});
