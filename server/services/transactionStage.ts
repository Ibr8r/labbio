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
import { and, desc, eq, gte, inArray, lt, or, sql, type SQL } from "drizzle-orm";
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
import { OPEN_CO } from "./projectClosing";
import { stagesFor } from "./projectStage";
import { warrantyOf } from "./warranty";
import { likeTerm, textMatch } from "./paging";
import { TX_PHASES, TX_PHASE_KEYS, phaseOf, type TxPhase } from "../../shared/txPhases";
import { D, round2 } from "../domain/money";
import { chunks, groupBy, indexBy, rowsOf } from "../../shared/collections";
import { heavyReadGuard, ReadAborted } from "./heavyReads";
import { BOARD_COLUMNS, boardColumnOf, cardsPerColumn, type BoardColumn } from "../../shared/txBoard";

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
type TxSummary = Pick<TransactionView, "requestId" | "requestNo" | "bucket" | "waitingOnMe" | "stage" | "summary" | "unawardedItems" | "pending" | "remaining" | "viewer"> & {
  lastActivity: number;
  flags: Pick<TransactionView["flags"], "disputeOnPart" | "changeOrderPending" | "returnOpen" | "awaitingConfirmation" | "creditOwed">;
};
const summaryOf = (v: TransactionView): TxSummary => ({
  requestId: v.requestId, requestNo: v.requestNo, bucket: v.bucket, waitingOnMe: v.waitingOnMe, stage: v.stage, summary: v.summary,
  unawardedItems: v.unawardedItems, pending: v.pending, remaining: v.remaining, viewer: v.viewer, lastActivity: v.lastActivity.getTime(),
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
 * change data outside a request; after that the old result is answered for up to 40 s more while a fresh one is
 * computed in the background), at most two at once in the process.
 */
const summaryGuard = heavyReadGuard<TxSummary[]>({ ttlMs: 20_000, staleMs: 40_000, maxConcurrent: 2, maxEntries: 50, maxTotalSize: 150_000, sizeOf: (v) => v.length + 1 });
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
  // kept in list order, so each page read of the cached summaries sorts an already sorted array (linear)
  return results.flat().sort(byActivity);
}

/**
 * «معاملاتي»: each transaction once (the mother), with its stage computed by the engine for this account. SQL narrows
 * the candidates (party, search, type, method, period); the phase, condition, «waiting for me» and tab filters need the
 * engine and run on small summaries of the candidates, computed in steps; tab counts follow every filter but the tab,
 * phase counts every filter but the phase. Only the page shown is built in full (names, parts, money), and only the
 * page goes to the browser.
 */
/** The account's summaries with the filters that hold for every view of the list (search, type, method, period, condition, action). */
async function filteredSummaries(a: Actor, input: Omit<TxListInput, "page" | "pageSize" | "tab" | "phase"> & { account: string }, opts: { now?: Date; d?: DbOrTx; signal?: AbortSignal }) {
  const d = opts.d ?? db();
  const now = opts.now ?? new Date();
  // the cache key holds everything the summaries depend on: who, which account, and the SQL filters (never the tab or page).
  // A test or caller passing its own clock or transaction computes afresh.
  const own = Boolean(opts.now || opts.d);
  const ctx = await ctxFor(a, input.account, d, now, own);
  const full = { ...input, tab: "all", page: 1, pageSize: 20 } as TxListInput;
  const key = JSON.stringify([a.user.id, a.user.role, input.account, input.q ?? "", input.variant ?? "", input.method ?? "", input.period ?? ""]);
  const views = own ? await summariesFor(ctx, full, opts.signal ?? new AbortController().signal) : await summaryGuard.read(key, (signal) => summariesFor(ctx, full, signal), opts.signal);
  const base = derived(views, `base|${input.condition ?? ""}|${input.action ?? ""}`, () =>
    views.filter((v) => (!input.condition || conditionOf[input.condition](v)) && (!input.action || v.pending.includes(input.action as never))));
  return { ctx, d, now, views, base };
}

/**
 * What a page read derives from one account's cached summaries (the filtered list, tab and phase counts, the tab in
 * order), kept with that summaries array: the next page or tab of the same list reads it instead of going over every
 * summary again (MWV-P2: 100 ms of CPU per page read for a 100k-transaction account). A fresh computation (new array)
 * starts afresh; 16 views per array at most (each holds references, not copies).
 */
