/**
 * MWV-N8 (owner decision, 28 Dec 2026): an award whose contract is not signed by both parties within 3 days of issue
 * lapses by itself, so nobody stays tied to an unsigned deal.
 *   - The buyer did not sign: the award is cancelled and the request is cancelled too (the buyer walked away).
 *   - The buyer signed, the provider did not: the award is cancelled and the request goes back to the buyer's decision
 *     (choose another offer, renew lapsed offers, re-open the same request with a new deadline, or cancel it) — FX-1.
 * Until then whoever has not signed is reminded twice a day (shared/signingDeadline.ts, signingReminderSlot).
 * Runs in the worker sweep; every step is idempotent (row locks, status re-checks, de-duplicated notices).
 */
import { and, eq, inArray, isNotNull, sql } from "drizzle-orm";
import * as s from "../../drizzle/schema";
import { audit, db, notify } from "./core";
import { moveAll, moveStatus } from "./transitions";
import { OPEN_QUOTE_STATES, QUOTE_SM, REQUEST_SM, type RequestStatus } from "../domain/statemachine";
import { SIGNING_DEADLINE_DAYS, signingOverdue, signingReminderSlot } from "../../shared/signingDeadline";

const UNSIGNED = ["issued", "signed_buyer", "signed_provider"] as const;
export const LAPSED_REASON = `The contract was not signed by both parties within ${SIGNING_DEADLINE_DAYS} days`;

export async function sweepSigning(now = new Date()): Promise<{ reminders: number; lapsed: number }> {
  const d = db();
  const rows = await d.select().from(s.contracts)
    .where(and(inArray(s.contracts.status, [...UNSIGNED]), isNotNull(s.contracts.issuedAt), isNotNull(s.contracts.awardId))).limit(500);
  let reminders = 0;
  let lapsed = 0;
  for (const c of rows) {
    if (c.buyerSignedAt && c.providerSignedAt) continue;
    if (signingOverdue(c, now)) {
      if (await lapseAward(c.id, now)) lapsed++;
      continue;
    }
    const slot = signingReminderSlot(c.issuedAt!, now);
    if (!slot) continue;
    const base = { type: "contract.sign_reminder" as const, priority: "high" as const, dedupeKey: `sign-remind:${c.id}:${slot.key}` };
    const title = slot.lastDay
      ? { titleAr: `آخر يوم للتوقيع: تُلغى الترسية خلال ${slot.hoursLeft} ساعة`, titleEn: `Last day to sign: the award lapses in ${slot.hoursLeft}h` }
      : { titleAr: "العقد بانتظار توقيعك", titleEn: "The contract is waiting for your signature" };
    const body = {
      bodyAr: `${c.contractNo}: وقّع العقد خلال ${slot.hoursLeft} ساعة. إن لم يوقّعه الطرفان خلال ${SIGNING_DEADLINE_DAYS} أيام من إصداره تُلغى الترسية تلقائياً.`,
      bodyEn: `${c.contractNo}: sign within ${slot.hoursLeft}h. If both parties have not signed within ${SIGNING_DEADLINE_DAYS} days of issue, the award lapses automatically.`,
    };
    if (!c.buyerSignedAt) { await notify(d, [c.buyerUserId], { ...base, ...title, ...body, link: `/app/contracts/${c.id}` }); reminders++; }
    if (!c.providerSignedAt) { await notify(d, [c.providerUserId], { ...base, ...title, ...body, link: `/provider/contracts/${c.id}` }); reminders++; }
  }
  return { reminders, lapsed };
}

