import { and, asc, desc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import * as s from "../../drizzle/schema";
import { router } from "../_core/trpc";
import { actorProcedure, audit, badRequest, db, forbidden, isDup, newId, notFound, notify, notifySides, rateLimit, type DbOrTx } from "./core";
import { checkBid, effectiveStatus, rankBids, type AuctionState } from "../domain/auction";
import { nextDocNo } from "../domain/docnum";
import { assertCanQuote, assertBuyerAccess, assertSameProfile } from "./quotes";
import { aliasFor } from "../domain/ids";

async function loadAuction(tx: DbOrTx, requestId: string) {
  return (await tx.select().from(s.auctions).where(eq(s.auctions.requestId, requestId)))[0] ?? null;
}
function stateOf(a: NonNullable<Awaited<ReturnType<typeof loadAuction>>>): AuctionState {
  return { status: a.status, startAt: a.startAt, endAt: a.endAt, decrementType: a.decrementType, decrementValue: a.decrementValue, minBid: a.minBid, maxBid: a.maxBid, antiSnipeEnabled: a.antiSnipeEnabled, antiSnipeWindowSec: a.antiSnipeWindowSec, antiSnipeExtendSec: a.antiSnipeExtendSec, maxExtensions: a.maxExtensions, extensionsUsed: a.extensionsUsed };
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
      return { role: "buyer" as const, status, serverNow: now, endAt: au.endAt, startAt: au.startAt, extensionsUsed: au.extensionsUsed, maxExtensions: au.maxExtensions, decrementType: au.decrementType, decrementValue: au.decrementValue, minBid: au.minBid, maxBid: au.maxBid, antiSnipe: au.antiSnipeEnabled ? { windowSec: au.antiSnipeWindowSec, extendSec: au.antiSnipeExtendSec } : null, rulesText: au.rulesText, currency: au.currency, bids: ranked.map((b) => ({ alias: aliasByUser.get(b.providerUserId) ?? "?", label: `Provider ${aliasByUser.get(b.providerUserId) ?? "?"}`, amount: b.amount, rank: b.rank, at: b.createdAt })), participants: ranked.length };
    }
    if (!a.provider) throw forbidden("No provider profile");
    const mine = await d.select().from(s.bids).where(and(eq(s.bids.requestId, r.id), eq(s.bids.providerUserId, a.user.id))).orderBy(desc(s.bids.seq));
    const active = mine.find((b) => b.status === "active") ?? null;
    const all = await d.select({ amount: s.bids.amount, providerUserId: s.bids.providerUserId, seq: s.bids.seq }).from(s.bids).where(and(eq(s.bids.requestId, r.id), eq(s.bids.status, "active")));
    const ranked = rankBids(all.map((b) => ({ ...b, createdAt: new Date(), id: "" })));
    const myRank = active ? ranked.find((x) => x.providerUserId === a.user.id)?.rank ?? null : null;
    return {
      role: "provider" as const, status, serverNow: now, endAt: au.endAt, startAt: au.startAt, extensionsUsed: au.extensionsUsed, maxExtensions: au.maxExtensions,
      decrementType: au.decrementType, decrementValue: au.decrementValue, minBid: au.minBid, maxBid: au.maxBid,
      antiSnipe: au.antiSnipeEnabled ? { windowSec: au.antiSnipeWindowSec, extendSec: au.antiSnipeExtendSec } : null, rulesText: au.rulesText, currency: au.currency,
      participants: new Set(all.map((b) => b.providerUserId)).size,
      myBest: active?.amount ?? null, myRank, bestPrice: au.showBestPrice && ranked.length ? ranked[0].amount : null,
      myHistory: mine.map((b) => ({ amount: b.amount, status: b.status, seq: b.seq, at: b.createdAt })),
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
      const existingQ = (await tx.select().from(s.quotations).where(and(eq(s.quotations.requestId, r.id), eq(s.quotations.providerUserId, a.user.id))))[0] ?? null;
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
        await tx.insert(s.quotations).values({ id: quotationId, quoteNo, requestId: r.id, providerUserId: a.user.id, providerProfileId: prov.id, providerOrgId: prov.orgId ?? null, alias, status: "submitted", version: 1, currency: r.currency, pricingModel: "fixed", subtotal: input.amount, grandTotal: input.amount, taxTotal: "0", taxSnapshot: { note: "Auction bids are tax-exclusive totals pending the awarded tax rules", computedAt: now.toISOString() }, submittedAt: now, validUntil: new Date(now.getTime() + 30 * 86400_000), forRequestVersion: r.version });
        await tx.insert(s.quotationItems).values({ id: newId(), quotationId, description: "Total auction offer", quantity: "1", unit: "lot", unitPrice: input.amount, discountPct: "0", taxRatePct: "0", lineNet: input.amount, taxAmount: "0", lineTotal: input.amount, isAlternative: false, sortOrder: 0 });
        await tx.update(s.providerProfiles).set({ quotesSubmitted: sql`${s.providerProfiles.quotesSubmitted} + 1` }).where(eq(s.providerProfiles.id, prov.id));
      } else {
        await tx.update(s.quotations).set({ subtotal: input.amount, grandTotal: input.amount, version, status: "revised", forRequestVersion: r.version }).where(eq(s.quotations.id, quotationId));
        await tx.update(s.quotationItems).set({ unitPrice: input.amount, lineNet: input.amount, lineTotal: input.amount }).where(and(eq(s.quotationItems.quotationId, quotationId), eq(s.quotationItems.sortOrder, 0)));
      }
      const prevRanked = prevActive ? rankBids((await tx.select({ amount: s.bids.amount, providerUserId: s.bids.providerUserId, seq: s.bids.seq }).from(s.bids).where(and(eq(s.bids.auctionId, auLocked.id), eq(s.bids.status, "active"))).then((rs) => rs.map((x) => ({ ...x, createdAt: new Date(), id: "" }))))) : [];
      if (prevActive) await tx.update(s.bids).set({ status: "invalid" }).where(eq(s.bids.id, prevActive.id));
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

  /** Provider requests withdrawal of the latest bid (documented, reviewed by staff). */
  requestWithdrawal: actorProcedure.input(z.object({ bidId: z.string().max(26), reason: z.string().min(10).max(500) })).mutation(async ({ ctx, input }) => {
    const a = ctx.actor;
    const d = db();
    const b = (await d.select().from(s.bids).where(eq(s.bids.id, input.bidId)))[0];
    if (!b || b.providerUserId !== a.user.id) throw notFound("Bid");
    if (b.status !== "active") throw badRequest("Bid is not active");
    const ex = await d.select().from(s.auctionWithdrawals).where(and(eq(s.auctionWithdrawals.bidId, b.id), eq(s.auctionWithdrawals.status, "requested")));
    if (!ex.length) await d.insert(s.auctionWithdrawals).values({ id: newId(), bidId: b.id, auctionId: b.auctionId, providerUserId: a.user.id, reason: input.reason });
    await audit(d, { actorUserId: a.user.id, actorRole: "provider", action: "auction.withdrawalRequest", entityType: "bid", entityId: b.id, reason: input.reason });
    return { ok: true, note: "Your request is queued for human review. A confirmed bid cannot be silently changed." };
  }),
});
