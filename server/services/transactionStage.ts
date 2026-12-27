/**
 * WF-1/WF-2: the transaction stage engine's loader — the one server answer to "where does this transaction stand, for me",
 * for one transaction (transaction.state) and for the «معاملاتي» list (transaction.list).
 *
 * It reads only: the requests, their awards/contracts/projects and their documents, through the existing services
 * (partyAccess, account scopes, projectStage, projectFinance, warranty, availableActions, pending). It writes nothing
 * and moves no state; the pure rules live in server/domain/transactionStage.ts. One transaction and a page of the list
 * go through the same batch loader (viewsFor), in a fixed number of queries whatever the number of transactions.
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
import { and, desc, eq, gte, inArray, or, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import * as s from "../../drizzle/schema";
import { router } from "../_core/trpc";
import {
  competitionPhase, competitionSteps, methodOf, motherStage, partStage, variantOf,
  type FinanceFacts, type PartFacts, type TenderFacts, type Viewer,
} from "../domain/transactionStage";
import type { ContractStatus, ProjectStatus, RequestStatus } from "../domain/statemachine";
import { accountInput, parseAccount, partyFilter, buyerSideFilter, providerSideFilter, type AccountScope } from "./accountScope";
import { projectActions } from "./availableActions";
import { actorProcedure, db, notFound, type Actor, type DbOrTx } from "./core";
import { canViewInvoices, partyAccess, type DealParties } from "./dealsCore";
import { counterpartiesFor, type PartyName } from "./partyNames";
import { pendingItemsFor, type PendingItem } from "./pending";
import { financeForProjects } from "./projectFinance";
import { stagesFor } from "./projectStage";
import { warrantyOf } from "./warranty";
import { likeTerm, textMatch } from "./paging";
import { TX_PHASES, TX_PHASE_KEYS, phaseOf, type TxPhase } from "../../shared/txPhases";
import { D, round2 } from "../domain/money";
import { chunks, groupBy, indexBy, rowsOf } from "../../shared/collections";
import { heavyReadGuard, ReadAborted } from "./heavyReads";

const OPEN_CO = ["pending", "buyer_approved", "provider_approved"] as const;
const OPEN_RETURN = ["requested", "approved", "received"] as const;
const DISPUTE_DONE = ["resolved_buyer", "resolved_provider", "resolved_split", "cancelled"];
const LIVE_CLAIM = ["open", "accepted", "fixed"] as const;
const LIVE_OFFER = ["submitted", "revised", "shortlisted", "accepted"];
/** A provider's offers that make the request part of its transactions (a lost or expired one shows «not awarded»). */
const OFFER_SEEN = [...LIVE_OFFER, "rejected", "expired"];

const ok = (fn: () => unknown) => { try { fn(); return true; } catch { return false; } };
const partiesOf = (p: { buyerUserId: number; buyerOrgId: string | null; providerUserId: number; providerOrgId: string | null }): DealParties =>
  ({ buyerUserId: p.buyerUserId, buyerOrgId: p.buyerOrgId, providerUserId: p.providerUserId, providerOrgId: p.providerOrgId });
const ID_RE = /[0-9A-Z]{26}/g;
const idsIn = (i: PendingItem) => [...new Set([...(`${i.path} ${i.href ?? ""}`.match(ID_RE) ?? []), ...(i.projectId ? [i.projectId] : [])])];
const nextOf = (items: PendingItem[]) => (items[0] ? { kind: items[0].kind, side: items[0].side, path: items[0].path, href: items[0].href ?? null, priority: items[0].priority, count: items.length } : null);

/** The request columns the stage needs (WF-N7: never the description, search text or snapshots of thousands of rows). */
const R_COLS = {
  id: s.serviceRequests.id, requestNo: s.serviceRequests.requestNo, title: s.serviceRequests.title, requestType: s.serviceRequests.requestType,
  requestKind: s.serviceRequests.requestKind, competitionMode: s.serviceRequests.competitionMode, status: s.serviceRequests.status,
  groupCode: s.serviceRequests.groupCode, buyerUserId: s.serviceRequests.buyerUserId, buyerOrgId: s.serviceRequests.buyerOrgId,
  allowPartialAward: s.serviceRequests.allowPartialAward, createdAt: s.serviceRequests.createdAt, updatedAt: s.serviceRequests.updatedAt,
};
type ReqRow = Pick<typeof s.serviceRequests.$inferSelect, keyof typeof R_COLS>;
/** The project columns the list needs; one transaction's actions read the full row (projectActions). */
const P_COLS = {
  id: s.projects.id, projectNo: s.projects.projectNo, requestId: s.projects.requestId, awardId: s.projects.awardId, contractId: s.projects.contractId,
  buyerUserId: s.projects.buyerUserId, buyerOrgId: s.projects.buyerOrgId, providerUserId: s.projects.providerUserId, providerOrgId: s.projects.providerOrgId,
  status: s.projects.status, warrantyMonths: s.projects.warrantyMonths, warrantyEndsAt: s.projects.warrantyEndsAt, endDate: s.projects.endDate, updatedAt: s.projects.updatedAt,
};
type Ctx = { a: Actor; scope: AccountScope | null; d: DbOrTx; now: Date; pending: PendingItem[] };
/** How much of the money a viewer is shown: a real amount (zero included), none yet, withheld, or not provable. */
type ValueState = "ok" | "none" | "restricted" | "unknown";

