/**
 * Site visit booking. When a request needs a visit before pricing, the client offers a few times; each matched
 * provider books one (one time = one provider), gets a reminder, and only then sends an offer. A booked provider sees
 * the street address and the contact person (it is going there); everyone else still sees the area only.
 * The client marks each visit as done or missed. Providers stay anonymous to the client until award.
 */
import { and, asc, eq, inArray, isNull, ne, sql } from "drizzle-orm";
import { z } from "zod";
import * as s from "../../drizzle/schema";
import { router } from "../_core/trpc";
import { actorProcedure, actorLabel, audit, badRequest, db, forbidden, newId, notFound, notify, type Actor, type DbOrTx } from "./core";
import { assertBuyerAccess } from "./quotes";
import { providerRequestAccess } from "./requests";

const HOUR = 3_600_000;
const MAX_SLOTS = 20;
/** a booking can be cancelled up to this long before the visit; later, the client marks it done or missed */
const CANCEL_BEFORE_MS = 2 * HOUR;
const LIVE = ["open", "booked", "visited"] as const;

type Req = typeof s.serviceRequests.$inferSelect;

async function loadRequest(d: DbOrTx, id: string) {
  const r = (await d.select().from(s.serviceRequests).where(eq(s.serviceRequests.id, id)).limit(1))[0];
  if (!r) throw notFound("Request");
  return r;
}

/** Live visit times of a request (cancelled ones are history only). */
export async function liveSlots(d: DbOrTx, requestId: string) {
  return d.select().from(s.siteVisitSlots).where(and(eq(s.siteVisitSlots.requestId, requestId), inArray(s.siteVisitSlots.status, [...LIVE]))).orderBy(asc(s.siteVisitSlots.startsAt));
}

/**
 * Before an offer: when the client set visit times on a request that needs a visit, the provider must have booked one
 * (or visited). Requests with no times keep the old behaviour (the visit window is a note).
 */
export async function assertVisitBeforeOffer(d: DbOrTx, r: Req, providerUserId: number) {
  if (!r.siteVisitRequired) return;
  const slots = await liveSlots(d, r.id);
  if (!slots.length) return;
  const mine = slots.find((x) => x.providerUserId === providerUserId && (x.status === "booked" || x.status === "visited"));
  if (!mine) throw badRequest("Book a site visit time before sending your offer");
}

const slotInput = z.object({ startsAt: z.coerce.date(), endsAt: z.coerce.date() });

function checkSlot(x: { startsAt: Date; endsAt: Date }, r: Req, now = Date.now()) {
  if (x.endsAt <= x.startsAt) throw badRequest("A visit time must end after it starts");
  if (x.endsAt.getTime() - x.startsAt.getTime() > 4 * HOUR) throw badRequest("A visit time can be at most 4 hours long");
  if (x.startsAt.getTime() < now + HOUR) throw badRequest("A visit time must start at least one hour from now");
  if (x.startsAt >= r.quotesDeadline) throw badRequest("Visit times must be before the offers deadline");
}

/** Booked providers are anonymous to the client before award: «visit 1, 2…» in booking order. */
function anonymize<T extends { providerUserId: number | null; bookedAt: Date | null }>(rows: T[]) {
  const order = [...new Set(rows.filter((x) => x.providerUserId && x.bookedAt).sort((a, b) => a.bookedAt!.getTime() - b.bookedAt!.getTime()).map((x) => x.providerUserId!))];
  return rows.map(({ providerUserId, ...x }) => ({ ...x, booked: Boolean(providerUserId), visitorNo: providerUserId ? order.indexOf(providerUserId) + 1 : null }));
}

async function providerFor(a: Actor) {
  if (!a.provider) throw forbidden("No provider profile");
  return a.provider;
}