/** Ends one overdue award. Returns false when another step got there first (signed, cancelled or started meanwhile). */
export async function lapseAward(contractId: string, now = new Date()): Promise<boolean> {
  // loaded here: deals registers routers that reach the workers (no import cycle at load time)
  const { cancelAwardTx } = await import("./deals");
  return db().transaction(async (tx) => {
    const c0 = (await tx.select({ awardId: s.contracts.awardId }).from(s.contracts).where(eq(s.contracts.id, contractId)))[0];
    if (!c0?.awardId) return false;
    // the award row first, as award.cancel and contract.sign do
    const x = (await tx.select().from(s.awards).where(eq(s.awards.id, c0.awardId)).for("update"))[0];
    if (!x || x.status !== "active") return false;
    const c = (await tx.select().from(s.contracts).where(eq(s.contracts.id, contractId)).for("update"))[0];
    if (!c || !(UNSIGNED as readonly string[]).includes(c.status) || !signingOverdue({ issuedAt: c.issuedAt!, buyerSignedAt: c.buyerSignedAt, providerSignedAt: c.providerSignedAt }, now)) return false;
    const p = (await tx.select().from(s.projects).where(eq(s.projects.awardId, x.id)))[0] ?? null;
    if (p && p.status !== "awaiting_confirmation") return false;
    const buyerSigned = Boolean(c.buyerSignedAt);
    const requestStatus = await cancelAwardTx(tx, x, c, p, { by: "system", actorUserId: null, auditRole: "system", reason: LAPSED_REASON, quiet: true });
    // the buyer did not sign: the request ends with it, unless another part of it is still awarded
    let requestCancelled = false;
    if (!buyerSigned && requestStatus === "closed") {
      const r = (await tx.select().from(s.serviceRequests).where(eq(s.serviceRequests.id, x.requestId)).for("update"))[0];
      if (r && r.status === "closed") {
        await moveStatus(tx, { sm: REQUEST_SM, table: s.serviceRequests, entityType: "service_request", id: r.id, from: r.status as RequestStatus, to: "cancelled", by: "system", requestId: r.id, reason: LAPSED_REASON });
        const open = await tx.select({ u: s.quotations.providerUserId }).from(s.quotations).where(and(eq(s.quotations.requestId, r.id), sql`${s.quotations.status} IN ('submitted','revised','shortlisted','draft')`));
        for (const from of [...OPEN_QUOTE_STATES, "draft" as const]) await moveAll(tx, { sm: QUOTE_SM, table: s.quotations, where: eq(s.quotations.requestId, r.id), from, to: "rejected", by: "system", set: { decisionReason: LAPSED_REASON } });
        await notify(tx, open.map((q) => q.u), { type: "request.cancelled", titleAr: "أُلغي الطلب", titleEn: "Request cancelled", bodyAr: `أُلغي الطلب ${r.requestNo}: لم يوقّع العميل العقد في المهلة.`, bodyEn: `Request ${r.requestNo} was cancelled: the client did not sign the contract in time.`, link: `/provider/opportunities/${r.id}` });
        requestCancelled = true;
      }
    }
    const days = SIGNING_DEADLINE_DAYS;
    if (!buyerSigned) {
      await notify(tx, [x.buyerUserId], { type: "award.lapsed", priority: "high", link: `/app/requests/${x.requestId}`,
        titleAr: "أُلغيت الترسية: لم توقّع العقد في المهلة", titleEn: "Award lapsed: you did not sign in time",
        bodyAr: `${x.awardNo}: لم توقّع العقد ${c.contractNo} خلال ${days} أيام، فأُلغيت الترسية${requestCancelled ? " وأُلغي الطلب" : ""}.`,
        bodyEn: `${x.awardNo}: contract ${c.contractNo} was not signed by you within ${days} days, so the award lapsed${requestCancelled ? " and the request was cancelled" : ""}.` });
      await notify(tx, [x.providerUserId], { type: "award.lapsed", priority: "high", link: `/provider/quotes`,
        titleAr: "أُلغيت الترسية: لم يوقّع العميل في المهلة", titleEn: "Award lapsed: the client did not sign in time",
        bodyAr: `${x.awardNo}: لم يوقّع العميل العقد ${c.contractNo} خلال ${days} أيام، فأُلغيت الترسية ولا التزام عليك.`,
        bodyEn: `${x.awardNo}: the client did not sign contract ${c.contractNo} within ${days} days, so the award lapsed; you have no obligation.` });
    } else {
      await notify(tx, [x.buyerUserId], { type: "award.lapsed", priority: "high", link: `/app/requests/${x.requestId}`,
        titleAr: "لم يوقّع المزوّد في المهلة: القرار لك", titleEn: "The provider did not sign in time: your decision",
        bodyAr: `${x.awardNo}: لم يوقّع المزوّد العقد ${c.contractNo} خلال ${days} أيام، فأُلغيت الترسية. اختر عرضاً آخر، أو أعد فتح الطلب نفسه، أو ألغِه.`,
        bodyEn: `${x.awardNo}: the provider did not sign contract ${c.contractNo} within ${days} days, so the award lapsed. Choose another offer, re-open the same request or cancel it.` });
      await notify(tx, [x.providerUserId], { type: "award.lapsed", priority: "high", link: `/provider/quotes`,
        titleAr: "أُلغيت الترسية: لم توقّع العقد في المهلة", titleEn: "Award lapsed: you did not sign in time",
        bodyAr: `${x.awardNo}: لم توقّع العقد ${c.contractNo} خلال ${days} أيام، فأُلغيت الترسية.`,
        bodyEn: `${x.awardNo}: you did not sign contract ${c.contractNo} within ${days} days, so the award lapsed.` });
    }
    await audit(tx, { actorUserId: null, actorRole: "system", action: "award.lapsed", entityType: "award", entityId: x.id, requestId: x.requestId, reason: LAPSED_REASON,
      after: { contractId: c.id, unsigned: buyerSigned ? "provider" : c.providerSignedAt ? "buyer" : "both", requestStatus: requestCancelled ? "cancelled" : requestStatus } });
    return true;
  });
}
