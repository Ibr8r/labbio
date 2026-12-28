/**
 * «حارتي» — «سوق الحارة» (item 8) and «اسأل جيرانك» (item 11) of the owner's «حارتي» list.
 *
 * «سوق الحارة»: neighbours sell or give away used things (furniture, an old AC, appliances) and the leftovers of a job
 * (tiles, paint, cables: «باقيات»). A listing shows only an approximate distance or «in your compound», never a name, a
 * phone or an address; text with contact details is refused. Contact is through the site chat only (messaging with
 * `hoodListingId`, which applies the usual contact filter). No money passes through the platform. Whoever takes an item
 * can ask for moving or installation from the same page: an ordinary request, prefilled.
 *
 * «اسأل جيرانك»: a short question to nearby neighbours. Answers carry no names; the asker can turn the question into a
 * request in one step. Both close by themselves (listings after 30 days, questions after 14) and anyone can report them:
 * a report reaches the moderation queue (as a report on the author, naming the item), and three reports from different
 * neighbours hide the item until staff look at it.
 */
import { and, between, desc, eq, gt, inArray, like, ne, or, sql, type SQL } from "drizzle-orm";
import type { MySqlColumn } from "drizzle-orm/mysql-core";
import { z } from "zod";
import * as s from "../../drizzle/schema";
import { router } from "../_core/trpc";
import { actorProcedure, actorLabel, audit, badRequest, db, newId, notFound, notify, rateLimit, staffProcedure, type Actor, type DbOrTx } from "./core";
import { UAE_EMIRATES } from "../domain/constants";
import { filterContactInfo } from "../domain/privacy";
import { distanceBucket, distanceKm, roundCoord, sameCommunity } from "../../shared/nearby";
import { point, pointInput } from "./groupRequests";
import { sendMessage } from "./messaging";

const DAY = 86_400_000;
export const LISTING_DAYS = 30;
export const QUESTION_DAYS = 14;
const MAX_ACTIVE_LISTINGS = 20;
const MAX_OPEN_QUESTIONS = 5;
/** reports from this many different neighbours hide an item until staff look at it */
export const HIDE_AFTER_REPORTS = 3;
export const SECTIONS = ["furniture", "appliances", "ac", "electronics", "leftovers", "kids", "other"] as const;

/** Text a neighbour writes must not carry a phone number, an email or a link: contact is through the site chat. */
export function assertNoContact(...texts: Array<string | null | undefined>) {
  for (const t of texts) if (t && filterContactInfo(t).blocked) throw badRequest("Remove phone numbers, emails and links: neighbours contact you through the site chat");
}

/** Photos are uploaded first (context "hood_photo") under the uploader's own prefix; only those keys are accepted. */
export const ownPhotoKey = (userId: number, key: string) => new RegExp(`(^|/)hood/${userId}/[0-9A-Za-z_-]+\\.(png|jpg|jpeg|webp)$`).test(key) && !key.includes("..");

const whereInput = {
  near: pointInput, radiusKm: z.union([z.literal(1), z.literal(2), z.literal(5)]).default(2),
  emirateCode: z.string().max(8).optional(), area: z.string().trim().max(120).optional(), community: z.string().trim().max(120).optional(),
};
type Where = { near?: { lat: number; lng: number } | null; radiusKm: 1 | 2 | 5; emirateCode?: string; area?: string; community?: string };
const placeInput = z.object({
  near: pointInput, emirateCode: z.string().max(8).optional(), area: z.string().trim().max(200).optional(), community: z.string().trim().max(120).optional(),
});

/** Where an item is kept: an approximate point, or an emirate (and area); a building name helps neighbours there. */
function placeOf(input: z.infer<typeof placeInput>) {
  const p = point(input.near);
  const emirateCode = input.emirateCode && UAE_EMIRATES.some((e) => e.code === input.emirateCode) ? input.emirateCode : null;
  if (!p && !emirateCode) throw badRequest("Add your approximate location or choose the emirate so neighbours can find it");
  return { nearLat: p ? String(p.lat) : null, nearLng: p ? String(p.lng) : null, emirateCode, area: input.area || null, communityName: input.community || null };
}