/**
 * The views of many transactions for this person, in a fixed number of queries. A request the person cannot see
 * (in the account given) is simply absent from the result.
 */
async function viewsFor(ctx: Ctx, reqs: ReqRow[], opts: { actions: boolean; names?: boolean; buyerIds?: Set<string> }) {
  const { a, scope, d, now } = ctx;
  const out = new Map<string, NonNullable<ReturnType<typeof buildView>>>();
  if (!reqs.length) return out;
  const reqIds = reqs.map((r) => r.id);
  const none = <T>() => Promise.resolve([] as T[]);

  // who stands where: the buyer side within the account, the visible parts, the provider's own offers, a group share
  const bf = scope ? buyerSideFilter(a, scope, s.serviceRequests) : null;
  const pqf = scope ? providerSideFilter(a, scope, s.quotations) : null;
  const memberScope = !scope || scope.kind === "buyer";
  const groupIds = reqs.filter((r) => r.groupCode).map((r) => r.id);
  const [buyerRows, projectRows, offerRows, memberRows, auctions, tenders] = await Promise.all([
    // the list already knows which candidates are on this account's buyer side (summariesFor)
    opts.buyerIds ? Promise.resolve(reqIds.filter((id) => opts.buyerIds!.has(id)).map((id) => ({ id })))
      : scope ? (bf ? d.select({ id: s.serviceRequests.id }).from(s.serviceRequests).where(and(inArray(s.serviceRequests.id, reqIds), bf)) : none<{ id: string }>()) : Promise.resolve(reqIds.map((id) => ({ id }))),
    d.select(P_COLS).from(s.projects).where(scope ? and(inArray(s.projects.requestId, reqIds), partyFilter(a, scope, s.projects)) : inArray(s.projects.requestId, reqIds)),
    scope && !pqf ? none<{ id: string; requestId: string; status: string; providerUserId: number; providerOrgId: string | null }>()
      : d.select({ id: s.quotations.id, requestId: s.quotations.requestId, status: s.quotations.status, providerUserId: s.quotations.providerUserId, providerOrgId: s.quotations.providerOrgId })
          .from(s.quotations).where(and(inArray(s.quotations.requestId, reqIds), inArray(s.quotations.status, OFFER_SEEN as never), ...(pqf ? [pqf] : []))),
    memberScope && groupIds.length ? d.select({ requestId: s.requestGroupMembers.requestId }).from(s.requestGroupMembers).where(and(inArray(s.requestGroupMembers.requestId, groupIds), eq(s.requestGroupMembers.userId, a.user.id), eq(s.requestGroupMembers.status, "joined"))) : none<{ requestId: string }>(),
    d.select({ requestId: s.auctions.requestId, status: s.auctions.status, auctionNo: s.auctions.auctionNo }).from(s.auctions).where(inArray(s.auctions.requestId, reqIds)),
    d.select().from(s.tenders).where(inArray(s.tenders.requestId, reqIds)),
  ]);
  const buyerIds = new Set(buyerRows.map((x) => x.id));
  const isBuyerOf = (r: ReqRow) => buyerIds.has(r.id) && ok(() => partyAccess(a, { buyerUserId: r.buyerUserId, buyerOrgId: r.buyerOrgId, providerUserId: -1, providerOrgId: null }, "buyer"));
  const visible = projectRows.filter((p) => ok(() => partyAccess(a, partiesOf(p), "either")));
  const providerSide = new Set(visible.filter((p) => !ok(() => partyAccess(a, { ...partiesOf(p), providerUserId: -1, providerOrgId: null }, "buyer"))).map((p) => p.id));
  const offers = offerRows.filter((q) => ok(() => partyAccess(a, { buyerUserId: -1, buyerOrgId: null, providerUserId: q.providerUserId, providerOrgId: q.providerOrgId ?? null }, "provider")));
  const members = new Set(memberRows.map((m) => m.requestId));

  // the documents of the visible parts, one read per table
  const ids = visible.map((p) => p.id);
  const contractIds = [...new Set(visible.map((p) => p.contractId))];
  // contracts first: the stage reads the same rows (stagesFor), never a second copy of their snapshots
  const contracts = await (ids.length ? d.select({ id: s.contracts.id, contractNo: s.contracts.contractNo, type: s.contracts.type, status: s.contracts.status, snapshot: s.contracts.snapshot, total: s.contracts.total, currency: s.contracts.currency })
      .from(s.contracts).where(inArray(s.contracts.id, contractIds)) : none<{ id: string; contractNo: string | null; type: (typeof s.contracts.$inferSelect)["type"]; status: (typeof s.contracts.$inferSelect)["status"]; snapshot: unknown; total: string; currency: string }>());
  const [receipts, changes, returns, disputes, claims, plans, invoiceRows, stages] = await Promise.all([
    ids.length ? d.select({ projectId: s.deliveryReceipts.projectId, type: s.deliveryReceipts.type, status: s.deliveryReceipts.status }).from(s.deliveryReceipts).where(inArray(s.deliveryReceipts.projectId, ids)) : none<{ projectId: string; type: "service_receipt" | "delivery_note" | "partial_delivery"; status: "draft" | "submitted" | "accepted" | "rejected" }>(),
    ids.length ? d.select({ projectId: s.changeOrders.projectId }).from(s.changeOrders).where(and(inArray(s.changeOrders.projectId, ids), inArray(s.changeOrders.status, [...OPEN_CO]))) : none<{ projectId: string }>(),
    ids.length ? d.select({ id: s.supplierReturns.id, projectId: s.supplierReturns.projectId }).from(s.supplierReturns).where(and(inArray(s.supplierReturns.projectId, ids), inArray(s.supplierReturns.status, [...OPEN_RETURN]))) : none<{ id: string; projectId: string }>(),
    ids.length ? d.select({ id: s.disputes.id, projectId: s.disputes.projectId, status: s.disputes.status }).from(s.disputes).where(inArray(s.disputes.projectId, ids)) : none<{ id: string; projectId: string | null; status: string }>(),
    ids.length ? d.select({ projectId: s.warrantyClaims.projectId }).from(s.warrantyClaims).where(and(inArray(s.warrantyClaims.projectId, ids), inArray(s.warrantyClaims.status, [...LIVE_CLAIM]))) : none<{ projectId: string }>(),
    ids.length ? d.select({ projectId: s.maintenancePlans.projectId, status: s.maintenancePlans.status }).from(s.maintenancePlans).where(inArray(s.maintenancePlans.projectId, ids)) : none<{ projectId: string; status: string }>(),
    ids.length ? d.select({ id: s.invoices.id, projectId: s.invoices.projectId }).from(s.invoices).where(inArray(s.invoices.projectId, ids)) : none<{ id: string; projectId: string | null }>(),
    stagesFor(d as never, visible, providerSide, now, { contracts }),
  ]);
  const contractOf = new Map(contracts.map((c) => [c.id, c]));
  const invoiceIds = invoiceRows.map((i) => i.id);
  const buyerReqIds = reqs.filter(isBuyerOf).map((r) => r.id);
  const [refundsPending, finance, names, unawarded] = await Promise.all([
    invoiceIds.length
      ? d.select({ projectId: s.invoices.projectId }).from(s.refunds).innerJoin(s.payments, eq(s.payments.id, s.refunds.paymentId)).innerJoin(s.invoices, eq(s.invoices.id, s.payments.invoiceId))
          .where(and(inArray(s.invoices.id, invoiceIds), eq(s.refunds.status, "pending")))
      : none<{ projectId: string | null }>(),
    financeForProjects(d, visible.filter((p) => contractOf.has(p.contractId)).map((p) => ({ id: p.id, contract: contractOf.get(p.contractId)! })), now),
    // names are shown, never counted: the list's summary pass (WF-N7) skips them
    opts.names === false ? Promise.resolve([] as PartyName[]) : counterpartiesFor(d, visible, (i) => !providerSide.has(visible[i].id)),
    // the lines no award covers, for the buyer once something was awarded (WF-N6: counted, never a stage that cannot happen)
    buyerReqIds.length && visible.length
      ? d.select({ requestId: s.requestItems.requestId, c: sql<number>`COUNT(*)` }).from(s.requestItems)
          .where(and(inArray(s.requestItems.requestId, buyerReqIds), eq(s.requestItems.isMandatory, true), sql`${s.requestItems.closedWithoutAwardAt} IS NULL`, sql`COALESCE(${s.requestItems.awardedQuantity}, 0) < ${s.requestItems.quantity}`)).groupBy(s.requestItems.requestId)
      : none<{ requestId: string; c: number }>(),
  ]);
  const nameOf = new Map(visible.map((p, i) => [p.id, names[i]]));
  const unawardedOf = new Map(unawarded.map((x) => [x.requestId, Number(x.c)]));
  const actionsOf = new Map<string, string[]>();
  if (opts.actions && visible.length) {
    // one transaction's page: the actions read the whole project row
    for (const p of await d.select().from(s.projects).where(inArray(s.projects.id, visible.map((x) => x.id)))) actionsOf.set(p.id, (await projectActions(d, a, p)).map((x) => x.key));
  }

  // «بانتظارك» stays the one source of "your turn": each item goes to the transaction (and part) whose record it names
  const ownerOfId = new Map<string, { requestId: string; projectId?: string }>();
  for (const r of reqs) ownerOfId.set(r.id, { requestId: r.id });
  for (const q of offers) ownerOfId.set(q.id, { requestId: q.requestId });
  for (const p of visible) { ownerOfId.set(p.id, { requestId: p.requestId, projectId: p.id }); ownerOfId.set(p.contractId, { requestId: p.requestId, projectId: p.id }); }
  const projOf = new Map(visible.map((p) => [p.id, p]));
  for (const i of invoiceRows) if (i.projectId && projOf.has(i.projectId)) ownerOfId.set(i.id, { requestId: projOf.get(i.projectId)!.requestId, projectId: i.projectId });
  for (const x of returns) if (projOf.has(x.projectId)) ownerOfId.set(x.id, { requestId: projOf.get(x.projectId)!.requestId, projectId: x.projectId });
  const pendingByReq = new Map<string, PendingItem[]>();
  const pendingByPart = new Map<string, PendingItem[]>();
  const push = <K>(m: Map<K, PendingItem[]>, k: K, i: PendingItem) => { const l = m.get(k); if (l) l.push(i); else m.set(k, [i]); };
  for (const i of ctx.pending) {
    const owners = idsIn(i).map((id) => ownerOfId.get(id)).filter((x): x is { requestId: string; projectId?: string } => Boolean(x));
    if (!owners.length) continue;
    const reqId = owners[0].requestId;
    push(pendingByReq, reqId, i);
    const part = owners.find((o) => o.projectId)?.projectId;
    if (part) push(pendingByPart, part, i);
  }

  // every row grouped by its owner once (WF-N7): a transaction reads its own rows, never all of them
  const partsOfReq = groupBy(visible, (p) => p.requestId);
  const offersOfReq = groupBy(offers, (q) => q.requestId);
  const auctionOf = indexBy(auctions, (x) => x.requestId);
  const tenderOf = indexBy(tenders, (x) => x.requestId);
  const byPart = <T extends { projectId: string | null }>(rows: T[]) => groupBy(rows, (x) => x.projectId);
  const receiptsOf = byPart(receipts), changesOf = byPart(changes), returnsOf = byPart(returns), claimsOf = byPart(claims), plansOf = byPart(plans), refundsOf = byPart(refundsPending);
  const openDisputesOf = byPart(disputes.filter((x) => !DISPUTE_DONE.includes(x.status)));

  function buildView(r: ReqRow) {
    const isBuyer = isBuyerOf(r);
    const myParts = rowsOf(partsOfReq, r.id);
    const myOffers = isBuyer ? [] : rowsOf(offersOfReq, r.id);
    const member = !isBuyer && members.has(r.id);
    if (!isBuyer && !myParts.length && !myOffers.length && !member) return null;
    const viewer: Viewer = isBuyer ? "buyer" : myOffers.length || myParts.some((p) => providerSide.has(p.id)) ? "provider" : "member";
    const auction = auctionOf.get(r.id) ?? null;
    const tender = tenderOf.get(r.id) ?? null;
    const method = methodOf(r.competitionMode, Boolean(tender));
    const tenderFacts: TenderFacts | null = tender ? { participation: tender.participation, twoEnvelope: tender.twoEnvelope, committeeEnabled: tender.committeeEnabled, prequalDeadline: tender.prequalDeadline, technicalClosedAt: tender.technicalClosedAt, cancelledAt: tender.cancelledAt } : null;
    const comp = { method, requestStatus: r.status as RequestStatus, auction, tender: tenderFacts };
    const variant = variantOf(r.requestType);

    const parts = myParts.map((p) => {
      const c = contractOf.get(p.contractId) ?? null;
      const fin = finance.get(p.id) ?? null;
      const facts: PartFacts = {
        projectStatus: p.status as ProjectStatus,
        contractStatus: (c?.status ?? null) as ContractStatus | null,
        variant,
        receipts: rowsOf(receiptsOf, p.id).map((x) => ({ type: x.type, status: x.status })),
        finance: fin ? { current: fin.current, owed: fin.owed, upcoming: fin.upcoming, remaining: fin.remaining, awaitingConfirmation: fin.awaitingConfirmation, creditOwed: fin.creditOwed } satisfies FinanceFacts : null,
        openChangeOrders: rowsOf(changesOf, p.id).length,
        pendingRefunds: rowsOf(refundsOf, p.id).length,
        openReturns: rowsOf(returnsOf, p.id).length,
        openDisputes: rowsOf(openDisputesOf, p.id).length,
        openWarrantyClaims: rowsOf(claimsOf, p.id).length,
        warranty: { months: null, active: false },
        maintenancePlan: null,
        materials: stages.get(p.id)?.materials ?? null,
      };
      const plan = rowsOf(plansOf, p.id);
      facts.maintenancePlan = (["active", "proposed", "ended"] as const).find((st) => plan.some((x) => x.status === st)) ?? null;
      const w = warrantyOf(p, c?.snapshot ?? null, now);
      facts.warranty = { months: w.months ?? null, active: w.active };
      const st = partStage(facts);
      const pending = pendingByPart.get(p.id) ?? [];
      const mayMoney = canViewInvoices(a, partiesOf(p));
      const valueState: ValueState = !mayMoney ? "restricted" : !fin ? "unknown" : "ok";
      return {
        projectId: p.id, projectNo: p.projectNo, awardId: p.awardId, contractId: p.contractId, contractNo: c?.contractNo ?? null, contractType: c?.type ?? null,
        side: providerSide.has(p.id) ? ("provider" as const) : ("buyer" as const), ...st,
        counterparty: nameOf.get(p.id) ?? null,
        updatedAt: p.updatedAt,
        dims: {
          project: p.status, contract: c?.status ?? null,
          delivery: facts.receipts.some((x) => x.status === "submitted") ? "submitted" : facts.receipts.some((x) => x.status === "accepted") ? "accepted" : "none",
          warranty: w.months ? (w.active ? "active" : p.status === "completed" ? "ended" : "agreed") : "none",
          maintenance: facts.maintenancePlan,
          materials: facts.materials,
        },
        // the figures only for someone who may see the invoices; the closing levels above are the same for everyone with access
        finance: fin && mayMoney ? { ...facts.finance!, currency: fin.currency, paid: fin.paid, credited: fin.credited } : null,
        valueState,
        actions: actionsOf.get(p.id) ?? [],
        waitingOnMe: pending.length > 0,
        pending: pending.map((i) => i.kind),
        next: nextOf(pending),
        disputeIds: rowsOf(openDisputesOf, p.id).map((x) => x.id),
      };
    });

    // the same rule as the request's status (domain/requestSettle.openItems): mandatory lines not awarded and not
    // ended; a request without partial award is settled by its award (WF-N8)
    const unawardedItems = isBuyer && parts.length && r.allowPartialAward ? (unawardedOf.get(r.id) ?? 0) : 0;
    const mother = motherStage({ requestStatus: r.status as RequestStatus, viewer, parts, unawardedItems, hasOffer: myOffers.some((q) => LIVE_OFFER.includes(q.status)) });
    const pending = pendingByReq.get(r.id) ?? [];
    // the mother's value: the sum of the live parts' current values, only when every one of them can be shown
    const live = parts.filter((p) => p.stage !== "cancelled");
    const valueState: ValueState = !live.length ? "none" : live.some((p) => p.valueState === "restricted") ? "restricted" : live.some((p) => p.valueState === "unknown") ? "unknown" : "ok";
    const value = valueState === "ok" ? { amount: round2(live.reduce((acc, p) => acc.plus(p.finance!.current), D(0))), currency: live[0].finance!.currency } : null;
    const lastActivity = new Date(Math.max(r.updatedAt.getTime(), ...parts.map((p) => p.updatedAt.getTime())));
    const counterparties = [...new Map(parts.filter((p) => p.counterparty).map((p) => [JSON.stringify(p.counterparty), p.counterparty as PartyName])).values()];
    return {
      requestId: r.id, requestNo: r.requestNo, title: r.title, requestType: r.requestType, requestKind: r.requestKind, variant, method,
      requestStatus: r.status, isGroup: Boolean(r.groupCode), viewer, createdAt: r.createdAt, lastActivity,
      // the group's own page is where a member follows the request before their share exists
      groupCode: viewer === "member" && !parts.length ? r.groupCode : null,
      competition: { steps: competitionSteps(comp), phase: competitionPhase(comp, now), auctionNo: auction?.auctionNo ?? null, tenderNo: tender?.tenderNo ?? null },
      ...mother,
      unawardedItems,
      counterparties,
      value, valueState,
      waitingOnMe: pending.length > 0,
      pending: pending.map((i) => i.kind),
      next: nextOf(pending),
      parts,
    };
  }

  for (const r of reqs) { const v = buildView(r); if (v) out.set(r.id, v); }
  return out;
}

