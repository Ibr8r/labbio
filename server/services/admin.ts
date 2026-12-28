import { and, asc, desc, eq, gte, inArray, isNotNull, isNull, lt, ne, sql } from "drizzle-orm";
import { orgState } from "./accountStatus";
import { storageHas } from "../storage";
import { assertRecentlyConfirmed } from "./auth/reauth";
import { resetTotpFor, totpEnabledUserIds } from "./auth/totp";
import { dayToStored } from "../../shared/dateOnly";
import { catalogNameKey, normalizeSearch } from "./catalogLinks";
import { z } from "zod";
import { normalizeRegNo } from "./companyProfile";
import { limitsFor } from "./accountLimits";
import * as s from "../../drizzle/schema";
import { router } from "../_core/trpc";
import { boardSummary, loadAccountsBoard, remindAccount } from "./accountsBoard";
import { privacyAdminProcedures } from "./privacy";
import { actorProcedure, audit, actorLabel, badRequest, db, getSettings, invalidateFlags, invalidateSettings, newId, notFound, notify, pageInput, paged, rateLimit, staffProcedure, staffUserIds, type AnnouncementBanner, type DbOrTx, textMatch, likeTerm } from "./core";
import { followRequest, moveStatus } from "./transitions";
import { QUOTE_SM } from "../domain/statemachine";
import { AWARD_CANCELLED } from "./awardRecovery";
import { FLAG_EXTERNAL_REQUIREMENTS, FLAGS } from "../domain/constants";
import { emailSendingConfigured, missingEmailSettings } from "./email/send";
import { missingSmsSettings, smsSendingConfigured } from "./sms/send";
import { normalizeUaeMobile } from "./auth/phoneNumber";
import { invalidateCatalog } from "./catalog";
import { evaluateMatches, invalidateMatchCache, loadCategoryChain, loadMatchData, loadMatchRules, matchProviders, notifyMatched, snapshotRequest } from "./requests";
import { DEFAULT_MATCH_RULES } from "../domain/matching";
import { sweepDeadlines } from "./workers";
import { getAiProvider } from "./ai/provider";
import { loadQueue, providerDocsWhere, syncDerivedVerification, verificationSourceOf, waitSummary } from "./verification";

const num = (r: unknown, i = 0) => Number((r as unknown as [Array<Record<string, unknown>>])[0][i]?.c ?? 0);

const BROADCAST_SEGMENTS = ["all_active", "buyers", "providers_all", "providers_verified", "providers_unverified", "suppliers"] as const;
type BroadcastSegment = (typeof BROADCAST_SEGMENTS)[number];

export async function resolveBroadcastRecipients(d: ReturnType<typeof db>, segment: BroadcastSegment, emirateCode?: string): Promise<number[]> {
  const activeUsers = await d.select({ id: s.users.id }).from(s.users).where(eq(s.users.status, "active"));
  const activeSet = new Set(activeUsers.map((u) => u.id));
  if (!activeSet.size) return [];

  const emirate = emirateCode?.trim() || undefined;

  if (segment === "all_active") {
    if (!emirate) return [...activeSet];
    const [bp, sa] = await Promise.all([
      d.select({ userId: s.buyerProfiles.userId }).from(s.buyerProfiles).where(eq(s.buyerProfiles.defaultEmirate, emirate)),
      d
        .select({ userId: s.providerProfiles.userId })
        .from(s.serviceAreas)
        .innerJoin(s.providerProfiles, eq(s.providerProfiles.id, s.serviceAreas.providerProfileId))
        .where(eq(s.serviceAreas.emirateCode, emirate)),
    ]);
    return [...new Set([...bp.map((x) => x.userId), ...sa.map((x) => x.userId)])].filter((id) => activeSet.has(id));
  }

  if (segment === "buyers") {
    const [bp, roles, orgMems] = await Promise.all([
      d.select({ userId: s.buyerProfiles.userId, defaultEmirate: s.buyerProfiles.defaultEmirate }).from(s.buyerProfiles),
      d
        .select({ userId: s.userRoles.userId })
        .from(s.userRoles)
        .where(and(eq(s.userRoles.status, "active"), inArray(s.userRoles.role, ["buyer_individual", "company_employee"]))),
      d.select({ userId: s.organizationMembers.userId }).from(s.organizationMembers).where(eq(s.organizationMembers.status, "active")),
    ]);
    if (emirate) {
      return [...new Set(bp.filter((x) => x.defaultEmirate === emirate).map((x) => x.userId))].filter((id) => activeSet.has(id));
    }
    return [...new Set([...bp.map((x) => x.userId), ...roles.map((x) => x.userId), ...orgMems.map((x) => x.userId)])].filter(
      (id): id is number => typeof id === "number" && activeSet.has(id),
    );
  }

  const provs = await d
    .select({ id: s.providerProfiles.id, userId: s.providerProfiles.userId, businessType: s.providerProfiles.businessType, verificationStatus: s.providerProfiles.verificationStatus, status: s.providerProfiles.status })
    .from(s.providerProfiles)
    .where(eq(s.providerProfiles.status, "active"));

  let areaProvIds: Set<string> | null = null;
  if (emirate) {
    const areas = await d.select({ providerProfileId: s.serviceAreas.providerProfileId }).from(s.serviceAreas).where(eq(s.serviceAreas.emirateCode, emirate));
    areaProvIds = new Set(areas.map((a) => a.providerProfileId));
  }

  if (segment === "suppliers") {
    const supRoles = await d
      .select({ userId: s.userRoles.userId })
      .from(s.userRoles)
      .where(and(eq(s.userRoles.status, "active"), eq(s.userRoles.role, "supplier")));
    const supRoleIds = new Set(supRoles.map((r) => r.userId));
    const matchingProvs = provs.filter((p) => (p.businessType === "supplier" || supRoleIds.has(p.userId)) && (!areaProvIds || areaProvIds.has(p.id)));
    const ids = emirate ? matchingProvs.map((p) => p.userId) : [...supRoleIds, ...matchingProvs.map((p) => p.userId)];
    return [...new Set(ids)].filter((id) => activeSet.has(id));
  }

  const filteredProvs = provs.filter((p) => {
    if (areaProvIds && !areaProvIds.has(p.id)) return false;
    if (segment === "providers_verified") return p.verificationStatus === "verified";
    if (segment === "providers_unverified") return p.verificationStatus !== "verified";
    return true;
  });
  return [...new Set(filteredProvs.map((p) => p.userId))].filter((id) => activeSet.has(id));
}

/**
 * Other accounts registered with the same licence number (any business type, and independents): staff check the
 * licence covers each activity, since one owner may run a provider and a merchant on one licence.
 */
async function sameLicence(d: ReturnType<typeof db>, licenseNo: string | null | undefined, except: { orgId?: string | null; providerId?: string | null }) {
  const lic = normalizeRegNo(licenseNo);
  if (!lic) return [];
  const norm = (col: unknown) => sql`UPPER(REPLACE(REPLACE(REPLACE(REPLACE(${col}, ' ', ''), '-', ''), '/', ''), '.', '')) = ${lic}`;
  const [orgs, indep] = await Promise.all([
    d.select({ id: s.organizations.id, no: s.organizations.orgNo, type: s.organizations.type, name: s.organizations.name }).from(s.organizations).where(norm(s.organizations.licenseNo)).limit(10),
    d.select({ id: s.providerProfiles.id, no: s.providerProfiles.providerNo, name: s.providerProfiles.displayName }).from(s.providerProfiles).where(and(eq(s.providerProfiles.businessType, "independent"), norm(s.providerProfiles.licenseNo))).limit(10),
  ]);
  return [
    ...orgs.filter((o) => o.id !== except.orgId).map((o) => ({ kind: o.type as string, no: o.no, name: o.name, href: `/admin/verification/org/${o.id}` })),
    ...indep.filter((p) => p.id !== except.providerId).map((p) => ({ kind: "independent", no: p.no, name: p.name, href: `/admin/verification/${p.id}` })),
  ];
}

const auditFilter = {
  entityType: z.string().max(40).optional(), entityId: z.string().max(60).optional(), action: z.string().max(80).optional(),
  actorUserId: z.number().int().optional(), from: z.date().optional(), to: z.date().optional(),
};
function auditWhere(input: { entityType?: string; entityId?: string; action?: string; actorUserId?: number; from?: Date; to?: Date }) {
  const conds = [];
  if (input.entityType) conds.push(eq(s.auditLogs.entityType, input.entityType));
  if (input.entityId) conds.push(eq(s.auditLogs.entityId, input.entityId));
  if (input.action) conds.push(sql`${s.auditLogs.action} LIKE ${input.action + "%"}`);
  if (input.actorUserId) conds.push(eq(s.auditLogs.actorUserId, input.actorUserId));
  if (input.from) conds.push(gte(s.auditLogs.createdAt, input.from));
  if (input.to) conds.push(lt(s.auditLogs.createdAt, input.to));
  return conds.length ? and(...conds) : undefined;
}
/** The actor's name and account number beside each audit row, so staff read people, not ids. */
async function withActorNames<T extends { actorUserId: number | null }>(rows: T[]) {
  const ids = [...new Set(rows.map((r) => r.actorUserId).filter((v): v is number => typeof v === "number"))];
  const people = ids.length ? await db().select({ id: s.users.id, name: s.users.name, accountNo: s.users.accountNo }).from(s.users).where(inArray(s.users.id, ids)) : [];
  const byId = new Map(people.map((p) => [p.id, p]));
  return rows.map((r) => ({ ...r, actorName: r.actorUserId ? byId.get(r.actorUserId)?.name ?? null : null, actorAccountNo: r.actorUserId ? byId.get(r.actorUserId)?.accountNo ?? null : null }));
}

/**
 * What was reported, so staff judge without hunting for it: a short excerpt, its owner, and where it lives
 * (request number, conversation). Only staff with moderation rights read this list.
 */
async function withModerationTargets<T extends { reporterUserId: number; targetType: string; targetId: string; subjectType?: string | null; subjectId?: string | null }>(rows: T[]) {
  const d = db();
  // «حارتي» items (reported as their author, with the item named in subjectType/subjectId)
  const sub = (k: string) => [...new Set(rows.filter((r) => r.subjectType === k && r.subjectId).map((r) => r.subjectId!))];
  const [hl, hq, ha] = await Promise.all([
    sub("hood_listing").length ? d.select({ id: s.hoodListings.id, body: s.hoodListings.title, more: s.hoodListings.description, status: s.hoodListings.status }).from(s.hoodListings).where(inArray(s.hoodListings.id, sub("hood_listing"))) : [],
    sub("hood_question").length ? d.select({ id: s.hoodQuestions.id, body: s.hoodQuestions.body, status: s.hoodQuestions.status }).from(s.hoodQuestions).where(inArray(s.hoodQuestions.id, sub("hood_question"))) : [],
    sub("hood_answer").length ? d.select({ id: s.hoodAnswers.id, body: s.hoodAnswers.body, status: s.hoodAnswers.status }).from(s.hoodAnswers).where(inArray(s.hoodAnswers.id, sub("hood_answer"))) : [],
  ]);
  const subject = (r: T) => {
    if (!r.subjectType || !r.subjectId) return null;
    const x = (r.subjectType === "hood_listing" ? hl : r.subjectType === "hood_question" ? hq : ha).find((y) => y.id === r.subjectId) as { body: string; more?: string | null; status: string } | undefined;
    return { type: r.subjectType, id: r.subjectId, found: Boolean(x), excerpt: x ? [x.body, x.more].filter(Boolean).join(" — ").slice(0, 280) : null, status: x?.status ?? null };
  };
  const ids = (t: string) => [...new Set(rows.filter((r) => r.targetType === t).map((r) => r.targetId))];
  const [msgs, revs, quotes, reqs, files] = await Promise.all([
    ids("message").length ? d.select({ id: s.messages.id, body: s.messages.body, owner: s.messages.senderUserId, conversationId: s.messages.conversationId }).from(s.messages).where(inArray(s.messages.id, ids("message"))) : [],
    ids("review").length ? d.select({ id: s.reviews.id, body: s.reviews.comment, owner: s.reviews.authorUserId, rating: s.reviews.rating, requestId: s.reviews.requestId }).from(s.reviews).where(inArray(s.reviews.id, ids("review"))) : [],
    ids("quotation").length ? d.select({ id: s.quotations.id, ref: s.quotations.quoteNo, owner: s.quotations.providerUserId, requestId: s.quotations.requestId }).from(s.quotations).where(inArray(s.quotations.id, ids("quotation"))) : [],
    ids("request").length ? d.select({ id: s.serviceRequests.id, ref: s.serviceRequests.requestNo, body: s.serviceRequests.title, owner: s.serviceRequests.buyerUserId }).from(s.serviceRequests).where(inArray(s.serviceRequests.id, ids("request"))) : [],
    ids("attachment").length ? d.select({ id: s.attachments.id, body: s.attachments.displayName, owner: s.attachments.ownerUserId, requestId: s.attachments.requestId }).from(s.attachments).where(inArray(s.attachments.id, ids("attachment"))) : [],
  ]);
  const userTargets = rows.filter((r) => r.targetType === "user").map((r) => Number(r.targetId)).filter(Number.isFinite);
  const owners = [...msgs, ...revs, ...quotes, ...reqs, ...files].map((x) => x.owner).filter((v): v is number => typeof v === "number");
  const uids = [...new Set([...rows.map((r) => r.reporterUserId), ...userTargets, ...owners])];
  const people = uids.length ? await d.select({ id: s.users.id, name: s.users.name, accountNo: s.users.accountNo }).from(s.users).where(inArray(s.users.id, uids)) : [];
  const person = (id: number | null | undefined) => (id ? people.find((p) => p.id === id) ?? { id, name: null, accountNo: null } : null);
  const reqIds = [...new Set([...revs, ...quotes, ...files].map((x) => x.requestId).filter((v): v is string => !!v))];
  const reqNos = reqIds.length ? await d.select({ id: s.serviceRequests.id, ref: s.serviceRequests.requestNo }).from(s.serviceRequests).where(inArray(s.serviceRequests.id, reqIds)) : [];
  const reqNo = (id: string | null | undefined) => (id ? reqNos.find((r) => r.id === id)?.ref ?? null : null);
  const clip = (v: string | null | undefined) => (v ? (v.length > 280 ? `${v.slice(0, 280)}…` : v) : null);
  return rows.map((r) => {
    let target: { excerpt: string | null; owner: ReturnType<typeof person>; requestNo: string | null; conversationId: string | null; rating: number | null; found: boolean };
    const none = { excerpt: null, owner: null, requestNo: null, conversationId: null, rating: null, found: false };
    if (r.targetType === "message") { const m = msgs.find((x) => x.id === r.targetId); target = m ? { ...none, found: true, excerpt: clip(m.body), owner: person(m.owner), conversationId: m.conversationId } : none; }
    else if (r.targetType === "review") { const m = revs.find((x) => x.id === r.targetId); target = m ? { ...none, found: true, excerpt: clip(m.body), owner: person(m.owner), rating: m.rating, requestNo: reqNo(m.requestId) } : none; }
    else if (r.targetType === "quotation") { const m = quotes.find((x) => x.id === r.targetId); target = m ? { ...none, found: true, excerpt: m.ref, owner: person(m.owner), requestNo: reqNo(m.requestId) } : none; }
    else if (r.targetType === "request") { const m = reqs.find((x) => x.id === r.targetId); target = m ? { ...none, found: true, excerpt: clip(m.body), owner: person(m.owner), requestNo: m.ref } : none; }
    else if (r.targetType === "attachment") { const m = files.find((x) => x.id === r.targetId); target = m ? { ...none, found: true, excerpt: m.body, owner: person(m.owner), requestNo: reqNo(m.requestId) } : none; }
    else { const u = person(Number(r.targetId)); target = u ? { ...none, found: true, owner: u } : none; }
    const subj = subject(r);
    if (subj?.excerpt) target = { ...target, excerpt: subj.excerpt };
    return { ...r, reporter: person(r.reporterUserId), target, subject: subj };
  });
}

