/**
 * Company tenders (procurement): settings, participation (prequalification / open / invitation), official
 * addenda, bid bonds (records only), evaluation committee with conflict-of-interest declarations, technical
 * scoring, two-envelope opening, ranking, cancellation and re-tendering.
 *
 * A tender is an ordinary company request plus one `tenders` row, so offers, award, contracts and the rest of
 * the request flow are reused as they are; this module adds the procurement rules around them.
 */
import { nextDocNo } from "../domain/docnum";
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import * as s from "../../drizzle/schema";
import { router } from "../_core/trpc";
import { actorLabel, actorProcedure, audit, badRequest, db, forbidden, newId, notFound, notify, orgMembership, rateLimit, requireOrgCap, type Actor, type DbOrTx } from "./core";
import { aliasLabel, containsIdentityLeak, filterContactInfo, sealedBidsOpen } from "../domain/privacy";
import { orgCan } from "../domain/permissions";
import { cancelRequestTx, providerRequestAccess, saveInto, type SaveRequestInput } from "./requests";
import { assertTenderCompany, assertTenderViewer, canManageTender, criteriaOf, stageOf, technicalResultsOf, tenderFor, tenderHidesPrice, type TenderRow } from "./tenderCore";
import {
  clampScore, criteriaValid, DEFAULT_PASS_SCORE, DEFAULT_PRICE_WEIGHT, DEFAULT_TECHNICAL_CRITERIA, eligibilityChecks, rankOffers, technicalScore, TENDER_PARTICIPATION, weightedTechnical,
  type TenderAnswers, type TenderRequirements,
} from "../../shared/tender";
import { isChoosableRequestType } from "../../shared/requestTypes";
import type { TenderReportInput } from "../pdf/tenderReport";

type RequestRow = typeof s.serviceRequests.$inferSelect;

const dec = z.string().regex(/^\d{1,14}(\.\d{1,4})?$/);
const docReq = z.object({ key: z.string().trim().min(1).max(40).regex(/^[a-z0-9_-]+$/i), labelAr: z.string().trim().min(2).max(120), labelEn: z.string().trim().min(2).max(120) });
const requirementsInput = z.object({
  minExperienceYears: z.number().int().min(0).max(80).nullable().optional(),
  minAnnualTurnover: dec.nullable().optional(),
  minProjectValue: dec.nullable().optional(),
  emirates: z.array(z.string().max(8)).max(10).default([]),
  certifications: z.array(z.string().trim().min(2).max(80)).max(15).default([]),
  documents: z.array(docReq).max(12).default([]),
  notes: z.string().trim().max(2000).nullable().optional(),
});
const criterionInput = z.object({ key: z.string().trim().min(1).max(40).regex(/^[a-z0-9_-]+$/i), labelAr: z.string().trim().min(2).max(120), labelEn: z.string().trim().min(2).max(120), weight: z.number().int().min(1).max(100) });

export const tenderConfigInput = z.object({
  requestId: z.string().max(26),
  participation: z.enum(TENDER_PARTICIPATION).default("prequal"),
  requirements: requirementsInput.default({ emirates: [], certifications: [], documents: [] }),
  prequalDeadline: z.coerce.date().nullable().optional(),
  twoEnvelope: z.boolean().default(false),
  technicalPassScore: z.number().int().min(0).max(100).default(DEFAULT_PASS_SCORE),
  technicalCriteria: z.array(criterionInput).min(1).max(12).default(DEFAULT_TECHNICAL_CRITERIA),
  priceWeight: z.number().int().min(0).max(100).default(DEFAULT_PRICE_WEIGHT),
  committeeEnabled: z.boolean().default(false),
  coiRequired: z.boolean().default(true),
  addendaEnabled: z.boolean().default(true),
  bidBondRequired: z.boolean().default(false),
  bidBondAmount: dec.nullable().optional(),
  bidBondValidityDays: z.number().int().min(1).max(730).nullable().optional(),
});

/* ------------------------------------------------------------------ helpers */

async function loadReq(d: DbOrTx, id: string) {
  const r = (await d.select().from(s.serviceRequests).where(eq(s.serviceRequests.id, id)).limit(1))[0];
  if (!r) throw notFound("Request");
  return r;
}

/** Company side: the actor belongs to the tender's company; `manage` needs quote.decide. */
function assertCompany(a: Actor, t: TenderRow, manage: boolean) {
  const m = orgMembership(a, t.orgId);
  if (!m) throw notFound("Tender");
  if (manage && !orgCan(m.role, "quote.decide")) throw forbidden(`Your role (${m.role}) cannot manage this tender`);
  return m;
}

async function loadTender(d: DbOrTx, requestId: string) {
  const t = await tenderFor(d, requestId);
  if (!t) throw notFound("Tender");
  return t;
}

/** Providers taking part (or invited): approved/submitted applicants, invited providers and those with an offer. */
async function participantIds(d: DbOrTx, t: TenderRow) {
  const [apps, inv, qs] = await Promise.all([
    d.select({ u: s.tenderApplications.providerUserId }).from(s.tenderApplications).where(and(eq(s.tenderApplications.tenderId, t.id), inArray(s.tenderApplications.status, ["submitted", "approved"]))),
    d.select({ u: s.requestInvitations.providerUserId }).from(s.requestInvitations).where(eq(s.requestInvitations.requestId, t.requestId)),
    d.select({ u: s.quotations.providerUserId }).from(s.quotations).where(and(eq(s.quotations.requestId, t.requestId), sql`${s.quotations.status} NOT IN ('withdrawn')`)),
  ]);
  return [...new Set([...apps, ...inv, ...qs].map((x) => x.u))];
}

async function companyManagers(d: DbOrTx, t: TenderRow) {
  const rows = await d.select({ u: s.organizationMembers.userId, role: s.organizationMembers.orgRole }).from(s.organizationMembers).where(and(eq(s.organizationMembers.orgId, t.orgId), eq(s.organizationMembers.status, "active")));
  return rows.filter((r) => r.u && orgCan(r.role, "quote.decide")).map((r) => r.u as number);
}

function cleanText(v: string, what: string) {
  const hit = filterContactInfo(v);
  if (hit.blocked) throw badRequest(`Remove contact details from the ${what}`);
  return v;
}

/** Applicant labels: «Applicant 1», «Applicant 2» in application order, never linked to offer aliases. */
function applicantLabel(i: number, locale: "ar" | "en" = "en") {
  return locale === "ar" ? `متقدّم ${i + 1}` : `Applicant ${i + 1}`;
}

async function committeeRow(d: DbOrTx, tenderId: string, userId: number) {
  return (await d.select().from(s.tenderCommittee).where(and(eq(s.tenderCommittee.tenderId, tenderId), eq(s.tenderCommittee.userId, userId))).limit(1))[0] ?? null;
}

/** May this company user score offers? Committee members (not observers) with no conflict; without a committee, managers who declared when declarations are required. */
async function assertEvaluator(d: DbOrTx, a: Actor, t: TenderRow) {
  assertCompany(a, t, false);
  const m = await committeeRow(d, t.id, a.user.id);
  if (t.committeeEnabled) {
    if (!m || m.role === "observer") throw forbidden("Only evaluation committee members can score offers");
  } else if (!canManageTender(a, t)) throw forbidden("Your role cannot evaluate this tender");
  if ((t.committeeEnabled || t.coiRequired) && (!m || m.coiStatus !== "none")) throw forbidden(m?.coiStatus === "conflict" ? "You declared a conflict of interest and cannot evaluate" : "Declare any conflict of interest first");
}

function tenderSummary(t: TenderRow, r: RequestRow) {
  return {
    id: t.id, requestId: t.requestId, participation: t.participation, requirements: (t.requirements as TenderRequirements | null) ?? {},
    prequalDeadline: t.prequalDeadline, twoEnvelope: t.twoEnvelope, technicalPassScore: t.technicalPassScore, technicalCriteria: criteriaOf(t), priceWeight: t.priceWeight,
    committeeEnabled: t.committeeEnabled, coiRequired: t.coiRequired, addendaEnabled: t.addendaEnabled, bidBondRequired: t.bidBondRequired, bidBondAmount: t.bidBondAmount, bidBondValidityDays: t.bidBondValidityDays,
    technicalClosedAt: t.technicalClosedAt, cancelledAt: t.cancelledAt, cancelReason: t.cancelReason, retenderOfRequestId: t.retenderOfRequestId,
    stage: stageOf(t, r), quotesDeadline: r.quotesDeadline, requestStatus: r.status, requestNo: r.requestNo, title: r.title, currency: r.currency,
  };
}

/* ------------------------------------------------------------------ evaluation board (shared by the board, reports and close) */

