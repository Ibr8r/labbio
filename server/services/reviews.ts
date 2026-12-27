/** R5 (A4): reviews after a completed project (moved from deals.ts). */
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
import { assertTransition, canTransition, OPEN_QUOTE_STATES, QUOTE_SM, type QuoteStatus, type RequestStatus, CHANGE_ORDER_SM, CONTRACT_SM, DELIVERY_RECEIPT_SM, DISPUTE_SM, INVOICE_SM, MILESTONE_SM, PAYMENT_SM, PROJECT_SM, REFUND_SM, REQUEST_SM, TransitionError, type ChangeOrderStatus, type MilestoneStatus } from "../domain/statemachine";
import { followRequest, moveAll, moveStatus } from "./transitions";
import { filterContactInfo, sealedBidsOpen } from "../domain/privacy";
import { assertTenderAwardable } from "./tenderCore";
import { stagesFor } from "./projectStage";
import { projectFinance } from "./projectFinance";
import { approvalActions, findApprovalPolicy, openApproval } from "./requests";
import { assertBuyerAccess, standardTaxRate } from "./quotes";
import { addMonths, agreedWarrantyMonths, claimsOf, linkProofFiles, MAX_PROOF_FILES, proofFilesOf, warrantyOf } from "./warranty";
import type { OrgCapability } from "../domain/permissions";
import { dec, idIn, must, first, selectForUpdate, lock, canViewInvoices, restrictStages, type DealParties, partyAccess, loadRequest, loadProject, loadContract, partyIds, orgUserIds, DISPUTABLE_PROJECT, PROJECT_SIDE_CAP, projectParties, partySideOf, netPaid, invoiceTaxSplit } from "./dealsCore";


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
      // N1: a provider rates the buyer's conduct, not the service: the same criteria columns read by direction
      // (targetType "buyer": quality = clear requirements, commitment = paying and accepting on time, communication),
      // and "value for price" has no meaning there; the provider's service index (ratingSum) stays fed by buyers only
      if (side === "provider" && input.price != null) throw badRequest("Value for price applies only to a review of the provider");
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
      const byProvider = rv.targetType === "provider";
      await notify(tx, [rv.authorUserId], { type: "review.reply", titleEn: byProvider ? "The provider replied to your review" : "The buyer replied to your review", titleAr: byProvider ? "رد مزود الخدمة على تقييمك" : "رد المشتري على تقييمك", bodyEn: filt.slice(0, 160), bodyAr: filt.slice(0, 160), link: byProvider ? `/app/projects/${rv.projectId}` : `/provider/projects/${rv.projectId}` });
      await audit(tx, { actorUserId: a.user.id, actorRole: byProvider ? "provider" : "buyer", action: "review.reply", entityType: "review", entityId: rv.id });
      return { ok: true };
    });
  }),

  /** Public: published reviews for a provider (display name only, no contact info). */
  forProvider: actorProcedure.input(z.object({ providerUserId: z.number().int().positive() })).query(async ({ input }) => {
    const d = db();
    // N1: only reviews of the service; a review of the same person's conduct as a buyer is never mixed in
    const rows = await d.select().from(s.reviews).where(and(eq(s.reviews.targetUserId, input.providerUserId), eq(s.reviews.targetType, "provider"), eq(s.reviews.status, "published"))).orderBy(desc(s.reviews.createdAt)).limit(30);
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