const derivedMemo = new WeakMap<TxSummary[], Map<string, unknown>>();
function derived<T>(views: TxSummary[], key: string, make: () => T): T {
  let m = derivedMemo.get(views);
  if (!m) { m = new Map(); derivedMemo.set(views, m); }
  if (m.has(key)) return m.get(key) as T;
  if (m.size >= 16) m.clear();
  const v = make();
  m.set(key, v);
  return v;
}
const byActivity = (x: TxSummary, y: TxSummary) => y.lastActivity - x.lastActivity || y.requestNo.localeCompare(x.requestNo);

// a phase matches the transaction in it, and a mixed one with a part in it
const inPhase = (v: TxSummary, ph: TxPhase | "multi") => ph === "multi" ? v.stage === "multi"
  : phaseOf(v.stage) === ph || (v.stage === "multi" && (TX_PHASES[ph] as readonly string[]).some((st) => (v.summary[st as keyof typeof v.summary] ?? 0) > 0));
const PHASE_KEYS = [...TX_PHASE_KEYS, "multi" as const];
/** The phases a summary counts in, worked out once per cached summary (MWV-P2: recomputed on every page read before). */
const phasesMemo = new WeakMap<TxSummary, ReadonlySet<TxPhase | "multi">>();
const phasesOfSummary = (v: TxSummary) => {
  let set = phasesMemo.get(v);
  if (!set) { set = new Set(PHASE_KEYS.filter((ph) => inPhase(v, ph))); phasesMemo.set(v, set); }
  return set;
};

export async function transactionList(a: Actor, input: TxListInput, opts: { now?: Date; d?: DbOrTx; signal?: AbortSignal } = {}) {
  const { ctx, d, views, base } = await filteredSummaries(a, input, opts);
  const scope = ctx.scope!;
  // one pass over the account: counts follow every other filter (the tabs ignore the tab picked, the phases ignore the
  // phase picked), and the summaries are already in list order, so the tab keeps it without a sort
  const { tabs, phases, inThisTab, actionKinds } = derived(views, `list|${input.condition ?? ""}|${input.action ?? ""}|${input.phase ?? ""}|${input.tab}`, () => {
    const tabs = Object.fromEntries(TX_LIST_TABS.map((t) => [t, 0])) as Record<TxListTab, number>;
    const phases = Object.fromEntries(PHASE_KEYS.map((ph) => [ph, 0])) as Record<TxPhase | "multi", number>;
    const inThisTab: TxSummary[] = [];
    const tabTest = inTab[input.tab];
    for (const v of base) {
      const ph = phasesOfSummary(v);
      const here = tabTest(v);
      if (here) for (const p of ph) phases[p]++;
      if (input.phase && !ph.has(input.phase)) continue;
      for (const t of TX_LIST_TABS) if (inTab[t](v)) tabs[t]++;
      if (here) inThisTab.push(v);
    }
    // the actions waiting in this account, for the «الإجراء المطلوب» filter (kinds only, from «بانتظارك»)
    const kinds = new Set<string>();
    for (const v of views) for (const k of v.pending) kinds.add(k);
    return { tabs, phases, inThisTab, actionKinds: [...kinds] as Array<TxSummary["pending"][number]> };
  });
  const start = (input.page - 1) * input.pageSize;
  const pageIds = inThisTab.slice(start, start + input.pageSize).map((v) => v.requestId);
  const items = await fullViews(ctx, d, pageIds);
  return { items, total: inThisTab.length, page: input.page, pageSize: input.pageSize, tabs: { ...tabs }, phases: { ...phases }, actionKinds: [...actionKinds], viewerSide: sideOf(scope) };
}

const sideOf = (scope: AccountScope) => (scope.kind === "buyer" || scope.kind === "company" ? ("buyer" as const) : ("provider" as const));

/** Some transactions in full, in the order given, from the same loader (one transaction reads only its own rows). */
async function fullViews(ctx: Ctx, d: DbOrTx, ids: string[]) {
  const rows = ids.length ? await d.select(R_COLS).from(s.serviceRequests).where(inArray(s.serviceRequests.id, ids)) : [];
  const full = await viewsFor(ctx, rows, { actions: false });
  return ids.map((id) => full.get(id)).filter((v): v is TransactionView => Boolean(v));
}

/* -------------------------------------------------------------------------------------------- the board (Kanban) */

export const txBoardInput = txListInput.omit({ page: true, pageSize: true, phase: true }).extend({ perColumn: z.number().int().min(3).max(30).default(12) });
export type TxBoardInput = z.infer<typeof txBoardInput>;