export type TransactionView = Awaited<ReturnType<typeof viewsFor>> extends Map<string, infer V> ? V : never;
export type TransactionState = Awaited<ReturnType<typeof transactionState>>;

/** «بانتظارك» of one person, shared by the list and the hub for as long as no data changes (WF-N7: it was re-read on every page). */
const pendingGuard = heavyReadGuard<PendingItem[]>({ ttlMs: 20_000, maxConcurrent: 4, maxEntries: 200, maxTotalSize: 200_000, sizeOf: (v) => v.length + 1 });

async function ctxFor(a: Actor, account: string | undefined, d: DbOrTx, now: Date, own = false): Promise<Ctx> {
  const scope = parseAccount(a, account);
  // a caller with its own clock or transaction (tests, a write in progress) reads afresh
  const all = own ? await pendingItemsFor(a, now) : await pendingGuard.read(JSON.stringify([a.user.id, a.user.role]), () => pendingItemsFor(a, now));
  return { a, scope, d, now, pending: account ? all.filter((i) => i.account === account) : all };
}

/**
 * The state of one transaction for this person (optionally in one account). Refuses with NOT_FOUND when the person
 * has no access to the request or any of its parts — the same answer an outsider gets everywhere else.
 */
export async function transactionState(a: Actor, requestId: string, opts: { account?: string; now?: Date; d?: DbOrTx } = {}) {
  const d = opts.d ?? db();
  const now = opts.now ?? new Date();
  const ctx = await ctxFor(a, opts.account, d, now, Boolean(opts.now || opts.d));
  const r = (await d.select().from(s.serviceRequests).where(eq(s.serviceRequests.id, requestId)).limit(1))[0];
  if (!r) throw notFound("Transaction");
  const v = (await viewsFor(ctx, [r], { actions: true })).get(r.id);
  if (!v) throw notFound("Transaction");
  return v;
}

