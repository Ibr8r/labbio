import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import * as s from "../../drizzle/schema";
import { actorProcedure, actorLabel, audit, badRequest, db, notify, notFound, rateLimit, type Actor, type DbOrTx } from "./core";
import { QUOTE_SM, type QuoteStatus } from "../domain/statemachine";
import { moveStatus } from "./transitions";
import { assertBuyerAccess } from "./quotes";
import { loadRequest, selectForUpdate } from "./dealsCore";
import { assertNoLiveRound } from "./finalOffer";

/**
 * E2E-F1: after an award is cancelled before both signatures, the request (or the lines that award held) goes back to
 * the buyer's decision instead of a dead end. Nothing comes back by itself: the buyer chooses, per offer, which of the
 * offers that lost to the cancelled award return to the comparison (owner decision, 27 Dec 2026). Withdrawn offers,
 * offers the buyer excluded, and offers declined for any other reason never return. The cancelled award, its
 * contract, project and audit trail stay as they are.
 */

/** The decision reason written on the other offers when an award took the whole request (deals.acceptAwardTx). */
export const LOST_TO_AWARD = "Another offer was selected";
/** RQ-2: the reason kept on an offer whose award the buyer (or staff) cancelled before signing. */
export const AWARD_CANCELLED = "The award was cancelled before signing";

/** States in which the buyer still decides what happens to the request's open lines. */
const DECIDING = ["closed", "partially_awarded"] as const;

export type RestorableOffer = { id: string; quoteNo: string; grandTotal: string; currency: string; validUntil: Date | null; expired: boolean; shortlisted: boolean };

export async function recoveryState(tx: DbOrTx, requestId: string) {
  const r = await loadRequest(tx, requestId);
  const cancelled = await tx.select({ id: s.awards.id, awardNo: s.awards.awardNo, quotationId: s.awards.quotationId, reason: s.awards.reason, amount: s.awards.amount, currency: s.awards.currency }).from(s.awards).where(and(eq(s.awards.requestId, r.id), eq(s.awards.status, "cancelled"))).orderBy(desc(s.awards.createdAt));
  const live = await tx.select({ id: s.awards.id }).from(s.awards).where(and(eq(s.awards.requestId, r.id), eq(s.awards.status, "active")));
  const items = await tx.select({ quantity: s.requestItems.quantity, awardedQuantity: s.requestItems.awardedQuantity, closedAt: s.requestItems.closedWithoutAwardAt }).from(s.requestItems).where(eq(s.requestItems.requestId, r.id));
  const openLines = items.filter((i) => i.closedAt == null && Number(i.awardedQuantity) < Number(i.quantity)).length;
  // the buyer decides when an award was undone and something is open again: the whole request (closed, no live part)
  // or the lines the undone award held (partially awarded, other parts carry on)
  const deciding = cancelled.length > 0 && (DECIDING as readonly string[]).includes(r.status) && (r.status === "closed" ? live.length === 0 : openLines > 0);
  const cancelLog = cancelled.length ? await tx.select({ entityId: s.auditLogs.entityId, at: s.auditLogs.createdAt }).from(s.auditLogs).where(and(eq(s.auditLogs.action, "award.cancel"), inArray(s.auditLogs.entityId, cancelled.map((c) => c.id)))) : [];
  const offers: RestorableOffer[] = [];
  if (deciding) {
    const rows = await tx.select().from(s.quotations).where(and(eq(s.quotations.requestId, r.id), eq(s.quotations.status, "rejected"), eq(s.quotations.decisionReason, LOST_TO_AWARD))).orderBy(asc(s.quotations.grandTotal));
    const now = Date.now();
    const cancelledQuotes = new Set(cancelled.map((c) => c.quotationId));
    for (const q of rows) {
      if (q.excludedAt || cancelledQuotes.has(q.id)) continue;
      offers.push({ id: q.id, quoteNo: q.quoteNo, grandTotal: q.grandTotal, currency: q.currency, validUntil: q.validUntil, expired: !!q.validUntil && q.validUntil.getTime() < now, shortlisted: !!q.shortlisted });
    }
  }
  const liveOffers = Number(((await tx.execute(sql`SELECT COUNT(*) c FROM quotations WHERE requestId = ${r.id} AND status IN ('submitted','revised','shortlisted')`)) as unknown as [Array<{ c: number }>])[0][0]?.c ?? 0);
  const expiredOffers = Number(((await tx.execute(sql`SELECT COUNT(*) c FROM quotations WHERE requestId = ${r.id} AND status = 'expired'`)) as unknown as [Array<{ c: number }>])[0][0]?.c ?? 0);
  const isAuctionOrTender = r.competitionMode === "auction" || (await tx.select({ id: s.tenders.id }).from(s.tenders).where(eq(s.tenders.requestId, r.id)).limit(1)).length > 0;
  return {
    request: r,
    deciding,
    status: r.status,
    cancelledAwards: cancelled.map((c) => ({ id: c.id, awardNo: c.awardNo, reason: c.reason, amount: c.amount, currency: c.currency, cancelledAt: cancelLog.find((l) => l.entityId === c.id)?.at ?? null })),
    restorable: offers,
    liveOffers,
    expiredOffers,
    openLines,
    partial: r.status === "partially_awarded",
    /** a new deadline re-opens the competition (not for auctions and tenders, which keep their own timing) */
    canReopen: deciding && r.status === "closed" && !isAuctionOrTender,
    /** the whole request can be cancelled only while no other part is live; otherwise the open lines are ended */
    canCancel: deciding && r.status === "closed",
    canCloseRemaining: deciding && r.status === "partially_awarded",
  };
}