export async function evaluationBoard(d: DbOrTx, t: TenderRow, r: RequestRow, forUserId?: number) {
  const criteria = criteriaOf(t);
  const quotes = await d.select().from(s.quotations).where(and(eq(s.quotations.requestId, r.id), sql`${s.quotations.status} IN ('submitted','revised','shortlisted','accepted','rejected')`)).orderBy(asc(s.quotations.alias));
  const ids = quotes.map((q) => q.id);
  const [evals, bonds, members] = await Promise.all([
    ids.length ? d.select().from(s.tenderEvaluations).where(inArray(s.tenderEvaluations.quotationId, ids)) : Promise.resolve([] as Array<typeof s.tenderEvaluations.$inferSelect>),
    d.select().from(s.tenderBidBonds).where(eq(s.tenderBidBonds.tenderId, t.id)),
    d.select({ m: s.tenderCommittee, name: s.users.name }).from(s.tenderCommittee).leftJoin(s.users, eq(s.users.id, s.tenderCommittee.userId)).where(eq(s.tenderCommittee.tenderId, t.id)).orderBy(asc(s.tenderCommittee.createdAt)),
  ]);
  const open = sealedBidsOpen(r);
  const results = technicalResultsOf(t);
  const rows = quotes.map((q) => {
    const mine = evals.filter((e) => e.quotationId === q.id);
    const tech = technicalScore(criteria, mine.map((e) => e.scores as Record<string, number>));
    const hidePrice = !open || tenderHidesPrice(t, q.id);
    const bond = bonds.find((b) => b.providerUserId === q.providerUserId);
    const frozen = results[q.id];
    return {
      id: q.id, alias: q.alias, label: aliasLabel(q.alias, "en"), status: q.status, needsReconfirmation: q.needsReconfirmation, excluded: Boolean(q.excludedAt),
      timelineDays: q.timelineDays, warrantyMonths: q.warrantyMonths,
      total: hidePrice ? null : Number(q.grandTotal), currency: q.currency, priceSealed: hidePrice,
      technical: t.technicalClosedAt && frozen ? frozen.score : tech,
      passed: t.technicalClosedAt ? Boolean(frozen?.passed) : tech === null ? null : tech >= t.technicalPassScore,
      evaluations: mine.map((e) => ({ evaluatorUserId: e.evaluatorUserId, total: weightedTechnical(criteria, e.scores as Record<string, number>), scores: e.scores as Record<string, number>, comment: e.comment, updatedAt: e.updatedAt })),
      myScores: forUserId ? ((mine.find((e) => e.evaluatorUserId === forUserId)?.scores as Record<string, number> | undefined) ?? null) : null,
      myComment: forUserId ? mine.find((e) => e.evaluatorUserId === forUserId)?.comment ?? null : null,
      bond: bond ? { id: bond.id, status: bond.status, amount: bond.amount, currency: bond.currency, bankName: bond.bankName, guaranteeNo: bond.guaranteeNo, expiresAt: bond.expiresAt, attachmentId: bond.attachmentId, reviewNote: bond.reviewNote } : null,
    };
  });
  // price weight applies once prices are open; offers that failed the technical bar never rank
  const ranked = rankOffers(
    rows.map((o) => ({ ...o, eligible: !o.priceSealed && !o.excluded && o.passed !== false && ["submitted", "revised", "shortlisted", "accepted"].includes(o.status) })),
    t.twoEnvelope || rows.some((o) => o.technical !== null) ? t.priceWeight : 100,
  );
  return {
    criteria, passScore: t.technicalPassScore, priceWeight: t.priceWeight, offers: ranked,
    committee: members.map((x) => ({ userId: x.m.userId, name: x.name ?? `#${x.m.userId}`, role: x.m.role, coiStatus: x.m.coiStatus, coiNote: x.m.coiNote, coiDeclaredAt: x.m.coiDeclaredAt })),
  };
}

/* ------------------------------------------------------------------ router */