/* ------------------------------------------------------------------------------------------------ «معاملاتي» */

export const TX_LIST_TABS = ["active", "waiting", "held", "closed", "all"] as const;
export type TxListTab = (typeof TX_LIST_TABS)[number];
/** Parallel conditions a transaction can carry whatever its stage (the «الحالة» filter). */
export const TX_CONDITIONS = ["dispute", "change", "return", "payment", "credit", "unawarded"] as const;
const VARIANTS = ["service", "supply", "rental", "recurring"] as const;
const METHODS = ["rfq", "sealed", "auction", "tender"] as const;

export const txListInput = z.object({
  account: accountInput.unwrap(),
  tab: z.enum(TX_LIST_TABS).default("active"),
  q: z.string().trim().max(120).optional(),
  variant: z.enum(VARIANTS).optional(),
  method: z.enum(METHODS).optional(),
  /** one of the six phases, or «multi» for the transactions whose parts stand in different stages */
  phase: z.enum(["sourcing", "contracting", "preparation", "execution", "delivery", "settlement", "multi"] satisfies Array<TxPhase | "multi">).optional(),
  condition: z.enum(TX_CONDITIONS).optional(),
  period: z.enum(["30", "90", "365"]).optional(),
  action: z.string().max(40).optional(),
  page: z.number().int().min(1).max(10_000).default(1),
  pageSize: z.number().int().min(5).max(50).default(20),
});
export type TxListInput = z.infer<typeof txListInput>;