/**
 * «معاملاتي» as a board: per column the number of cards and the latest ones, each a part under its mother (shared/txBoard).
 * Read only — the same summaries, tabs and filters as the table, and the same «next» action, which opens the page
 * where the action is taken under its own rules (availableActions, pending). Nothing on the board moves a state.
 */
export async function transactionBoard(a: Actor, input: TxBoardInput, opts: { now?: Date; d?: DbOrTx; signal?: AbortSignal } = {}) {
  const { ctx, d, base } = await filteredSummaries(a, input, opts);
  const showCancelled = input.tab === "closed" || input.tab === "all";
  const inThisTab = base.filter(inTab[input.tab]).sort(byActivity);
  const counts = Object.fromEntries(BOARD_COLUMNS.map((c) => [c, 0])) as Record<BoardColumn, number>;
  // per column, the latest transactions that put a card in it, until the column has enough cards
  const pick = Object.fromEntries(BOARD_COLUMNS.map((c) => [c, [] as string[]])) as Record<BoardColumn, string[]>;
  const taken = Object.fromEntries(BOARD_COLUMNS.map((c) => [c, 0])) as Record<BoardColumn, number>;
  for (const v of inThisTab) {
    for (const [col, n] of Object.entries(cardsPerColumn(v, showCancelled)) as Array<[BoardColumn, number]>) {
      counts[col] += n;
      if (taken[col] < input.perColumn) { pick[col].push(v.requestId); taken[col] += n; }
    }
  }
  const ids = [...new Set(BOARD_COLUMNS.flatMap((c) => pick[c]))];
  const views = new Map((await fullViews(ctx, d, ids)).map((v) => [v.requestId, v]));
  const columns = BOARD_COLUMNS.map((col) => {
    const cards = pick[col].flatMap((id) => { const v = views.get(id); return v ? cardsOf(v, showCancelled).filter((c) => boardColumnOf(c.stage) === col) : []; });
    return { key: col, count: counts[col], cards: cards.slice(0, input.perColumn) };
  });
  const tabs = Object.fromEntries(TX_LIST_TABS.map((t) => [t, base.filter(inTab[t]).length])) as Record<TxListTab, number>;
  return { columns, tabs, viewerSide: sideOf(ctx.scope!) };
}

/** One card of the board: a part, the lines still in competition, or a transaction with no part yet. */
export type TxBoardCard = {
  key: string; kind: "part" | "remaining" | "transaction";
  requestId: string; requestNo: string; title: string; variant: string; method: string; viewer: Viewer; isGroup: boolean; groupCode: string | null; partCount: number;
  stage: string; labels: Partial<Record<string, string>>; projectId: string | null; projectNo: string | null; contractNo: string | null;
  counterparty: PartyName | null; next: TransactionView["next"]; lastActivity: Date; items: number;
  flags: { dispute: boolean; change: boolean; return: boolean; payment: boolean; credit: boolean };
};
const NO_FLAGS = { dispute: false, change: false, return: false, payment: false, credit: false };

/** The cards of one transaction: one per part, the lines still in competition, or the transaction itself before any part. */
function cardsOf(v: TransactionView, showCancelled: boolean): TxBoardCard[] {
  const mother = { requestId: v.requestId, requestNo: v.requestNo, title: v.title, variant: v.variant as string, method: v.method as string, viewer: v.viewer, isGroup: v.isGroup, groupCode: v.groupCode, partCount: v.parts.length };
  const plain = { labels: {}, projectId: null, projectNo: null, contractNo: null, counterparty: null, lastActivity: v.lastActivity, flags: NO_FLAGS };
  if (!v.parts.length) return [{ ...mother, ...plain, key: v.requestId, kind: "transaction", stage: v.stage, next: v.next, items: 0 }];
  const cards: TxBoardCard[] = v.parts.filter((p) => p.stage !== "cancelled" || showCancelled).map((p) => ({
    ...mother, key: p.projectId, kind: "part", stage: p.stage, labels: p.labels, projectId: p.projectId, projectNo: p.projectNo, contractNo: p.contractNo,
    counterparty: p.counterparty, next: p.next, lastActivity: p.updatedAt, items: 0,
    flags: { dispute: p.flags.disputeOpen, change: p.flags.changeOrderPending, return: p.flags.returnOpen, payment: p.flags.awaitingConfirmation, credit: p.flags.creditOwed },
  }));
  // the lines still in competition carry the request's own action (a part's action stays on its part card)
  const ownNext = v.next && !v.parts.some((p) => p.next?.kind === v.next!.kind && p.next?.path === v.next!.path) ? v.next : null;
  if (v.remaining) cards.push({ ...mother, ...plain, key: `${v.requestId}:remaining`, kind: "remaining", stage: v.remaining, next: ownNext, items: v.unawardedItems });
  return cards;
}

