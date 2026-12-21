/**
 * Best-and-final-offer (BAFO) round.
 *
 * After offers close (RFQ closed by the buyer or at its deadline, or a sealed request after its official
 * opening), the buyer may invite 2–5 offers to give one final price before a set deadline. Rules:
 * - invited providers stay anonymous to the buyer and learn nothing about the other offers (not their count,
 *   not their prices, not their rank) — they are only told a final round is open for their own offer;
 * - each invited offer may answer once per round, changing line prices/discounts (quantities, fees and scope are
 *   fixed) plus timeline, validity and a note; the final total can never be higher than the previous one;
 * - while a round is open and before its deadline, nothing on the request can be awarded;
 * - at most 3 rounds per request, one open at a time; auctions are excluded (bidding already is the price race).
 */
import { and, asc, desc, eq, inArray, lte, sql } from "drizzle-orm";
import { z } from "zod";
import * as s from "../../drizzle/schema";
import { router } from "../_core/trpc";
import { actorLabel, actorProcedure, audit, badRequest, db, forbidden, newId, notFound, notify, rateLimit, type DbOrTx } from "./core";
import { computeQuote, D, round2 } from "../domain/money";
import { containsIdentityLeak, filterContactInfo, sealedBidsOpen } from "../domain/privacy";
import { assertTenderViewer, tenderHidesPrice } from "./tenderCore";
import { assertBuyerAccess } from "./quotes";

const ACTIVE_QUOTE = ["submitted", "revised", "shortlisted"] as const;
export const MAX_ROUNDS = 3;
const dec = z.string().regex(/^\d{1,14}(\.\d{1,4})?$/);
const pctIn = z.string().regex(/^\d{1,3}(\.\d{1,4})?$/);

type Round = typeof s.finalOfferRounds.$inferSelect;
const idsOf = (r: Round) => (r.quotationIds as string[]) ?? [];
const isLive = (r: Round, now = new Date()) => r.status === "open" && r.deadline.getTime() > now.getTime();

/** The open, not-yet-expired round of a request, if any. */
export async function liveRound(tx: DbOrTx, requestId: string): Promise<Round | null> {
  const r = (await tx.select().from(s.finalOfferRounds).where(and(eq(s.finalOfferRounds.requestId, requestId), eq(s.finalOfferRounds.status, "open"))).limit(1))[0];
  return r && isLive(r) ? r : null;
}

/** Award guard used by award.accept. */
export async function assertNoLiveRound(tx: DbOrTx, requestId: string) {
  if (await liveRound(tx, requestId)) throw badRequest("A final-offer round is open on this request. Wait for its deadline or cancel the round before awarding.");
}

/** Worker: close rounds whose deadline has passed and tell the buyer the final offers are in. */
export async function sweepFinalOfferRounds(now = new Date()) {
  const d = db();
  const due = await d.select().from(s.finalOfferRounds).where(and(eq(s.finalOfferRounds.status, "open"), lte(s.finalOfferRounds.deadline, now)));
  let closed = 0;
  for (const r of due) {
    const [res] = await d.execute(sql`UPDATE final_offer_rounds SET status='closed', closedAt=${now} WHERE id=${r.id} AND status='open'`);
    if (Number((res as { affectedRows?: number }).affectedRows ?? 0) === 0) continue;
    closed++;
    const req = (await d.select().from(s.serviceRequests).where(eq(s.serviceRequests.id, r.requestId)).limit(1))[0];
    const answered = await d.select({ c: sql<number>`COUNT(*)` }).from(s.finalOfferResponses).where(eq(s.finalOfferResponses.roundId, r.id));
    if (req) await notify(d, [req.buyerUserId], { type: "quote.final_round_closed", titleAr: "انتهت جولة العرض النهائي", titleEn: "Final-offer round ended", bodyAr: `وصلت ${Number(answered[0]?.c ?? 0)} من ${idsOf(r).length} عروض نهائية على ${req.requestNo}. يمكنك الترسية الآن.`, bodyEn: `${Number(answered[0]?.c ?? 0)} of ${idsOf(r).length} final offers arrived on ${req.requestNo}. You can award now.`, link: `/app/requests/${req.id}`, priority: "high", dedupeKey: `bafo-closed:${r.id}` });
  }
  return closed;
}