/** The requests this account is party to, in SQL (buyer side, own parts, own offers, own group share), with the filters SQL can apply. */
function candidatesWhere(a: Actor, scope: AccountScope, input: TxListInput, now: Date): SQL {
  const R = s.serviceRequests;
  const side: SQL[] = [];
  const bf = buyerSideFilter(a, scope, R);
  if (bf) side.push(bf);
  const pf = providerSideFilter(a, scope, s.projects);
  if (pf) side.push(sql`${R.id} IN (SELECT ${s.projects.requestId} FROM ${s.projects} WHERE ${pf})`);
  const qf = providerSideFilter(a, scope, s.quotations);
  if (qf) side.push(sql`${R.id} IN (SELECT ${s.quotations.requestId} FROM ${s.quotations} WHERE ${qf} AND ${s.quotations.status} IN (${sql.join(OFFER_SEEN.map((x) => sql`${x}`), sql`, `)}))`);
  if (scope.kind === "buyer") side.push(sql`${R.id} IN (SELECT ${s.requestGroupMembers.requestId} FROM ${s.requestGroupMembers} WHERE ${s.requestGroupMembers.userId} = ${a.user.id} AND ${s.requestGroupMembers.status} = 'joined')`);
  const conds: SQL[] = [side.length ? or(...side)! : sql`1=0`];
  if (input.q) {
    const like = likeTerm(input.q)!;
    const parts = partyFilter(a, scope, s.projects);
    const refs: SQL[] = [
      textMatch(input.q, R.searchText, R.requestNo),
      // a part's own numbers, only among the parts this account holds (an organizer never matches a member's contract)
      sql`${R.id} IN (SELECT ${s.projects.requestId} FROM ${s.projects} WHERE ${parts} AND (${s.projects.projectNo} LIKE ${like} OR ${s.projects.contractId} IN (SELECT ${s.contracts.id} FROM ${s.contracts} WHERE ${s.contracts.contractNo} LIKE ${like})))`,
      sql`${R.id} IN (SELECT ${s.auctions.requestId} FROM ${s.auctions} WHERE ${s.auctions.auctionNo} LIKE ${like})`,
      sql`${R.id} IN (SELECT ${s.tenders.requestId} FROM ${s.tenders} WHERE ${s.tenders.tenderNo} LIKE ${like})`,
    ];
    if (qf) refs.push(sql`${R.id} IN (SELECT ${s.quotations.requestId} FROM ${s.quotations} WHERE ${qf} AND ${s.quotations.quoteNo} LIKE ${like})`);
    conds.push(or(...refs)!);
  }
  if (input.variant === "service") conds.push(sql`(${R.requestType} IS NULL OR ${R.requestType} NOT IN ('supply','rental','recurring'))`);
  else if (input.variant) conds.push(eq(R.requestType, input.variant));
  const hasTender = sql`${R.id} IN (SELECT ${s.tenders.requestId} FROM ${s.tenders})`;
  if (input.method === "tender") conds.push(hasTender);
  else if (input.method) conds.push(sql`(${input.method === "rfq" ? sql`(${R.competitionMode} IS NULL OR ${R.competitionMode} NOT IN ('auction','sealed'))` : eq(R.competitionMode, input.method)} AND NOT ${hasTender})`);
  if (input.period) conds.push(gte(R.createdAt, new Date(now.getTime() - Number(input.period) * 86_400_000)));
  return and(...conds)!;
}

