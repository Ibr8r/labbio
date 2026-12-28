import { groupShares } from "./groupRequests";
import { ownerNames, ownerView, withOwner } from "./projectOwner";
import { partyImagesFor } from "./profileImages";
import { cancelStages, claimFor, createStages, stagesOf, stageView, syncStages } from "./paymentStages";
import type { PaymentPlan } from "../../shared/paymentPlan";
import { createHash } from "node:crypto";
import { partyProfileIs } from "./partyProfile";
import { accountInput, accountSide, buyerSideFilter, parseAccount, partyFilter, providerSideFilter } from "./accountScope";
import { LOSS_REASONS, LOSS_REASONS_MAX, lossReasonText, lossReasonsFor, packLossReasons, unpackLossReasons } from "../../shared/lossReasons";
import { TRPCError } from "@trpc/server";
import { assertNoLiveRound } from "./finalOffer";
import { AWARD_CANCELLED, awardRecoveryProcedures, LOST_TO_AWARD } from "./awardRecovery";
import { activePlan, billingSchedule, periodStarted } from "./maintenance";
import { and, asc, desc, eq, inArray, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { signingDeadline, signingOverdue } from "../../shared/signingDeadline";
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
import { assignLateNumbers, lateNo, nextDocNo, type LateNo } from "../domain/docnum";
import { BILLABLE_TYPES, creditedFor, invoiceBalance, issueReturnCredits, settledStatus } from "./credits";
import { D, round2, round4, computeQuote, lineAmounts, storedFeeSplit, contractTaxBasis, splitByTaxShare, type ContractMoney } from "../domain/money";
import { assertTransition, canTransition, OPEN_QUOTE_STATES, QUOTE_SM, type QuoteStatus, type RequestStatus, CHANGE_ORDER_SM, CONTRACT_SM, DELIVERY_RECEIPT_SM, DISPUTE_SM, INVOICE_SM, MILESTONE_SM, PAYMENT_SM, PROJECT_SM, REFUND_SM, REQUEST_SM, TransitionError, type ChangeOrderStatus, type MilestoneStatus } from "../domain/statemachine";
import { moveAll, moveStatus, settleRequestStatus } from "./transitions";
import { openItems } from "../domain/requestSettle";
import { filterContactInfo, sealedBidsOpen } from "../domain/privacy";
import { assertTenderAwardable } from "./tenderCore";
import { assertProviderRunning } from "./accountStatus";
import { stagesFor } from "./projectStage";
import { counterpartiesFor } from "./partyNames";
import { earnedFor, projectFinance, splitDisputed } from "./projectFinance";
import { projectProgress } from "../../shared/projectProgress";
import { financialClosingFor } from "./projectClosing";
import { heavyReadGuard } from "./heavyReads";
import { approvalActions, findApprovalPolicy, openApproval } from "./requests";
import { assertBuyerAccess, standardTaxRate } from "./quotes";
import { addMonths, agreedWarrantyMonths, claimsOf, linkProofFiles, MAX_PROOF_FILES, proofFilesOf, warrantyOf } from "./warranty";
import type { OrgCapability } from "../domain/permissions";
import { dec, idIn, must, first, selectForUpdate, lock, canViewInvoices, restrictStages, type DealParties, partyAccess, loadRequest, loadProject, loadContract, partyIds, orgUserIds, DISPUTABLE_PROJECT, PROJECT_SIDE_CAP, projectParties, partySideOf, netPaid, invoiceTaxSplit } from "./dealsCore";
// R5 (A4): kept importable from here, as before the split
export { canViewInvoices, DISPUTABLE_PROJECT, invoiceTaxSplit, partyAccess, type DealParties } from "./dealsCore";
export { billingRouter } from "./billing";
export { reviewRouter } from "./reviews";
export { disputeRouter } from "./disputes";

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
  await assertProviderRunning(tx, q.providerProfileId, q.providerUserId);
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
  // RQ-3: lines named by the buyer that are already fully awarded get their own message, not «amount must be > 0»
  if (input.itemIds?.length) {
    const taken = reqItems.filter((i) => chosen.has(i.id) && D(i.quantity).minus(D(i.awardedQuantity)).lte(0));
    if (taken.length === chosen.size) throw badRequest(taken.length === 1 ? "This line was already awarded" : "These lines were already awarded");
  }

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
  // PERF-LOAD: the award, contract and project counters are shared by every account and each lock lasts until commit;
  // the rows are written under temporary numbers nobody can see and get their real, gap-free numbers as the last step
  const late: LateNo[] = [];
  let awardNo = lateNo(late, "awards", "awardNo", awardId, "LAB-AWD");
  await tx.insert(s.awards).values({ id: awardId, awardNo, requestId: r.id, quotationId: q.id, providerUserId: q.providerUserId, buyerUserId: r.buyerUserId, buyerOrgId: r.buyerOrgId ?? null, amount, currency: r.currency, status: "active", reason: input.reason ?? null, decidedByUserId: a.user.id });
  for (const li of lineItems) await tx.insert(s.awardItems).values({ id: newId(), awardId, ...li });
  for (const li of lineItems) {
    await tx.update(s.requestItems).set({ awardedQuantity: sql`LEAST(${s.requestItems.quantity}, ${s.requestItems.awardedQuantity} + ${li.quantity})` }).where(eq(s.requestItems.id, li.requestItemId));
  }
  // request status
  const after = await tx.select().from(s.requestItems).where(eq(s.requestItems.requestId, r.id));
  // WF-N6/N8: lines still open after this award, by the one rule (lines ended without award do not count; a request
  // without partial award is settled by its single live award, even when the offer linked no line)
  const allDone = openItems({ allowPartialAward: r.allowPartialAward, liveAwards: 1, items: after.map((i) => ({ quantity: i.quantity, awardedQuantity: i.awardedQuantity, isMandatory: i.isMandatory, closedWithoutAward: i.closedWithoutAwardAt != null })) }) === 0;
  // R5: offers through their machine; the request moves once its new part exists (settleRequestStatus, below)
  await moveStatus(tx, { sm: QUOTE_SM, table: s.quotations, entityType: "quotation", id: q.id, from: q.status as QuoteStatus, to: "accepted", by: "buyer", actorUserId: a.user.id, requestId: r.id, set: { decidedAt: now } });
  if (allDone) {
    for (const from of OPEN_QUOTE_STATES) await moveAll(tx, { sm: QUOTE_SM, table: s.quotations, where: eq(s.quotations.requestId, r.id), from, to: "rejected", by: "system", set: { decidedAt: now, decisionReason: LOST_TO_AWARD, lossReasons } });
  }
  // contract
  const cType = r.requestType === "rental" ? "rental_agreement" : r.requestType === "supply" ? "purchase_order" : "service_contract";
  const provider = must(await first(tx.select().from(s.providerProfiles).where(eq(s.providerProfiles.id, q.providerProfileId))), "Provider");
  // a group request: each neighbour gets their own contract and project for their own units (the organizer first);
  // otherwise one party, the client, for the whole award
  const group = r.groupCode ? await groupShares(tx, r.id, amount, itemsSnapshot) : null;
  const parties = group ?? [{ userId: r.buyerUserId, memberId: null as string | null, amount, items: itemsSnapshot, privateAddress: r.privateAddress, units: null as number | null }];
  let contractId = "", contractNo = "", projectId = "", projectNo = "";
  const contractIds: string[] = [];
  for (const [pi, party] of parties.entries()) {
    const cId = newId();
    const cNo = lateNo(late, "contracts", "contractNo", cId, cType === "purchase_order" ? "LAB-PO" : "LAB-CTR");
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
    contractIds.push(cId);
    await tx.insert(s.contracts).values({ id: cId, contractNo: cNo, requestId: r.id, awardId, type: cType, buyerUserId: party.userId, buyerOrgId: r.buyerOrgId ?? null, providerUserId: q.providerUserId, providerOrgId: provider.orgId ?? null, status: "issued", snapshot: snapshot as object, total: party.amount, currency: r.currency, issuedAt: now });
    // project + milestones
    const pId = newId();
    const pNo = lateNo(late, "projects", "projectNo", pId, "LAB-PRJ");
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
  // the request's status from its lines and parts, through REQUEST_SM as the buyer's decision (a parallel award on the
  // same request is serialized by the lock above; a stale state gets CONFLICT)
  const nextReqStatus = (await settleRequestStatus(tx, r.id, a.user.id, { by: "buyer", set: { closedAt: r.closedAt ?? now } })) ?? (allDone ? "awarded" : "partially_awarded");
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
  // by primary key: contracts has no index on awardId, so a WHERE awardId scan locked every contract row and two awards
  // at the same moment deadlocked (seen once the shared award counter stopped making all awards wait in line)
  await tx.update(s.contracts).set({ identityRevealedAt: now }).where(inArray(s.contracts.id, contractIds));
  await tx.update(s.providerProfiles).set({ quotesWon: sql`${s.providerProfiles.quotesWon} + 1` }).where(eq(s.providerProfiles.id, provider.id));
  const sellerNotifs = [...new Set([q.providerUserId, ...providerMembers])];
  const buyerNotifs = [...new Set([r.buyerUserId, ...buyerMembers, ...(group?.map((m) => m.userId) ?? [])])];
  await notify(tx, sellerNotifs, { type: "award.won", titleAr: "مبروك! ربحت الطلب", titleEn: "You won the request", bodyEn: `You won ${r.requestNo}. Review the contract and confirm the schedule.`, bodyAr: `فزت بالطلب ${r.requestNo}. راجع العقد وأكّد الجدول الزمني.`, link: `/provider/projects/${projectId}`, priority: "high", dedupeKey: `award:${awardId}` });
  await notify(tx, buyerNotifs, { type: "award.created", titleAr: "تمت الترسية", titleEn: "Award confirmed", bodyEn: `You awarded ${r.requestNo}. Provider identity is now revealed to you.`, bodyAr: `تمت ترسية ${r.requestNo}. أصبحت هوية المزود ظاهرة لك.`, link: `/app/requests/${r.id}`, priority: "high", dedupeKey: `award-b:${awardId}` });
  // notify losing providers (alias only)
  const losers = await tx.select({ u: s.quotations.providerUserId, id: s.quotations.id }).from(s.quotations).where(and(eq(s.quotations.requestId, r.id), eq(s.quotations.status, "rejected")));
  // the buyer gives one list of reasons for all of them: "price" is left out for an offer that was the cheapest (as in quote.mine)
  const posOf = lossList.length ? await (await import("./offerPosition")).offerPositions(tx, [r.id]) : () => null;
  for (const l of losers) {
    const mine = lossReasonsFor(lossList, posOf(l.id));
    const whyEn = mine.length ? ` Main reason: ${lossReasonText(mine, "en")}.` : "";
    const whyAr = mine.length ? ` السبب الرئيسي: ${lossReasonText(mine, "ar")}.` : "";
    await notify(tx, [l.u], { type: "quote.not_selected", titleEn: "Offer not selected", titleAr: "لم يتم اختيار عرضك", bodyEn: `The buyer selected another offer on ${r.requestNo}.${whyEn} Thank you for participating.`, bodyAr: `اختار المشتري عرضاً آخر على ${r.requestNo}.${whyAr} شكراً لمشاركتك.`, link: "/provider/quotes", dedupeKey: `lost:${r.id}` });
  }
  // last step: real numbers in the order they were made (award, then each party's contract and project)
  const real = await assignLateNumbers(tx, late, now);
  awardNo = real.get(awardId)!; contractNo = real.get(contractId)!; projectNo = real.get(projectId)!;
  await audit(tx, { actorUserId: a.user.id, actorRole: actorLabel(a), action: "award.create", entityType: "award", entityId: awardId, requestId: r.id, reason: input.reason ?? null, after: { requestId: r.id, quotationId: q.id, amount, currency: r.currency, partial: isPartial, contractNo, projectNo, lossReasons } });
  await audit(tx, { actorUserId: a.user.id, actorRole: actorLabel(a), action: "identity.reveal", entityType: "service_request", entityId: r.id, requestId: r.id, after: { awardId, toBuyer: q.providerUserId, toProvider: r.buyerUserId, scope: "award" } });
  return { pendingApproval: false as const, approvalRequestId: null, awardId, awardNo, contractId, contractNo, projectId, projectNo, amount, requestStatus: nextReqStatus, allDone };
}

export const awardRouter = router({
  ...awardRecoveryProcedures,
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

  /**
   * WF-N6: the buyer ends the competition on the lines still open, without awarding them. Same right as awarding
   * (quote.decide). Each line records when, by whom and why (request_items.closedWithoutAward*), with an audit row;
   * the live offers that only priced ended or awarded lines are declined with that reason; the request then settles
   * (awarded / in progress / completed). Nothing reopens: an ended line stays ended.
   */
  closeRemaining: actorProcedure.input(z.object({ requestId: z.string().max(26), itemIds: z.array(z.string().max(26)).min(1).max(200).optional(), reason: z.string().trim().min(5).max(500), confirm: z.literal(true) })).mutation(async ({ ctx, input }) => {
    const a = ctx.actor;
    rateLimit(`award:${a.user.id}`, 30, 60_000);
    return db().transaction(async (tx) => {
      const r0 = await loadRequest(tx, input.requestId);
      const rl = (await selectForUpdate<{ id: string; status: string }>(tx, sql`SELECT id, status FROM service_requests WHERE id = ${r0.id} FOR UPDATE`))[0];
      if (!rl) throw notFound("Request");
      assertBuyerAccess(a, r0, "quote.decide");
      if (rl.status !== "partially_awarded") throw badRequest("Only a partially awarded request has items left to end");
      await assertNoLiveRound(tx, r0.id);
      const waiting = await first(tx.select({ id: s.approvalRequests.id }).from(s.approvalRequests).innerJoin(s.quotations, eq(s.quotations.id, s.approvalRequests.entityId)).where(and(eq(s.approvalRequests.entityType, "award"), eq(s.approvalRequests.status, "pending"), eq(s.quotations.requestId, r0.id))));
      if (waiting) throw badRequest("An award on this request is waiting for approval; decide it first");
      const items = await tx.select().from(s.requestItems).where(eq(s.requestItems.requestId, r0.id)).orderBy(asc(s.requestItems.itemNo));
      const open = items.filter((i) => i.closedWithoutAwardAt == null && D(i.awardedQuantity).lt(D(i.quantity)));
      const chosen = input.itemIds ? open.filter((i) => input.itemIds!.includes(i.id)) : open;
      if (input.itemIds && chosen.length !== new Set(input.itemIds).size) throw badRequest("Some items are already awarded, ended or not on this request");
      if (!chosen.length) throw badRequest("No items are left to end");
      const now = new Date();
      for (const it of chosen) {
        await tx.update(s.requestItems).set({ closedWithoutAwardAt: now, closedWithoutAwardByUserId: a.user.id, closedWithoutAwardReason: input.reason }).where(and(eq(s.requestItems.id, it.id), sql`${s.requestItems.closedWithoutAwardAt} IS NULL`));
        await audit(tx, { actorUserId: a.user.id, actorRole: actorLabel(a), action: "request_item.close_without_award", entityType: "request_item", entityId: it.id, requestId: r0.id, reason: input.reason, after: { requestNo: r0.requestNo, itemNo: it.itemNo, endedQuantity: round4(D(it.quantity).minus(D(it.awardedQuantity))) } });
      }
      // live offers with nothing left to win: every request line they priced is now awarded or ended
      const stillOpen = new Set(open.filter((i) => !chosen.some((c) => c.id === i.id)).map((i) => i.id));
      const live = await tx.select({ id: s.quotations.id, status: s.quotations.status, providerUserId: s.quotations.providerUserId }).from(s.quotations).where(and(eq(s.quotations.requestId, r0.id), inArray(s.quotations.status, [...OPEN_QUOTE_STATES])));
      const lines = live.length ? await tx.select({ quotationId: s.quotationItems.quotationId, requestItemId: s.quotationItems.requestItemId }).from(s.quotationItems).where(inArray(s.quotationItems.quotationId, live.map((q) => q.id))) : [];
      const declined: number[] = [];
      for (const q of live) {
        const mine = lines.filter((l) => l.quotationId === q.id && l.requestItemId);
        if (mine.some((l) => stillOpen.has(l.requestItemId!))) continue;
        await moveStatus(tx, { sm: QUOTE_SM, table: s.quotations, entityType: "quotation", id: q.id, from: q.status as QuoteStatus, to: "rejected", by: "buyer", actorUserId: a.user.id, requestId: r0.id, reason: input.reason, set: { decidedAt: now, decisionReason: "The remaining items were closed without award" } });
        declined.push(q.providerUserId);
      }
      const status = await settleRequestStatus(tx, r0.id, a.user.id, { by: "buyer" });
      if (declined.length) await notifySides(tx, { buyers: [], providers: [...new Set(declined)] }, { type: "quote.not_selected", titleEn: "Request items closed without award", titleAr: "أُنهيت بنود الطلب دون ترسية", bodyEn: `${r0.requestNo}: the buyer closed the remaining items without awarding them.`, bodyAr: `${r0.requestNo}: أنهى المشتري البنود المتبقية دون ترسية.` }, { buyer: `/app/requests/${r0.id}`, provider: `/provider/quotes` });
      await audit(tx, { actorUserId: a.user.id, actorRole: actorLabel(a), action: "request.close_remaining", entityType: "service_request", entityId: r0.id, requestId: r0.id, reason: input.reason, after: { items: chosen.length, offersDeclined: declined.length, status } });
      return { ok: true, items: chosen.length, offersDeclined: declined.length, requestStatus: status };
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
      // MWV-B2 (owner decision): once either side signed, the award stands until the signing deadline; after it, with the
      // contract still not signed by both, the buyer may end it here (no dispute is possible before signing)
      if (c && c.buyerSignedAt && c.providerSignedAt) throw badRequest("A contract signed by both parties cannot be cancelled as an award; end it through a dispute on the project, where staff settle it");
      if (c && (c.buyerSignedAt || c.providerSignedAt) && !signingOverdue(c)) throw badRequest(`One party already signed: the other has until ${signingDeadline(c.issuedAt).toISOString().slice(0, 16).replace("T", " ")} UTC to sign; after that you can cancel the award`);
      const p = await first(tx.select().from(s.projects).where(eq(s.projects.awardId, x.id)));
      if (p && p.status !== "awaiting_confirmation") throw badRequest("Work has started; use the dispute or support flow");
      if (side === "provider") throw forbidden("Only the buyer or staff can cancel an award");
      const requestStatus = await cancelAwardTx(tx, x, c ?? null, p ?? null, { by: side === "buyer" ? "buyer" : "admin", actorUserId: a.user.id, auditRole: actorLabel(a), reason: input.reason });
      return { ok: true, requestStatus };
    });
  }),
});

/**
 * Undo an award that was not signed by both parties (FX-1), used by award.cancel and, after the 3-day signing
 * deadline, by the signing sweep (MWV-N8). The caller has locked the award row and checked the rules.
 * Returns the request status after it (closed: the decision is back with the buyer).
 */
export async function cancelAwardTx(tx: DbOrTx, x: typeof s.awards.$inferSelect, c: typeof s.contracts.$inferSelect | null, p: typeof s.projects.$inferSelect | null,
  o: { by: "buyer" | "admin" | "system"; actorUserId: number | null; auditRole: string; reason: string; quiet?: boolean }) {
  await tx.update(s.awards).set({ status: "cancelled", reason: o.reason }).where(eq(s.awards.id, x.id));
  if (c) await moveStatus(tx, { sm: CONTRACT_SM, table: s.contracts, entityType: "contract", id: c.id, from: c.status, to: "cancelled", by: o.by, actorUserId: o.actorUserId, requestId: x.requestId, reason: o.reason });
  if (c) await cancelStages(tx, c.id);
  if (p) await moveStatus(tx, { sm: PROJECT_SM, table: s.projects, entityType: "project", id: p.id, from: p.status, to: "cancelled", by: o.by, actorUserId: o.actorUserId, requestId: p.requestId });
  // RQ-2: the offer stops counting as accepted (provider's «عروضي», won counter) unless it still holds another live award
  const stillLive = await first(tx.select({ id: s.awards.id }).from(s.awards).where(and(eq(s.awards.quotationId, x.quotationId), eq(s.awards.status, "active"))));
  const q = await first(tx.select({ status: s.quotations.status }).from(s.quotations).where(eq(s.quotations.id, x.quotationId)));
  if (!stillLive && q?.status === "accepted") await moveStatus(tx, { sm: QUOTE_SM, table: s.quotations, entityType: "quotation", id: x.quotationId, from: "accepted", to: "rejected", by: o.by, actorUserId: o.actorUserId, requestId: x.requestId, set: { decisionReason: AWARD_CANCELLED } });
  // restore items
  const lis = await tx.select().from(s.awardItems).where(eq(s.awardItems.awardId, x.id));
  for (const li of lis) await tx.update(s.requestItems).set({ awardedQuantity: sql`GREATEST(0, ${s.requestItems.awardedQuantity} - ${li.quantity})` }).where(eq(s.requestItems.id, li.requestItemId));
  // WF-N6: with other parts still live the request stays partially awarded (the restored lines can be awarded
  // again); with none it is closed, the decision back with the buyer, as before
  // E2E-F1: nothing is closed for good. With no live part left the request is closed, awaiting the buyer's decision
  // (choose another offer, renew lapsed ones, re-open with a new deadline, or cancel with a reason); the other offers
  // stay where they are until the buyer brings them back (awardRecovery)
  const requestStatus = await settleRequestStatus(tx, x.requestId, o.actorUserId);
  // the signing sweep sends its own notices (they say why the award lapsed)
  if (!o.quiet) await notify(tx, [x.buyerUserId], { type: "award.cancelled", titleEn: "Award cancelled: your decision is needed", titleAr: "أُلغيت الترسية: القرار لك", bodyEn: `Award ${x.awardNo} was cancelled. Choose another offer, renew lapsed offers, re-open the request or cancel it.`, bodyAr: `أُلغيت الترسية ${x.awardNo}. اختر عرضاً آخر، أو اطلب تجديد العروض المنتهية، أو أعد فتح الطلب، أو ألغِه.`, link: `/app/requests/${x.requestId}`, priority: "high" });
  if (!o.quiet) await notify(tx, [x.providerUserId], { type: "award.cancelled", titleEn: "Award cancelled", titleAr: "أُلغيت الترسية", bodyEn: `Award ${x.awardNo} was cancelled before signing: ${o.reason.slice(0, 160)}`, bodyAr: `أُلغيت الترسية ${x.awardNo} قبل التوقيع.`, link: `/provider/quotes` });
  await audit(tx, { actorUserId: o.actorUserId, actorRole: o.auditRole, action: "award.cancel", entityType: "award", entityId: x.id, requestId: x.requestId, reason: o.reason, after: { requestStatus, contractId: c?.id ?? null, projectId: p?.id ?? null } });
  return requestStatus;
}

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
        const aw = c.awardId ? await first(tx.select({ q: s.awards.quotationId }).from(s.awards).where(eq(s.awards.id, c.awardId))) : undefined;
        const q = aw ? await first(tx.select({ pp: s.quotations.providerProfileId }).from(s.quotations).where(eq(s.quotations.id, aw.q))) : undefined;
        if (q) await assertProviderRunning(tx, q.pp, c.providerUserId);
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
 * R3: the tabs of «المشاريع» as SQL over projects, from the existing statuses of the project and its contract. Nothing is
 * stored or changed to fill a tab. The seven tabs do not overlap.
 * «مغلقة مالياً» (WF-N1): the work is completed and the engine's financial closing says "yes" for it
 * (services/projectClosing: the finance summary after approved changes, nothing awaiting confirmation, no credit owed,
 * no change order or refund pending). The ids come from that one rule; SQL only places them in the tabs.
 * «موقوفة أو ملغاة»: a dispute is open (the platform has no separate «suspended» status) or cancelled.
 */
function projectTabSql(closedIds: string[]): Record<ProjectTab, SQL> {
  const st = s.projects.status;
  const cSigned = sql`(SELECT c.status FROM contracts c WHERE c.id = ${s.projects.contractId}) IN ('active','completed','disputed')`;
  const closed = closedIds.length ? sql`(${st} = 'completed' AND ${inArray(s.projects.id, closedIds)})` : sql`0 = 1`;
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

/** The completed projects of one list (account + filter) whose money is settled; shared while no data changes. */
const closedGuard = heavyReadGuard<string[]>({ ttlMs: 20_000, maxConcurrent: 2, maxEntries: 100, maxTotalSize: 200_000, sizeOf: (v) => v.length + 1 });
async function financiallyClosedIds(d: DbOrTx, key: string, where: SQL | undefined, signal?: AbortSignal): Promise<string[]> {
  return closedGuard.read(key, async () => {
    const done = await d.select({ id: s.projects.id, contractId: s.projects.contractId }).from(s.projects).where(and(where, eq(s.projects.status, "completed")));
    const fin = await financialClosingFor(d, done);
    return done.filter((p) => fin.get(p.id)?.value === "yes").map((p) => p.id);
  }, signal);
}

export const projectRouter = router({
  /** Projects where the caller is buyer or provider. */
  list: actorProcedure.input(pageInput.extend({ status: z.string().max(24).optional(), tab: z.enum(PROJECT_TABS).optional(), side: z.enum(["buyer", "provider"]).optional(), account: accountInput })).query(async ({ ctx, input, signal }) => {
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
    const base = and(...conds);
    const closedIds = await financiallyClosedIds(d, JSON.stringify([a.user.id, a.user.role, input.account ?? "", input.side ?? "", input.status ?? ""]), base, signal);
    const tabSql = projectTabSql(closedIds);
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
    const names = await counterpartiesFor(d, rows, (i) => isBuyer(rows[i]));
    // the person in charge on the caller's own side only
    const ownerOf = (p: (typeof rows)[number]) => (isBuyer(p) ? p.buyerOwnerUserId : p.providerOwnerUserId) ?? null;
    const owners = await ownerNames(d, rows.map(ownerOf).filter((x): x is number => x !== null));
    const images = await partyImagesFor(rows);
    return {
      items: rows.map((p, i) => {
        const r = reqs.find((x) => x.id === p.requestId);
        const buyer = isBuyer(p);
        const snap = (p.priceSnapshot ?? {}) as { total?: string | null; currency?: string | null };
        return {
          id: p.id, projectNo: p.projectNo, title: r?.title ?? p.title, status: p.status, side: buyer ? ("buyer" as const) : ("provider" as const),
          counterparty: names[i],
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
      // E2E-M2: execution, delivery and acceptance apart (settlement comes from project.finance)
      progressSplit: projectProgress({ status: p.status, milestones: ms, receipts }),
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
      // E2E-M1: why "issue invoice" is closed — nothing earned yet (null for whoever cannot see invoices)
      billableNow: invoicesRestricted ? null : (await (await import("./projectFinance")).billableNow(d, p, contract)).billable,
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
    if (!restricted) {
      // E2E-M1: what the contract lets the provider bill now, and, during a dispute, the owed amount split into the
      // part that covers earned value (undisputed) and the part held as disputed
      const { earned, basis } = await earnedFor(d, p, contract);
      const disputeOpen = (await d.select({ id: s.disputes.id }).from(s.disputes).where(and(eq(s.disputes.projectId, p.id), inArray(s.disputes.status, ["open", "under_review", "awaiting_response", "escalated"]))).limit(1)).length > 0;
      const billable = D(earned).minus(f.claimed);
      const split = splitDisputed({ owed: f.owed, paid: f.paid, credited: f.credited, earned, disputeOpen });
      return { restricted: false as const, ...f, earned, earnedBasis: basis, billableNow: round2(billable.lt(0) ? D(0) : billable), billedAhead: round2(billable.lt(0) ? billable.neg() : D(0)), disputeOpen, undisputedOwed: split.undisputed, disputedOwed: split.disputed };
    }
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
      // WF-N6: starting one part does not close the competition on the request's open lines
      await settleRequestStatus(tx, p.requestId, a.user.id);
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
      if (p.status === "scheduled") throw badRequest("Start the project before reporting a milestone");
      if (p.status !== "in_progress") throw badRequest(`Project is ${p.status}`);
      const m = must(await first(tx.select().from(s.milestones).where(and(eq(s.milestones.id, input.milestoneId), eq(s.milestones.projectId, p.id)))), "Milestone");
      if (!["pending", "in_progress"].includes(m.status)) throw badRequest(`Milestone is ${m.status}`);
      await moveStatus(tx, { sm: MILESTONE_SM, table: s.milestones, entityType: "milestone", id: m.id, from: m.status as MilestoneStatus, to: "completed", by: "provider", actorUserId: a.user.id, requestId: p.requestId, set: { completedAt: new Date(), notes: input.notes ?? m.notes } });
      // photos or files that show the work (taken before the buyer decides)
      const files = await linkProofFiles(tx, a.user.id, p.id, input.attachmentIds, { milestoneId: m.id });
      await notify(tx, withOwner(p, "buyer"), { type: "milestone.completed", titleEn: "Milestone ready for acceptance", titleAr: "مرحلة جاهزة للقبول", bodyEn: `"${m.title.slice(0, 80)}" on ${p.projectNo} was reported complete.`, bodyAr: `أُبلغ عن اكتمال مرحلة على ${p.projectNo}.`, link: `/app/projects/${p.id}?tab=milestones` });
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
      await notify(tx, withOwner(p, "provider"), { type: input.accept ? "milestone.accepted" : "milestone.rejected", titleEn: input.accept ? "Milestone accepted" : "Milestone needs more work", titleAr: input.accept ? "قُبلت المرحلة" : "تحتاج المرحلة عملاً إضافياً", bodyEn: `"${m.title.slice(0, 80)}" on ${p.projectNo}.`, bodyAr: `مرحلة على ${p.projectNo}.`, link: `/provider/projects/${p.id}?tab=milestones` });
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
        await notify(tx, withOwner(p, "buyer"), { type: "delivery.partial_submitted", titleEn: "Partial delivery awaiting your confirmation", titleAr: "تسليم جزئي بانتظار تأكيدك", bodyEn: `The provider recorded a partial delivery ${receiptNo} for ${p.projectNo}. The order stays open.`, bodyAr: `سجّل المزود تسليماً جزئياً ${receiptNo} لـ ${p.projectNo}. يبقى الطلب مفتوحاً.`, link: `/app/projects/${p.id}?tab=delivery`, priority: "high" });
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
      await notify(tx, withOwner(p, "buyer"), { type: "delivery.submitted", titleEn: "Delivery receipt awaiting your acceptance", titleAr: "إيصال تسليم بانتظار قبولك", bodyEn: `The provider submitted ${receiptNo} for ${p.projectNo}.`, bodyAr: `أرسل مزود الخدمة إيصالاً لـ ${p.projectNo}.`, link: `/app/projects/${p.id}?tab=delivery`, priority: "high" });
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
          ? { type: "delivery.partial_accepted", titleEn: "Partial delivery confirmed", titleAr: "تأكد التسليم الجزئي", bodyEn: `The client confirmed ${rc.receiptNo} on ${p.projectNo}.`, bodyAr: `أكد العميل ${rc.receiptNo} على ${p.projectNo}.`, link: `/provider/projects/${p.id}?tab=delivery` }
          : { type: "delivery.rejected", titleEn: "Partial delivery not confirmed", titleAr: "لم يُؤكَّد التسليم الجزئي", bodyEn: input.reason!.slice(0, 160), bodyAr: input.reason!.slice(0, 160), link: `/provider/projects/${p.id}?tab=delivery` });
        await audit(tx, { actorUserId: a.user.id, actorRole: "buyer", action: input.accept ? "delivery.accept_partial" : "delivery.reject_partial", entityType: "delivery_receipt", entityId: rc.id, reason: input.reason });
        return { ok: true, projectStatus: p.status };
      }
      if (!input.accept) {
        if (!input.reason || input.reason.length < 3) throw badRequest("A reason is required");
        await moveStatus(tx, { sm: DELIVERY_RECEIPT_SM, table: s.deliveryReceipts, entityType: "delivery_receipt", id: rc.id, from: "submitted", to: "rejected", by: "buyer", actorUserId: a.user.id, requestId: p.requestId, reason: input.reason, set: { rejectionReason: input.reason, acceptedByUserId: a.user.id } });
        await setProjectStatus(tx, p, "in_progress", "buyer");
        await notify(tx, withOwner(p, "provider"), { type: "delivery.rejected", titleEn: "Delivery receipt rejected", titleAr: "رُفض إيصال التسليم", bodyEn: input.reason.slice(0, 160), bodyAr: input.reason.slice(0, 160), link: `/provider/projects/${p.id}?tab=delivery` });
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
      // WF-N6: the request completes once every live part is completed and no line is left open (a cancelled part
      // does not hold it back, an unawarded line does)
      const allDone = (await settleRequestStatus(tx, p.requestId, a.user.id)) === "completed";
      await notify(tx, withOwner(p, "provider"), { type: "project.completed", titleEn: "Project completed", titleAr: "اكتمل المشروع", bodyEn: `The buyer accepted the work on ${p.projectNo}. Please leave a review.`, bodyAr: `قبل المشتري العمل على ${p.projectNo}. يسعدنا تقييمك.`, link: `/provider/projects/${p.id}`, priority: "high" });
      await notify(tx, withOwner(p, "buyer"), { type: "review.request", titleEn: "Rate your provider", titleAr: "قيّم مزود الخدمة", bodyEn: `How did ${p.projectNo} go? Your review helps other buyers.`, bodyAr: `كيف كانت تجربتك مع ${p.projectNo}؟`, link: `/app/projects/${p.id}?tab=billing`, dedupeKey: `review-req:${p.id}` });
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


/* -------------------------------------------------------- support tickets */

export const supportRouter = router({
  create: actorProcedure.input(z.object({ subject: z.string().min(3).max(300), category: z.string().max(60).optional(), message: z.string().min(10).max(4000), requestId: z.string().max(26).optional(), priority: z.enum(["low", "normal", "high", "urgent"]).default("normal") })).mutation(async ({ ctx, input }) => {
    const a = ctx.actor;
    rateLimit(`support:${a.user.id}`, 20, 60_000);
    const d = db();
    return d.transaction(async (tx) => {
      // S1: a ticket may name only a request its author may see (its buyer side, or a provider it reaches)
      if (input.requestId) {
        const r = await first(tx.select().from(s.serviceRequests).where(eq(s.serviceRequests.id, input.requestId)));
        if (!r) throw notFound("Request");
        let mayLink = false;
        try { assertBuyerAccess(a, r, "quote.view"); mayLink = true; } catch { /* not the buyer side */ }
        if (!mayLink) mayLink = (await (await import("./requests")).providerRequestAccess(tx, a, r)).canSee;
        if (!mayLink) throw notFound("Request");
      }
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
