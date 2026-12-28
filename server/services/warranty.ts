/**
 * After the work: the warranty agreed in the contract runs from the accepted handover. The buyer sees what is still
 * covered, reports a defect to the provider (with photos), the provider accepts or declines it, fixes it, and the
 * buyer confirms. Proof files (milestones and claims) are "delivery" attachments tied to one project.
 */
import { withOwner } from "./projectOwner";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import * as s from "../../drizzle/schema";
import { router } from "../_core/trpc";
import { actorProcedure, audit, badRequest, db, newId, notFound, notify, type DbOrTx } from "./core";
import { accountInput, accountSide, parseAccount, partyFilter } from "./accountScope";
import { partyAccess } from "./deals";
import { nextDocNo } from "../domain/docnum";
import { WARRANTY_CLAIM_SM } from "../domain/statemachine";
import { moveStatus } from "./transitions";

export const MAX_PROOF_FILES = 10;
export const MAX_OPEN_CLAIMS = 5;
const DAY = 86400_000;

export function addMonths(d: Date, months: number): Date {
  const out = new Date(d.getTime());
  const day = out.getUTCDate();
  out.setUTCDate(1);
  out.setUTCMonth(out.getUTCMonth() + months);
  // keep the day, or the last day of a shorter month (31 Jan + 1 month = 28/29 Feb)
  const last = new Date(Date.UTC(out.getUTCFullYear(), out.getUTCMonth() + 1, 0)).getUTCDate();
  out.setUTCDate(Math.min(day, last));
  return out;
}

/** The warranty months agreed in the contract (the accepted offer's, else the request's). */
export function agreedWarrantyMonths(snapshot: unknown): number | null {
  const m = (snapshot as { request?: { warrantyMonths?: unknown } } | null)?.request?.warrantyMonths;
  const n = typeof m === "number" ? m : typeof m === "string" ? Number(m) : NaN;
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : null;
}

/** Warranty of a project: stored at handover; projects completed before that column existed are counted from their end date. */
export function warrantyOf(p: { status: string; warrantyMonths: number | null; warrantyEndsAt: Date | null; endDate: Date | null }, snapshot: unknown, now = new Date()) {
  const months = p.warrantyMonths ?? agreedWarrantyMonths(snapshot);
  const endsAt = p.warrantyEndsAt ?? (p.status === "completed" && p.endDate && months ? addMonths(p.endDate, months) : null);
  const active = p.status === "completed" && !!endsAt && endsAt.getTime() > now.getTime();
  const daysLeft = endsAt ? Math.max(0, Math.ceil((endsAt.getTime() - now.getTime()) / DAY)) : null;
  return { months, endsAt, active, daysLeft };
}

/** Links the caller's own draft proof files of this project to a milestone or a warranty claim. */
export async function linkProofFiles(tx: DbOrTx, userId: number, projectId: string, ids: string[], target: { milestoneId: string } | { warrantyClaimId: string }) {
  const unique = [...new Set(ids)];
  if (!unique.length) return 0;
  if (unique.length > MAX_PROOF_FILES) throw badRequest(`Attach up to ${MAX_PROOF_FILES} files`);
  const rows = await tx.select().from(s.attachments).where(inArray(s.attachments.id, unique));
  for (const id of unique) {
    const a = rows.find((r) => r.id === id);
    if (!a || a.ownerUserId !== userId || a.context !== "delivery" || a.projectId !== projectId) throw badRequest("A file does not belong to this project");
    if (a.milestoneId || a.warrantyClaimId) throw badRequest("A file is already attached elsewhere");
  }
  await tx.update(s.attachments).set(target).where(inArray(s.attachments.id, unique));
  return unique.length;
}

