/** R5 (A4): disputes on a request or project (moved from deals.ts). */
import { groupShares } from "./groupRequests";
import { hasAcceptedDelivery, openRefundPath } from "./disputeSettlement";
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
import { assertTransition, canTransition, OPEN_QUOTE_STATES, QUOTE_SM, type QuoteStatus, type RequestStatus, CHANGE_ORDER_SM, CONTRACT_SM, DELIVERY_RECEIPT_SM, DISPUTE_SM, INVOICE_SM, MILESTONE_SM, PAYMENT_SM, PROJECT_SM, REFUND_SM, REQUEST_SM, TransitionError, type ChangeOrderStatus, type MilestoneStatus } from "../domain/statemachine";
import { moveAll, moveStatus, settleRequestStatus } from "./transitions";
import { filterContactInfo, sealedBidsOpen } from "../domain/privacy";
import { assertTenderAwardable } from "./tenderCore";
import { stagesFor } from "./projectStage";
import { projectFinance } from "./projectFinance";
import { approvalActions, findApprovalPolicy, openApproval } from "./requests";
import { assertBuyerAccess, standardTaxRate } from "./quotes";
import { addMonths, agreedWarrantyMonths, claimsOf, linkProofFiles, MAX_PROOF_FILES, proofFilesOf, warrantyOf } from "./warranty";
import type { OrgCapability } from "../domain/permissions";
import { dec, idIn, must, first, selectForUpdate, lock, canViewInvoices, restrictStages, type DealParties, partyAccess, loadRequest, loadProject, loadContract, partyIds, orgUserIds, DISPUTABLE_PROJECT, PROJECT_SIDE_CAP, projectParties, partySideOf, netPaid, invoiceTaxSplit } from "./dealsCore";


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
        // MWV-B5: a dispute that staff decided closes the matter; the same project is not disputed again
        // (later defects go through the warranty claim)
        const decided = await first(tx.select({ id: s.disputes.id }).from(s.disputes).where(and(eq(s.disputes.projectId, project.id), inArray(s.disputes.status, ["resolved_buyer", "resolved_provider", "resolved_split"]))));
        if (decided) throw badRequest("A dispute on this project was already decided by LabiBid staff; use a warranty claim or contact support");
        against = side === "buyer" ? project.providerUserId : project.buyerUserId;
        requestId = project.requestId;
        contractId = project.contractId;
      } else {
        const r = await loadRequest(tx, must(requestId, "Request"));
        const side = partyAccess(a, { buyerUserId: r.buyerUserId, buyerOrgId: r.buyerOrgId, providerUserId: -1 }, "buyer");
        const aw = await first(tx.select().from(s.awards).where(and(eq(s.awards.requestId, r.id), eq(s.awards.status, "active"))));
        if (!aw) throw badRequest("Only an awarded request can be disputed");
        // MWV-B2 (owner decision): no dispute before both parties signed; an unsigned award ends at the signing deadline
        const ac = await first(tx.select({ buyerSignedAt: s.contracts.buyerSignedAt, providerSignedAt: s.contracts.providerSignedAt }).from(s.contracts).where(eq(s.contracts.awardId, aw.id)));
        if (!ac || !ac.buyerSignedAt || !ac.providerSignedAt) throw badRequest("A dispute can be opened only after both parties signed the contract; before that, the award can be cancelled once the signing deadline passes");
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
        // WF-N6: a dispute holds its own part; the request follows only when that part is its only one and no line is open
        await settleRequestStatus(tx, project.requestId, a.user.id);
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
        // MWV-B5 (owner decision): decided for the buyer before any accepted delivery, the deal ends as cancelled and the
        // refund path opens; with a delivery accepted it stays completed
        const delivered = await hasAcceptedDelivery(tx, p.id);
        const projectStatus = input.outcome === "cancelled" ? "cancelled" : input.outcome === "resolved_buyer" ? (delivered ? "completed" : "cancelled") : "in_progress";
        if (p.status !== projectStatus) await moveStatus(tx, { sm: PROJECT_SM, table: s.projects, entityType: "project", id: p.id, from: p.status, to: projectStatus, by: "admin", actorUserId: a.user.id, requestId: p.requestId });
        const c = await loadContract(tx, p.contractId);
        const cTo = projectStatus === "cancelled" ? "cancelled" : projectStatus === "completed" ? "completed" : "active";
        if (c.status !== cTo) await moveStatus(tx, { sm: CONTRACT_SM, table: s.contracts, entityType: "contract", id: c.id, from: c.status, to: cTo, by: "admin", actorUserId: a.user.id, requestId: p.requestId });
        if (projectStatus === "cancelled") {
          await cancelStages(tx, c.id);
          if (input.outcome === "resolved_buyer") await openRefundPath(tx, p, { actorUserId: a.user.id, reference: x.disputeNo });
        }
        // WF-N6: the request from all its parts and lines, not from this one part's outcome
        await settleRequestStatus(tx, p.requestId, a.user.id);
      }
      await notify(tx, partyIds(x.openedByUserId, x.againstUserId), { type: "dispute.resolved", titleEn: "Dispute resolved", titleAr: "حُلّ النزاع", bodyEn: `${x.disputeNo}: ${input.resolution.slice(0, 160)}`, bodyAr: `${x.disputeNo}: ${input.resolution.slice(0, 160)}`, link: `/app/disputes/${x.id}`, priority: "high" });
      await audit(tx, { actorUserId: a.user.id, actorRole: actorLabel(a), action: "dispute.resolve", entityType: "dispute", entityId: x.id, reason: input.resolution.slice(0, 400), after: { outcome: input.outcome } });
      return { ok: true };
    });
  }),
});
