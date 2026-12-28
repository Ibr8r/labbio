/**
 * "Waiting for you": one list of the things that need the signed-in user's action, gathered from the existing
 * tables (no new state). Buyer side covers requests, contracts, deliveries, invoices and maintenance; provider side
 * covers final-offer invitations, revisions, contracts, starting work, visits and maintenance billing.
 * Items are the user's own (buyerUserId / providerUserId); organization-wide approvals stay in the company workspace.
 * Paths are relative: the client prefixes /app for buyer items and the provider workspace base for provider items.
 */
import { approvalActions } from "./requests";
import { creditedFor, invoiceBalance } from "./credits";
import { and, eq, inArray, sql } from "drizzle-orm";
import * as s from "../../drizzle/schema";
import { router } from "../_core/trpc";
import { actorProcedure, db, type Actor } from "./core";
import { orgCan, type OrgCapability } from "../domain/permissions";
import type { AnyColumn } from "drizzle-orm";
import { decidesAs } from "./approvalDelegation";
import { billingSchedule, periodStarted } from "./maintenance";
import { prefetchLinkOwners, providerLinkFor, scopeFor } from "./notifyScope";
import { noOfferAlertDue } from "../../shared/noOffers";

export type PendingKind =
  | "sign_contract" | "decide_offers" | "accept_delivery" | "accept_milestone" | "approve_plan" | "confirm_visit" | "pay_invoice"
  | "final_offer" | "reconfirm_quote" | "extend_quote" | "warranty_claim" | "confirm_warranty_fix" | "start_work" | "visit_due" | "callout" | "plan_declined" | "invoice_period" | "claim_stage"
  | "approve_request" | "no_offers" | "answer_questions" | "propose_plan"
  | "tender_applications" | "tender_bonds" | "tender_coi" | "tender_score" | "tender_addendum" | "tender_bond_due"
  | "approve_change" | "confirm_payment" | "leave_review" | "decide_return" | "award_remaining" | "redo_milestone" | "submit_delivery";

export type PendingItem = {
  key: string;
  kind: PendingKind;
  side: "buyer" | "provider";
  priority: "high" | "normal";
  title: string;
  ref: string | null;
  dueAt: Date | null;
  path: string;
  /** A full link, for items outside the side's workspace (company approvals). */
  href?: string;
  /** The account it belongs to, keyed like notifications: "buyer", "company:<org>", "provider" or "supplier:<org>". */
  account?: string;
  /** The project (transaction) the item belongs to, when it has one: the project page lists its own items from this. */
  projectId?: string | null;
  /** small kind-specific facts for the label (counts, amounts) */
  meta?: Record<string, string | number | boolean | null>;
};

const ACTIVE_Q = sql`('submitted','revised','shortlisted')`;
const PROJECT_OF_CONTRACT = sql<string | null>`(SELECT pr.id FROM projects pr WHERE pr.contractId = contracts.id LIMIT 1)`;
/** A completed transaction stays "to review" for this long, so old finished work does not fill the list. */
export const REVIEW_WINDOW_DAYS = 60;
const LIMIT = 50;