/** What the list filters, counts and sorts on: a few fields of each view, kept small for large accounts (WF-N7). */
type TxSummary = Pick<TransactionView, "requestId" | "requestNo" | "bucket" | "waitingOnMe" | "stage" | "summary" | "unawardedItems" | "pending"> & {
  lastActivity: number;
  flags: Pick<TransactionView["flags"], "disputeOnPart" | "changeOrderPending" | "returnOpen" | "awaitingConfirmation" | "creditOwed">;
};
const summaryOf = (v: TransactionView): TxSummary => ({
  requestId: v.requestId, requestNo: v.requestNo, bucket: v.bucket, waitingOnMe: v.waitingOnMe, stage: v.stage, summary: v.summary,
  unawardedItems: v.unawardedItems, pending: v.pending, lastActivity: v.lastActivity.getTime(),
  flags: { disputeOnPart: v.flags.disputeOnPart, changeOrderPending: v.flags.changeOrderPending, returnOpen: v.flags.returnOpen, awaitingConfirmation: v.flags.awaitingConfirmation, creditOwed: v.flags.creditOwed },
});

const conditionOf: Record<(typeof TX_CONDITIONS)[number], (v: TxSummary) => boolean> = {
  dispute: (v) => v.flags.disputeOnPart > 0,
  change: (v) => v.flags.changeOrderPending > 0,
  return: (v) => v.flags.returnOpen > 0,
  payment: (v) => v.flags.awaitingConfirmation > 0,
  credit: (v) => v.flags.creditOwed > 0,
  unawarded: (v) => v.unawardedItems > 0,
};
const inTab: Record<TxListTab, (v: TxSummary) => boolean> = {
  active: (v) => v.bucket === "active",
  waiting: (v) => v.waitingOnMe,
  held: (v) => v.bucket === "held",
  closed: (v) => v.bucket === "done",
  all: () => true,
};