export const tenderRouter = router({
  /** Company: the tender settings of a request (null when the request is not a tender). */
  forRequest: actorProcedure.input(z.object({ requestId: z.string().max(26) })).query(async ({ ctx, input }) => {
    const a = ctx.actor;
    const d = db();
    const r = await loadReq(d, input.requestId);
    if (!r.buyerOrgId || !orgMembership(a, r.buyerOrgId)) {
      if (r.buyerUserId !== a.user.id) throw notFound("Request");
      return { tender: null, eligible: false, canManage: false };
    }
    const org = (await d.select({ type: s.organizations.type }).from(s.organizations).where(eq(s.organizations.id, r.buyerOrgId)).limit(1))[0];
    const t = await tenderFor(d, r.id);
    const me = t ? await committeeRow(d, t.id, a.user.id) : null;
    const canManage = Boolean(orgCan(orgMembership(a, r.buyerOrgId)!.role, "quote.decide"));
    if (!t) return { tender: null, eligible: org?.type === "buyer_company", canManage };
    const [apps, addenda, bonds] = await Promise.all([
      d.select({ status: s.tenderApplications.status, n: sql<number>`COUNT(*)` }).from(s.tenderApplications).where(eq(s.tenderApplications.tenderId, t.id)).groupBy(s.tenderApplications.status),
      d.select({ n: sql<number>`COUNT(*)` }).from(s.tenderAddenda).where(eq(s.tenderAddenda.tenderId, t.id)),
      d.select({ status: s.tenderBidBonds.status, n: sql<number>`COUNT(*)` }).from(s.tenderBidBonds).where(eq(s.tenderBidBonds.tenderId, t.id)).groupBy(s.tenderBidBonds.status),
    ]);
    const count = (rows: Array<{ status: string; n: number }>, st: string) => Number(rows.find((x) => x.status === st)?.n ?? 0);
    return {
      tender: tenderSummary(t, r), eligible: true, canManage,
      me: me ? { role: me.role, coiStatus: me.coiStatus } : null,
      counts: { applicationsPending: count(apps, "submitted"), applicationsApproved: count(apps, "approved"), addenda: Number(addenda[0]?.n ?? 0), bondsPending: count(bonds, "submitted") },
    };
  }),

  /** Company: list of the company's tenders with their stage. */
  mine: actorProcedure.input(z.object({ orgId: z.string().max(26) })).query(async ({ ctx, input }) => {
    const a = ctx.actor;
    if (!orgMembership(a, input.orgId)) throw notFound("Organization");
    const d = db();
    const rows = await d.select({ t: s.tenders, r: s.serviceRequests }).from(s.tenders).innerJoin(s.serviceRequests, eq(s.serviceRequests.id, s.tenders.requestId)).where(eq(s.tenders.orgId, input.orgId)).orderBy(desc(s.tenders.createdAt)).limit(200);
    const reqIds = rows.map((x) => x.r.id);
    const [quotes, apps] = await Promise.all([
      reqIds.length ? d.select({ id: s.quotations.requestId, n: sql<number>`COUNT(*)` }).from(s.quotations).where(and(inArray(s.quotations.requestId, reqIds), sql`${s.quotations.status} IN ('submitted','revised','shortlisted','accepted')`)).groupBy(s.quotations.requestId) : Promise.resolve([] as Array<{ id: string; n: number }>),
      reqIds.length ? d.select({ id: s.tenderApplications.requestId, n: sql<number>`COUNT(*)` }).from(s.tenderApplications).where(and(inArray(s.tenderApplications.requestId, reqIds), eq(s.tenderApplications.status, "submitted"))).groupBy(s.tenderApplications.requestId) : Promise.resolve([] as Array<{ id: string; n: number }>),
    ]);
    return rows.map(({ t, r }) => ({
      requestId: r.id, requestNo: r.requestNo, title: r.title, status: r.status, stage: stageOf(t, r), participation: t.participation, quotesDeadline: r.quotesDeadline, prequalDeadline: t.prequalDeadline,
      budget: r.budget, currency: r.currency, offers: Number(quotes.find((x) => x.id === r.id)?.n ?? 0), pendingApplications: Number(apps.find((x) => x.id === r.id)?.n ?? 0), twoEnvelope: t.twoEnvelope, retenderOfRequestId: t.retenderOfRequestId,
    }));
  }),

  /** Company: create or change the tender settings of a draft company request. */
  configure: actorProcedure.input(tenderConfigInput).mutation(async ({ ctx, input }) => {
    const a = ctx.actor;
    const d = db();
    return d.transaction(async (tx) => {
      const r = (await tx.select().from(s.serviceRequests).where(eq(s.serviceRequests.id, input.requestId)).for("update"))[0];
      if (!r) throw notFound("Request");
      if (!r.buyerOrgId) throw badRequest("Only company accounts can create tenders. Create the request from your company account");
      requireOrgCap(a, r.buyerOrgId, "request.publish");
      await assertTenderCompany(tx, r.buyerOrgId);
      if (r.status !== "draft") throw badRequest("Tender settings are fixed once the tender is submitted or published. Use an addendum to inform bidders of changes");
      if (r.sourcingProjectId) throw badRequest("A materials request for a project cannot be a tender");
      if (!criteriaValid(input.technicalCriteria)) throw badRequest("Each technical criterion needs a unique key, both labels and a weight");
      if (input.participation === "prequal" && input.prequalDeadline && input.prequalDeadline.getTime() >= r.quotesDeadline.getTime()) throw badRequest("The prequalification deadline must come before the offers deadline");
      if (input.bidBondRequired && !(Number(input.bidBondAmount ?? 0) > 0)) throw badRequest("Set the bid bond amount");
      if (input.requirements.notes) cleanText(input.requirements.notes, "requirements notes");
      const existing = await tenderFor(tx, r.id);
      const vals = {
        participation: input.participation, requirements: input.requirements as object, prequalDeadline: input.participation === "prequal" ? input.prequalDeadline ?? null : null,
        twoEnvelope: input.twoEnvelope, technicalPassScore: input.technicalPassScore, technicalCriteria: input.technicalCriteria as object, priceWeight: input.priceWeight,
        committeeEnabled: input.committeeEnabled, coiRequired: input.coiRequired, addendaEnabled: input.addendaEnabled,
        bidBondRequired: input.bidBondRequired, bidBondAmount: input.bidBondRequired ? input.bidBondAmount ?? null : null, bidBondValidityDays: input.bidBondRequired ? input.bidBondValidityDays ?? null : null,
      };
      let id = existing?.id;
      if (existing) await tx.update(s.tenders).set(vals).where(eq(s.tenders.id, existing.id));
      else {
        id = newId();
        await tx.insert(s.tenders).values({ id, tenderNo: await nextDocNo(tx, "LAB-TND"), requestId: r.id, orgId: r.buyerOrgId, createdByUserId: a.user.id, ...vals });
      }
      // a tender is always sealed; who sees it follows the participation method
      await tx.update(s.serviceRequests).set({ competitionMode: "sealed", visibility: input.participation === "invite" ? "invited" : "public" }).where(eq(s.serviceRequests.id, r.id));
      // the person who set it up chairs the committee (and declares like everyone else)
      if (!(await committeeRow(tx, id!, a.user.id))) await tx.insert(s.tenderCommittee).values({ id: newId(), tenderId: id!, userId: a.user.id, role: "chair", addedByUserId: a.user.id });
      await audit(tx, { actorUserId: a.user.id, actorRole: actorLabel(a), action: existing ? "tender.update" : "tender.create", entityType: "tender", entityId: id!, requestId: r.id, after: { ...vals, requirements: undefined, technicalCriteria: undefined } });
      return { id: id!, requestId: r.id };
    });
  }),

  /* ---------------------------------------------------- provider side */

  /** Provider: what the tender asks for and where I stand. */
  forProvider: actorProcedure.input(z.object({ requestId: z.string().max(26) })).query(async ({ ctx, input }) => {
    const a = ctx.actor;
    if (!a.provider) return null;
    const d = db();
    const r = await loadReq(d, input.requestId);
    const t = await tenderFor(d, r.id);
    if (!t) return null;
    const access = await providerRequestAccess(d, a, r);
    if (!access.canSee) return null;
    const [app, addenda, acks, bond, org] = await Promise.all([
      d.select().from(s.tenderApplications).where(and(eq(s.tenderApplications.tenderId, t.id), eq(s.tenderApplications.providerUserId, a.user.id))).limit(1),
      d.select().from(s.tenderAddenda).where(eq(s.tenderAddenda.tenderId, t.id)).orderBy(asc(s.tenderAddenda.seq)),
      d.select({ id: s.tenderAddendumAcks.addendumId, at: s.tenderAddendumAcks.ackedAt }).from(s.tenderAddendumAcks).where(and(eq(s.tenderAddendumAcks.tenderId, t.id), eq(s.tenderAddendumAcks.providerUserId, a.user.id))),
      d.select().from(s.tenderBidBonds).where(and(eq(s.tenderBidBonds.tenderId, t.id), eq(s.tenderBidBonds.providerUserId, a.user.id))).limit(1),
      d.select({ v: s.organizations.verificationStatus }).from(s.organizations).where(eq(s.organizations.id, t.orgId)).limit(1),
    ]);
    const my = app[0] ?? null;
    const ackMap = new Map(acks.map((x) => [x.id, x.at]));
    const stage = stageOf(t, r);
    const now = Date.now();
    const appWindowOpen = r.status === "published" && !t.cancelledAt && (t.participation === "prequal" ? Boolean(t.prequalDeadline && t.prequalDeadline.getTime() > now) : r.quotesDeadline.getTime() > now);
    const blockers: string[] = [];
    if (!my || my.status !== "approved") blockers.push(t.participation === "prequal" ? "prequal" : "declaration");
    if (addenda.some((x) => !ackMap.has(x.id))) blockers.push("addenda");
    if (t.bidBondRequired && (!bond[0] || ["rejected", "released"].includes(bond[0].status))) blockers.push("bond");
    const requirements = (t.requirements as TenderRequirements | null) ?? {};
    return {
      participation: t.participation, stage, requirements, prequalDeadline: t.prequalDeadline, quotesDeadline: r.quotesDeadline, twoEnvelope: t.twoEnvelope,
      technicalCriteria: criteriaOf(t), priceWeight: t.priceWeight, technicalPassScore: t.technicalPassScore,
      bidBondRequired: t.bidBondRequired, bidBondAmount: t.bidBondAmount, bidBondValidityDays: t.bidBondValidityDays, currency: r.currency,
      companyVerified: org[0]?.v === "verified", cancelled: Boolean(t.cancelledAt), cancelReason: t.cancelReason,
      application: my ? { id: my.id, status: my.status, answers: my.answers as TenderAnswers, documents: (my.documents as Array<{ key: string; attachmentId: string }>) ?? [], coiConflict: my.coiConflict, coiNote: my.coiNote, decisionNote: my.decisionNote, decidedAt: my.decidedAt, checks: eligibilityChecks(requirements, my.answers as TenderAnswers, (my.documents as Array<{ key: string; attachmentId: string }>) ?? []) } : null,
      appWindowOpen: appWindowOpen && !access.previewOnly, previewOnly: access.previewOnly,
      addenda: addenda.map((x) => ({ id: x.id, seq: x.seq, title: x.title, body: x.body, newDeadline: x.newDeadline, createdAt: x.createdAt, ackedAt: ackMap.get(x.id) ?? null })),
      bond: bond[0] ? { status: bond[0].status, amount: bond[0].amount, bankName: bond[0].bankName, guaranteeNo: bond[0].guaranteeNo, expiresAt: bond[0].expiresAt, attachmentId: bond[0].attachmentId, reviewNote: bond[0].reviewNote } : null,
      canQuote: blockers.length === 0 && (stage === "bidding" || stage === "prequal"), blockers,
    };
  }),

  /** Provider: apply for prequalification, or confirm eligibility in an open / invitation tender. */
  applyFor: actorProcedure.input(z.object({
    requestId: z.string().max(26),
    answers: z.object({
      experienceYears: z.number().int().min(0).max(80).nullable().optional(), annualTurnover: dec.nullable().optional(), largestProjectValue: dec.nullable().optional(),
      emirates: z.array(z.string().max(8)).max(10).default([]), certifications: z.array(z.string().trim().min(2).max(80)).max(20).default([]), notes: z.string().trim().max(2000).nullable().optional(),
    }),
    documents: z.array(z.object({ key: z.string().max(40), attachmentId: z.string().max(26) })).max(20).default([]),
    coiConflict: z.boolean(),
    coiNote: z.string().trim().max(1000).optional(),
    confirmAccuracy: z.literal(true),
  })).mutation(async ({ ctx, input }) => {
    const a = ctx.actor;
    rateLimit(`tender-apply:${a.user.id}`, 20, 3600_000);
    const p = a.provider;
    if (!p) throw forbidden("Create a provider profile first");
    if (p.status !== "active" || p.verificationStatus !== "verified") throw forbidden("Your account must be verified before you can take part in tenders");
    const d = db();
    return d.transaction(async (tx) => {
      const r = (await tx.select().from(s.serviceRequests).where(eq(s.serviceRequests.id, input.requestId)).for("update"))[0];
      if (!r) throw notFound("Request");
      const t = await loadTender(tx, r.id);
      const access = await providerRequestAccess(tx, a, r);
      if (!access.canSee || access.previewOnly) throw notFound("Request");
      if (r.status !== "published" || t.cancelledAt) throw badRequest("This tender is not open");
      const now = Date.now();
      if (t.participation === "prequal") {
        if (!t.prequalDeadline || t.prequalDeadline.getTime() <= now) throw badRequest("The prequalification deadline has passed");
      } else if (r.quotesDeadline.getTime() <= now) throw badRequest("The offers deadline has passed");
      for (const txt of [input.answers.notes, input.coiNote, ...input.answers.certifications]) {
        if (!txt) continue;
        if (filterContactInfo(txt).blocked) throw badRequest("Remove contact details from your answers");
      }
      if (input.answers.notes && containsIdentityLeak(input.answers.notes, { displayName: p.displayName, legalName: p.legalName })) throw badRequest("Remove your business name from the notes; your documents identify you to the company");
      if (input.coiConflict && !(input.coiNote && input.coiNote.length >= 5)) throw badRequest("Describe the conflict of interest");
      // documents: files this provider uploaded to this tender
      const attIds = [...new Set(input.documents.map((x) => x.attachmentId))];
      if (attIds.length) {
        const atts = await tx.select().from(s.attachments).where(inArray(s.attachments.id, attIds));
        if (atts.length !== attIds.length || atts.some((x) => x.ownerUserId !== a.user.id || x.requestId !== r.id || x.visibility !== "buyer_only")) throw badRequest("Upload the documents to this tender first");
      }
      const requirements = (t.requirements as TenderRequirements | null) ?? {};
      const checks = eligibilityChecks(requirements, input.answers, input.documents);
      const allOk = checks.every((c) => c.ok);
      const existing = (await tx.select().from(s.tenderApplications).where(and(eq(s.tenderApplications.tenderId, t.id), eq(s.tenderApplications.providerUserId, a.user.id))).limit(1))[0];
      if (existing && existing.providerProfileId !== p.id) throw badRequest("You already have an offer on this request from your other account. One offer per person per request: continue it from that account.");
      if (existing?.status === "approved" && t.participation === "prequal") throw badRequest("You are already prequalified for this tender");
      // open and invitation tenders: a declaration that meets every requirement is accepted at once; otherwise the company reviews it
      const auto = t.participation !== "prequal" && allOk && !input.coiConflict;
      const status = auto ? "approved" as const : "submitted" as const;
      const vals = { answers: input.answers as object, documents: input.documents as object, coiConflict: input.coiConflict, coiNote: input.coiNote ?? null, status, autoApproved: auto, decidedAt: auto ? new Date() : null, decidedByUserId: null, decisionNote: null };
      let id = existing?.id;
      if (existing) await tx.update(s.tenderApplications).set(vals).where(eq(s.tenderApplications.id, existing.id));
      else {
        id = newId();
        await tx.insert(s.tenderApplications).values({ id, tenderId: t.id, requestId: r.id, providerUserId: a.user.id, providerProfileId: p.id, ...vals });
      }
      if (!auto) {
        await notify(tx, await companyManagers(tx, t), { type: "tender.application", titleAr: "طلب تأهيل جديد على مناقصة", titleEn: "New tender application", bodyAr: `${r.requestNo} · ${r.title.slice(0, 80)}`, bodyEn: `${r.requestNo} · ${r.title.slice(0, 80)}`, link: `/app/requests/${r.id}?tab=tender`, dedupeKey: `tender-app:${id}:${existing ? Date.now() : 0}` });
      }
      await audit(tx, { actorUserId: a.user.id, actorRole: "provider", action: existing ? "tender.application.update" : "tender.application.submit", entityType: "tender_application", entityId: id!, requestId: r.id, after: { status, checks: checks.map((c) => ({ key: c.key, ok: c.ok })), coiConflict: input.coiConflict } });
      return { id: id!, status, checks };
    });
  }),

  /** Provider: withdraw a pending (or approved, before bidding) application. */
  withdrawApplication: actorProcedure.input(z.object({ requestId: z.string().max(26) })).mutation(async ({ ctx, input }) => {
    const a = ctx.actor;
    const d = db();
    const t = await loadTender(d, input.requestId);
    const app = (await d.select().from(s.tenderApplications).where(and(eq(s.tenderApplications.tenderId, t.id), eq(s.tenderApplications.providerUserId, a.user.id))).limit(1))[0];
    if (!app || !["submitted", "approved"].includes(app.status)) throw badRequest("No active application");
    const q = (await d.select({ st: s.quotations.status }).from(s.quotations).where(and(eq(s.quotations.requestId, t.requestId), eq(s.quotations.providerUserId, a.user.id))).limit(1))[0];
    if (q && q.st !== "draft" && q.st !== "withdrawn") throw badRequest("Withdraw your offer first");
    await d.update(s.tenderApplications).set({ status: "withdrawn" }).where(eq(s.tenderApplications.id, app.id));
    await audit(d, { actorUserId: a.user.id, actorRole: "provider", action: "tender.application.withdraw", entityType: "tender_application", entityId: app.id, requestId: t.requestId });
    return { ok: true };
  }),

  /** Provider: acknowledge an addendum. */
  ackAddendum: actorProcedure.input(z.object({ addendumId: z.string().max(26) })).mutation(async ({ ctx, input }) => {
    const a = ctx.actor;
    if (!a.provider) throw forbidden("Create a provider profile first");
    const d = db();
    const ad = (await d.select().from(s.tenderAddenda).where(eq(s.tenderAddenda.id, input.addendumId)).limit(1))[0];
    if (!ad) throw notFound("Addendum");
    const r = await loadReq(d, ad.requestId);
    const access = await providerRequestAccess(d, a, r);
    if (!access.canSee || access.previewOnly) throw notFound("Addendum");
    await d.execute(sql`INSERT IGNORE INTO tender_addendum_acks (id, addendumId, tenderId, providerUserId, ackedAt) VALUES (${newId()}, ${ad.id}, ${ad.tenderId}, ${a.user.id}, NOW())`);
    await audit(d, { actorUserId: a.user.id, actorRole: "provider", action: "tender.addendum.ack", entityType: "tender_addendum", entityId: ad.id, requestId: r.id });
    return { ok: true };
  }),

  /** Provider: record the bid bond (bank guarantee). The platform keeps the record only; no money is involved. */
  submitBond: actorProcedure.input(z.object({
    requestId: z.string().max(26), amount: dec, bankName: z.string().trim().min(2).max(200), guaranteeNo: z.string().trim().min(2).max(100), expiresAt: z.coerce.date(), attachmentId: z.string().max(26).optional(),
  })).mutation(async ({ ctx, input }) => {
    const a = ctx.actor;
    if (!a.provider) throw forbidden("Create a provider profile first");
    const d = db();
    return d.transaction(async (tx) => {
      const r = await loadReq(tx, input.requestId);
      const t = await loadTender(tx, r.id);
      if (!t.bidBondRequired) throw badRequest("This tender does not require a bid bond");
      if (r.status !== "published" || r.quotesDeadline.getTime() <= Date.now() || t.cancelledAt) throw badRequest("The tender is closed for bids");
      const app = (await tx.select().from(s.tenderApplications).where(and(eq(s.tenderApplications.tenderId, t.id), eq(s.tenderApplications.providerUserId, a.user.id))).limit(1))[0];
      if (!app || app.status !== "approved") throw forbidden("You must be qualified for this tender first");
      if (Number(input.amount) < Number(t.bidBondAmount ?? 0)) throw badRequest("The guarantee is below the required bid bond amount");
      const minExpiry = r.quotesDeadline.getTime() + (t.bidBondValidityDays ?? 0) * 86400_000;
      if (input.expiresAt.getTime() < minExpiry) throw badRequest("The guarantee must stay valid for the required period after the offers deadline");
      if (filterContactInfo(`${input.bankName} ${input.guaranteeNo}`).blocked) throw badRequest("Remove contact details");
      if (input.attachmentId) {
        const att = (await tx.select().from(s.attachments).where(eq(s.attachments.id, input.attachmentId)).limit(1))[0];
        if (!att || att.ownerUserId !== a.user.id || att.requestId !== r.id || att.visibility !== "buyer_only") throw badRequest("Upload the guarantee copy to this tender first");
      }
      const ex = (await tx.select().from(s.tenderBidBonds).where(and(eq(s.tenderBidBonds.tenderId, t.id), eq(s.tenderBidBonds.providerUserId, a.user.id))).limit(1))[0];
      if (ex?.status === "accepted") throw badRequest("Your bid bond was already accepted");
      const vals = { amount: input.amount, currency: r.currency, bankName: input.bankName, guaranteeNo: input.guaranteeNo, expiresAt: input.expiresAt, attachmentId: input.attachmentId ?? null, status: "submitted" as const, reviewNote: null, reviewedAt: null, reviewedByUserId: null };
      if (ex) await tx.update(s.tenderBidBonds).set(vals).where(eq(s.tenderBidBonds.id, ex.id));
      else await tx.insert(s.tenderBidBonds).values({ id: newId(), tenderId: t.id, providerUserId: a.user.id, ...vals });
      await audit(tx, { actorUserId: a.user.id, actorRole: "provider", action: "tender.bond.submit", entityType: "tender", entityId: t.id, requestId: r.id, after: { amount: input.amount, expiresAt: input.expiresAt } });
      return { ok: true };
    });
  }),

  /* ---------------------------------------------------- company side */

  /** Company: applications with automatic requirement checks. Applicants are numbered, not named; their documents identify them. */
  applications: actorProcedure.input(z.object({ requestId: z.string().max(26) })).query(async ({ ctx, input }) => {
    const a = ctx.actor;
    const d = db();
    const t = await loadTender(d, input.requestId);
    assertCompany(a, t, false);
    const rows = await d.select({ app: s.tenderApplications, p: s.providerProfiles }).from(s.tenderApplications).innerJoin(s.providerProfiles, eq(s.providerProfiles.id, s.tenderApplications.providerProfileId)).where(eq(s.tenderApplications.tenderId, t.id)).orderBy(asc(s.tenderApplications.createdAt));
    const requirements = (t.requirements as TenderRequirements | null) ?? {};
    const attIds = rows.flatMap((x) => ((x.app.documents as Array<{ attachmentId: string }>) ?? []).map((y) => y.attachmentId));
    const atts = attIds.length ? await d.select({ id: s.attachments.id, displayName: s.attachments.displayName, mime: s.attachments.mime, size: s.attachments.size }).from(s.attachments).where(inArray(s.attachments.id, attIds)) : [];
    return rows.map(({ app, p }, i) => {
      const docs = (app.documents as Array<{ key: string; attachmentId: string }>) ?? [];
      return {
        id: app.id, label: applicantLabel(i, "en"), labelAr: applicantLabel(i, "ar"), status: app.status, autoApproved: app.autoApproved, answers: app.answers as TenderAnswers,
        documents: docs.map((x) => ({ key: x.key, attachment: atts.find((y) => y.id === x.attachmentId) ?? null })),
        coiConflict: app.coiConflict, coiNote: app.coiNote, decisionNote: app.decisionNote, decidedAt: app.decidedAt, submittedAt: app.updatedAt,
        checks: eligibilityChecks(requirements, app.answers as TenderAnswers, docs),
        profile: { verification: p.verificationStatus, experienceYears: p.experienceYears, rating: p.reviewCount ? Math.round((p.ratingSum / p.reviewCount) * 10) / 10 : null, reviewCount: p.reviewCount, completedCount: p.completedCount },
      };
    });
  }),

  /** Company: approve or reject an application (prequalification decision). */
  decideApplication: actorProcedure.input(z.object({ applicationId: z.string().max(26), decision: z.enum(["approved", "rejected"]), note: z.string().trim().max(1000).optional() })).mutation(async ({ ctx, input }) => {
    const a = ctx.actor;
    const d = db();
    return d.transaction(async (tx) => {
      const app = (await tx.select().from(s.tenderApplications).where(eq(s.tenderApplications.id, input.applicationId)).for("update"))[0];
      if (!app) throw notFound("Application");
      const t = await loadTender(tx, app.requestId);
      assertCompany(a, t, true);
      const r = await loadReq(tx, t.requestId);
      if (r.status !== "published" || r.quotesDeadline.getTime() <= Date.now() || t.cancelledAt) throw badRequest("Applications can be decided only while the tender is open");
      if (app.status === "withdrawn") throw badRequest("The applicant withdrew");
      if (input.decision === "rejected" && !(input.note && input.note.length >= 3)) throw badRequest("Give the reason for rejecting the application");
      if (input.note) cleanText(input.note, "note");
      if (input.decision === "rejected") {
        const q = (await tx.select({ st: s.quotations.status }).from(s.quotations).where(and(eq(s.quotations.requestId, r.id), eq(s.quotations.providerUserId, app.providerUserId))).limit(1))[0];
        if (q && ["submitted", "revised", "shortlisted"].includes(q.st)) throw badRequest("This applicant already submitted an offer; it cannot be disqualified now. Evaluate the offer instead");
      }
      await tx.update(s.tenderApplications).set({ status: input.decision, decidedByUserId: a.user.id, decidedAt: new Date(), decisionNote: input.note ?? null, autoApproved: false }).where(eq(s.tenderApplications.id, app.id));
      const ok = input.decision === "approved";
      await notify(tx, [app.providerUserId], {
        type: ok ? "tender.prequal.approved" : "tender.prequal.rejected",
        titleAr: ok ? "تأهّلت للمناقصة" : "لم يُقبل طلب التأهيل", titleEn: ok ? "You are qualified for the tender" : "Your tender application was not accepted",
        bodyAr: `${r.requestNo}${input.note ? ` · ${input.note.slice(0, 160)}` : ""}`, bodyEn: `${r.requestNo}${input.note ? ` · ${input.note.slice(0, 160)}` : ""}`,
        link: `/provider/opportunities/${r.id}`, priority: "high", dedupeKey: `tender-decision:${app.id}:${input.decision}:${Date.now()}`,
      });
      await audit(tx, { actorUserId: a.user.id, actorRole: actorLabel(a), action: `tender.application.${input.decision}`, entityType: "tender_application", entityId: app.id, requestId: r.id, reason: input.note });
      return { ok: true };
    });
  }),

  /** Both sides: addenda of a tender. */
  addenda: actorProcedure.input(z.object({ requestId: z.string().max(26) })).query(async ({ ctx, input }) => {
    const a = ctx.actor;
    const d = db();
    const r = await loadReq(d, input.requestId);
    const t = await loadTender(d, r.id);
    if (!orgMembership(a, t.orgId)) {
      const access = await providerRequestAccess(d, a, r);
      if (!access.canSee) throw notFound("Tender");
    }
    const rows = await d.select().from(s.tenderAddenda).where(eq(s.tenderAddenda.tenderId, t.id)).orderBy(asc(s.tenderAddenda.seq));
    const isCompany = Boolean(orgMembership(a, t.orgId));
    const acks = isCompany && rows.length ? await d.select({ id: s.tenderAddendumAcks.addendumId, n: sql<number>`COUNT(*)` }).from(s.tenderAddendumAcks).where(eq(s.tenderAddendumAcks.tenderId, t.id)).groupBy(s.tenderAddendumAcks.addendumId) : [];
    const participants = isCompany ? (await participantIds(d, t)).length : 0;
    return rows.map((x) => ({ id: x.id, seq: x.seq, title: x.title, body: x.body, previousDeadline: x.previousDeadline, newDeadline: x.newDeadline, createdAt: x.createdAt, acks: isCompany ? Number(acks.find((y) => y.id === x.id)?.n ?? 0) : undefined, participants: isCompany ? participants : undefined }));
  }),

  /** Company: issue an official addendum; may extend the offers deadline. Offers already in must be re-confirmed. */
  issueAddendum: actorProcedure.input(z.object({ requestId: z.string().max(26), title: z.string().trim().min(3).max(300), body: z.string().trim().min(10).max(8000), newDeadline: z.coerce.date().optional() })).mutation(async ({ ctx, input }) => {
    const a = ctx.actor;
    rateLimit(`tender-addendum:${a.user.id}`, 20, 3600_000);
    const d = db();
    return d.transaction(async (tx) => {
      const r = (await tx.select().from(s.serviceRequests).where(eq(s.serviceRequests.id, input.requestId)).for("update"))[0];
      if (!r) throw notFound("Request");
      const t = await loadTender(tx, r.id);
      assertCompany(a, t, true);
      if (!t.addendaEnabled) throw badRequest("Addenda are not enabled for this tender");
      if (r.status !== "published" || r.quotesDeadline.getTime() <= Date.now() || t.cancelledAt) throw badRequest("Addenda can be issued only before the offers deadline");
      cleanText(input.title, "title");
      cleanText(input.body, "addendum");
      if (input.newDeadline && input.newDeadline.getTime() <= r.quotesDeadline.getTime()) throw badRequest("An addendum can only extend the offers deadline");
      const seq = Number((await tx.select({ n: sql<number>`COALESCE(MAX(seq),0)` }).from(s.tenderAddenda).where(eq(s.tenderAddenda.tenderId, t.id)))[0]?.n ?? 0) + 1;
      const id = newId();
      await tx.insert(s.tenderAddenda).values({ id, tenderId: t.id, requestId: r.id, seq, title: input.title, body: input.body, previousDeadline: input.newDeadline ? r.quotesDeadline : null, newDeadline: input.newDeadline ?? null, issuedByUserId: a.user.id });
      if (input.newDeadline) await tx.update(s.serviceRequests).set({ quotesDeadline: input.newDeadline }).where(eq(s.serviceRequests.id, r.id));
      // offers already in were priced without this addendum: they must be confirmed again
      await tx.update(s.quotations).set({ needsReconfirmation: true }).where(and(eq(s.quotations.requestId, r.id), sql`${s.quotations.status} IN ('submitted','revised','shortlisted')`));
      await notify(tx, await participantIds(tx, t), { type: "tender.addendum", titleAr: `ملحق رقم ${seq} للمناقصة`, titleEn: `Tender addendum no. ${seq}`, bodyAr: `${r.requestNo} · ${input.title.slice(0, 120)}`, bodyEn: `${r.requestNo} · ${input.title.slice(0, 120)}`, link: `/provider/opportunities/${r.id}`, priority: "high", dedupeKey: `tender-addendum:${id}` });
      await audit(tx, { actorUserId: a.user.id, actorRole: actorLabel(a), action: "tender.addendum.issue", entityType: "tender_addendum", entityId: id, requestId: r.id, after: { seq, title: input.title, newDeadline: input.newDeadline ?? null } });
      return { id, seq };
    });
  }),

  /** Company: review a bid bond record. */
  reviewBond: actorProcedure.input(z.object({ requestId: z.string().max(26), quotationId: z.string().max(26), decision: z.enum(["accepted", "rejected", "released"]), note: z.string().trim().max(600).optional() })).mutation(async ({ ctx, input }) => {
    const a = ctx.actor;
    const d = db();
    return d.transaction(async (tx) => {
      const r = await loadReq(tx, input.requestId);
      const t = await loadTender(tx, r.id);
      assertCompany(a, t, true);
      await assertTenderViewer(tx, a, r);
      const q = (await tx.select().from(s.quotations).where(and(eq(s.quotations.id, input.quotationId), eq(s.quotations.requestId, r.id))).limit(1))[0];
      if (!q) throw notFound("Quotation");
      const bond = (await tx.select().from(s.tenderBidBonds).where(and(eq(s.tenderBidBonds.tenderId, t.id), eq(s.tenderBidBonds.providerUserId, q.providerUserId))).limit(1))[0];
      if (!bond) throw notFound("Bid bond");
      if (input.decision === "rejected" && !(input.note && input.note.length >= 3)) throw badRequest("Give the reason");
      await tx.update(s.tenderBidBonds).set({ status: input.decision, reviewNote: input.note ?? null, reviewedAt: new Date(), reviewedByUserId: a.user.id }).where(eq(s.tenderBidBonds.id, bond.id));
      await notify(tx, [q.providerUserId], {
        type: `tender.bond.${input.decision}`,
        titleAr: input.decision === "accepted" ? "قُبل ضمان العطاء" : input.decision === "rejected" ? "رُفض ضمان العطاء" : "أُفرج عن ضمان العطاء",
        titleEn: input.decision === "accepted" ? "Bid bond accepted" : input.decision === "rejected" ? "Bid bond rejected" : "Bid bond released",
        bodyAr: `${r.requestNo}${input.note ? ` · ${input.note}` : ""}`, bodyEn: `${r.requestNo}${input.note ? ` · ${input.note}` : ""}`, link: `/provider/opportunities/${r.id}`, dedupeKey: `tender-bond:${bond.id}:${input.decision}:${Date.now()}`,
      });
      await audit(tx, { actorUserId: a.user.id, actorRole: actorLabel(a), action: `tender.bond.${input.decision}`, entityType: "tender", entityId: t.id, requestId: r.id, reason: input.note });
      return { ok: true };
    });
  }),

  /** Company: committee members and observers. */
  setMember: actorProcedure.input(z.object({ requestId: z.string().max(26), userId: z.number().int(), role: z.enum(["chair", "member", "observer"]).nullable() })).mutation(async ({ ctx, input }) => {
    const a = ctx.actor;
    const d = db();
    return d.transaction(async (tx) => {
      const r = await loadReq(tx, input.requestId);
      const t = await loadTender(tx, r.id);
      assertCompany(a, t, true);
      if (t.technicalClosedAt || ["awarded", "partially_awarded", "completed", "cancelled"].includes(r.status)) throw badRequest("The committee is fixed once the evaluation is closed");
      const mem = (await tx.select().from(s.organizationMembers).where(and(eq(s.organizationMembers.orgId, t.orgId), eq(s.organizationMembers.userId, input.userId), eq(s.organizationMembers.status, "active"))).limit(1))[0];
      if (!mem) throw badRequest("Only members of the company can sit on the committee");
      const ex = await committeeRow(tx, t.id, input.userId);
      if (input.role === null) {
        if (!ex) return { ok: true };
        const scored = (await tx.select({ id: s.tenderEvaluations.id }).from(s.tenderEvaluations).where(and(eq(s.tenderEvaluations.tenderId, t.id), eq(s.tenderEvaluations.evaluatorUserId, input.userId))).limit(1)).length;
        if (scored) throw badRequest("This member has already scored offers and stays on the record");
        const chairs = (await tx.select({ id: s.tenderCommittee.id }).from(s.tenderCommittee).where(and(eq(s.tenderCommittee.tenderId, t.id), eq(s.tenderCommittee.role, "chair")))).length;
        if (ex.role === "chair" && chairs <= 1) throw badRequest("The committee needs a chair");
        await tx.delete(s.tenderCommittee).where(eq(s.tenderCommittee.id, ex.id));
      } else if (ex) await tx.update(s.tenderCommittee).set({ role: input.role }).where(eq(s.tenderCommittee.id, ex.id));
      else {
        await tx.insert(s.tenderCommittee).values({ id: newId(), tenderId: t.id, userId: input.userId, role: input.role, addedByUserId: a.user.id });
        await notify(tx, [input.userId], { type: "tender.committee", titleAr: "أُضفت إلى لجنة تقييم مناقصة", titleEn: "You were added to a tender evaluation committee", bodyAr: `${r.requestNo} · ${r.title.slice(0, 80)}`, bodyEn: `${r.requestNo} · ${r.title.slice(0, 80)}`, link: `/app/requests/${r.id}?tab=tender`, dedupeKey: `tender-committee:${t.id}:${input.userId}` });
      }
      await audit(tx, { actorUserId: a.user.id, actorRole: actorLabel(a), action: "tender.committee.set", entityType: "tender", entityId: t.id, requestId: r.id, after: { userId: input.userId, role: input.role } });
      return { ok: true };
    });
  }),

  /** Company members who could sit on the committee. */
  memberOptions: actorProcedure.input(z.object({ requestId: z.string().max(26) })).query(async ({ ctx, input }) => {
    const a = ctx.actor;
    const d = db();
    const t = await loadTender(d, input.requestId);
    assertCompany(a, t, false);
    const rows = await d.select({ u: s.organizationMembers.userId, role: s.organizationMembers.orgRole, name: s.users.name }).from(s.organizationMembers).leftJoin(s.users, eq(s.users.id, s.organizationMembers.userId)).where(and(eq(s.organizationMembers.orgId, t.orgId), eq(s.organizationMembers.status, "active")));
    return rows.filter((x) => x.u).map((x) => ({ userId: x.u as number, orgRole: x.role, name: x.name ?? `#${x.u}` }));
  }),

  /** Company member: declare conflicts of interest (committee members; anyone who will view offers when declarations are required). */
  declareCoi: actorProcedure.input(z.object({ requestId: z.string().max(26), conflict: z.boolean(), note: z.string().trim().max(1000).optional(), confirm: z.literal(true) })).mutation(async ({ ctx, input }) => {
    const a = ctx.actor;
    const d = db();
    return d.transaction(async (tx) => {
      const r = await loadReq(tx, input.requestId);
      const t = await loadTender(tx, r.id);
      const m = assertCompany(a, t, false);
      if (input.conflict && !(input.note && input.note.length >= 5)) throw badRequest("Describe the conflict");
      let row = await committeeRow(tx, t.id, a.user.id);
      if (!row) {
        if (t.committeeEnabled) throw forbidden("Only committee members take part in this evaluation");
        if (!orgCan(m.role, "quote.view")) throw forbidden("Your role cannot view offers");
        await tx.insert(s.tenderCommittee).values({ id: newId(), tenderId: t.id, userId: a.user.id, role: orgCan(m.role, "quote.decide") ? "member" : "observer", addedByUserId: a.user.id });
        row = await committeeRow(tx, t.id, a.user.id);
      }
      if (row!.coiStatus !== "pending") throw badRequest("You already declared for this tender");
      await tx.update(s.tenderCommittee).set({ coiStatus: input.conflict ? "conflict" : "none", coiNote: input.note ?? null, coiDeclaredAt: new Date() }).where(eq(s.tenderCommittee.id, row!.id));
      if (input.conflict) {
        await notify(tx, await companyManagers(tx, t), { type: "tender.coi.conflict", titleAr: "إفصاح عن تعارض مصالح في مناقصة", titleEn: "Conflict of interest declared on a tender", bodyAr: r.requestNo, bodyEn: r.requestNo, link: `/app/requests/${r.id}?tab=tender`, priority: "high", dedupeKey: `tender-coi:${row!.id}` });
      }
      await audit(tx, { actorUserId: a.user.id, actorRole: actorLabel(a), action: input.conflict ? "tender.coi.conflict" : "tender.coi.none", entityType: "tender", entityId: t.id, requestId: r.id, reason: input.note });
      return { ok: true };
    });
  }),

  /** Company (committee): the evaluation board with technical scores, prices once open, and the automatic ranking. */
  board: actorProcedure.input(z.object({ requestId: z.string().max(26) })).query(async ({ ctx, input }) => {
    const a = ctx.actor;
    const d = db();
    const r = await loadReq(d, input.requestId);
    const t = await loadTender(d, r.id);
    assertCompany(a, t, false);
    await assertTenderViewer(d, a, r);
    if (!sealedBidsOpen(r)) return { open: false as const, stage: stageOf(t, r), count: (await d.select({ n: sql<number>`COUNT(*)` }).from(s.quotations).where(and(eq(s.quotations.requestId, r.id), sql`${s.quotations.status} IN ('submitted','revised','shortlisted')`)))[0]?.n ?? 0 };
    const board = await evaluationBoard(d, t, r, a.user.id);
    const me = await committeeRow(d, t.id, a.user.id);
    let canScore = false;
    try { await assertEvaluator(d, a, t); canScore = !t.technicalClosedAt || !t.twoEnvelope; } catch { canScore = false; }
    return { open: true as const, stage: stageOf(t, r), ...board, canScore, canClose: canManageTender(a, t) || me?.role === "chair", technicalClosedAt: t.technicalClosedAt, twoEnvelope: t.twoEnvelope };
  }),

  /** Committee: score one offer on the technical criteria. */
  score: actorProcedure.input(z.object({ quotationId: z.string().max(26), scores: z.record(z.string().max(40), z.number().min(0).max(100)), comment: z.string().trim().max(2000).optional() })).mutation(async ({ ctx, input }) => {
    const a = ctx.actor;
    const d = db();
    return d.transaction(async (tx) => {
      const q = (await tx.select().from(s.quotations).where(eq(s.quotations.id, input.quotationId)).limit(1))[0];
      if (!q) throw notFound("Quotation");
      const r = await loadReq(tx, q.requestId);
      const t = await loadTender(tx, r.id);
      await assertEvaluator(tx, a, t);
      if (!sealedBidsOpen(r)) throw badRequest("Offers are evaluated after the offers deadline");
      if (t.twoEnvelope && t.technicalClosedAt) throw badRequest("The technical evaluation is closed");
      if (t.cancelledAt || !["published", "closed"].includes(r.status)) throw badRequest("This tender is no longer being evaluated");
      if (!["submitted", "revised", "shortlisted"].includes(q.status)) throw badRequest("Only active offers are evaluated");
      const criteria = criteriaOf(t);
      const scores: Record<string, number> = {};
      for (const c of criteria) {
        if (input.scores[c.key] === undefined) throw badRequest(`Score every criterion (${c.labelEn})`);
        scores[c.key] = clampScore(input.scores[c.key]);
      }
      if (input.comment) cleanText(input.comment, "comment");
      const ex = (await tx.select().from(s.tenderEvaluations).where(and(eq(s.tenderEvaluations.quotationId, q.id), eq(s.tenderEvaluations.evaluatorUserId, a.user.id))).limit(1))[0];
      if (ex) await tx.update(s.tenderEvaluations).set({ scores, comment: input.comment ?? null }).where(eq(s.tenderEvaluations.id, ex.id));
      else await tx.insert(s.tenderEvaluations).values({ id: newId(), tenderId: t.id, quotationId: q.id, evaluatorUserId: a.user.id, scores, comment: input.comment ?? null });
      await audit(tx, { actorUserId: a.user.id, actorRole: actorLabel(a), action: ex ? "tender.score.update" : "tender.score", entityType: "quotation", entityId: q.id, requestId: r.id, before: ex ? { scores: ex.scores } : undefined, after: { scores, total: weightedTechnical(criteria, scores) } });
      return { total: weightedTechnical(criteria, scores) };
    });
  }),

  /** Chair / manager: close the technical evaluation. Offers below the pass score are set aside; prices of the rest open. */
  closeTechnical: actorProcedure.input(z.object({ requestId: z.string().max(26), confirm: z.literal(true) })).mutation(async ({ ctx, input }) => {
    const a = ctx.actor;
    const d = db();
    return d.transaction(async (tx) => {
      const r = (await tx.select().from(s.serviceRequests).where(eq(s.serviceRequests.id, input.requestId)).for("update"))[0];
      if (!r) throw notFound("Request");
      const t = await loadTender(tx, r.id);
      assertCompany(a, t, false);
      await assertTenderViewer(tx, a, r);
      const me = await committeeRow(tx, t.id, a.user.id);
      if (!(canManageTender(a, t) || me?.role === "chair")) throw forbidden("Only the committee chair or a tender manager can close the evaluation");
      if (!t.twoEnvelope) throw badRequest("This tender has one envelope");
      if (t.technicalClosedAt) throw badRequest("The technical evaluation is already closed");
      if (!sealedBidsOpen(r)) throw badRequest("Offers are evaluated after the offers deadline");
      const board = await evaluationBoard(tx, t, r);
      const active = board.offers.filter((o) => ["submitted", "revised", "shortlisted"].includes(o.status));
      if (!active.length) throw badRequest("There are no offers to evaluate");
      const unscored = active.filter((o) => o.technical === null);
      if (unscored.length) throw badRequest(`Score every offer first (${unscored.map((o) => o.alias).join(", ")})`);
      // with a committee, every voting member who declared no conflict must have scored every offer
      if (t.committeeEnabled) {
        const voters = board.committee.filter((m) => m.role !== "observer" && m.coiStatus === "none").map((m) => m.userId);
        const missing = voters.filter((u) => active.some((o) => !o.evaluations.some((e) => e.evaluatorUserId === u)));
        if (missing.length) throw badRequest("Every committee member must score every offer before the evaluation is closed");
      }
      const results: Record<string, { score: number | null; passed: boolean }> = {};
      for (const o of active) results[o.id] = { score: o.technical, passed: (o.technical ?? 0) >= t.technicalPassScore };
      const now = new Date();
      await tx.update(s.tenders).set({ technicalResults: results, technicalClosedAt: now, technicalClosedByUserId: a.user.id }).where(eq(s.tenders.id, t.id));
      const failed = active.filter((o) => !results[o.id].passed);
      if (failed.length) await tx.update(s.quotations).set({ excludedAt: now, excludedReason: "Did not pass the technical evaluation", excludedBy: a.user.id, shortlisted: false }).where(inArray(s.quotations.id, failed.map((o) => o.id)));
      const quotes = await tx.select({ id: s.quotations.id, u: s.quotations.providerUserId }).from(s.quotations).where(inArray(s.quotations.id, active.map((o) => o.id)));
      for (const q of quotes) {
        const ok = results[q.id].passed;
        await notify(tx, [q.u], { type: ok ? "tender.technical.passed" : "tender.technical.failed", titleAr: ok ? "اجتاز عرضك التقييم الفني" : "لم يجتز عرضك التقييم الفني", titleEn: ok ? "Your offer passed the technical evaluation" : "Your offer did not pass the technical evaluation", bodyAr: r.requestNo, bodyEn: r.requestNo, link: `/provider/opportunities/${r.id}`, dedupeKey: `tender-tech:${q.id}` });
      }
      await audit(tx, { actorUserId: a.user.id, actorRole: actorLabel(a), action: "tender.technical.close", entityType: "tender", entityId: t.id, requestId: r.id, after: { results, passScore: t.technicalPassScore } });
      return { passed: active.length - failed.length, failed: failed.length };
    });
  }),

  /** Company: cancel the tender (with a reason); bidders and applicants are told and bonds released. */
  cancel: actorProcedure.input(z.object({ requestId: z.string().max(26), reason: z.string().trim().min(5).max(600) })).mutation(async ({ ctx, input }) => {
    const a = ctx.actor;
    const d = db();
    return d.transaction(async (tx) => {
      const r = await loadReq(tx, input.requestId);
      const t = await loadTender(tx, r.id);
      assertCompany(a, t, true);
      if (t.cancelledAt) throw badRequest("Already cancelled");
      const others = await participantIds(tx, t);
      await cancelRequestTx(tx, a, r.id, input.reason);
      await tx.update(s.tenders).set({ cancelledAt: new Date(), cancelReason: input.reason }).where(eq(s.tenders.id, t.id));
      await tx.update(s.tenderBidBonds).set({ status: "released", reviewNote: "Tender cancelled", reviewedAt: new Date(), reviewedByUserId: a.user.id }).where(and(eq(s.tenderBidBonds.tenderId, t.id), inArray(s.tenderBidBonds.status, ["submitted", "accepted"])));
      await notify(tx, others, { type: "tender.cancelled", titleAr: "أُلغيت المناقصة", titleEn: "Tender cancelled", bodyAr: `${r.requestNo} · ${input.reason.slice(0, 160)}`, bodyEn: `${r.requestNo} · ${input.reason.slice(0, 160)}`, link: `/provider/opportunities/${r.id}`, priority: "high", dedupeKey: `tender-cancel:${t.id}` });
      await audit(tx, { actorUserId: a.user.id, actorRole: actorLabel(a), action: "tender.cancel", entityType: "tender", entityId: t.id, requestId: r.id, reason: input.reason });
      return { ok: true };
    });
  }),

  /** Company: re-tender — a new draft with the same scope and settings; qualified providers stay qualified (and are invited in invitation tenders). */
  retender: actorProcedure.input(z.object({ requestId: z.string().max(26) })).mutation(async ({ ctx, input }) => {
    const a = ctx.actor;
    const d = db();
    return d.transaction(async (tx) => {
      const r = await loadReq(tx, input.requestId);
      const t = await loadTender(tx, r.id);
      assertCompany(a, t, true);
      requireOrgCap(a, t.orgId, "request.create");
      if (!(t.cancelledAt || ["no_award", "expired", "cancelled"].includes(r.status))) throw badRequest("Cancel the tender (or let it end without award) before re-tendering");
      const [items, fv, approved, invited] = await Promise.all([
        tx.select().from(s.requestItems).where(eq(s.requestItems.requestId, r.id)).orderBy(asc(s.requestItems.sortOrder)),
        tx.select().from(s.requestFieldValues).where(eq(s.requestFieldValues.requestId, r.id)),
        tx.select().from(s.tenderApplications).where(and(eq(s.tenderApplications.tenderId, t.id), eq(s.tenderApplications.status, "approved"))),
        tx.select({ u: s.requestInvitations.providerUserId }).from(s.requestInvitations).where(eq(s.requestInvitations.requestId, r.id)),
      ]);
      const deadline = new Date(Date.now() + 14 * 86400_000);
      const input2: SaveRequestInput = {
        title: r.title.slice(0, 300), description: r.description ?? "", categoryId: r.categoryId ?? "", requestType: (isChoosableRequestType(r.requestType) ? r.requestType : "service") as never, competitionMode: "sealed",
        currency: r.currency, budget: r.budget ?? undefined, budgetVisible: r.budgetVisible, emirateCode: r.emirateCode ?? undefined, city: r.city ?? undefined, area: r.area ?? undefined,
        privateAddress: (r.privateAddress as { line1: string; notes?: string } | null) ?? undefined, executionMode: r.executionMode as never, urgency: r.urgency as never, startDate: r.startDate && r.startDate.getTime() > Date.now() ? r.startDate : undefined,
        quotesDeadline: deadline, warrantyMonths: r.warrantyMonths ?? undefined, paymentTerms: r.paymentTerms ?? undefined, paymentPlan: (r.paymentPlan as never) ?? undefined, siteVisitRequired: r.siteVisitRequired, visitWindow: r.visitWindow ?? undefined,
        allowPartialAward: r.allowPartialAward, visibility: t.participation === "invite" ? "invited" : "public", buyerOrgId: t.orgId, branchId: r.branchId ?? undefined, costCenterId: r.costCenterId ?? undefined, internalRef: r.internalRef ?? undefined,
        items: items.map((it) => ({ description: it.description, specs: it.specs ?? undefined, quantity: it.quantity, unit: it.unit ?? undefined, alternativesAllowed: it.alternativesAllowed, isMandatory: it.isMandatory, rentalPeriodValue: it.rentalPeriodValue ?? undefined, rentalPeriodUnit: (it.rentalPeriodUnit as never) ?? undefined, sortOrder: it.sortOrder })),
        fieldValues: fv.map((v) => ({ fieldId: v.fieldId, value: v.value })), invitedUserIds: [], attachmentIds: [], sourceTemplateId: r.id,
        evaluationCriteria: ((r.evaluationCriteria as { criteria?: Array<{ key: "price" | "timeline" | "warranty" | "rating" | "verification"; weight: number }> } | null)?.criteria) ?? undefined,
      } as SaveRequestInput;
      const saved = await saveInto(tx, a, input2, "draft", "create");
      const nid = newId();
      await tx.insert(s.tenders).values({
        id: nid, tenderNo: await nextDocNo(tx, "LAB-TND"), requestId: saved.id, orgId: t.orgId, participation: t.participation, requirements: t.requirements as object, prequalDeadline: t.participation === "prequal" ? new Date(Date.now() + 7 * 86400_000) : null,
        twoEnvelope: t.twoEnvelope, technicalPassScore: t.technicalPassScore, technicalCriteria: t.technicalCriteria as object, priceWeight: t.priceWeight, committeeEnabled: t.committeeEnabled, coiRequired: t.coiRequired,
        addendaEnabled: t.addendaEnabled, bidBondRequired: t.bidBondRequired, bidBondAmount: t.bidBondAmount, bidBondValidityDays: t.bidBondValidityDays, retenderOfRequestId: r.id, createdByUserId: a.user.id,
      });
      await tx.update(s.serviceRequests).set({ competitionMode: "sealed", visibility: t.participation === "invite" ? "invited" : "public" }).where(eq(s.serviceRequests.id, saved.id));
      // committee carries over; everyone declares again for the new tender
      const members = await tx.select().from(s.tenderCommittee).where(eq(s.tenderCommittee.tenderId, t.id));
      for (const m of members) await tx.insert(s.tenderCommittee).values({ id: newId(), tenderId: nid, userId: m.userId, role: m.role, addedByUserId: a.user.id });
      if (!members.some((m) => m.userId === a.user.id)) await tx.insert(s.tenderCommittee).values({ id: newId(), tenderId: nid, userId: a.user.id, role: members.length ? "member" : "chair", addedByUserId: a.user.id });
      // qualified providers stay qualified; invitation tenders invite them (and the previously invited) again
      for (const app of approved) {
        await tx.insert(s.tenderApplications).values({ id: newId(), tenderId: nid, requestId: saved.id, providerUserId: app.providerUserId, providerProfileId: app.providerProfileId, status: "approved", answers: app.answers as object, documents: (app.documents ?? []) as object, coiConflict: app.coiConflict, coiNote: app.coiNote, decidedAt: new Date(), decidedByUserId: a.user.id, decisionNote: "Qualified in the previous tender" });
      }
      if (t.participation === "invite") {
        const ids = [...new Set([...approved.map((x) => x.providerUserId), ...invited.map((x) => x.u)])];
        for (const u of ids) await tx.insert(s.requestInvitations).values({ id: newId(), requestId: saved.id, providerUserId: u, invitedByUserId: a.user.id });
      }
      await audit(tx, { actorUserId: a.user.id, actorRole: actorLabel(a), action: "tender.retender", entityType: "tender", entityId: nid, requestId: saved.id, after: { from: r.id, carriedQualified: approved.length } });
      return { id: saved.id };
    });
  }),
});