export async function pendingFor(userId: number, now = new Date()): Promise<PendingItem[]> {
  const d = db();
  const items: PendingItem[] = [];
  const soon = new Date(now.getTime() + 7 * 86400_000);
  // M1: a company's deal waits for whoever holds the right in that company (the same rule as partyAccess), not only for
  // the person who created the request; a personal deal stays with its owner
  const roles = await d.select({ orgId: s.organizationMembers.orgId, role: s.organizationMembers.orgRole }).from(s.organizationMembers)
    .innerJoin(s.organizations, eq(s.organizations.id, s.organizationMembers.orgId))
    .where(and(eq(s.organizationMembers.userId, userId), eq(s.organizationMembers.status, "active"), eq(s.organizations.type, "buyer_company")));
  const buyerWith = (userCol: AnyColumn, orgCol: AnyColumn, cap: OrgCapability) => {
    const orgs = roles.filter((r) => orgCan(r.role as never, cap)).map((r) => r.orgId);
    return orgs.length ? sql`((${orgCol} IS NULL AND ${userCol} = ${userId}) OR ${orgCol} IN ${orgs})` : sql`(${orgCol} IS NULL AND ${userCol} = ${userId})`;
  };

  const [bContracts, bRequests, bDeliveries, bInvoices, pContracts, pStart, pReconfirm] = await Promise.all([
    d.select({ id: s.contracts.id, no: s.contracts.contractNo, at: s.contracts.issuedAt, title: s.serviceRequests.title, pid: PROJECT_OF_CONTRACT }).from(s.contracts).innerJoin(s.serviceRequests, eq(s.serviceRequests.id, s.contracts.requestId)).where(and(buyerWith(s.contracts.buyerUserId, s.contracts.buyerOrgId, "contract.sign"), inArray(s.contracts.status, ["issued", "signed_provider"]))).limit(LIMIT),
    d.select({ id: s.serviceRequests.id, no: s.serviceRequests.requestNo, title: s.serviceRequests.title, closedAt: s.serviceRequests.closedAt, offers: sql<number>`(SELECT COUNT(*) FROM quotations q WHERE q.requestId = service_requests.id AND q.status IN ${ACTIVE_Q})`, liveRound: sql<number>`(SELECT COUNT(*) FROM final_offer_rounds f WHERE f.requestId = service_requests.id AND f.status = 'open' AND f.deadline > ${now})` })
      .from(s.serviceRequests).where(and(buyerWith(s.serviceRequests.buyerUserId, s.serviceRequests.buyerOrgId, "quote.decide"), eq(s.serviceRequests.status, "closed"))).limit(LIMIT),
    d.select({ id: s.projects.id, no: s.projects.projectNo, title: s.projects.title, at: s.projects.updatedAt }).from(s.projects).where(and(buyerWith(s.projects.buyerUserId, s.projects.buyerOrgId, "project.accept"), eq(s.projects.status, "awaiting_acceptance"))).limit(LIMIT),
    d.select().from(s.invoices).where(and(buyerWith(s.invoices.buyerUserId, s.invoices.buyerOrgId, "payment.confirm"), inArray(s.invoices.type, ["invoice", "payment_claim"]), inArray(s.invoices.status, ["issued", "pending", "partially_paid", "overdue"]))).limit(LIMIT),
    d.select({ id: s.contracts.id, no: s.contracts.contractNo, at: s.contracts.issuedAt, title: s.serviceRequests.title, pid: PROJECT_OF_CONTRACT }).from(s.contracts).innerJoin(s.serviceRequests, eq(s.serviceRequests.id, s.contracts.requestId)).where(and(eq(s.contracts.providerUserId, userId), inArray(s.contracts.status, ["issued", "signed_buyer"]))).limit(LIMIT),
    d.select({ id: s.projects.id, no: s.projects.projectNo, title: s.projects.title, start: s.projects.startDate }).from(s.projects).where(and(eq(s.projects.providerUserId, userId), eq(s.projects.status, "scheduled"))).limit(LIMIT),
    d.select({ id: s.quotations.id, no: s.quotations.quoteNo, title: s.serviceRequests.title, deadline: s.serviceRequests.quotesDeadline }).from(s.quotations).innerJoin(s.serviceRequests, eq(s.serviceRequests.id, s.quotations.requestId))
      .where(and(eq(s.quotations.providerUserId, userId), eq(s.quotations.needsReconfirmation, true), sql`${s.quotations.status} IN ${ACTIVE_Q}`, inArray(s.serviceRequests.status, ["published", "closed"]))).limit(LIMIT),
  ]);

  for (const c of bContracts) items.push({ key: `bc:${c.id}`, kind: "sign_contract", side: "buyer", priority: "high", title: c.title, ref: c.no, dueAt: null, path: `contracts/${c.id}`, projectId: c.pid });
  for (const r of bRequests) if (Number(r.offers) > 0 && Number(r.liveRound) === 0) items.push({ key: `br:${r.id}`, kind: "decide_offers", side: "buyer", priority: "normal", title: r.title, ref: r.no, dueAt: null, path: `requests/${r.id}`, meta: { offers: Number(r.offers) } });
  // WF-N6: a partially awarded request with lines still open: award them from the live offers, or end them without award
  const bRemaining = await d.select({ id: s.serviceRequests.id, no: s.serviceRequests.requestNo, title: s.serviceRequests.title,
    open: sql<number>`(SELECT COUNT(*) FROM request_items ri WHERE ri.requestId = service_requests.id AND ri.isMandatory = 1 AND ri.closedWithoutAwardAt IS NULL AND ri.awardedQuantity < ri.quantity)`,
    offers: sql<number>`(SELECT COUNT(*) FROM quotations q WHERE q.requestId = service_requests.id AND q.status IN ${ACTIVE_Q})` })
    .from(s.serviceRequests).where(and(buyerWith(s.serviceRequests.buyerUserId, s.serviceRequests.buyerOrgId, "quote.decide"), eq(s.serviceRequests.status, "partially_awarded"))).limit(LIMIT);
  for (const r of bRemaining) if (Number(r.open) > 0) items.push({ key: `bra:${r.id}`, kind: "award_remaining", side: "buyer", priority: "normal", title: r.title, ref: r.no, dueAt: null, path: `requests/${r.id}`, meta: { items: Number(r.open), offers: Number(r.offers) } });
  for (const p of bDeliveries) items.push({ key: `bd:${p.id}`, kind: "accept_delivery", side: "buyer", priority: "high", title: p.title, ref: p.no, dueAt: null, path: `projects/${p.id}?tab=delivery`, projectId: p.id });
  // milestones the provider reported done, waiting for the buyer to accept or send back (one item per project)
  const bMilestones = await d.select({ id: s.projects.id, no: s.projects.projectNo, title: s.projects.title, n: sql<number>`COUNT(${s.milestones.id})`, at: sql<Date>`MAX(${s.milestones.completedAt})` })
    .from(s.milestones).innerJoin(s.projects, eq(s.projects.id, s.milestones.projectId))
    .where(and(buyerWith(s.projects.buyerUserId, s.projects.buyerOrgId, "project.accept"), eq(s.projects.status, "in_progress"), eq(s.milestones.status, "completed")))
    .groupBy(s.projects.id, s.projects.projectNo, s.projects.title).limit(LIMIT);
  for (const p of bMilestones) items.push({ key: `bm:${p.id}`, kind: "accept_milestone", side: "buyer", priority: "high", title: p.title, ref: p.no, dueAt: null, path: `projects/${p.id}?tab=milestones`, projectId: p.id, meta: { count: Number(p.n) } });
  const bCredited = await creditedFor(d, bInvoices.map((i) => i.id));
  // M2: a payment already reported and waiting for the provider's confirmation is not asked for again
  const bReported = new Map<string, number>();
  if (bInvoices.length) for (const r of await d.select({ inv: s.payments.invoiceId, a: sql<string>`SUM(${s.payments.amount})` }).from(s.payments)
    .where(and(inArray(s.payments.invoiceId, bInvoices.map((i) => i.id)), eq(s.payments.status, "reported"))).groupBy(s.payments.invoiceId)) bReported.set(r.inv, Number(r.a));
  for (const i of bInvoices) {
    const due = invoiceBalance(i, bCredited.get(i.id)).balanceDue;
    if (Number(due) <= 0) continue;
    if (Number(due) - (bReported.get(i.id) ?? 0) <= 0.004) continue;
    const overdue = i.status === "overdue" || (i.dueDate != null && i.dueDate.getTime() < now.getTime());
    items.push({ key: `bi:${i.id}`, kind: "pay_invoice", side: "buyer", priority: overdue ? "high" : "normal", title: i.invoiceNo, ref: i.invoiceNo, dueAt: i.dueDate, path: `invoices/${i.id}`, projectId: i.projectId, meta: { amount: due, currency: i.currency, overdue, docType: i.type } });
  }
  for (const c of pContracts) items.push({ key: `pc:${c.id}`, kind: "sign_contract", side: "provider", priority: "high", title: c.title, ref: c.no, dueAt: null, path: `contracts/${c.id}`, projectId: c.pid });
  for (const p of pStart) items.push({ key: `ps:${p.id}`, kind: "start_work", side: "provider", priority: "normal", title: p.title, ref: p.no, dueAt: p.start, path: `projects/${p.id}`, projectId: p.id });
  // RC-12/13: what the provider does next while work is running: redo a milestone the buyer sent back (its note holds the
  // buyer's reason), or hand over once every milestone is accepted and no delivery document waits for the buyer
  // one grouped read per table for the whole page instead of five correlated subqueries per project
  // (milestones.projectId and delivery_receipts.projectId have no index, so each subquery read the whole table)
  const pRunBase = await d.select({ id: s.projects.id, no: s.projects.projectNo, title: s.projects.title, requestId: s.projects.requestId })
    .from(s.projects).where(and(eq(s.projects.providerUserId, userId), eq(s.projects.status, "in_progress"))).limit(LIMIT);
  const runIds = pRunBase.map((p) => p.id);
  const [msAgg, rcAgg, recurringReqs] = runIds.length ? await Promise.all([
    d.select({ projectId: s.milestones.projectId,
      returned: sql<number>`SUM(${s.milestones.status} = 'in_progress' AND ${s.milestones.completedAt} IS NOT NULL)`,
      total: sql<number>`COUNT(*)`,
      open: sql<number>`SUM(${s.milestones.status} <> 'accepted')` })
      .from(s.milestones).where(inArray(s.milestones.projectId, runIds)).groupBy(s.milestones.projectId),
    d.select({ projectId: s.deliveryReceipts.projectId, n: sql<number>`COUNT(*)` })
      .from(s.deliveryReceipts).where(and(inArray(s.deliveryReceipts.projectId, runIds), eq(s.deliveryReceipts.status, "submitted"))).groupBy(s.deliveryReceipts.projectId),
    d.select({ id: s.serviceRequests.id }).from(s.serviceRequests)
      .where(and(inArray(s.serviceRequests.id, [...new Set(pRunBase.map((p) => p.requestId))]), eq(s.serviceRequests.requestType, "recurring"))),
  ]) : [[], [], []];
  const msOf = new Map(msAgg.map((m) => [m.projectId, m]));
  const waitingOf = new Map(rcAgg.map((r) => [r.projectId, Number(r.n)]));
  const recurringSet = new Set(recurringReqs.map((r) => r.id));
  const pRunning = pRunBase.map((p) => ({ ...p,
    returned: Number(msOf.get(p.id)?.returned ?? 0), total: Number(msOf.get(p.id)?.total ?? 0), open: Number(msOf.get(p.id)?.open ?? 0),
    recurring: recurringSet.has(p.requestId) ? 1 : 0, waiting: waitingOf.get(p.id) ?? 0 }));
  for (const p of pRunning) {
    if (Number(p.returned) > 0) items.push({ key: `pm:${p.id}`, kind: "redo_milestone", side: "provider", priority: "high", title: p.title, ref: p.no, dueAt: null, path: `projects/${p.id}?tab=milestones`, projectId: p.id, meta: { count: Number(p.returned) } });
    else if (!Number(p.recurring) && Number(p.total) > 0 && Number(p.open) === 0 && Number(p.waiting) === 0) items.push({ key: `pd:${p.id}`, kind: "submit_delivery", side: "provider", priority: "normal", title: p.title, ref: p.no, dueAt: null, path: `projects/${p.id}?tab=delivery`, projectId: p.id });
  }
  // the buyer asked to keep an offer valid for longer (or to bring a lapsed one back)
  const pExtend = await d.select({ id: s.quotations.id, no: s.quotations.quoteNo, title: s.serviceRequests.title, until: s.quotations.validUntil }).from(s.quotations).innerJoin(s.serviceRequests, eq(s.serviceRequests.id, s.quotations.requestId))
    .where(and(eq(s.quotations.providerUserId, userId), sql`${s.quotations.extensionRequestedAt} IS NOT NULL`, sql`${s.quotations.status} IN ('submitted','revised','shortlisted','expired')`, inArray(s.serviceRequests.status, ["published", "closed", "partially_awarded"]))).limit(LIMIT);
  // warranty: the provider answers or fixes a claim; the buyer confirms a fix
  const [pClaims, bFixed] = await Promise.all([
    d.select({ id: s.warrantyClaims.id, no: s.warrantyClaims.claimNo, status: s.warrantyClaims.status, visitAt: s.warrantyClaims.visitAt, projectId: s.projects.id, title: s.projects.title }).from(s.warrantyClaims).innerJoin(s.projects, eq(s.projects.id, s.warrantyClaims.projectId))
      .where(and(eq(s.projects.providerUserId, userId), inArray(s.warrantyClaims.status, ["open", "accepted"]))).limit(LIMIT),
    d.select({ id: s.warrantyClaims.id, no: s.warrantyClaims.claimNo, projectId: s.projects.id, title: s.projects.title }).from(s.warrantyClaims).innerJoin(s.projects, eq(s.projects.id, s.warrantyClaims.projectId))
      .where(and(eq(s.projects.buyerUserId, userId), eq(s.warrantyClaims.status, "fixed"))).limit(LIMIT),
  ]);
  for (const c of pClaims) items.push({ key: `pw:${c.id}`, kind: "warranty_claim", side: "provider", priority: c.status === "open" ? "high" : "normal", title: c.title, ref: c.no, dueAt: c.visitAt, path: `projects/${c.projectId}`, projectId: c.projectId, meta: { status: c.status } });
  for (const c of bFixed) items.push({ key: `bw:${c.id}`, kind: "confirm_warranty_fix", side: "buyer", priority: "high", title: c.title, ref: c.no, dueAt: null, path: `projects/${c.projectId}`, projectId: c.projectId });
  for (const q of pExtend) items.push({ key: `px:${q.id}`, kind: "extend_quote", side: "provider", priority: "high", title: q.title, ref: q.no, dueAt: q.until, path: `quotes?quote=${q.id}` });
  for (const q of pReconfirm) items.push({ key: `pq:${q.id}`, kind: "reconfirm_quote", side: "provider", priority: "high", title: q.title, ref: q.no, dueAt: q.deadline, path: `quotes?quote=${q.id}` });

  // published requests still without an offer past the alert time: the buyer can widen them
  const bOpen = await d.select({ id: s.serviceRequests.id, no: s.serviceRequests.requestNo, title: s.serviceRequests.title, publishedAt: s.serviceRequests.publishedAt, deadline: s.serviceRequests.quotesDeadline })
    .from(s.serviceRequests)
    .where(and(eq(s.serviceRequests.buyerUserId, userId), eq(s.serviceRequests.status, "published"), sql`NOT EXISTS (SELECT 1 FROM quotations q WHERE q.requestId = service_requests.id AND q.status NOT IN ('draft','withdrawn'))`, sql`NOT EXISTS (SELECT 1 FROM bids b WHERE b.requestId = service_requests.id)`))
    .limit(LIMIT);
  for (const r of bOpen) if (noOfferAlertDue(r.publishedAt, r.deadline, now)) items.push({ key: `bn:${r.id}`, kind: "no_offers", side: "buyer", priority: "high", title: r.title, ref: r.no, dueAt: r.deadline, path: `requests/${r.id}` });

  // providers' public questions waiting for the buyer's answer (open requests only)
  const bAsked = await d.select({ id: s.serviceRequests.id, no: s.serviceRequests.requestNo, title: s.serviceRequests.title, deadline: s.serviceRequests.quotesDeadline, open: sql<number>`COUNT(${s.requestQuestions.id})` })
    .from(s.requestQuestions).innerJoin(s.serviceRequests, eq(s.serviceRequests.id, s.requestQuestions.requestId))
    .where(and(eq(s.serviceRequests.buyerUserId, userId), eq(s.requestQuestions.status, "open"), inArray(s.serviceRequests.status, ["published", "closed"])))
    .groupBy(s.serviceRequests.id, s.serviceRequests.requestNo, s.serviceRequests.title, s.serviceRequests.quotesDeadline).limit(LIMIT);
  for (const r of bAsked) items.push({ key: `bq:${r.id}`, kind: "answer_questions", side: "buyer", priority: "high", title: r.title, ref: r.no, dueAt: r.deadline, path: `requests/${r.id}?tab=questions`, meta: { count: Number(r.open) } });

  items.push(...(await tenderPendingFor(userId, now)));

  // recurring-service projects with no maintenance plan yet: the provider proposes visits, term and billing
  const pRecurring = await d.select({ id: s.projects.id, no: s.projects.projectNo, title: s.projects.title, start: s.projects.startDate })
    .from(s.projects).innerJoin(s.serviceRequests, eq(s.serviceRequests.id, s.projects.requestId))
    .where(and(eq(s.projects.providerUserId, userId), eq(s.serviceRequests.requestType, "recurring"), inArray(s.projects.status, ["awaiting_confirmation", "scheduled", "in_progress"]),
      sql`NOT EXISTS (SELECT 1 FROM maintenance_plans mp WHERE mp.projectId = ${s.projects.id} AND mp.status IN ('proposed','active','declined'))`))
    .limit(LIMIT);
  for (const p of pRecurring) items.push({ key: `pp:${p.id}`, kind: "propose_plan", side: "provider", priority: "normal", title: p.title, ref: p.no, dueAt: p.start, path: `projects/${p.id}?tab=maintenance`, projectId: p.id });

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
      if (pl.status === "proposed" && asBuyer) items.push({ key: `ma:${pl.id}`, kind: "approve_plan", side: "buyer", priority: "high", title: p.title, ref: p.no, dueAt: null, path: `projects/${p.id}?tab=maintenance`, projectId: p.id });
      if (pl.status === "declined" && asProvider && !plans.some((x) => x.projectId === pl.projectId && x.createdAt > pl.createdAt)) items.push({ key: `md:${pl.id}`, kind: "plan_declined", side: "provider", priority: "normal", title: p.title, ref: p.no, dueAt: null, path: `projects/${p.id}?tab=maintenance`, projectId: p.id, meta: { note: pl.decisionNote } });
      if (pl.status !== "active") continue;
      for (const v of visits.filter((x) => x.planId === pl.id)) {
        if (v.status === "done" && asBuyer) items.push({ key: `mc:${v.id}`, kind: "confirm_visit", side: "buyer", priority: "normal", title: p.title, ref: p.no, dueAt: v.doneAt, path: `projects/${p.id}?tab=maintenance`, projectId: p.id, meta: { seq: v.seq } });
        if (asProvider && (v.status === "missed" || (v.status === "scheduled" && v.dueDate <= soon))) {
          const call = v.kind === "callout";
          items.push({ key: `mv:${v.id}`, kind: call ? "callout" : "visit_due", side: "provider", priority: call || v.status === "missed" || v.buyerNote ? "high" : "normal", title: p.title, ref: p.no, dueAt: v.dueDate, path: `projects/${p.id}?tab=maintenance`, projectId: p.id, meta: { seq: v.seq, missed: v.status === "missed", returned: Boolean(v.buyerNote) } });
        }
      }
      if (asProvider && ["in_progress", "awaiting_acceptance", "completed"].includes(p.status)) {
        const contract = (await d.select({ total: s.contracts.total, currency: s.contracts.currency }).from(s.contracts).where(eq(s.contracts.id, p.contractId)).limit(1))[0];
        if (!contract) continue;
        const done = new Set((await d.select({ n: s.invoices.maintenancePeriod }).from(s.invoices).where(and(eq(s.invoices.projectId, p.id), sql`${s.invoices.maintenancePeriod} IS NOT NULL`, sql`${s.invoices.status} <> 'cancelled'`))).map((x) => x.n));
        for (const b of billingSchedule(pl, contract.total)) {
          if (!periodStarted(b.from, now) || done.has(b.period)) continue;
          items.push({ key: `mi:${pl.id}:${b.period}`, kind: "invoice_period", side: "provider", priority: "normal", title: p.title, ref: p.no, dueAt: b.from, path: `projects/${p.id}?tab=maintenance`, projectId: p.id, meta: { period: b.period, amount: b.amount, currency: contract.currency } });
        }
      }
    }
  }

  // agreed payment stages that are due and not claimed yet: the provider issues the stage's claim
  const dueStages = await d.select({ id: s.paymentStages.id, seq: s.paymentStages.seq, label: s.paymentStages.label, amount: s.paymentStages.amount, dueAt: s.paymentStages.dueAt, pid: s.projects.id, no: s.projects.projectNo, title: s.projects.title })
    .from(s.paymentStages).innerJoin(s.projects, eq(s.projects.id, s.paymentStages.projectId))
    .where(and(eq(s.projects.providerUserId, userId), eq(s.paymentStages.status, "active"), sql`${s.paymentStages.dueAt} IS NOT NULL`, sql`NOT EXISTS (SELECT 1 FROM invoices i WHERE i.paymentStageId = ${s.paymentStages.id} AND i.status <> 'cancelled')`)).limit(LIMIT);
  for (const st of dueStages) items.push({ key: `pst:${st.id}`, kind: "claim_stage", side: "provider", priority: "normal", title: st.title, ref: st.no, dueAt: st.dueAt, path: `projects/${st.pid}?tab=payments`, projectId: st.pid, meta: { seq: st.seq, label: st.label, amount: st.amount } });

  items.push(...(await transactionPendingFor(userId, now)));

  const rank = (i: PendingItem) => (i.priority === "high" ? 0 : 1);
  return items.sort((a, b) => rank(a) - rank(b) || (a.dueAt?.getTime() ?? Infinity) - (b.dueAt?.getTime() ?? Infinity));
}