/** Requests read and computed per step: bounds the memory of one list whatever the size of the account. */
// above a few thousand values MySQL's range optimizer gives up on an IN list and scans the whole table
const SUMMARY_CHUNK = 2_000;
/**
 * The summaries of one account's candidates (SQL filters applied), shared by every tab, phase, condition and page of
 * the list: one computation per account and filters at a time, cached until any data changes (or 20 s, for jobs that
 * change data outside a request), at most two at once in the process.
 */
const summaryGuard = heavyReadGuard<TxSummary[]>({ ttlMs: 20_000, maxConcurrent: 2, maxEntries: 50, maxTotalSize: 150_000, sizeOf: (v) => v.length + 1 });
export const txListGuardStats = () => ({ ...summaryGuard.stats, running: summaryGuard.running, queued: summaryGuard.queued });

async function summariesFor(ctx: Ctx, input: TxListInput, signal: AbortSignal): Promise<TxSummary[]> {
  const { a, d, now } = ctx;
  const R = s.serviceRequests;
  const bf = buyerSideFilter(a, ctx.scope!, R);
  // the candidates with the few columns the stage needs, in one read (no IN list), and whether each is on the buyer side
  const cands = await d.select({ ...R_COLS, buyer: bf ? sql<number>`CASE WHEN ${bf} THEN 1 ELSE 0 END` : sql<number>`0` }).from(R).where(candidatesWhere(a, ctx.scope!, input, now));
  const buyerIds = new Set(cands.filter((x) => Number(x.buyer) === 1).map((x) => x.id));
  // two steps in flight at most: one step's rows are read while the other's are computed (bounded memory, no idle waits)
  const steps = chunks(cands, SUMMARY_CHUNK);
  const results: TxSummary[][] = new Array(steps.length);
  let next = 0;
  const worker = async () => {
    while (next < steps.length) {
      if (signal.aborted) throw new ReadAborted();
      const i = next++;
      results[i] = [...(await viewsFor(ctx, steps[i], { actions: false, names: false, buyerIds })).values()].map(summaryOf);
    }
  };
  await Promise.all([worker(), worker()]);
  return results.flat();
}