export type ProofFile = { id: string; name: string; mime: string; size: number; at: Date };
/** Linked proof files of a project, grouped by milestone and by claim. */
export async function proofFilesOf(d: DbOrTx, projectId: string) {
  const rows = await d.select({ id: s.attachments.id, name: s.attachments.displayName, mime: s.attachments.mime, size: s.attachments.size, at: s.attachments.createdAt, m: s.attachments.milestoneId, w: s.attachments.warrantyClaimId })
    .from(s.attachments).where(and(eq(s.attachments.projectId, projectId), eq(s.attachments.context, "delivery")));
  const byMilestone = new Map<string, ProofFile[]>();
  const byClaim = new Map<string, ProofFile[]>();
  for (const r of rows) {
    const f = { id: r.id, name: r.name, mime: r.mime, size: r.size, at: r.at };
    if (r.m) byMilestone.set(r.m, [...(byMilestone.get(r.m) ?? []), f]);
    else if (r.w) byClaim.set(r.w, [...(byClaim.get(r.w) ?? []), f]);
  }
  return { byMilestone, byClaim };
}

async function loadClaim(tx: DbOrTx, id: string, lock = false) {
  const q = tx.select().from(s.warrantyClaims).where(eq(s.warrantyClaims.id, id));
  const c = (lock ? await q.for("update") : await q)[0];
  if (!c) throw notFound("Warranty claim");
  const p = (await tx.select().from(s.projects).where(eq(s.projects.id, c.projectId)).limit(1))[0];
  if (!p) throw notFound("Project");
  return { c, p };
}
const parties = (p: typeof s.projects.$inferSelect) => ({ buyerUserId: p.buyerUserId, buyerOrgId: p.buyerOrgId, providerUserId: p.providerUserId, providerOrgId: p.providerOrgId });
/** after award the parties know each other: claim text is kept as written */
const clean = (t: string) => t.trim();

/** Claims of one project, with their proof files (both parties). */
export async function claimsOf(d: DbOrTx, projectId: string, files?: Map<string, ProofFile[]>) {
  const rows = await d.select().from(s.warrantyClaims).where(eq(s.warrantyClaims.projectId, projectId)).orderBy(desc(s.warrantyClaims.createdAt));
  const byClaim = files ?? (await proofFilesOf(d, projectId)).byClaim;
  return rows.map((c) => ({ ...c, files: byClaim.get(c.id) ?? [] }));
}