/** The same «near me» filter as group requests: a box around the point (or my compound), else the emirate and area. */
function nearConds(t: { nearLat: MySqlColumn; nearLng: MySqlColumn; communityName: MySqlColumn; emirateCode: MySqlColumn; area: MySqlColumn }, w: Where): { conds: SQL[]; p: { lat: number; lng: number } | null } | null {
  const p = point(w.near);
  if (p) {
    const dLat = w.radiusKm / 111, dLng = w.radiusKm / (111 * Math.cos((p.lat * Math.PI) / 180));
    const box = and(between(t.nearLat, String(roundCoord(p.lat - dLat - 0.001)), String(roundCoord(p.lat + dLat + 0.001))), between(t.nearLng, String(roundCoord(p.lng - dLng - 0.001)), String(roundCoord(p.lng + dLng + 0.001))))!;
    const word = (w.community ?? "").trim().split(/\s+/)[0]?.replace(/[%_]/g, "") ?? "";
    return { p, conds: [word.length >= 4 ? or(box, like(t.communityName, `%${word}%`))! : box] };
  }
  if (w.emirateCode) {
    if (!UAE_EMIRATES.some((e) => e.code === w.emirateCode)) return null;
    const conds: SQL[] = [eq(t.emirateCode, w.emirateCode)];
    if (w.area) conds.push(like(t.area, `%${w.area.replace(/[%_]/g, "")}%`));
    return { p: null, conds };
  }
  return null;
}

function placeView(r: { nearLat: string | null; nearLng: string | null; communityName: string | null; emirateCode: string | null; area: string | null }, p: { lat: number; lng: number } | null, community?: string) {
  const km = p && r.nearLat != null && r.nearLng != null ? distanceKm(p, { lat: Number(r.nearLat), lng: Number(r.nearLng) }) : null;
  const same = sameCommunity(community, r.communityName);
  return { distance: distanceBucket(km, same), km: km == null ? null : Math.round(km * 10) / 10, emirateCode: r.emirateCode, area: r.area, communityName: same ? r.communityName : null };
}
const RANK = { same: 0, lt1: 1, lt2: 2, lt5: 3, area: 4 } as const;

type Listing = typeof s.hoodListings.$inferSelect;
const listingView = (l: Listing, mine: boolean) => ({
  id: l.id, kind: l.kind, section: l.section, title: l.title, description: l.description, priceAed: l.priceAed, condition: l.itemCondition,
  photos: (l.photoKeys ?? []).map((_, i) => `/api/hood-photos/${l.id}/${i}`), status: l.status, expiresAt: l.expiresAt, createdAt: l.createdAt, mine,
});

async function loadListing(d: DbOrTx, id: string) {
  const l = (await d.select().from(s.hoodListings).where(eq(s.hoodListings.id, id)).limit(1))[0];
  if (!l) throw notFound("Listing");
  return l;
}

/** A report on a «حارتي» item: to the moderation queue as a report on its author; the third different reporter hides it. */
async function reportItem(a: Actor, kind: "hood_listing" | "hood_question" | "hood_answer", id: string, ownerUserId: number, reason: string, details: string | undefined, hide: (d: DbOrTx) => Promise<void>) {
  const d = db();
  if (ownerUserId === a.user.id) throw badRequest("You cannot report your own post");
  rateLimit(`hood-report:${a.user.id}`, 20, 3600_000);
  const dup = await d.select({ id: s.moderationReports.id }).from(s.moderationReports).where(and(eq(s.moderationReports.reporterUserId, a.user.id), eq(s.moderationReports.subjectType, kind), eq(s.moderationReports.subjectId, id))).limit(1);
  if (dup.length) return { ok: true, hidden: false };
  await d.insert(s.moderationReports).values({ id: newId(), reporterUserId: a.user.id, targetType: "user", targetId: String(ownerUserId), subjectType: kind, subjectId: id, reason, details: details ?? null });
  await audit(d, { actorUserId: a.user.id, actorRole: actorLabel(a), action: "moderation.report", entityType: kind, entityId: id, reason });
  const n = Number(((await d.execute(sql`SELECT COUNT(DISTINCT reporterUserId) c FROM moderation_reports WHERE subjectType = ${kind} AND subjectId = ${id} AND status IN ('open','investigating')`)) as unknown as [Array<{ c: number }>])[0][0]?.c ?? 0);
  if (n >= HIDE_AFTER_REPORTS) {
    await hide(d);
    await audit(d, { actorUserId: null, actorRole: "system", action: "hood.auto_hidden", entityType: kind, entityId: id, after: { reports: n } });
    return { ok: true, hidden: true };
  }
  return { ok: true, hidden: false };
}
const reportInput = z.object({ id: z.string().max(26), reason: z.string().trim().min(3).max(120), details: z.string().trim().max(1000).optional() });