export const adminRouter = router({
  ...privacyAdminProcedures,
  aiStatus: staffProcedure("ai.manage").query(async () => {
    const configured = getAiProvider();
    const { askClaudeEnabled, askClaudeModel } = await import("./askClaude");
    // no paid call just to check: "available" means a provider and key are set, not that a request succeeded
    return {
      provider: configured.name, model: configured.model || null, available: configured.configured,
      askLabiBid: { enabled: askClaudeEnabled(), model: askClaudeEnabled() ? askClaudeModel() : null },
      checkedAt: new Date().toISOString(),
    };
  }),

  /** Real-data dashboard (no fabricated numbers). */
  dashboard: staffProcedure("reports.view").query(async () => {
    const d = db();
    const q = async (sqlq: ReturnType<typeof sql>) => num(await d.execute(sqlq));
    const [users, providers, pendingVerif, requests, published, quotes, awards, projects, completed, disputesOpen, ticketsOpen, outboxFailed, gmv, docsPending, convs] = await Promise.all([
      q(sql`SELECT COUNT(*) c FROM users`),
      q(sql`SELECT COUNT(*) c FROM provider_profiles`),
      q(sql`SELECT (SELECT COUNT(*) FROM provider_profiles WHERE verificationStatus IN ('pending','needs_information')) + (SELECT COUNT(*) FROM organizations o WHERE o.verificationStatus IN ('pending','needs_information') AND NOT EXISTS (SELECT 1 FROM provider_profiles pp WHERE pp.orgId = o.id)) c`),
      q(sql`SELECT COUNT(*) c FROM service_requests WHERE status <> 'draft'`),
      q(sql`SELECT COUNT(*) c FROM service_requests WHERE status='published'`),
      q(sql`SELECT COUNT(*) c FROM quotations WHERE status IN ('submitted','revised','shortlisted')`),
      q(sql`SELECT COUNT(*) c FROM awards WHERE status='active'`),
      q(sql`SELECT COUNT(*) c FROM projects WHERE status NOT IN ('cancelled')`),
      q(sql`SELECT COUNT(*) c FROM projects WHERE status='completed'`),
      q(sql`SELECT COUNT(*) c FROM disputes WHERE status NOT IN ('cancelled','resolved_buyer','resolved_provider','resolved_split')`),
      q(sql`SELECT COUNT(*) c FROM support_tickets WHERE status NOT IN ('resolved','closed')`),
      q(sql`SELECT COUNT(*) c FROM outbox_events WHERE status='failed'`),
      q(sql`SELECT COALESCE(SUM(amount),0) c FROM awards WHERE status='active' AND currency='AED'`),
      q(sql`SELECT COUNT(*) c FROM verification_documents WHERE status='pending'`),
      q(sql`SELECT COUNT(*) c FROM conversations`),
    ]);
    const weekly = await d.execute(sql`SELECT DATE_FORMAT(createdAt, '%Y-%m-%d') day, COUNT(*) c FROM service_requests WHERE status <> 'draft' AND createdAt > DATE_SUB(NOW(), INTERVAL 60 DAY) GROUP BY day ORDER BY day`);
    const awardsWeekly = await d.execute(sql`SELECT DATE_FORMAT(createdAt, '%Y-%m-%d') day, COUNT(*) c, COALESCE(SUM(amount),0) v FROM awards WHERE createdAt > DATE_SUB(NOW(), INTERVAL 60 DAY) GROUP BY day ORDER BY day`);
    const topCats = await d.execute(sql`SELECT c.nameEn nameEn, c.nameAr nameAr, COUNT(*) c FROM service_requests r JOIN categories c ON c.id = r.categoryId WHERE r.status <> 'draft' GROUP BY c.id, c.nameEn, c.nameAr ORDER BY c DESC LIMIT 10`);
    const funnel = await d.execute(sql`SELECT verificationStatus st, COUNT(*) c FROM provider_profiles GROUP BY verificationStatus`);
    const byStatus = await d.execute(sql`SELECT status st, COUNT(*) c FROM service_requests WHERE status <> 'draft' GROUP BY status`);
    return {
      users, providers, pendingVerif, requests, published, quotes, awards, projects, completed, disputesOpen, ticketsOpen, outboxFailed, gmvAed: String(gmv), docsPending, conversations: convs,
      weekly: (weekly as unknown as [Array<Record<string, unknown>>])[0], awardsWeekly: (awardsWeekly as unknown as [Array<Record<string, unknown>>])[0], topCategories: (topCats as unknown as [Array<Record<string, unknown>>])[0], verificationFunnel: (funnel as unknown as [Array<Record<string, unknown>>])[0], requestsByStatus: (byStatus as unknown as [Array<Record<string, unknown>>])[0],
      note: "All numbers are computed live from the database.",
    };
  }),

  /* ---------------------------------------------------------- verification */
  verificationQueue: staffProcedure("verification.review").input(pageInput.extend({
    status: z.enum(["pending", "needs_information", "verified", "rejected", "expired", "suspended", "not_submitted", "all"]).default("pending"),
    subject: z.enum(["all", "provider", "organization"]).default("all"),
    sort: z.enum(["oldest", "newest"]).default("oldest"),
    lateOnly: z.boolean().default(false),
  })).query(async ({ input }) => {
    const rows = await loadQueue(db(), { status: input.status, subject: input.subject, q: input.q, sort: input.sort, lateOnly: input.lateOnly });
    return paged(rows.slice((input.page - 1) * input.pageSize, input.page * input.pageSize), rows.length, input);
  }),

  /** New accounts on their way to verification: who stopped at the documents, who waits for staff or for more information, whose licence is due. */
  accountsBoard: staffProcedure("verification.review").input(z.object({
    days: z.union([z.literal(7), z.literal(30), z.literal(90)]).default(30),
    stage: z.enum(["documents", "review", "info", "renewal"]).default("documents"),
    q: z.string().trim().max(120).optional(),
  })).query(async ({ input }) => {
    const rows = await loadAccountsBoard(db());
    const needle = input.q?.toLowerCase();
    const items = rows.filter((r) => r.stage === input.stage && (!needle || r.name.toLowerCase().includes(needle) || (r.altName ?? "").toLowerCase().includes(needle) || (r.refNo ?? "").includes(needle) || (r.owner?.accountNo ?? "").includes(needle)));
    // renewals: the nearest expiry first; the rest: the longest wait first
    if (input.stage === "renewal") items.sort((a, b) => (a.expiresAt?.getTime() ?? 0) - (b.expiresAt?.getTime() ?? 0));
    return { summary: boardSummary(rows, input.days), items: items.slice(0, 300), total: items.length };
  }),

  remindAccount: staffProcedure("verification.review").input(z.object({ kind: z.enum(["organization", "provider"]), id: z.string().max(26) })).mutation(async ({ ctx, input }) => {
    const d = db();
    const r = await remindAccount(d, input);
    if (r.sent) await audit(d, { actorUserId: ctx.actor.user.id, actorRole: actorLabel(ctx.actor), action: "verification.remind", entityType: input.kind, entityId: input.id, after: { stage: r.stage, recipients: r.recipients } });
    return r;
  }),

  /** Waiting accounts, the longest wait, how many passed the target, and the usual review time (last 30 days). */
  verificationWait: staffProcedure("verification.review").query(async () => waitSummary(db())),

  verificationDetail: staffProcedure("verification.review").input(z.object({ providerId: z.string().max(26) })).query(async ({ input }) => {
    const d = db();
    const p = (await d.select().from(s.providerProfiles).where(eq(s.providerProfiles.id, input.providerId)).limit(1))[0];
    if (!p) throw notFound("Provider");
    const docs = await d.select().from(s.verificationDocuments).where(providerDocsWhere(p.id, p.orgId)).orderBy(desc(s.verificationDocuments.createdAt));
    const org = p.orgId ? (await d.select().from(s.organizations).where(eq(s.organizations.id, p.orgId)).limit(1))[0] ?? null : null;
    const user = (await d.select({ id: s.users.id, accountNo: s.users.accountNo, name: s.users.name, email: s.users.email, createdAt: s.users.createdAt, status: s.users.status }).from(s.users).where(eq(s.users.id, p.userId)).limit(1))[0] ?? null;
    const sharedLicence = await sameLicence(d, p.licenseNo ?? org?.licenseNo, { orgId: p.orgId, providerId: p.id });
    const verificationSource = await verificationSourceOf(d, p.orgId);
    return { provider: p, org, user, sharedLicence, verificationSource, documents: docs.map((x) => ({ id: x.id, type: x.type, displayName: x.displayName, mime: x.mime, size: x.size, sha256: x.sha256, expiresAt: x.expiresAt, status: x.status, reviewedAt: x.reviewedAt, reviewNote: x.reviewNote, createdAt: x.createdAt })) };
  }),

  reviewVerification: staffProcedure("verification.review").input(z.object({ providerId: z.string().max(26), decision: z.enum(["approve", "reject", "needs_information", "suspend", "reinstate"]), note: z.string().max(1000), validMonths: z.number().int().min(1).max(60).default(12) })).mutation(async ({ ctx, input }) => {
    const a = ctx.actor;
    const d = db();
    return d.transaction(async (tx) => {
      const p = (await tx.select().from(s.providerProfiles).where(eq(s.providerProfiles.id, input.providerId)).limit(1))[0];
      if (!p) throw notFound("Provider");
      if (input.decision !== "approve" && input.note.trim().length < 3) throw badRequest("A note is required");
      // verification once: an account opened from a company is verified through that company (it can still be suspended on its own)
      const source = await verificationSourceOf(tx, p.orgId);
      if (source && !["suspend", "reinstate"].includes(input.decision)) throw badRequest("This account follows its company's verification. Review the company instead");
      const map = { approve: "verified", reject: "rejected", needs_information: "needs_information", suspend: "suspended", reinstate: "verified" } as const;
      const status = map[input.decision];
      const expires = input.decision === "approve" || input.decision === "reinstate" ? new Date(Date.now() + input.validMonths * 30 * 86400_000) : null;
      await tx.update(s.providerProfiles).set({ verificationStatus: status, verificationExpiresAt: expires, verificationNote: input.note || null, ...(input.decision === "suspend" ? { status: "suspended" as const } : input.decision === "reinstate" ? { status: "active" as const } : {}) }).where(eq(s.providerProfiles.id, p.id));
      // one business, one verification: the linked company follows the provider's review
      if (p.orgId && input.decision !== "suspend") await tx.update(s.organizations).set({ verificationStatus: status, verificationNote: status === "verified" ? null : input.note || null }).where(eq(s.organizations.id, p.orgId));
      if (source && input.decision === "reinstate") await syncDerivedVerification(tx, source.id);
      if (input.decision === "approve" || input.decision === "reject") await tx.update(s.verificationDocuments).set({ status: input.decision === "approve" ? "approved" : "rejected", reviewedByUserId: a.user.id, reviewedAt: new Date(), reviewNote: input.note || null }).where(and(providerDocsWhere(p.id, p.orgId), eq(s.verificationDocuments.status, "pending")));
      const title = input.decision === "approve" ? { ar: "تم توثيق حسابك", en: "Your account is verified" } : input.decision === "reject" ? { ar: "رُفض التوثيق", en: "Verification rejected" } : input.decision === "needs_information" ? { ar: "مطلوب معلومات إضافية للتوثيق", en: "More information needed" } : input.decision === "suspend" ? { ar: "تم تعليق حسابك", en: "Your account is suspended" } : { ar: "أُعيد تنشيط حسابك", en: "Account reinstated" };
      await notify(tx, [p.userId], { type: "verification.reviewed", titleAr: title.ar, titleEn: title.en, bodyAr: input.note, bodyEn: input.note, link: p.businessType === "supplier" && p.orgId ? `/supplier/verification?org=${encodeURIComponent(p.orgId)}` : "/provider/verification", priority: input.decision === "approve" ? "normal" : "high" });
      await audit(tx, { actorUserId: a.user.id, actorRole: actorLabel(a), action: `verification.${input.decision}`, entityType: "provider_profile", entityId: p.id, reason: input.note || null, before: { status: p.verificationStatus }, after: { status, expires } });
      invalidateMatchCache();
      return { status };
    });
  }),

  /**
   * One document: approve, reject or quarantine. On approval staff record the expiry date printed on the document
   * (required for insurance; optional for the rest) so reminders go out before it lapses. Approving an approved
   * document again only corrects its date.
   */
  reviewDocument: staffProcedure("verification.review").input(z.object({ documentId: z.string().max(26), decision: z.enum(["approved", "rejected", "quarantined"]), note: z.string().max(500).optional(), expiresOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().nullable() })).mutation(async ({ ctx, input }) => {
    const d = db();
    const doc = (await d.select().from(s.verificationDocuments).where(eq(s.verificationDocuments.id, input.documentId)).limit(1))[0];
    if (!doc) throw notFound("Document");
    let expiresAt: Date | null | undefined;
    if (input.decision === "approved") {
      if (input.expiresOn) {
        // end of that day in the UAE
        expiresAt = new Date(`${input.expiresOn}T23:59:59+04:00`);
        if (Number.isNaN(expiresAt.getTime())) throw badRequest("Invalid expiry date");
        if (expiresAt.getTime() <= Date.now()) throw badRequest("The document has already expired: ask for a valid one instead of approving it");
        if (expiresAt.getTime() > Date.now() + 10 * 366 * 86400_000) throw badRequest("Check the expiry date: it is more than ten years away");
      } else if (doc.type === "insurance" && !doc.expiresAt) throw badRequest("Enter the insurance expiry date shown on the document");
    }
    await d.update(s.verificationDocuments).set({ status: input.decision, reviewedByUserId: ctx.actor.user.id, reviewedAt: new Date(), reviewNote: input.note ?? null, ...(expiresAt !== undefined ? { expiresAt } : {}) }).where(eq(s.verificationDocuments.id, doc.id));
    await audit(d, { actorUserId: ctx.actor.user.id, actorRole: actorLabel(ctx.actor), action: `verification_document.${input.decision}`, entityType: "verification_document", entityId: doc.id, reason: input.note ?? null, ...(expiresAt !== undefined ? { before: { expiresAt: doc.expiresAt }, after: { expiresAt } } : {}) });
    return { ok: true };
  }),

  /* ----------------------------------------------------------------- users */
  users: staffProcedure("users.manage").input(pageInput.extend({ status: z.enum(["active", "suspended", "closed", "all"]).default("all"), staffOnly: z.boolean().default(false) })).query(async ({ input }) => {
    const d = db();
    const conds = [];
    if (input.status !== "all") conds.push(eq(s.users.status, input.status));
    if (input.q) {
      const phone = normalizeUaeMobile(input.q);
      // a number finds the person behind it: their account, provider profile, or any company or merchant they belong to
      const no = likeTerm(input.q.trim());
      conds.push(phone ? eq(s.users.phone, phone) : sql`(${textMatch(input.q, s.users.name)} OR ${s.users.email} LIKE ${likeTerm(input.q)} OR ${s.users.accountNo} LIKE ${no}
        OR EXISTS (SELECT 1 FROM provider_profiles pp WHERE pp.userId = users.id AND pp.providerNo LIKE ${no})
        OR EXISTS (SELECT 1 FROM organization_members om JOIN organizations o ON o.id = om.orgId WHERE om.userId = users.id AND om.status = 'active' AND o.orgNo LIKE ${no}))`);
    }
    if (input.staffOnly) conds.push(sql`(${s.users.role}='admin' OR EXISTS (SELECT 1 FROM user_roles ur WHERE ur.userId = users.id AND ur.role IN ('support','supervisor','super_admin')))`);
    const where = conds.length ? and(...conds) : undefined;
    const total = Number(((await d.execute(sql`SELECT COUNT(*) c FROM users WHERE ${where ?? sql`1=1`}`)) as unknown as [Array<{ c: number }>])[0][0]?.c ?? 0);
    const rows = await d.select({ id: s.users.id, accountNo: s.users.accountNo, name: s.users.name, email: s.users.email, phone: s.users.phone, role: s.users.role, status: s.users.status, createdAt: s.users.createdAt, lastSignedIn: s.users.lastSignedIn }).from(s.users).where(where).orderBy(desc(s.users.lastSignedIn)).limit(input.pageSize).offset((input.page - 1) * input.pageSize);
    const ids = rows.map((r) => r.id);
    const roles = ids.length ? await d.select().from(s.userRoles).where(inArray(s.userRoles.userId, ids)) : [];
    const provs = ids.length ? await d.select({ userId: s.providerProfiles.userId, id: s.providerProfiles.id, slot: s.providerProfiles.slot, providerNo: s.providerProfiles.providerNo, v: s.providerProfiles.verificationStatus }).from(s.providerProfiles).where(inArray(s.providerProfiles.userId, ids)) : [];
    return paged(rows.map((u) => ({ ...u, roles: roles.filter((r) => r.userId === u.id).map((r) => ({ role: r.role, orgId: r.orgId, status: r.status })), provider: provs.find((p) => p.userId === u.id && p.slot === "service") ?? provs.find((p) => p.userId === u.id) ?? null, providers: provs.filter((p) => p.userId === u.id) })), total, input);
  }),

  setUserStatus: staffProcedure("users.manage").input(z.object({ userId: z.number().int().positive(), status: z.enum(["active", "suspended", "closed"]), reason: z.string().min(3).max(400) })).mutation(async ({ ctx, input }) => {
    await assertRecentlyConfirmed(ctx); // a sensitive staff action: confirm it is you (10 minutes)
    const a = ctx.actor;
    if (input.userId === a.user.id) throw badRequest("You cannot change your own status");
    const d = db();
    const u = (await d.select().from(s.users).where(eq(s.users.id, input.userId)).limit(1))[0];
    if (!u) throw notFound("User");
    if (u.role === "admin" && input.status !== "active" && !a.platformAdmin) throw badRequest("Only a platform admin can change another admin");
    await d.update(s.users).set({ status: input.status }).where(eq(s.users.id, u.id));
    // a closed account is signed out everywhere (a suspended one is refused on every call already)
    if (input.status === "closed") await (await import("./auth/sessions")).endAllSessions(u.id, "account_closed");
    // the person's status stops every account on its own (every call checks it); each account keeps its own status,
    // so reactivating the person brings back exactly the accounts that were running, not the ones staff stopped one by one
    await audit(d, { actorUserId: a.user.id, actorRole: actorLabel(a), action: "user.status", entityType: "user", entityId: String(u.id), reason: input.reason, before: { status: u.status }, after: { status: input.status } });
    await notify(d, [u.id], { type: "account.status", titleAr: "تغيّرت حالة حسابك", titleEn: "Your account status changed", bodyAr: input.reason, bodyEn: input.reason, priority: "security" });
    return { ok: true };
  }),

  /** Any platform number (account, company, provider, request, auction, tender, offer, contract, invoice…) → what it is and where it opens. */
  findByNumber: staffProcedure("reports.view").input(z.object({ no: z.string().trim().min(1).max(40) })).query(async ({ input }) => (await import("./recordNumbers")).findByNumber(input.no)),

  /** The accounts one person holds, each with its own state, so staff can stop just one of them. */
  userAccounts: staffProcedure("users.manage").input(z.object({ userId: z.number().int().positive() })).query(async ({ input }) => {
    const d = db();
    const u = (await d.select({ id: s.users.id, accountNo: s.users.accountNo, name: s.users.name, status: s.users.status, accountLimits: s.users.accountLimits }).from(s.users).where(eq(s.users.id, input.userId)).limit(1))[0];
    if (!u) throw notFound("User");
    const [buyer, prov, mems] = await Promise.all([
      d.select({ status: s.buyerProfiles.status, onboardedAt: s.buyerProfiles.onboardedAt }).from(s.buyerProfiles).where(eq(s.buyerProfiles.userId, u.id)).limit(1),
      d.select({ id: s.providerProfiles.id, slot: s.providerProfiles.slot, providerNo: s.providerProfiles.providerNo, displayName: s.providerProfiles.displayName, status: s.providerProfiles.status, businessType: s.providerProfiles.businessType, orgId: s.providerProfiles.orgId }).from(s.providerProfiles).where(eq(s.providerProfiles.userId, u.id)),
      d.select({ orgId: s.organizations.id, orgNo: s.organizations.orgNo, name: s.organizations.name, nameAr: s.organizations.nameAr, nameEn: s.organizations.nameEn, type: s.organizations.type, status: s.organizations.status, pausedAt: s.organizations.pausedAt, role: s.organizationMembers.orgRole })
        .from(s.organizationMembers).innerJoin(s.organizations, eq(s.organizations.id, s.organizationMembers.orgId))
        .where(and(eq(s.organizationMembers.userId, u.id), eq(s.organizationMembers.status, "active"))),
    ]);
    return {
      user: u,
      personal: { status: buyer[0]?.status ?? "active", onboarded: Boolean(buyer[0]?.onboardedAt) },
      // the service-provider account; a merchant's own competition profile is listed with that merchant
      provider: prov.find((p) => p.slot === "service") ?? null,
      organizations: mems.map((m) => ({ ...m, state: orgState(m), providerNo: prov.find((p) => p.slot === `merchant:${m.orgId}`)?.providerNo ?? null })),
      limits: await limitsFor(u),
      limitsOverride: (u.accountLimits ?? null) as { buyerCompanies?: number; merchants?: number } | null,
    };
  }),

  /**
   * Stop or restart one account of a person: their personal buyer account, their provider profile, or one company or
   * merchant. The person's other accounts keep running. A company is shared by its members, so stopping it stops it for all of them.
   */
  setAccountStatus: staffProcedure("users.manage")
    .input(z.object({ userId: z.number().int().positive(), account: z.string().regex(/^(buyer|provider|org:[0-9A-Z]{26})$/), status: z.enum(["active", "suspended"]), reason: z.string().trim().min(3).max(400) }))
    .mutation(async ({ ctx, input }) => {
    await assertRecentlyConfirmed(ctx); // a sensitive staff action: confirm it is you (10 minutes)
      const a = ctx.actor;
      const d = db();
      return d.transaction(async (tx) => {
        const u = (await tx.select({ id: s.users.id }).from(s.users).where(eq(s.users.id, input.userId)).limit(1))[0];
        if (!u) throw notFound("User");
        let before: string, entityType: string, entityId: string, recipients = [u.id];
        let titleAr: string, titleEn: string, link: string;
        const on = input.status === "active";
        if (input.account === "buyer") {
          const row = (await tx.select({ status: s.buyerProfiles.status }).from(s.buyerProfiles).where(eq(s.buyerProfiles.userId, u.id)).limit(1))[0];
          before = row?.status ?? "active";
          if (row) await tx.update(s.buyerProfiles).set({ status: input.status }).where(eq(s.buyerProfiles.userId, u.id));
          else await tx.insert(s.buyerProfiles).values({ userId: u.id, status: input.status });
          entityType = "buyer_profile"; entityId = String(u.id); link = "/app";
          titleAr = on ? "أُعيد تفعيل حسابك الشخصي" : "تم إيقاف حسابك الشخصي"; titleEn = on ? "Your personal account is active again" : "Your personal account is suspended";
        } else if (input.account === "provider") {
          const p = (await tx.select().from(s.providerProfiles).where(and(eq(s.providerProfiles.userId, u.id), eq(s.providerProfiles.slot, "service"))).limit(1))[0];
          if (!p) throw notFound("Provider");
          before = p.status;
          await tx.update(s.providerProfiles).set({ status: input.status }).where(eq(s.providerProfiles.id, p.id));
          entityType = "provider_profile"; entityId = p.id; link = p.businessType === "supplier" && p.orgId ? `/supplier?org=${p.orgId}` : "/provider";
          titleAr = on ? "أُعيد تفعيل حساب المزوّد" : "تم إيقاف حساب المزوّد"; titleEn = on ? "Your provider account is active again" : "Your provider account is suspended";
          invalidateMatchCache();
        } else {
          const orgId = input.account.slice(4);
          const org = (await tx.select().from(s.organizations).where(eq(s.organizations.id, orgId)).limit(1))[0];
          if (!org) throw notFound("Organization");
          const member = (await tx.select({ id: s.organizationMembers.id }).from(s.organizationMembers).where(and(eq(s.organizationMembers.orgId, orgId), eq(s.organizationMembers.userId, u.id))).limit(1))[0];
          if (!member) throw badRequest("This person is not a member of this organization");
          before = org.status;
          await tx.update(s.organizations).set({ status: input.status }).where(eq(s.organizations.id, orgId));
          entityType = "organization"; entityId = orgId;
          link = org.type === "supplier" ? `/supplier?org=${orgId}` : org.type === "buyer_company" ? `/company?org=${orgId}` : "/provider";
          const owners = await tx.select({ userId: s.organizationMembers.userId }).from(s.organizationMembers).where(and(eq(s.organizationMembers.orgId, orgId), inArray(s.organizationMembers.orgRole, ["owner", "manager"]), eq(s.organizationMembers.status, "active")));
          recipients = [...new Set([u.id, ...owners.map((o) => o.userId).filter((x): x is number => typeof x === "number")])];
          const nm = org.nameAr || org.name, nmEn = org.nameEn || org.name;
          titleAr = on ? `أُعيد تفعيل ${nm}` : `تم إيقاف ${nm}`; titleEn = on ? `${nmEn} is active again` : `${nmEn} is suspended`;
          invalidateMatchCache();
        }
        const bodyAr = on ? input.reason : `${input.reason} — حساباتك الأخرى تعمل كالمعتاد.`;
        const bodyEn = on ? input.reason : `${input.reason} — your other accounts keep working as usual.`;
        await notify(tx, recipients, { type: "account.status", titleAr, titleEn, bodyAr, bodyEn, link, priority: "security" });
        await audit(tx, { actorUserId: a.user.id, actorRole: actorLabel(a), action: `account.${input.status === "active" ? "reactivate" : "suspend"}`, entityType, entityId, reason: input.reason, before: { status: before }, after: { status: input.status, account: input.account } });
        return { ok: true };
      });
    }),

  grantStaffRole: staffProcedure("users.manage").input(z.object({ userId: z.number().int().positive(), role: z.enum(["support", "supervisor", "super_admin"]), grant: z.boolean(), reason: z.string().min(3).max(400) })).mutation(async ({ ctx, input }) => {
    await assertRecentlyConfirmed(ctx); // a sensitive staff action: confirm it is you (10 minutes)
    const a = ctx.actor;
    if (!a.platformAdmin) throw badRequest("Only a platform admin can change staff roles");
    if (input.userId === a.user.id) throw badRequest("You cannot change your own staff role");
    const d = db();
    if (input.grant) {
      await d.execute(sql`INSERT INTO user_roles (id, userId, role, orgId, status) VALUES (${newId()}, ${input.userId}, ${input.role}, NULL, 'active') ON DUPLICATE KEY UPDATE status='active'`);
    } else {
      await d.execute(sql`UPDATE user_roles SET status='suspended' WHERE userId=${input.userId} AND role=${input.role} AND orgId IS NULL`);
    }
    await audit(d, { actorUserId: a.user.id, actorRole: actorLabel(a), action: input.grant ? "staff.grant" : "staff.revoke", entityType: "user", entityId: String(input.userId), reason: input.reason, after: { role: input.role } });
    return { ok: true };
  }),

  /* ------------------------------------------------- staff two-step verification */
  /** Staff and whether each has two-step verification on (names and roles only). */
  staffSecurity: staffProcedure("users.manage").query(async () => {
    const d = db();
    const ids = await staffUserIds(d, ["support", "supervisor", "super_admin"]);
    if (!ids.length) return { staff: [] };
    const [users, roles, on] = await Promise.all([
      d.select({ id: s.users.id, name: s.users.name, accountNo: s.users.accountNo, role: s.users.role, lastSignedIn: s.users.lastSignedIn }).from(s.users).where(inArray(s.users.id, ids)),
      d.select({ userId: s.userRoles.userId, role: s.userRoles.role }).from(s.userRoles).where(and(inArray(s.userRoles.userId, ids), eq(s.userRoles.status, "active"), inArray(s.userRoles.role, ["support", "supervisor", "super_admin"]))),
      totpEnabledUserIds(),
    ]);
    return { staff: users.map((u) => ({ ...u, staffRoles: [...roles.filter((r) => r.userId === u.id).map((r) => String(r.role)), ...(u.role === "admin" ? ["admin"] : [])], totp: on.has(u.id) })) };
  }),

  /** A platform admin resets another staff member's two-step verification (lost phone). */
  resetStaffTotp: staffProcedure("users.manage").input(z.object({ userId: z.number().int().positive(), reason: z.string().trim().min(3).max(400) })).mutation(async ({ ctx, input }) => {
    await assertRecentlyConfirmed(ctx);
    if (!ctx.actor.platformAdmin) throw badRequest("Only a platform admin can reset another staff member's two-step verification");
    if (input.userId === ctx.actor.user.id) throw badRequest("Turn your own verification off from your security page");
    await resetTotpFor(input.userId);
    await audit(db(), { actorUserId: ctx.actor.user.id, actorRole: actorLabel(ctx.actor), action: "auth.totp_reset", entityType: "user", entityId: String(input.userId), reason: input.reason });
    return { ok: true };
  }),

  /** Makes two-step verification compulsory for all staff (or not). Only someone who has it on can turn it on,
   *  so the platform admin cannot lock themselves out. */
  setStaffTotpRequired: staffProcedure("settings.manage").input(z.object({ required: z.boolean(), reason: z.string().trim().min(3).max(400) })).mutation(async ({ ctx, input }) => {
    await assertRecentlyConfirmed(ctx);
    if (!ctx.actor.platformAdmin) throw badRequest("Only a platform admin can change this");
    if (input.required && !(await totpEnabledUserIds()).has(ctx.actor.user.id)) throw badRequest("Turn on your own two-step verification first");
    const d = db();
    const before = (await getSettings()).platform as { requireStaffTotp?: boolean };
    await d.execute(sql`UPDATE system_settings SET value = JSON_SET(value, '$.requireStaffTotp', ${input.required ? sql`true` : sql`false`}) WHERE \`key\` = 'platform' AND JSON_VALID(value)`);
    invalidateSettings();
    await audit(d, { actorUserId: ctx.actor.user.id, actorRole: actorLabel(ctx.actor), action: "settings.staff_totp_required", entityType: "system_setting", entityId: "platform", before: { requireStaffTotp: before.requireStaffTotp === true }, after: { requireStaffTotp: input.required }, reason: input.reason });
    return { ok: true };
  }),

  /* --------------------------------------------------------------- catalog */
  catalog: staffProcedure("catalog.manage").input(z.object({ parentId: z.string().max(26).optional(), q: z.string().max(120).optional() })).query(async ({ input }) => {
    const d = db();
    const conds = [];
    if (input.parentId) conds.push(eq(s.categories.parentId, input.parentId));
    if (input.q) conds.push(textMatch(input.q, s.categories.nameAr, s.categories.nameEn, s.categories.slug));
    const rows = await d.select().from(s.categories).where(conds.length ? and(...conds) : undefined).orderBy(s.categories.level, s.categories.sortOrder).limit(500);
    const counts = await d.execute(sql`SELECT parentId, COUNT(*) c FROM categories GROUP BY parentId`);
    const cm = new Map(((counts as unknown as [Array<{ parentId: string; c: number }>])[0]).map((r) => [r.parentId, Number(r.c)]));
    // usage per category, including its sub-categories (who works in it and what was asked in it),
    // so staff see the impact of a change before disabling or merging
    const grab = async (q: ReturnType<typeof sql>) => ((await d.execute(q)) as unknown as [Array<{ path: string; c: number }>])[0];
    const [prov, reqAll, reqOpen, prod] = rows.length ? await Promise.all([
      grab(sql`SELECT c.path, COUNT(*) c FROM provider_categories x JOIN categories c ON c.id = x.categoryId GROUP BY c.path`),
      grab(sql`SELECT c.path, COUNT(*) c FROM service_requests x JOIN categories c ON c.id = x.categoryId GROUP BY c.path`),
      grab(sql`SELECT c.path, COUNT(*) c FROM service_requests x JOIN categories c ON c.id = x.categoryId WHERE x.status IN ('pending_approval','published','closed','in_progress') GROUP BY c.path`),
      grab(sql`SELECT c.path, COUNT(*) c FROM supplier_products x JOIN categories c ON c.id = x.categoryId GROUP BY c.path`),
    ]) : [[], [], [], []];
    const under = (list: Array<{ path: string; c: number }>, path: string) => list.reduce((n, r) => (r.path === path || r.path.startsWith(`${path}/`) || r.path.startsWith(`${path}.`) ? n + Number(r.c) : n), 0);
    return rows.map((c) => ({ ...c, childCount: cm.get(c.id) ?? 0, providerCount: under(prov, c.path), requestCount: under(reqAll, c.path), openRequestCount: under(reqOpen, c.path), productCount: under(prod, c.path) }));
  }),

  saveCategory: staffProcedure("catalog.manage").input(z.object({ canonicalId: z.string().max(26).nullable().optional(), allowSimilarName: z.boolean().default(false), id: z.string().max(26).optional(), parentId: z.string().max(26).nullable().optional(), slug: z.string().min(2).max(160).regex(/^[a-z0-9-]+$/), nameAr: z.string().min(2).max(200), nameEn: z.string().min(2).max(200), descriptionAr: z.string().max(4000).optional(), descriptionEn: z.string().max(4000).optional(), icon: z.string().max(60).optional(), requiresLicense: z.boolean().default(false), isRegulated: z.boolean().default(false), regulatedReason: z.string().max(300).optional(), isActive: z.boolean().default(true), sortOrder: z.number().int().default(0), licenceAr: z.string().max(400).nullable().optional(), licenceEn: z.string().max(400).nullable().optional(), groupId: z.string().max(26).nullable().optional(), aliases: z.array(z.string().trim().min(1).max(80)).max(40).optional() })).mutation(async ({ ctx, input }) => {
    const a = ctx.actor;
    const d = db();
    return d.transaction(async (tx) => {
      let level = 1, path = input.slug;
      if (input.id && input.parentId === input.id) throw badRequest("A category cannot be its own parent");
      if (input.parentId) {
        const parent = (await tx.select().from(s.categories).where(eq(s.categories.id, input.parentId)).limit(1))[0];
        if (!parent) throw badRequest("Parent category not found");
        if (parent.level >= 3) throw badRequest("Maximum depth is 3");
        if (input.id) {
          const current = (await tx.select({ path: s.categories.path }).from(s.categories).where(eq(s.categories.id, input.id)).limit(1))[0];
          if (!current) throw notFound("Category");
          if (parent.id === input.id || parent.path === current.path || parent.path.startsWith(`${current.path}/`) || parent.path.startsWith(`${current.path}.`)) throw badRequest("A category cannot be moved below itself or its descendant");
        }
        level = parent.level + 1;
        path = `${parent.path}/${input.slug}`;
      }
      // editing in place (same parent): the category keeps its path (taxonomy paths such as 01.05.01 stay stable)
      if (input.id) {
        const current = (await tx.select({ path: s.categories.path, parentId: s.categories.parentId }).from(s.categories).where(eq(s.categories.id, input.id)).limit(1))[0];
        if (current && (current.parentId ?? null) === (input.parentId ?? null)) path = current.path;
      }
      if (input.requiresLicense && !(input.licenceAr?.trim() && input.licenceEn?.trim())) throw badRequest("Say which licence is needed, in Arabic and English");
      // duplicates: the same service name twice is refused unless it is saved as a link to the existing service,
      // or staff confirm the scope is different
      if (input.canonicalId) {
        const target = (await tx.select().from(s.categories).where(eq(s.categories.id, input.canonicalId)).limit(1))[0];
        if (!target || target.id === input.id) throw badRequest("Choose an existing service to link to");
        if (target.canonicalId) throw badRequest("Link to the original service, not to another link");
        if (input.id && (await tx.select({ id: s.categories.id }).from(s.categories).where(eq(s.categories.parentId, input.id)).limit(1)).length) throw badRequest("A category with sub-items cannot be a link");
      } else if (!input.allowSimilarName) {
        const keyAr = catalogNameKey(input.nameAr), keyEn = catalogNameKey(input.nameEn);
        const others = await tx.select({ id: s.categories.id, nameAr: s.categories.nameAr, nameEn: s.categories.nameEn, path: s.categories.path, canonicalId: s.categories.canonicalId }).from(s.categories).where(eq(s.categories.isActive, true));
        const dup = others.find((o) => o.id !== input.id && !o.canonicalId && (catalogNameKey(o.nameAr) === keyAr || catalogNameKey(o.nameEn) === keyEn));
        if (dup) throw badRequest(`DUPLICATE_SERVICE:${dup.id}: "${dup.nameEn}" already exists (${dup.path}). Link to it, or confirm that the scope is different.`);
      }
      const vals = { ...(input.canonicalId !== undefined ? { canonicalId: input.canonicalId } : {}), parentId: input.parentId ?? null, level, path, slug: input.slug, nameAr: input.nameAr, nameEn: input.nameEn, descriptionAr: input.descriptionAr ?? null, descriptionEn: input.descriptionEn ?? null, icon: input.icon ?? null, requiresLicense: input.requiresLicense, isRegulated: input.isRegulated, regulatedReason: input.isRegulated ? input.regulatedReason ?? null : null, isActive: input.isActive, sortOrder: input.sortOrder,
        ...(input.licenceAr !== undefined ? { licenceAr: input.requiresLicense ? input.licenceAr : null } : {}), ...(input.licenceEn !== undefined ? { licenceEn: input.requiresLicense ? input.licenceEn : null } : {}),
        ...(input.groupId !== undefined ? { groupId: level === 1 ? input.groupId : null } : {}), ...(input.aliases !== undefined ? { aliases: input.aliases.length ? [...new Set(input.aliases)] : null } : {}) };
      let id = input.id;
      if (id) {
        const before = (await tx.select().from(s.categories).where(eq(s.categories.id, id)).limit(1))[0];
        if (!before) throw notFound("Category");
        await tx.update(s.categories).set(vals).where(eq(s.categories.id, id));
        // keep descendants' path in sync
        if (before.path !== path) {
          const desc = await tx.execute(sql`SELECT id, path FROM categories WHERE path LIKE ${before.path + "/%"}`);
          for (const r of (desc as unknown as [Array<{ id: string; path: string }>])[0]) await tx.update(s.categories).set({ path: path + r.path.slice(before.path.length) }).where(eq(s.categories.id, r.id));
        }
        await audit(tx, { actorUserId: a.user.id, actorRole: actorLabel(a), action: "catalog.update", entityType: "category", entityId: id, before, after: vals });
      } else {
        id = newId();
        await tx.insert(s.categories).values({ id, ...vals });
        await audit(tx, { actorUserId: a.user.id, actorRole: actorLabel(a), action: "catalog.create", entityType: "category", entityId: id, after: vals });
      }
      invalidateCatalog();
      return { id };
    });
  }),

  /** Move a category one place up or down among its siblings (sortOrder is renumbered 10, 20, 30…). */
  reorderCategory: staffProcedure("catalog.manage").input(z.object({ id: z.string().max(26), direction: z.enum(["up", "down"]) })).mutation(async ({ ctx, input }) => {
    const d = db();
    return d.transaction(async (tx) => {
      const cat = (await tx.select().from(s.categories).where(eq(s.categories.id, input.id)).limit(1))[0];
      if (!cat) throw notFound("Category");
      const sibs = await tx.select({ id: s.categories.id }).from(s.categories).where(cat.parentId ? eq(s.categories.parentId, cat.parentId) : isNull(s.categories.parentId)).orderBy(asc(s.categories.sortOrder), asc(s.categories.nameEn));
      const i = sibs.findIndex((x) => x.id === cat.id);
      const j = input.direction === "up" ? i - 1 : i + 1;
      if (i < 0 || j < 0 || j >= sibs.length) return { ok: true, moved: false };
      [sibs[i], sibs[j]] = [sibs[j], sibs[i]];
      for (let k = 0; k < sibs.length; k++) await tx.update(s.categories).set({ sortOrder: (k + 1) * 10 }).where(eq(s.categories.id, sibs[k].id));
      await audit(tx, { actorUserId: ctx.actor.user.id, actorRole: actorLabel(ctx.actor), action: "catalog.reorder", entityType: "category", entityId: cat.id, after: { direction: input.direction } });
      invalidateCatalog();
      return { ok: true, moved: true };
    });
  }),

  /** Enable or disable a category. Nothing is deleted: requests and specialists keep their category. */
  setCategoryActive: staffProcedure("catalog.manage").input(z.object({ id: z.string().max(26), isActive: z.boolean() })).mutation(async ({ ctx, input }) => {
    const d = db();
    const cat = (await d.select().from(s.categories).where(eq(s.categories.id, input.id)).limit(1))[0];
    if (!cat) throw notFound("Category");
    await d.update(s.categories).set({ isActive: input.isActive }).where(eq(s.categories.id, cat.id));
    await audit(d, { actorUserId: ctx.actor.user.id, actorRole: actorLabel(ctx.actor), action: input.isActive ? "catalog.enable" : "catalog.disable", entityType: "category", entityId: cat.id, before: { isActive: cat.isActive }, after: { isActive: input.isActive } });
    invalidateCatalog();
    invalidateMatchCache();
    return { ok: true };
  }),

  /**
   * Archive a category: hidden from every new choice (requests, specialties, search) and kept, with the records that
   * use it, for history. Never deleted. Restoring brings it back as it was.
   */
  archiveCategory: staffProcedure("catalog.manage").input(z.object({ id: z.string().max(26), archived: z.boolean(), reason: z.string().trim().max(300).optional() })).mutation(async ({ ctx, input }) => {
    const d = db();
    const cat = (await d.select().from(s.categories).where(eq(s.categories.id, input.id)).limit(1))[0];
    if (!cat) throw notFound("Category");
    if (input.archived && (!input.reason || input.reason.length < 3)) throw badRequest("Say why the category is archived");
    const after = input.archived ? { isActive: false, archivedAt: new Date(), archivedReason: input.reason ?? null } : { isActive: true, archivedAt: null, archivedReason: null };
    await d.update(s.categories).set(after).where(eq(s.categories.id, cat.id));
    await audit(d, { actorUserId: ctx.actor.user.id, actorRole: actorLabel(ctx.actor), action: input.archived ? "catalog.archive" : "catalog.unarchive", entityType: "category", entityId: cat.id, before: { isActive: cat.isActive, archivedAt: cat.archivedAt }, after });
    invalidateCatalog();
    invalidateMatchCache();
    return { ok: true };
  }),

  /** The 12 display groups (names, icon, order, on/off) and the sections in each. */
  categoryGroups: staffProcedure("catalog.manage").query(async () => {
    const d = db();
    const groups = await d.select().from(s.categoryGroups).orderBy(asc(s.categoryGroups.sortOrder));
    const sections = await d.select({ id: s.categories.id, nameAr: s.categories.nameAr, nameEn: s.categories.nameEn, groupId: s.categories.groupId, isActive: s.categories.isActive }).from(s.categories).where(eq(s.categories.level, 1));
    return groups.map((g) => ({ ...g, sections: sections.filter((c) => c.groupId === g.id) })).concat(
      [{ id: "", key: "", nameAr: "بلا مجموعة", nameEn: "No group", icon: null, sortOrder: 999, isActive: true, createdAt: new Date(0), updatedAt: new Date(0), sections: sections.filter((c) => !c.groupId || !groups.some((g) => g.id === c.groupId)) }].filter((x) => x.sections.length),
    );
  }),
  saveCategoryGroup: staffProcedure("catalog.manage").input(z.object({ id: z.string().max(26).optional(), key: z.string().trim().min(2).max(40).regex(/^[a-z0-9_-]+$/).optional(), nameAr: z.string().trim().min(2).max(200), nameEn: z.string().trim().min(2).max(200), icon: z.string().max(60).nullable().optional(), sortOrder: z.number().int().min(0).max(999).default(0), isActive: z.boolean().default(true) })).mutation(async ({ ctx, input }) => {
    const d = db();
    let id = input.id;
    const vals = { nameAr: input.nameAr, nameEn: input.nameEn, icon: input.icon ?? null, sortOrder: input.sortOrder, isActive: input.isActive };
    if (id) {
      const before = (await d.select().from(s.categoryGroups).where(eq(s.categoryGroups.id, id)).limit(1))[0];
      if (!before) throw notFound("Group");
      await d.update(s.categoryGroups).set(vals).where(eq(s.categoryGroups.id, id));
      await audit(d, { actorUserId: ctx.actor.user.id, actorRole: actorLabel(ctx.actor), action: "catalog.group_update", entityType: "category_group", entityId: id, before, after: vals });
    } else {
      if (!input.key) throw badRequest("Give the group a short key");
      id = newId();
      await d.insert(s.categoryGroups).values({ id, key: input.key, ...vals });
      await audit(d, { actorUserId: ctx.actor.user.id, actorRole: actorLabel(ctx.actor), action: "catalog.group_create", entityType: "category_group", entityId: id, after: vals });
    }
    invalidateCatalog();
    return { id };
  }),
  /** Put a section in a display group. */
  setSectionGroup: staffProcedure("catalog.manage").input(z.object({ categoryId: z.string().max(26), groupId: z.string().max(26).nullable() })).mutation(async ({ ctx, input }) => {
    const d = db();
    const cat = (await d.select().from(s.categories).where(eq(s.categories.id, input.categoryId)).limit(1))[0];
    if (!cat) throw notFound("Category");
    if (cat.level !== 1) throw badRequest("Only a main section belongs to a group");
    if (input.groupId && !(await d.select({ id: s.categoryGroups.id }).from(s.categoryGroups).where(eq(s.categoryGroups.id, input.groupId)).limit(1)).length) throw notFound("Group");
    await d.update(s.categories).set({ groupId: input.groupId }).where(eq(s.categories.id, cat.id));
    await audit(d, { actorUserId: ctx.actor.user.id, actorRole: actorLabel(ctx.actor), action: "catalog.section_group", entityType: "category", entityId: cat.id, before: { groupId: cat.groupId }, after: { groupId: input.groupId } });
    invalidateCatalog();
    return { ok: true };
  }),

  /** «Didn't find it?» descriptions and the category the platform suggested, for staff to review. */
  categorySuggestions: staffProcedure("catalog.manage").input(z.object({ status: z.enum(["pending", "accepted", "added", "rejected"]).default("pending") })).query(async ({ input }) => {
    const d = db();
    const rows = await d.select().from(s.categorySuggestions).where(eq(s.categorySuggestions.status, input.status)).orderBy(desc(s.categorySuggestions.createdAt)).limit(200);
    const ids = [...new Set(rows.flatMap((r) => [r.suggestedCategoryId, r.resolvedCategoryId]).filter((x): x is string => Boolean(x)))];
    const cats = ids.length ? await d.select({ id: s.categories.id, nameAr: s.categories.nameAr, nameEn: s.categories.nameEn, path: s.categories.path }).from(s.categories).where(inArray(s.categories.id, ids)) : [];
    const byId = new Map(cats.map((c) => [c.id, c]));
    const [counts] = (await d.execute(sql`SELECT status, COUNT(*) c FROM category_suggestions GROUP BY status`)) as unknown as [Array<{ status: string; c: number }>];
    return { counts: Object.fromEntries(counts.map((r) => [r.status, Number(r.c)])), items: rows.map((r) => ({ ...r, suggested: r.suggestedCategoryId ? byId.get(r.suggestedCategoryId) ?? null : null, resolved: r.resolvedCategoryId ? byId.get(r.resolvedCategoryId) ?? null : null })) };
  }),
  /** accepted: the suggested (or another existing) category fits; added: staff added a specialty for it; rejected: not a need for the platform. */
  resolveCategorySuggestion: staffProcedure("catalog.manage").input(z.object({ id: z.string().max(26), status: z.enum(["accepted", "added", "rejected"]), categoryId: z.string().max(26).nullable().optional() })).mutation(async ({ ctx, input }) => {
    const d = db();
    const row = (await d.select().from(s.categorySuggestions).where(eq(s.categorySuggestions.id, input.id)).limit(1))[0];
    if (!row) throw notFound("Suggestion");
    const categoryId = input.status === "rejected" ? null : input.categoryId ?? row.suggestedCategoryId;
    if (input.status !== "rejected" && !categoryId) throw badRequest("Choose the category that fits");
    await d.update(s.categorySuggestions).set({ status: input.status, resolvedCategoryId: categoryId, reviewedBy: ctx.actor.user.id, reviewedAt: new Date() }).where(eq(s.categorySuggestions.id, row.id));
    await audit(d, { actorUserId: ctx.actor.user.id, actorRole: actorLabel(ctx.actor), action: "catalog.suggestion_" + input.status, entityType: "category_suggestion", entityId: row.id, after: { categoryId } });
    return { ok: true };
  }),

  /** Smart-matching rules (system_settings "matching.rules"). */
  matchingRules: staffProcedure("catalog.manage").query(async () => ({ ...DEFAULT_MATCH_RULES, ...(await loadMatchRules(db())) })),
  saveMatchingRules: staffProcedure("catalog.manage").input(z.object({ requireVerified: z.boolean(), keywordWeight: z.number().int().min(0).max(50), primaryWeight: z.number().int().min(0).max(50), capacityPenalty: z.number().int().min(0).max(50) })).mutation(async ({ ctx, input }) => {
    const d = db();
    const before = (await d.select().from(s.systemSettings).where(eq(s.systemSettings.key, "matching.rules")).limit(1))[0];
    if (before) await d.update(s.systemSettings).set({ value: input, updatedByUserId: ctx.actor.user.id }).where(eq(s.systemSettings.key, "matching.rules"));
    else await d.insert(s.systemSettings).values({ key: "matching.rules", value: input, updatedByUserId: ctx.actor.user.id });
    await audit(d, { actorUserId: ctx.actor.user.id, actorRole: actorLabel(ctx.actor), action: "matching.rules_update", entityType: "system_setting", entityId: "matching.rules", before: before?.value ?? null, after: input });
    invalidateMatchCache();
    return { ok: true };
  }),

  /** Merge: move all children of `fromId` under `intoId` and deactivate the source. Leaves become children of the target. */
  mergeCategory: staffProcedure("catalog.manage").input(z.object({ fromId: z.string().max(26), intoId: z.string().max(26), reason: z.string().min(3).max(400) })).mutation(async ({ ctx, input }) => {
    await assertRecentlyConfirmed(ctx); // a sensitive staff action: confirm it is you (10 minutes)
    if (input.fromId === input.intoId) throw badRequest("Choose a different target");
    const a = ctx.actor;
    const d = db();
    return d.transaction(async (tx) => {
      const from = (await tx.select().from(s.categories).where(eq(s.categories.id, input.fromId)).limit(1))[0];
      const into = (await tx.select().from(s.categories).where(eq(s.categories.id, input.intoId)).limit(1))[0];
      if (!from || !into) throw notFound("Category");
      if (into.path === from.path || into.path.startsWith(`${from.path}/`)) throw badRequest("A category cannot be merged into its own descendant");
      const kids = await tx.select().from(s.categories).where(eq(s.categories.parentId, from.id));
      if (kids.length && into.level >= 3) throw badRequest("Maximum depth is 3");
      for (const k of kids) {
        const newPath = `${into.path}/${k.slug}`;
        await tx.update(s.categories).set({ parentId: into.id, level: into.level + 1, path: newPath }).where(eq(s.categories.id, k.id));
        // grandchildren keep their place under the moved child
        const desc = await tx.execute(sql`SELECT id, path FROM categories WHERE path LIKE ${k.path + "/%"}`);
        for (const r of (desc as unknown as [Array<{ id: string; path: string }>])[0]) await tx.update(s.categories).set({ path: newPath + r.path.slice(k.path.length), level: into.level + 2 }).where(eq(s.categories.id, r.id));
      }
      await tx.update(s.serviceRequests).set({ categoryId: into.id }).where(eq(s.serviceRequests.categoryId, from.id));
      await tx.update(s.supplierProducts).set({ categoryId: into.id }).where(eq(s.supplierProducts.categoryId, from.id));
      // specialists follow the merge (keeping their attributes); a provider already in the target keeps its own row
      await tx.execute(sql`UPDATE provider_categories pc LEFT JOIN provider_categories t ON t.providerProfileId = pc.providerProfileId AND t.categoryId = ${into.id} SET pc.categoryId = ${into.id} WHERE pc.categoryId = ${from.id} AND t.id IS NULL`);
      await tx.execute(sql`DELETE FROM provider_categories WHERE categoryId = ${from.id}`);
      invalidateMatchCache();
      await tx.update(s.categories).set({ isActive: false }).where(eq(s.categories.id, from.id));
      await audit(tx, { actorUserId: a.user.id, actorRole: actorLabel(a), action: "catalog.merge", entityType: "category", entityId: from.id, reason: input.reason, after: { into: into.id, moved: kids.length } });
      invalidateCatalog();
      return { ok: true, moved: kids.length };
    });
  }),

  /* ---------------------------------------------------------- flags & settings */
  flags: staffProcedure("flags.manage").query(async () => {
    const rows = await db().select().from(s.featureFlags);
    return rows.map((f) => ({ ...f, externalRequirement: FLAG_EXTERNAL_REQUIREMENTS[f.key] ?? null })).sort((a, b) => a.key.localeCompare(b.key));
  }),

  setFlag: staffProcedure("flags.manage").input(z.object({ key: z.string().max(60), enabled: z.boolean(), reason: z.string().min(3).max(400) })).mutation(async ({ ctx, input }) => {
    await assertRecentlyConfirmed(ctx); // a sensitive staff action: confirm it is you (10 minutes)
    const a = ctx.actor;
    if (!a.platformAdmin) throw badRequest("Only a platform admin can toggle feature flags");
    const d = db();
    const f = (await d.select().from(s.featureFlags).where(eq(s.featureFlags.key, input.key)).limit(1))[0];
    if (!f) throw notFound("Flag");
    if (input.enabled && f.key === FLAGS.paymentsEscrow) throw badRequest("Escrow is not available: LabiBid does not hold funds");
    if (input.enabled && f.key === FLAGS.phoneLogin && !smsSendingConfigured()) throw badRequest(`Phone sign-in cannot be enabled until the server is configured: missing ${missingSmsSettings().join(", ")}`);
    if (input.enabled && f.key === FLAGS.emailProvider && !emailSendingConfigured()) throw badRequest(`Email cannot be enabled until the server is configured: missing ${missingEmailSettings().join(", ")}`);
    await d.update(s.featureFlags).set({ enabled: input.enabled, updatedByUserId: a.user.id }).where(eq(s.featureFlags.key, f.key));
    invalidateFlags();
    await audit(d, { actorUserId: a.user.id, actorRole: actorLabel(a), action: "flag.set", entityType: "feature_flag", entityId: f.key, reason: input.reason, before: { enabled: f.enabled }, after: { enabled: input.enabled } });
    return { ok: true };
  }),

  settings: staffProcedure("settings.manage").query(async () => {
    const rows = await db().select().from(s.systemSettings);
    return rows;
  }),

  /** Raise or lower how many buyer companies / merchants one person may own (null = platform defaults). */
  setAccountLimits: staffProcedure("users.manage").input(z.object({ userId: z.number().int(), buyerCompanies: z.number().int().min(0).max(50).nullable(), merchants: z.number().int().min(0).max(50).nullable() })).mutation(async ({ ctx, input }) => {
    await assertRecentlyConfirmed(ctx); // a sensitive staff action: confirm it is you (10 minutes)
    const d = db();
    const u = (await d.select({ id: s.users.id, accountLimits: s.users.accountLimits }).from(s.users).where(eq(s.users.id, input.userId)).limit(1))[0];
    if (!u) throw notFound("User");
    const next = { ...(input.buyerCompanies === null ? {} : { buyerCompanies: input.buyerCompanies }), ...(input.merchants === null ? {} : { merchants: input.merchants }) };
    await d.update(s.users).set({ accountLimits: Object.keys(next).length ? next : null }).where(eq(s.users.id, u.id));
    await audit(d, { actorUserId: ctx.actor.user.id, actorRole: actorLabel(ctx.actor), action: "user.accountLimits", entityType: "user", entityId: String(u.id), before: u.accountLimits ?? null, after: next });
    return { ok: true };
  }),

  saveSettings: staffProcedure("settings.manage").input(z.object({ key: z.enum(["brand", "platform"]), value: z.record(z.string(), z.unknown()) })).mutation(async ({ ctx, input }) => {
    await assertRecentlyConfirmed(ctx); // a sensitive staff action: confirm it is you (10 minutes)
    const a = ctx.actor;
    const d = db();
    const before = (await d.select().from(s.systemSettings).where(eq(s.systemSettings.key, input.key)).limit(1))[0];
    const value = JSON.stringify(input.value).length > 8000 ? (() => { throw badRequest("Settings value is too large"); })() : input.value;
    await d.execute(sql`INSERT INTO system_settings (\`key\`, value, updatedByUserId) VALUES (${input.key}, ${JSON.stringify(value)}, ${a.user.id}) ON DUPLICATE KEY UPDATE value=VALUES(value), updatedByUserId=VALUES(updatedByUserId)`);
    // one default language for the whole platform: the brand and platform settings never disagree
    const loc = (value as Record<string, unknown>).defaultLocale;
    if (loc === "ar" || loc === "en") {
      const other = input.key === "brand" ? "platform" : "brand";
      await d.execute(sql`UPDATE system_settings SET value = JSON_SET(value, '$.defaultLocale', ${loc}) WHERE \`key\` = ${other} AND JSON_VALID(value)`);
    }
    invalidateSettings();
    await audit(d, { actorUserId: a.user.id, actorRole: actorLabel(a), action: "settings.save", entityType: "settings", entityId: input.key, before: before?.value ?? null, after: value });
    return { ok: true };
  }),

  /* ------------------------------------------------------------------- CMS */
  cmsPages: staffProcedure("settings.manage").query(async () => {
    const d = db();
    const pages = await d.select().from(s.cmsPages).orderBy(s.cmsPages.sortOrder);
    // terms / privacy: how many people accepted the current version
    const counts = await d.select({ slug: s.termsAcceptances.slug, version: s.termsAcceptances.version, n: sql<number>`COUNT(*)` }).from(s.termsAcceptances).groupBy(s.termsAcceptances.slug, s.termsAcceptances.version);
    const { ACCEPT_SLUGS } = await import("./legal");
    return pages.map((p) => ({ ...p, needsAcceptance: (ACCEPT_SLUGS as readonly string[]).includes(p.slug), acceptedCurrent: Number(counts.find((c) => c.slug === p.slug && c.version === p.acceptVersion)?.n ?? 0) }));
  }),
  saveCmsPage: staffProcedure("settings.manage").input(z.object({ id: z.string().max(26), titleAr: z.string().min(2).max(200), titleEn: z.string().min(2).max(200), bodyAr: z.string().max(100000), bodyEn: z.string().max(100000), isPublished: z.boolean(), needsLegalReview: z.boolean(), requireNewAcceptance: z.boolean().optional() })).mutation(async ({ ctx, input }) => {
    const d = db();
    const p = (await d.select().from(s.cmsPages).where(eq(s.cmsPages.id, input.id)).limit(1))[0];
    if (!p) throw notFound("Page");
    const { ACCEPT_SLUGS } = await import("./legal");
    // a substantive change to the terms or the privacy policy: everyone accepts the new version at their next visit
    const bump = Boolean(input.requireNewAcceptance) && (ACCEPT_SLUGS as readonly string[]).includes(p.slug);
    if (input.requireNewAcceptance && !bump) throw badRequest("Only the terms and the privacy policy ask for acceptance");
    await d.update(s.cmsPages).set({ titleAr: input.titleAr, titleEn: input.titleEn, bodyAr: input.bodyAr, bodyEn: input.bodyEn, isPublished: input.isPublished, needsLegalReview: input.needsLegalReview, ...(bump ? { acceptVersion: p.acceptVersion + 1 } : {}) }).where(eq(s.cmsPages.id, p.id));
    await audit(d, { actorUserId: ctx.actor.user.id, actorRole: actorLabel(ctx.actor), action: "cms.update", entityType: "cms_page", entityId: p.id, after: { titleEn: input.titleEn, isPublished: input.isPublished, ...(bump ? { acceptVersion: p.acceptVersion + 1 } : {}) } });
    return { ok: true };
  }),
  faq: staffProcedure("settings.manage").query(async () => db().select().from(s.faqEntries).orderBy(s.faqEntries.sortOrder)),
  saveFaq: staffProcedure("settings.manage").input(z.object({ id: z.string().max(26).optional(), questionAr: z.string().min(3).max(400), questionEn: z.string().min(3).max(400), answerAr: z.string().min(3).max(4000), answerEn: z.string().min(3).max(4000), sortOrder: z.number().int().default(0), isPublished: z.boolean().default(true) })).mutation(async ({ input }) => {
    const d = db();
    if (input.id) await d.update(s.faqEntries).set({ questionAr: input.questionAr, questionEn: input.questionEn, answerAr: input.answerAr, answerEn: input.answerEn, sortOrder: input.sortOrder, isPublished: input.isPublished }).where(eq(s.faqEntries.id, input.id));
    else await d.insert(s.faqEntries).values({ id: newId(), questionAr: input.questionAr, questionEn: input.questionEn, answerAr: input.answerAr, answerEn: input.answerEn, sortOrder: input.sortOrder, isPublished: input.isPublished });
    return { ok: true };
  }),
  deleteFaq: staffProcedure("settings.manage").input(z.object({ id: z.string().max(26) })).mutation(async ({ input }) => {
    await db().delete(s.faqEntries).where(eq(s.faqEntries.id, input.id));
    return { ok: true };
  }),

  /* ----------------------------------------------------------------- audit */
  audit: staffProcedure("audit.view").input(pageInput.extend(auditFilter)).query(async ({ input }) => {
    const d = db();
    const where = auditWhere(input);
    const total = Number(((await d.execute(sql`SELECT COUNT(*) c FROM audit_logs WHERE ${where ?? sql`1=1`}`)) as unknown as [Array<{ c: number }>])[0][0]?.c ?? 0);
    const rows = await d.select().from(s.auditLogs).where(where).orderBy(desc(s.auditLogs.createdAt)).limit(input.pageSize).offset((input.page - 1) * input.pageSize);
    return paged(await withActorNames(rows), total, input);
  }),

  /** Every row that matches the filters (up to 5,000, newest first), for a full export instead of one page. */
  auditExport: staffProcedure("audit.view").input(z.object(auditFilter)).query(async ({ input }) => {
    const rows = await db().select().from(s.auditLogs).where(auditWhere(input)).orderBy(desc(s.auditLogs.createdAt)).limit(5000);
    return { items: await withActorNames(rows), capped: rows.length >= 5000 };
  }),

  /**
   * One person's activity in time order: what they did (audit log), what staff did to them, sign-ins and sign-outs
   * by device, requests they published and offers they sent. Read-only; IPs stay masked as stored.
   * Pages backwards with `before` (the time of the last row shown).
   */
  userTimeline: staffProcedure("audit.view").input(z.object({ userId: z.number().int().positive(), before: z.date().optional(), limit: z.number().int().min(10).max(100).default(40) })).query(async ({ input }) => {
    const d = db();
    const u = (await d.select({ id: s.users.id, name: s.users.name, accountNo: s.users.accountNo, status: s.users.status, createdAt: s.users.createdAt }).from(s.users).where(eq(s.users.id, input.userId)).limit(1))[0];
    if (!u) throw notFound("User");
    const before = input.before ?? new Date(Date.now() + 60_000);
    const n = input.limit;
    type Ev = { at: Date; kind: "audit" | "staff" | "session" | "request" | "quote" | "joined"; action: string; ref?: string | null; title?: string | null; detail?: string | null; link?: string | null; byStaff?: boolean };
    const [mine, aboutMe, sessions, requests, quotes] = await Promise.all([
      d.select().from(s.auditLogs).where(and(eq(s.auditLogs.actorUserId, u.id), lt(s.auditLogs.createdAt, before))).orderBy(desc(s.auditLogs.createdAt)).limit(n),
      d.select().from(s.auditLogs).where(and(eq(s.auditLogs.entityType, "user"), eq(s.auditLogs.entityId, String(u.id)), ne(s.auditLogs.actorUserId, u.id), lt(s.auditLogs.createdAt, before))).orderBy(desc(s.auditLogs.createdAt)).limit(n),
      d.select().from(s.userSessions).where(and(eq(s.userSessions.userId, u.id), lt(s.userSessions.createdAt, before))).orderBy(desc(s.userSessions.createdAt)).limit(n),
      d.select({ id: s.serviceRequests.id, ref: s.serviceRequests.requestNo, title: s.serviceRequests.title, status: s.serviceRequests.status, at: s.serviceRequests.publishedAt })
        .from(s.serviceRequests).where(and(sql`COALESCE(${s.serviceRequests.createdByUserId}, ${s.serviceRequests.buyerUserId}) = ${u.id}`, isNotNull(s.serviceRequests.publishedAt), lt(s.serviceRequests.publishedAt, before)))
        .orderBy(desc(s.serviceRequests.publishedAt)).limit(n),
      d.select({ id: s.quotations.id, ref: s.quotations.quoteNo, requestId: s.quotations.requestId, title: s.serviceRequests.title, status: s.quotations.status, at: s.quotations.submittedAt })
        .from(s.quotations).innerJoin(s.serviceRequests, eq(s.serviceRequests.id, s.quotations.requestId))
        .where(and(eq(s.quotations.providerUserId, u.id), isNotNull(s.quotations.submittedAt), lt(s.quotations.submittedAt, before)))
        .orderBy(desc(s.quotations.submittedAt)).limit(n),
    ]);
    const evs: Ev[] = [
      // sign-ins come from the sessions table, and published requests / sent offers from their own tables
      ...mine.filter((a) => !["auth.login", "request.publish", "request.published", "quote.submitted", "quote.submit"].includes(a.action)).map((a) => ({ at: a.createdAt, kind: "audit" as const, action: a.action, ref: a.entityId, title: a.entityType, detail: a.reason })),
      ...aboutMe.map((a) => ({ at: a.createdAt, kind: "staff" as const, action: a.action, ref: a.actorUserId ? String(a.actorUserId) : null, title: a.actorRole, detail: a.reason, byStaff: true })),
      ...sessions.map((r) => ({ at: r.createdAt, kind: "session" as const, action: "session.start", title: r.userAgent, detail: [r.method, r.ipMasked].filter(Boolean).join(" · ") })),
      ...sessions.filter((r) => r.revokedAt && r.revokedAt < before).map((r) => ({ at: r.revokedAt!, kind: "session" as const, action: `session.end.${r.revokedReason ?? "revoked"}`, title: r.userAgent, detail: r.method })),
      ...requests.map((r) => ({ at: r.at!, kind: "request" as const, action: "request.published", ref: r.ref, title: r.title, detail: r.status, link: `/admin/requests?q=${encodeURIComponent(r.ref ?? r.id)}` })),
      ...quotes.map((q) => ({ at: q.at!, kind: "quote" as const, action: "quote.submitted", ref: q.ref, title: q.title, detail: q.status })),
    ];
    if (u.createdAt < before) evs.push({ at: u.createdAt, kind: "joined", action: "user.joined" });
    evs.sort((a, b) => b.at.getTime() - a.at.getTime());
    const items = evs.slice(0, n);
    // more exist when any source filled its page, or the merge cut rows off
    const more = evs.length > n || [mine, aboutMe, sessions, requests, quotes].some((x) => x.length === n);
    return { user: u, items, nextBefore: more && items.length ? items[items.length - 1].at : null };
  }),

  /* ------------------------------------------------------- moderation & tickets */
  moderation: staffProcedure("moderation.manage").input(pageInput.extend({ status: z.enum(["open", "investigating", "actioned", "dismissed", "all"]).default("open") })).query(async ({ input }) => {
    const d = db();
    const where = input.status === "all" ? undefined : eq(s.moderationReports.status, input.status);
    const total = Number(((await d.execute(sql`SELECT COUNT(*) c FROM moderation_reports WHERE ${where ?? sql`1=1`}`)) as unknown as [Array<{ c: number }>])[0][0]?.c ?? 0);
    const rows = await d.select().from(s.moderationReports).where(where).orderBy(desc(s.moderationReports.createdAt)).limit(input.pageSize).offset((input.page - 1) * input.pageSize);
    return paged(await withModerationTargets(rows), total, input);
  }),

  resolveModeration: staffProcedure("moderation.manage").input(z.object({ reportId: z.string().max(26), action: z.enum(["dismiss", "hide", "remove", "warn"]), resolution: z.string().min(3).max(400) })).mutation(async ({ ctx, input }) => {
    const d = db();
    return d.transaction(async (tx) => {
      const r = (await tx.select().from(s.moderationReports).where(eq(s.moderationReports.id, input.reportId)).limit(1))[0];
      if (!r) throw notFound("Report");
      let targetUserId: number | null = null;
      if (r.targetType === "review") {
        const rv = (await tx.select().from(s.reviews).where(eq(s.reviews.id, r.targetId)).limit(1))[0];
        if (rv) {
          if (input.action === "hide" || input.action === "remove") {
            await tx.update(s.reviews).set({ status: input.action === "remove" ? "removed" : "hidden", moderationNote: input.resolution }).where(eq(s.reviews.id, rv.id));
            if (rv.targetType === "provider" && rv.status === "published") await tx.update(s.providerProfiles).set({ ratingSum: sql`GREATEST(0, ${s.providerProfiles.ratingSum} - ${rv.rating})`, reviewCount: sql`GREATEST(0, ${s.providerProfiles.reviewCount} - 1)` }).where(eq(s.providerProfiles.userId, rv.targetUserId));
          }
          targetUserId = rv.authorUserId;
        }
      } else if (r.subjectType && r.subjectId && (input.action === "hide" || input.action === "remove")) {
        // a «حارتي» item: taken down (its author is the report's target user)
        if (r.subjectType === "hood_listing") await tx.update(s.hoodListings).set({ status: "removed", removedReason: input.resolution.slice(0, 200) }).where(eq(s.hoodListings.id, r.subjectId));
        else if (r.subjectType === "hood_question") await tx.update(s.hoodQuestions).set({ status: "removed", removedReason: input.resolution.slice(0, 200) }).where(eq(s.hoodQuestions.id, r.subjectId));
        else if (r.subjectType === "hood_answer") await tx.update(s.hoodAnswers).set({ status: "removed" }).where(eq(s.hoodAnswers.id, r.subjectId));
        targetUserId = Number(r.targetId) || null;
      } else if (r.subjectType && r.subjectId && input.action === "dismiss") {
        // reports dismissed: an item hidden only because of reports comes back
        const AUTO = "Hidden after neighbours' reports, until the team reviews it";
        if (r.subjectType === "hood_listing") await tx.update(s.hoodListings).set({ status: "active", removedReason: null }).where(and(eq(s.hoodListings.id, r.subjectId), eq(s.hoodListings.removedReason, AUTO)));
        else if (r.subjectType === "hood_question") await tx.update(s.hoodQuestions).set({ status: "open", removedReason: null }).where(and(eq(s.hoodQuestions.id, r.subjectId), eq(s.hoodQuestions.removedReason, AUTO)));
      } else if (r.targetType === "message") {
        const m = (await tx.select().from(s.messages).where(eq(s.messages.id, r.targetId)).limit(1))[0];
        if (m) {
          if (input.action === "hide" || input.action === "remove") await tx.update(s.messages).set({ body: "[removed by moderation]", contactBlocked: true, blockReason: "Removed by moderation" }).where(eq(s.messages.id, m.id));
          targetUserId = m.senderUserId;
        }
      }
      await tx.update(s.moderationReports).set({ status: input.action === "dismiss" ? "dismissed" : "actioned", handledByUserId: ctx.actor.user.id, resolution: input.resolution }).where(eq(s.moderationReports.id, r.id));
      if (targetUserId) await notify(tx, [targetUserId], { type: "moderation.warn", titleAr: "إشعار من الإدارة", titleEn: "Notice from the moderation team", bodyAr: input.resolution, bodyEn: input.resolution, priority: "high" });
      await audit(tx, { actorUserId: ctx.actor.user.id, actorRole: actorLabel(ctx.actor), action: `moderation.${input.action}`, entityType: "moderation_report", entityId: r.id, reason: input.resolution });
      return { ok: true };
    });
  }),

  tickets: staffProcedure("support.manage").input(pageInput.extend({
    status: z.enum(["open", "in_progress", "pending_user", "resolved", "closed", "all"]).default("all"), priority: z.enum(["low", "normal", "high", "urgent"]).optional(),
    q: z.string().trim().max(120).optional(), assigned: z.enum(["any", "mine", "unassigned"]).default("any"), overdue: z.boolean().optional(), category: z.string().max(60).optional(),
  })).query(async ({ ctx, input }) => {
    const d = db();
    const conds = [];
    if (input.status !== "all") conds.push(eq(s.supportTickets.status, input.status));
    if (input.priority) conds.push(eq(s.supportTickets.priority, input.priority));
    if (input.category) conds.push(eq(s.supportTickets.category, input.category));
    if (input.assigned === "mine") conds.push(eq(s.supportTickets.assignedToUserId, ctx.actor.user.id));
    if (input.assigned === "unassigned") conds.push(isNull(s.supportTickets.assignedToUserId));
    // past its response deadline and still waiting on staff
    if (input.overdue) conds.push(sql`${s.supportTickets.slaDueAt} < NOW() AND ${s.supportTickets.status} IN ('open','in_progress')`);
    if (input.q) {
      // the whole table, not one page: ticket number, subject, or the person's name / email / account number
      const like = `%${input.q.replace(/[%_\\]/g, (c) => `\\${c}`)}%`;
      conds.push(sql`(${s.supportTickets.ticketNo} LIKE ${like} OR ${s.supportTickets.subject} LIKE ${like} OR ${s.supportTickets.userId} IN (SELECT ${s.users.id} FROM ${s.users} WHERE ${s.users.name} LIKE ${like} OR ${s.users.email} LIKE ${like} OR ${s.users.accountNo} LIKE ${like}))`);
    }
    const where = conds.length ? and(...conds) : undefined;
    const total = Number(((await d.execute(sql`SELECT COUNT(*) c FROM support_tickets WHERE ${where ?? sql`1=1`}`)) as unknown as [Array<{ c: number }>])[0][0]?.c ?? 0);
    const rows = await d.select().from(s.supportTickets).where(where).orderBy(desc(s.supportTickets.createdAt)).limit(input.pageSize).offset((input.page - 1) * input.pageSize);
    const uids = [...new Set(rows.flatMap((r) => [r.userId, r.assignedToUserId]).filter((v): v is number => typeof v === "number"))];
    const users = uids.length ? await d.select({ id: s.users.id, name: s.users.name, email: s.users.email, accountNo: s.users.accountNo }).from(s.users).where(inArray(s.users.id, uids)) : [];
    const now = Date.now();
    return paged(rows.map((t) => ({
      ...t, user: users.find((u) => u.id === t.userId) ?? null, assignee: t.assignedToUserId ? users.find((u) => u.id === t.assignedToUserId) ?? null : null,
      overdue: !!t.slaDueAt && t.slaDueAt.getTime() < now && (t.status === "open" || t.status === "in_progress"),
    })), total, input);
  }),

  updateTicket: staffProcedure("support.manage").input(z.object({ ticketId: z.string().max(26), status: z.enum(["open", "in_progress", "pending_user", "resolved", "closed"]).optional(), priority: z.enum(["low", "normal", "high", "urgent"]).optional(), assignedToUserId: z.number().int().positive().nullable().optional() })).mutation(async ({ ctx, input }) => {
    const d = db();
    const t = (await d.select().from(s.supportTickets).where(eq(s.supportTickets.id, input.ticketId)).limit(1))[0];
    if (!t) throw notFound("Ticket");
    await d.update(s.supportTickets).set({ ...(input.status ? { status: input.status } : {}), ...(input.priority ? { priority: input.priority } : {}), ...(input.assignedToUserId !== undefined ? { assignedToUserId: input.assignedToUserId } : {}) }).where(eq(s.supportTickets.id, t.id));
    if (input.status && ["resolved", "closed"].includes(input.status)) await notify(d, [t.userId], { type: "ticket.status", titleAr: `تحديث على التذكرة ${t.ticketNo}`, titleEn: `Ticket ${t.ticketNo} updated`, bodyAr: input.status === "resolved" ? "تم حل تذكرتك." : "تم إغلاق تذكرتك.", bodyEn: input.status === "resolved" ? "Your ticket was resolved." : "Your ticket was closed.", link: `/app/support/${t.id}` });
    await audit(d, { actorUserId: ctx.actor.user.id, actorRole: actorLabel(ctx.actor), action: "ticket.update", entityType: "support_ticket", entityId: t.id, after: input });
    return { ok: true };
  }),

  /** Audit helper for sensitive views (used by admin UI for disputes/tickets detail). */
  logView: actorProcedure.input(z.object({ entityType: z.string().max(40), entityId: z.string().max(60), action: z.string().max(80) })).mutation(async ({ ctx, input }) => {
    if (!ctx.actor.staff) throw badRequest("Staff only");
    await audit(db(), { actorUserId: ctx.actor.user.id, actorRole: actorLabel(ctx.actor), action: input.action, entityType: input.entityType, entityId: input.entityId });
    return { ok: true };
  }),

  /* ------------------------------------------------- requests oversight */
  requests: staffProcedure("reports.view")
    .input(pageInput.extend({
      status: z.enum(["all", "published", "pending_approval", "closed", "awarded", "partially_awarded", "in_progress", "completed", "cancelled", "expired", "draft"]).default("all"),
      mode: z.enum(["all", "rfq", "auction", "sealed"]).default("all"),
      emirateCode: z.string().max(8).optional(),
      zeroQuotesOnly: z.boolean().default(false),
      q: z.string().max(120).optional(),
    }))
    .query(async ({ input }) => {
      const d = db();
      // filters run in the database over every request; the search finds matches in any request, not only recent ones (B17)
      const conds = [];
      if (input.status !== "all") conds.push(eq(s.serviceRequests.status, input.status));
      if (input.mode !== "all") conds.push(eq(s.serviceRequests.competitionMode, input.mode));
      if (input.emirateCode) conds.push(eq(s.serviceRequests.emirateCode, input.emirateCode));
      const term = (input.q ?? "").trim();
      if (term) {
        const [userIds, orgIds, aucReq, tenReq, catIds] = await Promise.all([
          d.select({ id: s.users.id }).from(s.users).where(textMatch(term, s.users.name, s.users.email, s.users.accountNo)).limit(500),
          d.select({ id: s.organizations.id }).from(s.organizations).where(textMatch(term, s.organizations.name, s.organizations.nameAr, s.organizations.nameEn, s.organizations.orgNo)).limit(500),
          d.select({ id: s.auctions.requestId }).from(s.auctions).where(textMatch(term, s.auctions.auctionNo)).limit(500),
          d.select({ id: s.tenders.requestId }).from(s.tenders).where(textMatch(term, s.tenders.tenderNo)).limit(500),
          d.select({ id: s.categories.id }).from(s.categories).where(textMatch(term, s.categories.nameAr, s.categories.nameEn)).limit(200),
        ]);
        const ors = [textMatch(term, s.serviceRequests.requestNo, s.serviceRequests.title, s.serviceRequests.city)];
        if (userIds.length) ors.push(inArray(s.serviceRequests.buyerUserId, userIds.map((x) => x.id)));
        if (orgIds.length) ors.push(inArray(s.serviceRequests.buyerOrgId, orgIds.map((x) => x.id)));
        const reqIdHits = [...aucReq, ...tenReq].map((x) => x.id);
        if (reqIdHits.length) ors.push(inArray(s.serviceRequests.id, reqIdHits));
        if (catIds.length) ors.push(inArray(s.serviceRequests.categoryId, catIds.map((x) => x.id)));
        conds.push(sql`(${sql.join(ors, sql` OR `)})`);
      }
      const where = conds.length ? and(...conds) : undefined;
      const allRows = await d.select().from(s.serviceRequests).where(where).orderBy(desc(s.serviceRequests.createdAt)).limit(2000);
      const reqIds = allRows.map((r) => r.id);
      const buyerIds = [...new Set(allRows.map((r) => r.buyerUserId))];
      const [quoteRows, auctionRows, buyers, matchData] = await Promise.all([
        reqIds.length
          ? d.select({ requestId: s.quotations.requestId, status: s.quotations.status }).from(s.quotations).where(inArray(s.quotations.requestId, reqIds))
          : Promise.resolve([]),
        reqIds.length
          ? d.select({ requestId: s.auctions.requestId, status: s.auctions.status, auctionNo: s.auctions.auctionNo }).from(s.auctions).where(inArray(s.auctions.requestId, reqIds))
          : Promise.resolve([]),
        buyerIds.length
          ? d.select({ id: s.users.id, name: s.users.name, email: s.users.email, accountNo: s.users.accountNo }).from(s.users).where(inArray(s.users.id, buyerIds))
          : Promise.resolve([]),
        loadMatchData(d),
      ]);
      const catMetaRows = await d.select({ id: s.categories.id, nameAr: s.categories.nameAr, nameEn: s.categories.nameEn }).from(s.categories);
      const catMap = new Map(catMetaRows.map((c) => [c.id, c]));
      const buyerMap = new Map(buyers.map((u) => [u.id, u]));
      const auctionMap = new Map(auctionRows.map((a) => [a.requestId, a.status]));
      const auctionNoMap = new Map(auctionRows.map((a) => [a.requestId, a.auctionNo]));
      const tenderRows = reqIds.length ? await d.select({ requestId: s.tenders.requestId, tenderNo: s.tenders.tenderNo }).from(s.tenders).where(inArray(s.tenders.requestId, reqIds)) : [];
      const tenderNoMap = new Map(tenderRows.map((t) => [t.requestId, t.tenderNo]));
      const orgIds = [...new Set(allRows.map((r) => r.buyerOrgId).filter((x): x is string => !!x))];
      const orgRows = orgIds.length ? await d.select({ id: s.organizations.id, orgNo: s.organizations.orgNo, name: s.organizations.name, nameAr: s.organizations.nameAr, nameEn: s.organizations.nameEn }).from(s.organizations).where(inArray(s.organizations.id, orgIds)) : [];
      const orgMap = new Map(orgRows.map((o) => [o.id, o]));
      const quoteCountMap = new Map<string, number>();
      for (const q of quoteRows) {
        if (q.status !== "draft" && q.status !== "withdrawn") {
          quoteCountMap.set(q.requestId, (quoteCountMap.get(q.requestId) ?? 0) + 1);
        }
      }

      const enriched = allRows.map((r) => {
        const cat = r.categoryId ? catMap.get(r.categoryId) : undefined;
        const buyer = buyerMap.get(r.buyerUserId);
        const quotesCount = quoteCountMap.get(r.id) ?? 0;
        const matchingCount = r.status === "published" ? evaluateMatches(matchData, r).length : 0;
        return {
          id: r.id,
          requestNo: r.requestNo,
          title: r.title,
          status: r.status,
          competitionMode: r.competitionMode,
          requestType: r.requestType,
          visibility: r.visibility,
          emirateCode: r.emirateCode,
          city: r.city,
          budget: r.budget,
          budgetVisible: r.budgetVisible,
          currency: r.currency,
          quotesDeadline: r.quotesDeadline,
          createdAt: r.createdAt,
          buyerUserId: r.buyerUserId,
          buyerName: buyer?.name ?? null,
          buyerEmail: buyer?.email ?? null,
          buyerAccountNo: buyer?.accountNo ?? null,
          buyerOrg: r.buyerOrgId ? (() => { const o = orgMap.get(r.buyerOrgId!); return o ? { id: o.id, orgNo: o.orgNo, nameAr: o.nameAr || o.name, nameEn: o.nameEn || o.name } : null; })() : null,
          auctionNo: auctionNoMap.get(r.id) ?? null,
          tenderNo: tenderNoMap.get(r.id) ?? null,
          categoryId: r.categoryId,
          categoryNameAr: cat?.nameAr ?? null,
          categoryNameEn: cat?.nameEn ?? null,
          quotesCount,
          matchingCount,
          auctionStatus: auctionMap.get(r.id) ?? null,
        };
      });

      // the summary counts every request on the platform, whatever the filters
      const [[{ n: totalAll }], publishedAll] = await Promise.all([
        d.select({ n: sql<number>`COUNT(*)` }).from(s.serviceRequests),
        d.select().from(s.serviceRequests).where(eq(s.serviceRequests.status, "published")),
      ]);
      const pubIds = publishedAll.map((r) => r.id);
      const withOffers = pubIds.length
        ? new Set((await d.select({ requestId: s.quotations.requestId }).from(s.quotations).where(and(inArray(s.quotations.requestId, pubIds), sql`${s.quotations.status} NOT IN ('draft','withdrawn')`))).map((x) => x.requestId))
        : new Set<string>();
      const summary = {
        totalAll: Number(totalAll),
        published: publishedAll.length,
        zeroQuotesPublished: publishedAll.filter((r) => !withOffers.has(r.id)).length,
        zeroMatchesPublished: publishedAll.filter((r) => evaluateMatches(matchData, r).length === 0).length,
      };

      const needle = normalizeSearch(input.q ?? "");
      const filtered = enriched.filter((r) => {
        if (input.status !== "all" && r.status !== input.status) return false;
        if (input.mode !== "all" && r.competitionMode !== input.mode) return false;
        if (input.emirateCode && r.emirateCode !== input.emirateCode) return false;
        if (input.zeroQuotesOnly && !(r.status === "published" && r.quotesCount === 0)) return false;
        if (needle) {
          const hay = normalizeSearch(`${r.requestNo} ${r.auctionNo ?? ""} ${r.tenderNo ?? ""} ${r.buyerAccountNo ?? ""} ${r.buyerOrg?.orgNo ?? ""} ${r.buyerOrg?.nameAr ?? ""} ${r.buyerOrg?.nameEn ?? ""} ${r.title} ${r.buyerName ?? ""} ${r.buyerEmail ?? ""} ${r.categoryNameAr ?? ""} ${r.categoryNameEn ?? ""}`);
          if (!hay.includes(needle)) return false;
        }
        return true;
      });

      const total = filtered.length;
      const items = filtered.slice((input.page - 1) * input.pageSize, input.page * input.pageSize);
      return { ...paged(items, total, input), summary };
    }),

  moderateRequest: staffProcedure("moderation.manage")
    .input(z.object({ requestId: z.string().max(26), action: z.enum(["cancel"]), reason: z.string().min(3).max(400) }))
    .mutation(async ({ ctx, input }) => {
      const d = db();
      return d.transaction(async (tx) => {
        const r = (await tx.select().from(s.serviceRequests).where(eq(s.serviceRequests.id, input.requestId)).limit(1))[0];
        if (!r) throw notFound("Request");
        if (r.status === "cancelled" || r.status === "completed") throw badRequest("Request cannot be cancelled in its current status");
        await followRequest(tx, r, "cancelled", ctx.user.id); // R5: checked and logged (staff cancel from any open state stays as before)
        await tx.update(s.auctions).set({ status: "cancelled" }).where(and(eq(s.auctions.requestId, r.id), inArray(s.auctions.status, ["scheduled", "running"])));
        await notify(tx, [r.buyerUserId], {
          type: "request.moderated",
          titleAr: `تم إيقاف الطلب ${r.requestNo} من قبل الإدارة`,
          titleEn: `Request ${r.requestNo} was cancelled by platform administration`,
          bodyAr: input.reason,
          bodyEn: input.reason,
          link: `/app/requests/${r.id}`,
          priority: "high",
        });
        await audit(tx, {
          actorUserId: ctx.actor.user.id,
          actorRole: actorLabel(ctx.actor),
          action: "request.admin_cancel",
          entityType: "service_request",
          entityId: r.id,
          reason: input.reason,
          before: { status: r.status },
          after: { status: "cancelled" },
        });
        invalidateMatchCache();
        return { ok: true, status: "cancelled" as const };
      });
    }),

  /**
   * Staff move a request to the right category (a buyer picked the wrong one). The request keeps its offers; a new
   * version is recorded; providers who match the new category and did not match before are told of the
   * opportunity, and the buyer is told why it moved.
   */
  recategorizeRequest: staffProcedure("moderation.manage")
    .input(z.object({ requestId: z.string().max(26), categoryId: z.string().max(26), reason: z.string().trim().min(3).max(400) }))
    .mutation(async ({ ctx, input }) => {
      const d = db();
      const out = await d.transaction(async (tx) => {
        const r = (await tx.select().from(s.serviceRequests).where(eq(s.serviceRequests.id, input.requestId)).limit(1))[0];
        if (!r) throw notFound("Request");
        if (!["draft", "pending_approval", "published"].includes(r.status)) throw badRequest("Only a draft, waiting or open request can change category");
        if (r.categoryId === input.categoryId) throw badRequest("The request is already in this category");
        const { cat } = await loadCategoryChain(tx, input.categoryId);
        const before = r.status === "published" ? await matchProviders(tx, r as never) : [];
        const version = r.version + 1;
        await tx.update(s.serviceRequests).set({ categoryId: cat.id, version }).where(eq(s.serviceRequests.id, r.id));
        await tx.insert(s.requestVersions).values({ id: newId(), requestId: r.id, version, snapshot: await snapshotRequest(tx, r.id), changedByUserId: ctx.actor.user.id, changeSummary: `Category changed by platform staff: ${input.reason}`.slice(0, 500), isMaterial: true });
        const oldCat = r.categoryId ? (await tx.select({ nameAr: s.categories.nameAr, nameEn: s.categories.nameEn }).from(s.categories).where(eq(s.categories.id, r.categoryId)).limit(1))[0] : undefined;
        let newlyMatched = 0;
        if (r.status === "published") {
          const fresh = await matchProviders(tx, { ...r, categoryId: cat.id } as never);
          const had = new Set(before.map((m) => m.userId));
          const added = fresh.filter((m) => !had.has(m.userId) && m.userId !== r.buyerUserId);
          newlyMatched = added.length;
          if (added.length) await notifyMatched(tx, added, r.id, {
            type: "request.matched",
            titleAr: "فرصة جديدة مطابقة لتخصصك", titleEn: "A new opportunity matches your work",
            bodyAr: `${r.title.slice(0, 120)} · ${cat.nameAr}`, bodyEn: `${r.title.slice(0, 120)} · ${cat.nameEn}`,
            dedupeKey: `recat:${r.id}:${version}`,
          });
        }
        await notify(tx, [r.buyerUserId], {
          type: "request.recategorized",
          titleAr: `نقلت الإدارة طلبك ${r.requestNo} إلى تصنيف أنسب`,
          titleEn: `Platform staff moved your request ${r.requestNo} to a better category`,
          bodyAr: `${oldCat?.nameAr ?? "—"} ← ${cat.nameAr}. ${input.reason}`,
          bodyEn: `${oldCat?.nameEn ?? "—"} → ${cat.nameEn}. ${input.reason}`,
          link: `/app/requests/${r.id}`,
          dedupeKey: `recat-buyer:${r.id}:${version}`,
        });
        await audit(tx, { actorUserId: ctx.actor.user.id, actorRole: actorLabel(ctx.actor), action: "request.recategorize", entityType: "service_request", entityId: r.id, requestId: r.id, reason: input.reason, before: { categoryId: r.categoryId, matched: before.length }, after: { categoryId: cat.id, newlyMatched } });
        return { ok: true, newlyMatched };
      });
      invalidateMatchCache();
      return out;
    }),

  /* ---------------------------------------------- organizations & expiry */
  organizations: staffProcedure("users.manage")
    .input(pageInput.extend({
      type: z.enum(["all", "buyer_company", "provider_company", "supplier"]).default("all"),
      verificationStatus: z.enum(["all", "not_submitted", "pending", "needs_information", "verified", "rejected", "suspended", "expired"]).default("all"),
      q: z.string().max(120).optional(),
    }))
    .query(async ({ input }) => {
      const d = db();
      const conds = [];
      if (input.type !== "all") conds.push(eq(s.organizations.type, input.type));
      if (input.verificationStatus !== "all") conds.push(eq(s.organizations.verificationStatus, input.verificationStatus));
      const where = conds.length ? and(...conds) : undefined;
      const rows = await d.select().from(s.organizations).where(where).orderBy(desc(s.organizations.createdAt)).limit(500);
      const needle = normalizeSearch(input.q ?? "");
      const filtered = needle
        ? rows.filter((o) => normalizeSearch(`${o.orgNo ?? ""} ${o.name} ${o.nameAr ?? ""} ${o.nameEn ?? ""} ${o.legalName ?? ""} ${o.email ?? ""} ${o.taxRegNo ?? ""} ${o.licenseNo ?? ""}`).includes(needle))
        : rows;
      const total = filtered.length;
      const pageRows = filtered.slice((input.page - 1) * input.pageSize, input.page * input.pageSize);
      const ids = pageRows.map((o) => o.id);
      const supplierIds = pageRows.filter((o) => o.type === "supplier").map((o) => o.id);
      const [whRows, orderRows, returnRows] = supplierIds.length
        ? await Promise.all([
            d.select({ orgId: s.supplierWarehouses.orgId }).from(s.supplierWarehouses).where(inArray(s.supplierWarehouses.orgId, supplierIds)),
            d.select({ orgId: s.projects.providerOrgId, status: s.projects.status }).from(s.projects).where(inArray(s.projects.providerOrgId, supplierIds)),
            d.select({ orgId: s.supplierReturns.orgId, status: s.supplierReturns.status }).from(s.supplierReturns).where(inArray(s.supplierReturns.orgId, supplierIds)),
          ])
        : [[], [], []];
      const [members, branchRows, reqRows, prodRows, provRows] = ids.length
        ? await Promise.all([
            d.select({ orgId: s.organizationMembers.orgId, status: s.organizationMembers.status }).from(s.organizationMembers).where(inArray(s.organizationMembers.orgId, ids)),
            d.select({ orgId: s.branches.orgId }).from(s.branches).where(inArray(s.branches.orgId, ids)),
            d.select({ orgId: s.serviceRequests.buyerOrgId }).from(s.serviceRequests).where(inArray(s.serviceRequests.buyerOrgId, ids)),
            d.select({ orgId: s.supplierProducts.orgId, status: s.supplierProducts.status }).from(s.supplierProducts).where(inArray(s.supplierProducts.orgId, ids)),
            d.select({ id: s.providerProfiles.id, providerNo: s.providerProfiles.providerNo, orgId: s.providerProfiles.orgId, displayName: s.providerProfiles.displayName, verificationStatus: s.providerProfiles.verificationStatus }).from(s.providerProfiles).where(inArray(s.providerProfiles.orgId, ids)),
          ])
        : [[], [], [], [], []];
      return paged(
        pageRows.map((o) => {
          const prov = provRows.find((p) => p.orgId === o.id) ?? null;
          return {
            ...o,
            membersCount: members.filter((m) => m.orgId === o.id && m.status === "active").length,
            branchesCount: branchRows.filter((b) => b.orgId === o.id).length,
            requestsCount: reqRows.filter((r) => r.orgId === o.id).length,
            productsCount: prodRows.filter((p) => p.orgId === o.id && p.status !== "archived").length,
            supplier: o.type === "supplier" ? {
              warehouses: whRows.filter((w) => w.orgId === o.id).length,
              openOrders: orderRows.filter((r) => r.orgId === o.id && ["awaiting_confirmation", "scheduled", "in_progress", "awaiting_acceptance"].includes(r.status)).length,
              completedOrders: orderRows.filter((r) => r.orgId === o.id && r.status === "completed").length,
              openReturns: returnRows.filter((r) => r.orgId === o.id && ["requested", "approved"].includes(r.status)).length,
            } : null,
            providerProfile: prov ? { id: prov.id, providerNo: prov.providerNo, displayName: prov.displayName, verificationStatus: prov.verificationStatus } : null,
          };
        }),
        total,
        input,
      );
    }),

  /** How many accounts of each of the four types exist (one user can hold several). */
  accountTypeStats: staffProcedure("users.manage").query(async () => {
    const d = db();
    const one = async (q: ReturnType<typeof sql>) => Number(((await d.execute(q)) as unknown as [Array<{ c: number }>])[0][0]?.c ?? 0);
    const [individualBuyers, businessBuyers, providers, suppliers, multiType] = await Promise.all([
      one(sql`SELECT COUNT(*) AS c FROM buyer_profiles`),
      one(sql`SELECT COUNT(DISTINCT m.userId) AS c FROM organization_members m JOIN organizations o ON o.id=m.orgId WHERE o.type='buyer_company' AND m.status='active'`),
      one(sql`SELECT COUNT(*) AS c FROM provider_profiles WHERE businessType<>'supplier'`),
      one(sql`SELECT COUNT(*) AS c FROM organizations WHERE type='supplier'`),
      one(sql`SELECT COUNT(*) AS c FROM (SELECT u.id, (EXISTS(SELECT 1 FROM buyer_profiles b WHERE b.userId=u.id)) + (EXISTS(SELECT 1 FROM organization_members m JOIN organizations o ON o.id=m.orgId WHERE m.userId=u.id AND m.status='active' AND o.type='buyer_company')) + (EXISTS(SELECT 1 FROM provider_profiles p WHERE p.userId=u.id AND p.businessType<>'supplier')) + (EXISTS(SELECT 1 FROM organization_members m JOIN organizations o ON o.id=m.orgId WHERE m.userId=u.id AND m.status='active' AND o.type='supplier')) AS n FROM users u) x WHERE x.n >= 2`),
    ]);
    return { individualBuyers, businessBuyers, providers, suppliers, multiType };
  }),

  /** Catalog moderation: list a supplier's products, archive one that breaches policy (audited, owner notified). */
  supplierProducts: staffProcedure("users.manage").input(z.object({ orgId: z.string().max(26) })).query(async ({ input }) => {
    const d = db();
    return d.select({ id: s.supplierProducts.id, sku: s.supplierProducts.sku, name: s.supplierProducts.name, kind: s.supplierProducts.kind, status: s.supplierProducts.status, price: s.supplierProducts.price, updatedAt: s.supplierProducts.updatedAt }).from(s.supplierProducts).where(eq(s.supplierProducts.orgId, input.orgId)).orderBy(desc(s.supplierProducts.updatedAt)).limit(500);
  }),

  archiveSupplierProduct: staffProcedure("verification.review").input(z.object({ productId: z.string().max(26), reason: z.string().trim().min(5).max(400) })).mutation(async ({ ctx, input }) => {
    const d = db();
    return d.transaction(async (tx) => {
      const p = (await tx.select().from(s.supplierProducts).where(eq(s.supplierProducts.id, input.productId)).limit(1))[0];
      if (!p) throw notFound("Product");
      if (p.status === "archived") return { ok: true };
      await tx.update(s.supplierProducts).set({ status: "archived" }).where(eq(s.supplierProducts.id, p.id));
      const owners = await tx.select({ userId: s.organizationMembers.userId }).from(s.organizationMembers).where(and(eq(s.organizationMembers.orgId, p.orgId), inArray(s.organizationMembers.orgRole, ["owner", "manager"]), eq(s.organizationMembers.status, "active")));
      await notify(tx, owners.map((o) => o.userId), { type: "organization.product_archived", titleAr: "أُرشف منتج من الكتالوج", titleEn: "A catalog product was archived", bodyAr: `${p.name}: ${input.reason}`, bodyEn: `${p.name}: ${input.reason}`, link: `/supplier/catalog?org=${encodeURIComponent(p.orgId)}` });
      await audit(tx, { actorUserId: ctx.actor.user.id, actorRole: actorLabel(ctx.actor), action: "admin.supplier_product.archive", entityType: "supplier_product", entityId: p.id, before: { status: p.status }, after: { status: "archived" }, reason: input.reason });
      return { ok: true };
    });
  }),

  organizationDocuments: staffProcedure("verification.review").input(z.object({ orgId: z.string().max(26) })).query(async ({ input }) =>
    db().select({ id: s.verificationDocuments.id, type: s.verificationDocuments.type, displayName: s.verificationDocuments.displayName, mime: s.verificationDocuments.mime, size: s.verificationDocuments.size, status: s.verificationDocuments.status, scanStatus: s.verificationDocuments.scanStatus, scanNote: s.verificationDocuments.scanNote, expiresAt: s.verificationDocuments.expiresAt, createdAt: s.verificationDocuments.createdAt })
      .from(s.verificationDocuments).where(eq(s.verificationDocuments.orgId, input.orgId)).orderBy(desc(s.verificationDocuments.createdAt))),

  /** A company reviewed on its own (no provider profile linked to it): its details, documents and the people who manage it. */
  orgVerificationDetail: staffProcedure("verification.review").input(z.object({ orgId: z.string().max(26) })).query(async ({ input }) => {
    const d = db();
    const org = (await d.select().from(s.organizations).where(eq(s.organizations.id, input.orgId)).limit(1))[0];
    if (!org) throw notFound("Organization");
    const [docs, managers, linked] = await Promise.all([
      d.select().from(s.verificationDocuments).where(eq(s.verificationDocuments.orgId, org.id)).orderBy(desc(s.verificationDocuments.createdAt)),
      d.select({ userId: s.organizationMembers.userId, role: s.organizationMembers.orgRole, name: s.users.name, email: s.users.email }).from(s.organizationMembers)
        .innerJoin(s.users, eq(s.users.id, s.organizationMembers.userId))
        .where(and(eq(s.organizationMembers.orgId, org.id), inArray(s.organizationMembers.orgRole, ["owner", "manager"]), eq(s.organizationMembers.status, "active"))),
      d.select({ id: s.providerProfiles.id }).from(s.providerProfiles).where(eq(s.providerProfiles.orgId, org.id)).limit(1),
    ]);
    return {
      org,
      managers,
      linkedProviderId: linked[0]?.id ?? null,
      verificationSource: await verificationSourceOf(d, org.id),
      sharedLicence: await sameLicence(d, org.licenseNo, { orgId: org.id, providerId: linked[0]?.id }),
      documents: docs.map((x) => ({ id: x.id, type: x.type, displayName: x.displayName, mime: x.mime, size: x.size, sha256: x.sha256, expiresAt: x.expiresAt, status: x.status, reviewedAt: x.reviewedAt, reviewNote: x.reviewNote, createdAt: x.createdAt })),
    };
  }),

  setOrganizationStatus: staffProcedure("verification.review")
    .input(z.object({
      orgId: z.string().max(26), decision: z.enum(["approve", "suspend", "reinstate", "reject", "request_info"]), reason: z.string().min(3).max(400),
      /** The trade licence expiry as read on the document. Required to approve a renewal (a verified or expired company). */
      licenseExpiresAt: z.coerce.date().transform((d) => dayToStored(d)).optional(),
    }))
    .mutation(async ({ ctx, input }) => {
    await assertRecentlyConfirmed(ctx); // a sensitive staff action: confirm it is you (10 minutes)
      const d = db();
      return d.transaction(async (tx) => {
        const org = (await tx.select().from(s.organizations).where(eq(s.organizations.id, input.orgId)).limit(1))[0];
        if (!org) throw notFound("Organization");
        if (org.sourceOrgId && !["suspend", "reinstate"].includes(input.decision)) throw badRequest("This account follows its company's verification. Review the company instead");
        // renewal: approving a company that is (or was) verified sets the licence date read on the renewed licence;
        // the customer can no longer move it themselves once verified
        const renewal = input.decision === "approve" && (org.verificationStatus === "verified" || org.verificationStatus === "expired");
        const newExpiry = input.decision === "approve" ? input.licenseExpiresAt : undefined;
        if (renewal && !newExpiry) throw badRequest("Enter the expiry date of the renewed licence");
        if (newExpiry && newExpiry.getTime() <= Date.now()) throw badRequest("The licence expiry date must be in the future");
        if (renewal && newExpiry && org.licenseExpiresAt && newExpiry.getTime() <= org.licenseExpiresAt.getTime()) throw badRequest("The renewed licence must end after the current one");
        const nextVerif = input.decision === "approve" || input.decision === "reinstate" ? "verified" : input.decision === "reject" ? "rejected" : input.decision === "request_info" ? "needs_information" : "suspended";
        const nextStatus = input.decision === "suspend" ? "suspended" : input.decision === "reject" || input.decision === "request_info" ? org.status : "active";
        await tx.update(s.organizations).set({ verificationStatus: nextVerif, status: nextStatus, verificationNote: nextVerif === "verified" ? null : input.reason, ...(newExpiry ? { licenseExpiresAt: newExpiry } : {}) }).where(eq(s.organizations.id, org.id));
        const expiry = newExpiry ?? org.licenseExpiresAt;
        // verification once: the provider company / merchant opened from this company follow it; a reinstated one takes its company's state again
        await syncDerivedVerification(tx, org.sourceOrgId ?? org.id);
        // the documents waiting for this decision follow it, as on a provider review
        if (input.decision === "approve" || input.decision === "reject") await tx.update(s.verificationDocuments).set({ status: input.decision === "approve" ? "approved" : "rejected", reviewedByUserId: ctx.actor.user.id, reviewedAt: new Date(), reviewNote: input.reason }).where(and(eq(s.verificationDocuments.orgId, org.id), eq(s.verificationDocuments.status, "pending")));
        // one business, one verification: a provider profile linked to this company follows the decision
        if (input.decision !== "suspend") await tx.update(s.providerProfiles).set({ verificationStatus: nextVerif, verificationNote: nextVerif === "verified" ? null : input.reason, ...(nextVerif === "verified" ? { verificationExpiresAt: expiry && expiry.getTime() > Date.now() ? expiry : new Date(Date.now() + 12 * 30 * 86400_000) } : {}) }).where(and(eq(s.providerProfiles.orgId, org.id), sql`${s.providerProfiles.status} <> 'suspended'`));
        const owners = await tx
          .select({ userId: s.organizationMembers.userId })
          .from(s.organizationMembers)
          .where(and(eq(s.organizationMembers.orgId, org.id), eq(s.organizationMembers.orgRole, "owner"), eq(s.organizationMembers.status, "active")));
        const recipientIds = [...new Set([...owners.map((x) => x.userId).filter((x): x is number => typeof x === "number"), ...(org.createdByUserId ? [org.createdByUserId] : [])])];
        if (recipientIds.length) {
          await notify(tx, recipientIds, {
            type: "organization.status",
            titleAr: { suspend: `تم تعليق المنظمة ${org.nameAr || org.name}`, reject: `رُفض توثيق ${org.nameAr || org.name}`, request_info: `مطلوب معلومات إضافية لتوثيق ${org.nameAr || org.name}` }[input.decision as string] ?? (renewal ? `تم اعتماد تجديد رخصة ${org.nameAr || org.name}` : `تم اعتماد المنظمة ${org.nameAr || org.name}`),
            titleEn: { suspend: `Organization ${org.nameEn || org.name} suspended`, reject: `Verification of ${org.nameEn || org.name} rejected`, request_info: `More information needed to verify ${org.nameEn || org.name}` }[input.decision as string] ?? (renewal ? `${org.nameEn || org.name}'s licence renewal approved` : `Organization ${org.nameEn || org.name} verified`),
            bodyAr: input.reason,
            bodyEn: input.reason,
            link: org.type === "supplier" ? `/supplier/verification?org=${encodeURIComponent(org.id)}` : `/company/verification?org=${encodeURIComponent(org.id)}`,
            priority: input.decision === "approve" || input.decision === "reinstate" ? "normal" : "high",
          });
        }
        await audit(tx, {
          actorUserId: ctx.actor.user.id,
          actorRole: actorLabel(ctx.actor),
          action: `organization.${input.decision}`,
          entityType: "organization",
          entityId: org.id,
          reason: input.reason,
          before: { status: org.status, verificationStatus: org.verificationStatus, licenseExpiresAt: org.licenseExpiresAt },
          after: { status: nextStatus, verificationStatus: nextVerif, ...(newExpiry ? { licenseExpiresAt: newExpiry, renewal } : {}) },
        });
        invalidateMatchCache();
        return { ok: true, status: nextStatus, verificationStatus: nextVerif };
      });
    }),

  expiringVerifications: staffProcedure("verification.review")
    .input(z.object({ withinDays: z.number().int().min(1).max(180).default(30) }))
    .query(async ({ input }) => {
      const d = db();
      const cutoff = new Date(Date.now() + input.withinDays * 86_400_000);
      const rows = await d
        .select()
        .from(s.providerProfiles)
        .where(sql`${s.providerProfiles.verificationExpiresAt} IS NOT NULL AND ${s.providerProfiles.verificationExpiresAt} <= ${cutoff}`)
        .orderBy(s.providerProfiles.verificationExpiresAt)
        .limit(100);
      const uids = [...new Set(rows.map((r) => r.userId))];
      const users = uids.length ? await d.select({ id: s.users.id, name: s.users.name, email: s.users.email }).from(s.users).where(inArray(s.users.id, uids)) : [];
      const now = Date.now();
      return rows.map((p) => {
        const expMs = p.verificationExpiresAt ? new Date(p.verificationExpiresAt).getTime() : now;
        const daysLeft = Math.ceil((expMs - now) / 86_400_000);
        const u = users.find((x) => x.id === p.userId) ?? null;
        return {
          id: p.id,
          userId: p.userId,
          displayName: p.displayName,
          businessType: p.businessType,
          licenseNo: p.licenseNo,
          verificationStatus: p.verificationStatus,
          verificationExpiresAt: p.verificationExpiresAt,
          daysLeft,
          expired: daysLeft <= 0,
          userEmail: u?.email ?? null,
        };
      });
    }),

  sendRenewalReminder: staffProcedure("verification.review")
    .input(z.object({ providerId: z.string().max(26), note: z.string().max(400).optional() }))
    .mutation(async ({ ctx, input }) => {
      const d = db();
      const p = (await d.select().from(s.providerProfiles).where(eq(s.providerProfiles.id, input.providerId)).limit(1))[0];
      if (!p) throw notFound("Provider");
      const msgAr = input.note?.trim() || "يرجى تحديث مستندات التوثيق والترخيص قبل انتهاء صلاحية حسابك لتجنب توقف ظهور الفرص.";
      const msgEn = input.note?.trim() || "Please renew your verification documents and licence before expiry to keep receiving opportunities.";
      await notify(d, [p.userId], {
        type: "verification.renewal_reminder",
        titleAr: "تذكير بتجديد مستندات التوثيق",
        titleEn: "Verification renewal reminder",
        bodyAr: msgAr,
        bodyEn: msgEn,
        link: p.businessType === "supplier" && p.orgId ? `/supplier/verification?org=${encodeURIComponent(p.orgId)}` : "/provider/verification",
        priority: "high",
      });
      await audit(d, {
        actorUserId: ctx.actor.user.id,
        actorRole: actorLabel(ctx.actor),
        action: "verification.renewal_reminder",
        entityType: "provider_profile",
        entityId: p.id,
        reason: input.note?.trim() || "Renewal reminder sent",
      });
      return { ok: true };
    }),

  /* -------------------------------------- operations, gaps, anti-leak */
  /** Supply and demand per category × emirate for 30 / 90 days or since launch (0): where requests lack providers. */
  supplyDemand: staffProcedure("reports.view").input(z.object({ days: z.union([z.literal(30), z.literal(90), z.literal(0)]).default(90) })).query(async ({ input }) => {
    const { supplyDemand } = await import("./supplyDemand");
    return supplyDemand(db(), input.days);
  }),

  /** The conversion funnel for 7 / 30 / 90 days or since launch (0): sign-ups → active, requests → offer → award → completed. */
  funnel: staffProcedure("reports.view").input(z.object({ days: z.union([z.literal(7), z.literal(30), z.literal(90), z.literal(0)]).default(30) })).query(async ({ input }) => {
    const { platformFunnel } = await import("./funnel");
    return platformFunnel(db(), input.days);
  }),

  /**
   * AUD-1: stored images whose file is gone (uploaded before the demo had a volume). Read-only: the records are kept, and
   * the owners see the image as missing in their account checklist so they can upload it again.
   */
  /**
   * RQ-2 leftovers: offers still «accepted» although every award on them was cancelled before signing (cancelled
   * before the RQ-2 fix, which now moves the offer at cancellation). Read-only list; the repair moves each one to
   * «not selected» through the quote state machine and the audit log, the same step a cancellation takes today.
   */
  staleAcceptedQuotes: staffProcedure("moderation.manage").query(async () => ({ items: await staleAcceptedQuotes(db()) })),
  repairStaleAcceptedQuotes: staffProcedure("moderation.manage").mutation(async ({ ctx }) => {
    await assertRecentlyConfirmed(ctx);
    return db().transaction(async (tx) => {
      const items = await staleAcceptedQuotes(tx);
      for (const q of items) await moveStatus(tx, { sm: QUOTE_SM, table: s.quotations, entityType: "quotation", id: q.id, from: "accepted", to: "rejected", by: "admin", actorUserId: ctx.actor.user.id, requestId: q.requestId, set: { decisionReason: AWARD_CANCELLED }, reason: "Repair: every award on this offer was cancelled before signing" });
      await audit(tx, { actorUserId: ctx.actor.user.id, actorRole: actorLabel(ctx.actor), action: "quote.repairCancelledAwards", entityType: "quotation", entityId: items[0]?.id ?? "none", after: { count: items.length, ids: items.map((q) => q.id) } });
      return { repaired: items.length };
    });
  }),
  missingFiles: staffProcedure("reports.view").query(async () => {
    const d = db();
    const [orgs, provs, users] = await Promise.all([
      d.select({ id: s.organizations.id, name: s.organizations.name, key: s.organizations.logoKey }).from(s.organizations).where(isNotNull(s.organizations.logoKey)),
      d.select({ id: s.providerProfiles.id, name: s.providerProfiles.displayName, key: s.providerProfiles.logoKey }).from(s.providerProfiles).where(isNotNull(s.providerProfiles.logoKey)),
      d.select({ id: s.users.id, name: s.users.name, key: s.users.avatarKey }).from(s.users).where(isNotNull(s.users.avatarKey)),
    ]);
    const rows = [
      ...orgs.map((o) => ({ kind: "org_logo" as const, id: String(o.id), name: o.name ?? "", key: o.key })),
      ...provs.map((p) => ({ kind: "provider_logo" as const, id: String(p.id), name: p.name ?? "", key: p.key })),
      ...users.map((u) => ({ kind: "user_photo" as const, id: String(u.id), name: u.name ?? "", key: u.key })),
    ];
    const missing: Array<{ kind: "org_logo" | "provider_logo" | "user_photo"; id: string; name: string }> = [];
    for (const r of rows) if (r.key && !(await storageHas(r.key))) missing.push({ kind: r.kind, id: r.id, name: r.name });
    return { checked: rows.length, missing };
  }),

  operationsOverview: staffProcedure("reports.view").query(async () => {
    const d = db();
    const q = async (sqlq: ReturnType<typeof sql>) => num(await d.execute(sqlq));
    const [publishedOrBeyond, withQuotes, awardedReqs, activeContracts, completedProjects, totalBlockedMessages, matchData, reqRows, blockedRows] = await Promise.all([
      q(sql`SELECT COUNT(*) c FROM service_requests WHERE status <> 'draft'`),
      q(sql`SELECT COUNT(DISTINCT requestId) c FROM quotations WHERE status NOT IN ('draft','withdrawn')`),
      q(sql`SELECT COUNT(*) c FROM service_requests WHERE status IN ('awarded','partially_awarded','in_progress','completed')`),
      q(sql`SELECT COUNT(*) c FROM contracts WHERE status IN ('active','completed')`),
      q(sql`SELECT COUNT(*) c FROM projects WHERE status = 'completed'`),
      q(sql`SELECT COUNT(*) c FROM messages WHERE contactBlocked = 1`),
      loadMatchData(d),
      d.select({ categoryId: s.serviceRequests.categoryId, status: s.serviceRequests.status }).from(s.serviceRequests).where(sql`${s.serviceRequests.status} <> 'draft'`),
      d.select({ id: s.messages.id, conversationId: s.messages.conversationId, senderUserId: s.messages.senderUserId, blockReason: s.messages.blockReason, createdAt: s.messages.createdAt }).from(s.messages).where(eq(s.messages.contactBlocked, true)).orderBy(desc(s.messages.createdAt)).limit(50),
    ]);

    // Supply vs demand per category (accounting for parent/child hierarchy)
    const reqByCat = new Map<string, { total: number; published: number }>();
    for (const r of reqRows) {
      if (!r.categoryId) continue;
      const cur = reqByCat.get(r.categoryId) ?? { total: 0, published: 0 };
      cur.total++;
      if (r.status === "published") cur.published++;
      reqByCat.set(r.categoryId, cur);
    }
    const verifiedProvs = matchData.providers.filter((p) => p.status === "active" && p.verificationStatus === "verified");
    const catMetaRows = await d.select({ id: s.categories.id, nameAr: s.categories.nameAr, nameEn: s.categories.nameEn, path: s.categories.path }).from(s.categories);
    const catById = new Map(catMetaRows.map((c) => [c.id, c]));
    const supplyDemandGaps = [...reqByCat.entries()]
      .map(([catId, counts]) => {
        const cat = catById.get(catId);
        if (!cat) return null;
        const relatedIds = new Set(
          matchData.allCats
            .filter((c) => c.id === cat.id || cat.path.startsWith(c.path + ".") || c.path.startsWith(cat.path + "."))
            .map((c) => c.id),
        );
        const verifiedProvidersCount = verifiedProvs.filter((p) =>
          matchData.cats.some((pc) => pc.providerProfileId === p.id && relatedIds.has(pc.categoryId)),
        ).length;
        const severity: "critical" | "warning" | "healthy" =
          verifiedProvidersCount === 0 ? "critical" : counts.total > verifiedProvidersCount * 2 ? "warning" : "healthy";
        return {
          categoryId: cat.id,
          nameAr: cat.nameAr,
          nameEn: cat.nameEn,
          path: cat.path,
          requestsCount: counts.total,
          publishedCount: counts.published,
          verifiedProvidersCount,
          severity,
        };
      })
      .filter((x): x is NonNullable<typeof x> => Boolean(x))
      .sort((a, b) => {
        const rank = { critical: 0, warning: 1, healthy: 2 } as const;
        if (rank[a.severity] !== rank[b.severity]) return rank[a.severity] - rank[b.severity];
        return b.requestsCount - a.requestsCount;
      })
      .slice(0, 25);

    // Anti-leak repeat offenders (no raw message text exposed)
    const senderCounts = new Map<number, { count: number; lastAt: Date; lastReason: string | null }>();
    for (const m of blockedRows) {
      if (!m.senderUserId) continue;
      const cur = senderCounts.get(m.senderUserId);
      if (!cur) senderCounts.set(m.senderUserId, { count: 1, lastAt: m.createdAt, lastReason: m.blockReason });
      else cur.count++;
    }
    const offenderIds = [...senderCounts.keys()];
    const offenderUsers = offenderIds.length
      ? await d.select({ id: s.users.id, name: s.users.name, email: s.users.email, status: s.users.status }).from(s.users).where(inArray(s.users.id, offenderIds))
      : [];
    const repeatOffenders = [...senderCounts.entries()]
      .map(([uid, info]) => {
        const u = offenderUsers.find((x) => x.id === uid);
        return {
          userId: uid,
          name: u?.name ?? null,
          email: u?.email ?? null,
          userStatus: u?.status ?? "active",
          blockedCount: info.count,
          lastBlockedAt: info.lastAt,
          lastReason: info.lastReason,
        };
      })
      .sort((a, b) => b.blockedCount - a.blockedCount);

    return {
      funnel: { publishedOrBeyond, withQuotes, awarded: awardedReqs, activeContracts, completedProjects },
      supplyDemandGaps,
      antiLeak: {
        totalBlockedMessages,
        recentBlocked: blockedRows.slice(0, 15).map((m) => {
          const u = offenderUsers.find((x) => x.id === m.senderUserId);
          return {
            id: m.id,
            conversationId: m.conversationId,
            senderUserId: m.senderUserId,
            senderName: u?.name ?? null,
            blockReason: m.blockReason,
            createdAt: m.createdAt,
          };
        }),
        repeatOffenders,
      },
    };
  }),

  outboxList: staffProcedure("settings.manage")
    .input(pageInput.extend({ status: z.enum(["all", "failed", "pending", "processing", "done"]).default("failed") }))
    .query(async ({ input }) => {
      const d = db();
      const where = input.status !== "all" ? eq(s.outboxEvents.status, input.status) : undefined;
      const total = Number(((await d.execute(sql`SELECT COUNT(*) c FROM outbox_events WHERE ${where ?? sql`1=1`}`)) as unknown as [Array<{ c: number }>])[0][0]?.c ?? 0);
      const rows = await d
        .select({
          id: s.outboxEvents.id,
          type: s.outboxEvents.type,
          aggregateType: s.outboxEvents.aggregateType,
          aggregateId: s.outboxEvents.aggregateId,
          status: s.outboxEvents.status,
          attempts: s.outboxEvents.attempts,
          lastError: s.outboxEvents.lastError,
          availableAt: s.outboxEvents.availableAt,
          processedAt: s.outboxEvents.processedAt,
          createdAt: s.outboxEvents.createdAt,
        })
        .from(s.outboxEvents)
        .where(where)
        .orderBy(desc(s.outboxEvents.createdAt))
        .limit(input.pageSize)
        .offset((input.page - 1) * input.pageSize);
      return paged(rows, total, input);
    }),

  retryOutbox: staffProcedure("settings.manage")
    .input(z.object({ eventId: z.string().max(26) }))
    .mutation(async ({ ctx, input }) => {
      const d = db();
      const ev = (await d.select().from(s.outboxEvents).where(eq(s.outboxEvents.id, input.eventId)).limit(1))[0];
      if (!ev) throw notFound("Outbox event");
      await d.update(s.outboxEvents).set({ status: "pending", availableAt: new Date(), lastError: null, lockedUntil: null }).where(eq(s.outboxEvents.id, ev.id));
      await audit(d, {
        actorUserId: ctx.actor.user.id,
        actorRole: actorLabel(ctx.actor),
        action: "outbox.retry",
        entityType: "outbox_event",
        entityId: ev.id,
        before: { status: ev.status, attempts: ev.attempts },
        after: { status: "pending" },
      });
      return { ok: true };
    }),

  runMaintenance: staffProcedure("settings.manage")
    .input(z.object({ task: z.enum(["sweep_deadlines", "invalidate_match_cache"]) }))
    .mutation(async ({ ctx, input }) => {
      if (input.task === "sweep_deadlines") {
        await sweepDeadlines();
      } else {
        invalidateMatchCache();
      }
      await audit(db(), {
        actorUserId: ctx.actor.user.id,
        actorRole: actorLabel(ctx.actor),
        action: `maintenance.${input.task}`,
        entityType: "system",
        entityId: input.task,
      });
      return { ok: true, task: input.task, ranAt: new Date().toISOString() };
    }),

  /* ------------------------------------------ broadcast & announcements */
  broadcastPreview: staffProcedure("settings.manage")
    .input(z.object({ segment: z.enum(BROADCAST_SEGMENTS), emirateCode: z.string().max(8).optional() }))
    .query(async ({ input }) => {
      const ids = await resolveBroadcastRecipients(db(), input.segment, input.emirateCode);
      return { recipientCount: ids.length };
    }),

  sendBroadcast: staffProcedure("settings.manage")
    .input(z.object({
      segment: z.enum(BROADCAST_SEGMENTS),
      emirateCode: z.string().max(8).optional(),
      titleAr: z.string().trim().min(3).max(200),
      titleEn: z.string().trim().min(3).max(200),
      bodyAr: z.string().trim().min(3).max(600),
      bodyEn: z.string().trim().min(3).max(600),
      link: z.string().trim().max(240).optional(),
      priority: z.enum(["normal", "high"]).default("normal"),
    }))
    .mutation(async ({ ctx, input }) => {
    await assertRecentlyConfirmed(ctx); // a sensitive staff action: confirm it is you (10 minutes)
      rateLimit(`admin-broadcast:${ctx.actor.user.id}`, 10, 600_000);
      const link = input.link?.trim() || undefined;
      if (link && (!link.startsWith("/") || link.startsWith("//"))) {
        throw badRequest("Broadcast link must be an internal path starting with /");
      }
      const d = db();
      const recipientIds = await resolveBroadcastRecipients(d, input.segment, input.emirateCode);
      if (!recipientIds.length) throw badRequest("No active recipients match the selected audience");
      const campaignId = newId();
      await notify(d, recipientIds, {
        type: "admin.broadcast",
        titleAr: input.titleAr,
        titleEn: input.titleEn,
        bodyAr: input.bodyAr,
        bodyEn: input.bodyEn,
        link,
        priority: input.priority,
        dedupeKey: `broadcast:${campaignId}`,
      });
      await audit(d, {
        actorUserId: ctx.actor.user.id,
        actorRole: actorLabel(ctx.actor),
        action: "admin.broadcast",
        entityType: "broadcast",
        entityId: campaignId,
        after: {
          segment: input.segment,
          emirateCode: input.emirateCode ?? null,
          recipientCount: recipientIds.length,
          titleAr: input.titleAr,
          titleEn: input.titleEn,
          priority: input.priority,
          link: link ?? null,
        },
      });
      return { ok: true, campaignId, recipientCount: recipientIds.length };
    }),

  broadcastHistory: staffProcedure("settings.manage").query(async () => {
    const d = db();
    const rows = await d
      .select()
      .from(s.auditLogs)
      .where(eq(s.auditLogs.action, "admin.broadcast"))
      .orderBy(desc(s.auditLogs.createdAt))
      .limit(30);
    const uids = [...new Set(rows.map((r) => r.actorUserId).filter((x): x is number => typeof x === "number"))];
    const users = uids.length ? await d.select({ id: s.users.id, name: s.users.name }).from(s.users).where(inArray(s.users.id, uids)) : [];
    return rows.map((r) => {
      let after: Record<string, unknown> = {};
      if (typeof r.after === "string") {
        try {
          after = JSON.parse(r.after) as Record<string, unknown>;
        } catch {
          after = {};
        }
      } else if (r.after && typeof r.after === "object") {
        after = r.after as Record<string, unknown>;
      }
      return {
        id: r.id,
        campaignId: r.entityId ?? r.id,
        actorName: users.find((u) => u.id === r.actorUserId)?.name ?? null,
        segment: String(after.segment ?? "all_active"),
        emirateCode: (after.emirateCode as string | null) ?? null,
        recipientCount: Number(after.recipientCount ?? 0),
        titleAr: String(after.titleAr ?? ""),
        titleEn: String(after.titleEn ?? ""),
        priority: String(after.priority ?? "normal"),
        link: (after.link as string | null) ?? null,
        createdAt: r.createdAt,
      };
    });
  }),

  /* ------------------------------------------ maintenance (read-only) mode */
  getReadOnly: staffProcedure("settings.manage").query(async () => {
    const { readOnlyState, envReadOnly } = await import("./readOnly");
    return { ...(await readOnlyState()), lockedByServer: envReadOnly() };
  }),

  setReadOnly: staffProcedure("settings.manage")
    .input(z.object({ enabled: z.boolean(), messageAr: z.string().trim().max(300).optional(), messageEn: z.string().trim().max(300).optional() }))
    .mutation(async ({ ctx, input }) => {
    await assertRecentlyConfirmed(ctx); // a sensitive staff action: confirm it is you (10 minutes)
      const { saveReadOnly, readOnlyState, envReadOnly } = await import("./readOnly");
      if (envReadOnly() && !input.enabled) throw badRequest("Maintenance mode is set on the server (LABBIO_READ_ONLY) and can only be switched off there");
      const before = await readOnlyState();
      const after = await saveReadOnly(input, ctx.actor.user.id);
      await audit(db(), { actorUserId: ctx.actor.user.id, actorRole: actorLabel(ctx.actor), action: input.enabled ? "read_only.on" : "read_only.off", entityType: "system_setting", entityId: "read_only", before: { enabled: before.enabled }, after });
      return { ...(await readOnlyState()), lockedByServer: envReadOnly() };
    }),

  getAnnouncement: staffProcedure("settings.manage").query(async () => {
    const settings = await getSettings();
    return settings.announcement;
  }),

  saveAnnouncement: staffProcedure("settings.manage")
    .input(z.object({
      enabled: z.boolean(),
      tone: z.enum(["info", "warn", "teal"]).default("teal"),
      messageAr: z.string().trim().max(300),
      messageEn: z.string().trim().max(300),
      link: z.string().trim().max(240).optional().nullable(),
      linkLabelAr: z.string().trim().max(80).optional().nullable(),
      linkLabelEn: z.string().trim().max(80).optional().nullable(),
      expiresAt: z.string().trim().max(40).optional().nullable(),
    }))
    .mutation(async ({ ctx, input }) => {
      const link = input.link?.trim() || null;
      if (link && (!link.startsWith("/") || link.startsWith("//"))) {
        throw badRequest("Announcement link must be an internal path starting with /");
      }
      if (input.enabled && (input.messageAr.length < 3 || input.messageEn.length < 3)) {
        throw badRequest("Arabic and English announcement messages are required when enabled");
      }
      let expiresIso: string | null = null;
      if (input.expiresAt?.trim()) {
        const parsed = new Date(input.expiresAt.trim());
        if (Number.isNaN(parsed.getTime())) throw badRequest("Invalid expiry date");
        expiresIso = parsed.toISOString();
      }
      const payload: AnnouncementBanner = {
        enabled: input.enabled,
        tone: input.tone,
        messageAr: input.messageAr,
        messageEn: input.messageEn,
        link,
        linkLabelAr: input.linkLabelAr?.trim() || null,
        linkLabelEn: input.linkLabelEn?.trim() || null,
        expiresAt: expiresIso,
        updatedAt: new Date().toISOString(),
      };
      const d = db();
      await d.execute(sql`INSERT INTO system_settings (\`key\`, value, updatedByUserId) VALUES ('announcement', ${JSON.stringify(payload)}, ${ctx.actor.user.id}) ON DUPLICATE KEY UPDATE value = ${JSON.stringify(payload)}, updatedByUserId = ${ctx.actor.user.id}`);
      invalidateSettings();
      await audit(d, {
        actorUserId: ctx.actor.user.id,
        actorRole: actorLabel(ctx.actor),
        action: "announcement.update",
        entityType: "system_setting",
        entityId: "announcement",
        after: payload,
      });
      return { ok: true, announcement: payload };
    }),
});

export type AdminRouter = typeof adminRouter;
export async function staffAudit(tx: DbOrTx, userId: number, role: string, action: string, type: string, id: string, reason?: string) {
  await audit(tx, { actorUserId: userId, actorRole: role, action, entityType: type, entityId: id, reason: reason ?? null });
}

/** Offers still accepted while every award on them is cancelled (and they have at least one). */
async function staleAcceptedQuotes(d: Pick<ReturnType<typeof db>, "select">) {
  return d
    .select({ id: s.quotations.id, quoteNo: s.quotations.quoteNo, requestId: s.quotations.requestId, providerUserId: s.quotations.providerUserId })
    .from(s.quotations)
    .where(and(
      eq(s.quotations.status, "accepted"),
      sql`EXISTS (SELECT 1 FROM awards a WHERE a.quotationId = ${s.quotations.id})`,
      sql`NOT EXISTS (SELECT 1 FROM awards a WHERE a.quotationId = ${s.quotations.id} AND a.status <> 'cancelled')`,
    ))
    .limit(500);
}
