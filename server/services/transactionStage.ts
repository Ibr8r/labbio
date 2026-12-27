/**
 * WF-1: the transaction stage engine's loader — the one server answer to "where does this transaction stand, for me".
 *
 * It reads only: the request, its awards/contracts/projects and their documents, through the existing services
 * (partyAccess, account scopes, projectStage, projectFinance, warranty, availableActions, pending). It writes nothing
 * and moves no state; the pure rules live in server/domain/transactionStage.ts.
 *
 * Visibility follows the existing rules, never wider:
 * - the request's buyer side (owner, or a member of the buyer company) sees the mother and every part it can open;
 * - a provider or merchant sees the mother only through its own offer or its own parts, and only its own parts;
 * - a member of a neighbours' group request sees the mother through their own share, and only that share; the
 *   organizer sees the mother as the request's buyer and, of the parts, only their own share (members' contracts,
 *   projects and invoices stay with each member, as project.get already decides).
 * Money figures are returned only to someone who may see the invoices (canViewInvoices); the stage itself is the same
 * for everyone with access, as the project lists already show it.
 */
import { and, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import * as s from "../../drizzle/schema";
import { router } from "../_core/trpc";
import {
  competitionPhase, competitionSteps, methodOf, motherStage, partStage, variantOf,
  type FinanceFacts, type PartFacts, type TenderFacts, type Viewer,
} from "../domain/transactionStage";
import type { ContractStatus, ProjectStatus, RequestStatus } from "../domain/statemachine";
import { accountInput, parseAccount, partyFilter, buyerSideFilter, providerSideFilter, type AccountScope } from "./accountScope";
import { projectActions, type ActionKey } from "./availableActions";
import { actorProcedure, db, notFound, type Actor, type DbOrTx } from "./core";
import { canViewInvoices, partyAccess, type DealParties } from "./dealsCore";
import { approvalsFor, pendingFor, withAccounts, type PendingItem } from "./pending";
import { projectFinance } from "./projectFinance";
import { stagesFor } from "./projectStage";
import { warrantyOf } from "./warranty";

const OPEN_CO = ["pending", "buyer_approved", "provider_approved"] as const;
const OPEN_RETURN = ["requested", "approved", "received"] as const;
const DISPUTE_DONE = ["resolved_buyer", "resolved_provider", "resolved_split", "cancelled"];
const LIVE_CLAIM = ["open", "accepted", "fixed"] as const;
const LIVE_OFFER = ["submitted", "revised", "shortlisted", "accepted"];
/** The actions that are someone's turn (the rest — open a dispute, propose a change, report a payment — are always offered). */
const TURN_ACTIONS: ActionKey[] = ["contract.sign", "project.start", "milestone.accept", "delivery.accept", "change.decide", "payment.confirm", "refund.confirm", "warranty.respond", "warranty.fix", "warranty.confirm"];

const ok = (fn: () => unknown) => { try { fn(); return true; } catch { return false; } };
const partiesOf = (p: { buyerUserId: number; buyerOrgId: string | null; providerUserId: number; providerOrgId: string | null }): DealParties =>
  ({ buyerUserId: p.buyerUserId, buyerOrgId: p.buyerOrgId, providerUserId: p.providerUserId, providerOrgId: p.providerOrgId });

/** The pending items that belong to this transaction: matched by the ids of its own records, never by text. */
function itemsOf(items: PendingItem[], ids: Set<string>, projectId?: string): PendingItem[] {
  return items.filter((i) => {
    if (projectId) return i.projectId === projectId || [...ids].some((id) => (i.path + (i.href ?? "")).includes(id));
    if (i.projectId && ids.has(i.projectId)) return true;
    return [...ids].some((id) => (i.path + (i.href ?? "")).includes(id));
  });
}

export type TransactionState = Awaited<ReturnType<typeof transactionState>>;

/**
 * The state of one transaction for this person (optionally in one account). Refuses with NOT_FOUND when the person
 * has no access to the request or any of its parts — the same answer an outsider gets everywhere else.
 */
export async function transactionState(a: Actor, requestId: string, opts: { account?: string; now?: Date; d?: DbOrTx } = {}) {
  const d = opts.d ?? db();
  const now = opts.now ?? new Date();
  const scope: AccountScope | null = parseAccount(a, opts.account);
  const r = (await d.select().from(s.serviceRequests).where(eq(s.serviceRequests.id, requestId)).limit(1))[0];
  if (!r) throw notFound("Transaction");

  // the buyer side of the request (personal owner or a member of the buyer company), within the account if one is given
  const buyerScopeOk = !scope || (buyerSideFilter(a, scope, s.serviceRequests) !== null
    && (await d.select({ id: s.serviceRequests.id }).from(s.serviceRequests).where(and(eq(s.serviceRequests.id, r.id), buyerSideFilter(a, scope, s.serviceRequests)!)).limit(1)).length > 0);
  const isBuyer = buyerScopeOk && ok(() => partyAccess(a, { buyerUserId: r.buyerUserId, buyerOrgId: r.buyerOrgId, providerUserId: -1, providerOrgId: null }, "buyer"));

  // parts: the projects of this request this person may open (and, with an account, that belong to that account)
  const projectRows = await d.select().from(s.projects).where(scope ? and(eq(s.projects.requestId, r.id), partyFilter(a, scope, s.projects)) : eq(s.projects.requestId, r.id));
  const visible = projectRows.filter((p) => ok(() => partyAccess(a, partiesOf(p), "either")));
  const providerSide = new Set(visible.filter((p) => !ok(() => partyAccess(a, { ...partiesOf(p), providerUserId: -1, providerOrgId: null }, "buyer"))).map((p) => p.id));

  // a provider's own live offer on the request (how a provider follows a competition before any award)
  const offerScope = scope ? providerSideFilter(a, scope, s.quotations) : null;
  const offers = isBuyer || (scope && !offerScope) ? [] : (await d.select({ id: s.quotations.id, status: s.quotations.status, providerUserId: s.quotations.providerUserId, providerOrgId: s.quotations.providerOrgId })
    .from(s.quotations).where(offerScope ? and(eq(s.quotations.requestId, r.id), offerScope) : eq(s.quotations.requestId, r.id)))
    .filter((q) => LIVE_OFFER.includes(q.status) || q.status === "rejected" || q.status === "expired")
    .filter((q) => ok(() => partyAccess(a, { buyerUserId: -1, buyerOrgId: null, providerUserId: q.providerUserId, providerOrgId: q.providerOrgId ?? null }, "provider")));

  const member = !isBuyer && r.groupCode ? (await d.select({ id: s.requestGroupMembers.id }).from(s.requestGroupMembers).where(and(eq(s.requestGroupMembers.requestId, r.id), eq(s.requestGroupMembers.userId, a.user.id), eq(s.requestGroupMembers.status, "joined"))).limit(1)).length > 0 : false;
  if (!isBuyer && !visible.length && !offers.length && !member) throw notFound("Transaction");
  const viewer: Viewer = isBuyer ? "buyer" : offers.length || providerSide.size ? "provider" : "member";

  // competition
  const [auction, tender] = await Promise.all([
    d.select({ status: s.auctions.status, auctionNo: s.auctions.auctionNo }).from(s.auctions).where(eq(s.auctions.requestId, r.id)).limit(1).then((x) => x[0] ?? null),
    d.select().from(s.tenders).where(eq(s.tenders.requestId, r.id)).limit(1).then((x) => x[0] ?? null),
  ]);
  const method = methodOf(r.competitionMode, Boolean(tender));
  const tenderFacts: TenderFacts | null = tender ? { participation: tender.participation, twoEnvelope: tender.twoEnvelope, committeeEnabled: tender.committeeEnabled, prequalDeadline: tender.prequalDeadline, technicalClosedAt: tender.technicalClosedAt, cancelledAt: tender.cancelledAt } : null;
  const comp = { method, requestStatus: r.status as RequestStatus, auction, tender: tenderFacts };
  const variant = variantOf(r.requestType);

  // the documents of the visible parts, in one read per table
  const ids = visible.map((p) => p.id);
  const contractIds = visible.map((p) => p.contractId);
  const none = <T>() => Promise.resolve([] as T[]);
  const [contracts, receipts, changes, returns, disputes, claims, plans, invoiceRows, stages] = await Promise.all([
    ids.length ? d.select().from(s.contracts).where(inArray(s.contracts.id, contractIds)) : none<typeof s.contracts.$inferSelect>(),
    ids.length ? d.select({ projectId: s.deliveryReceipts.projectId, type: s.deliveryReceipts.type, status: s.deliveryReceipts.status }).from(s.deliveryReceipts).where(inArray(s.deliveryReceipts.projectId, ids)) : none<{ projectId: string; type: "service_receipt" | "delivery_note" | "partial_delivery"; status: "draft" | "submitted" | "accepted" | "rejected" }>(),
    ids.length ? d.select({ projectId: s.changeOrders.projectId }).from(s.changeOrders).where(and(inArray(s.changeOrders.projectId, ids), inArray(s.changeOrders.status, [...OPEN_CO]))) : none<{ projectId: string }>(),
    ids.length ? d.select({ id: s.supplierReturns.id, projectId: s.supplierReturns.projectId }).from(s.supplierReturns).where(and(inArray(s.supplierReturns.projectId, ids), inArray(s.supplierReturns.status, [...OPEN_RETURN]))) : none<{ id: string; projectId: string }>(),
    ids.length ? d.select({ id: s.disputes.id, projectId: s.disputes.projectId, status: s.disputes.status }).from(s.disputes).where(inArray(s.disputes.projectId, ids)) : none<{ id: string; projectId: string | null; status: string }>(),
    ids.length ? d.select({ projectId: s.warrantyClaims.projectId }).from(s.warrantyClaims).where(and(inArray(s.warrantyClaims.projectId, ids), inArray(s.warrantyClaims.status, [...LIVE_CLAIM]))) : none<{ projectId: string }>(),
    ids.length ? d.select({ projectId: s.maintenancePlans.projectId, status: s.maintenancePlans.status }).from(s.maintenancePlans).where(inArray(s.maintenancePlans.projectId, ids)) : none<{ projectId: string; status: PartFacts["maintenancePlan"] & string }>(),
    ids.length ? d.select({ id: s.invoices.id, projectId: s.invoices.projectId }).from(s.invoices).where(inArray(s.invoices.projectId, ids)) : none<{ id: string; projectId: string | null }>(),
    stagesFor(d as never, visible, providerSide, now),
  ]);
  const invoiceIds = invoiceRows.map((i) => i.id);
  const refundsPending = invoiceIds.length
    ? await d.select({ projectId: s.invoices.projectId }).from(s.refunds).innerJoin(s.payments, eq(s.payments.id, s.refunds.paymentId)).innerJoin(s.invoices, eq(s.invoices.id, s.payments.invoiceId))
        .where(and(inArray(s.invoices.id, invoiceIds), eq(s.refunds.status, "pending")))
    : [];

  // «بانتظارك» stays the one source of "your turn": its items are matched to this transaction's records
  const pendingAll = [...(await withAccounts(a.user.id, await pendingFor(a.user.id, now))), ...(await approvalsFor(a))]
    .filter((i) => !opts.account || i.account === opts.account);

  const parts = [];
  for (const p of visible) {
    const c = contracts.find((x) => x.id === p.contractId) ?? null;
    const fin = c ? await projectFinance(d, p, c, now) : null;
    const finance: FinanceFacts | null = fin ? { current: fin.current, owed: fin.owed, upcoming: fin.upcoming, remaining: fin.remaining, awaitingConfirmation: fin.awaitingConfirmation, creditOwed: fin.creditOwed } : null;
    const plan = plans.filter((x) => x.projectId === p.id);
    const planStatus = (["active", "proposed", "ended"] as const).find((st) => plan.some((x) => x.status === st)) ?? null;
    const w = warrantyOf(p, c?.snapshot ?? null, now);
    const facts: PartFacts = {
      projectStatus: p.status as ProjectStatus,
      contractStatus: (c?.status ?? null) as ContractStatus | null,
      variant,
      receipts: receipts.filter((x) => x.projectId === p.id).map((x) => ({ type: x.type, status: x.status })),
      finance,
      openChangeOrders: changes.filter((x) => x.projectId === p.id).length,
      pendingRefunds: refundsPending.filter((x) => x.projectId === p.id).length,
      openReturns: returns.filter((x) => x.projectId === p.id).length,
      openDisputes: disputes.filter((x) => x.projectId === p.id && !DISPUTE_DONE.includes(x.status)).length,
      openWarrantyClaims: claims.filter((x) => x.projectId === p.id).length,
      warranty: { months: w.months ?? null, active: w.active },
      maintenancePlan: planStatus,
      materials: stages.get(p.id)?.materials ?? null,
    };
    const st = partStage(facts);
    const actions = await projectActions(d, a, p);
    const partIds = new Set<string>([p.id, p.contractId, ...invoiceRows.filter((i) => i.projectId === p.id).map((i) => i.id), ...returns.filter((x) => x.projectId === p.id).map((x) => x.id)]);
    const pending = itemsOf(pendingAll, partIds, p.id);
    const side = providerSide.has(p.id) ? "provider" as const : "buyer" as const;
    parts.push({
      projectId: p.id, projectNo: p.projectNo, awardId: p.awardId, contractId: p.contractId, contractNo: c?.contractNo ?? null, contractType: c?.type ?? null,
      side, ...st,
      dims: {
        project: p.status, contract: c?.status ?? null,
        delivery: facts.receipts.some((x) => x.status === "submitted") ? "submitted" : facts.receipts.some((x) => x.status === "accepted") ? "accepted" : "none",
        warranty: w.months ? (w.active ? "active" : p.status === "completed" ? "ended" : "agreed") : "none",
        maintenance: planStatus,
        materials: facts.materials,
      },
      // the figures only for someone who may see the invoices; the closing levels above are the same for everyone with access
      finance: fin && canViewInvoices(a, partiesOf(p)) ? { ...finance!, currency: fin.currency, paid: fin.paid, credited: fin.credited } : null,
      actions: actions.map((x) => x.key),
      waitingOnMe: pending.length > 0 || actions.some((x) => TURN_ACTIONS.includes(x.key)),
      pending: pending.map((i) => i.kind),
      disputeIds: disputes.filter((x) => x.projectId === p.id && !DISPUTE_DONE.includes(x.status)).map((x) => x.id),
    });
  }

  // the lines no award covers (buyer only, once something was awarded). They stay «evaluation» only while the request
  // can still award them (partially_awarded); once work starts the request moves on and they are only counted (WF-N6).
  const unawardedItems = isBuyer && visible.length > 0
    ? Number((await d.select({ c: sql<number>`COUNT(*)` }).from(s.requestItems).where(and(eq(s.requestItems.requestId, r.id), sql`COALESCE(${s.requestItems.awardedQuantity}, 0) < ${s.requestItems.quantity}`)))[0]?.c ?? 0)
    : 0;
  const mother = motherStage({ requestStatus: r.status as RequestStatus, viewer, parts, unawardedItems, hasOffer: offers.some((q) => LIVE_OFFER.includes(q.status)) });
  const requestIds = new Set<string>([r.id, ...offers.map((q) => q.id)]);
  const requestPending = itemsOf(pendingAll.filter((i) => !i.projectId), requestIds);

  return {
    requestId: r.id, requestNo: r.requestNo, title: r.title, requestType: r.requestType, requestKind: r.requestKind, variant, method,
    isGroup: Boolean(r.groupCode), viewer,
    competition: { steps: competitionSteps(comp), phase: competitionPhase(comp, now), auctionNo: auction?.auctionNo ?? null, tenderNo: tender?.tenderNo ?? null },
    ...mother,
    unawardedItems: viewer === "buyer" ? unawardedItems : 0,
    waitingOnMe: requestPending.length > 0 || parts.some((x) => x.waitingOnMe),
    pending: requestPending.map((i) => i.kind),
    parts,
  };
}

export const transactionRouter = router({
  /** Read only: where one transaction stands for the signed-in person (by its request, or by one of its projects). */
  state: actorProcedure
    .input(z.object({ requestId: z.string().max(26).optional(), projectId: z.string().max(26).optional(), account: accountInput }).refine((x) => Boolean(x.requestId) !== Boolean(x.projectId), "Give a request or a project"))
    .query(async ({ ctx, input }) => {
      let requestId = input.requestId;
      if (input.projectId) {
        const p = (await db().select().from(s.projects).where(eq(s.projects.id, input.projectId)).limit(1))[0];
        if (!p || !ok(() => partyAccess(ctx.actor, partiesOf(p), "either"))) throw notFound("Transaction");
        requestId = p.requestId;
      }
      return transactionState(ctx.actor, requestId!, { account: input.account });
    }),
});