export const warrantyRouter = router({
  /**
   * Completed projects with a warranty (active first), for the account being used. U4: a provider account sees the
   * warranties it gives (same visibility as its projects list), with the client named instead of the provider.
   */
  mine: actorProcedure.input(z.object({ account: accountInput }).optional()).query(async ({ ctx, input }) => {
    const a = ctx.actor;
    const d = db();
    const scope = parseAccount(a, input?.account);
    const side = scope ? accountSide(scope) : ("buyer" as const);
    const orgIds = a.memberships.map((m) => m.orgId);
    const buyerCond = scope
      ? partyFilter(a, scope, s.projects)
      : orgIds.length ? sql`(${s.projects.buyerUserId} = ${a.user.id} OR ${inArray(s.projects.buyerOrgId, orgIds)})` : eq(s.projects.buyerUserId, a.user.id);
    const rows = await d.select().from(s.projects).where(and(buyerCond, eq(s.projects.status, "completed"))).orderBy(desc(s.projects.endDate)).limit(300);
    if (!rows.length) return { side, items: [] };
    const contracts = await d.select({ id: s.contracts.id, snapshot: s.contracts.snapshot }).from(s.contracts).where(inArray(s.contracts.id, rows.map((r) => r.contractId)));
    const claims = await d.select({ projectId: s.warrantyClaims.projectId, status: s.warrantyClaims.status }).from(s.warrantyClaims).where(inArray(s.warrantyClaims.projectId, rows.map((r) => r.id)));
    const provs = await d.select({ userId: s.providerProfiles.userId, orgId: s.providerProfiles.orgId, name: s.providerProfiles.displayName }).from(s.providerProfiles)
      .where(inArray(s.providerProfiles.userId, [...new Set(rows.map((r) => r.providerUserId))]));
    const buyerOrgIds = side === "provider" ? [...new Set(rows.map((r) => r.buyerOrgId).filter(Boolean))] as string[] : [];
    const buyerOrgs = buyerOrgIds.length ? await d.select({ id: s.organizations.id, name: s.organizations.name }).from(s.organizations).where(inArray(s.organizations.id, buyerOrgIds)) : [];
    const buyerUsers = side === "provider" ? await d.select({ id: s.users.id, name: s.users.name }).from(s.users).where(inArray(s.users.id, [...new Set(rows.map((r) => r.buyerUserId))])) : [];
    const now = new Date();
    const items = rows.map((p) => {
      const w = warrantyOf(p, contracts.find((c) => c.id === p.contractId)?.snapshot, now);
      const mine = claims.filter((c) => c.projectId === p.id);
      const prov = provs.find((x) => (p.providerOrgId ? x.orgId === p.providerOrgId : x.userId === p.providerUserId && !x.orgId)) ?? provs.find((x) => x.userId === p.providerUserId);
      return {
        id: p.id, projectNo: p.projectNo, title: p.title, completedAt: p.endDate, providerName: prov?.name ?? null,
        clientName: side === "provider" ? ((p.buyerOrgId ? buyerOrgs.find((o) => o.id === p.buyerOrgId)?.name : buyerUsers.find((u) => u.id === p.buyerUserId)?.name) ?? null) : null,
        months: w.months, endsAt: w.endsAt, active: w.active, daysLeft: w.daysLeft,
        openClaims: mine.filter((c) => ["open", "accepted", "fixed"].includes(c.status)).length, claims: mine.length,
      };
    }).filter((x) => x.months);
    items.sort((x, y) => Number(y.active) - Number(x.active) || (x.endsAt?.getTime() ?? 0) - (y.endsAt?.getTime() ?? 0));
    return { side, items };
  }),

  /** Buyer reports a defect while the warranty runs. */
  open: actorProcedure.input(z.object({ projectId: z.string().max(26), description: z.string().trim().min(10).max(3000), attachmentIds: z.array(z.string().max(26)).max(MAX_PROOF_FILES).default([]) })).mutation(async ({ ctx, input }) => {
    const a = ctx.actor;
    return db().transaction(async (tx) => {
      const p = (await tx.select().from(s.projects).where(eq(s.projects.id, input.projectId)).for("update"))[0];
      if (!p) throw notFound("Project");
      partyAccess(a, parties(p), "buyer", "project.accept");
      const contract = (await tx.select({ snapshot: s.contracts.snapshot }).from(s.contracts).where(eq(s.contracts.id, p.contractId)).limit(1))[0];
      const w = warrantyOf(p, contract?.snapshot);
      if (p.status !== "completed") throw badRequest("A warranty claim can be opened once the work is accepted");
      if (!w.months) throw badRequest("This project has no warranty");
      if (!w.active) throw badRequest("The warranty has ended");
      const live = await tx.select({ id: s.warrantyClaims.id }).from(s.warrantyClaims).where(and(eq(s.warrantyClaims.projectId, p.id), inArray(s.warrantyClaims.status, ["open", "accepted", "fixed"])));
      if (live.length >= MAX_OPEN_CLAIMS) throw badRequest(`Up to ${MAX_OPEN_CLAIMS} open claims per project`);
      const id = newId();
      const claimNo = await nextDocNo(tx, "LAB-WCL");
      await tx.insert(s.warrantyClaims).values({ id, claimNo, projectId: p.id, openedByUserId: a.user.id, description: clean(input.description), status: "open" });
      await linkProofFiles(tx, a.user.id, p.id, input.attachmentIds, { warrantyClaimId: id });
      await notify(tx, withOwner(p, "provider"), { type: "warranty.claim_opened", titleAr: "طلب ضمان جديد", titleEn: "New warranty claim", bodyAr: `أبلغ العميل عن مشكلة في ${p.projectNo} ضمن فترة الضمان.`, bodyEn: `The client reported a problem on ${p.projectNo} under warranty.`, link: `/provider/projects/${p.id}`, priority: "high", dedupeKey: `wcl:${id}` });
      await audit(tx, { actorUserId: a.user.id, actorRole: "buyer", action: "warranty.claim_open", entityType: "warranty_claim", entityId: id, requestId: p.requestId, after: { projectId: p.id, files: input.attachmentIds.length } });
      return { id, claimNo };
    });
  }),

  /** Provider accepts the claim (optionally with a visit time) or declines it with a reason. */
  respond: actorProcedure.input(z.object({ claimId: z.string().max(26), accept: z.boolean(), note: z.string().trim().max(2000).optional(), visitAt: z.date().optional() })).mutation(async ({ ctx, input }) => {
    const a = ctx.actor;
    return db().transaction(async (tx) => {
      const { c, p } = await loadClaim(tx, input.claimId, true);
      partyAccess(a, parties(p), "provider", "project.update");
      if (c.status !== "open") throw badRequest(`Claim is ${c.status}`);
      if (!input.accept && (!input.note || input.note.length < 5)) throw badRequest("Explain why the claim is not covered");
      if (input.visitAt && input.visitAt.getTime() < Date.now() - DAY) throw badRequest("The visit date is in the past");
      await moveStatus(tx, { sm: WARRANTY_CLAIM_SM, table: s.warrantyClaims, entityType: "warranty_claim", id: c.id, from: c.status, to: input.accept ? "accepted" : "declined", by: "provider", actorUserId: a.user.id, requestId: p.requestId, set: { providerNote: input.note ? clean(input.note) : null, visitAt: input.accept ? input.visitAt ?? null : null, respondedAt: new Date() } });
      await notify(tx, withOwner(p, "buyer"), input.accept
        ? { type: "warranty.claim_accepted", titleAr: "المزوّد قبل طلب الضمان", titleEn: "Warranty claim accepted", bodyAr: `${c.claimNo}: سيعالج المزوّد المشكلة.`, bodyEn: `${c.claimNo}: the provider will fix it.`, link: `/app/projects/${p.id}`, dedupeKey: `wcl-acc:${c.id}` }
        : { type: "warranty.claim_declined", titleAr: "المزوّد اعتذر عن طلب الضمان", titleEn: "Warranty claim declined", bodyAr: `${c.claimNo}: ${clean(input.note!).slice(0, 160)}`, bodyEn: `${c.claimNo}: ${clean(input.note!).slice(0, 160)}`, link: `/app/projects/${p.id}`, priority: "high", dedupeKey: `wcl-dec:${c.id}` });
      await audit(tx, { actorUserId: a.user.id, actorRole: "provider", action: input.accept ? "warranty.claim_accept" : "warranty.claim_decline", entityType: "warranty_claim", entityId: c.id, requestId: p.requestId, reason: input.note ?? null });
      return { ok: true };
    });
  }),

  /** Provider reports the defect fixed, with proof. */
  markFixed: actorProcedure.input(z.object({ claimId: z.string().max(26), note: z.string().trim().max(2000).optional(), attachmentIds: z.array(z.string().max(26)).max(MAX_PROOF_FILES).default([]) })).mutation(async ({ ctx, input }) => {
    const a = ctx.actor;
    return db().transaction(async (tx) => {
      const { c, p } = await loadClaim(tx, input.claimId, true);
      partyAccess(a, parties(p), "provider", "project.update");
      if (!["open", "accepted"].includes(c.status)) throw badRequest(`Claim is ${c.status}`);
      await moveStatus(tx, { sm: WARRANTY_CLAIM_SM, table: s.warrantyClaims, entityType: "warranty_claim", id: c.id, from: c.status, to: "fixed", by: "provider", actorUserId: a.user.id, requestId: p.requestId, set: { fixedAt: new Date(), respondedAt: c.respondedAt ?? new Date(), providerNote: input.note ? clean(input.note) : c.providerNote } });
      await linkProofFiles(tx, a.user.id, p.id, input.attachmentIds, { warrantyClaimId: c.id });
      await notify(tx, withOwner(p, "buyer"), { type: "warranty.claim_fixed", titleAr: "عولجت مشكلة الضمان، أكّد من فضلك", titleEn: "Warranty fix ready for your confirmation", bodyAr: `${c.claimNo}: يقول المزوّد إن المشكلة عولجت.`, bodyEn: `${c.claimNo}: the provider says it is fixed.`, link: `/app/projects/${p.id}`, priority: "high", dedupeKey: `wcl-fix:${c.id}:${Date.now()}` });
      await audit(tx, { actorUserId: a.user.id, actorRole: "provider", action: "warranty.claim_fixed", entityType: "warranty_claim", entityId: c.id, requestId: p.requestId, after: { files: input.attachmentIds.length } });
      return { ok: true };
    });
  }),

  /** Buyer confirms the fix (closes the claim) or says it is not fixed (back to the provider). */
  confirm: actorProcedure.input(z.object({ claimId: z.string().max(26), resolved: z.boolean(), comment: z.string().trim().max(2000).optional() })).mutation(async ({ ctx, input }) => {
    const a = ctx.actor;
    return db().transaction(async (tx) => {
      const { c, p } = await loadClaim(tx, input.claimId, true);
      partyAccess(a, parties(p), "buyer", "project.accept");
      if (c.status !== "fixed") throw badRequest(`Claim is ${c.status}`);
      if (!input.resolved && (!input.comment || input.comment.length < 5)) throw badRequest("Say what is still wrong");
      await moveStatus(tx, { sm: WARRANTY_CLAIM_SM, table: s.warrantyClaims, entityType: "warranty_claim", id: c.id, from: c.status, to: input.resolved ? "closed" : "accepted", by: "buyer", actorUserId: a.user.id, requestId: p.requestId, set: input.resolved ? { closedAt: new Date() } : { fixedAt: null, description: `${c.description}\n\n— ${clean(input.comment!)}` } });
      await notify(tx, withOwner(p, "provider"), input.resolved
        ? { type: "warranty.claim_closed", titleAr: "أكّد العميل معالجة طلب الضمان", titleEn: "Client confirmed the warranty fix", bodyAr: c.claimNo, bodyEn: c.claimNo, link: `/provider/projects/${p.id}`, dedupeKey: `wcl-close:${c.id}` }
        : { type: "warranty.claim_reopened", titleAr: "المشكلة لم تُحل بعد", titleEn: "The problem is not fixed yet", bodyAr: `${c.claimNo}: ${clean(input.comment!).slice(0, 160)}`, bodyEn: `${c.claimNo}: ${clean(input.comment!).slice(0, 160)}`, link: `/provider/projects/${p.id}`, priority: "high", dedupeKey: `wcl-reo:${c.id}:${Date.now()}` });
      await audit(tx, { actorUserId: a.user.id, actorRole: "buyer", action: input.resolved ? "warranty.claim_close" : "warranty.claim_reopen", entityType: "warranty_claim", entityId: c.id, requestId: p.requestId, reason: input.comment ?? null });
      return { ok: true };
    });
  }),
});

