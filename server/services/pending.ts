/**
 * "Waiting for you": one list of the things that need the signed-in user's action, gathered from the existing
 * tables (no new state). Buyer side covers requests, contracts, deliveries, invoices and maintenance; provider side
 * covers final-offer invitations, revisions, contracts, starting work, visits and maintenance billing.
 * Items are the user's own (buyerUserId / providerUserId); organization-wide approvals stay in the company workspace.
 * Paths are relative: the client prefixes /app for buyer items and the provider workspace base for provider items.
 */
import { and, eq, inArray, sql } from "drizzle-orm";
import * as s from "../../drizzle/schema";
import { router } from "../_core/trpc";
import { actorProcedure, db } from "./core";
import { billingSchedule, periodStarted } from "./maintenance";

export type PendingKind =
  | "sign_contract" | "decide_offers" | "accept_delivery" | "approve_plan" | "confirm_visit" | "pay_invoice"
  | "final_offer" | "reconfirm_quote" | "start_work" | "visit_due" | "callout" | "plan_declined" | "invoice_period";

export type PendingItem = {
  key: string;
  kind: PendingKind;
  side: "buyer" | "provider";
  priority: "high" | "normal";
  title: string;
  ref: string | null;
  dueAt: Date | null;
  path: string;
  /** small kind-specific facts for the label (counts, amounts) */
  meta?: Record<string, string | number | boolean | null>;
};

const ACTIVE_Q = sql`('submitted','revised','shortlisted')`;
const LIMIT = 50;