/* ------------------------------------------------------------------------------------------------ the calendar */

export const TX_EVENT_KINDS = ["offers_deadline", "final_offer_deadline", "prequal_deadline", "auction_start", "auction_end", "site_visit", "milestone_due", "planned_end", "invoice_due", "payment_stage_due", "maintenance_visit", "warranty_end"] as const;
export type TxEventKind = (typeof TX_EVENT_KINDS)[number];
const DAY = 86_400_000;
/** The most dates one calendar answer carries (the earliest of the range); the total is returned beside them. */
export const CALENDAR_MAX = 1_000;
export const txCalendarInput = z.object({
  account: accountInput.unwrap(),
  from: z.date(),
  to: z.date(),
  /** the viewer's offset from UTC in minutes (Date.getTimezoneOffset), so the days counted are the viewer's days */
  tzOffset: z.number().int().min(-840).max(840).default(0),
}).refine((x) => x.to > x.from && x.to.getTime() - x.from.getTime() <= 62 * DAY, "A calendar range is at most 62 days");

const OPEN_REQ = ["published"];
const LIVE_MS = ["pending", "in_progress"] as const;
const OPEN_INV = ["issued", "pending", "partially_paid", "overdue"] as const;
const LIVE_PROJECT = ["awaiting_confirmation", "scheduled", "in_progress", "awaiting_acceptance", "disputed"];

/**
 * The dates of the account's transactions in a range, from the data only (§18.5): offers deadlines, final-offer rounds,
 * prequalification, auctions, booked site visits, milestones, planned ends, invoices and payment stages due, maintenance
 * visits, warranty ends. Read only. A date shows only where its record does: the request's dates on a transaction
 * the account follows (the list's own candidates), a part's dates on a part it may open (the same partyFilter and
 * partyAccess as the list), money dates only to someone who may see the invoices, a site visit to the buyer and to
 * the provider who booked it. No amounts are shown.
 */