/** Worker: tells the buyer a month before a project's warranty ends (once), so defects are reported in time. */
export async function sweepWarrantyEnding(d: DbOrTx, now = new Date()) {
  const horizon = new Date(now.getTime() + 30 * DAY);
  const rows = await d.select({ id: s.projects.id, no: s.projects.projectNo, buyer: s.projects.buyerUserId, endsAt: s.projects.warrantyEndsAt }).from(s.projects)
    .where(and(eq(s.projects.status, "completed"), sql`${s.projects.warrantyEndsAt} > ${now}`, sql`${s.projects.warrantyEndsAt} <= ${horizon}`)).limit(500);
  for (const p of rows) {
    const days = Math.max(1, Math.ceil((p.endsAt!.getTime() - now.getTime()) / DAY));
    await notify(d, [p.buyer], { type: "warranty.ending", titleAr: "ضمان مشروعك ينتهي قريباً", titleEn: "Your project's warranty ends soon", bodyAr: `ينتهي ضمان ${p.no} خلال ${days} يوماً. إن لاحظت أي مشكلة، أبلغ المزوّد قبل انتهائه.`, bodyEn: `The warranty on ${p.no} ends in ${days} days. Report any problem before then.`, link: `/app/projects/${p.id}`, dedupeKey: `wend30:${p.id}` });
  }
  return rows.length;
}