export const finalOfferRouter = router({
  /** Buyer: rounds on a request and how each invited offer moved. */
  forRequest: actorProcedure.input(z.object({ requestId: z.string().max(26) })).query(async ({ ctx, input }) => {
    const d = db();
    const req = (await d.select().from(s.serviceRequests).where(eq(s.serviceRequests.id, input.requestId)).limit(1))[0];
    assertBuyerAccess(ctx.actor, req, "quote.view");
    const rounds = await d.select().from(s.finalOfferRounds).where(eq(s.finalOfferRounds.requestId, input.requestId)).orderBy(asc(s.finalOfferRounds.roundNo));
    const responses = rounds.length ? await d.select().from(s.finalOfferResponses).where(inArray(s.finalOfferResponses.roundId, rounds.map((r) => r.id))) : [];
    const allIds = [...new Set(rounds.flatMap((r) => idsOf(r)))];
    const aliases = allIds.length ? await d.select({ id: s.quotations.id, alias: s.quotations.alias }).from(s.quotations).where(inArray(s.quotations.id, allIds)) : [];
    const now = new Date();
    return {
      canOpen: req!.competitionMode !== "auction" && rounds.length < MAX_ROUNDS && !rounds.some((r) => isLive(r, now)),
      maxRounds: MAX_ROUNDS,
      rounds: rounds.map((r) => ({
        id: r.id, roundNo: r.roundNo, deadline: r.deadline, message: r.message, createdAt: r.createdAt, closedAt: r.closedAt,
        status: r.status === "open" && !isLive(r, now) ? ("closed" as const) : r.status,
        live: isLive(r, now),
        invited: idsOf(r).map((qid) => {
          const resp = responses.find((x) => x.roundId === r.id && x.quotationId === qid);
          return { quotationId: qid, alias: aliases.find((x) => x.id === qid)?.alias ?? null, responded: Boolean(resp), previousTotal: resp ? round2(resp.previousTotal) : null, finalTotal: resp ? round2(resp.finalTotal) : null, respondedAt: resp?.createdAt ?? null };
        }),
      })),
    };
  }),

  /** Buyer: invite 2–5 offers to a best-and-final round. Closes an RFQ still open for offers. */
  open: actorProcedure
    .input(z.object({ requestId: z.string().max(26), quotationIds: z.array(z.string().max(26)).min(2).max(5), deadline: z.coerce.date(), message: z.string().trim().max(1000).optional() }))
    .mutation(async ({ ctx, input }) => {
      const a = ctx.actor;
      rateLimit(`bafo-open:${a.user.id}`, 20, 3600_000);
      const ids = [...new Set(input.quotationIds)];
      if (ids.length < 2) throw badRequest("Invite at least two different offers");
      const ms = input.deadline.getTime() - Date.now();
      if (ms < 3600_000 || ms > 14 * 86400_000) throw badRequest("The final-offer deadline must be between 1 hour and 14 days from now");
      if (input.message && filterContactInfo(input.message).blocked) throw badRequest("Remove contact details from the message — offers stay anonymous");
      const d = db();
      return d.transaction(async (tx) => {
        const r = (await tx.select().from(s.serviceRequests).where(eq(s.serviceRequests.id, input.requestId)).for("update").limit(1))[0];
        assertBuyerAccess(a, r, "quote.decide");
        if (r!.competitionMode === "auction") throw badRequest("Auctions already are a price race; a final-offer round is not available");
        if (r!.competitionMode === "sealed" && !sealedBidsOpen(r!)) throw badRequest("Sealed offers must be opened at the official deadline first");
        const tnd = await assertTenderViewer(tx, a, r!);
        if (tnd?.twoEnvelope && ids.some((qid) => tenderHidesPrice(tnd, qid))) throw badRequest("Only offers that passed the technical evaluation can be invited to a final offer");
        if (!["published", "closed"].includes(r!.status)) throw badRequest(`Request is ${r!.status}`);
        const existing = await tx.select().from(s.finalOfferRounds).where(eq(s.finalOfferRounds.requestId, r!.id));
        if (existing.some((x) => isLive(x))) throw badRequest("A final-offer round is already open");
        if (existing.length >= MAX_ROUNDS) throw badRequest(`At most ${MAX_ROUNDS} final-offer rounds per request`);
        const qs = await tx.select().from(s.quotations).where(and(eq(s.quotations.requestId, r!.id), inArray(s.quotations.id, ids)));
        if (qs.length !== ids.length) throw notFound("Quotation");
        if (qs.some((q) => !(ACTIVE_QUOTE as readonly string[]).includes(q.status))) throw badRequest("Only active (submitted, revised or shortlisted) offers can be invited");
        // stale rounds left "open" past their deadline are closed now
        await tx.update(s.finalOfferRounds).set({ status: "closed", closedAt: new Date() }).where(and(eq(s.finalOfferRounds.requestId, r!.id), eq(s.finalOfferRounds.status, "open")));
        if (r!.status === "published") await tx.update(s.serviceRequests).set({ status: "closed", closedAt: new Date() }).where(eq(s.serviceRequests.id, r!.id));
        const id = newId();
        const roundNo = existing.length + 1;
        await tx.insert(s.finalOfferRounds).values({ id, requestId: r!.id, roundNo, quotationIds: ids, deadline: input.deadline, message: input.message || null, createdByUserId: a.user.id });
        for (const q of qs) {
          await notify(tx, [q.providerUserId], { type: "quote.final_round", titleAr: "دعوة لتقديم عرض نهائي", titleEn: "Invited to give a final offer", bodyAr: `يمكنك تقديم عرض نهائي واحد على ${r!.requestNo} قبل الموعد المحدد. لا يمكن رفع السعر.`, bodyEn: `You may give one final offer on ${r!.requestNo} before the deadline. The price cannot go up.`, link: `/provider/quotes?quote=${q.id}`, priority: "high", dedupeKey: `bafo:${id}:${q.id}` });
        }
        // providers that were not invited keep their offers; they are told nothing (no ranking leak)
        await audit(tx, { actorUserId: a.user.id, actorRole: actorLabel(a), action: "quote.final_round.open", entityType: "service_request", entityId: r!.id, after: { roundNo, invited: ids.length, deadline: input.deadline.toISOString() } });
        return { id, roundNo };
      });
    }),

  /** Buyer: cancel the live round (e.g. to award right away). Answers already given stay on the offers. */
  cancel: actorProcedure.input(z.object({ roundId: z.string().max(26), reason: z.string().trim().min(3).max(400) })).mutation(async ({ ctx, input }) => {
    const a = ctx.actor;
    const d = db();
    return d.transaction(async (tx) => {
      const r = (await tx.select().from(s.finalOfferRounds).where(eq(s.finalOfferRounds.id, input.roundId)).for("update").limit(1))[0];
      if (!r) throw notFound("Round");
      const req = (await tx.select().from(s.serviceRequests).where(eq(s.serviceRequests.id, r.requestId)).limit(1))[0];
      assertBuyerAccess(a, req, "quote.decide");
      if (!isLive(r)) throw badRequest("The round is no longer open");
      await tx.update(s.finalOfferRounds).set({ status: "cancelled", closedAt: new Date() }).where(eq(s.finalOfferRounds.id, r.id));
      const answered = new Set((await tx.select({ q: s.finalOfferResponses.quotationId }).from(s.finalOfferResponses).where(eq(s.finalOfferResponses.roundId, r.id))).map((x) => x.q));
      const pending = await tx.select({ u: s.quotations.providerUserId, id: s.quotations.id }).from(s.quotations).where(inArray(s.quotations.id, idsOf(r)));
      await notify(tx, pending.filter((p) => !answered.has(p.id)).map((p) => p.u), { type: "quote.final_round_cancelled", titleAr: "أُلغيت جولة العرض النهائي", titleEn: "Final-offer round cancelled", bodyAr: `ألغى المشتري جولة العرض النهائي على ${req!.requestNo}. عرضك السابق يبقى كما هو.`, bodyEn: `The buyer cancelled the final-offer round on ${req!.requestNo}. Your previous offer stands.`, link: "/provider/quotes", dedupeKey: `bafo-cancel:${r.id}` });
      await audit(tx, { actorUserId: a.user.id, actorRole: actorLabel(a), action: "quote.final_round.cancel", entityType: "service_request", entityId: r.requestId, reason: input.reason });
      return { ok: true };
    });
  }),

  /** Provider: is my offer invited to a live round? Returns only my own data. */
  forMyQuote: actorProcedure.input(z.object({ quotationId: z.string().max(26) })).query(async ({ ctx, input }) => {
    const d = db();
    const q = (await d.select().from(s.quotations).where(eq(s.quotations.id, input.quotationId)).limit(1))[0];
    if (!q || q.providerUserId !== ctx.actor.user.id) throw notFound("Quotation");
    const rounds = await d.select().from(s.finalOfferRounds).where(eq(s.finalOfferRounds.requestId, q.requestId)).orderBy(desc(s.finalOfferRounds.roundNo));
    const mine = rounds.filter((r) => idsOf(r).includes(q.id));
    const live = mine.find((r) => isLive(r)) ?? null;
    const answered = live ? (await d.select().from(s.finalOfferResponses).where(and(eq(s.finalOfferResponses.roundId, live.id), eq(s.finalOfferResponses.quotationId, q.id))).limit(1))[0] ?? null : null;
    const items = live && !answered ? await d.select().from(s.quotationItems).where(and(eq(s.quotationItems.quotationId, q.id))).orderBy(asc(s.quotationItems.sortOrder)) : [];
    return {
      live: live ? { roundId: live.id, roundNo: live.roundNo, deadline: live.deadline, message: live.message } : null,
      answered: answered ? { finalTotal: round2(answered.finalTotal), previousTotal: round2(answered.previousTotal), at: answered.createdAt } : null,
      quote: { id: q.id, currency: q.currency, grandTotal: round2(q.grandTotal), taxInclusive: q.taxInclusive, transportFee: round2(q.transportFee), installationFee: round2(q.installationFee), timelineDays: q.timelineDays, validUntil: q.validUntil },
      items: items.map((i) => ({ id: i.id, description: i.description, quantity: i.quantity, unit: i.unit, unitPrice: String(i.unitPrice), discountPct: String(i.discountPct), taxRatePct: i.taxRatePct, isAlternative: i.isAlternative })),
      pastRounds: mine.filter((r) => r !== live).length,
    };
  }),

  /** Provider: the single final answer for this round. Server recomputes; the total may not go up. */
  submit: actorProcedure
    .input(z.object({
      quotationId: z.string().max(26),
      lines: z.array(z.object({ itemId: z.string().max(26), unitPrice: dec, discountPct: pctIn.optional() })).min(1).max(200),
      timelineDays: z.number().int().min(0).max(3650).optional(),
      validUntil: z.coerce.date().optional(),
      note: z.string().trim().max(2000).optional(),
      confirmFinal: z.literal(true),
    }))
    .mutation(async ({ ctx, input }) => {
      const a = ctx.actor;
      rateLimit(`bafo-submit:${a.user.id}`, 30, 3600_000);
      const d = db();
      return d.transaction(async (tx) => {
        const q = (await tx.select().from(s.quotations).where(eq(s.quotations.id, input.quotationId)).for("update").limit(1))[0];
        if (!q || q.providerUserId !== a.user.id) throw notFound("Quotation");
        if (!a.provider || a.provider.status !== "active") throw forbidden("Provider account is not active");
        if (!(ACTIVE_QUOTE as readonly string[]).includes(q.status)) throw badRequest(`Offer is ${q.status}`);
        const round = await liveRound(tx, q.requestId);
        if (!round || !idsOf(round).includes(q.id)) throw badRequest("Your offer is not invited to an open final-offer round");
        const done = await tx.select({ id: s.finalOfferResponses.id }).from(s.finalOfferResponses).where(and(eq(s.finalOfferResponses.roundId, round.id), eq(s.finalOfferResponses.quotationId, q.id))).limit(1);
        if (done.length) throw badRequest("You already gave your final offer in this round");
        if (input.validUntil && input.validUntil.getTime() < round.deadline.getTime() + 7 * 86400_000) throw badRequest("A final offer must stay valid at least 7 days after the round deadline");
        if (input.note && containsIdentityLeak(input.note, a.provider)) throw badRequest("Remove your business name, email or phone — offers are anonymous until award");

        const items = await tx.select().from(s.quotationItems).where(eq(s.quotationItems.quotationId, q.id)).orderBy(asc(s.quotationItems.sortOrder));
        const byId = new Map(input.lines.map((l) => [l.itemId, l]));
        if (byId.size !== input.lines.length || [...byId.keys()].some((k) => !items.some((i) => i.id === k))) throw badRequest("Unknown offer line");
        const lines = items.map((i) => ({ description: i.description, quantity: i.quantity, unitPrice: byId.get(i.id)?.unitPrice ?? i.unitPrice, discountPct: byId.get(i.id)?.discountPct ?? i.discountPct, taxRatePct: i.taxRatePct, isAlternative: i.isAlternative }));
        let computed;
        try { computed = computeQuote({ items: lines, taxInclusive: q.taxInclusive }); } catch (e) { throw badRequest((e as Error).message); }
        // fees and their tax are fixed by the original offer
        const oldLineTax = items.reduce((acc, i) => acc.plus(i.taxAmount), D(0));
        const feeTax = D(q.taxTotal).minus(oldLineTax);
        const taxTotal = D(computed.taxTotal).plus(feeTax);
        const grandTotal = D(computed.subtotal).plus(q.transportFee).plus(q.installationFee).plus(taxTotal);
        if (grandTotal.gt(D(q.grandTotal))) throw badRequest(`A final offer cannot be higher than your current offer (${round2(q.grandTotal)} ${q.currency})`);
        if (grandTotal.lte(0)) throw badRequest("Total must be greater than zero");

        for (const [idx, i] of items.entries()) {
          const c = computed.items[idx];
          await tx.update(s.quotationItems).set({ unitPrice: String(c.unitPrice), discountPct: String(c.discountPct ?? "0"), lineNet: c.lineNet, taxAmount: c.taxAmount, lineTotal: c.lineTotal }).where(eq(s.quotationItems.id, i.id));
        }
        const version = q.version + 1;
        const vals = { subtotal: computed.subtotal, discountTotal: computed.discountTotal, taxTotal: round2(taxTotal), grandTotal: round2(grandTotal), timelineDays: input.timelineDays ?? q.timelineDays, validUntil: input.validUntil ?? (q.validUntil && q.validUntil.getTime() > round.deadline.getTime() + 7 * 86400_000 ? q.validUntil : new Date(round.deadline.getTime() + 30 * 86400_000)), notes: input.note ? `${q.notes ? `${q.notes}\n\n` : ""}[Final offer] ${input.note}` : q.notes, version, needsReconfirmation: false, submittedAt: new Date() };
        await tx.update(s.quotations).set(vals).where(eq(s.quotations.id, q.id));
        const newItems = await tx.select().from(s.quotationItems).where(eq(s.quotationItems.quotationId, q.id)).orderBy(asc(s.quotationItems.sortOrder));
        await tx.insert(s.quotationVersions).values({ id: newId(), quotationId: q.id, version, snapshot: { quotation: { ...q, ...vals }, items: newItems, finalOfferRound: round.roundNo } as object });
        await tx.insert(s.finalOfferResponses).values({ id: newId(), roundId: round.id, quotationId: q.id, previousTotal: round2(q.grandTotal), finalTotal: round2(grandTotal), version });
        const req = (await tx.select().from(s.serviceRequests).where(eq(s.serviceRequests.id, q.requestId)).limit(1))[0]!;
        await notify(tx, [req.buyerUserId], { type: "quote.final_offer", titleAr: "وصل عرض نهائي", titleEn: "A final offer arrived", bodyAr: `قدّم ${q.alias ? `العرض ${q.alias}` : "أحد المزودين"} عرضه النهائي على ${req.requestNo}.`, bodyEn: `Offer ${q.alias} gave its final offer on ${req.requestNo}.`, link: `/app/requests/${req.id}`, dedupeKey: `bafo-resp:${round.id}:${q.id}` });
        await audit(tx, { actorUserId: a.user.id, actorRole: "provider", action: "quote.final_offer", entityType: "quotation", entityId: q.id, before: { total: round2(q.grandTotal), version: q.version }, after: { total: round2(grandTotal), version, round: round.roundNo } });
        return { grandTotal: round2(grandTotal), previousTotal: round2(q.grandTotal), version };
      });
    }),
});