export async function pendingFor(userId: number, now = new Date()): Promise<PendingItem[]> {
  const d = db();
  const items: PendingItem[] = [];
  const soon = new Date(now.getTime() + 7 * 86400_000);

  const [bContracts, bRequests, bDeliveries, bInvoices, pContracts, pStart, pReconfirm] = await Promise.all([
    d.select({ id: s.contracts.id, no: s.contracts.contractNo, at: s.contracts.issuedAt, title: s.serviceRequests.title }).from(s.contracts).innerJoin(s.serviceRequests, eq(s.serviceRequests.id, s.contracts.requestId)).where(and(eq(s.contracts.buyerUserId, userId), inArray(s.contracts.status, ["issued", "signed_provider"]))).limit(LIMIT),
    d.select({ id: s.serviceRequests.id, no: s.serviceRequests.requestNo, title: s.serviceRequests.title, closedAt: s.serviceRequests.closedAt, offers: sql<number>`(SELECT COUNT(*) FROM quotations q WHERE q.requestId = service_requests.id AND q.status IN ${ACTIVE_Q})`, liveRound: sql<number>`(SELECT COUNT(*) FROM final_offer_rounds f WHERE f.requestId = service_requests.id AND f.status = 'open' AND f.deadline > ${now})` })
      .from(s.serviceRequests).where(and(eq(s.serviceRequests.buyerUserId, userId), eq(s.serviceRequests.status, "closed"))).limit(LIMIT),
    d.select({ id: s.projects.id, no: s.projects.projectNo, title: s.projects.title, at: s.projects.updatedAt }).from(s.projects).where(and(eq(s.projects.buyerUserId, userId), eq(s.projects.status, "awaiting_acceptance"))).limit(LIMIT),
    d.select().from(s.invoices).where(and(eq(s.invoices.buyerUserId, userId), inArray(s.invoices.status, ["issued", "pending", "partially_paid", "overdue"]))).limit(LIMIT),
    d.select({ id: s.contracts.id, no: s.contracts.contractNo, at: s.contracts.issuedAt, title: s.serviceRequests.title }).from(s.contracts).innerJoin(s.serviceRequests, eq(s.serviceRequests.id, s.contracts.requestId)).where(and(eq(s.contracts.providerUserId, userId), inArray(s.contracts.status, ["issued", "signed_buyer"]))).limit(LIMIT),
    d.select({ id: s.projects.id, no: s.projects.projectNo, title: s.projects.title, start: s.projects.startDate }).from(s.projects).where(and(eq(s.projects.providerUserId, userId), eq(s.projects.status, "scheduled"))).limit(LIMIT),
    d.select({ id: s.quotations.id, no: s.quotations.quoteNo, title: s.serviceRequests.title, deadline: s.serviceRequests.quotesDeadline }).from(s.quotations).innerJoin(s.serviceRequests, eq(s.serviceRequests.id, s.quotations.requestId))
      .where(and(eq(s.quotations.providerUserId, userId), eq(s.quotations.needsReconfirmation, true), sql`${s.quotations.status} IN ${ACTIVE_Q}`, inArray(s.serviceRequests.status, ["published", "closed"]))).limit(LIMIT),
  ]);

  for (const c of bContracts) items.push({ key: `bc:${c.id}`, kind: "sign_contract", side: "buyer", priority: "high", title: c.title, ref: c.no, dueAt: null, path: `contracts/${c.id}` });
  for (const r of bRequests) if (Number(r.offers) > 0 && Number(r.liveRound) === 0) items.push({ key: `br:${r.id}`, kind: "decide_offers", side: "buyer", priority: "normal", title: r.title, ref: r.no, dueAt: null, path: `requests/${r.id}`, meta: { offers: Number(r.offers) } });
  for (const p of bDeliveries) items.push({ key: `bd:${p.id}`, kind: "accept_delivery", side: "buyer", priority: "high", title: p.title, ref: p.no, dueAt: null, path: `projects/${p.id}` });
  for (const i of bInvoices) {
    const overdue = i.status === "overdue" || (i.dueDate != null && i.dueDate.getTime() < now.getTime());
    items.push({ key: `bi:${i.id}`, kind: "pay_invoice", side: "buyer", priority: overdue ? "high" : "normal", title: i.invoiceNo, ref: i.invoiceNo, dueAt: i.dueDate, path: `invoices/${i.id}`, meta: { amount: String(Number(i.total) - Number(i.amountPaid)), currency: i.currency, overdue } });
  }
  for (const c of pContracts) items.push({ key: `pc:${c.id}`, kind: "sign_contract", side: "provider", priority: "high", title: c.title, ref: c.no, dueAt: null, path: `contracts/${c.id}` });
  for (const p of pStart) items.push({ key: `ps:${p.id}`, kind: "start_work", side: "provider", priority: "normal", title: p.title, ref: p.no, dueAt: p.start, path: `projects/${p.id}` });
  for (const q of pReconfirm) items.push({ key: `pq:${q.id}`, kind: "reconfirm_quote", side: "provider", priority: "high", title: q.title, ref: q.no, dueAt: q.deadline, path: `quotes?quote=${q.id}` });

  // final-offer invitations still unanswered
  const myQuotes = await d.select({ id: s.quotations.id, requestId: s.quotations.requestId, no: s.quotations.quoteNo }).from(s.quotations).where(and(eq(s.quotations.providerUserId, userId), sql`${s.quotations.status} IN ${ACTIVE_Q}`)).limit(500);
  if (myQuotes.length) {
    const rounds = await d.select().from(s.finalOfferRounds).where(and(inArray(s.finalOfferRounds.requestId, [...new Set(myQuotes.map((q) => q.requestId))]), eq(s.finalOfferRounds.status, "open"), sql`${s.finalOfferRounds.deadline} > ${now}`));
    if (rounds.length) {
      const answered = await d.select({ roundId: s.finalOfferResponses.roundId, q: s.finalOfferResponses.quotationId }).from(s.finalOfferResponses).where(inArray(s.finalOfferResponses.roundId, rounds.map((r) => r.id)));
      const titles = await d.select({ id: s.serviceRequests.id, title: s.serviceRequests.title }).from(s.serviceRequests).where(inArray(s.serviceRequests.id, rounds.map((r) => r.requestId)));
      for (const r of rounds) for (const q of myQuotes) {
        if (q.requestId !== r.requestId || !((r.quotationIds as string[]) ?? []).includes(q.id) || answered.some((x) => x.roundId === r.id && x.q === q.id)) continue;
        items.push({ key: `pf:${r.id}:${q.id}`, kind: "final_offer", side: "provider", priority: "high", title: titles.find((t) => t.id === r.requestId)?.title ?? q.no, ref: q.no, dueAt: r.deadline, path: `quotes?quote=${q.id}` });
      }
    }
  }

  // maintenance: plans and visits on projects where I am the buyer or the provider
  const projects = await d.select({ id: s.projects.id, no: s.projects.projectNo, title: s.projects.title, status: s.projects.status, buyerUserId: s.projects.buyerUserId, providerUserId: s.projects.providerUserId, contractId: s.projects.contractId })
    .from(s.projects).where(and(sql`(${s.projects.buyerUserId} = ${userId} OR ${s.projects.providerUserId} = ${userId})`, sql`EXISTS (SELECT 1 FROM maintenance_plans m WHERE m.projectId = projects.id)`)).limit(200);
  if (projects.length) {
    const plans = await d.select().from(s.maintenancePlans).where(inArray(s.maintenancePlans.projectId, projects.map((p) => p.id)));
    const live = plans.filter((p) => p.status === "active");
    const visits = live.length ? await d.select().from(s.maintenanceVisits).where(and(inArray(s.maintenanceVisits.planId, live.map((p) => p.id)), inArray(s.maintenanceVisits.status, ["scheduled", "missed", "done"]))) : [];
    for (const pl of plans) {
      const p = projects.find((x) => x.id === pl.projectId)!;
      const asBuyer = p.buyerUserId === userId, asProvider = p.providerUserId === userId;
      if (pl.status === "proposed" && asBuyer) items.push({ key: `ma:${pl.id}`, kind: "approve_plan", side: "buyer", priority: "high", title: p.title, ref: p.no, dueAt: null, path: `projects/${p.id}?tab=maintenance` });
      if (pl.status === "declined" && asProvider && !plans.some((x) => x.projectId === pl.projectId && x.createdAt > pl.createdAt)) items.push({ key: `md:${pl.id}`, kind: "plan_declined", side: "provider", priority: "normal", title: p.title, ref: p.no, dueAt: null, path: `projects/${p.id}?tab=maintenance`, meta: { note: pl.decisionNote } });
      if (pl.status !== "active") continue;
      for (const v of visits.filter((x) => x.planId === pl.id)) {
        if (v.status === "done" && asBuyer) items.push({ key: `mc:${v.id}`, kind: "confirm_visit", side: "buyer", priority: "normal", title: p.title, ref: p.no, dueAt: v.doneAt, path: `projects/${p.id}?tab=maintenance`, meta: { seq: v.seq } });
        if (asProvider && (v.status === "missed" || (v.status === "scheduled" && v.dueDate <= soon))) {
          const call = v.kind === "callout";
          items.push({ key: `mv:${v.id}`, kind: call ? "callout" : "visit_due", side: "provider", priority: call || v.status === "missed" || v.buyerNote ? "high" : "normal", title: p.title, ref: p.no, dueAt: v.dueDate, path: `projects/${p.id}?tab=maintenance`, meta: { seq: v.seq, missed: v.status === "missed", returned: Boolean(v.buyerNote) } });
        }
      }
      if (asProvider && ["in_progress", "awaiting_acceptance", "completed"].includes(p.status)) {
        const contract = (await d.select({ total: s.contracts.total, currency: s.contracts.currency }).from(s.contracts).where(eq(s.contracts.id, p.contractId)).limit(1))[0];
        if (!contract) continue;
        const done = new Set((await d.select({ n: s.invoices.maintenancePeriod }).from(s.invoices).where(and(eq(s.invoices.projectId, p.id), sql`${s.invoices.maintenancePeriod} IS NOT NULL`, sql`${s.invoices.status} <> 'cancelled'`))).map((x) => x.n));
        for (const b of billingSchedule(pl, contract.total)) {
          if (!periodStarted(b.from, now) || done.has(b.period)) continue;
          items.push({ key: `mi:${pl.id}:${b.period}`, kind: "invoice_period", side: "provider", priority: "normal", title: p.title, ref: p.no, dueAt: b.from, path: `projects/${p.id}?tab=maintenance`, meta: { period: b.period, amount: b.amount, currency: contract.currency } });
        }
      }
    }
  }

  const rank = (i: PendingItem) => (i.priority === "high" ? 0 : 1);
  return items.sort((a, b) => rank(a) - rank(b) || (a.dueAt?.getTime() ?? Infinity) - (b.dueAt?.getTime() ?? Infinity));
}

export const pendingRouter = router({
  list: actorProcedure.query(async ({ ctx }) => {
    const items = await pendingFor(ctx.actor.user.id);
    return { items, counts: { buyer: items.filter((i) => i.side === "buyer").length, provider: items.filter((i) => i.side === "provider").length, high: items.filter((i) => i.priority === "high").length } };
  }),
});