export const hoodMarketRouter = router({
  /** Listings near me (not mine), nearest first; each shows an approximate distance or «in your compound». */
  nearby: actorProcedure.input(z.object({ ...whereInput, section: z.enum(SECTIONS).optional(), kind: z.enum(["sell", "gift"]).optional(), q: z.string().trim().max(80).optional() })).query(async ({ ctx, input }) => {
    rateLimit(`hood-market:${ctx.actor.user.id}`, 120, 600_000);
    const d = db();
    const n = nearConds(s.hoodListings, input);
    if (!n) return [];
    const conds: SQL[] = [inArray(s.hoodListings.status, ["active", "reserved"]), gt(s.hoodListings.expiresAt, new Date()), ne(s.hoodListings.userId, ctx.actor.user.id), ...n.conds];
    if (input.section) conds.push(eq(s.hoodListings.section, input.section));
    if (input.kind) conds.push(eq(s.hoodListings.kind, input.kind));
    if (input.q) conds.push(like(s.hoodListings.title, `%${input.q.replace(/[%_]/g, "")}%`));
    const rows = await d.select().from(s.hoodListings).where(and(...conds)).orderBy(desc(s.hoodListings.createdAt)).limit(200);
    return rows
      .map((l) => ({ ...listingView(l, false), ...placeView(l, n.p, input.community) }))
      .filter((x) => x.km == null || x.km <= input.radiusKm || x.distance === "same")
      .sort((a, b) => RANK[a.distance] - RANK[b.distance] || (a.km ?? 99) - (b.km ?? 99))
      .slice(0, 60);
  }),

  /** My listings, with how many neighbours wrote to me about each. */
  mine: actorProcedure.query(async ({ ctx }) => {
    const d = db();
    const rows = await d.select().from(s.hoodListings).where(and(eq(s.hoodListings.userId, ctx.actor.user.id), ne(s.hoodListings.status, "removed"))).orderBy(desc(s.hoodListings.createdAt)).limit(100);
    const ids = rows.map((r) => r.id);
    const convs = ids.length ? await d.select({ id: s.conversations.id, listingId: s.conversations.hoodListingId }).from(s.conversations).where(inArray(s.conversations.hoodListingId, ids)) : [];
    const hidden = await d.select().from(s.hoodListings).where(and(eq(s.hoodListings.userId, ctx.actor.user.id), eq(s.hoodListings.status, "removed"))).orderBy(desc(s.hoodListings.updatedAt)).limit(10);
    return [
      ...rows.map((l) => ({ ...listingView(l, true), chats: convs.filter((c) => c.listingId === l.id).length, expired: l.expiresAt < new Date(), removedReason: null as string | null })),
      ...hidden.map((l) => ({ ...listingView(l, true), chats: 0, expired: false, removedReason: l.removedReason })),
    ];
  }),

  /** Put an item up for sale or give it away. Price is required to sell and absent for a gift. */
  create: actorProcedure.input(z.object({
    kind: z.enum(["sell", "gift"]), section: z.enum(SECTIONS), title: z.string().trim().min(3).max(120), description: z.string().trim().max(1500).optional(),
    priceAed: z.number().min(1).max(1_000_000).optional(), condition: z.enum(["new", "good", "used", "needs_repair"]).default("used"),
    photoKeys: z.array(z.string().max(300)).max(4).default([]), place: placeInput,
  })).mutation(async ({ ctx, input }) => {
    const a = ctx.actor;
    rateLimit(`hood-list:${a.user.id}`, 20, 3600_000);
    assertNoContact(input.title, input.description);
    if (input.kind === "sell" && !input.priceAed) throw badRequest("Add the price you ask, or choose «free gift»");
    if (input.photoKeys.some((k) => !ownPhotoKey(a.user.id, k))) throw badRequest("One or more photos are invalid");
    const d = db();
    const active = Number(((await d.execute(sql`SELECT COUNT(*) c FROM hood_listings WHERE userId = ${a.user.id} AND status IN ('active','reserved') AND expiresAt > NOW()`)) as unknown as [Array<{ c: number }>])[0][0]?.c ?? 0);
    if (active >= MAX_ACTIVE_LISTINGS) throw badRequest("You have reached the limit of 20 open listings. Mark sold items as done first");
    const id = newId();
    await d.insert(s.hoodListings).values({
      id, userId: a.user.id, kind: input.kind, section: input.section, title: input.title, description: input.description || null,
      priceAed: input.kind === "sell" && input.priceAed ? input.priceAed.toFixed(2) : null, itemCondition: input.condition, photoKeys: input.photoKeys,
      ...placeOf(input.place), status: "active", expiresAt: new Date(Date.now() + LISTING_DAYS * DAY),
    });
    await audit(d, { actorUserId: a.user.id, actorRole: actorLabel(a), action: "hood.listing.create", entityType: "hood_listing", entityId: id, after: { kind: input.kind, section: input.section, photos: input.photoKeys.length } });
    return { id };
  }),

  /** Owner: reserved (someone is coming for it), back to available, done (sold or given), renewed for 30 days, or removed. */
  setStatus: actorProcedure.input(z.object({ id: z.string().max(26), action: z.enum(["reserve", "available", "done", "renew", "remove"]) })).mutation(async ({ ctx, input }) => {
    const a = ctx.actor;
    const d = db();
    const l = await loadListing(d, input.id);
    if (l.userId !== a.user.id) throw notFound("Listing");
    if (l.status === "removed") throw badRequest("This listing was removed");
    const set: Partial<Listing> =
      input.action === "reserve" ? { status: "reserved" } : input.action === "available" ? { status: "active" } : input.action === "done" ? { status: "done" }
      : input.action === "renew" ? { status: l.status === "done" ? "active" : l.status, expiresAt: new Date(Date.now() + LISTING_DAYS * DAY) } : { status: "removed", removedReason: "Removed by its owner" };
    await d.update(s.hoodListings).set(set).where(eq(s.hoodListings.id, l.id));
    await audit(d, { actorUserId: a.user.id, actorRole: actorLabel(a), action: `hood.listing.${input.action}`, entityType: "hood_listing", entityId: l.id, before: { status: l.status }, after: { status: set.status ?? l.status } });
    return { ok: true };
  }),

  /** Write to the owner through the site chat (a private thread per neighbour). Returns the conversation to open. */
  contact: actorProcedure.input(z.object({ id: z.string().max(26), body: z.string().trim().min(1).max(1000) })).mutation(async ({ ctx, input }) => {
    const a = ctx.actor;
    rateLimit(`hood-contact:${a.user.id}`, 30, 3600_000);
    const d = db();
    return d.transaction(async (tx) => {
      const m = await sendMessage(tx, a, { hoodListingId: input.id }, input.body);
      return { conversationId: m.conversationId, blocked: m.blocked };
    });
  }),

  report: actorProcedure.input(reportInput).mutation(async ({ ctx, input }) => {
    const l = await loadListing(db(), input.id);
    return reportItem(ctx.actor, "hood_listing", l.id, l.userId, input.reason, input.details, async (d) => { await d.update(s.hoodListings).set({ status: "removed", removedReason: "Hidden after neighbours' reports, until the team reviews it" }).where(eq(s.hoodListings.id, l.id)); });
  }),

  /** Staff: take an item down or put it back (from the moderation queue). */
  moderate: staffProcedure("moderation.manage").input(z.object({ kind: z.enum(["hood_listing", "hood_question", "hood_answer"]), id: z.string().max(26), action: z.enum(["remove", "restore"]), reason: z.string().trim().min(3).max(200) })).mutation(async ({ ctx, input }) => {
    const d = db();
    let owner: number | null = null;
    if (input.kind === "hood_listing") {
      const l = await loadListing(d, input.id); owner = l.userId;
      await d.update(s.hoodListings).set(input.action === "remove" ? { status: "removed", removedReason: input.reason } : { status: "active", removedReason: null }).where(eq(s.hoodListings.id, l.id));
    } else if (input.kind === "hood_question") {
      const q = (await d.select().from(s.hoodQuestions).where(eq(s.hoodQuestions.id, input.id)).limit(1))[0]; if (!q) throw notFound("Question"); owner = q.userId;
      await d.update(s.hoodQuestions).set(input.action === "remove" ? { status: "removed", removedReason: input.reason } : { status: "open", removedReason: null }).where(eq(s.hoodQuestions.id, q.id));
    } else {
      const x = (await d.select().from(s.hoodAnswers).where(eq(s.hoodAnswers.id, input.id)).limit(1))[0]; if (!x) throw notFound("Answer"); owner = x.userId;
      await d.update(s.hoodAnswers).set({ status: input.action === "remove" ? "removed" : "shown" }).where(eq(s.hoodAnswers.id, x.id));
    }
    await audit(d, { actorUserId: ctx.actor.user.id, actorRole: actorLabel(ctx.actor), action: `hood.${input.action}`, entityType: input.kind, entityId: input.id, reason: input.reason, after: { owner } });
    return { ok: true };
  }),
});

