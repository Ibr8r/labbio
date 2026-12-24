/**
 * Group requests: neighbours in one building or compound ask for the same service together for a better price.
 *
 * The organizer prepares an ordinary personal request (one line, e.g. «AC cleaning — units») and opens it to
 * neighbours with a join link. While it is a draft, neighbours join with their own number of units and their own
 * (private) address. When the organizer publishes, the line's quantity becomes the total of everyone's units and
 * joining closes; providers price the whole group as one request. At award each member gets their own contract and
 * project for their share (units × the awarded price), pays it themselves and rates the provider themselves.
 * The organizer compares and chooses the offer for the group.
 */
import { randomBytes } from "node:crypto";
import { and, asc, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import * as s from "../../drizzle/schema";
import { router } from "../_core/trpc";
import { actorProcedure, actorLabel, audit, badRequest, db, forbidden, newId, notFound, notify, optionalActorProcedure, rateLimit, type Actor, type DbOrTx } from "./core";
import { D, round2, round4 } from "../domain/money";
import { assertPersonalRunning } from "./accountStatus";

const MAX_MEMBERS = 50;
const MAX_UNITS = 200;
type Req = typeof s.serviceRequests.$inferSelect;
type Addr = { line1: string; notes?: string } | null;

const newCode = () => randomBytes(8).toString("base64url").replace(/[-_]/g, "").slice(0, 8).toUpperCase().padEnd(8, "X");

async function loadRequest(d: DbOrTx, id: string) {
  const r = (await d.select().from(s.serviceRequests).where(eq(s.serviceRequests.id, id)).limit(1))[0];
  if (!r) throw notFound("Request");
  return r;
}

export async function joinedMembers(d: DbOrTx, requestId: string) {
  return d.select().from(s.requestGroupMembers).where(and(eq(s.requestGroupMembers.requestId, requestId), eq(s.requestGroupMembers.status, "joined"))).orderBy(asc(s.requestGroupMembers.joinedAt));
}

/** Neighbours may join (or change their units, or leave) while it is a draft, and after publishing until offers close. */
export function groupJoinable(r: Pick<Req, "groupCode" | "status" | "quotesDeadline">, now = new Date()) {
  return Boolean(r.groupCode) && (r.status === "draft" || (r.status === "published" && r.quotesDeadline > now));
}

/**
 * After publishing, the one line counts everyone's units at every change: providers price per unit and see the
 * current total; the award takes the total at that moment. Providers who already sent an offer hear of the change.
 */
async function syncPublishedUnits(tx: DbOrTx, r: Req) {
  if (r.status !== "published") return;
  const total = (await joinedMembers(tx, r.id)).reduce((acc, m) => acc + m.units, 0);
  await tx.update(s.requestItems).set({ quantity: String(total) }).where(eq(s.requestItems.requestId, r.id));
  const quoted = await tx.selectDistinct({ u: s.quotations.providerUserId }).from(s.quotations).where(and(eq(s.quotations.requestId, r.id), inArray(s.quotations.status, ["submitted", "revised", "shortlisted"])));
  if (quoted.length) await notify(tx, quoted.map((x) => x.u), { type: "group.unitsChanged", titleAr: "تغيّر عدد الوحدات في طلب جماعي", titleEn: "The units of a group request changed", bodyAr: `أصبح العدد ${total} وحدة في «${r.title.slice(0, 80)}». سعرك للوحدة يُطبَّق على العدد النهائي، ويمكنك تعديل عرضك قبل الإغلاق.`, bodyEn: `Now ${total} units in «${r.title.slice(0, 80)}». Your unit price applies to the final number; you may revise your offer before closing.`, link: `/provider/opportunities/${r.id}`, dedupeKey: `group-units:${r.id}:${total}` });
}

/** What a group request must be: a personal RFQ with one line, prepared by its organizer. */
function assertGroupable(r: Req) {
  if (r.buyerOrgId) throw badRequest("A group request is made from a personal account");
  if (r.competitionMode !== "rfq") throw badRequest("A group request takes ordinary offers");
  if (r.sourcingProjectId || r.emergency || r.packageId) throw badRequest("This request cannot be a group request");
  if (!["service", "recurring"].includes(r.requestType)) throw badRequest("Only a service request can be a group request");
}

/**
 * At publish (called by saveInto): at least two neighbours, one line, and its quantity = everyone's units.
 * Returns the items to store.
 */
export async function groupItemsAtPublish<T extends { quantity: string }>(tx: DbOrTx, r: Req, items: T[], allowPartialAward: boolean): Promise<T[]> {
  const members = await joinedMembers(tx, r.id);
  if (!members.length) throw badRequest("Open the group before publishing the request");
  if (items.length !== 1) throw badRequest("A group request has one line (for example «AC cleaning — units»)");
  if (allowPartialAward) throw badRequest("A group request is awarded as a whole");
  const total = members.reduce((acc, m) => acc + m.units, 0);
  return [{ ...items[0], quantity: String(total) }];
}

/**
 * The award split for a group request: one share per joined member (organizer first), each with its own amount
 * (units ÷ total units × award; the last share takes the rounding) and its own lines.
 */
export async function groupShares(tx: DbOrTx, requestId: string, amount: string, items: Array<{ requestItemId?: string | null; description: string; quantity: string; unit: string | null; unitPrice: string; taxRatePct: string; lineNet: string; taxAmount: string; lineTotal: string }>) {
  const r = await loadRequest(tx, requestId);
  const members = await joinedMembers(tx, requestId);
  if (!members.length) return null;
  members.sort((a, b) => (a.userId === r.buyerUserId ? -1 : b.userId === r.buyerUserId ? 1 : a.joinedAt.getTime() - b.joinedAt.getTime()));
  const total = members.reduce((acc, m) => acc + m.units, 0);
  let left = D(amount);
  return members.map((m, i) => {
    const ratio = D(m.units).div(total);
    const share = i === members.length - 1 ? left : D(round2(D(amount).mul(ratio)));
    left = left.minus(share);
    return {
      userId: m.userId, memberId: m.id, units: m.units, amount: round2(share), privateAddress: (m.privateAddress as Addr) ?? null,
      items: items.map((it) => ({ ...it, quantity: round4(D(it.quantity).mul(ratio)), lineNet: round2(D(it.lineNet).mul(ratio)), taxAmount: round2(D(it.taxAmount).mul(ratio)), lineTotal: round2(D(it.lineTotal).mul(ratio)) })),
    };
  });
}

const joinInput = z.object({
  units: z.number().int().min(1).max(MAX_UNITS),
  addressLine: z.string().trim().min(3).max(300),
  notes: z.string().trim().max(300).optional(),
});

function publicGroupView(r: Req, members: Array<{ userId: number; units: number }>, me: number | null, cat: { nameAr: string; nameEn: string } | null, unit: string | null) {
  return {
    requestId: r.id, requestNo: r.requestNo, title: r.title, description: r.description, category: cat,
    emirateCode: r.emirateCode, city: r.city, area: r.area, unit, quotesDeadline: r.quotesDeadline, startDate: r.startDate,
    members: members.length, totalUnits: members.reduce((acc, m) => acc + m.units, 0),
    open: groupJoinable(r),
    status: r.status,
    autoPublishAt: r.status === "draft" && r.groupCode ? r.groupAutoPublishAt : null,
    isOrganizer: me === r.buyerUserId,
    myUnits: members.find((m) => m.userId === me)?.units ?? null,
  };
}

export const groupRequestRouter = router({
  /** Organizer: open my draft to neighbours (one line; my own units count too). Returns the join code. */
  open: actorProcedure.input(z.object({ requestId: z.string().max(26), units: z.number().int().min(1).max(MAX_UNITS), waitHours: z.union([z.literal(24), z.literal(48), z.literal(72)]).optional() })).mutation(async ({ ctx, input }) => {
    const a = ctx.actor;
    const d = db();
    return d.transaction(async (tx) => {
      const r = (await tx.select().from(s.serviceRequests).where(eq(s.serviceRequests.id, input.requestId)).for("update"))[0];
      if (!r || r.buyerUserId !== a.user.id) throw notFound("Request");
      if (r.status !== "draft") throw badRequest("Open the group before publishing the request");
      assertGroupable(r);
      assertPersonalRunning(a);
      const items = await tx.select({ id: s.requestItems.id }).from(s.requestItems).where(eq(s.requestItems.requestId, r.id));
      if (items.length !== 1) throw badRequest("A group request has one line (for example «AC cleaning — units»)");
      let code = r.groupCode;
      if (!code) {
        code = newCode();
        await tx.update(s.serviceRequests).set({ groupCode: code }).where(eq(s.serviceRequests.id, r.id));
      }
      // optional: publish by itself when the wait for neighbours ends (with them, or alone if nobody joined)
      if (input.waitHours) await tx.update(s.serviceRequests).set({ groupAutoPublishAt: new Date(Date.now() + input.waitHours * 3600_000) }).where(eq(s.serviceRequests.id, r.id));
      const mine = (await tx.select().from(s.requestGroupMembers).where(and(eq(s.requestGroupMembers.requestId, r.id), eq(s.requestGroupMembers.userId, a.user.id))).limit(1))[0];
      const vals = { units: input.units, privateAddress: r.privateAddress ?? null, status: "joined" as const, leftAt: null };
      if (mine) await tx.update(s.requestGroupMembers).set(vals).where(eq(s.requestGroupMembers.id, mine.id));
      else await tx.insert(s.requestGroupMembers).values({ id: newId(), requestId: r.id, userId: a.user.id, ...vals });
      await audit(tx, { actorUserId: a.user.id, actorRole: actorLabel(a), action: "group.open", entityType: "service_request", entityId: r.id, requestId: r.id, after: { units: input.units, waitHours: input.waitHours ?? null } });
      return { code };
    });
  }),

  /** Organizer: stop the group while nobody else has joined (the request goes back to an ordinary draft). */
  close: actorProcedure.input(z.object({ requestId: z.string().max(26) })).mutation(async ({ ctx, input }) => {
    const a = ctx.actor;
    const d = db();
    return d.transaction(async (tx) => {
      const r = (await tx.select().from(s.serviceRequests).where(eq(s.serviceRequests.id, input.requestId)).for("update"))[0];
      if (!r || r.buyerUserId !== a.user.id) throw notFound("Request");
      if (r.status !== "draft" || !r.groupCode) throw badRequest("This request is not an open group");
      const others = (await joinedMembers(tx, r.id)).filter((m) => m.userId !== a.user.id);
      if (others.length) throw badRequest("Neighbours already joined: the group cannot be stopped now");
      await tx.update(s.serviceRequests).set({ groupCode: null, groupAutoPublishAt: null }).where(eq(s.serviceRequests.id, r.id));
      await tx.update(s.requestGroupMembers).set({ status: "left", leftAt: new Date() }).where(and(eq(s.requestGroupMembers.requestId, r.id), eq(s.requestGroupMembers.userId, a.user.id)));
      await audit(tx, { actorUserId: a.user.id, actorRole: actorLabel(a), action: "group.close", entityType: "service_request", entityId: r.id, requestId: r.id });
      return { ok: true };
    });
  }),

  /** Organizer: who joined (names and units). Neighbours' addresses stay private. */
  members: actorProcedure.input(z.object({ requestId: z.string().max(26) })).query(async ({ ctx, input }) => {
    const d = db();
    const r = await loadRequest(d, input.requestId);
    if (r.buyerUserId !== ctx.actor.user.id) throw notFound("Request");
    const rows = await joinedMembers(d, r.id);
    const users = rows.length ? await d.select({ id: s.users.id, name: s.users.name }).from(s.users).where(inArray(s.users.id, rows.map((m) => m.userId))) : [];
    return {
      code: r.groupCode, open: groupJoinable(r), status: r.status,
      autoPublishAt: r.status === "draft" && r.groupCode ? r.groupAutoPublishAt : null,
      totalUnits: rows.reduce((acc, m) => acc + m.units, 0),
      members: rows.map((m) => ({ id: m.id, name: users.find((u) => u.id === m.userId)?.name ?? null, units: m.units, note: m.note, joinedAt: m.joinedAt, isOrganizer: m.userId === r.buyerUserId, projectId: m.projectId })),
    };
  }),

  /** Anyone with the link: what the group is about (no names, no addresses). */
  preview: optionalActorProcedure.input(z.object({ code: z.string().trim().min(6).max(16) })).query(async ({ ctx, input }) => {
    rateLimit(`group-preview:${ctx.actor?.user.id ?? "anon"}`, 120, 600_000);
    const d = db();
    const r = (await d.select().from(s.serviceRequests).where(eq(s.serviceRequests.groupCode, input.code.toUpperCase())).limit(1))[0];
    if (!r) return null;
    const [members, cat, item] = await Promise.all([
      joinedMembers(d, r.id),
      r.categoryId ? d.select({ nameAr: s.categories.nameAr, nameEn: s.categories.nameEn }).from(s.categories).where(eq(s.categories.id, r.categoryId)).limit(1) : Promise.resolve([]),
      d.select({ unit: s.requestItems.unit, description: s.requestItems.description }).from(s.requestItems).where(eq(s.requestItems.requestId, r.id)).limit(1),
    ]);
    return publicGroupView(r, members, ctx.actor?.user.id ?? null, cat[0] ?? null, item[0]?.unit ?? item[0]?.description ?? null);
  }),

  /** A neighbour joins (or changes their units) while the organizer has not published yet. */
  join: actorProcedure.input(joinInput.extend({ code: z.string().trim().min(6).max(16) })).mutation(async ({ ctx, input }) => {
    const a = ctx.actor;
    rateLimit(`group-join:${a.user.id}`, 30, 3600_000);
    assertPersonalRunning(a);
    const d = db();
    return d.transaction(async (tx) => {
      const r = (await tx.select().from(s.serviceRequests).where(eq(s.serviceRequests.groupCode, input.code.toUpperCase())).for("update"))[0];
      if (!r) throw notFound("Group");
      if (!groupJoinable(r)) throw badRequest("This group is closed: offers have closed");
      if (r.buyerUserId === a.user.id) throw badRequest("You organize this group: change your units from the request");
      const all = await joinedMembers(tx, r.id);
      const mine = (await tx.select().from(s.requestGroupMembers).where(and(eq(s.requestGroupMembers.requestId, r.id), eq(s.requestGroupMembers.userId, a.user.id))).limit(1))[0];
      if (!mine && all.length >= MAX_MEMBERS) throw badRequest(`A group can have up to ${MAX_MEMBERS} members`);
      const vals = { units: input.units, privateAddress: { line1: input.addressLine } as object, note: input.notes || null, status: "joined" as const, leftAt: null };
      if (mine) await tx.update(s.requestGroupMembers).set(vals).where(eq(s.requestGroupMembers.id, mine.id));
      else await tx.insert(s.requestGroupMembers).values({ id: newId(), requestId: r.id, userId: a.user.id, ...vals });
      if (!mine || mine.status !== "joined") {
        await notify(tx, [r.buyerUserId], { type: "group.joined", titleAr: "انضم جار إلى طلبك الجماعي", titleEn: "A neighbour joined your group request", bodyAr: `${a.user.name ?? "جار"} انضم بـ ${input.units} وحدة إلى ${r.title.slice(0, 80)}.`, bodyEn: `${a.user.name ?? "A neighbour"} joined with ${input.units} units: ${r.title.slice(0, 80)}.`, link: `/app/requests/${r.id}` });
      }
      await syncPublishedUnits(tx, r);
      await audit(tx, { actorUserId: a.user.id, actorRole: actorLabel(a), action: mine?.status === "joined" ? "group.update" : "group.join", entityType: "service_request", entityId: r.id, requestId: r.id, after: { units: input.units } });
      return { requestId: r.id };
    });
  }),

  /** A neighbour leaves before the request is published. */
  leave: actorProcedure.input(z.object({ requestId: z.string().max(26) })).mutation(async ({ ctx, input }) => {
    const a = ctx.actor;
    const d = db();
    return d.transaction(async (tx) => {
      const r = (await tx.select().from(s.serviceRequests).where(eq(s.serviceRequests.id, input.requestId)).for("update"))[0];
      if (!r) throw notFound("Request");
      if (r.buyerUserId === a.user.id) throw forbidden("The organizer stops the group instead");
      if (!groupJoinable(r)) throw badRequest("Offers have closed: you are part of this group until award");
      const mine = (await tx.select().from(s.requestGroupMembers).where(and(eq(s.requestGroupMembers.requestId, r.id), eq(s.requestGroupMembers.userId, a.user.id), eq(s.requestGroupMembers.status, "joined"))).limit(1))[0];
      if (!mine) throw notFound("Group");
      await tx.update(s.requestGroupMembers).set({ status: "left", leftAt: new Date() }).where(eq(s.requestGroupMembers.id, mine.id));
      await syncPublishedUnits(tx, r);
      await notify(tx, [r.buyerUserId], { type: "group.left", titleAr: "غادر جار طلبك الجماعي", titleEn: "A neighbour left your group request", bodyAr: r.title.slice(0, 120), bodyEn: r.title.slice(0, 120), link: `/app/requests/${r.id}` });
      await audit(tx, { actorUserId: a.user.id, actorRole: actorLabel(a), action: "group.leave", entityType: "service_request", entityId: r.id, requestId: r.id });
      return { ok: true };
    });
  }),

  /** The group requests I joined as a neighbour (not as organizer), with my units and, after award, my project. */
  joined: actorProcedure.query(async ({ ctx }) => {
    const d = db();
    const mine = await d.select().from(s.requestGroupMembers).where(and(eq(s.requestGroupMembers.userId, ctx.actor.user.id), eq(s.requestGroupMembers.status, "joined")));
    if (!mine.length) return [];
    const reqs = await d.select().from(s.serviceRequests).where(inArray(s.serviceRequests.id, mine.map((m) => m.requestId)));
    const all = await d.select({ requestId: s.requestGroupMembers.requestId, units: s.requestGroupMembers.units, userId: s.requestGroupMembers.userId }).from(s.requestGroupMembers).where(and(inArray(s.requestGroupMembers.requestId, reqs.map((r) => r.id)), eq(s.requestGroupMembers.status, "joined")));
    return reqs.filter((r) => r.buyerUserId !== ctx.actor.user.id).map((r) => {
      const m = mine.find((x) => x.requestId === r.id)!;
      const ms = all.filter((x) => x.requestId === r.id);
      return { requestId: r.id, requestNo: r.requestNo, title: r.title, status: r.status, code: groupJoinable(r) ? r.groupCode : null, open: groupJoinable(r), quotesDeadline: r.quotesDeadline, myUnits: m.units, members: ms.length, totalUnits: ms.reduce((acc, x) => acc + x.units, 0), projectId: m.projectId, joinedAt: m.joinedAt };
    });
  }),
});

export type { Actor };