export async function transactionCalendar(a: Actor, input: z.infer<typeof txCalendarInput>, opts: { now?: Date; d?: DbOrTx; signal?: AbortSignal } = {}) {
  const { ctx, d, views } = await filteredSummaries(a, { account: input.account }, opts);
  const scope = ctx.scope!;
  const seen = new Map(views.map((v) => [v.requestId, v]));
  const { from, to } = input;
  const inRange = (col: Parameters<typeof gte>[0]) => and(gte(col, from), lt(col, to))!;
  const R = s.serviceRequests;
  const cands = sql`(SELECT ${R.id} FROM ${R} WHERE ${candidatesWhere(a, scope, { ...input, tab: "all", page: 1, pageSize: 20 } as TxListInput, ctx.now)})`;
  const P = s.projects;
  const partsWhere = and(partyFilter(a, scope, P), sql`${P.requestId} IN ${cands}`)!;
  const partIds = sql`(SELECT ${P.id} FROM ${P} WHERE ${partsWhere})`;
  const [reqs, rounds, tenders, auctions, visits, projects, milestones, invoices, payStages, mVisits] = await Promise.all([
    d.select({ id: R.id, at: R.quotesDeadline, status: R.status }).from(R).where(and(sql`${R.id} IN ${cands}`, inRange(R.quotesDeadline), inArray(R.status, OPEN_REQ as never))),
    d.select({ requestId: s.finalOfferRounds.requestId, at: s.finalOfferRounds.deadline, status: s.finalOfferRounds.status, quotationIds: s.finalOfferRounds.quotationIds }).from(s.finalOfferRounds).where(and(sql`${s.finalOfferRounds.requestId} IN ${cands}`, inRange(s.finalOfferRounds.deadline))),
    d.select({ requestId: s.tenders.requestId, at: s.tenders.prequalDeadline, tenderNo: s.tenders.tenderNo, participation: s.tenders.participation }).from(s.tenders).where(and(sql`${s.tenders.requestId} IN ${cands}`, inRange(s.tenders.prequalDeadline))),
    d.select({ requestId: s.auctions.requestId, startAt: s.auctions.startAt, endAt: s.auctions.endAt, status: s.auctions.status, auctionNo: s.auctions.auctionNo }).from(s.auctions).where(and(sql`${s.auctions.requestId} IN ${cands}`, or(inRange(s.auctions.startAt), inRange(s.auctions.endAt)), inArray(s.auctions.status, ["scheduled", "running"]))),
    d.select({ requestId: s.siteVisitSlots.requestId, at: s.siteVisitSlots.startsAt, providerUserId: s.siteVisitSlots.providerUserId }).from(s.siteVisitSlots).where(and(sql`${s.siteVisitSlots.requestId} IN ${cands}`, inRange(s.siteVisitSlots.startsAt), eq(s.siteVisitSlots.status, "booked"))),
    d.select(P_COLS).from(P).where(partsWhere),
    d.select({ id: s.milestones.id, projectId: s.milestones.projectId, at: s.milestones.dueDate, title: s.milestones.title }).from(s.milestones).where(and(sql`${s.milestones.projectId} IN ${partIds}`, inRange(s.milestones.dueDate), inArray(s.milestones.status, [...LIVE_MS]))),
    d.select({ id: s.invoices.id, projectId: s.invoices.projectId, at: s.invoices.dueDate, invoiceNo: s.invoices.invoiceNo, status: s.invoices.status }).from(s.invoices).where(and(sql`${s.invoices.projectId} IN ${partIds}`, inRange(s.invoices.dueDate), inArray(s.invoices.status, [...OPEN_INV]), sql`${s.invoices.creditForInvoiceId} IS NULL`)),
    // a stage already invoiced shows as its invoice, never twice
    d.select({ id: s.paymentStages.id, projectId: s.paymentStages.projectId, at: s.paymentStages.dueDate }).from(s.paymentStages).where(and(sql`${s.paymentStages.projectId} IN ${partIds}`, inRange(s.paymentStages.dueDate), eq(s.paymentStages.status, "active"), sql`${s.paymentStages.id} NOT IN (SELECT ${s.invoices.paymentStageId} FROM ${s.invoices} WHERE ${s.invoices.paymentStageId} IS NOT NULL AND ${s.invoices.status} <> 'cancelled')`)),
    d.select({ id: s.maintenanceVisits.id, projectId: s.maintenancePlans.projectId, at: s.maintenanceVisits.dueDate }).from(s.maintenanceVisits).innerJoin(s.maintenancePlans, eq(s.maintenancePlans.id, s.maintenanceVisits.planId))
      .where(and(sql`${s.maintenancePlans.projectId} IN ${partIds}`, inRange(s.maintenanceVisits.dueDate), eq(s.maintenanceVisits.status, "scheduled"))),
  ]);
  // the parts this person may open, as the list decides (partyFilter narrows in SQL, partyAccess decides)
  const visible = new Map(projects.filter((p) => seen.has(p.requestId) && ok(() => partyAccess(a, partiesOf(p), "either"))).map((p) => [p.id, p]));
  const money = (p: (typeof projects)[number]) => canViewInvoices(a, partiesOf(p));
  type Ev = { kind: TxEventKind; at: Date; requestId: string; projectId: string | null; projectNo: string | null; ref: string | null; refId: string | null; label: string | null };
  const ev: Ev[] = [];
  const onReq = (requestId: string, kind: TxEventKind, at: Date | null, ref: string | null = null) => { if (at && seen.has(requestId)) ev.push({ kind, at, requestId, projectId: null, projectNo: null, ref, refId: null, label: null }); };
  const onPart = (projectId: string | null, kind: TxEventKind, at: Date | null, x: { ref?: string | null; refId?: string | null; label?: string | null; money?: boolean } = {}) => {
    const p = projectId ? visible.get(projectId) : undefined;
    if (!p || !at || (x.money && !money(p))) return;
    ev.push({ kind, at, requestId: p.requestId, projectId: p.id, projectNo: p.projectNo, ref: x.ref ?? null, refId: x.refId ?? null, label: x.label ?? null });
  };
  for (const r of reqs) onReq(r.id, "offers_deadline", r.at);
  // a final-offer round: the buyer side, and a provider only when one of its own offers is invited to it
  const pqf = providerSideFilter(a, scope, s.quotations);
  const roundReqs = rounds.filter((r) => r.status === "open" && seen.get(r.requestId)?.viewer === "provider").map((r) => r.requestId);
  const myQuotes = new Set(pqf && roundReqs.length ? (await d.select({ id: s.quotations.id }).from(s.quotations).where(and(inArray(s.quotations.requestId, roundReqs), pqf))).map((q) => q.id) : []);
  for (const r of rounds) {
    if (r.status !== "open") continue;
    const v = seen.get(r.requestId);
    const invited = Array.isArray(r.quotationIds) && (r.quotationIds as unknown[]).some((id) => myQuotes.has(String(id)));
    if (v?.viewer === "buyer" || invited) onReq(r.requestId, "final_offer_deadline", r.at);
  }
  for (const t of tenders) if (t.participation === "prequal") onReq(t.requestId, "prequal_deadline", t.at, t.tenderNo);
  for (const x of auctions) {
    if (x.status === "scheduled" && x.startAt >= from && x.startAt < to) onReq(x.requestId, "auction_start", x.startAt, x.auctionNo);
    if (x.endAt >= from && x.endAt < to) onReq(x.requestId, "auction_end", x.endAt, x.auctionNo);
  }
  // a booked visit: the buyer side sees it, a provider only its own booking
  for (const x of visits) { const v = seen.get(x.requestId); if (v && (v.viewer === "buyer" || (v.viewer === "provider" && x.providerUserId === a.user.id))) onReq(x.requestId, "site_visit", x.at); }
  for (const m of milestones) onPart(m.projectId, "milestone_due", m.at, { label: m.title, refId: m.id });
  for (const p of visible.values()) if (LIVE_PROJECT.includes(p.status) && p.endDate && p.endDate >= from && p.endDate < to) onPart(p.id, "planned_end", p.endDate);
  for (const p of visible.values()) if (p.status === "completed" && p.warrantyEndsAt && p.warrantyEndsAt >= from && p.warrantyEndsAt < to) onPart(p.id, "warranty_end", p.warrantyEndsAt);
  for (const i of invoices) onPart(i.projectId, "invoice_due", i.at, { ref: i.invoiceNo, refId: i.id, money: true });
  for (const x of payStages) onPart(x.projectId, "payment_stage_due", x.at, { refId: x.id, money: true });
  for (const x of mVisits) onPart(x.projectId, "maintenance_visit", x.at, { refId: x.id });

  // a bounded answer for very large accounts: the first dates of the range, and how many there are in all
  const total = ev.length;
  // every date counted on its day (the viewer's day), the ones cut off included
  const dayCounts: Record<string, number> = {};
  for (const e of ev) { const k = new Date(e.at.getTime() - input.tzOffset * 60_000).toISOString().slice(0, 10); dayCounts[k] = (dayCounts[k] ?? 0) + 1; }
  ev.sort((x, y) => x.at.getTime() - y.at.getTime() || x.kind.localeCompare(y.kind));
  ev.length = Math.min(ev.length, CALENDAR_MAX);
  // the transactions' names, for the events only
  const reqIds = [...new Set(ev.map((e) => e.requestId))];
  const names = new Map((reqIds.length ? await d.select({ id: R.id, title: R.title, requestNo: R.requestNo, groupCode: R.groupCode }).from(R).where(inArray(R.id, reqIds)) : []).map((r) => [r.id, r]));
  const now = ctx.now;
  const events = ev.map((e) => {
    const r = names.get(e.requestId)!;
    const v = seen.get(e.requestId)!;
    return { ...e, title: r.title, requestNo: r.requestNo, viewer: v.viewer, groupCode: v.viewer === "member" && !e.projectId ? r.groupCode : null, overdue: e.at < now && (e.kind === "invoice_due" || e.kind === "milestone_due" || e.kind === "payment_stage_due" || e.kind === "maintenance_visit") };
  });
  return { events, dayCounts, total, truncated: total > events.length, from, to, viewerSide: sideOf(scope) };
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
  /** Read only: the same transactions as a board — columns by phase, a card per part (Phase 4). Nothing on it moves a state. */
  board: actorProcedure.input(txBoardInput).query(({ ctx, input, signal }) => transactionBoard(ctx.actor, input, { signal })),
  /** Read only: the dates of the account's transactions in a range of at most 62 days (Phase 4). */
  calendar: actorProcedure.input(txCalendarInput).query(({ ctx, input, signal }) => transactionCalendar(ctx.actor, input, { signal })),
});