export const hoodAskRouter = router({
  /** Open questions near me (mine too, marked), newest first, with their answers (no names). */
  nearby: actorProcedure.input(z.object(whereInput)).query(async ({ ctx, input }) => {
    rateLimit(`hood-ask:${ctx.actor.user.id}`, 120, 600_000);
    const d = db();
    const n = nearConds(s.hoodQuestions, input);
    if (!n) return [];
    const rows = await d.select().from(s.hoodQuestions).where(and(eq(s.hoodQuestions.status, "open"), gt(s.hoodQuestions.expiresAt, new Date()), ...n.conds)).orderBy(desc(s.hoodQuestions.createdAt)).limit(100);
    const list = rows.map((q) => ({ q, place: placeView(q, n.p, input.community) })).filter((x) => x.place.km == null || x.place.km <= input.radiusKm || x.place.distance === "same").slice(0, 40);
    return withAnswers(d, list.map((x) => x.q), ctx.actor.user.id, (id) => list.find((x) => x.q.id === id)!.place);
  }),

  /** My questions (open and closed), with their answers. */
  mine: actorProcedure.query(async ({ ctx }) => {
    const d = db();
    const rows = await d.select().from(s.hoodQuestions).where(and(eq(s.hoodQuestions.userId, ctx.actor.user.id), ne(s.hoodQuestions.status, "removed"))).orderBy(desc(s.hoodQuestions.createdAt)).limit(30);
    return withAnswers(d, rows, ctx.actor.user.id, () => null);
  }),

  ask: actorProcedure.input(z.object({ body: z.string().trim().min(8).max(500), categoryId: z.string().max(26).optional(), place: placeInput })).mutation(async ({ ctx, input }) => {
    const a = ctx.actor;
    rateLimit(`hood-ask-post:${a.user.id}`, 10, 3600_000);
    assertNoContact(input.body);
    const d = db();
    const open = Number(((await d.execute(sql`SELECT COUNT(*) c FROM hood_questions WHERE userId = ${a.user.id} AND status = 'open' AND expiresAt > NOW()`)) as unknown as [Array<{ c: number }>])[0][0]?.c ?? 0);
    if (open >= MAX_OPEN_QUESTIONS) throw badRequest("You have 5 open questions. Close one before asking another");
    const id = newId();
    await d.insert(s.hoodQuestions).values({ id, userId: a.user.id, body: input.body, categoryId: input.categoryId ?? null, ...placeOf(input.place), status: "open", expiresAt: new Date(Date.now() + QUESTION_DAYS * DAY) });
    await audit(d, { actorUserId: a.user.id, actorRole: actorLabel(a), action: "hood.question.create", entityType: "hood_question", entityId: id });
    return { id };
  }),

  answer: actorProcedure.input(z.object({ questionId: z.string().max(26), body: z.string().trim().min(2).max(1000) })).mutation(async ({ ctx, input }) => {
    const a = ctx.actor;
    rateLimit(`hood-answer:${a.user.id}`, 40, 3600_000);
    assertNoContact(input.body);
    const d = db();
    const q = (await d.select().from(s.hoodQuestions).where(eq(s.hoodQuestions.id, input.questionId)).limit(1))[0];
    if (!q || q.status === "removed") throw notFound("Question");
    if (q.status !== "open" || q.expiresAt < new Date()) throw badRequest("This question is closed");
    const id = newId();
    await d.insert(s.hoodAnswers).values({ id, questionId: q.id, userId: a.user.id, body: input.body, status: "shown" });
    if (q.userId !== a.user.id) await notify(d, [q.userId], { type: "hood.answer", titleAr: "ردّ جارٌ على سؤالك", titleEn: "A neighbour answered your question", bodyAr: input.body.slice(0, 140), bodyEn: input.body.slice(0, 140), link: "/app/neighbourhood?tab=ask", dedupeKey: `hood-answer:${id}` });
    await audit(d, { actorUserId: a.user.id, actorRole: actorLabel(a), action: "hood.answer.create", entityType: "hood_question", entityId: q.id });
    return { id };
  }),

  close: actorProcedure.input(z.object({ id: z.string().max(26) })).mutation(async ({ ctx, input }) => {
    const d = db();
    const q = (await d.select().from(s.hoodQuestions).where(eq(s.hoodQuestions.id, input.id)).limit(1))[0];
    if (!q || q.userId !== ctx.actor.user.id || q.status === "removed") throw notFound("Question");
    await d.update(s.hoodQuestions).set({ status: "closed" }).where(eq(s.hoodQuestions.id, q.id));
    await audit(d, { actorUserId: ctx.actor.user.id, actorRole: actorLabel(ctx.actor), action: "hood.question.close", entityType: "hood_question", entityId: q.id });
    return { ok: true };
  }),

  report: actorProcedure.input(reportInput.extend({ kind: z.enum(["question", "answer"]) })).mutation(async ({ ctx, input }) => {
    const d = db();
    if (input.kind === "question") {
      const q = (await d.select().from(s.hoodQuestions).where(eq(s.hoodQuestions.id, input.id)).limit(1))[0];
      if (!q) throw notFound("Question");
      return reportItem(ctx.actor, "hood_question", q.id, q.userId, input.reason, input.details, async (x) => { await x.update(s.hoodQuestions).set({ status: "removed", removedReason: "Hidden after neighbours' reports, until the team reviews it" }).where(eq(s.hoodQuestions.id, q.id)); });
    }
    const an = (await d.select().from(s.hoodAnswers).where(eq(s.hoodAnswers.id, input.id)).limit(1))[0];
    if (!an) throw notFound("Answer");
    return reportItem(ctx.actor, "hood_answer", an.id, an.userId, input.reason, input.details, async (x) => { await x.update(s.hoodAnswers).set({ status: "removed" }).where(eq(s.hoodAnswers.id, an.id)); });
  }),
});

