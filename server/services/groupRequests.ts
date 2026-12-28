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
import { and, asc, between, eq, inArray, isNotNull, like, ne, or } from "drizzle-orm";
import { z } from "zod";
import * as s from "../../drizzle/schema";
import { router } from "../_core/trpc";
import { actorProcedure, actorLabel, audit, badRequest, db, forbidden, newId, notFound, notify, optionalActorProcedure, rateLimit, type Actor, type DbOrTx } from "./core";
import { allocate, D, round2 } from "../domain/money";
import { assertPersonalRunning } from "./accountStatus";
import { distanceBucket, distanceKm, inUae, roundCoord, sameCommunity } from "../../shared/nearby";
import { UAE_EMIRATES } from "../domain/constants";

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
  const weights = members.map((m) => m.units);
  // the award and every line split by units with the same rule (shared/money allocate): each column of the members'
  // lines adds up to the awarded line exactly, and each member's line total is its own net + tax
  const shares = allocate(amount, weights);
  const per = items.map((it) => ({ quantity: allocate(it.quantity, weights, 4), lineNet: allocate(it.lineNet, weights), taxAmount: allocate(it.taxAmount, weights) }));
  return members.map((m, i) => ({
    userId: m.userId, memberId: m.id, units: m.units, amount: shares[i], privateAddress: (m.privateAddress as Addr) ?? null,
    items: items.map((it, n) => ({ ...it, quantity: per[n].quantity[i], lineNet: per[n].lineNet[i], taxAmount: per[n].taxAmount[i], lineTotal: round2(D(per[n].lineNet[i]).plus(per[n].taxAmount[i])) })),
  }));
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

export const pointInput = z.object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180) }).nullable().optional();
export const point = (p: { lat: number; lng: number } | null | undefined) => {
  if (!p) return null;
  if (!inUae(p.lat, p.lng)) throw badRequest("This location is outside the UAE");
  return { lat: roundCoord(p.lat), lng: roundCoord(p.lng) };
};