/**
 * Transaction decisions that only the other party can take, read from the existing rows (no new state):
 * a change order waiting for my side's agreement, a payment the other side reported that I must confirm,
 * a review of a transaction completed recently, and a supplier's return request. Each one disappears as soon as
 * the existing action is taken (the row's status moves on), so the list and its counter never need clearing.
 */
export async function transactionPendingFor(userId: number, now = new Date()): Promise<PendingItem[]> {
  const d = db();
  const out: PendingItem[] = [];
  // which side a person is on: the party account itself, or a colleague in that side's company
  const myOrgs = new Set((await d.select({ orgId: s.organizationMembers.orgId }).from(s.organizationMembers).where(eq(s.organizationMembers.userId, userId))).map((m) => m.orgId));
  const orgsOf = new Map<number, Set<string>>();
  const orgsFor = async (uid: number) => {
    if (uid === userId) return myOrgs;
    if (!orgsOf.has(uid)) orgsOf.set(uid, new Set((await d.select({ orgId: s.organizationMembers.orgId }).from(s.organizationMembers).where(eq(s.organizationMembers.userId, uid))).map((m) => m.orgId)));
    return orgsOf.get(uid)!;
  };
  type Parties = { buyerUserId: number; buyerOrgId: string | null; providerUserId: number; providerOrgId: string | null };
  const sideOf = async (p: Parties, uid: number): Promise<"buyer" | "provider" | null> => {
    if (uid === p.buyerUserId) return "buyer";
    if (uid === p.providerUserId) return "provider";
    const o = await orgsFor(uid);
    if (p.buyerOrgId && o.has(p.buyerOrgId)) return "buyer";
    if (p.providerOrgId && o.has(p.providerOrgId)) return "provider";
    return null;
  };
  const mine = (t: typeof s.projects | typeof s.invoices) => sql`(${t.buyerUserId} = ${userId} OR ${t.providerUserId} = ${userId})`;

  // change orders: the other side proposed (or one side already agreed) and my side's yes is missing;
  // a company's own approval chain, once opened, is shown to its approvers instead (approve_request)
  const changes = await d.select({ co: s.changeOrders, pid: s.projects.id, no: s.projects.projectNo, title: s.projects.title, buyerUserId: s.projects.buyerUserId, buyerOrgId: s.projects.buyerOrgId, providerUserId: s.projects.providerUserId, providerOrgId: s.projects.providerOrgId, currency: s.contracts.currency })
    .from(s.changeOrders).innerJoin(s.projects, eq(s.projects.id, s.changeOrders.projectId)).innerJoin(s.contracts, eq(s.contracts.id, s.projects.contractId))
    .where(and(mine(s.projects), inArray(s.changeOrders.status, ["pending", "buyer_approved", "provider_approved"]), sql`${s.changeOrders.requestedByUserId} <> ${userId}`,
      inArray(s.projects.status, ["scheduled", "in_progress", "awaiting_acceptance"]),
      sql`NOT EXISTS (SELECT 1 FROM approval_requests ar WHERE ar.entityType = 'change_order' AND ar.entityId = ${s.changeOrders.id} AND ar.status = 'pending')`)).limit(LIMIT);
  for (const c of changes) {
    const me = c.buyerUserId === userId ? "buyer" : "provider";
    const proposer = await sideOf(c, c.co.requestedByUserId);
    const waitsForMe = c.co.status === "pending" ? proposer !== me : c.co.status === (me === "buyer" ? "provider_approved" : "buyer_approved");
    if (!waitsForMe) continue;
    out.push({ key: `co:${c.co.id}`, kind: "approve_change", side: me, priority: "high", title: c.title, ref: c.no, dueAt: null, path: `projects/${c.pid}?tab=delivery`, projectId: c.pid, meta: { changeNo: c.co.changeNo, amount: c.co.priceDelta, currency: c.currency, days: c.co.timeDeltaDays } });
  }

  // payments the other side reported: the counterparty confirms (or rejects) them; LabiBid holds no money
  const reported = await d.select({ pay: s.payments, inv: s.invoices })
    .from(s.payments).innerJoin(s.invoices, eq(s.invoices.id, s.payments.invoiceId))
    .where(and(mine(s.invoices), eq(s.payments.status, "reported"), sql`${s.payments.reportedByUserId} <> ${userId}`)).limit(LIMIT);
  for (const r of reported) {
    const me = r.inv.buyerUserId === userId ? "buyer" : "provider";
    if ((await sideOf(r.inv, r.pay.reportedByUserId)) === me) continue; // a colleague's own report waits for the other party
    out.push({ key: `pay:${r.pay.id}`, kind: "confirm_payment", side: me, priority: "high", title: r.inv.invoiceNo, ref: r.pay.paymentNo, dueAt: null, path: `invoices/${r.inv.id}`, projectId: r.inv.projectId, meta: { amount: r.pay.amount, currency: r.pay.currency } });
  }

  // a review of each transaction completed recently, until I leave one (one review per person per project)
  const since = new Date(now.getTime() - REVIEW_WINDOW_DAYS * 86400_000);
  const toReview = await d.select({ id: s.projects.id, no: s.projects.projectNo, title: s.projects.title, buyerUserId: s.projects.buyerUserId, at: s.projects.updatedAt })
    .from(s.projects)
    .where(and(mine(s.projects), eq(s.projects.status, "completed"), sql`${s.projects.updatedAt} >= ${since}`,
      // H1: one review per side — gone once anyone on my side reviewed it
      sql`NOT EXISTS (SELECT 1 FROM reviews rv WHERE rv.projectId = ${s.projects.id} AND (rv.authorUserId = ${userId} OR rv.targetType = IF(${s.projects.buyerUserId} = ${userId}, 'provider', 'buyer')))`)).limit(LIMIT);
  for (const p of toReview) out.push({ key: `rv:${p.id}`, kind: "leave_review", side: p.buyerUserId === userId ? "buyer" : "provider", priority: "normal", title: p.title, ref: p.no, dueAt: null, path: `projects/${p.id}?tab=billing`, projectId: p.id });

  // goods return requests on a merchant's orders: the merchant decides them (in the merchant's account)
  const returns = await d.select({ id: s.supplierReturns.id, no: s.supplierReturns.returnNo, orgId: s.supplierReturns.orgId, at: s.supplierReturns.createdAt, pid: s.projects.id, title: s.projects.title })
    .from(s.supplierReturns).innerJoin(s.projects, eq(s.projects.id, s.supplierReturns.projectId))
    .where(and(eq(s.projects.providerUserId, userId), eq(s.supplierReturns.status, "requested"))).limit(LIMIT);
  for (const r of returns) out.push({ key: `rma:${r.id}`, kind: "decide_return", side: "provider", priority: "high", title: r.title, ref: r.no, dueAt: null, path: `returns?return=${r.id}`, projectId: r.pid, account: `supplier:${r.orgId}` });
  return out;
}