/**
 * «معاملاتي»: each transaction once (the mother), with its stage computed by the engine for this account. SQL narrows
 * the candidates (party, search, type, method, period); the phase, condition, «waiting for me» and tab filters need the
 * engine and run on small summaries of the candidates, computed in steps; tab counts follow every filter but the tab,
 * phase counts every filter but the phase. Only the page shown is built in full (names, parts, money), and only the
 * page goes to the browser.
 */
export async function transactionList(a: Actor, input: TxListInput, opts: { now?: Date; d?: DbOrTx; signal?: AbortSignal } = {}) {
  const d = opts.d ?? db();
  const now = opts.now ?? new Date();
  // the cache key holds everything the summaries depend on: who, which account, and the SQL filters (never the tab or page).
  // A test or caller passing its own clock or transaction computes afresh.
  const own = Boolean(opts.now || opts.d);
  const ctx = await ctxFor(a, input.account, d, now, own);
  const scope = ctx.scope!;
  const key = JSON.stringify([a.user.id, a.user.role, input.account, input.q ?? "", input.variant ?? "", input.method ?? "", input.period ?? ""]);
  const views = own ? await summariesFor(ctx, input, opts.signal ?? new AbortController().signal) : await summaryGuard.read(key, (signal) => summariesFor(ctx, input, signal), opts.signal);
  // a phase matches the transaction in it, and a mixed one with a part in it
  const inPhase = (v: TxSummary, ph: TxPhase | "multi") => ph === "multi" ? v.stage === "multi"
    : phaseOf(v.stage) === ph || (v.stage === "multi" && (TX_PHASES[ph] as readonly string[]).some((st) => (v.summary[st as keyof typeof v.summary] ?? 0) > 0));
  const base = views.filter((v) => (!input.condition || conditionOf[input.condition](v)) && (!input.action || v.pending.includes(input.action as never)));
  const filtered = base.filter((v) => !input.phase || inPhase(v, input.phase));
  // counts follow every other filter: the tabs ignore the tab picked, the phases ignore the phase picked
  const tabs = Object.fromEntries(TX_LIST_TABS.map((t) => [t, filtered.filter(inTab[t]).length])) as Record<TxListTab, number>;
  const inTabNow = base.filter(inTab[input.tab]);
  const phases = Object.fromEntries([...TX_PHASE_KEYS, "multi" as const].map((ph) => [ph, inTabNow.filter((v) => inPhase(v, ph)).length])) as Record<TxPhase | "multi", number>;
  const inThisTab = filtered.filter(inTab[input.tab]).sort((x, y) => y.lastActivity - x.lastActivity || y.requestNo.localeCompare(x.requestNo));
  const start = (input.page - 1) * input.pageSize;
  const pageIds = inThisTab.slice(start, start + input.pageSize).map((v) => v.requestId);
  // the page in full, from the same loader (one transaction reads only its own rows, so a page equals its rows in a full batch)
  const pageRows = pageIds.length ? await d.select(R_COLS).from(s.serviceRequests).where(inArray(s.serviceRequests.id, pageIds)) : [];
  const full = await viewsFor(ctx, pageRows, { actions: false });
  const items = pageIds.map((id) => full.get(id)).filter((v): v is TransactionView => Boolean(v));
  // the actions waiting in this account, for the «الإجراء المطلوب» filter (kinds only, from «بانتظارك»)
  const actionKinds = [...new Set(views.flatMap((v) => v.pending))];
  return { items, total: inThisTab.length, page: input.page, pageSize: input.pageSize, tabs, phases, actionKinds, viewerSide: scope.kind === "buyer" || scope.kind === "company" ? ("buyer" as const) : ("provider" as const) };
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
  /** Read only: «معاملاتي» — the transactions of one account, a page at a time, with counts per tab. */
  // the request's signal: a closed browser tab stops the computation once no other caller waits for it (WF-N7)
  list: actorProcedure.input(txListInput).query(({ ctx, input, signal }) => transactionList(ctx.actor, input, { signal })),
});