export const siteVisitRouter = router({
  /** Client: the visit times of my request, and who booked (anonymous). */
  forRequest: actorProcedure.input(z.object({ requestId: z.string().max(26) })).query(async ({ ctx, input }) => {
    const d = db();
    const r = await loadRequest(d, input.requestId);
    assertBuyerAccess(ctx.actor, r, "quote.view");
    const rows = await d.select().from(s.siteVisitSlots).where(and(eq(s.siteVisitSlots.requestId, r.id), ne(s.siteVisitSlots.status, "cancelled"))).orderBy(asc(s.siteVisitSlots.startsAt));
    return { siteVisitRequired: r.siteVisitRequired, quotesDeadline: r.quotesDeadline, status: r.status, slots: anonymize(rows) };
  }),

  /** Client: add visit times (the request then needs a visit before offers). */
  addSlots: actorProcedure.input(z.object({ requestId: z.string().max(26), slots: z.array(slotInput).min(1).max(MAX_SLOTS) })).mutation(async ({ ctx, input }) => {
    const d = db();
    return d.transaction(async (tx) => {
      const r = await loadRequest(tx, input.requestId);
      assertBuyerAccess(ctx.actor, r, "request.publish");
      if (!["draft", "pending_approval", "published"].includes(r.status)) throw badRequest(`Request is ${r.status}`);
      if (r.competitionMode === "auction") throw badRequest("An auction has no site visits before bidding");
      const now = Date.now();
      for (const x of input.slots) checkSlot(x, r, now);
      const live = await liveSlots(tx, r.id);
      if (live.length + input.slots.length > MAX_SLOTS) throw badRequest(`Up to ${MAX_SLOTS} visit times per request`);
      const all = [...live, ...input.slots];
      for (const x of input.slots) {
        const clash = all.filter((y) => y !== x && y.startsAt < x.endsAt && x.startsAt < y.endsAt);
        if (clash.length) throw badRequest("Two visit times overlap");
      }
      for (const x of input.slots) await tx.insert(s.siteVisitSlots).values({ id: newId(), requestId: r.id, startsAt: x.startsAt, endsAt: x.endsAt, status: "open" });
      if (!r.siteVisitRequired) await tx.update(s.serviceRequests).set({ siteVisitRequired: true }).where(eq(s.serviceRequests.id, r.id));
      await audit(tx, { actorUserId: ctx.actor.user.id, actorRole: actorLabel(ctx.actor), action: "visit.slots.add", entityType: "service_request", entityId: r.id, requestId: r.id, after: { added: input.slots.length } });
      return { added: input.slots.length };
    });
  }),

  /** Client: remove a time. A booked provider hears about it and may book another one. */
  cancelSlot: actorProcedure.input(z.object({ slotId: z.string().max(26) })).mutation(async ({ ctx, input }) => {
    const d = db();
    return d.transaction(async (tx) => {
      const slot = (await tx.select().from(s.siteVisitSlots).where(eq(s.siteVisitSlots.id, input.slotId)).for("update"))[0];
      if (!slot) throw notFound("Visit time");
      const r = await loadRequest(tx, slot.requestId);
      assertBuyerAccess(ctx.actor, r, "request.publish");
      if (!["open", "booked"].includes(slot.status)) throw badRequest("This visit is already over");
      await tx.update(s.siteVisitSlots).set({ status: "cancelled", outcomeAt: new Date() }).where(eq(s.siteVisitSlots.id, slot.id));
      if (slot.providerUserId) {
        await notify(tx, [slot.providerUserId], { type: "visit.cancelled", priority: "high", titleAr: "أُلغي موعد المعاينة", titleEn: "Site visit cancelled", bodyAr: `ألغى العميل موعد المعاينة على ${r.requestNo}. يمكنك حجز موعد آخر.`, bodyEn: `The client cancelled your site visit on ${r.requestNo}. You can book another time.`, link: `/provider/opportunities/${r.id}` });
      }
      await audit(tx, { actorUserId: ctx.actor.user.id, actorRole: actorLabel(ctx.actor), action: "visit.slot.cancel", entityType: "site_visit", entityId: slot.id, requestId: r.id });
      return { ok: true };
    });
  }),

  /** Client: after the time, the visit happened or not. */
  markOutcome: actorProcedure.input(z.object({ slotId: z.string().max(26), outcome: z.enum(["visited", "missed"]) })).mutation(async ({ ctx, input }) => {
    const d = db();
    return d.transaction(async (tx) => {
      const slot = (await tx.select().from(s.siteVisitSlots).where(eq(s.siteVisitSlots.id, input.slotId)).for("update"))[0];
      if (!slot) throw notFound("Visit time");
      const r = await loadRequest(tx, slot.requestId);
      assertBuyerAccess(ctx.actor, r, "quote.view");
      if (!slot.providerUserId || !["booked", "visited", "missed"].includes(slot.status)) throw badRequest("Nobody booked this time");
      if (slot.startsAt.getTime() > Date.now()) throw badRequest("The visit time has not started yet");
      await tx.update(s.siteVisitSlots).set({ status: input.outcome, outcomeAt: new Date() }).where(eq(s.siteVisitSlots.id, slot.id));
      await audit(tx, { actorUserId: ctx.actor.user.id, actorRole: actorLabel(ctx.actor), action: `visit.${input.outcome}`, entityType: "site_visit", entityId: slot.id, requestId: r.id });
      return { ok: true };
    });
  }),

  /** Provider: the open times of a request I may quote on, and my booking (with the address once booked). */
  forProvider: actorProcedure.input(z.object({ requestId: z.string().max(26) })).query(async ({ ctx, input }) => {
    const a = ctx.actor;
    const p = await providerFor(a);
    const d = db();
    const r = await loadRequest(d, input.requestId);
    const acc = await providerRequestAccess(d, a, r);
    if (!acc.canSee || acc.previewOnly) return null;
    const rows = await liveSlots(d, r.id);
    const mine = rows.find((x) => x.providerUserId === a.user.id && x.providerProfileId === p.id) ?? null;
    const pastMine = mine ? null : (await d.select().from(s.siteVisitSlots).where(and(eq(s.siteVisitSlots.requestId, r.id), eq(s.siteVisitSlots.providerUserId, a.user.id), eq(s.siteVisitSlots.status, "missed"))).limit(1))[0] ?? null;
    return {
      required: r.siteVisitRequired && rows.length > 0,
      visitWindow: r.visitWindow,
      open: rows.filter((x) => x.status === "open" && x.startsAt.getTime() > Date.now()).map((x) => ({ id: x.id, startsAt: x.startsAt, endsAt: x.endsAt })),
      mine: mine ? {
        id: mine.id, startsAt: mine.startsAt, endsAt: mine.endsAt, status: mine.status,
        canCancel: mine.status === "booked" && mine.startsAt.getTime() - Date.now() > CANCEL_BEFORE_MS,
        // the provider is going there: the street address and the person to meet
        address: (r.privateAddress as { line1?: string; notes?: string } | null) ?? null,
        area: [r.area, r.city].filter(Boolean).join(" · ") || null,
        contactName: r.contactName, contactPhone: r.contactPhone,
      } : null,
      missed: Boolean(pastMine),
    };
  }),

  /** Provider: book one open time (one per request). */
  book: actorProcedure.input(z.object({ slotId: z.string().max(26) })).mutation(async ({ ctx, input }) => {
    const a = ctx.actor;
    const p = await providerFor(a);
    const d = db();
    return d.transaction(async (tx) => {
      const slot = (await tx.select().from(s.siteVisitSlots).where(eq(s.siteVisitSlots.id, input.slotId)).for("update"))[0];
      if (!slot) throw notFound("Visit time");
      const r = await loadRequest(tx, slot.requestId);
      if (r.status !== "published") throw badRequest("This request is not open for offers");
      const acc = await providerRequestAccess(tx, a, r);
      if (!acc.canSee || acc.previewOnly) throw forbidden("You are not eligible for this request");
      if (r.buyerUserId === a.user.id) throw badRequest("You cannot visit your own request");
      if (slot.status !== "open" || slot.providerUserId) throw badRequest("Another provider booked this time. Choose another one.");
      if (slot.startsAt.getTime() <= Date.now()) throw badRequest("This time has passed");
      const already = (await tx.select({ id: s.siteVisitSlots.id }).from(s.siteVisitSlots).where(and(eq(s.siteVisitSlots.requestId, r.id), eq(s.siteVisitSlots.providerUserId, a.user.id), inArray(s.siteVisitSlots.status, ["booked", "visited"]))).limit(1))[0];
      if (already) throw badRequest("You already booked a visit on this request");
      await tx.update(s.siteVisitSlots).set({ status: "booked", providerUserId: a.user.id, providerProfileId: p.id, bookedAt: new Date(), reminderSentAt: null }).where(and(eq(s.siteVisitSlots.id, slot.id), eq(s.siteVisitSlots.status, "open"), isNull(s.siteVisitSlots.providerUserId)));
      const when = slot.startsAt.toLocaleString("en-GB", { timeZone: "Asia/Dubai", dateStyle: "medium", timeStyle: "short" });
      const whenAr = slot.startsAt.toLocaleString("ar-AE", { timeZone: "Asia/Dubai", dateStyle: "medium", timeStyle: "short" });
      await notify(tx, [r.buyerUserId], { type: "visit.booked", titleAr: "حُجز موعد معاينة", titleEn: "Site visit booked", bodyAr: `حجز مزوّد موعد المعاينة ${whenAr} على ${r.requestNo}.`, bodyEn: `A provider booked the site visit on ${when} for ${r.requestNo}.`, link: `/app/requests/${r.id}` });
      await audit(tx, { actorUserId: a.user.id, actorRole: actorLabel(a), action: "visit.book", entityType: "site_visit", entityId: slot.id, requestId: r.id });
      return { ok: true };
    });
  }),

  /** Provider: give my time back (up to two hours before it). */
  cancelBooking: actorProcedure.input(z.object({ slotId: z.string().max(26) })).mutation(async ({ ctx, input }) => {
    const a = ctx.actor;
    await providerFor(a);
    const d = db();
    return d.transaction(async (tx) => {
      const slot = (await tx.select().from(s.siteVisitSlots).where(eq(s.siteVisitSlots.id, input.slotId)).for("update"))[0];
      if (!slot || slot.providerUserId !== a.user.id) throw notFound("Visit time");
      if (slot.status !== "booked") throw badRequest("This visit is already over");
      if (slot.startsAt.getTime() - Date.now() <= CANCEL_BEFORE_MS) throw badRequest("A visit can be cancelled up to two hours before it");
      const r = await loadRequest(tx, slot.requestId);
      await tx.update(s.siteVisitSlots).set({ status: "open", providerUserId: null, providerProfileId: null, bookedAt: null, reminderSentAt: null }).where(eq(s.siteVisitSlots.id, slot.id));
      await notify(tx, [r.buyerUserId], { type: "visit.released", titleAr: "أُلغي حجز معاينة", titleEn: "Site visit booking cancelled", bodyAr: `ألغى مزوّد حجز موعد المعاينة على ${r.requestNo}، وصار الموعد متاحاً من جديد.`, bodyEn: `A provider cancelled their site visit on ${r.requestNo}; the time is open again.`, link: `/app/requests/${r.id}` });
      await audit(tx, { actorUserId: a.user.id, actorRole: actorLabel(a), action: "visit.release", entityType: "site_visit", entityId: slot.id, requestId: r.id });
      return { ok: true };
    });
  }),
});

