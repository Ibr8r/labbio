import { groupShares } from "./groupRequests";
import { ownerNames, ownerView, withOwner } from "./projectOwner";
import { partyImagesFor } from "./profileImages";
import { cancelStages, claimFor, createStages, stagesOf, stageView, syncStages } from "./paymentStages";
import type { PaymentPlan } from "../../shared/paymentPlan";
import { createHash } from "node:crypto";
import { partyProfileIs } from "./partyProfile";
import { accountInput, accountSide, buyerSideFilter, parseAccount, partyFilter, providerSideFilter } from "./accountScope";
import { LOSS_REASONS, LOSS_REASONS_MAX, lossReasonText, packLossReasons, unpackLossReasons } from "../../shared/lossReasons";
import { TRPCError } from "@trpc/server";
import { assertNoLiveRound } from "./finalOffer";
import { activePlan, billingSchedule, periodStarted } from "./maintenance";
import { and, asc, desc, eq, inArray, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import * as s from "../../drizzle/schema";
import { router } from "../_core/trpc";
import {
  actorProcedure,
  audit,
  actorLabel,
  badRequest,
  db,
  forbidden,
  isDup,
  newId,
  notFound,
  notify,
  notifySides,
  orgMembership,
  pageInput,
  paged,
  likeTerm,
  rateLimit,
  requireOrgCap,
  staffProcedure,
  type Actor,
  type DbOrTx,
} from "./core";
import { loadActor } from "./core";
import { isStaffFor, staffUserIds } from "./core";
import { orgCan } from "../domain/permissions";
import { CONTRACT_GROUPS, DEAL_PERIODS, INVOICE_GROUPS, groupCounts, PROJECT_TABS, type ProjectTab, type ContractGroup, type InvoiceGroup } from "../../shared/dealGroups";
import type { OrgRole } from "../domain/constants";
import { nextDocNo } from "../domain/docnum";
import { BILLABLE_TYPES, creditedFor, invoiceBalance, issueReturnCredits, settledStatus } from "./credits";
import { D, round2, round4, computeQuote, lineAmounts, storedFeeSplit, contractTaxBasis, splitByTaxShare, type ContractMoney } from "../domain/money";
import { assertTransition, OPEN_QUOTE_STATES, QUOTE_SM, type QuoteStatus, type RequestStatus, CHANGE_ORDER_SM, CONTRACT_SM, DELIVERY_RECEIPT_SM, DISPUTE_SM, INVOICE_SM, MILESTONE_SM, PAYMENT_SM, PROJECT_SM, REFUND_SM, REQUEST_SM, TransitionError, type ChangeOrderStatus, type MilestoneStatus } from "../domain/statemachine";
import { moveAll, moveStatus } from "./transitions";
import { filterContactInfo, sealedBidsOpen } from "../domain/privacy";
import { assertTenderAwardable } from "./tenderCore";
import { stagesFor } from "./projectStage";
import { projectFinance } from "./projectFinance";
import { approvalActions, findApprovalPolicy, openApproval } from "./requests";
import { assertBuyerAccess, standardTaxRate } from "./quotes";
import { addMonths, agreedWarrantyMonths, claimsOf, linkProofFiles, MAX_PROOF_FILES, proofFilesOf, warrantyOf } from "./warranty";
import type { OrgCapability } from "../domain/permissions";

const dec = z.string().regex(/^\d+(\.\d+)?$/).max(24);
const idIn = z.object({ id: z.string().min(6).max(26) });

function must<T>(v: T | undefined | null, what = "Resource"): T {
  if (v === undefined || v === null) throw notFound(what);
  return v;
}
const first = async <T>(p: Promise<T[]>): Promise<T | null> => (await p)[0] ?? null;
async function selectForUpdate<T>(tx: DbOrTx, q: ReturnType<typeof sql>): Promise<T[]> {
  const [rows] = (await tx.execute(q)) as unknown as [T[]];
  return rows;
}
const lock = <T>(rows: T[], what: string) => must(rows[0], what);

/* ------------------------------------------------------------------ access */

/** Whether this person sees a deal's invoices and payment claims: the parties themselves, or company members with invoice.view. */
export function canViewInvoices(a: Actor, x: DealParties): boolean {
  try { partyAccess(a, x, "either", "invoice.view"); return true; } catch { return false; }
}

/** The payment plan without its invoices or payment state, for a company role that may not see invoices. */
function restrictStages<T extends { state: string; invoice: unknown }>(stages: T[] | null, restricted: boolean): T[] | null {
  if (!stages || !restricted) return stages;
  return stages.map((st) => ({ ...st, invoice: null, state: st.state === "waiting" ? "waiting" : "due" }));
}

export type DealParties = { buyerUserId: number; buyerOrgId: string | null; providerUserId: number; providerOrgId?: string | null };

/** Buyers: owner, or a buyer-org member with the capability. Providers: the provider user or provider-org member. */
export function partyAccess(a: Actor, x: DealParties, side: "buyer" | "provider" | "either", cap?: OrgCapability): "buyer" | "provider" {
  // a company's deal is decided by the person's role in that company, the request's creator included (and a member who
  // left the company keeps no access); only a personal deal belongs to the person alone
  const buyerOk = () => {
    if (!x.buyerOrgId && x.buyerUserId === a.user.id) return true;
    if (x.buyerOrgId) {
      const m = orgMembership(a, x.buyerOrgId);
      if (m) {
        if (!cap || orgCan(m.role, cap)) return true;
        throw forbidden(`Your role (${m.role}) cannot perform this action`);
      }
    }
    return false;
  };
  const providerOk = () => {
    if (x.providerOrgId) {
      const m = orgMembership(a, x.providerOrgId);
      if (m) {
        if (!cap || orgCan(m.role, cap)) return true;
        throw forbidden(`Your role (${m.role}) cannot perform this action`);
      }
    }
    return x.providerUserId === a.user.id;
  };
  if (side === "buyer" && buyerOk()) return "buyer";
  if (side === "provider" && providerOk()) return "provider";
  if (side === "either") {
    if (buyerOk()) return "buyer";
    if (providerOk()) return "provider";
  }
  // a party of this deal asking for the other side's action: say whose action it is (outsiders still get "not found")
  const onSide = (userId: number, orgId: string | null | undefined) => userId === a.user.id || Boolean(orgId && orgMembership(a, orgId));
  if (side === "buyer" && onSide(x.providerUserId, x.providerOrgId)) throw forbidden("Only the client can do this");
  if (side === "provider" && onSide(x.buyerUserId, x.buyerOrgId)) throw forbidden("Only the provider can do this");
  throw notFound("Resource");
}

async function loadRequest(tx: DbOrTx, id: string) {
  return must(await first(tx.select().from(s.serviceRequests).where(eq(s.serviceRequests.id, id))), "Request");
}
async function loadProject(tx: DbOrTx, id: string) {
  return must(await first(tx.select().from(s.projects).where(eq(s.projects.id, id))), "Project");
}
async function loadContract(tx: DbOrTx, id: string) {
  return must(await first(tx.select().from(s.contracts).where(eq(s.contracts.id, id))), "Contract");
}

function partyIds(...parts: Array<number | null | undefined>) {
  return parts.filter((x): x is number => typeof x === "number");
}

/** Recipients of a reveal: the user plus active members of the related organization. */
async function orgUserIds(tx: DbOrTx, orgId: string | null | undefined) {
  if (!orgId) return [] as number[];
  const rows = await tx.select({ u: s.organizationMembers.userId }).from(s.organizationMembers).where(and(eq(s.organizationMembers.orgId, orgId), eq(s.organizationMembers.status, "active")));
  return rows.map((r) => r.u).filter((x): x is number => x !== null);
}

/* --------------------------------------------------------------- awarding */

export const AWARD_INPUT = z.object({
  quotationId: z.string().max(26),
  reason: z.string().max(500).optional(),
  itemIds: z.array(z.string().max(26)).max(200).optional(),
  /** Optional, from a fixed list: why the other offers were not chosen. Sent to those providers without any identity. */
  lossReasons: z.array(z.enum(LOSS_REASONS)).max(LOSS_REASONS_MAX).optional(),
  confirm: z.literal(true),
});

/**
 * Award an offer (full or partial). Atomic: award + contract + project + milestones + identity reveal + audit.
 * When the buying company has an award policy for this amount, nothing is awarded yet: an approval is opened and
 * runs this again, as approved, once the last step agrees (see the registration at the end of this file).
 */
/** One party's share of an award's net/VAT split (a group member's contract carries their own amount, same composition). */
function partyMoney(m: ContractMoney, partyTotal: string): ContractMoney {
  if (D(partyTotal).eq(D(m.total))) return m;
  const ratio = D(m.total).gt(0) ? D(m.tax).div(m.total) : D(0);
  const sp = splitByTaxShare(partyTotal, ratio);
  return { net: round2(sp.net), tax: round2(sp.tax), total: round2(sp.total), taxBasis: m.taxBasis };
}

export async function acceptAwardTx(tx: DbOrTx, a: Actor, input: z.infer<typeof AWARD_INPUT>, approved = false) {
  const q0 = must(await first(tx.select().from(s.quotations).where(eq(s.quotations.id, input.quotationId))), "Quotation");
  const r0 = await loadRequest(tx, q0.requestId);
  // lock the request: serializes concurrent accept requests for the same request
  const rl = (await selectForUpdate<{ id: string; status: string }>(tx, sql`SELECT id, status FROM service_requests WHERE id = ${r0.id} FOR UPDATE`))[0];
  if (!rl) throw notFound("Request");
  assertBuyerAccess(a, r0, "quote.decide");
  if (!["published", "closed", "partially_awarded"].includes(rl.status)) throw badRequest(`Request is already ${rl.status}`);
  await assertNoLiveRound(tx, r0.id);
  const r = await loadRequest(tx, r0.id);
  if (rl.status === "partially_awarded" && !r.allowPartialAward) throw badRequest("Partial award is not enabled on this request");
  const q = must(await first(tx.select().from(s.quotations).where(eq(s.quotations.id, q0.id))), "Quotation");
  if (q.providerUserId === a.user.id) throw badRequest("You cannot award your own offer");
  if (!["submitted", "revised", "shortlisted"].includes(q.status)) throw badRequest(`Offer is ${q.status} and cannot be accepted`);
  // a tender's own rules (technical result, stage) come first: they say why an offer can never win, a reconfirmation only says "not yet"
  await assertTenderAwardable(tx, a, r, q.id, q.providerUserId);
  if (q.needsReconfirmation) throw badRequest("The provider must re-confirm this offer after your revision request");
  if (q.excludedAt) throw badRequest("This offer is excluded from your evaluation. Reconsider it before awarding");
  if (q.validUntil && q.validUntil.getTime() < Date.now()) throw badRequest("This offer has expired");
  if (r.competitionMode === "sealed") {
    if (!sealedBidsOpen(r)) throw badRequest("Sealed bids can only be opened and compared after the official close");
  }
  if (r.competitionMode === "auction") {
    const au = await first(tx.select().from(s.auctions).where(eq(s.auctions.requestId, r.id)));
    if (!au) throw badRequest("Auction not found");
    if (au.endAt.getTime() > Date.now() && au.status !== "closed") throw badRequest("The auction has not ended yet");
    const prior = await first(tx.select().from(s.awards).where(and(eq(s.awards.requestId, r.id), eq(s.awards.providerUserId, q.providerUserId), eq(s.awards.status, "active"))));
    if (prior) throw badRequest("This provider already won an award on this auction");
  }
  if (await first(tx.select().from(s.awards).where(and(eq(s.awards.quotationId, q.id), eq(s.awards.status, "active"))))) throw badRequest("This offer was already awarded");

  const reqItems = await tx.select().from(s.requestItems).where(eq(s.requestItems.requestId, r.id)).orderBy(asc(s.requestItems.itemNo));
  const qItems = await tx.select().from(s.quotationItems).where(eq(s.quotationItems.quotationId, q.id)).orderBy(asc(s.quotationItems.sortOrder));
  const remainingReqItems = reqItems.filter((i) => D(i.quantity).gt(D(i.awardedQuantity)));
  const isPartial = rl.status === "partially_awarded" || Boolean(input.itemIds && input.itemIds.length && input.itemIds.length < reqItems.length);
  if (isPartial && !r.allowPartialAward) throw badRequest("Partial award is not enabled on this request");
  const chosen = new Set(input.itemIds ?? (rl.status === "partially_awarded" ? remainingReqItems.map((i) => i.id) : reqItems.map((i) => i.id)));

  // amount calculation — every line, fee and tax through shared/money (P3, P17, F2, F3)
  let amount = "0.00";
  let money: ContractMoney = { net: "0.00", tax: "0.00", total: "0.00", taxBasis: "lines" };
  let lineItems: Array<{ requestItemId: string; quotationId: string; quantity: string; unitPrice: string; lineTotal: string }> = [];
  let itemsSnapshot: Array<{ requestItemId?: string | null; description: string; quantity: string; unit: string | null; unitPrice: string; taxRatePct: string; lineNet: string; taxAmount: string; lineTotal: string }> = [];
  if (r.competitionMode === "auction") {
    const bid = await first(tx.select().from(s.bids).where(and(eq(s.bids.quotationId, q.id), eq(s.bids.status, "active"))).orderBy(desc(s.bids.seq)));
    if (!bid) throw badRequest("This provider has no active bid");
    // auction bids are announced before VAT, and the auction does not collect a tax rate: the award is the bid as a
    // net amount, with VAT left undetermined (never assumed at the standard rate). See the decisions list (F2).
    amount = round2(bid.amount);
    money = { net: amount, tax: "0.00", total: amount, taxBasis: "undetermined" };
    // every request item is covered by the single auction offer: the whole lot at the winning bid, recorded once
    const n = reqItems.length || 1;
    let left = D(amount);
    for (const [i, ri] of reqItems.entries()) {
      const share = i === reqItems.length - 1 ? left : D(round2(D(amount).div(n)));
      left = left.minus(share);
      lineItems.push({ requestItemId: ri.id, quotationId: q.id, quantity: ri.quantity, unitPrice: round2(D(ri.quantity).gt(0) ? share.div(ri.quantity) : share), lineTotal: round2(share) });
    }
    for (const it of qItems) itemsSnapshot.push({ description: it.description, quantity: it.quantity, unit: it.unit, unitPrice: round2(bid.amount), taxRatePct: "0.0000", lineNet: amount, taxAmount: "0.00", lineTotal: amount });
  } else {
    let net = D(0), tax = D(0);
    for (const it of qItems) {
      if (!it.requestItemId) {
        if (isPartial) continue; // free-form lines belong to a full award
        itemsSnapshot.push({ requestItemId: null, description: it.description, quantity: it.quantity, unit: it.unit, unitPrice: it.unitPrice, taxRatePct: it.taxRatePct, lineNet: round2(it.lineNet), taxAmount: round2(it.taxAmount), lineTotal: round2(it.lineTotal) });
        net = net.plus(it.lineNet); tax = tax.plus(it.taxAmount);
        continue;
      }
      const ri = reqItems.find((x) => x.id === it.requestItemId);
      if (!ri) continue;
      if (!chosen.has(ri.id)) continue;
      const remaining = D(ri.quantity).minus(D(ri.awardedQuantity));
      // a group request is priced per unit: the award takes everyone's units at this moment
      const qty = r.groupCode ? remaining : D(it.quantity).lt(remaining) ? D(it.quantity) : remaining;
      if (qty.lte(0)) continue;
      // the same line rule as the offer, in the offer's own price mode (with or without VAT): P3
      const la = lineAmounts({ quantity: qty.toString(), unitPrice: it.unitPrice, discountPct: it.discountPct, taxRatePct: it.taxRatePct, inclusive: q.taxInclusive });
      net = net.plus(la.net); tax = tax.plus(la.tax);
      itemsSnapshot.push({ requestItemId: ri.id, description: it.description, quantity: round4(qty), unit: it.unit, unitPrice: it.unitPrice, taxRatePct: it.taxRatePct, lineNet: la.net.toFixed(2), taxAmount: la.tax.toFixed(2), lineTotal: la.total.toFixed(2) });
      lineItems.push({ requestItemId: ri.id, quotationId: q.id, quantity: round4(qty), unitPrice: it.unitPrice, lineTotal: la.total.toFixed(2) });
    }
    // the offer's transport and installation fees, net and tax apart (each counted once: P17)
    const fees = storedFeeSplit(q, qItems.reduce((acc, x) => acc.plus(D(x.taxAmount)), D(0)));
    if (isPartial) {
      // partial award: fees and their tax are prorated by the share of the chosen items
      const base = qItems.reduce((acc, x) => acc.plus(D(x.lineNet)), D(0));
      const share = base.gt(0) ? net.div(base) : D(0);
      net = net.plus(D(round2(fees.net.mul(share))));
      tax = tax.plus(D(round2(fees.tax.mul(share))));
    } else {
      net = net.plus(fees.net);
      tax = tax.plus(fees.tax);
    }
    amount = round2(net.plus(tax));
    money = { net: round2(net), tax: round2(tax), total: amount, taxBasis: "lines" };
  }
  if (D(amount).lte(0)) throw badRequest("Award amount must be greater than zero");

  // a company's award policy: the award waits for the company's approvers, then goes ahead in this person's name
  if (r.buyerOrgId && !approved) {
    const policy = await findApprovalPolicy(tx, r.buyerOrgId, amount, "award");
    if (policy) {
      const waiting = await first(tx.select({ id: s.approvalRequests.id }).from(s.approvalRequests).where(and(eq(s.approvalRequests.entityType, "award"), eq(s.approvalRequests.entityId, q.id), eq(s.approvalRequests.status, "pending"))));
      if (waiting) throw badRequest("This award is already waiting for approval");
      const note = JSON.stringify({ requestId: r.id, itemIds: input.itemIds ?? null, reason: input.reason ?? null, lossReasons: input.lossReasons ?? null });
      const approvalRequestId = await openApproval(tx, a, { orgId: r.buyerOrgId, entityType: "award", entityId: q.id, policy, amount, note, titleAr: "ترسية بانتظار موافقتك", titleEn: "Award awaiting your approval", body: `${r.requestNo} · ${r.title}` });
      return { pendingApproval: true as const, approvalRequestId, awardId: null, awardNo: null, contractId: null, contractNo: null, projectId: null, projectNo: null, amount, requestStatus: rl.status, allDone: false };
    }
  }

  const now = new Date();
  const lossReasons = packLossReasons(input.lossReasons);
  const lossList = unpackLossReasons(lossReasons);
  const awardId = newId();
  const awardNo = await nextDocNo(tx, "LAB-AWD", now);
  await tx.insert(s.awards).values({ id: awardId, awardNo, requestId: r.id, quotationId: q.id, providerUserId: q.providerUserId, buyerUserId: r.buyerUserId, buyerOrgId: r.buyerOrgId ?? null, amount, currency: r.currency, status: "active", reason: input.reason ?? null, decidedByUserId: a.user.id });
  for (const li of lineItems) await tx.insert(s.awardItems).values({ id: newId(), awardId, ...li });
  for (const li of lineItems) {
    await tx.update(s.requestItems).set({ awardedQuantity: sql`LEAST(${s.requestItems.quantity}, ${s.requestItems.awardedQuantity} + ${li.quantity})` }).where(eq(s.requestItems.id, li.requestItemId));
  }
  // request status
  const after = await tx.select().from(s.requestItems).where(eq(s.requestItems.requestId, r.id));
  const allDone = after.filter((i) => i.isMandatory).every((i) => D(i.awardedQuantity).gte(D(i.quantity)));
  const nextReqStatus = allDone ? "awarded" : "partially_awarded";
  // R5: request and offers through their machines, only from the state read (a parallel award gets CONFLICT)
  await moveStatus(tx, { sm: REQUEST_SM, table: s.serviceRequests, entityType: "service_request", id: r.id, from: r.status as RequestStatus, to: nextReqStatus, by: "buyer", actorUserId: a.user.id, requestId: r.id, set: { closedAt: r.closedAt ?? now } });
  await moveStatus(tx, { sm: QUOTE_SM, table: s.quotations, entityType: "quotation", id: q.id, from: q.status as QuoteStatus, to: "accepted", by: "buyer", actorUserId: a.user.id, requestId: r.id, set: { decidedAt: now } });
  if (allDone) {
    for (const from of OPEN_QUOTE_STATES) await moveAll(tx, { sm: QUOTE_SM, table: s.quotations, where: eq(s.quotations.requestId, r.id), from, to: "rejected", by: "system", set: { decidedAt: now, decisionReason: "Another offer was selected", lossReasons } });
  }
  // contract
  const cType = r.requestType === "rental" ? "rental_agreement" : r.requestType === "supply" ? "purchase_order" : "service_contract";
  const provider = must(await first(tx.select().from(s.providerProfiles).where(eq(s.providerProfiles.id, q.providerProfileId))), "Provider");
  // a group request: each neighbour gets their own contract and project for their own units (the organizer first);
  // otherwise one party, the client, for the whole award
  const group = r.groupCode ? await groupShares(tx, r.id, amount, itemsSnapshot) : null;
  const parties = group ?? [{ userId: r.buyerUserId, memberId: null as string | null, amount, items: itemsSnapshot, privateAddress: r.privateAddress, units: null as number | null }];
  let contractId = "", contractNo = "", projectId = "", projectNo = "";
  for (const [pi, party] of parties.entries()) {
    const cId = newId();
    const cNo = await nextDocNo(tx, cType === "purchase_order" ? "LAB-PO" : "LAB-CTR", now);
    const snapshot = {
      request: { requestNo: r.requestNo, title: r.title, description: r.description, categoryId: r.categoryId, emirateCode: r.emirateCode, city: r.city, executionMode: r.executionMode, startDate: r.startDate, // the accepted offer's commitments are what was agreed; the request's own values are kept alongside for reference
      paymentTerms: q.paymentTerms ?? r.paymentTerms, warrantyMonths: q.warrantyMonths ?? r.warrantyMonths, requestedPaymentTerms: r.paymentTerms, requestedWarrantyMonths: r.warrantyMonths, siteVisitRequired: r.siteVisitRequired, buyerPrivateAddress: party.privateAddress },
      quotation: { quoteNo: q.quoteNo, pricingModel: q.pricingModel, paymentTerms: q.paymentTerms, paymentPlan: q.paymentPlan ?? null, requestedPaymentPlan: r.paymentPlan ?? null, warrantyMonths: q.warrantyMonths, inclusions: q.inclusions, exclusions: q.exclusions, alternatives: q.alternatives, notes: q.notes, timelineDays: q.timelineDays, taxSnapshot: q.taxSnapshot },
      items: party.items,
      provider: { displayName: provider.displayName, legalName: provider.legalName, licenseNo: provider.licenseNo, licenseAuthority: provider.licenseAuthority, businessType: provider.businessType },
      partial: isPartial,
      // how this contract's value divides into net and VAT (claims and invoices split by it: F1)
      money: partyMoney(money, party.amount),
      ...(group ? { group: { units: party.units, totalUnits: group.reduce((acc, x) => acc + (x.units ?? 0), 0), awardTotal: amount, members: group.length } } : {}),
      termsDraft: true,
    };
    await tx.insert(s.contracts).values({ id: cId, contractNo: cNo, requestId: r.id, awardId, type: cType, buyerUserId: party.userId, buyerOrgId: r.buyerOrgId ?? null, providerUserId: q.providerUserId, providerOrgId: provider.orgId ?? null, status: "issued", snapshot: snapshot as object, total: party.amount, currency: r.currency, issuedAt: now });
    // project + milestones
    const pId = newId();
    const pNo = await nextDocNo(tx, "LAB-PRJ", now);
    await tx.insert(s.projects).values({ id: pId, projectNo: pNo, requestId: r.id, awardId, contractId: cId, buyerUserId: party.userId, buyerOrgId: r.buyerOrgId ?? null, providerUserId: q.providerUserId, providerOrgId: provider.orgId ?? null, title: r.title, status: "awaiting_confirmation", scopeSnapshot: { items: party.items, description: r.description } as object, priceSnapshot: { total: party.amount, currency: r.currency, lines: party.items } as object, startDate: r.startDate ?? null });
    const msSource = party.items.length ? party.items : [{ description: r.title, quantity: "1", unit: null, unitPrice: party.amount, taxRatePct: "0", lineNet: party.amount, taxAmount: "0.00", lineTotal: party.amount }];
    const milestoneByItem = new Map<string, string>();
    for (const [i, it] of msSource.entries()) {
      const mid = newId();
      await tx.insert(s.milestones).values({ id: mid, projectId: pId, title: it.description.slice(0, 300), status: "pending", amount: round2(it.lineNet), sortOrder: i });
      const rid = (it as { requestItemId?: string | null }).requestItemId;
      if (rid) milestoneByItem.set(rid, mid);
    }
    // the accepted offer's payment schedule becomes the contract's stages (one invoice per stage once it is due)
    await createStages(tx, { projectId: pId, contractId: cId, plan: (q.paymentPlan as PaymentPlan | null) ?? null, total: party.amount, itemIdByNo: new Map(reqItems.map((x) => [x.itemNo, x.id])), milestoneByItem });
    if (party.memberId) await tx.update(s.requestGroupMembers).set({ projectId: pId }).where(eq(s.requestGroupMembers.id, party.memberId));
    if (pi === 0) { contractId = cId; contractNo = cNo; projectId = pId; projectNo = pNo; }
  }
  // identity reveal (both directions) — only parties of this deal
  const buyerMembers = await orgUserIds(tx, r.buyerOrgId);
  const providerMembers = await orgUserIds(tx, provider.orgId);
  const revealRows: Array<typeof s.identityReveals.$inferInsert> = [];
  for (const to of [...new Set([q.providerUserId, ...providerMembers])]) revealRows.push({ id: newId(), requestId: r.id, awardId, revealedUserId: r.buyerUserId, revealedToUserId: to, scope: "award_buyer_identity", revealedByUserId: a.user.id });
  for (const to of [...new Set([r.buyerUserId, ...buyerMembers])]) revealRows.push({ id: newId(), requestId: r.id, awardId, revealedUserId: q.providerUserId, revealedToUserId: to, scope: "award_provider_identity", revealedByUserId: a.user.id });
  // a group request: the provider learns who each neighbour is, and each neighbour learns who the provider is
  for (const m of group?.slice(1) ?? []) {
    for (const to of [...new Set([q.providerUserId, ...providerMembers])]) revealRows.push({ id: newId(), requestId: r.id, awardId, revealedUserId: m.userId, revealedToUserId: to, scope: "award_buyer_identity", revealedByUserId: a.user.id });
    revealRows.push({ id: newId(), requestId: r.id, awardId, revealedUserId: q.providerUserId, revealedToUserId: m.userId, scope: "award_provider_identity", revealedByUserId: a.user.id });
  }
  for (const rr of revealRows) await tx.insert(s.identityReveals).values(rr);
  await tx.update(s.contracts).set({ identityRevealedAt: now }).where(eq(s.contracts.awardId, awardId));
  await tx.update(s.providerProfiles).set({ quotesWon: sql`${s.providerProfiles.quotesWon} + 1` }).where(eq(s.providerProfiles.id, provider.id));
  const sellerNotifs = [...new Set([q.providerUserId, ...providerMembers])];
  const buyerNotifs = [...new Set([r.buyerUserId, ...buyerMembers, ...(group?.map((m) => m.userId) ?? [])])];
  await notify(tx, sellerNotifs, { type: "award.won", titleAr: "مبروك! ربحت الطلب", titleEn: "You won the request", bodyEn: `You won ${r.requestNo}. Review the contract and confirm the schedule.`, bodyAr: `فزت بالطلب ${r.requestNo}. راجع العقد وأكّد الجدول الزمني.`, link: `/provider/projects/${projectId}`, priority: "high", dedupeKey: `award:${awardId}` });
  await notify(tx, buyerNotifs, { type: "award.created", titleAr: "تمت الترسية", titleEn: "Award confirmed", bodyEn: `You awarded ${r.requestNo}. Provider identity is now revealed to you.`, bodyAr: `تمت ترسية ${r.requestNo}. أصبحت هوية المزود ظاهرة لك.`, link: `/app/requests/${r.id}`, priority: "high", dedupeKey: `award-b:${awardId}` });
  // notify losing providers (alias only)
  const losers = await tx.select({ u: s.quotations.providerUserId }).from(s.quotations).where(and(eq(s.quotations.requestId, r.id), eq(s.quotations.status, "rejected")));
  const whyEn = lossList.length ? ` Main reason: ${lossReasonText(lossList, "en")}.` : "";
  const whyAr = lossList.length ? ` السبب الرئيسي: ${lossReasonText(lossList, "ar")}.` : "";
  for (const l of losers) await notify(tx, [l.u], { type: "quote.not_selected", titleEn: "Offer not selected", titleAr: "لم يتم اختيار عرضك", bodyEn: `The buyer selected another offer on ${r.requestNo}.${whyEn} Thank you for participating.`, bodyAr: `اختار المشتري عرضاً آخر على ${r.requestNo}.${whyAr} شكراً لمشاركتك.`, link: "/provider/quotes", dedupeKey: `lost:${r.id}` });
  await audit(tx, { actorUserId: a.user.id, actorRole: actorLabel(a), action: "award.create", entityType: "award", entityId: awardId, requestId: r.id, reason: input.reason ?? null, after: { requestId: r.id, quotationId: q.id, amount, currency: r.currency, partial: isPartial, contractNo, projectNo, lossReasons } });
  await audit(tx, { actorUserId: a.user.id, actorRole: actorLabel(a), action: "identity.reveal", entityType: "service_request", entityId: r.id, requestId: r.id, after: { awardId, toBuyer: q.providerUserId, toProvider: r.buyerUserId, scope: "award" } });
  return { pendingApproval: false as const, approvalRequestId: null, awardId, awardNo, contractId, contractNo, projectId, projectNo, amount, requestStatus: nextReqStatus, allDone };
}

export const awardRouter = router({
  /** Buyer accepts a quotation (full or partial). Atomic: award + contract + project + milestones + identity reveal + audit. */
  accept: actorProcedure
    .input(
      AWARD_INPUT,
    )
    .mutation(async ({ ctx, input }) => {
      const a = ctx.actor;
      rateLimit(`award:${a.user.id}`, 30, 60_000);
      const d = db();
      return d.transaction(async (tx) => {
        return acceptAwardTx(tx, a, input);
      });
    }),

  /** Buyer/parties: awards on a request. */
  forRequest: actorProcedure.input(idIn).query(async ({ ctx, input }) => {
    const a = ctx.actor;
    const d = db();
    const r = await loadRequest(d, input.id);
    assertBuyerAccess(a, r, "quote.view");
    const rows = await d.select().from(s.awards).where(and(eq(s.awards.requestId, r.id), eq(s.awards.status, "active"))).orderBy(asc(s.awards.createdAt));
    const contractRows = rows.length ? await d.select().from(s.contracts).where(inArray(s.contracts.awardId, rows.map((x) => x.id))) : [];
    const projFull = rows.length ? await d.select().from(s.projects).where(inArray(s.projects.awardId, rows.map((x) => x.id))) : [];
    const stages = await stagesFor(d, projFull, new Set());
    const projRows = projFull.map((p) => ({ id: p.id, projectNo: p.projectNo, status: p.status, awardId: p.awardId, stage: stages.get(p.id) ?? null }));
    return rows.map((x) => ({ ...x, contract: contractRows.find((c) => c.awardId === x.id) ?? null, project: projRows.find((p) => p.awardId === x.id) ?? null }));
  }),

  get: actorProcedure.input(idIn).query(async ({ ctx, input }) => {
    const a = ctx.actor;
    const d = db();
    const x = must(await first(d.select().from(s.awards).where(eq(s.awards.id, input.id))), "Award");
    const side = partyAccess(a, { buyerUserId: x.buyerUserId, buyerOrgId: x.buyerOrgId, providerUserId: x.providerUserId }, "either", "quote.view");
    return { ...x, side };
  }),

  /** Staff review of partial-award requests is not required; buyer may cancel an award before contract signing. */
  cancel: actorProcedure.input(idIn.extend({ reason: z.string().min(5).max(400) })).mutation(async ({ ctx, input }) => {
    const a = ctx.actor;
    const d = db();
    return d.transaction(async (tx) => {
      const x = must(await first(tx.select().from(s.awards).where(eq(s.awards.id, input.id)).for("update")), "Award");
      // undoing the award is the company's decision again: the same right as making it (quote.decide)
      const side = partyAccess(a, { buyerUserId: x.buyerUserId, buyerOrgId: x.buyerOrgId, providerUserId: x.providerUserId }, "either", "quote.decide");
      if (x.status !== "active") throw badRequest("Award is not active");
      const c = await first(tx.select().from(s.contracts).where(eq(s.contracts.awardId, x.id)));
      if (c && (c.buyerSignedAt || c.providerSignedAt)) throw badRequest("A signed contract cannot be cancelled here; open a dispute or support ticket");
      const p = await first(tx.select().from(s.projects).where(eq(s.projects.awardId, x.id)));
      if (p && p.status !== "awaiting_confirmation") throw badRequest("Work has started; use the dispute or support flow");
      if (side === "provider") throw forbidden("Only the buyer or staff can cancel an award");
      await tx.update(s.awards).set({ status: "cancelled", reason: input.reason }).where(eq(s.awards.id, x.id));
      if (c) await moveStatus(tx, { sm: CONTRACT_SM, table: s.contracts, entityType: "contract", id: c.id, from: c.status, to: "cancelled", by: side === "buyer" ? "buyer" : "admin", actorUserId: a.user.id, requestId: x.requestId, reason: input.reason });
      if (c) await cancelStages(tx, c.id);
      if (p) await moveStatus(tx, { sm: PROJECT_SM, table: s.projects, entityType: "project", id: p.id, from: p.status, to: "cancelled", by: side === "buyer" ? "buyer" : "admin", actorUserId: a.user.id, requestId: p.requestId });
      // restore items
      const lis = await tx.select().from(s.awardItems).where(eq(s.awardItems.awardId, x.id));
      for (const li of lis) await tx.update(s.requestItems).set({ awardedQuantity: sql`GREATEST(0, ${s.requestItems.awardedQuantity} - ${li.quantity})` }).where(eq(s.requestItems.id, li.requestItemId));
      await tx.update(s.serviceRequests).set({ status: "closed" }).where(eq(s.serviceRequests.id, x.requestId));
      await notifySides(tx, { buyers: [x.buyerUserId], providers: [x.providerUserId] }, { type: "award.cancelled", titleEn: "Award cancelled", titleAr: "أُلغيت الترسية", bodyEn: `Award ${x.awardNo} was cancelled: ${input.reason.slice(0, 160)}`, bodyAr: `أُلغيت الترسية ${x.awardNo}.` }, { buyer: `/app/requests/${x.requestId}`, provider: `/provider/quotes` });
      await audit(tx, { actorUserId: a.user.id, actorRole: actorLabel(a), action: "award.cancel", entityType: "award", entityId: x.id, requestId: x.requestId, reason: input.reason });
      return { ok: true };
    });
  }),
});

/* -------------------------------------------------------------- contracts */

function contractTypeLabel(t: string) {
  return t === "purchase_order" ? "Purchase order (LPO)" : t === "rental_agreement" ? "Rental agreement" : "Service contract";
}

export const contractRouter = router({
  list: actorProcedure.input(pageInput.extend({ status: z.string().max(20).optional(), orgId: z.string().max(26).optional(), docType: z.enum(["contract", "lpo"]).optional(), account: accountInput,
    group: z.enum(Object.keys(CONTRACT_GROUPS) as [ContractGroup, ...ContractGroup[]]).optional(), q: z.string().trim().max(120).optional(), period: z.enum(DEAL_PERIODS).optional() })).query(async ({ ctx, input }) => {
    const a = ctx.actor;
    const d = db();
    const conds = [];
    const scope = input.orgId ? null : parseAccount(a, input.account);
    if (scope) conds.push(partyFilter(a, scope, s.contracts));
    // one company's agreements as the client (company workspace "Contracts & LPOs")
    if (input.orgId) {
      if (!orgMembership(a, input.orgId)) throw forbidden("Not a member of this organization");
      conds.push(eq(s.contracts.buyerOrgId, input.orgId));
    }
    if (input.docType === "lpo") conds.push(inArray(s.contracts.type, ["purchase_order", "lpo"]));
    if (input.docType === "contract") conds.push(inArray(s.contracts.type, ["service_contract", "rental_agreement"]));
    const buyer = [eq(s.contracts.buyerUserId, a.user.id)];
    const prov = [eq(s.contracts.providerUserId, a.user.id)];
    if (a.user.role !== "admin") {
      const orgIds = a.memberships.map((m) => m.orgId);
      if (orgIds.length) {
        buyer.push(inArray(s.contracts.buyerOrgId, orgIds));
        prov.push(inArray(s.contracts.providerOrgId, orgIds));
      }
    } else return { items: [], total: 0, page: input.page, pageSize: input.pageSize, groups: groupCounts(CONTRACT_GROUPS, []) };
    if (!scope) conds.push(sql`(${sql.join(buyer, sql` OR `)} OR ${sql.join(prov, sql` OR `)})`);
    // one search box: the agreement number, the request's title or number, the project number, the provider's name as written in the agreement
    const like = likeTerm(input.q);
    if (like) conds.push(sql`(${s.contracts.contractNo} LIKE ${like} OR ${s.contracts.requestId} IN (SELECT id FROM service_requests WHERE title LIKE ${like} OR requestNo LIKE ${like}) OR ${s.contracts.id} IN (SELECT contractId FROM projects WHERE projectNo LIKE ${like}) OR JSON_UNQUOTE(JSON_EXTRACT(${s.contracts.snapshot}, '$.provider.displayName')) LIKE ${like})`);
    if (input.period) conds.push(sql`${s.contracts.issuedAt} >= ${new Date(Date.now() - Number(input.period) * 86_400_000)}`);
    // tab counts follow the search and filters, not the tab itself
    const byStatus = (await d.select({ status: s.contracts.status, c: sql<number>`COUNT(*)` }).from(s.contracts).where(and(...conds)).groupBy(s.contracts.status));
    const groups = groupCounts(CONTRACT_GROUPS, byStatus);
    if (input.group) conds.push(inArray(s.contracts.status, [...CONTRACT_GROUPS[input.group]]));
    if (input.status) conds.push(eq(s.contracts.status, input.status as never));
    const where = and(...conds);
    const total = Number(((await d.execute(sql`SELECT COUNT(*) as c FROM contracts WHERE ${where}`)) as unknown as [Array<{ c: number }>])[0][0]?.c ?? 0);
    const rows = await d.select().from(s.contracts).where(where).orderBy(desc(s.contracts.createdAt)).limit(input.pageSize).offset((input.page - 1) * input.pageSize);
    const reqIds = [...new Set(rows.map((r) => r.requestId))];
    const reqs = reqIds.length ? await d.select({ id: s.serviceRequests.id, requestNo: s.serviceRequests.requestNo, title: s.serviceRequests.title }).from(s.serviceRequests).where(inArray(s.serviceRequests.id, reqIds)) : [];
    const ctrIds = rows.map((r) => r.id);
    const projs = ctrIds.length ? await d.select({ id: s.projects.id, projectNo: s.projects.projectNo, contractId: s.projects.contractId }).from(s.projects).where(inArray(s.projects.contractId, ctrIds)) : [];
    return { ...paged(rows.map((c) => {
      const side = c.buyerUserId === a.user.id || a.memberships.some((m) => m.orgId === c.buyerOrgId) ? "buyer" : "provider";
      const p = projs.find((x) => x.contractId === c.id);
      // whether this side has still to sign (the card's next step); the signing rules themselves are unchanged
      const mySignatureDue = ["issued", "signed_buyer", "signed_provider"].includes(c.status) && (side === "buyer" ? !c.buyerSignedAt : !c.providerSignedAt);
      return { ...c, request: reqs.find((r) => r.id === c.requestId) ?? null, side, project: p ? { id: p.id, projectNo: p.projectNo } : null, mySignatureDue };
    }), total, input), groups };
  }),

  get: actorProcedure.input(idIn).query(async ({ ctx, input }) => {
    const a = ctx.actor;
    const d = db();
    const c = await loadContract(d, input.id);
    const side = partyAccess(a, { buyerUserId: c.buyerUserId, buyerOrgId: c.buyerOrgId, providerUserId: c.providerUserId, providerOrgId: c.providerOrgId }, "either", "quote.view");
    const r = await loadRequest(d, c.requestId);
    const p = await first(d.select().from(s.projects).where(eq(s.projects.contractId, c.id)));
    const changes = await d.select().from(s.changeOrders).where(eq(s.changeOrders.projectId, p?.id ?? "_"));
    const signatures = await d.select({ side: s.contractSignatures.side, typedName: s.contractSignatures.typedName, method: s.contractSignatures.method, documentHash: s.contractSignatures.documentHash, signedAt: s.contractSignatures.signedAt, signerUserId: s.contractSignatures.signerUserId }).from(s.contractSignatures).where(eq(s.contractSignatures.contractId, c.id));
    const awarded = await first(d.select().from(s.awards).where(eq(s.awards.id, c.awardId)));
    const prov = await first(d.select().from(s.providerProfiles).where(partyProfileIs(c.providerUserId, c.providerOrgId)));
    const buyer = await first(d.select({ id: s.users.id, name: s.users.name, email: s.users.email }).from(s.users).where(eq(s.users.id, c.buyerUserId)));
    const provUser = await first(d.select({ id: s.users.id, name: s.users.name, email: s.users.email }).from(s.users).where(eq(s.users.id, c.providerUserId)));
    // identities are revealed once a contract exists: both companies' bilingual names, licence and TRN
    const orgIds = [c.buyerOrgId, c.providerOrgId].filter((x): x is string => Boolean(x));
    const orgs = orgIds.length ? await d.select({ id: s.organizations.id, name: s.organizations.name, nameAr: s.organizations.nameAr, nameEn: s.organizations.nameEn, licenseNo: s.organizations.licenseNo, taxRegNo: s.organizations.taxRegNo, addressLine: s.organizations.addressLine, city: s.organizations.city, emirateCode: s.organizations.emirateCode }).from(s.organizations).where(inArray(s.organizations.id, orgIds)) : [];
    const buyerOrg = orgs.find((o) => o.id === c.buyerOrgId) ?? null;
    const providerOrg = orgs.find((o) => o.id === c.providerOrgId) ?? null;
    return {
      ...c, side, requestNo: r.requestNo, project: p, changeOrders: changes,
      // R2: the sign button follows the same rule as contract.sign (state, my side's signature, company capability)
      canSign: (await import("./availableActions")).canSignContract(a, c),
      signatures: signatures.map((signature) => ({ ...signature, documentHash: signature.documentHash })),
      total: round2(D(c.total).plus(changes.filter((x) => x.status === "approved").reduce((acc, x) => acc.plus(x.priceDelta), D(0)))),
      typeLabel: contractTypeLabel(c.type),
      parties: { buyer: buyer ?? null, buyerOrgName: buyerOrg?.name ?? null, buyerOrg, providerOrg, provider: prov ? { displayName: prov.displayName, legalName: prov.legalName, licenseNo: prov.licenseNo, licenseAuthority: prov.licenseAuthority, userId: prov.userId } : provUser, providerUser: provUser ?? null },
      award: awarded ? { awardNo: awarded.awardNo, amount: awarded.amount } : null,
      disclaimer: "Contract template is a draft for the parties' review; have a qualified legal professional review it. LabiBid is not a party to the contract and issues no tax invoice.",
    };
  }),

  /** Buyer or provider signs electronically with an auditable typed-name acceptance record. */
  sign: actorProcedure.input(idIn.extend({ confirmRead: z.literal(true), typedName: z.string().min(2).max(200) })).mutation(async ({ ctx, input }) => {
    const a = ctx.actor;
    const d = db();
    return d.transaction(async (tx) => {
      // locked: the buyer and the provider signing at the same moment must end in "active", not in one side's state (R2)
      const c = must(await first(tx.select().from(s.contracts).where(eq(s.contracts.id, input.id)).for("update")), "Contract");
      const side = partyAccess(a, { buyerUserId: c.buyerUserId, buyerOrgId: c.buyerOrgId, providerUserId: c.providerUserId, providerOrgId: c.providerOrgId }, "either", "contract.sign");
      if (!["issued", "signed_buyer", "signed_provider"].includes(c.status)) throw badRequest(`Contract is ${c.status}`);
      const now = new Date();
      const reqIp = ctx.req?.ip ?? ctx.req?.headers?.["x-forwarded-for"]?.toString().split(",")[0]?.trim() ?? null;
      const reqUa = (typeof ctx.req?.get === "function" ? ctx.req.get("user-agent") : ctx.req?.headers?.["user-agent"]?.toString())?.slice(0, 500) ?? null;
      if (side === "buyer" && !c.buyerSignedAt) {
        const signedAt = now;
        const documentHash = createHash("sha256").update(JSON.stringify({ contractId: c.id, contractNo: c.contractNo, version: c.version, snapshot: c.snapshot, total: c.total, currency: c.currency })).digest("hex");
        await tx.insert(s.contractSignatures).values({ id: newId(), contractId: c.id, side, signerUserId: a.user.id, typedName: input.typedName.trim(), documentHash, signedAt, ipAddress: reqIp, userAgent: reqUa });
        await moveStatus(tx, { sm: CONTRACT_SM, table: s.contracts, entityType: "contract", id: c.id, from: c.status, to: c.providerSignedAt ? "active" : "signed_buyer", by: "buyer", actorUserId: a.user.id, requestId: c.requestId, set: { buyerSignedAt: signedAt, buyerSignedBy: a.user.id } });
      } else if (side === "provider" && !c.providerSignedAt) {
        const signedAt = now;
        const documentHash = createHash("sha256").update(JSON.stringify({ contractId: c.id, contractNo: c.contractNo, version: c.version, snapshot: c.snapshot, total: c.total, currency: c.currency })).digest("hex");
        await tx.insert(s.contractSignatures).values({ id: newId(), contractId: c.id, side, signerUserId: a.user.id, typedName: input.typedName.trim(), documentHash, signedAt, ipAddress: reqIp, userAgent: reqUa });
        await moveStatus(tx, { sm: CONTRACT_SM, table: s.contracts, entityType: "contract", id: c.id, from: c.status, to: c.buyerSignedAt ? "active" : "signed_provider", by: "provider", actorUserId: a.user.id, requestId: c.requestId, set: { providerSignedAt: signedAt, providerSignedBy: a.user.id } });
      } else throw badRequest("You already signed this contract");
      const updated = await loadContract(tx, c.id);
      if (updated.status === "active") {
        const p0 = await first(tx.select().from(s.projects).where(eq(s.projects.contractId, c.id)));
        // the second signature schedules the project (a move that follows the contract: system)
        if (p0 && p0.status === "awaiting_confirmation") await moveStatus(tx, { sm: PROJECT_SM, table: s.projects, entityType: "project", id: p0.id, from: p0.status, to: "scheduled", by: "system", actorUserId: a.user.id, requestId: p0.requestId });
        const p = await first(tx.select().from(s.projects).where(eq(s.projects.contractId, c.id)));
        await notifySides(tx, { buyers: [c.buyerUserId], providers: [c.providerUserId] }, { type: "contract.active", titleEn: "Contract is active", titleAr: "العقد نشط الآن", bodyEn: `Both parties signed ${c.contractNo}. Work can start.`, bodyAr: `وقّع الطرفان العقد ${c.contractNo}. يمكن البدء بالعمل.` }, { buyer: `/app/contracts/${c.id}`, provider: `/provider/contracts/${c.id}` });
        if (p) await audit(tx, { actorUserId: a.user.id, actorRole: actorLabel(a), action: "project.scheduled", entityType: "project", entityId: p.id });
        if (p) await syncStages(tx, p.id); // a stage due on signing
      }
      await audit(tx, { actorUserId: a.user.id, actorRole: side, action: "contract.sign", entityType: "contract", entityId: c.id, after: { side, typedName: input.typedName.slice(0, 60), status: updated.status } });
      return { status: updated.status, side };
    });
  }),
});

/* --------------------------------------------------------------- projects */

/** Project states the project machine lets move to "disputed" (PROJECT_SM). */
export const DISPUTABLE_PROJECT: string[] = ["in_progress", "awaiting_acceptance", "completed"];
const PROJECT_SIDE_CAP = { update: "project.update" as OrgCapability, accept: "project.accept" as OrgCapability };

async function projectParties(p: typeof s.projects.$inferSelect): Promise<DealParties> {
  return { buyerUserId: p.buyerUserId, buyerOrgId: p.buyerOrgId, providerUserId: p.providerUserId, providerOrgId: p.providerOrgId };
}
async function setProjectStatus(tx: DbOrTx, p: typeof s.projects.$inferSelect, to: typeof s.projects.$inferSelect["status"], by: "buyer" | "provider" | "system") {
  // R5: through the state machine, only from the state it was read in, and logged (services/transitions.ts)
  await moveStatus(tx, { sm: PROJECT_SM, table: s.projects, entityType: "project", id: p.id, from: p.status, to, by, requestId: p.requestId });
}
async function refreshProgress(tx: DbOrTx, projectId: string) {
  const ms = await tx.select().from(s.milestones).where(eq(s.milestones.projectId, projectId));
  if (!ms.length) return;
  const done = ms.filter((m) => m.status === "accepted").length;
  await tx.update(s.projects).set({ progress: Math.round((done / ms.length) * 100) }).where(eq(s.projects.id, projectId));
}

/**
 * R3: the tabs of «المشاريع» as SQL over projects, from the existing statuses of the project, its contract and its
 * invoices. Nothing is stored or changed to fill a tab. The seven tabs do not overlap.
 * «مغلقة مالياً»: the work is completed, no billable invoice is still open, and what was paid plus credit notes covers
 * the contract total. «موقوفة أو ملغاة»: a dispute is open (the platform has no separate «suspended» status) or cancelled.
 */
function projectTabSql(): Record<ProjectTab, SQL> {
  const st = s.projects.status;
  const cSigned = sql`(SELECT c.status FROM contracts c WHERE c.id = ${s.projects.contractId}) IN ('active','completed','disputed')`;
  const openBill = sql`EXISTS (SELECT 1 FROM invoices i WHERE i.contractId = ${s.projects.contractId} AND i.type IN ('invoice','payment_claim') AND i.status IN ('draft','issued','pending','partially_paid','overdue'))`;
  const settled = sql`(SELECT COALESCE(SUM(CASE WHEN i.type IN ('invoice','payment_claim') THEN i.amountPaid WHEN i.type = 'credit_note' THEN i.total ELSE 0 END), 0) FROM invoices i WHERE i.contractId = ${s.projects.contractId} AND i.status <> 'cancelled')
    >= (SELECT c.total FROM contracts c WHERE c.id = ${s.projects.contractId})`;
  const closed = sql`(${st} = 'completed' AND NOT ${openBill} AND ${settled})`;
  return {
    sign: sql`(${st} IN ('awaiting_confirmation','scheduled') AND NOT ${cSigned})`,
    start: sql`(${st} IN ('awaiting_confirmation','scheduled') AND ${cSigned})`,
    progress: sql`${st} = 'in_progress'`,
    acceptance: sql`${st} = 'awaiting_acceptance'`,
    complete: sql`(${st} = 'completed' AND NOT ${closed})`,
    closed,
    held: sql`${st} IN ('disputed','cancelled')`,
  };
}

export const projectRouter = router({
  /** Projects where the caller is buyer or provider. */
  list: actorProcedure.input(pageInput.extend({ status: z.string().max(24).optional(), tab: z.enum(PROJECT_TABS).optional(), side: z.enum(["buyer", "provider"]).optional(), account: accountInput })).query(async ({ ctx, input }) => {
    const a = ctx.actor;
    const d = db();
    const conds = [];
    const scope = parseAccount(a, input.account);
    const orgIds = a.memberships.map((m) => m.orgId);
    const buyerConds = orgIds.length ? [eq(s.projects.buyerUserId, a.user.id), inArray(s.projects.buyerOrgId, orgIds)] : [eq(s.projects.buyerUserId, a.user.id)];
    const provConds = orgIds.length ? [eq(s.projects.providerUserId, a.user.id), inArray(s.projects.providerOrgId, orgIds)] : [eq(s.projects.providerUserId, a.user.id)];
    if (scope) conds.push(partyFilter(a, scope, s.projects));
    else if (input.side === "buyer") conds.push(sql`(${sql.join(buyerConds, sql` OR `)})`);
    else if (input.side === "provider") conds.push(sql`(${sql.join(provConds, sql` OR `)})`);
    else conds.push(sql`((${sql.join(buyerConds, sql` OR `)}) OR (${sql.join(provConds, sql` OR `)}))`);
    if (input.status) conds.push(eq(s.projects.status, input.status as never));
    // the tab counts follow the account and the status filter, not the tab picked
    const tabSql = projectTabSql();
    const base = and(...conds);
    const tc = ((await d.execute(sql`SELECT COUNT(*) AS \`all\`, ${sql.join(PROJECT_TABS.map((k) => sql`SUM(CASE WHEN ${tabSql[k]} THEN 1 ELSE 0 END) AS ${sql.raw(`\`${k}\``)}`), sql`, `)} FROM projects WHERE ${base}`)) as unknown as [Array<Record<string, unknown>>])[0][0] ?? {};
    const tabs = Object.fromEntries((["all", ...PROJECT_TABS] as const).map((k) => [k, Number(tc[k] ?? 0)])) as Record<"all" | ProjectTab, number>;
    if (input.tab) conds.push(tabSql[input.tab]);
    const where = and(...conds);
    const total = Number(((await d.execute(sql`SELECT COUNT(*) as c FROM projects WHERE ${where}`)) as unknown as [Array<{ c: number }>])[0][0]?.c ?? 0);
    const rows = await d.select().from(s.projects).where(where).orderBy(desc(s.projects.createdAt)).limit(input.pageSize).offset((input.page - 1) * input.pageSize);
    const reqIds = [...new Set(rows.map((r) => r.requestId))];
    const reqs = reqIds.length ? await d.select({ id: s.serviceRequests.id, requestNo: s.serviceRequests.requestNo }).from(s.serviceRequests).where(inArray(s.serviceRequests.id, reqIds)) : [];
    const sideOf = (p: (typeof rows)[number]) => (scope ? accountSide(scope) : input.side ?? (p.buyerUserId === a.user.id || orgIds.includes(p.buyerOrgId ?? "") ? "buyer" : "provider"));
    const stages = await stagesFor(d, rows, new Set(rows.filter((p) => sideOf(p) === "provider").map((p) => p.id)));
    return { ...paged(rows.map((p) => ({ ...p, requestNo: reqs.find((r) => r.id === p.requestId)?.requestNo ?? null, side: buyerConds.length && (p.buyerUserId === a.user.id || orgIds.includes(p.buyerOrgId ?? "")) ? "buyer" : "provider", stage: stages.get(p.id) ?? null })), total, input), tabs };
  }),

  /**
   * Projects grouped by stage for the follow-up board: everything still running, plus finished work that is under
   * warranty or ended in the last 90 days. Same visibility as list.
   */
  board: actorProcedure.input(z.object({ side: z.enum(["buyer", "provider"]).optional(), account: accountInput }).optional()).query(async ({ ctx, input }) => {
    const a = ctx.actor;
    const d = db();
    const scope = parseAccount(a, input?.account);
    const orgIds = a.memberships.map((m) => m.orgId);
    const buyerConds = orgIds.length ? [eq(s.projects.buyerUserId, a.user.id), inArray(s.projects.buyerOrgId, orgIds)] : [eq(s.projects.buyerUserId, a.user.id)];
    const provConds = orgIds.length ? [eq(s.projects.providerUserId, a.user.id), inArray(s.projects.providerOrgId, orgIds)] : [eq(s.projects.providerUserId, a.user.id)];
    const conds = [sql`${s.projects.status} <> 'cancelled'`, sql`(${s.projects.status} <> 'completed' OR ${s.projects.updatedAt} > ${new Date(Date.now() - 90 * 86400_000)} OR ${s.projects.warrantyEndsAt} > ${new Date()})`];
    if (scope) conds.push(partyFilter(a, scope, s.projects));
    else if (input?.side === "buyer") conds.push(sql`(${sql.join(buyerConds, sql` OR `)})`);
    else if (input?.side === "provider") conds.push(sql`(${sql.join(provConds, sql` OR `)})`);
    else conds.push(sql`((${sql.join(buyerConds, sql` OR `)}) OR (${sql.join(provConds, sql` OR `)}))`);
    const rows = await d.select().from(s.projects).where(and(...conds)).orderBy(desc(s.projects.updatedAt)).limit(300);
    const isBuyer = (p: (typeof rows)[number]) => (scope ? accountSide(scope) === "buyer" : input?.side ? input.side === "buyer" : p.buyerUserId === a.user.id || orgIds.includes(p.buyerOrgId ?? ""));
    const stages = await stagesFor(d, rows, new Set(rows.filter((p) => !isBuyer(p)).map((p) => p.id)));
    const reqIds = [...new Set(rows.map((r) => r.requestId))];
    const reqs = reqIds.length ? await d.select({ id: s.serviceRequests.id, title: s.serviceRequests.title, branchId: s.serviceRequests.branchId, costCenterId: s.serviceRequests.costCenterId }).from(s.serviceRequests).where(inArray(s.serviceRequests.id, reqIds)) : [];
    const branchIds = [...new Set(reqs.map((r) => r.branchId).filter(Boolean))] as string[];
    const branchRows = branchIds.length ? await d.select({ id: s.branches.id, name: s.branches.name }).from(s.branches).where(inArray(s.branches.id, branchIds)) : [];
    // the other party, named as on the project page (identities are shown to both sides once awarded)
    const provProfiles = rows.length ? await d.select({ userId: s.providerProfiles.userId, orgId: s.providerProfiles.orgId, displayName: s.providerProfiles.displayName }).from(s.providerProfiles)
      .where(sql`${s.providerProfiles.userId} IN (${sql.join([...new Set(rows.map((p) => p.providerUserId))].map((x) => sql`${x}`), sql`, `)})`) : [];
    const buyerOrgIds = [...new Set(rows.map((p) => p.buyerOrgId).filter(Boolean))] as string[];
    const orgRows = buyerOrgIds.length ? await d.select({ id: s.organizations.id, name: s.organizations.name, nameAr: s.organizations.nameAr, nameEn: s.organizations.nameEn }).from(s.organizations).where(inArray(s.organizations.id, buyerOrgIds)) : [];
    const buyerUsers = rows.length ? await d.select({ id: s.users.id, name: s.users.name }).from(s.users).where(inArray(s.users.id, [...new Set(rows.map((p) => p.buyerUserId))])) : [];
    // the person in charge on the caller's own side only
    const ownerOf = (p: (typeof rows)[number]) => (isBuyer(p) ? p.buyerOwnerUserId : p.providerOwnerUserId) ?? null;
    const owners = await ownerNames(d, rows.map(ownerOf).filter((x): x is number => x !== null));
    const images = await partyImagesFor(rows);
    return {
      items: rows.map((p, i) => {
        const r = reqs.find((x) => x.id === p.requestId);
        const buyer = isBuyer(p);
        const prov = provProfiles.find((x) => (p.providerOrgId ? x.orgId === p.providerOrgId : x.userId === p.providerUserId && !x.orgId)) ?? provProfiles.find((x) => x.userId === p.providerUserId);
        const org = orgRows.find((o) => o.id === p.buyerOrgId);
        const snap = (p.priceSnapshot ?? {}) as { total?: string | null; currency?: string | null };
        return {
          id: p.id, projectNo: p.projectNo, title: r?.title ?? p.title, status: p.status, side: buyer ? ("buyer" as const) : ("provider" as const),
          counterparty: buyer ? (prov?.displayName ?? null) : org ? { ar: org.nameAr ?? org.name, en: org.nameEn ?? org.name } : (buyerUsers.find((u) => u.id === p.buyerUserId)?.name ?? null),
          counterpartyImage: buyer ? images[i].provider : images[i].buyer,
          total: snap.total ?? null, currency: snap.currency ?? null, startDate: p.startDate, updatedAt: p.updatedAt,
          // a company's branches are its own business: only its own side sees them
          branch: buyer && r?.branchId ? (branchRows.find((b) => b.id === r.branchId)?.name ?? null) : null,
          stage: stages.get(p.id)!,
          owner: ownerOf(p) ? { userId: ownerOf(p)!, name: owners.get(ownerOf(p)!) ?? null, isMe: ownerOf(p) === a.user.id } : null,
        };
      }),
    };
  }),

  get: actorProcedure.input(idIn).query(async ({ ctx, input }) => {
    const a = ctx.actor;
    const d = db();
    const p = await loadProject(d, input.id);
    const parties = await projectParties(p);
    const side = partyAccess(a, parties, "either", "quote.view");
    // invoices, payment claims and their payment state need invoice.view (company roles); the rest of the project does not
    const invoicesRestricted = !canViewInvoices(a, parties);
    const [ms, contract, req, receipts, changes, allInvoices, reviewRows, disputesRows, prov, convos] = await Promise.all([
      d.select().from(s.milestones).where(eq(s.milestones.projectId, p.id)).orderBy(asc(s.milestones.sortOrder)),
      loadContract(d, p.contractId),
      loadRequest(d, p.requestId),
      d.select().from(s.deliveryReceipts).where(eq(s.deliveryReceipts.projectId, p.id)).orderBy(desc(s.deliveryReceipts.createdAt)),
      d.select().from(s.changeOrders).where(eq(s.changeOrders.projectId, p.id)).orderBy(asc(s.changeOrders.changeNo)),
      d.select().from(s.invoices).where(eq(s.invoices.projectId, p.id)).orderBy(desc(s.invoices.createdAt)),
      d.select().from(s.reviews).where(eq(s.reviews.projectId, p.id)),
      d.select().from(s.disputes).where(eq(s.disputes.projectId, p.id)),
      first(d.select().from(s.providerProfiles).where(partyProfileIs(p.providerUserId, p.providerOrgId))),
      d.select({ id: s.conversations.id }).from(s.conversations).where(eq(s.conversations.projectId, p.id)),
    ]);
    const buyerUser = await first(d.select({ id: s.users.id, name: s.users.name, email: s.users.email }).from(s.users).where(eq(s.users.id, p.buyerUserId)));
    const provUser = await first(d.select({ id: s.users.id, name: s.users.name, email: s.users.email }).from(s.users).where(eq(s.users.id, p.providerUserId)));
    const invoices = invoicesRestricted ? [] : allInvoices;
    // the client as the contract names it: the company when a company bought, otherwise the person
    const buyerOrg = p.buyerOrgId ? await first(d.select({ name: s.organizations.name, nameAr: s.organizations.nameAr, nameEn: s.organizations.nameEn }).from(s.organizations).where(eq(s.organizations.id, p.buyerOrgId))) : null;
    const changeTotal = changes.filter((x) => x.status === "approved").reduce((acc, x) => acc.plus(x.priceDelta), D(0));
    const proof = await proofFilesOf(d, p.id);
    const warranty = warrantyOf(p, contract.snapshot);
    return {
      ...p, side, milestones: ms.map((m) => ({ ...m, files: proof.byMilestone.get(m.id) ?? [] })),
      warranty: { months: warranty.months, endsAt: warranty.endsAt, active: warranty.active, daysLeft: warranty.daysLeft },
      warrantyClaims: await claimsOf(d, p.id, proof.byClaim), contract: { id: contract.id, contractNo: contract.contractNo, type: contract.type, status: contract.status, buyerSignedAt: contract.buyerSignedAt, providerSignedAt: contract.providerSignedAt, total: contract.total, currency: contract.currency, snapshot: contract.snapshot },
      request: { id: req.id, requestNo: req.requestNo, title: req.title, emirateCode: req.emirateCode, city: req.city, privateAddress: side === "provider" || side === "buyer" ? req.privateAddress : null },
      deliveryReceipts: receipts, changeOrders: changes, invoices,
      contractTotal: round2(D(contract.total).plus(changeTotal)),
      reviews: reviewRows.map((x) => ({ id: x.id, authorUserId: x.authorUserId, targetType: x.targetType, rating: x.rating, comment: x.comment, status: x.status, createdAt: x.createdAt, replyText: x.replyText, mine: x.authorUserId === a.user.id })),
      disputes: disputesRows.map((x) => ({ id: x.id, disputeNo: x.disputeNo, status: x.status, reason: x.reason, openedByUserId: x.openedByUserId, createdAt: x.createdAt })),
      conversationIds: convos.map((c) => c.id),
      provider: prov ? { profileId: prov.id, userId: prov.userId, displayName: prov.displayName, legalName: prov.legalName, licenseNo: prov.licenseNo, rating: prov.reviewCount ? Math.round((prov.ratingSum / prov.reviewCount) * 10) / 10 : null, reviewCount: prov.reviewCount } : null,
      buyerUser: buyerUser ?? null, providerUser: provUser ?? null, buyerOrg: buyerOrg ?? null,
      partyImages: (await partyImagesFor([p]))[0],
      canStart: side === "provider" && contract.status === "active",
      // R2 (A3/V13): what this person may do now, from the procedures' own checks (side, company capability, state)
      actions: await (await import("./availableActions")).projectActions(d, a, p),
      stage: (await stagesFor(d, [p], new Set(side === "provider" ? [p.id] : []))).get(p.id)!,
      paymentStages: restrictStages(await stageView(d, p, round2(D(contract.total).plus(changeTotal))), invoicesRestricted),
      invoicesRestricted,
      ownerInfo: await ownerView(d, a, p),
      // a partial award: the other parts of the same request on my side only (a provider never sees another provider's part)
      siblings: (await d.select({ id: s.projects.id, projectNo: s.projects.projectNo, status: s.projects.status }).from(s.projects)
        .where(and(eq(s.projects.requestId, p.requestId), side === "buyer" ? eq(s.projects.buyerUserId, p.buyerUserId) : eq(s.projects.providerUserId, p.providerUserId)))
        .orderBy(asc(s.projects.createdAt))).map((x) => ({ ...x, current: x.id === p.id })),
    };
  }),

  /**
   * The transaction's financial summary (read only), computed on the server from the existing rows. The contract's
   * own value is visible to every party who sees the project; payment figures need the company role that sees
   * invoices (invoice.view), otherwise only the contract value is returned and the rest is marked as restricted.
   */
  finance: actorProcedure.input(idIn).query(async ({ ctx, input }) => {
    const a = ctx.actor;
    const d = db();
    const p = await loadProject(d, input.id);
    const parties = await projectParties(p);
    partyAccess(a, parties, "either", "quote.view");
    let restricted = false;
    try { partyAccess(a, parties, "either", "invoice.view"); } catch (e) { if (e instanceof TRPCError && e.code === "FORBIDDEN") restricted = true; else throw e; }
    const contract = await loadContract(d, p.contractId);
    const f = await projectFinance(d, p, contract);
    if (!restricted) return { restricted: false as const, ...f };
    return { restricted: true as const, currency: f.currency, original: f.original, approvedChanges: f.approvedChanges, current: f.current };
  }),

  /** Provider starts work (contract must be active). */
  start: actorProcedure.input(idIn).mutation(async ({ ctx, input }) => {
    const a = ctx.actor;
    const d = db();
    return d.transaction(async (tx) => {
      const p = await loadProject(tx, input.id);
      partyAccess(a, await projectParties(p), "provider", PROJECT_SIDE_CAP.update);
      const c = await loadContract(tx, p.contractId);
      if (c.status !== "active") throw badRequest("Both parties must sign the contract before work starts");
      await setProjectStatus(tx, p, "in_progress", "provider");
      await tx.update(s.projects).set({ startDate: p.startDate ?? new Date() }).where(eq(s.projects.id, p.id));
      await moveAll(tx, { sm: MILESTONE_SM, table: s.milestones, where: eq(s.milestones.projectId, p.id), from: "pending", to: "in_progress", by: "system" });
      const req = await loadRequest(tx, p.requestId);
      if (req.status === "awarded" || req.status === "partially_awarded") await tx.update(s.serviceRequests).set({ status: "in_progress" }).where(eq(s.serviceRequests.id, req.id));
      await notify(tx, withOwner(p, "buyer"), { type: "project.started", titleEn: "Work has started", titleAr: "بدأ العمل", bodyEn: `The provider started work on ${p.projectNo}.`, bodyAr: `بدأ مزود الخدمة العمل على ${p.projectNo}.`, link: `/app/projects/${p.id}` });
      await audit(tx, { actorUserId: a.user.id, actorRole: "provider", action: "project.start", entityType: "project", entityId: p.id });
      return { ok: true };
    });
  }),

  /** Provider reports a milestone complete. */
  completeMilestone: actorProcedure.input(z.object({ projectId: z.string().max(26), milestoneId: z.string().max(26), notes: z.string().max(2000).optional(), attachmentIds: z.array(z.string().max(26)).max(MAX_PROOF_FILES).default([]) })).mutation(async ({ ctx, input }) => {
    const a = ctx.actor;
    const d = db();
    return d.transaction(async (tx) => {
      const p = await loadProject(tx, input.projectId);
      partyAccess(a, await projectParties(p), "provider", PROJECT_SIDE_CAP.update);
      if (!["in_progress", "scheduled"].includes(p.status)) throw badRequest(`Project is ${p.status}`);
      const m = must(await first(tx.select().from(s.milestones).where(and(eq(s.milestones.id, input.milestoneId), eq(s.milestones.projectId, p.id)))), "Milestone");
      if (!["pending", "in_progress"].includes(m.status)) throw badRequest(`Milestone is ${m.status}`);
      await moveStatus(tx, { sm: MILESTONE_SM, table: s.milestones, entityType: "milestone", id: m.id, from: m.status as MilestoneStatus, to: "completed", by: "provider", actorUserId: a.user.id, requestId: p.requestId, set: { completedAt: new Date(), notes: input.notes ?? m.notes } });
      // photos or files that show the work (taken before the buyer decides)
      const files = await linkProofFiles(tx, a.user.id, p.id, input.attachmentIds, { milestoneId: m.id });
      await notify(tx, withOwner(p, "buyer"), { type: "milestone.completed", titleEn: "Milestone ready for acceptance", titleAr: "مرحلة جاهزة للقبول", bodyEn: `"${m.title.slice(0, 80)}" on ${p.projectNo} was reported complete.`, bodyAr: `أُبلغ عن اكتمال مرحلة على ${p.projectNo}.`, link: `/app/projects/${p.id}` });
      await audit(tx, { actorUserId: a.user.id, actorRole: "provider", action: "milestone.complete", entityType: "milestone", entityId: m.id, after: { files } });
      return { ok: true };
    });
  }),

  /** Buyer accepts or rejects a completed milestone. */
  decideMilestone: actorProcedure.input(z.object({ milestoneId: z.string().max(26), accept: z.boolean(), comment: z.string().max(1000).optional() })).mutation(async ({ ctx, input }) => {
    const a = ctx.actor;
    const d = db();
    return d.transaction(async (tx) => {
      const m = must(await first(tx.select().from(s.milestones).where(eq(s.milestones.id, input.milestoneId))), "Milestone");
      const p = await loadProject(tx, m.projectId);
      partyAccess(a, await projectParties(p), "buyer", PROJECT_SIDE_CAP.accept);
      if (m.status !== "completed") throw badRequest("Only completed milestones can be decided");
      if (input.accept) await moveStatus(tx, { sm: MILESTONE_SM, table: s.milestones, entityType: "milestone", id: m.id, from: "completed", to: "accepted", by: "buyer", actorUserId: a.user.id, requestId: p.requestId, set: { acceptedAt: new Date() } });
      else {
        if (!input.comment || input.comment.length < 3) throw badRequest("A comment is required when rejecting a milestone");
        await moveStatus(tx, { sm: MILESTONE_SM, table: s.milestones, entityType: "milestone", id: m.id, from: "completed", to: "in_progress", by: "buyer", actorUserId: a.user.id, requestId: p.requestId, reason: input.comment, set: { notes: input.comment } });
      }
      await refreshProgress(tx, p.id);
      if (input.accept) await syncStages(tx, p.id); // a payment stage tied to this item's work
      await notify(tx, withOwner(p, "provider"), { type: input.accept ? "milestone.accepted" : "milestone.rejected", titleEn: input.accept ? "Milestone accepted" : "Milestone needs more work", titleAr: input.accept ? "قُبلت المرحلة" : "تحتاج المرحلة عملاً إضافياً", bodyEn: `"${m.title.slice(0, 80)}" on ${p.projectNo}.`, bodyAr: `مرحلة على ${p.projectNo}.`, link: `/provider/projects/${p.id}` });
      await audit(tx, { actorUserId: a.user.id, actorRole: "buyer", action: input.accept ? "milestone.accept" : "milestone.reject", entityType: "milestone", entityId: m.id, reason: input.comment ?? null });
      return { ok: true };
    });
  }),

  /** Provider submits a delivery/service receipt for buyer acceptance. */
  submitDelivery: actorProcedure.input(z.object({ projectId: z.string().max(26), type: z.enum(["service_receipt", "delivery_note", "partial_delivery"]).default("service_receipt"), notes: z.string().max(4000).optional() })).mutation(async ({ ctx, input }) => {
    const a = ctx.actor;
    const d = db();
    return d.transaction(async (tx) => {
      const p = await loadProject(tx, input.projectId);
      partyAccess(a, await projectParties(p), "provider", PROJECT_SIDE_CAP.update);
      if (!["scheduled", "in_progress"].includes(p.status)) throw badRequest(`Project is ${p.status}`);
      const waiting = await tx.select({ id: s.deliveryReceipts.id }).from(s.deliveryReceipts).where(and(eq(s.deliveryReceipts.projectId, p.id), eq(s.deliveryReceipts.status, "submitted"))).limit(1);
      if (waiting.length) throw badRequest("A delivery document is already waiting for the client's decision");
      const items = await tx.select().from(s.milestones).where(eq(s.milestones.projectId, p.id)).orderBy(asc(s.milestones.sortOrder));
      // B7: a partial delivery records one batch handed over; the order stays open and milestones are untouched
      if (input.type === "partial_delivery") {
        const { orderLines } = await import("./supplier");
        const lines = (await orderLines(tx, p)).filter((l) => D(l.dispatched).gt(0));
        const receiptId = newId();
        const receiptNo = await nextDocNo(tx, "LAB-RCP");
        const recorded = lines.length ? lines.map((l) => ({ title: l.description, quantity: l.quantity, dispatched: l.dispatched, unit: l.unit })) : items.map((m) => ({ title: m.title, status: m.status, amount: m.amount }));
        await tx.insert(s.deliveryReceipts).values({ id: receiptId, receiptNo, projectId: p.id, type: "partial_delivery", items: recorded as object, notes: input.notes ?? null, status: "submitted", submittedByUserId: a.user.id });
        if (p.status === "scheduled") await setProjectStatus(tx, p, "in_progress", "provider");
        await notify(tx, withOwner(p, "buyer"), { type: "delivery.partial_submitted", titleEn: "Partial delivery awaiting your confirmation", titleAr: "تسليم جزئي بانتظار تأكيدك", bodyEn: `The provider recorded a partial delivery ${receiptNo} for ${p.projectNo}. The order stays open.`, bodyAr: `سجّل المزود تسليماً جزئياً ${receiptNo} لـ ${p.projectNo}. يبقى الطلب مفتوحاً.`, link: `/app/projects/${p.id}`, priority: "high" });
        await audit(tx, { actorUserId: a.user.id, actorRole: "provider", action: "delivery.submit_partial", entityType: "project", entityId: p.id });
        return { receiptId, receiptNo };
      }
      if (items.some((m) => !["completed", "accepted"].includes(m.status))) throw badRequest("All milestones must be reported complete before submitting the delivery receipt");
      const receiptId = newId();
      const receiptNo = await nextDocNo(tx, "LAB-RCP");
      await tx.insert(s.deliveryReceipts).values({ id: receiptId, receiptNo, projectId: p.id, type: input.type, items: items.map((m) => ({ title: m.title, status: m.status, amount: m.amount })) as object, notes: input.notes ?? null, status: "submitted", submittedByUserId: a.user.id });
      if (p.status === "scheduled") await setProjectStatus(tx, p, "in_progress", "provider");
      const p2 = await loadProject(tx, p.id);
      await setProjectStatus(tx, p2, "awaiting_acceptance", "provider");
      await moveAll(tx, { sm: MILESTONE_SM, table: s.milestones, where: eq(s.milestones.projectId, p.id), from: "in_progress", to: "completed", by: "system", set: { completedAt: new Date() } });
      await notify(tx, withOwner(p, "buyer"), { type: "delivery.submitted", titleEn: "Delivery receipt awaiting your acceptance", titleAr: "إيصال تسليم بانتظار قبولك", bodyEn: `The provider submitted ${receiptNo} for ${p.projectNo}.`, bodyAr: `أرسل مزود الخدمة إيصالاً لـ ${p.projectNo}.`, link: `/app/projects/${p.id}`, priority: "high" });
      await audit(tx, { actorUserId: a.user.id, actorRole: "provider", action: "delivery.submit", entityType: "project", entityId: p.id });
      await syncStages(tx, p.id); // a payment stage due on the final delivery
      return { receiptId, receiptNo };
    });
  }),

  /** Buyer accepts or rejects a delivery receipt. Acceptance completes the project (and the request when all its projects are complete). */
  decideDelivery: actorProcedure.input(z.object({ receiptId: z.string().max(26), accept: z.boolean(), reason: z.string().max(400).optional() })).mutation(async ({ ctx, input }) => {
    const a = ctx.actor;
    const d = db();
    return d.transaction(async (tx) => {
      const rc = must(await first(tx.select().from(s.deliveryReceipts).where(eq(s.deliveryReceipts.id, input.receiptId))), "Receipt");
      const p = await loadProject(tx, rc.projectId);
      partyAccess(a, await projectParties(p), "buyer", PROJECT_SIDE_CAP.accept);
      if (rc.status !== "submitted") throw badRequest(`Receipt is ${rc.status}`);
      // B7: confirming or refusing a partial delivery never closes the order
      if (rc.type === "partial_delivery") {
        if (!input.accept && (!input.reason || input.reason.length < 3)) throw badRequest("A reason is required");
        await moveStatus(tx, { sm: DELIVERY_RECEIPT_SM, table: s.deliveryReceipts, entityType: "delivery_receipt", id: rc.id, from: "submitted", to: input.accept ? "accepted" : "rejected", by: "buyer", actorUserId: a.user.id, requestId: p.requestId, reason: input.reason ?? null, set: input.accept ? { acceptedByUserId: a.user.id, acceptedAt: new Date() } : { rejectionReason: input.reason!, acceptedByUserId: a.user.id } });
        await notify(tx, withOwner(p, "provider"), input.accept
          ? { type: "delivery.partial_accepted", titleEn: "Partial delivery confirmed", titleAr: "تأكد التسليم الجزئي", bodyEn: `The client confirmed ${rc.receiptNo} on ${p.projectNo}.`, bodyAr: `أكد العميل ${rc.receiptNo} على ${p.projectNo}.`, link: `/provider/projects/${p.id}` }
          : { type: "delivery.rejected", titleEn: "Partial delivery not confirmed", titleAr: "لم يُؤكَّد التسليم الجزئي", bodyEn: input.reason!.slice(0, 160), bodyAr: input.reason!.slice(0, 160), link: `/provider/projects/${p.id}` });
        await audit(tx, { actorUserId: a.user.id, actorRole: "buyer", action: input.accept ? "delivery.accept_partial" : "delivery.reject_partial", entityType: "delivery_receipt", entityId: rc.id, reason: input.reason });
        return { ok: true, projectStatus: p.status };
      }
      if (!input.accept) {
        if (!input.reason || input.reason.length < 3) throw badRequest("A reason is required");
        await moveStatus(tx, { sm: DELIVERY_RECEIPT_SM, table: s.deliveryReceipts, entityType: "delivery_receipt", id: rc.id, from: "submitted", to: "rejected", by: "buyer", actorUserId: a.user.id, requestId: p.requestId, reason: input.reason, set: { rejectionReason: input.reason, acceptedByUserId: a.user.id } });
        await setProjectStatus(tx, p, "in_progress", "buyer");
        await notify(tx, withOwner(p, "provider"), { type: "delivery.rejected", titleEn: "Delivery receipt rejected", titleAr: "رُفض إيصال التسليم", bodyEn: input.reason.slice(0, 160), bodyAr: input.reason.slice(0, 160), link: `/provider/projects/${p.id}` });
        await audit(tx, { actorUserId: a.user.id, actorRole: "buyer", action: "delivery.reject", entityType: "delivery_receipt", entityId: rc.id, reason: input.reason });
        return { ok: true, projectStatus: "in_progress" as const };
      }
      await moveStatus(tx, { sm: DELIVERY_RECEIPT_SM, table: s.deliveryReceipts, entityType: "delivery_receipt", id: rc.id, from: "submitted", to: "accepted", by: "buyer", actorUserId: a.user.id, requestId: p.requestId, set: { acceptedByUserId: a.user.id, acceptedAt: new Date() } });
      await moveAll(tx, { sm: MILESTONE_SM, table: s.milestones, where: eq(s.milestones.projectId, p.id), from: "completed", to: "accepted", by: "system", set: { acceptedAt: new Date() } });
      await setProjectStatus(tx, p, "completed", "buyer");
      const c = await loadContract(tx, p.contractId);
      // the agreed warranty starts on the accepted handover
      const handover = new Date();
      const warrantyMonths = agreedWarrantyMonths(c.snapshot);
      await tx.update(s.projects).set({ progress: 100, endDate: handover, warrantyMonths, warrantyEndsAt: warrantyMonths ? addMonths(handover, warrantyMonths) : null }).where(eq(s.projects.id, p.id));
      await moveStatus(tx, { sm: CONTRACT_SM, table: s.contracts, entityType: "contract", id: c.id, from: c.status, to: "completed", by: "buyer", actorUserId: a.user.id, requestId: p.requestId });
      await tx.update(s.providerProfiles).set({ completedCount: sql`${s.providerProfiles.completedCount} + 1` }).where(partyProfileIs(p.providerUserId, p.providerOrgId));
      const siblings = await tx.select({ id: s.projects.id, status: s.projects.status }).from(s.projects).where(eq(s.projects.requestId, p.requestId));
      const allDone = siblings.every((x) => x.id === p.id || x.status === "completed");
      if (allDone) await tx.update(s.serviceRequests).set({ status: "completed" }).where(eq(s.serviceRequests.id, p.requestId));
      await notify(tx, withOwner(p, "provider"), { type: "project.completed", titleEn: "Project completed", titleAr: "اكتمل المشروع", bodyEn: `The buyer accepted the work on ${p.projectNo}. Please leave a review.`, bodyAr: `قبل المشتري العمل على ${p.projectNo}. يسعدنا تقييمك.`, link: `/provider/projects/${p.id}`, priority: "high" });
      await notify(tx, withOwner(p, "buyer"), { type: "review.request", titleEn: "Rate your provider", titleAr: "قيّم مزود الخدمة", bodyEn: `How did ${p.projectNo} go? Your review helps other buyers.`, bodyAr: `كيف كانت تجربتك مع ${p.projectNo}؟`, link: `/app/projects/${p.id}`, dedupeKey: `review-req:${p.id}` });
      await audit(tx, { actorUserId: a.user.id, actorRole: "buyer", action: "delivery.accept", entityType: "delivery_receipt", entityId: rc.id, after: { projectId: p.id, requestCompleted: allDone } });
      await syncStages(tx, p.id); // payment stages due on final acceptance
      return { ok: true, projectStatus: "completed" as const, requestCompleted: allDone };
    });
  }),

  /** Change order: either party proposes; both must approve. */
  proposeChange: actorProcedure.input(z.object({ projectId: z.string().max(26), description: z.string().min(5).max(4000), priceDelta: dec, timeDeltaDays: z.number().int().min(-365).max(365).default(0) })).mutation(async ({ ctx, input }) => {
    const a = ctx.actor;
    const d = db();
    return d.transaction(async (tx) => {
      const p = await loadProject(tx, input.projectId);
      const side = partyAccess(a, await projectParties(p), "either", "project.update");
      if (!["scheduled", "in_progress", "awaiting_acceptance"].includes(p.status)) throw badRequest(`Project is ${p.status}`);
      const existing = await tx.select().from(s.changeOrders).where(eq(s.changeOrders.projectId, p.id));
      const changeNo = existing.length + 1;
      const coId = newId();
      const priceDelta = round2(D(input.priceDelta).abs());
      await tx.insert(s.changeOrders).values({ id: coId, projectId: p.id, changeNo, description: input.description, priceDelta: side === "buyer" ? round2(D(input.priceDelta).neg()) : priceDelta, timeDeltaDays: input.timeDeltaDays, status: "pending", requestedByUserId: a.user.id });
      await notify(tx, [side === "buyer" ? p.providerUserId : p.buyerUserId], { type: "change.proposed", titleEn: "Change order proposed", titleAr: "اقتُرح أمر تغيير", bodyEn: `${side === "buyer" ? "The buyer" : "The provider"} proposed a change on ${p.projectNo}.`, bodyAr: `اقتُرح تغيير على ${p.projectNo}.`, link: side === "buyer" ? `/provider/projects/${p.id}` : `/app/projects/${p.id}`, priority: "high" });
      await audit(tx, { actorUserId: a.user.id, actorRole: side, action: "change.propose", entityType: "change_order", entityId: coId, after: { projectId: p.id, priceDelta } });
      return { id: coId, changeNo };
    });
  }),

  decideChange: actorProcedure.input(z.object({ changeOrderId: z.string().max(26), approve: z.boolean(), comment: z.string().max(1000).optional() })).mutation(async ({ ctx, input }) => {
    const a = ctx.actor;
    const d = db();
    return d.transaction((tx) => decideChangeTx(tx, a, input));
  }),
});

/** Which side of the project a person is on: the party account or a member of that side's company. */
async function partySideOf(tx: DbOrTx, p: typeof s.projects.$inferSelect, userId: number): Promise<"buyer" | "provider" | null> {
  if (userId === p.buyerUserId) return "buyer";
  if (userId === p.providerUserId) return "provider";
  const orgs = await tx.select({ orgId: s.organizationMembers.orgId }).from(s.organizationMembers).where(eq(s.organizationMembers.userId, userId));
  if (p.buyerOrgId && orgs.some((o) => o.orgId === p.buyerOrgId)) return "buyer";
  if (p.providerOrgId && orgs.some((o) => o.orgId === p.providerOrgId)) return "provider";
  return null;
}

/** One party's decision on a change order; a company's approval policy may hold the company's agreement first. */
async function decideChangeTx(tx: DbOrTx, a: Actor, input: { changeOrderId: string; approve: boolean; comment?: string }, approved = false) {
  const co = must(await first(tx.select().from(s.changeOrders).where(eq(s.changeOrders.id, input.changeOrderId)).for("update")), "Change order");
  const p = await loadProject(tx, co.projectId);
  const side = partyAccess(a, await projectParties(p), "either", PROJECT_SIDE_CAP.update);
  if (!["pending", "buyer_approved", "provider_approved"].includes(co.status)) throw badRequest(`Change order is ${co.status}`);
  if (co.requestedByUserId === a.user.id) throw forbidden("The proposer cannot approve their own change order");
  // a company's change-order policy: the company's agreement to a price increase waits for its approvers
  if (input.approve && side === "buyer" && p.buyerOrgId && !approved && D(co.priceDelta).gt(0)) {
    const policy = await findApprovalPolicy(tx, p.buyerOrgId, round2(co.priceDelta), "change_order");
    if (policy) {
      const waiting = await first(tx.select({ id: s.approvalRequests.id }).from(s.approvalRequests).where(and(eq(s.approvalRequests.entityType, "change_order"), eq(s.approvalRequests.entityId, co.id), eq(s.approvalRequests.status, "pending"))));
      if (waiting) throw badRequest("This change order is already waiting for approval");
      await openApproval(tx, a, { orgId: p.buyerOrgId, entityType: "change_order", entityId: co.id, policy, amount: round2(co.priceDelta), note: JSON.stringify({ projectId: p.id, comment: input.comment ?? null }), titleAr: "أمر تغيير بانتظار موافقتك", titleEn: "Change order awaiting your approval", body: `${p.projectNo} · #${co.changeNo}` });
      return { status: co.status, pendingApproval: true };
    }
  }
  // proposing a change is that side's agreement: the other side's yes approves it (a colleague of the proposer cannot)
  const proposerSide = await partySideOf(tx, p, co.requestedByUserId);
  if (side === proposerSide && co.status === "pending") throw forbidden("The other party must decide on this change order");
  const coMove = (to: ChangeOrderStatus, set?: Record<string, unknown>) => moveStatus(tx, { sm: CHANGE_ORDER_SM, table: s.changeOrders, entityType: "change_order", id: co.id, from: co.status, to, by: side, actorUserId: a.user.id, requestId: p.requestId, set });
  if (!input.approve) {
    await coMove("rejected");
  } else if (co.status === "pending") {
    await coMove("approved", side === "buyer" ? { buyerApprovedAt: new Date() } : { providerApprovedAt: new Date() });
  } else if (side === "buyer") {
    await coMove(co.status === "provider_approved" ? "approved" : "buyer_approved", { buyerApprovedAt: new Date() });
  } else {
    await coMove(co.status === "buyer_approved" ? "approved" : "provider_approved", { providerApprovedAt: new Date() });
  }
  const after = must(await first(tx.select().from(s.changeOrders).where(eq(s.changeOrders.id, co.id))), "Change order");
  if (after.status === "approved") {
    const c = await loadContract(tx, p.contractId);
    const ps = (p.priceSnapshot ?? {}) as Record<string, unknown>;
    await tx.update(s.projects).set({ priceSnapshot: { ...ps, changeTotal: round2(D((ps.changeTotal as string) ?? "0").plus(co.priceDelta)) } as object }).where(eq(s.projects.id, p.id));
    await audit(tx, { actorUserId: a.user.id, actorRole: side, action: "change.approved", entityType: "change_order", entityId: co.id, after: { projectId: p.id, contractId: c.id, priceDelta: co.priceDelta } });
  }
  await notify(tx, [co.requestedByUserId], { type: "change.decided", titleEn: input.approve ? "Change order approved" : "Change order rejected", titleAr: input.approve ? "قُبل أمر التغيير" : "رُفض أمر التغيير", bodyEn: `Change #${co.changeNo} on ${p.projectNo}.`, bodyAr: `أمر التغيير #${co.changeNo} على ${p.projectNo}.`, link: side === "buyer" ? `/provider/projects/${p.id}` : `/app/projects/${p.id}` });
  return { status: after.status, pendingApproval: false };
}

/* ---------------------------------------------------------------- billing */

/** Money the provider holds on an invoice: confirmed payments (fully refunded ones included) less processed refunds. */
async function netPaid(tx: DbOrTx, invoiceId: string) {
  const pays = await tx.select({ id: s.payments.id, a: s.payments.amount }).from(s.payments).where(and(eq(s.payments.invoiceId, invoiceId), inArray(s.payments.status, ["confirmed", "refunded"])));
  if (!pays.length) return D(0);
  const back = await tx.select({ a: s.refunds.amount }).from(s.refunds).where(and(inArray(s.refunds.paymentId, pays.map((p) => p.id)), eq(s.refunds.status, "processed")));
  const v = pays.reduce((acc, x) => acc.plus(x.a), D(0)).minus(back.reduce((acc, x) => acc.plus(x.a), D(0)));
  return v.lt(0) ? D(0) : v;
}

/**
 * How much of a billed amount is VAT, from the contract itself (shared/money: contractTaxBasis):
 * - contracts awarded after F1 carry snapshot.money; older ones use their awarded lines;
 * - an auction contract (bid before VAT, no rate collected) is "undetermined": no VAT is assumed;
 * - a legacy contract with no breakdown at all keeps the previous rule (offer rate, else the standard rate),
 *   recorded as "assumed" on the invoice so it can be reviewed.
 */
export async function invoiceTaxSplit(tx: DbOrTx, c: { snapshot: unknown }, requestId: string, gross: ReturnType<typeof D>) {
  let basis = contractTaxBasis(c.snapshot);
  if (basis && basis.source === "items") {
    const mode = (await first(tx.select({ m: s.serviceRequests.competitionMode }).from(s.serviceRequests).where(eq(s.serviceRequests.id, requestId))))?.m;
    if (mode === "auction") basis = { ratio: D(0), undetermined: true, source: "items" };
  }
  if (basis) {
    const sp = splitByTaxShare(gross, basis.ratio);
    return { net: sp.net, taxAmt: sp.tax, r: sp.effectiveRatePct, taxBasis: basis.undetermined ? "undetermined" : basis.source === "money" ? "contract" : "contract_lines" };
  }
  const snap = (c.snapshot as { quotation?: { taxSnapshot?: { rate?: string } } } | null)?.quotation?.taxSnapshot;
  const r = D(snap?.rate ?? "0").gt(0) ? D(snap!.rate!) : D((await standardTaxRate(tx)).rate);
  const net = r.gt(0) ? D(round2(gross.div(D(1).plus(r.div(100))))) : gross;
  return { net, taxAmt: D(round2(gross.minus(net))), r, taxBasis: "assumed" };
}

export const billingRouter = router({
  /** Provider (or finance role of a provider org) issues an invoice/claim for a project. Tax comes from tax_rules (data). */
  createInvoice: actorProcedure.input(z.object({ projectId: z.string().max(26), type: z.enum(["invoice", "payment_claim"]).default("invoice"), notes: z.string().max(2000).optional(), dueInDays: z.number().int().min(0).max(365).default(14), maintenancePeriod: z.number().int().min(1).max(36).optional(), paymentStageId: z.string().max(26).optional() })).mutation(async ({ ctx, input }) => {
    const a = ctx.actor;
    const d = db();
    return d.transaction(async (tx) => {
      // the project row is locked: two claims of the same project are made one after the other (no double billing)
      const p = must(await first(tx.select().from(s.projects).where(eq(s.projects.id, input.projectId)).for("update")), "Project");
      partyAccess(a, await projectParties(p), "provider", "invoice.create");
      const c = await loadContract(tx, p.contractId);
      const stages = await stagesOf(tx, p.id);
      if (!["active", "signed_buyer", "signed_provider", "completed", "disputed"].includes(c.status)) throw badRequest("Contract must be signed before invoicing");
      // an agreed stage may fall due before work starts (e.g. on signing); other invoices wait for the work
      const okStatus = input.paymentStageId || stages.length ? ["scheduled", "in_progress", "awaiting_acceptance", "completed", "disputed"] : ["in_progress", "awaiting_acceptance", "completed"];
      if (!okStatus.includes(p.status)) throw badRequest(`Project is ${p.status}`);
      // credit notes reduce an invoice; they are not invoices of the contract value
      const existing = await tx.select().from(s.invoices).where(and(eq(s.invoices.projectId, p.id), inArray(s.invoices.type, [...BILLABLE_TYPES]), sql`${s.invoices.status} NOT IN ('cancelled')`));
      const changes = await tx.select().from(s.changeOrders).where(and(eq(s.changeOrders.projectId, p.id), eq(s.changeOrders.status, "approved")));
      const contractTotal = D(c.total).plus(changes.reduce((acc, x) => acc.plus(x.priceDelta), D(0)));
      const invoiced = existing.reduce((acc, x) => acc.plus(x.total), D(0));
      const remaining = contractTotal.minus(invoiced);
      if (remaining.lte(0)) throw badRequest("The full contract value has already been invoiced");
      // maintenance contracts are billed one period at a time (equal shares of the contract value)
      let gross = remaining;
      let lineDesc = `${input.type === "payment_claim" ? "Payment claim" : "Invoice"} for ${p.projectNo}`;
      const plan = await activePlan(tx, p.id);
      if (plan && !input.maintenancePeriod) throw badRequest("This project has a maintenance plan: invoice one billing period at a time");
      // an agreed payment schedule: one due stage per invoice, for that stage's amount (the last one takes what is left)
      let stageRef: { id: string; seq: number; label: string } | null = null;
      if (!plan && stages.length && !input.paymentStageId) throw badRequest("This contract has an agreed payment schedule: claim one due payment stage at a time");
      if (input.paymentStageId) {
        if (plan || !stages.length) throw badRequest("This project has no agreed payment schedule");
        const cl = await claimFor(tx, p, input.paymentStageId, round2(remaining));
        if ("error" in cl) throw badRequest(cl.error!);
        gross = D(cl.gross);
        stageRef = { id: cl.stage.id, seq: cl.stage.seq, label: cl.stage.label };
        lineDesc = `Payment stage ${cl.stage.seq} of ${cl.count}: ${cl.stage.label} (${p.projectNo})`;
      }
      if (input.maintenancePeriod) {
        if (!plan) throw badRequest("This project has no active maintenance plan");
        const row = billingSchedule(plan, c.total).find((b) => b.period === input.maintenancePeriod);
        if (!row) throw badRequest("Unknown billing period");
        if (!periodStarted(row.from)) throw badRequest("This billing period has not started yet");
        if (existing.some((x) => x.maintenancePeriod === input.maintenancePeriod)) throw badRequest("This billing period is already invoiced");
        gross = D(row.amount).lt(remaining) ? D(row.amount) : remaining;
        lineDesc = `Maintenance period ${row.period} (${row.from.toISOString().slice(0, 10)} – ${row.to.toISOString().slice(0, 10)}) for ${p.projectNo}`;
      }
      // split gross into net + VAT by the contract's own composition (its lines' rates, 0% included): F1.
      // A contract priced before VAT with no known rate (auction) bills no VAT; nothing assumes the standard rate.
      const { net, taxAmt, r, taxBasis } = await invoiceTaxSplit(tx, c, p.requestId, gross);
      const id = newId();
      const invoiceNo = await nextDocNo(tx, input.type === "payment_claim" ? "LAB-PAY" : "LAB-INV");
      const now = new Date();
      const due = new Date(now.getTime() + input.dueInDays * 86400_000);
      await tx.insert(s.invoices).values({ id, invoiceNo, type: input.type, maintenancePeriod: input.maintenancePeriod ?? null, paymentStageId: stageRef?.id ?? null, projectId: p.id, contractId: c.id, requestId: p.requestId, buyerUserId: p.buyerUserId, buyerOrgId: p.buyerOrgId ?? null, providerUserId: p.providerUserId, providerOrgId: p.providerOrgId ?? null, status: "issued", currency: c.currency, subtotal: round2(net), taxTotal: round2(taxAmt), total: round2(gross), amountPaid: "0", dueDate: due, issuedAt: now, notes: input.notes ?? null, taxInvoiceBy: "provider", taxRuleSnapshot: { rate: r.toFixed(2), basis: taxBasis } as object });
      await tx.insert(s.invoiceItems).values({ id: newId(), invoiceId: id, description: lineDesc.slice(0, 1000), quantity: "1", unitPrice: round2(net), taxRatePct: r.toFixed(2), lineTotal: round2(gross) });
      await notify(tx, withOwner(p, "buyer"), { type: "invoice.issued", titleEn: input.type === "payment_claim" ? "New payment claim" : "New invoice", titleAr: input.type === "payment_claim" ? "مطالبة دفع جديدة" : "فاتورة جديدة", bodyEn: `${invoiceNo} (${c.currency} ${round2(gross)}) for ${p.projectNo}. LabiBid does not process or hold funds; pay the provider directly.`, bodyAr: `${invoiceNo} لـ ${p.projectNo}. لبيبد لا تحتفظ بالأموال؛ ادفع للمزود مباشرة.`, link: `/app/invoices/${id}`, priority: "high" });
      await audit(tx, { actorUserId: a.user.id, actorRole: "provider", action: "invoice.create", entityType: "invoice", entityId: id, after: { total: round2(gross), tax: round2(taxAmt), projectId: p.id, paymentStage: stageRef?.seq ?? null } });
      // goods returns approved before this invoice existed are credited against it now (B8)
      const credits = await issueReturnCredits(tx, p.id, a.user.id);
      return { id, invoiceNo, total: round2(gross), creditNotes: credits };
    });
  }),

  list: actorProcedure.input(pageInput.extend({ status: z.string().max(20).optional(), side: z.enum(["buyer", "provider"]).optional(), account: accountInput,
    group: z.enum(Object.keys(INVOICE_GROUPS) as [InvoiceGroup, ...InvoiceGroup[]]).optional(), q: z.string().trim().max(120).optional(), period: z.enum(DEAL_PERIODS).optional(),
    type: z.enum(["invoice", "payment_claim", "receipt", "credit_note"]).optional() })).query(async ({ ctx, input }) => {
    const a = ctx.actor;
    const d = db();
    const scope = parseAccount(a, input.account);
    // organization members see invoices only when their role grants invoice.view (finance, procurement, manager, owner)
    const orgIds = a.memberships.map((m) => m.orgId);
    const viewOrgIds = a.memberships.filter((m) => orgCan(m.role as OrgRole, "invoice.view")).map((m) => m.orgId);
    const b = viewOrgIds.length ? [eq(s.invoices.buyerUserId, a.user.id), inArray(s.invoices.buyerOrgId, viewOrgIds)] : [eq(s.invoices.buyerUserId, a.user.id)];
    const p = viewOrgIds.length ? [eq(s.invoices.providerUserId, a.user.id), inArray(s.invoices.providerOrgId, viewOrgIds)] : [eq(s.invoices.providerUserId, a.user.id)];
    const conds = [input.side === "buyer" ? sql`(${sql.join(b, sql` OR `)})` : input.side === "provider" ? sql`(${sql.join(p, sql` OR `)})` : sql`((${sql.join(b, sql` OR `)}) OR (${sql.join(p, sql` OR `)}))`];
    if (scope) {
      // one account only, still within what the person may see (a company's invoices need invoice.view)
      if (scope.kind === "company" && !viewOrgIds.includes(scope.orgId)) return { ...paged([], 0, input), groups: groupCounts(INVOICE_GROUPS, []) };
      conds.push(partyFilter(a, scope, s.invoices));
    }
    // one search box: the document number, the project number, the request's title or number
    const like = likeTerm(input.q);
    if (like) conds.push(sql`(${s.invoices.invoiceNo} LIKE ${like} OR ${s.invoices.projectId} IN (SELECT id FROM projects WHERE projectNo LIKE ${like}) OR ${s.invoices.requestId} IN (SELECT id FROM service_requests WHERE title LIKE ${like} OR requestNo LIKE ${like}))`);
    if (input.type) conds.push(eq(s.invoices.type, input.type));
    if (input.period) conds.push(sql`COALESCE(${s.invoices.issuedAt}, ${s.invoices.createdAt}) >= ${new Date(Date.now() - Number(input.period) * 86_400_000)}`);
    // tab counts follow the search and filters, not the tab itself
    const byStatus = await d.select({ status: s.invoices.status, c: sql<number>`COUNT(*)` }).from(s.invoices).where(and(...conds)).groupBy(s.invoices.status);
    const groups = groupCounts(INVOICE_GROUPS, byStatus);
    if (input.group) conds.push(inArray(s.invoices.status, [...INVOICE_GROUPS[input.group]]));
    if (input.status) conds.push(eq(s.invoices.status, input.status as never));
    const where = and(...conds);
    const total = Number(((await d.execute(sql`SELECT COUNT(*) as c FROM invoices WHERE ${where}`)) as unknown as [Array<{ c: number }>])[0][0]?.c ?? 0);
    const rows = await d.select().from(s.invoices).where(where).orderBy(desc(s.invoices.createdAt)).limit(input.pageSize).offset((input.page - 1) * input.pageSize);
    const projIds = [...new Set(rows.map((r) => r.projectId).filter(Boolean))] as string[];
    const projs = projIds.length ? await d.select({ id: s.projects.id, projectNo: s.projects.projectNo }).from(s.projects).where(inArray(s.projects.id, projIds)) : [];
    return { ...paged(rows.map((x) => ({ ...x, projectNo: projs.find((q) => q.id === x.projectId)?.projectNo ?? null, side: x.providerUserId === a.user.id || orgIds.includes(x.providerOrgId ?? "") ? "provider" : "buyer" })), total, input), groups };
  }),

  get: actorProcedure.input(idIn).query(async ({ ctx, input }) => {
    const a = ctx.actor;
    const d = db();
    const inv = must(await first(d.select().from(s.invoices).where(eq(s.invoices.id, input.id))), "Invoice");
    const side = partyAccess(a, { buyerUserId: inv.buyerUserId, buyerOrgId: inv.buyerOrgId, providerUserId: inv.providerUserId, providerOrgId: inv.providerOrgId }, "either", "invoice.view");
    const [items, pays, p] = await Promise.all([
      d.select().from(s.invoiceItems).where(eq(s.invoiceItems.invoiceId, inv.id)),
      d.select().from(s.payments).where(eq(s.payments.invoiceId, inv.id)).orderBy(desc(s.payments.createdAt)),
      inv.projectId ? loadProject(d, inv.projectId) : null,
    ]);
    const prov = await first(d.select({ id: s.providerProfiles.userId, displayName: s.providerProfiles.displayName, legalName: s.providerProfiles.legalName }).from(s.providerProfiles).where(partyProfileIs(inv.providerUserId, inv.providerOrgId)));
    const refunds = pays.length ? await d.select().from(s.refunds).where(inArray(s.refunds.paymentId, pays.map((p) => p.id))).orderBy(desc(s.refunds.createdAt)) : [];
    // credit notes (B8): an invoice lists the credits against it; a credit note names the invoice it reduces
    const creditNotes = inv.type === "credit_note" ? [] : await d.select({ id: s.invoices.id, invoiceNo: s.invoices.invoiceNo, status: s.invoices.status, subtotal: s.invoices.subtotal, taxTotal: s.invoices.taxTotal, total: s.invoices.total, issuedAt: s.invoices.issuedAt, notes: s.invoices.notes }).from(s.invoices).where(and(eq(s.invoices.type, "credit_note"), eq(s.invoices.creditForInvoiceId, inv.id))).orderBy(desc(s.invoices.issuedAt));
    const creditFor = inv.creditForInvoiceId ? await first(d.select({ id: s.invoices.id, invoiceNo: s.invoices.invoiceNo, total: s.invoices.total }).from(s.invoices).where(eq(s.invoices.id, inv.creditForInvoiceId))) : null;
    const balance = inv.type === "credit_note" ? null : invoiceBalance(inv, creditNotes.filter((c) => c.status !== "cancelled").reduce((acc, c) => acc.plus(c.total), D(0)));
    return { ...inv, side, items, payments: pays, refunds, creditNotes, creditFor: creditFor ?? null, balance, project: p ? { id: p.id, projectNo: p.projectNo } : null, providerName: prov?.displayName ?? null, taxInvoiceBy: "provider", disclaimer: "LabiBid does not issue tax invoices, does not process or hold payments and does not act as an escrow agent." };
  }),

  /** Either party records a payment made/received directly between them; the counterparty confirms it. LabiBid holds no funds. */
  reportPayment: actorProcedure.input(z.object({ invoiceId: z.string().max(26), amount: dec, method: z.enum(["bank_transfer", "cash", "cheque", "online_provider"]).default("bank_transfer"), reference: z.string().max(120).optional(), note: z.string().max(400).optional(), idempotencyKey: z.string().min(8).max(80) })).mutation(async ({ ctx, input }) => {
    const a = ctx.actor;
    const d = db();
    const dup = await first(d.select({ id: s.payments.id }).from(s.payments).where(eq(s.payments.idempotencyKey, input.idempotencyKey)));
    if (dup) return { id: dup.id, duplicate: true };
    return d.transaction(async (tx) => {
      const invoice = must((await selectForUpdate<typeof s.invoices.$inferSelect>(tx, sql`SELECT * FROM invoices WHERE id = ${input.invoiceId} FOR UPDATE`))[0], "Invoice");
      const side = partyAccess(a, { buyerUserId: invoice.buyerUserId, buyerOrgId: invoice.buyerOrgId, providerUserId: invoice.providerUserId }, "either", "payment.confirm");
      if (["cancelled", "paid", "refunded"].includes(invoice.status)) throw badRequest(`Invoice is ${invoice.status}`);
      if (invoice.type === "credit_note") throw badRequest("A credit note is not paid; it reduces the invoice it belongs to");
      const amount = D(round2(input.amount));
      // what is due takes the invoice's credit notes into account (B8)
      const outstanding = D(invoiceBalance(invoice, (await creditedFor(tx, [invoice.id])).get(invoice.id)).balanceDue);
      if (amount.lte(0)) throw badRequest("Amount must be positive");
      if (amount.gt(outstanding)) throw badRequest("Amount exceeds the outstanding balance");
      const id = newId();
      const paymentNo = await nextDocNo(tx, "LAB-PAY");
      try {
        await tx.insert(s.payments).values({ id, paymentNo, invoiceId: invoice.id, amount: round2(amount), currency: invoice.currency, method: input.method, status: "reported", reportedByUserId: a.user.id, reference: input.reference ?? null, note: input.note ?? null, idempotencyKey: input.idempotencyKey, paidAt: new Date() });
      } catch (e) {
        if (isDup(e)) return { id: "", duplicate: true };
        throw e;
      }
      await notify(tx, [side === "buyer" ? invoice.providerUserId : invoice.buyerUserId], { type: "payment.reported", titleEn: "Payment reported — please confirm", titleAr: "أُبلغ عن دفعة — يُرجى التأكيد", bodyEn: `${side === "buyer" ? "The buyer" : "The provider"} reported ${invoice.currency} ${round2(amount)} on ${invoice.invoiceNo}.`, bodyAr: `أُبلغ عن دفعة على ${invoice.invoiceNo}.`, link: side === "buyer" ? `/provider/invoices?invoice=${invoice.id}` : `/app/invoices/${invoice.id}` });
      await audit(tx, { actorUserId: a.user.id, actorRole: side, action: "payment.report", entityType: "invoice", entityId: invoice.id, after: { paymentId: id, amount: round2(amount) } });
      return { id, duplicate: false };
    });
  }),

  confirmPayment: actorProcedure.input(z.object({ paymentId: z.string().max(26), accept: z.boolean(), note: z.string().max(400).optional() })).mutation(async ({ ctx, input }) => {
    const a = ctx.actor;
    const d = db();
    return d.transaction(async (tx) => {
      // the invoice is locked first: two payments of one invoice confirmed together must both count (R2)
      // locking reads only before the sums (payment, then invoice): a plain read, or FOR UPDATE OF (which reads the other table plainly), would fix the snapshot before the lock wait
      const invId = lock(await selectForUpdate<{ id: string }>(tx, sql`SELECT i.id FROM invoices i JOIN payments p ON p.invoiceId = i.id WHERE p.id = ${input.paymentId} FOR UPDATE`), "Payment").id;
      const inv = must(await first(tx.select().from(s.invoices).where(eq(s.invoices.id, invId)).for("update")), "Invoice");
      const pay = must(await first(tx.select().from(s.payments).where(eq(s.payments.id, input.paymentId)).for("update")), "Payment");
      const side = partyAccess(a, { buyerUserId: inv.buyerUserId, buyerOrgId: inv.buyerOrgId, providerUserId: inv.providerUserId }, "either", "payment.confirm");
      if (pay.status !== "reported") throw badRequest(`Payment is ${pay.status}`);
      if (pay.reportedByUserId === a.user.id) throw forbidden("The party that reported a payment cannot confirm it; the counterparty must confirm");
      // a colleague of the person who reported it is the same party: the other side confirms (R2)
      if (inv.projectId && (await partySideOf(tx, await loadProject(tx, inv.projectId), pay.reportedByUserId)) === side) throw forbidden("The party that reported a payment cannot confirm it; the counterparty must confirm");
      if (!input.accept) {
        await moveStatus(tx, { sm: PAYMENT_SM, table: s.payments, entityType: "payment", id: pay.id, from: pay.status, to: "failed", by: side, actorUserId: a.user.id, requestId: inv.requestId, set: { note: input.note ?? pay.note } });
      } else {
        await moveStatus(tx, { sm: PAYMENT_SM, table: s.payments, entityType: "payment", id: pay.id, from: pay.status, to: "confirmed", by: side, actorUserId: a.user.id, requestId: inv.requestId, set: { confirmedByUserId: a.user.id } });
        const paid = await netPaid(tx, inv.id);
        const st = settledStatus(inv, paid, (await creditedFor(tx, [inv.id])).get(inv.id) ?? D(0));
        await moveStatus(tx, { sm: INVOICE_SM, table: s.invoices, entityType: "invoice", id: inv.id, from: inv.status, to: st, by: side, actorUserId: a.user.id, requestId: inv.requestId, set: { amountPaid: round2(paid) } });
      }
      await notify(tx, [pay.reportedByUserId], { type: input.accept ? "payment.confirmed" : "payment.failed", titleEn: input.accept ? "Payment confirmed" : "Payment not confirmed", titleAr: input.accept ? "تم تأكيد الدفعة" : "لم تُؤكد الدفعة", bodyEn: `${pay.paymentNo} on ${inv.invoiceNo}.`, bodyAr: `الدفعة ${pay.paymentNo} على ${inv.invoiceNo}.`, link: side === "buyer" ? `/provider/invoices/${inv.id}` : `/app/invoices/${inv.id}` });
      await audit(tx, { actorUserId: a.user.id, actorRole: side, action: input.accept ? "payment.confirm" : "payment.reject", entityType: "invoice", entityId: inv.id, after: { paymentId: pay.id } });
      return { ok: true };
    });
  }),

  /** Provider requests a refund of a confirmed payment (the actual refund happens outside LabiBid, between the parties). */
  requestRefund: actorProcedure.input(z.object({ paymentId: z.string().max(26), amount: dec, reason: z.string().min(5).max(400) })).mutation(async ({ ctx, input }) => {
    const a = ctx.actor;
    const d = db();
    return d.transaction(async (tx) => {
      // the payment row is locked so two refund requests cannot both pass the checks below
      const pay = must((await selectForUpdate<typeof s.payments.$inferSelect>(tx, sql`SELECT * FROM payments WHERE id = ${input.paymentId} FOR UPDATE`))[0], "Payment");
      const inv = must(await first(tx.select().from(s.invoices).where(eq(s.invoices.id, pay.invoiceId))), "Invoice");
      const side = partyAccess(a, { buyerUserId: inv.buyerUserId, buyerOrgId: inv.buyerOrgId, providerUserId: inv.providerUserId }, "either", "payment.confirm");
      if (side !== "provider") throw forbidden("Only the provider can request a refund");
      if (pay.status !== "confirmed") throw badRequest("Only confirmed payments can be refunded");
      const amt = D(round2(input.amount));
      const openReq = await first(tx.select({ id: s.refunds.id }).from(s.refunds).where(and(eq(s.refunds.paymentId, pay.id), eq(s.refunds.status, "pending"))));
      if (openReq) throw badRequest("A refund request for this payment is already pending");
      // what was already returned on this payment cannot be refunded again
      const done = (await tx.select({ a: s.refunds.amount }).from(s.refunds).where(and(eq(s.refunds.paymentId, pay.id), eq(s.refunds.status, "processed")))).reduce((acc, x) => acc.plus(x.a), D(0));
      if (amt.lte(0) || amt.gt(D(pay.amount).minus(done))) throw badRequest("Invalid refund amount");
      const refundId = newId();
      // The refund itself happens outside LabiBid between the parties. Payment/invoice stay confirmed until the
      // buyer confirms the money was received back (billing.confirmRefund); LabiBid never holds funds.
      await tx.insert(s.refunds).values({ id: refundId, paymentId: pay.id, amount: round2(amt), reason: input.reason, status: "pending" });
      await notify(tx, [inv.buyerUserId], { type: "refund.requested", titleEn: "Refund requested", titleAr: "طُلب استرداد مبلغ", bodyEn: `${pay.paymentNo}: ${round2(amt)} ${inv.currency}. Process it directly with the provider; record the reference here.`, bodyAr: `طُلب استرداد ${round2(amt)} ${inv.currency}. نفّذه مع المزود مباشرة.`, link: `/app/invoices/${inv.id}` });
      await audit(tx, { actorUserId: a.user.id, actorRole: "provider", action: "refund.request", entityType: "invoice", entityId: inv.id, after: { paymentId: pay.id, amount: round2(amt) } });
      return { ok: true, id: refundId };
    });
  }),
  /** The buyer (the party that receives money back) confirms or rejects a provider's refund request. */
  confirmRefund: actorProcedure.input(z.object({ refundId: z.string().max(26), accept: z.boolean(), note: z.string().max(400).optional() })).mutation(async ({ ctx, input }) => {
    const a = ctx.actor;
    const d = db();
    return d.transaction(async (tx) => {
      const rf = must((await selectForUpdate<typeof s.refunds.$inferSelect>(tx, sql`SELECT * FROM refunds WHERE id = ${input.refundId} FOR UPDATE`))[0], "Refund");
      const invId = lock(await selectForUpdate<{ id: string }>(tx, sql`SELECT i.id FROM invoices i JOIN payments p ON p.invoiceId = i.id WHERE p.id = ${rf.paymentId} FOR UPDATE`), "Payment").id;
      const inv = must(await first(tx.select().from(s.invoices).where(eq(s.invoices.id, invId)).for("update")), "Invoice");
      const pay = must(await first(tx.select().from(s.payments).where(eq(s.payments.id, rf.paymentId)).for("update")), "Payment");
      const side = partyAccess(a, { buyerUserId: inv.buyerUserId, buyerOrgId: inv.buyerOrgId, providerUserId: inv.providerUserId }, "either", "payment.confirm");
      if (side !== "buyer") throw forbidden("The buyer confirms that a refund was received; the provider requested it");
      if (rf.status !== "pending") throw badRequest(`Refund is ${rf.status}`);
      if (pay.status !== "confirmed") throw badRequest(`Payment is ${pay.status}`);
      if (!input.accept) {
        await moveStatus(tx, { sm: REFUND_SM, table: s.refunds, entityType: "refund", id: rf.id, from: "pending", to: "rejected", by: "buyer", actorUserId: a.user.id, requestId: inv.requestId, set: { approvedByUserId: a.user.id } });
      } else {
        await moveStatus(tx, { sm: REFUND_SM, table: s.refunds, entityType: "refund", id: rf.id, from: "pending", to: "processed", by: "buyer", actorUserId: a.user.id, requestId: inv.requestId, set: { approvedByUserId: a.user.id } });
        // a payment counts as refunded only once its refunds cover all of it; a partial refund leaves it confirmed
        const back = (await tx.select({ a: s.refunds.amount }).from(s.refunds).where(and(eq(s.refunds.paymentId, pay.id), eq(s.refunds.status, "processed")))).reduce((acc, x) => acc.plus(x.a), D(0));
        if (back.gte(pay.amount)) await moveStatus(tx, { sm: PAYMENT_SM, table: s.payments, entityType: "payment", id: pay.id, from: pay.status, to: "refunded", by: "buyer", actorUserId: a.user.id, requestId: inv.requestId, set: { note: input.note ?? pay.note } });
        else if (input.note) await tx.update(s.payments).set({ note: input.note }).where(eq(s.payments.id, pay.id));
        const paid = await netPaid(tx, inv.id);
        const credited = (await creditedFor(tx, [inv.id])).get(inv.id) ?? D(0);
        const st = paid.lte(0) && D(inv.total).minus(credited).gt(0) ? "refunded" : settledStatus(inv, paid, credited);
        await moveStatus(tx, { sm: INVOICE_SM, table: s.invoices, entityType: "invoice", id: inv.id, from: inv.status, to: st, by: "buyer", actorUserId: a.user.id, requestId: inv.requestId, set: { amountPaid: round2(paid) } });
      }
      await notify(tx, [inv.providerUserId], { type: input.accept ? "refund.confirmed" : "refund.rejected", titleEn: input.accept ? "Refund confirmed" : "Refund not confirmed", titleAr: input.accept ? "تم تأكيد الاسترداد" : "لم يُؤكَّد الاسترداد", bodyEn: input.accept ? "The buyer confirmed receiving the refund." : "The buyer has not confirmed the refund.", bodyAr: input.accept ? "أكد المشتري استلام المبلغ المسترد." : "لم يؤكد المشتري استلام المبلغ المسترد.", link: `/provider/invoices/${inv.id}`, dedupeKey: `refund:${input.accept ? "ok" : "no"}:${rf.id}` });
      await audit(tx, { actorUserId: a.user.id, actorRole: side, action: input.accept ? "refund.confirm" : "refund.reject", entityType: "invoice", entityId: inv.id, after: { refundId: rf.id, paymentId: pay.id } });
      return { ok: true };
    });
  }),
});

/* ---------------------------------------------------------------- reviews */

export const reviewRouter = router({
  create: actorProcedure.input(z.object({ projectId: z.string().max(26), rating: z.number().int().min(1).max(5), quality: z.number().int().min(1).max(5).optional(), commitment: z.number().int().min(1).max(5).optional(), price: z.number().int().min(1).max(5).optional(), communication: z.number().int().min(1).max(5).optional(), comment: z.string().max(2000).optional() })).mutation(async ({ ctx, input }) => {
    const a = ctx.actor;
    const d = db();
    return d.transaction(async (tx) => {
      // locked: one review per side of the project, whoever in the company writes it (H1); two colleagues at once get one
      const p = must(await first(tx.select().from(s.projects).where(eq(s.projects.id, input.projectId)).for("update")), "Project");
      const side = partyAccess(a, await projectParties(p), "either", "quote.view");
      if (p.status !== "completed") throw badRequest("You can review only after the project is completed and accepted");
      const sideDone = await first(tx.select({ id: s.reviews.id }).from(s.reviews).where(and(eq(s.reviews.projectId, p.id), eq(s.reviews.targetType, side === "buyer" ? "provider" : "buyer"))));
      if (sideDone) throw badRequest("Your side already reviewed this project");
      const target = side === "buyer" ? p.providerUserId : p.buyerUserId;
      const filt = input.comment ? filterContactInfo(input.comment).clean : null;
      const id = newId();
      try {
        await tx.insert(s.reviews).values({ id, projectId: p.id, requestId: p.requestId, authorUserId: a.user.id, targetUserId: target, targetType: side === "buyer" ? "provider" : "buyer", rating: input.rating, qualityRating: input.quality ?? null, commitmentRating: input.commitment ?? null, priceRating: input.price ?? null, communicationRating: input.communication ?? null, comment: filt, status: "published" });
      } catch (e) {
        if (isDup(e)) throw badRequest("You already reviewed this project");
        throw e;
      }
      if (side === "buyer") await tx.update(s.providerProfiles).set({ ratingSum: sql`${s.providerProfiles.ratingSum} + ${input.rating}`, reviewCount: sql`${s.providerProfiles.reviewCount} + 1` }).where(partyProfileIs(target, p.providerOrgId));
      await notify(tx, [target], { type: "review.new", titleEn: "New review", titleAr: "تقييم جديد", bodyEn: `You received a ${input.rating}-star review on ${p.projectNo}.`, bodyAr: `حصلت على تقييم ${input.rating} نجوم على ${p.projectNo}.`, link: side === "buyer" ? `/provider/projects/${p.id}` : `/app/projects/${p.id}` });
      await audit(tx, { actorUserId: a.user.id, actorRole: side, action: "review.create", entityType: "review", entityId: id, after: { projectId: p.id, rating: input.rating } });
      return { id };
    });
  }),

  reply: actorProcedure.input(z.object({ reviewId: z.string().max(26), text: z.string().min(2).max(2000) })).mutation(async ({ ctx, input }) => {
    const a = ctx.actor;
    const d = db();
    return d.transaction(async (tx) => {
      const rv = must(await first(tx.select().from(s.reviews).where(eq(s.reviews.id, input.reviewId))), "Review");
      if (rv.targetUserId !== a.user.id) throw notFound("Review");
      if (rv.replyText) throw badRequest("A reply already exists; it cannot be edited");
      const filt = filterContactInfo(input.text).clean;
      await tx.update(s.reviews).set({ replyText: filt, replyAt: new Date() }).where(eq(s.reviews.id, rv.id));
      await notify(tx, [rv.authorUserId], { type: "review.reply", titleEn: "The provider replied to your review", titleAr: "رد مزود الخدمة على تقييمك", bodyEn: filt.slice(0, 160), bodyAr: filt.slice(0, 160), link: `/app/projects/${rv.projectId}` });
      await audit(tx, { actorUserId: a.user.id, actorRole: "provider", action: "review.reply", entityType: "review", entityId: rv.id });
      return { ok: true };
    });
  }),

  /** Public: published reviews for a provider (display name only, no contact info). */
  forProvider: actorProcedure.input(z.object({ providerUserId: z.number().int().positive() })).query(async ({ input }) => {
    const d = db();
    const rows = await d.select().from(s.reviews).where(and(eq(s.reviews.targetUserId, input.providerUserId), eq(s.reviews.status, "published"))).orderBy(desc(s.reviews.createdAt)).limit(30);
    return rows.map((r) => ({ id: r.id, rating: r.rating, comment: r.comment, replyText: r.replyText, createdAt: r.createdAt, authorLabel: "Verified buyer" }));
  }),

  report: actorProcedure.input(z.object({ reviewId: z.string().max(26), reason: z.string().min(3).max(120), details: z.string().max(2000).optional() })).mutation(async ({ ctx, input }) => {
    const a = ctx.actor;
    const d = db();
    const rv = must(await first(d.select().from(s.reviews).where(eq(s.reviews.id, input.reviewId))), "Review");
    if (rv.status !== "published") throw badRequest("Review is not published");
    await d.insert(s.moderationReports).values({ id: newId(), reporterUserId: a.user.id, targetType: "review", targetId: rv.id, reason: input.reason, details: input.details ?? null });
    await audit(d, { actorUserId: a.user.id, actorRole: actorLabel(a), action: "moderation.report", entityType: "review", entityId: rv.id, reason: input.reason });
    return { ok: true };
  }),
});

/* --------------------------------------------------------------- disputes */

export const disputeRouter = router({
  open: actorProcedure.input(z.object({ projectId: z.string().max(26).optional(), requestId: z.string().max(26).optional(), reason: z.enum(["non_delivery", "quality", "scope_dispute", "late", "payment", "other"]), description: z.string().min(10).max(4000) })).mutation(async ({ ctx, input }) => {
    const a = ctx.actor;
    const d = db();
    return d.transaction(async (tx) => {
      let project: typeof s.projects.$inferSelect | null = null;
      let requestId = input.requestId ?? null;
      let contractId: string | null = null;
      let against: number;
      let openerSide: "buyer" | "provider" = "buyer";
      if (input.projectId) {
        // locked: one open dispute per project, and only on a project whose state may become disputed (R2)
        project = must(await first(tx.select().from(s.projects).where(eq(s.projects.id, input.projectId)).for("update")), "Project");
        const side = partyAccess(a, await projectParties(project), "either");
        openerSide = side;
        if (!DISPUTABLE_PROJECT.includes(project.status)) throw badRequest(`Project is ${project.status}`);
        const live = await first(tx.select({ id: s.disputes.id }).from(s.disputes).where(and(eq(s.disputes.projectId, project.id), sql`${s.disputes.status} NOT IN ('resolved_buyer','resolved_provider','resolved_split','cancelled')`)));
        if (live) throw badRequest("A dispute is already open on this project");
        against = side === "buyer" ? project.providerUserId : project.buyerUserId;
        requestId = project.requestId;
        contractId = project.contractId;
      } else {
        const r = await loadRequest(tx, must(requestId, "Request"));
        const side = partyAccess(a, { buyerUserId: r.buyerUserId, buyerOrgId: r.buyerOrgId, providerUserId: -1 }, "buyer");
        const aw = await first(tx.select().from(s.awards).where(and(eq(s.awards.requestId, r.id), eq(s.awards.status, "active"))));
        if (!aw) throw badRequest("Only an awarded request can be disputed");
        against = aw.providerUserId;
        contractId = null;
        if (side) requestId = r.id;
      }
      const id = newId();
      const disputeNo = await nextDocNo(tx, "LAB-DSP");
      await tx.insert(s.disputes).values({ id, disputeNo, requestId, projectId: project?.id ?? null, contractId, openedByUserId: a.user.id, againstUserId: against, reason: input.reason, description: input.description, status: "open", dueAt: new Date(Date.now() + 7 * 86400_000) });
      if (project) {
        await moveStatus(tx, { sm: PROJECT_SM, table: s.projects, entityType: "project", id: project.id, from: project.status, to: "disputed", by: "system", actorUserId: a.user.id, requestId: project.requestId });
        const dc = await loadContract(tx, project.contractId);
        if (dc.status !== "disputed") await moveStatus(tx, { sm: CONTRACT_SM, table: s.contracts, entityType: "contract", id: dc.id, from: dc.status, to: "disputed", by: openerSide, actorUserId: a.user.id, requestId: project.requestId, reason: input.reason });
        if (["in_progress", "completed", "awarded", "partially_awarded"].includes((await loadRequest(tx, project.requestId)).status)) await tx.update(s.serviceRequests).set({ status: "disputed" }).where(eq(s.serviceRequests.id, project.requestId));
      }
      await notify(tx, [against], { type: "dispute.opened", titleEn: "A dispute was opened on your project", titleAr: "فُتح نزاع على مشروعك", bodyEn: `${disputeNo}: respond with your evidence within 7 days.`, bodyAr: `${disputeNo}: ردّ وأرفق أدلتك خلال 7 أيام.`, link: `/app/disputes/${id}`, priority: "high" });
      // everyone who can manage disputes: supervisors, super admins and legacy admins
      await notify(tx, await staffUserIds(tx, ["supervisor", "super_admin"]), { type: "dispute.opened.staff", titleEn: "New dispute needs review", titleAr: "نزاع جديد يحتاج مراجعة", bodyEn: disputeNo, bodyAr: disputeNo, link: `/admin/disputes/${id}`, priority: "high" });
      await audit(tx, { actorUserId: a.user.id, actorRole: actorLabel(a), action: "dispute.open", entityType: "dispute", entityId: id, requestId });
      return { id, disputeNo };
    });
  }),

  list: actorProcedure.input(pageInput.extend({ status: z.string().max(30).optional(), mine: z.boolean().default(true), account: accountInput })).query(async ({ ctx, input }) => {
    const a = ctx.actor;
    const d = db();
    if (!input.mine && !isStaffFor(a, "disputes.manage")) throw forbidden("Staff permission required to list all disputes");
    const conds = [];
    if (input.mine) conds.push(sql`(${s.disputes.openedByUserId} = ${a.user.id} OR ${s.disputes.againstUserId} = ${a.user.id})`);
    const scope = input.mine ? parseAccount(a, input.account) : null;
    if (scope) {
      // a dispute belongs to the account that holds its project (or, before a project, its request)
      const p = partyFilter(a, scope, s.projects);
      const r = buyerSideFilter(a, scope, s.serviceRequests);
      conds.push(sql`(${s.disputes.projectId} IN (SELECT ${s.projects.id} FROM ${s.projects} WHERE ${p}) OR (${s.disputes.projectId} IS NULL AND ${r ? sql`${s.disputes.requestId} IN (SELECT ${s.serviceRequests.id} FROM ${s.serviceRequests} WHERE ${r})` : sql`${s.disputes.requestId} IN (SELECT ${s.quotations.requestId} FROM ${s.quotations} WHERE ${providerSideFilter(a, scope, s.quotations) ?? sql`1=0`})`}))`);
    }
    if (input.status) conds.push(eq(s.disputes.status, input.status as never));
    const where = conds.length ? and(...conds) : undefined;
    const total = Number(((await d.execute(sql`SELECT COUNT(*) as c FROM disputes WHERE ${where ?? sql`1=1`}`)) as unknown as [Array<{ c: number }>])[0][0]?.c ?? 0);
    const rows = await d.select().from(s.disputes).where(where).orderBy(desc(s.disputes.createdAt)).limit(input.pageSize).offset((input.page - 1) * input.pageSize);
    // staff read names and reference numbers, not ids (parties already know each other by their own pages)
    const userIds = [...new Set(rows.flatMap((r) => [r.openedByUserId, r.againstUserId]).filter((v): v is number => typeof v === "number"))];
    const reqIds = [...new Set(rows.map((r) => r.requestId).filter((v): v is string => !!v))];
    const projIds = [...new Set(rows.map((r) => r.projectId).filter((v): v is string => !!v))];
    const [people, reqs, projs] = await Promise.all([
      userIds.length ? d.select({ id: s.users.id, name: s.users.name, accountNo: s.users.accountNo }).from(s.users).where(inArray(s.users.id, userIds)) : [],
      reqIds.length ? d.select({ id: s.serviceRequests.id, requestNo: s.serviceRequests.requestNo, title: s.serviceRequests.title }).from(s.serviceRequests).where(inArray(s.serviceRequests.id, reqIds)) : [],
      projIds.length ? d.select({ id: s.projects.id, projectNo: s.projects.projectNo }).from(s.projects).where(inArray(s.projects.id, projIds)) : [],
    ]);
    const person = (id: number | null) => (id ? people.find((p) => p.id === id) ?? null : null);
    return paged(rows.map((r) => ({
      ...r,
      openedBy: person(r.openedByUserId), against: person(r.againstUserId),
      request: reqs.find((q) => q.id === r.requestId) ?? null, project: projs.find((p) => p.id === r.projectId) ?? null,
    })), total, input);
  }),

  get: actorProcedure.input(idIn).query(async ({ ctx, input }) => {
    const a = ctx.actor;
    const d = db();
    const x = must(await first(d.select().from(s.disputes).where(eq(s.disputes.id, input.id))), "Dispute");
    const isParty = x.openedByUserId === a.user.id || x.againstUserId === a.user.id;
    if (!isParty && !a.staff) throw notFound("Dispute");
    const evidence = await d.select({ id: s.disputeEvidence.id, displayName: s.disputeEvidence.displayName, mime: s.disputeEvidence.mime, note: s.disputeEvidence.note, uploadedByUserId: s.disputeEvidence.uploadedByUserId, createdAt: s.disputeEvidence.createdAt }).from(s.disputeEvidence).where(eq(s.disputeEvidence.disputeId, x.id));
    return { ...x, evidence, side: isParty ? (x.openedByUserId === a.user.id ? "opener" : "respondent") : "staff" };
  }),

  respond: actorProcedure.input(z.object({ disputeId: z.string().max(26), message: z.string().min(5).max(4000) })).mutation(async ({ ctx, input }) => {
    const a = ctx.actor;
    const d = db();
    const x = must(await first(d.select().from(s.disputes).where(eq(s.disputes.id, input.disputeId))), "Dispute");
    if (x.againstUserId !== a.user.id && x.openedByUserId !== a.user.id) throw notFound("Dispute");
    if (["cancelled", "resolved_buyer", "resolved_provider", "resolved_split"].includes(x.status)) throw badRequest("Dispute is closed");
    if (x.status !== "under_review") await moveStatus(d, { sm: DISPUTE_SM, table: s.disputes, entityType: "dispute", id: x.id, from: x.status, to: "under_review", by: x.openedByUserId === a.user.id ? "buyer" : "provider", auditRole: actorLabel(a), actorUserId: a.user.id, requestId: x.requestId });
    const { sendMessage } = await import("./messaging");
    await sendMessage(d, a, { disputeId: x.id }, input.message, "text");
    await audit(d, { actorUserId: a.user.id, actorRole: actorLabel(a), action: "dispute.respond", entityType: "dispute", entityId: x.id });
    return { ok: true };
  }),

  resolve: staffProcedure("disputes.manage").input(z.object({ disputeId: z.string().max(26), outcome: z.enum(["resolved_buyer", "resolved_provider", "resolved_split", "cancelled"]), resolution: z.string().min(10).max(4000) })).mutation(async ({ ctx, input }) => {
    const a = ctx.actor;
    const d = db();
    return d.transaction(async (tx) => {
      const x = must(await first(tx.select().from(s.disputes).where(eq(s.disputes.id, input.disputeId)).for("update")), "Dispute");
      if (["cancelled", "resolved_buyer", "resolved_provider", "resolved_split"].includes(x.status)) throw badRequest("Dispute already closed");
      await moveStatus(tx, { sm: DISPUTE_SM, table: s.disputes, entityType: "dispute", id: x.id, from: x.status, to: input.outcome, by: "admin", actorUserId: a.user.id, requestId: x.requestId, reason: input.resolution, set: { resolution: input.resolution, resolvedByUserId: a.user.id, resolvedAt: new Date() } });
      if (x.projectId) {
        const p = await loadProject(tx, x.projectId);
        const projectStatus = input.outcome === "cancelled" ? "cancelled" : input.outcome === "resolved_buyer" ? "completed" : "in_progress";
        if (p.status !== projectStatus) await moveStatus(tx, { sm: PROJECT_SM, table: s.projects, entityType: "project", id: p.id, from: p.status, to: projectStatus, by: "admin", actorUserId: a.user.id, requestId: p.requestId });
        const c = await loadContract(tx, p.contractId);
        const cTo = input.outcome === "cancelled" ? "cancelled" : projectStatus === "completed" ? "completed" : "active";
        if (c.status !== cTo) await moveStatus(tx, { sm: CONTRACT_SM, table: s.contracts, entityType: "contract", id: c.id, from: c.status, to: cTo, by: "admin", actorUserId: a.user.id, requestId: p.requestId });
        const r = await loadRequest(tx, p.requestId);
        const reqStatus = input.outcome === "cancelled" ? "cancelled" : projectStatus === "completed" ? "completed" : "in_progress";
        if (r.status === "disputed") await tx.update(s.serviceRequests).set({ status: reqStatus }).where(eq(s.serviceRequests.id, r.id));
      }
      await notify(tx, partyIds(x.openedByUserId, x.againstUserId), { type: "dispute.resolved", titleEn: "Dispute resolved", titleAr: "حُلّ النزاع", bodyEn: `${x.disputeNo}: ${input.resolution.slice(0, 160)}`, bodyAr: `${x.disputeNo}: ${input.resolution.slice(0, 160)}`, link: `/app/disputes/${x.id}`, priority: "high" });
      await audit(tx, { actorUserId: a.user.id, actorRole: actorLabel(a), action: "dispute.resolve", entityType: "dispute", entityId: x.id, reason: input.resolution.slice(0, 400), after: { outcome: input.outcome } });
      return { ok: true };
    });
  }),
});

/* -------------------------------------------------------- support tickets */

export const supportRouter = router({
  create: actorProcedure.input(z.object({ subject: z.string().min(3).max(300), category: z.string().max(60).optional(), message: z.string().min(10).max(4000), requestId: z.string().max(26).optional(), priority: z.enum(["low", "normal", "high", "urgent"]).default("normal") })).mutation(async ({ ctx, input }) => {
    const a = ctx.actor;
    rateLimit(`support:${a.user.id}`, 20, 60_000);
    const d = db();
    return d.transaction(async (tx) => {
      const id = newId();
      const ticketNo = await nextDocNo(tx, "LAB-TKT");
      const sla = input.priority === "urgent" ? 2 : input.priority === "high" ? 8 : 24;
      await tx.insert(s.supportTickets).values({ id, ticketNo, userId: a.user.id, subject: input.subject, requestId: input.requestId ?? null, category: input.category ?? null, priority: input.priority, slaDueAt: new Date(Date.now() + sla * 3600_000) });
      const { sendMessage } = await import("./messaging");
      await sendMessage(tx, a, { ticketId: id, subject: input.subject }, input.message, "text");
      await notify(tx, await staffUserIds(tx, ["support", "supervisor", "super_admin"]), { type: "ticket.created", titleEn: `New support ticket ${ticketNo}`, titleAr: `تذكرة دعم جديدة ${ticketNo}`, bodyEn: input.subject, bodyAr: input.subject, link: `/admin/tickets/${id}` });
      await audit(tx, { actorUserId: a.user.id, actorRole: actorLabel(a), action: "ticket.create", entityType: "support_ticket", entityId: id, requestId: input.requestId ?? null });
      return { id, ticketNo };
    });
  }),

  mine: actorProcedure.input(pageInput.extend({ status: z.string().max(20).optional() })).query(async ({ ctx, input }) => {
    const a = ctx.actor;
    const d = db();
    const conds = [eq(s.supportTickets.userId, a.user.id)];
    if (input.status) conds.push(eq(s.supportTickets.status, input.status as never));
    const where = and(...conds);
    const total = Number(((await d.execute(sql`SELECT COUNT(*) as c FROM support_tickets WHERE ${where}`)) as unknown as [Array<{ c: number }>])[0][0]?.c ?? 0);
    const rows = await d.select().from(s.supportTickets).where(where).orderBy(desc(s.supportTickets.createdAt)).limit(input.pageSize).offset((input.page - 1) * input.pageSize);
    return paged(rows, total, input);
  }),

  get: actorProcedure.input(idIn).query(async ({ ctx, input }) => {
    const a = ctx.actor;
    const d = db();
    const t = must(await first(d.select().from(s.supportTickets).where(eq(s.supportTickets.id, input.id))), "Ticket");
    if (t.userId !== a.user.id && !a.staff) throw notFound("Ticket");
    return { ...t, staff: a.staff };
  }),
});

export { projectParties, must, first, loadRequest, loadProject };

/* ------------------------------------------------- company approvals of awards and change orders */

/** The person who asked, acting in the company the approval belongs to (the approved step runs in their name). */
async function requesterActor(ar: typeof s.approvalRequests.$inferSelect): Promise<Actor> {
  const u = (await db().select().from(s.users).where(eq(s.users.id, ar.requestedByUserId)).limit(1))[0];
  if (!u) throw badRequest("The person who asked is no longer available");
  return loadActor(u, `company:${ar.orgId}`);
}
const noteOf = (ar: typeof s.approvalRequests.$inferSelect) => { try { return JSON.parse(ar.note ?? "{}") as Record<string, unknown>; } catch { return {}; } };

approvalActions.set("award", {
  describe: async (tx, ar) => {
    const q = await first(tx.select({ requestId: s.quotations.requestId }).from(s.quotations).where(eq(s.quotations.id, ar.entityId)));
    const r = q ? await first(tx.select({ id: s.serviceRequests.id, title: s.serviceRequests.title, no: s.serviceRequests.requestNo }).from(s.serviceRequests).where(eq(s.serviceRequests.id, q.requestId))) : undefined;
    return { title: r?.title ?? ar.entityId, ref: r?.no ?? null, link: r ? `/company/requests/${r.id}` : "/company/requests" };
  },
  approved: async (tx, ar) => {
    const n = noteOf(ar);
    const res = await acceptAwardTx(tx, await requesterActor(ar), { quotationId: ar.entityId, confirm: true, itemIds: (n.itemIds as string[] | null) ?? undefined, reason: (n.reason as string | null) ?? undefined, lossReasons: (n.lossReasons as never) ?? undefined }, true);
    await notify(tx, [ar.requestedByUserId], { type: "approval.approved", titleAr: "تمت الموافقة على الترسية", titleEn: "Award approved", bodyAr: `اكتملت الموافقات ونُفّذت الترسية ${res.awardNo}.`, bodyEn: `All approvals are in; award ${res.awardNo} is done.`, link: `/company/projects/${res.projectId}`, scope: `company:${ar.orgId}` });
  },
  rejected: async (tx, ar, comment) => {
    const d = await approvalActions.get("award")!.describe(tx, ar);
    await notify(tx, [ar.requestedByUserId], { type: "approval.rejected", titleAr: "رُفضت الترسية داخلياً", titleEn: "Award rejected internally", bodyAr: `${d.title}${comment ? ` — السبب: ${comment}` : ""}`, bodyEn: `${d.title}${comment ? ` — Reason: ${comment}` : ""}`, link: d.link, scope: `company:${ar.orgId}` });
  },
});

approvalActions.set("change_order", {
  describe: async (tx, ar) => {
    const co = await first(tx.select().from(s.changeOrders).where(eq(s.changeOrders.id, ar.entityId)));
    const p = co ? await first(tx.select({ id: s.projects.id, no: s.projects.projectNo }).from(s.projects).where(eq(s.projects.id, co.projectId))) : undefined;
    return { title: co ? `${p?.no ?? ""} · #${co.changeNo} ${co.description.slice(0, 120)}` : ar.entityId, ref: p?.no ?? null, link: p ? `/company/projects/${p.id}?tab=changes` : "/company/projects" };
  },
  approved: async (tx, ar) => {
    const n = noteOf(ar);
    await decideChangeTx(tx, await requesterActor(ar), { changeOrderId: ar.entityId, approve: true, comment: (n.comment as string | null) ?? undefined }, true);
    const d = await approvalActions.get("change_order")!.describe(tx, ar);
    await notify(tx, [ar.requestedByUserId], { type: "approval.approved", titleAr: "تمت الموافقة على أمر التغيير", titleEn: "Change order approved", bodyAr: d.title, bodyEn: d.title, link: d.link, scope: `company:${ar.orgId}` });
  },
  rejected: async (tx, ar, comment) => {
    const d = await approvalActions.get("change_order")!.describe(tx, ar);
    await notify(tx, [ar.requestedByUserId], { type: "approval.rejected", titleAr: "رُفض أمر التغيير داخلياً", titleEn: "Change order rejected internally", bodyAr: `${d.title}${comment ? ` — السبب: ${comment}` : ""}`, bodyEn: `${d.title}${comment ? ` — Reason: ${comment}` : ""}`, link: d.link, scope: `company:${ar.orgId}` });
  },
});