/** Move the chosen offers back to the comparison: valid ones as they were, lapsed ones as expired (renewal flow). */
export async function restoreOffersTx(tx: DbOrTx, a: Actor, requestId: string, quotationIds: string[], why: string) {
  const st = await recoveryState(tx, requestId);
  if (!st.deciding) throw badRequest("Offers can come back only after an award on this request was cancelled");
  const allowed = new Map(st.restorable.map((o) => [o.id, o]));
  const bad = quotationIds.filter((id) => !allowed.has(id));
  if (bad.length) throw badRequest("Only offers that lost to the cancelled award can come back; withdrawn, excluded or otherwise declined offers cannot");
  const now = Date.now();
  const back: Array<{ id: string; providerUserId: number; to: QuoteStatus }> = [];
  for (const id of quotationIds) {
    const q = (await tx.select().from(s.quotations).where(eq(s.quotations.id, id)).for("update"))[0];
    if (!q || q.status !== "rejected") continue;
    const expired = !!q.validUntil && q.validUntil.getTime() < now;
    const to: QuoteStatus = expired ? "expired" : q.shortlisted ? "shortlisted" : q.version > 1 ? "revised" : "submitted";
    await moveStatus(tx, { sm: QUOTE_SM, table: s.quotations, entityType: "quotation", id: q.id, from: "rejected", to, by: "buyer", actorUserId: a.user.id, requestId, reason: why, set: { decidedAt: null, decisionReason: null } });
    back.push({ id: q.id, providerUserId: q.providerUserId, to });
  }
  const r = st.request;
  // each provider hears only about their own offer: no other offer, price or name
  for (const b of back) {
    await notify(tx, [b.providerUserId], b.to === "expired"
      ? { type: "quote.restored", titleAr: "عاد طلب كنت قد قدّمت عليه", titleEn: "A request you offered on is open again", bodyAr: `${r.requestNo}: أُلغيت الترسية السابقة. انتهت صلاحية عرضك، وقد يطلب المشتري تمديدها.`, bodyEn: `${r.requestNo}: the earlier award was cancelled. Your offer has lapsed; the buyer may ask you to extend it.`, link: `/provider/quotes?quote=${b.id}`, dedupeKey: `restored:${b.id}:${now}` }
      : { type: "quote.restored", titleAr: "عاد عرضك إلى المقارنة", titleEn: "Your offer is back in the comparison", bodyAr: `${r.requestNo}: أُلغيت الترسية السابقة وأعاد المشتري عرضك إلى المقارنة بالأسعار والشروط نفسها. يمكنك سحبه إن لم تعد ملتزماً به.`, bodyEn: `${r.requestNo}: the earlier award was cancelled and the buyer put your offer back in the comparison, same prices and terms. You can withdraw it if you no longer stand by it.`, link: `/provider/quotes?quote=${b.id}`, priority: "high", dedupeKey: `restored:${b.id}:${now}` });
  }
  await audit(tx, { actorUserId: a.user.id, actorRole: actorLabel(a), action: "award.restore_offers", entityType: "service_request", entityId: requestId, requestId, reason: why, after: { offers: back.map((b) => ({ id: b.id, to: b.to })) } });
  return back;
}

export const awardRecoveryProcedures = {
  /** Buyer: what can be done after an award on this request was cancelled. */
  recovery: actorProcedure.input(z.object({ requestId: z.string().max(26) })).query(async ({ ctx, input }) => {
    const d = db();
    const r = await loadRequest(d, input.requestId);
    assertBuyerAccess(ctx.actor, r, "quote.view");
    const { request: _r, ...st } = await recoveryState(d, input.requestId);
    return st;
  }),

  /** Buyer: put chosen offers that lost to the cancelled award back in the comparison (never automatic). */
  restoreOffers: actorProcedure.input(z.object({ requestId: z.string().max(26), quotationIds: z.array(z.string().max(26)).min(1).max(100), confirm: z.literal(true) })).mutation(async ({ ctx, input }) => {
    const a = ctx.actor;
    rateLimit(`award:${a.user.id}`, 30, 60_000);
    return db().transaction(async (tx) => {
      const r0 = await loadRequest(tx, input.requestId);
      const rl = (await selectForUpdate<{ id: string }>(tx, sql`SELECT id FROM service_requests WHERE id = ${r0.id} FOR UPDATE`))[0];
      if (!rl) throw notFound("Request");
      assertBuyerAccess(a, r0, "quote.decide");
      await assertNoLiveRound(tx, r0.id);
      const back = await restoreOffersTx(tx, a, r0.id, [...new Set(input.quotationIds)], "Offer returned to the comparison after the award was cancelled");
      return { ok: true, restored: back.length, expired: back.filter((b) => b.to === "expired").length };
    });
  }),
};