/** Data for the evaluation report (PDF / Excel). Same access as the board: company, committee rules, after the deadline. */
export async function tenderReportData(a: Actor, requestId: string, locale: "ar" | "en"): Promise<TenderReportInput> {
  const d = db();
  const r = await loadReq(d, requestId);
  const t = await loadTender(d, r.id);
  assertCompany(a, t, false);
  if (!orgCan(orgMembership(a, t.orgId)!.role, "reports.view")) throw forbidden("Your role cannot download tender reports");
  await assertTenderViewer(d, a, r);
  if (!sealedBidsOpen(r)) throw badRequest("The report is available after the offers deadline");
  const board = await evaluationBoard(d, t, r);
  const [apps, addenda, decl] = await Promise.all([
    d.select({ status: s.tenderApplications.status, n: sql<number>`COUNT(*)` }).from(s.tenderApplications).where(eq(s.tenderApplications.tenderId, t.id)).groupBy(s.tenderApplications.status),
    d.select().from(s.tenderAddenda).where(eq(s.tenderAddenda.tenderId, t.id)).orderBy(asc(s.tenderAddenda.seq)),
    d.select({ u: s.tenderCommittee.userId, at: s.tenderCommittee.coiDeclaredAt }).from(s.tenderCommittee).where(eq(s.tenderCommittee.tenderId, t.id)),
  ]);
  const n = (st: string) => Number(apps.find((x) => x.status === st)?.n ?? 0);
  await audit(d, { actorUserId: a.user.id, actorRole: actorLabel(a), action: "tender.report", entityType: "tender", entityId: t.id, requestId: r.id, after: { locale } });
  return {
    locale, generatedAt: new Date(), generatedBy: a.user.name ?? `#${a.user.id}`,
    request: { requestNo: r.requestNo, title: r.title, currency: r.currency, quotesDeadline: r.quotesDeadline, budget: r.budget },
    tender: { participation: t.participation, stage: stageOf(t, r), twoEnvelope: t.twoEnvelope, passScore: t.technicalPassScore, priceWeight: t.priceWeight, technicalClosedAt: t.technicalClosedAt, cancelReason: t.cancelReason },
    criteria: board.criteria,
    committee: board.committee.map((m) => ({ userId: m.userId, name: m.name, role: m.role, coiStatus: m.coiStatus, coiDeclaredAt: decl.find((x) => x.u === m.userId)?.at ?? null })),
    offers: board.offers.map((o) => ({ alias: o.alias, status: o.status, total: o.total, priceSealed: o.priceSealed, technical: o.technical, passed: o.passed, priceScore: o.priceScore, finalScore: o.finalScore, rank: o.rank, evaluations: o.evaluations.map((e) => ({ evaluatorUserId: e.evaluatorUserId, total: e.total, scores: e.scores, comment: e.comment })), bond: o.bond ? { status: o.bond.status, amount: o.bond.amount, bankName: o.bond.bankName, guaranteeNo: o.bond.guaranteeNo } : null })),
    applications: { total: n("submitted") + n("approved") + n("rejected"), approved: n("approved"), rejected: n("rejected"), pending: n("submitted") },
    addenda: addenda.map((x) => ({ seq: x.seq, title: x.title, createdAt: x.createdAt, newDeadline: x.newDeadline })),
  };
}