export const groupRequestRouter = router({
  /**
   * Organizer: show (or hide) my open group to nearby neighbours. Only an approximate point (~100 m) and the
   * building or compound name are kept; neighbours never see the address or my name.
   */
  setListing: actorProcedure.input(z.object({ requestId: z.string().max(26), listed: z.boolean(), near: pointInput, community: z.string().trim().max(120).optional() })).mutation(async ({ ctx, input }) => {
    const a = ctx.actor;
    const d = db();
    const r = await loadRequest(d, input.requestId);
    if (r.buyerUserId !== a.user.id) throw notFound("Request");
    if (!r.groupCode) throw badRequest("This request is not an open group");
    const p = input.near === undefined ? undefined : point(input.near);
    const community = input.community === undefined ? undefined : input.community || null;
    const hasPlace = (p !== undefined ? p : r.nearLat != null ? { lat: 0, lng: 0 } : null) || (community !== undefined ? community : r.communityName) || r.area;
    if (input.listed && !hasPlace) throw badRequest("Add your approximate location or your building name so neighbours can find the group");
    await d.update(s.serviceRequests).set({
      groupListed: input.listed,
      ...(p !== undefined ? { nearLat: p ? String(p.lat) : null, nearLng: p ? String(p.lng) : null } : {}),
      ...(community !== undefined ? { communityName: community } : {}),
    }).where(eq(s.serviceRequests.id, r.id));
    await audit(d, { actorUserId: a.user.id, actorRole: actorLabel(a), action: input.listed ? "group.list" : "group.unlist", entityType: "service_request", entityId: r.id, requestId: r.id, after: { hasPoint: Boolean(p ?? r.nearLat), community: community ?? r.communityName } });
    return { ok: true };
  }),

  /**
   * «طلبات جماعية قريبة منك»: open groups their organizers chose to show, near a point (within 1, 2 or 5 km) or in an
   * emirate and area, newest first. Each shows an approximate distance (or «in your compound»), never an address or a name.
   */
  nearby: actorProcedure.input(z.object({
    near: pointInput, radiusKm: z.union([z.literal(1), z.literal(2), z.literal(5)]).default(2),
    emirateCode: z.string().max(8).optional(), area: z.string().trim().max(120).optional(), community: z.string().trim().max(120).optional(), categoryId: z.string().max(26).optional(),
  })).query(async ({ ctx, input }) => {
    rateLimit(`group-nearby:${ctx.actor.user.id}`, 120, 600_000);
    const d = db();
    const p = point(input.near);
    if (!p && !input.emirateCode && !input.community) return [];
    const now = new Date();
    const conds = [eq(s.serviceRequests.groupListed, true), isNotNull(s.serviceRequests.groupCode), inArray(s.serviceRequests.status, ["draft", "published"]), ne(s.serviceRequests.buyerUserId, ctx.actor.user.id)];
    if (input.categoryId) conds.push(eq(s.serviceRequests.categoryId, input.categoryId));
    if (p) {
      // a box around the point first (1° lat ≈ 111 km), the exact distance after
      const dLat = input.radiusKm / 111, dLng = input.radiusKm / (111 * Math.cos((p.lat * Math.PI) / 180));
      const box = and(between(s.serviceRequests.nearLat, String(roundCoord(p.lat - dLat - 0.001)), String(roundCoord(p.lat + dLat + 0.001))), between(s.serviceRequests.nearLng, String(roundCoord(p.lng - dLng - 0.001)), String(roundCoord(p.lng + dLng + 0.001))))!;
      // my compound counts whatever the distance (the exact name match is checked below)
      const word = (input.community ?? "").trim().split(/\s+/)[0]?.replace(/[%_]/g, "") ?? "";
      conds.push(word.length >= 4 ? or(box, like(s.serviceRequests.communityName, `%${word}%`))! : box);
    } else if (input.emirateCode) {
      if (!UAE_EMIRATES.some((e) => e.code === input.emirateCode)) return [];
      conds.push(eq(s.serviceRequests.emirateCode, input.emirateCode));
      if (input.area) conds.push(like(s.serviceRequests.area, `%${input.area.replace(/[%_]/g, "")}%`));
    }
    const rows = await d.select().from(s.serviceRequests).where(and(...conds)).limit(200);
    const open = rows.filter((r) => groupJoinable(r, now));
    if (!open.length) return [];
    const ids = open.map((r) => r.id);
    const [members, items, cats] = await Promise.all([
      d.select({ requestId: s.requestGroupMembers.requestId, units: s.requestGroupMembers.units, userId: s.requestGroupMembers.userId }).from(s.requestGroupMembers).where(and(inArray(s.requestGroupMembers.requestId, ids), eq(s.requestGroupMembers.status, "joined"))),
      d.select({ requestId: s.requestItems.requestId, unit: s.requestItems.unit, description: s.requestItems.description }).from(s.requestItems).where(inArray(s.requestItems.requestId, ids)),
      d.select({ id: s.categories.id, nameAr: s.categories.nameAr, nameEn: s.categories.nameEn }).from(s.categories).where(inArray(s.categories.id, open.map((r) => r.categoryId).filter((x): x is string => Boolean(x)))),
    ]);
    const list = open.map((r) => {
      const km = p && r.nearLat != null && r.nearLng != null ? distanceKm(p, { lat: Number(r.nearLat), lng: Number(r.nearLng) }) : null;
      const same = sameCommunity(input.community, r.communityName);
      const ms = members.filter((m) => m.requestId === r.id);
      const it = items.find((x) => x.requestId === r.id);
      return {
        code: r.groupCode!, title: r.title, category: cats.find((c) => c.id === r.categoryId) ?? null,
        emirateCode: r.emirateCode, area: r.area, communityName: same ? r.communityName : null,
        distance: distanceBucket(km, same), km: km == null ? null : Math.round(km * 10) / 10,
        members: ms.length, totalUnits: ms.reduce((acc, m) => acc + m.units, 0), unit: it?.unit ?? it?.description ?? null,
        status: r.status, closesAt: r.status === "draft" ? r.groupAutoPublishAt : r.quotesDeadline,
        joined: ms.some((m) => m.userId === ctx.actor.user.id),
      };
    }).filter((x) => x.km == null || x.km <= input.radiusKm || x.distance === "same");
    const rank = { same: 0, lt1: 1, lt2: 2, lt5: 3, area: 4 } as const;
    return list.sort((a, b) => rank[a.distance] - rank[b.distance] || (a.km ?? 99) - (b.km ?? 99) || b.members - a.members).slice(0, 50);
  }),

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
      listing: { listed: r.groupListed, hasPoint: r.nearLat != null, community: r.communityName, area: r.area },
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
      // S2: membership first, so a non-member learns nothing about the group's state
      const mine = (await tx.select().from(s.requestGroupMembers).where(and(eq(s.requestGroupMembers.requestId, r.id), eq(s.requestGroupMembers.userId, a.user.id), eq(s.requestGroupMembers.status, "joined"))).limit(1))[0];
      if (!mine) throw notFound("Group");
      if (!groupJoinable(r)) throw badRequest("Offers have closed: you are part of this group until award");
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
