import { and, asc, desc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import * as s from "../../drizzle/schema";
import { router } from "../_core/trpc";
import { actorLabel, actorProcedure, audit, badRequest, db, forbidden, isDup, newId, notFound, notify, notifySides, rateLimit, staffProcedure, type DbOrTx } from "./core";
import { checkBid, effectiveStatus, rankBids, type AuctionState } from "../domain/auction";
import { nextDocNo } from "../domain/docnum";
import { assertCanQuote, assertBuyerAccess, assertSameProfile } from "./quotes";
import { aliasFor } from "../domain/ids";
import { AUCTION_QUOTE_SM, AUCTION_WITHDRAWAL_SM, BID_SM, QUOTE_SM, type QuoteStatus } from "../domain/statemachine";
import { moveStatus } from "./transitions";

async function loadAuction(tx: DbOrTx, requestId: string) {
  return (await tx.select().from(s.auctions).where(eq(s.auctions.requestId, requestId)))[0] ?? null;
}
function stateOf(a: NonNullable<Awaited<ReturnType<typeof loadAuction>>>): AuctionState {
  return { status: a.status, startAt: a.startAt, endAt: a.endAt, decrementType: a.decrementType, decrementValue: a.decrementValue, minBid: a.minBid, maxBid: a.maxBid, antiSnipeEnabled: a.antiSnipeEnabled, antiSnipeWindowSec: a.antiSnipeWindowSec, antiSnipeExtendSec: a.antiSnipeExtendSec, maxExtensions: a.maxExtensions, extensionsUsed: a.extensionsUsed };
}

const AFTER_AWARD = "The request was awarded: a bid can no longer be withdrawn. The client may cancel the award before the contract is signed; after that, a dispute applies";

/** Where an auction stands for a withdrawal: running, closed but not awarded, awarded, or cancelled. */
async function withdrawalPhase(tx: DbOrTx, au: typeof s.auctions.$inferSelect, r: typeof s.serviceRequests.$inferSelect, now = new Date()): Promise<"running" | "after_close" | "awarded" | "cancelled" | "scheduled"> {
  const awarded = (await tx.select({ id: s.awards.id }).from(s.awards).where(and(eq(s.awards.requestId, r.id), eq(s.awards.status, "active"))).limit(1)).length > 0;
  if (awarded || ["awarded", "partially_awarded", "completed"].includes(r.status)) return "awarded";
  const st = effectiveStatus(stateOf(au), now);
  if (st === "cancelled" || r.status === "cancelled") return "cancelled";
  if (st === "scheduled") return "scheduled";
  return st === "running" ? "running" : "after_close";
}

/** Provider-facing auction state. Never reveals competitors' identities or exact offers; rank + best price only per rules. */
export const auctionRouter = router({
  state: actorProcedure.input(z.object({ requestId: z.string().max(26) })).query(async ({ ctx, input }) => {
    const a = ctx.actor;
    const d = db();
    const r = (await d.select().from(s.serviceRequests).where(eq(s.serviceRequests.id, input.requestId)))[0];
    if (!r) throw notFound("Request");
    const au = await loadAuction(d, r.id);
    if (!au) throw notFound("Auction");
    const isBuyer = r.buyerUserId === a.user.id || (r.buyerOrgId ? Boolean(a.memberships.find((m) => m.orgId === r.buyerOrgId)) : false);
    const now = new Date();
    const status = effectiveStatus(stateOf(au), now);
    if (isBuyer) {
      assertBuyerAccess(a, r, "quote.view");
      const bids = await d.select().from(s.bids).where(and(eq(s.bids.requestId, r.id), eq(s.bids.status, "active")));
      const ranked = rankBids(bids.map((b) => ({ id: b.id, providerUserId: b.providerUserId, amount: b.amount, createdAt: b.createdAt, seq: b.seq })));
      const qs = await d.select({ id: s.quotations.id, providerUserId: s.quotations.providerUserId, alias: s.quotations.alias }).from(s.quotations).where(eq(s.quotations.requestId, r.id));
      const aliasByUser = new Map(qs.map((q) => [q.providerUserId, q.alias]));
      // providers whose withdrawal was approved and who have no active bid now: out of the ranking
      const approvedW = await d.select({ providerUserId: s.auctionWithdrawals.providerUserId, at: s.auctionWithdrawals.reviewedAt }).from(s.auctionWithdrawals).where(and(eq(s.auctionWithdrawals.auctionId, au.id), eq(s.auctionWithdrawals.status, "approved")));
      const activeUsers = new Set(bids.map((b) => b.providerUserId));
      const withdrawn = [...new Map(approvedW.filter((x) => !activeUsers.has(x.providerUserId)).map((x) => [x.providerUserId, { alias: aliasByUser.get(x.providerUserId) ?? "?", at: x.at }])).values()];
      return { role: "buyer" as const, status, serverNow: now, endAt: au.endAt, startAt: au.startAt, extensionsUsed: au.extensionsUsed, maxExtensions: au.maxExtensions, decrementType: au.decrementType, decrementValue: au.decrementValue, minBid: au.minBid, maxBid: au.maxBid, antiSnipe: au.antiSnipeEnabled ? { windowSec: au.antiSnipeWindowSec, extendSec: au.antiSnipeExtendSec } : null, rulesText: au.rulesText, currency: au.currency, bids: ranked.map((b) => ({ alias: aliasByUser.get(b.providerUserId) ?? "?", label: `Provider ${aliasByUser.get(b.providerUserId) ?? "?"}`, amount: b.amount, rank: b.rank, at: b.createdAt })), participants: ranked.length, withdrawn };
    }
    if (!a.provider) throw forbidden("No provider profile");
    const mine = await d.select().from(s.bids).where(and(eq(s.bids.requestId, r.id), eq(s.bids.providerUserId, a.user.id))).orderBy(desc(s.bids.seq));
    const active = mine.find((b) => b.status === "active") ?? null;
    const all = await d.select({ amount: s.bids.amount, providerUserId: s.bids.providerUserId, seq: s.bids.seq }).from(s.bids).where(and(eq(s.bids.requestId, r.id), eq(s.bids.status, "active")));
    const ranked = rankBids(all.map((b) => ({ ...b, createdAt: new Date(), id: "" })));
    const myRank = active ? ranked.find((x) => x.providerUserId === a.user.id)?.rank ?? null : null;
    const lastW = (await d.select().from(s.auctionWithdrawals).where(and(eq(s.auctionWithdrawals.auctionId, au.id), eq(s.auctionWithdrawals.providerUserId, a.user.id))).orderBy(desc(s.auctionWithdrawals.createdAt), desc(s.auctionWithdrawals.id)).limit(1))[0] ?? null;
    const phase = await withdrawalPhase(d, au, r, now);
    return {
      role: "provider" as const, status, serverNow: now, endAt: au.endAt, startAt: au.startAt, extensionsUsed: au.extensionsUsed, maxExtensions: au.maxExtensions,
      decrementType: au.decrementType, decrementValue: au.decrementValue, minBid: au.minBid, maxBid: au.maxBid,
      antiSnipe: au.antiSnipeEnabled ? { windowSec: au.antiSnipeWindowSec, extendSec: au.antiSnipeExtendSec } : null, rulesText: au.rulesText, currency: au.currency,
      participants: new Set(all.map((b) => b.providerUserId)).size,
      myBest: active?.amount ?? null, myRank, bestPrice: au.showBestPrice && ranked.length ? ranked[0].amount : null,
      myHistory: mine.map((b) => ({ amount: b.amount, status: b.status, seq: b.seq, at: b.createdAt })),
      activeBidId: active?.id ?? null,
      withdrawal: lastW ? { status: lastW.status, reason: lastW.reason, at: lastW.createdAt, reviewedAt: lastW.reviewedAt, note: lastW.decisionNote } : null,
      // a withdrawn bid comes only from an approved withdrawal; with no active bid since, the provider is out of the ranking
      outOfRanking: !active && mine.some((b) => b.status === "withdrawn"),
      // what a withdrawal request would be now: normal while running, an exception after the close, impossible after award
      withdrawalPhase: phase,
      showBestPrice: au.showBestPrice,
    };
  }),

  /**
   * Place a bid. Entirely transactional:
   *  SELECT auction FOR UPDATE → validate on server clock → insert bid → mark previous bid of same provider invalid → update quotation.
   * Idempotency: unique (auctionId, idempotencyKey); the client sends a fresh key per action (retry-safe).
   */
  bid: actorProcedure.input(z.object({ requestId: z.string().max(26), amount: z.string().regex(/^\d+(\.\d+)?$/).max(24), idempotencyKey: z.string().min(8).max(80), confirm: z.literal(true) })).mutation(async ({ ctx, input }) => {
    const a = ctx.actor;
    rateLimit(`bid:${a.user.id}`, 30, 60_000);
    const d = db();
    const out = await d.transaction(async (tx) => {
      const r = await assertCanQuote(tx, a, input.requestId, { forBid: true });
      if (r.competitionMode !== "auction") throw badRequest("This request is not an auction");
      const au = (await tx.select().from(s.auctions).where(eq(s.auctions.requestId, r.id)).limit(1));
      if (!au[0]) throw notFound("Auction");
      // row lock serializes all bids for this auction
      await tx.execute(sql`SELECT id FROM auctions WHERE id = ${au[0].id} FOR UPDATE`);
      const auLocked = (await tx.select().from(s.auctions).where(eq(s.auctions.id, au[0].id)))[0];
      const now = new Date();
      // Idempotency FIRST: replaying the same key returns the original bid, even if the rules would reject that amount now.
      const dupRows = (await tx.execute(sql`SELECT id FROM bids WHERE auctionId = ${auLocked.id} AND providerUserId = ${a.user.id} AND idempotencyKey = ${input.idempotencyKey} FOR UPDATE`)) as unknown as [Array<{ id: string }>];
      if (dupRows[0]?.length) return { duplicate: true as const };
      // Locking read: a plain SELECT inside a transaction sees the snapshot taken at the first read (MySQL/TiDB REPEATABLE READ),
      // so every read that drives the bid decision must be a current read (SELECT ... FOR UPDATE).
      const prevRows = (await tx.execute(sql`SELECT * FROM bids WHERE auctionId = ${auLocked.id} AND providerUserId = ${a.user.id} AND status = 'active' ORDER BY seq DESC LIMIT 1 FOR UPDATE`)) as unknown as [Array<typeof s.bids.$inferSelect>];
      const prevActive = prevRows[0]?.[0] ?? null;
      const res = checkBid(stateOf(auLocked), prevActive ? { providerUserId: a.user.id, amount: prevActive.amount } : null, input.amount, now);
      if (!res.ok) throw badRequest(`${res.code}: ${res.message}`);
      const prov = a.provider!;
      // a current read: a withdrawal approved while this bid waited for the auction lock has changed the offer (R5-N1)
      const existingQ = (await tx.select().from(s.quotations).where(and(eq(s.quotations.requestId, r.id), eq(s.quotations.providerUserId, a.user.id))).for("update"))[0] ?? null;
      assertSameProfile(a, existingQ);
      let quotationId = existingQ?.id;
      const seqRow = (await tx.execute(sql`SELECT seq FROM bids WHERE auctionId = ${auLocked.id} ORDER BY seq DESC LIMIT 1 FOR UPDATE`)) as unknown as [Array<{ seq: number }>];
      const seq = Number(seqRow[0]?.[0]?.seq ?? 0) + 1;
      const version = (existingQ?.version ?? 0) + 1;
      if (!quotationId) {
        quotationId = newId();
        const usedAliases = new Set((await tx.select({ alias: s.quotations.alias }).from(s.quotations).where(eq(s.quotations.requestId, r.id))).map((x) => x.alias));
        let alias = aliasFor(0);
        for (let i = 0; i < 2000; i++) { alias = aliasFor(i); if (!usedAliases.has(alias)) break; }
        const quoteNo = await nextDocNo(tx, "LAB-QTN");
        await tx.insert(s.quotations).values({ id: quotationId, quoteNo, requestId: r.id, providerUserId: a.user.id, providerProfileId: prov.id, providerOrgId: prov.orgId ?? null, alias, status: "submitted", version: 1, currency: r.currency, pricingModel: "fixed", paymentPlan: r.paymentPlan ?? null, subtotal: input.amount, grandTotal: input.amount, taxTotal: "0", taxSnapshot: { note: "Auction bids are tax-exclusive totals pending the awarded tax rules", computedAt: now.toISOString() }, submittedAt: now, validUntil: new Date(now.getTime() + 30 * 86400_000), forRequestVersion: r.version });
        await tx.insert(s.quotationItems).values({ id: newId(), quotationId, description: "Total auction offer", quantity: "1", unit: "lot", unitPrice: input.amount, discountPct: "0", taxRatePct: "0", lineNet: input.amount, taxAmount: "0", lineTotal: input.amount, isAlternative: false, sortOrder: 0 });
        await tx.update(s.providerProfiles).set({ quotesSubmitted: sql`${s.providerProfiles.quotesSubmitted} + 1` }).where(eq(s.providerProfiles.id, prov.id));
      } else {
        await moveStatus(tx, { sm: AUCTION_QUOTE_SM, table: s.quotations, entityType: "quotation", id: quotationId, from: existingQ!.status as QuoteStatus, to: "revised", by: "provider", actorUserId: a.user.id, requestId: r.id, set: { subtotal: input.amount, grandTotal: input.amount, version, forRequestVersion: r.version } });
        await tx.update(s.quotationItems).set({ unitPrice: input.amount, lineNet: input.amount, lineTotal: input.amount }).where(and(eq(s.quotationItems.quotationId, quotationId), eq(s.quotationItems.sortOrder, 0)));
      }
      const prevRanked = prevActive ? rankBids((await tx.select({ amount: s.bids.amount, providerUserId: s.bids.providerUserId, seq: s.bids.seq }).from(s.bids).where(and(eq(s.bids.auctionId, auLocked.id), eq(s.bids.status, "active"))).then((rs) => rs.map((x) => ({ ...x, createdAt: new Date(), id: "" }))))) : [];
      if (prevActive) await moveStatus(tx, { sm: BID_SM, table: s.bids, entityType: "bid", id: prevActive.id, from: "active", to: "invalid", by: "provider", actorUserId: a.user.id, requestId: r.id });
      const bidId = newId();
      try {
        await tx.insert(s.bids).values({ id: bidId, auctionId: auLocked.id, requestId: r.id, quotationId, providerUserId: a.user.id, amount: input.amount, seq, status: "active", idempotencyKey: input.idempotencyKey });
      } catch (e) {
        if (isDup(e)) return { duplicate: true as const };
        throw e;
      }
      const after = await tx.select({ amount: s.bids.amount, providerUserId: s.bids.providerUserId, seq: s.bids.seq }).from(s.bids).where(and(eq(s.bids.auctionId, auLocked.id), eq(s.bids.status, "active")));
      const ranked = rankBids(after.map((x) => ({ ...x, createdAt: new Date(), id: "" })));
      const newRank = ranked.find((x) => x.providerUserId === a.user.id)?.rank ?? null;
      let extension: { newEndAt: Date } | undefined;
      if (res.ok && res.extension) {
        extension = res.extension;
        await tx.update(s.auctions).set({ endAt: extension.newEndAt, extensionsUsed: auLocked.extensionsUsed + 1 }).where(eq(s.auctions.id, auLocked.id));
        // the request's offers deadline follows the auction end, so every page and the closing job see the extension
        await tx.update(s.serviceRequests).set({ quotesDeadline: extension.newEndAt }).where(and(eq(s.serviceRequests.id, r.id), sql`${s.serviceRequests.quotesDeadline} < ${extension.newEndAt}`));
        await tx.insert(s.auctionExtensions).values({ id: newId(), auctionId: auLocked.id, previousEndAt: auLocked.endAt, newEndAt: extension.newEndAt, triggeredByBidId: bidId });
        await notifySides(tx, { buyers: [r.buyerUserId], providers: ranked.map((x) => x.providerUserId) }, { type: "auction.extended", titleEn: "Auction extended", titleAr: "تم تمديد المزاد", bodyEn: `Auction ${r.requestNo} was extended by the anti-sniping rule to ${extension.newEndAt.toISOString()}.`, bodyAr: `مُدّد المزاد ${r.requestNo} وفق قاعدة التمديد حتى ${extension.newEndAt.toISOString()}.`, dedupeKey: `auext:${auLocked.id}:${auLocked.extensionsUsed + 1}` }, { buyer: `/app/requests/${r.id}`, provider: `/provider/opportunities/${r.id}` });
        await audit(tx, { actorUserId: a.user.id, actorRole: "provider", action: "auction.extension", entityType: "auction", entityId: auLocked.id, after: { newEndAt: extension.newEndAt } });
      }
      // notify providers whose rank got worse (without revealing amounts of others)
      if (prevRanked.length) {
        const prevRank = new Map(prevRanked.map((x) => [x.providerUserId, x.rank]));
        for (const x of ranked) {
          if (x.providerUserId === a.user.id) continue;
          const before = prevRank.get(x.providerUserId);
          if (before !== undefined && x.rank > before) await notify(tx, [x.providerUserId], { type: "auction.rank_changed", titleEn: "Your rank changed", titleAr: "تغيّر ترتيبك", bodyEn: `You are now #${x.rank} in auction ${r.requestNo}. Consider a lower offer before the close.`, bodyAr: `ترتيبك الآن #${x.rank} في المزاد ${r.requestNo}. يمكنك تقديم عرض أقل قبل الإغلاق.`, link: `/provider/opportunities/${r.id}`, dedupeKey: `rank:${auLocked.id}:${x.providerUserId}:${x.rank}` });
        }
      }
      await notify(tx, [r.buyerUserId], { type: "auction.bid", titleEn: "New bid", titleAr: "مزايدة جديدة", bodyEn: `A new bid of ${input.amount} ${r.currency} was placed on ${r.requestNo}.`, bodyAr: `مزايدة جديدة بمبلغ ${input.amount} ${r.currency} على ${r.requestNo}.`, link: `/app/requests/${r.id}`, dedupeKey: `aubid:${auLocked.id}:${seq}` });
      await audit(tx, { actorUserId: a.user.id, actorRole: "provider", action: "auction.bid", entityType: "bid", entityId: bidId, after: { amount: input.amount, rank: newRank } });
      return { duplicate: false as const, bidId, seq, rank: newRank, endAt: extension?.newEndAt ?? auLocked.endAt, extended: Boolean(extension), serverNow: now };
    });
    if ("duplicate" in out && out.duplicate) {
      const prev = await d.select().from(s.bids).where(and(eq(s.bids.auctionId, (await loadAuction(d, input.requestId))!.id), eq(s.bids.providerUserId, a.user.id), eq(s.bids.idempotencyKey, input.idempotencyKey)));
      return { ok: true as const, duplicate: true, amount: prev[0]?.amount ?? input.amount };
    }
    return { ok: true as const, duplicate: false, bidId: out.bidId, rank: out.rank, endAt: out.endAt, extended: out.extended, serverNow: out.serverNow };
  }),

  /**
   * Provider asks to withdraw their active bid (platform rules, see the terms: "bid withdrawal in reverse auctions").
   * While the auction runs: any documented reason. After the close and before any award: only as an exception, with a
   * justified reason, for an authorised staff member to weigh. After an award: refused (award / contract cancellation applies).
   * Nothing is deleted: the request, its reason and the staff decision stay on record.
   */
  requestWithdrawal: actorProcedure.input(z.object({ bidId: z.string().max(26), reason: z.string().trim().min(10).max(500) })).mutation(async ({ ctx, input }) => {
    const a = ctx.actor;
    const d = db();
    return d.transaction(async (tx) => {
      const b = (await tx.select().from(s.bids).where(eq(s.bids.id, input.bidId)))[0];
      if (!b || b.providerUserId !== a.user.id) throw notFound("Bid");
      await tx.execute(sql`SELECT id FROM auctions WHERE id = ${b.auctionId} FOR UPDATE`);
      const au = (await tx.select().from(s.auctions).where(eq(s.auctions.id, b.auctionId)))[0];
      const r = (await tx.select().from(s.serviceRequests).where(eq(s.serviceRequests.id, b.requestId)))[0];
      if (b.status !== "active") throw badRequest("Bid is not active");
      const phase = await withdrawalPhase(tx, au, r);
      if (phase === "awarded") throw badRequest(AFTER_AWARD);
      if (phase === "cancelled") throw badRequest("The auction was cancelled");
      if (phase === "after_close" && input.reason.length < 30) throw badRequest("After the auction closes a withdrawal is an exception: explain the justified reason (at least 30 characters)");
      const ex = await tx.select({ id: s.auctionWithdrawals.id }).from(s.auctionWithdrawals).where(and(eq(s.auctionWithdrawals.auctionId, au.id), eq(s.auctionWithdrawals.providerUserId, a.user.id), eq(s.auctionWithdrawals.status, "requested")));
      if (ex.length) throw badRequest("A withdrawal request for this auction is already waiting for review");
      const id = newId();
      await tx.insert(s.auctionWithdrawals).values({ id, bidId: b.id, auctionId: b.auctionId, providerUserId: a.user.id, reason: input.reason });
      await audit(tx, { actorUserId: a.user.id, actorRole: "provider", action: "auction.withdrawalRequest", entityType: "bid", entityId: b.id, requestId: r.id, reason: input.reason, after: { phase } });
      return { ok: true, id, phase, note: "Your request is queued for review by an authorised staff member. Until then your bid stays in the ranking." };
    });
  }),

  /** Staff: bid withdrawal requests, newest first, with what the reviewer needs to weigh (phase, offer validity, award). */
  withdrawals: staffProcedure("moderation.manage").input(z.object({ status: z.enum(["requested", "approved", "rejected", "all"]).default("requested") })).query(async ({ input }) => {
    const d = db();
    const rows = await d.select({ w: s.auctionWithdrawals, b: s.bids, au: s.auctions, r: s.serviceRequests, q: s.quotations })
      .from(s.auctionWithdrawals)
      .innerJoin(s.bids, eq(s.bids.id, s.auctionWithdrawals.bidId))
      .innerJoin(s.auctions, eq(s.auctions.id, s.auctionWithdrawals.auctionId))
      .innerJoin(s.serviceRequests, eq(s.serviceRequests.id, s.auctions.requestId))
      .leftJoin(s.quotations, eq(s.quotations.id, s.bids.quotationId))
      .where(input.status === "all" ? undefined : eq(s.auctionWithdrawals.status, input.status))
      .orderBy(desc(s.auctionWithdrawals.createdAt)).limit(200);
    const now = new Date();
    const out = [];
    for (const x of rows) {
      const active = await d.select({ amount: s.bids.amount, providerUserId: s.bids.providerUserId, seq: s.bids.seq }).from(s.bids).where(and(eq(s.bids.auctionId, x.au.id), eq(s.bids.status, "active")));
      const rank = rankBids(active.map((v) => ({ ...v, createdAt: new Date(), id: "" }))).find((v) => v.providerUserId === x.w.providerUserId)?.rank ?? null;
      out.push({
        id: x.w.id, status: x.w.status, reason: x.w.reason, createdAt: x.w.createdAt, reviewedAt: x.w.reviewedAt, decisionNote: x.w.decisionNote, reviewedByUserId: x.w.reviewedByUserId,
        providerUserId: x.w.providerUserId, alias: x.q?.alias ?? null, bidAmount: x.b.amount, bidStatus: x.b.status, currency: x.au.currency, rank,
        auctionNo: x.au.auctionNo, requestId: x.r.id, requestNo: x.r.requestNo, title: x.r.title, auctionEndAt: x.au.endAt,
        afterClose: x.w.createdAt.getTime() >= x.au.endAt.getTime(),
        phaseNow: await withdrawalPhase(d, x.au, x.r, now), offerValidUntil: x.q?.validUntil ?? null,
      });
    }
    return out;
  }),

  /**
   * Staff decision on a withdrawal request. Approval takes the provider's bid out of the ranking (earlier bids are not
   * restored); the ranking is recomputed from the remaining active bids; the provider may bid again while the auction is
   * open. After the close (before award) approval is an exception and needs a written justification. Both sides are told.
   */
  decideWithdrawal: staffProcedure("moderation.manage").input(z.object({ id: z.string().max(26), approve: z.boolean(), note: z.string().trim().max(500).optional() })).mutation(async ({ ctx, input }) => {
    const d = db();
    return d.transaction(async (tx) => {
      const w0 = (await tx.select().from(s.auctionWithdrawals).where(eq(s.auctionWithdrawals.id, input.id)))[0];
      if (!w0) throw notFound("Withdrawal request");
      // same lock as bidding: a decision and a bid on this auction never interleave
      await tx.execute(sql`SELECT id FROM auctions WHERE id = ${w0.auctionId} FOR UPDATE`);
      const w = ((await tx.execute(sql`SELECT * FROM auction_withdrawals WHERE id = ${input.id} FOR UPDATE`)) as unknown as [Array<typeof s.auctionWithdrawals.$inferSelect>])[0][0];
      if (w.status !== "requested") throw badRequest("This withdrawal request was already decided");
      const au = (await tx.select().from(s.auctions).where(eq(s.auctions.id, w.auctionId)))[0];
      const r = (await tx.select().from(s.serviceRequests).where(eq(s.serviceRequests.id, au.requestId)))[0];
      const note = input.note?.trim() || null;
      const staffId = ctx.actor.user.id;
      if (!input.approve) {
        if (!note || note.length < 5) throw badRequest("Write the reason for rejecting the withdrawal");
        await moveStatus(tx, { sm: AUCTION_WITHDRAWAL_SM, table: s.auctionWithdrawals, entityType: "auction_withdrawal", id: w.id, from: "requested", to: "rejected", by: "admin", actorUserId: staffId, auditRole: actorLabel(ctx.actor), requestId: r.id, set: { reviewedByUserId: staffId, reviewedAt: new Date(), decisionNote: note } });
        await notify(tx, [w.providerUserId], { type: "auction.withdrawal_rejected", titleAr: "رُفض طلب سحب مزايدتك", titleEn: "Your bid withdrawal was rejected", bodyAr: `${r.requestNo}: تبقى مزايدتك سارية في الترتيب. السبب: ${note}`, bodyEn: `${r.requestNo}: your bid stays in the ranking. Reason: ${note}`, link: `/provider/opportunities/${r.id}` });
        await notify(tx, [r.buyerUserId], { type: "auction.withdrawal_decided", titleAr: "قرار على طلب سحب مزايدة", titleEn: "Decision on a bid withdrawal request", bodyAr: `${r.requestNo}: رُفض طلب سحب مزايدة، ويبقى الترتيب كما هو.`, bodyEn: `${r.requestNo}: a bid withdrawal request was rejected; the ranking is unchanged.`, link: `/app/requests/${r.id}` });
        await audit(tx, { actorUserId: staffId, actorRole: actorLabel(ctx.actor), action: "auction.withdrawal.reject", entityType: "auction_withdrawal", entityId: w.id, requestId: r.id, reason: note });
        return { ok: true, status: "rejected" as const };
      }
      const phase = await withdrawalPhase(tx, au, r);
      if (phase === "awarded") throw badRequest(AFTER_AWARD);
      if (phase === "cancelled") throw badRequest("The auction was cancelled");
      if (phase === "after_close" && (!note || note.length < 20)) throw badRequest("Approving after the close is an exception: record the justification, having weighed the offer validity and the other parties (at least 20 characters)");
      // R5: a current read (FOR UPDATE). The first plain read above fixed this transaction's snapshot before it waited
      // for the auction lock, so a plain read here could still see the bid as active after the provider replaced it,
      // and the approval would then withdraw the newer bid too (scenario 68, seen intermittently).
      const bid = (await tx.select().from(s.bids).where(eq(s.bids.id, w.bidId)).for("update"))[0];
      if (bid.status !== "active") throw badRequest("The provider has placed a newer bid since this request; it no longer applies. Reject it with a note.");
      const before = rankBids((await tx.select({ amount: s.bids.amount, providerUserId: s.bids.providerUserId, seq: s.bids.seq }).from(s.bids).where(and(eq(s.bids.auctionId, au.id), eq(s.bids.status, "active"))).for("update")).map((v) => ({ ...v, createdAt: new Date(), id: "" })));
      const staff = { by: "admin" as const, actorUserId: staffId, auditRole: actorLabel(ctx.actor), requestId: r.id };
      await moveStatus(tx, { sm: BID_SM, table: s.bids, entityType: "bid", id: bid.id, from: "active", to: "withdrawn", ...staff });
      const q = (await tx.select({ status: s.quotations.status }).from(s.quotations).where(eq(s.quotations.id, bid.quotationId)).for("update"))[0];
      // the withdrawal is the provider's own (asked by them, granted by staff): QUOTE_SM's provider move, staff in the audit
      await moveStatus(tx, { sm: QUOTE_SM, table: s.quotations, entityType: "quotation", id: bid.quotationId, from: q.status as QuoteStatus, to: "withdrawn", ...staff, by: "provider", set: { withdrawnReason: w.reason } });
      await moveStatus(tx, { sm: AUCTION_WITHDRAWAL_SM, table: s.auctionWithdrawals, entityType: "auction_withdrawal", id: w.id, from: "requested", to: "approved", ...staff, set: { reviewedByUserId: staffId, reviewedAt: new Date(), decisionNote: note } });
      const after = rankBids((await tx.select({ amount: s.bids.amount, providerUserId: s.bids.providerUserId, seq: s.bids.seq }).from(s.bids).where(and(eq(s.bids.auctionId, au.id), eq(s.bids.status, "active"))).for("update")).map((v) => ({ ...v, createdAt: new Date(), id: "" })));
      const alias = (await tx.select({ alias: s.quotations.alias }).from(s.quotations).where(eq(s.quotations.id, bid.quotationId)))[0]?.alias ?? "?";
      const open = phase === "running";
      await notify(tx, [w.providerUserId], { type: "auction.withdrawal_approved", titleAr: "اعتُمد سحب مزايدتك", titleEn: "Your bid withdrawal was approved", bodyAr: `${r.requestNo}: أصبحت خارج الترتيب، ولم تُستعد مزايداتك السابقة.${open ? " يمكنك تقديم مزايدة جديدة ما دام المزاد مفتوحاً." : ""}${note ? ` ملاحظة: ${note}` : ""}`, bodyEn: `${r.requestNo}: you are out of the ranking and your earlier bids were not restored.${open ? " You may place a new bid while the auction is open." : ""}${note ? ` Note: ${note}` : ""}`, link: `/provider/opportunities/${r.id}` });
      await notify(tx, [r.buyerUserId], { type: "auction.withdrawal_decided", titleAr: "سُحبت مزايدة وأُعيد الترتيب", titleEn: "A bid was withdrawn and the ranking recomputed", bodyAr: `${r.requestNo}: سُحبت مزايدة مقدم الخدمة ${alias} بموافقة المنصة، وأُعيد احتساب الترتيب.`, bodyEn: `${r.requestNo}: Provider ${alias}'s bid was withdrawn with the platform's approval and the ranking was recomputed.`, link: `/app/requests/${r.id}` });
      // others whose position improved are told, without amounts or names
      const prev = new Map(before.map((v) => [v.providerUserId, v.rank]));
      for (const v of after) {
        const was = prev.get(v.providerUserId);
        if (was !== undefined && v.rank < was) await notify(tx, [v.providerUserId], { type: "auction.rank_changed", titleAr: "تغيّر ترتيبك", titleEn: "Your rank changed", bodyAr: `ترتيبك الآن #${v.rank} في ${r.requestNo} بعد سحب مزايدة.`, bodyEn: `You are now #${v.rank} in ${r.requestNo} after a bid was withdrawn.`, link: `/provider/opportunities/${r.id}` });
      }
      await audit(tx, { actorUserId: staffId, actorRole: actorLabel(ctx.actor), action: "auction.withdrawal.approve", entityType: "auction_withdrawal", entityId: w.id, requestId: r.id, reason: note, before: { bidId: bid.id, amount: bid.amount, rank: before.find((v) => v.providerUserId === w.providerUserId)?.rank ?? null }, after: { phase, ranking: after.map((v) => ({ rank: v.rank, providerUserId: v.providerUserId })) } });
      return { ok: true, status: "approved" as const, phase };
    });
  }),
});