/** Reminders a day before a booked visit (and right away when it was booked later than that): once per booking. */
export async function sweepSiteVisitReminders(d: DbOrTx, now = new Date()): Promise<number> {
  const due = await d.select({ slot: s.siteVisitSlots, r: { id: s.serviceRequests.id, requestNo: s.serviceRequests.requestNo, buyerUserId: s.serviceRequests.buyerUserId } })
    .from(s.siteVisitSlots).innerJoin(s.serviceRequests, eq(s.serviceRequests.id, s.siteVisitSlots.requestId))
    .where(and(eq(s.siteVisitSlots.status, "booked"), isNull(s.siteVisitSlots.reminderSentAt), sql`${s.siteVisitSlots.startsAt} > ${now}`, sql`${s.siteVisitSlots.startsAt} <= ${new Date(now.getTime() + 24 * HOUR)}`))
    .limit(200);
  let n = 0;
  for (const { slot, r } of due) {
    const res = await d.update(s.siteVisitSlots).set({ reminderSentAt: now }).where(and(eq(s.siteVisitSlots.id, slot.id), isNull(s.siteVisitSlots.reminderSentAt)));
    if (!Number((res as unknown as [{ affectedRows?: number }])[0]?.affectedRows ?? 0)) continue;
    const en = slot.startsAt.toLocaleString("en-GB", { timeZone: "Asia/Dubai", dateStyle: "medium", timeStyle: "short" });
    const ar = slot.startsAt.toLocaleString("ar-AE", { timeZone: "Asia/Dubai", dateStyle: "medium", timeStyle: "short" });
    await notify(d, [slot.providerUserId], { type: "visit.reminder", priority: "high", titleAr: "تذكير بموعد المعاينة", titleEn: "Site visit reminder", bodyAr: `موعد معاينتك ${ar} (${r.requestNo}).`, bodyEn: `Your site visit is on ${en} (${r.requestNo}).`, link: `/provider/opportunities/${r.id}`, dedupeKey: `visit-rem:${slot.id}:p` });
    await notify(d, [r.buyerUserId], { type: "visit.reminder", titleAr: "تذكير بموعد المعاينة", titleEn: "Site visit reminder", bodyAr: `يزورك مزوّد للمعاينة ${ar} (${r.requestNo}).`, bodyEn: `A provider visits on ${en} (${r.requestNo}).`, link: `/app/requests/${r.id}`, dedupeKey: `visit-rem:${slot.id}:b` });
    n++;
  }
  return n;
}