async function withAnswers(d: DbOrTx, rows: Array<typeof s.hoodQuestions.$inferSelect>, me: number, place: (id: string) => ReturnType<typeof placeView> | null) {
  if (!rows.length) return [];
  const ids = rows.map((r) => r.id);
  const [answers, cats] = await Promise.all([
    d.select().from(s.hoodAnswers).where(and(inArray(s.hoodAnswers.questionId, ids), eq(s.hoodAnswers.status, "shown"))).orderBy(s.hoodAnswers.createdAt),
    d.select({ id: s.categories.id, nameAr: s.categories.nameAr, nameEn: s.categories.nameEn }).from(s.categories).where(inArray(s.categories.id, rows.map((r) => r.categoryId).filter((x): x is string => Boolean(x)).concat("_"))),
  ]);
  return rows.map((q) => ({
    id: q.id, body: q.body, status: q.expiresAt < new Date() && q.status === "open" ? "closed" as const : q.status, createdAt: q.createdAt, expiresAt: q.expiresAt,
    category: cats.find((c) => c.id === q.categoryId) ?? null, mine: q.userId === me, place: place(q.id),
    answers: answers.filter((x) => x.questionId === q.id).map((x) => ({ id: x.id, body: x.body, createdAt: x.createdAt, mine: x.userId === me, byAsker: x.userId === q.userId })),
  }));
}