/**
 * Company tenders: applications and bid bonds waiting for the tender owner's decision, conflict-of-interest
 * declarations and technical scores waiting for committee members, and, for providers, addenda to acknowledge and
 * a bid bond still to submit. Only open tenders (not cancelled, not concluded).
 */
export async function tenderPendingFor(userId: number, now = new Date()): Promise<PendingItem[]> {
  const d = db();
  const out: PendingItem[] = [];
  const live = sql`${s.tenders.cancelledAt} IS NULL AND ${s.serviceRequests.status} IN ('published','closed')`;
  const base = { id: s.serviceRequests.id, no: s.serviceRequests.requestNo, title: s.serviceRequests.title, deadline: s.serviceRequests.quotesDeadline };

  // tender owner: applications and bonds to decide
  const owned = await d.select({ ...base, prequal: s.tenders.prequalDeadline,
    apps: sql<number>`(SELECT COUNT(*) FROM tender_applications ta WHERE ta.tenderId = ${s.tenders.id} AND ta.status = 'submitted')`,
    bonds: sql<number>`(SELECT COUNT(*) FROM tender_bid_bonds tb WHERE tb.tenderId = ${s.tenders.id} AND tb.status = 'submitted')` })
    .from(s.tenders).innerJoin(s.serviceRequests, eq(s.serviceRequests.id, s.tenders.requestId))
    .where(and(eq(s.serviceRequests.buyerUserId, userId), live)).limit(LIMIT);
  for (const r of owned) {
    if (Number(r.apps) > 0) out.push({ key: `ta:${r.id}`, kind: "tender_applications", side: "buyer", priority: "high", title: r.title, ref: r.no, dueAt: r.prequal ?? r.deadline, path: `requests/${r.id}?tab=tender`, meta: { count: Number(r.apps) } });
    if (Number(r.bonds) > 0) out.push({ key: `tb:${r.id}`, kind: "tender_bonds", side: "buyer", priority: "normal", title: r.title, ref: r.no, dueAt: null, path: `requests/${r.id}?tab=tender`, meta: { count: Number(r.bonds) } });
  }

  // committee member: declaration first, then scoring once offers are open for technical evaluation
  const seats = await d.select({ ...base, tenderId: s.tenders.id, role: s.tenderCommittee.role, coi: s.tenderCommittee.coiStatus, committee: s.tenders.committeeEnabled, closed: s.tenders.technicalClosedAt })
    .from(s.tenderCommittee).innerJoin(s.tenders, eq(s.tenders.id, s.tenderCommittee.tenderId)).innerJoin(s.serviceRequests, eq(s.serviceRequests.id, s.tenders.requestId))
    .where(and(eq(s.tenderCommittee.userId, userId), live)).limit(LIMIT);
  for (const r of seats) {
    if (r.coi === "pending") { out.push({ key: `tc:${r.id}`, kind: "tender_coi", side: "buyer", priority: "high", title: r.title, ref: r.no, dueAt: r.deadline, path: `requests/${r.id}?tab=tender` }); continue; }
    if (r.coi !== "none" || r.role === "observer" || !r.committee || r.closed || r.deadline.getTime() > now.getTime()) continue;
    const [row] = await d.select({ n: sql<number>`COUNT(*)` }).from(s.quotations)
      .where(and(eq(s.quotations.requestId, r.id), sql`${s.quotations.status} IN ${ACTIVE_Q}`, sql`${s.quotations.excludedAt} IS NULL`,
        sql`NOT EXISTS (SELECT 1 FROM tender_evaluations te WHERE te.quotationId = ${s.quotations.id} AND te.evaluatorUserId = ${userId})`));
    if (Number(row?.n ?? 0) > 0) out.push({ key: `tsc:${r.id}`, kind: "tender_score", side: "buyer", priority: "high", title: r.title, ref: r.no, dueAt: null, path: `requests/${r.id}?tab=tender`, meta: { count: Number(row.n) } });
  }

  // provider: approved participants of a tender still open for offers
  const joined = await d.select({ ...base, tenderId: s.tenders.id, bondRequired: s.tenders.bidBondRequired,
    unacked: sql<number>`(SELECT COUNT(*) FROM tender_addenda ad WHERE ad.tenderId = ${s.tenders.id} AND NOT EXISTS (SELECT 1 FROM tender_addendum_acks ak WHERE ak.addendumId = ad.id AND ak.providerUserId = ${userId}))`,
    bond: sql<number>`(SELECT COUNT(*) FROM tender_bid_bonds tb WHERE tb.tenderId = ${s.tenders.id} AND tb.providerUserId = ${userId} AND tb.status IN ('submitted','accepted'))` })
    .from(s.tenderApplications).innerJoin(s.tenders, eq(s.tenders.id, s.tenderApplications.tenderId)).innerJoin(s.serviceRequests, eq(s.serviceRequests.id, s.tenders.requestId))
    .where(and(eq(s.tenderApplications.providerUserId, userId), eq(s.tenderApplications.status, "approved"), live, eq(s.serviceRequests.status, "published"), sql`${s.serviceRequests.quotesDeadline} > ${now}`)).limit(LIMIT);
  for (const r of joined) {
    if (Number(r.unacked) > 0) out.push({ key: `tad:${r.id}`, kind: "tender_addendum", side: "provider", priority: "high", title: r.title, ref: r.no, dueAt: r.deadline, path: `opportunities/${r.id}`, meta: { count: Number(r.unacked) } });
    if (r.bondRequired && Number(r.bond) === 0) out.push({ key: `tbd:${r.id}`, kind: "tender_bond_due", side: "provider", priority: "normal", title: r.title, ref: r.no, dueAt: r.deadline, path: `opportunities/${r.id}` });
  }
  return out;
}

/**
 * Put each item in its account, the same way notifications are: a client item of a company request goes to that
 * company, a personal one to the personal account; provider work goes to the account that owns it (the service
 * provider, or the merchant whose offer, contract or project it is).
 */
export async function withAccounts(userId: number, items: PendingItem[]): Promise<PendingItem[]> {
  const d = db();
  const cache = new Map();
  // the owners of every item's record in a few queries, not one per item (MWV-P2: 441 lookups for a large buyer)
  const pre = await prefetchLinkOwners(d, items.filter((i) => !i.account).map((i) => (i.side === "buyer" ? `/app/${i.path}` : `/provider/${i.path}`)));
  const out: PendingItem[] = [];
  for (const i of items) {
    if (i.account) { out.push(i); continue; } // the item already names its account (a merchant's return)
    // provider work: the account that owns the offer, contract or project (a merchant's stays in that merchant)
    const sc = i.side === "buyer" ? await scopeFor(d, userId, `/app/${i.path}`, cache, pre) : (await providerLinkFor(d, userId, `/provider/${i.path}`, cache, pre)).scope;
    out.push({ ...i, account: sc === "all" ? (i.side === "buyer" ? "buyer" : "provider") : sc });
  }
  return out;
}

/** Company approvals whose current step this member decides (not their own request when the policy forbids it). */
export async function approvalsFor(a: Actor): Promise<PendingItem[]> {
  const mine = a.memberships.filter((m) => m.org.type === "buyer_company" && orgCan(m.role as never, "request.approve"));
  if (!mine.length) return [];
  const d = db();
  const rows = await d.select({ ar: s.approvalRequests, title: s.serviceRequests.title, no: s.serviceRequests.requestNo, steps: s.approvalPolicies.steps, noSelf: s.approvalPolicies.preventSelfApproval })
    .from(s.approvalRequests)
    .leftJoin(s.serviceRequests, and(eq(s.approvalRequests.entityType, "service_request"), eq(s.serviceRequests.id, s.approvalRequests.entityId)))
    .leftJoin(s.approvalPolicies, eq(s.approvalPolicies.id, s.approvalRequests.policyId))
    .where(and(inArray(s.approvalRequests.orgId, mine.map((m) => m.orgId)), eq(s.approvalRequests.status, "pending"))).limit(LIMIT);
  const out: PendingItem[] = [];
  for (const r of rows) {
    const m = mine.find((x) => x.orgId === r.ar.orgId)!;
    if (r.noSelf && r.ar.requestedByUserId === a.user.id) continue;
    if (await decidesAs(d, { orgId: r.ar.orgId, steps: r.steps, currentStep: r.ar.currentStep, userId: a.user.id, role: m.role }) === false) continue;
    const subject = r.ar.entityType === "service_request" ? null : await approvalActions.get(r.ar.entityType)?.describe(d, r.ar);
    out.push({ key: `ap:${r.ar.id}`, kind: "approve_request", side: "buyer", priority: "high", title: subject?.title ?? r.title ?? r.ar.entityId, ref: subject?.ref ?? r.no ?? null, dueAt: null, path: "", href: `/company/approvals?org=${encodeURIComponent(r.ar.orgId)}`, account: `company:${r.ar.orgId}`, meta: r.ar.amount != null ? { amount: String(r.ar.amount), currency: "AED" } : undefined });
  }
  return out;
}

/** Everything waiting for this person, each item with its account, the most urgent first (the one «بانتظارك» list). */
export async function pendingItemsFor(a: Actor, now = new Date()): Promise<PendingItem[]> {
  const rank = (i: PendingItem) => (i.priority === "high" ? 0 : 1);
  return [...(await withAccounts(a.user.id, await pendingFor(a.user.id, now))), ...(await approvalsFor(a))]
    .sort((x, y) => rank(x) - rank(y) || (x.dueAt?.getTime() ?? Infinity) - (y.dueAt?.getTime() ?? Infinity));
}

export const pendingRouter = router({
  list: actorProcedure.query(async ({ ctx }) => {
    const items = await pendingItemsFor(ctx.actor);
    const byAccount: Record<string, number> = {};
    for (const i of items) byAccount[i.account!] = (byAccount[i.account!] ?? 0) + 1;
    return { items, byAccount, counts: { buyer: items.filter((i) => i.side === "buyer").length, provider: items.filter((i) => i.side === "provider").length, high: items.filter((i) => i.priority === "high").length } };
  }),
});
