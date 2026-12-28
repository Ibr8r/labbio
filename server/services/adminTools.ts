/**
 * Admin tools added after the admin panel audit (docs/admin-panel-audit-ar.md):
 *  1. staff notes on a user, a company or a request (never shown to the user)
 *  2. read-only "view as" a user, audited (the context swap lives in _core/context.ts)
 *  3. staff invite providers to a request (reuses request_invitations and the matched-opportunity notice)
 *  4. saved support replies, and an alert when a ticket passes its reply deadline (sweeper)
 *  5. scheduled broadcasts (sweeper sends them)
 *  6. suspicious accounts (the same licence, tax number or phone on unrelated accounts; many sign-ups from one network)
 *  7. daily/weekly staff digest email (sweeper; real email only where email sending is configured, the demo mailbox otherwise)
 *  8. weekly trends for the dashboard
 *  9. bulk reminder to every account stuck without documents
 * 10. email wording per notification type, Arabic and English, with a preview
 */
import { TRPCError } from "@trpc/server";
import { and, asc, desc, eq, inArray, isNull, lte, sql } from "drizzle-orm";
import { z } from "zod";
import * as s from "../../drizzle/schema";
import { router } from "../_core/trpc";
import { remindAccount } from "./accountsBoard";
import { assertRecentlyConfirmed } from "./auth/reauth";
import { actorLabel, audit, badRequest, db, getSettings, invalidateSettings, newId, notFound, notify, staffProcedure, staffUserIds, type DbOrTx } from "./core";
import { renderNotificationEmail, type EmailTemplateOverride } from "./email/template";
import { EMAIL_CATEGORIES } from "./email/categories";
import { emailSendingConfigured, sendTransactionalEmail } from "./email/send";
import { ENV } from "../_core/env";
import { notifyMatched } from "./requests";
import { invalidateEmailTemplates } from "./emailTemplates";

const rows = <T>(r: unknown) => (r as unknown as [T[]])[0];

/* ------------------------------------------------------------------ 1. notes */
const noteEntity = z.object({ entityType: z.enum(["user", "organization", "request"]), entityId: z.string().trim().min(1).max(40) });

/* --------------------------------------------------------------- 2. view as */
export const VIEW_AS_READ_ONLY = "VIEW_AS_READ_ONLY";
/** Staff who can view as someone: platform admins and super admins (users.manage). */
export async function canViewAs(staffUserId: number, targetUserId: number): Promise<boolean> {
  if (staffUserId === targetUserId) return false;
  const d = db();
  const [u, roles, target, targetRoles] = await Promise.all([
    d.select({ role: s.users.role, status: s.users.status }).from(s.users).where(eq(s.users.id, staffUserId)).limit(1),
    d.select({ role: s.userRoles.role }).from(s.userRoles).where(and(eq(s.userRoles.userId, staffUserId), eq(s.userRoles.status, "active"))),
    d.select({ role: s.users.role, status: s.users.status }).from(s.users).where(eq(s.users.id, targetUserId)).limit(1),
    d.select({ role: s.userRoles.role }).from(s.userRoles).where(and(eq(s.userRoles.userId, targetUserId), eq(s.userRoles.status, "active"))),
  ]);
  if (u[0]?.status !== "active" || !target[0]) return false;
  const allowed = u[0].role === "admin" || roles.some((r) => r.role === "super_admin");
  // never another staff member's account
  const targetStaff = target[0].role === "admin" || targetRoles.some((r) => r.role === "support" || r.role === "supervisor" || r.role === "super_admin");
  return allowed && !targetStaff;
}

/* ------------------------------------------------------- 5. scheduled broadcast */
const broadcastPayload = z.object({
  segment: z.enum(["all_active", "buyers", "providers_all", "providers_verified", "providers_unverified", "suppliers"]),
  emirateCode: z.string().max(8).optional(),
  titleAr: z.string().trim().min(3).max(200),
  titleEn: z.string().trim().min(3).max(200),
  bodyAr: z.string().trim().min(3).max(600),
  bodyEn: z.string().trim().min(3).max(600),
  link: z.string().trim().max(240).optional(),
  priority: z.enum(["normal", "high"]).default("normal"),
});

/** Sends the scheduled broadcasts that are due (called by the sweeper). Each is claimed before sending, so it goes once. */
export async function sweepScheduledBroadcasts(now = new Date()): Promise<number> {
  const d = db();
  const due = await d.select().from(s.scheduledBroadcasts).where(and(eq(s.scheduledBroadcasts.status, "scheduled"), lte(s.scheduledBroadcasts.sendAt, now))).limit(10);
  let sent = 0;
  const { resolveBroadcastRecipients } = await import("./admin");
  for (const b of due) {
    const claim = await d.update(s.scheduledBroadcasts).set({ status: "sending" }).where(and(eq(s.scheduledBroadcasts.id, b.id), eq(s.scheduledBroadcasts.status, "scheduled")));
    if (!Number((claim as unknown as [{ affectedRows?: number }])[0]?.affectedRows ?? 0)) continue;
    try {
      const p = broadcastPayload.parse(b.payload);
      const ids = await resolveBroadcastRecipients(d, p.segment, p.emirateCode);
      if (ids.length) await notify(d, ids, { type: "admin.broadcast", titleAr: p.titleAr, titleEn: p.titleEn, bodyAr: p.bodyAr, bodyEn: p.bodyEn, link: p.link || undefined, priority: p.priority, dedupeKey: `broadcast:${b.id}` });
      await d.update(s.scheduledBroadcasts).set({ status: "sent", sentAt: new Date(), recipientCount: ids.length }).where(eq(s.scheduledBroadcasts.id, b.id));
      await audit(d, { actorUserId: b.createdByUserId, action: "admin.broadcast", entityType: "broadcast", entityId: b.id, after: { ...p, recipientCount: ids.length, scheduledFor: b.sendAt } });
      sent++;
    } catch (e) {
      await d.update(s.scheduledBroadcasts).set({ status: "failed", note: String((e as Error).message).slice(0, 300) }).where(eq(s.scheduledBroadcasts.id, b.id));
    }
  }
  return sent;
}

/* -------------------------------------------------- 4b. ticket reply deadline */
/** A ticket past its reply deadline: its assignee (or the supervisors when nobody has it) hear once. */
export async function sweepTicketSla(now = new Date()): Promise<number> {
  const d = db();
  const late = await d.select({ id: s.supportTickets.id, ticketNo: s.supportTickets.ticketNo, subject: s.supportTickets.subject, assignedToUserId: s.supportTickets.assignedToUserId })
    .from(s.supportTickets)
    .where(and(inArray(s.supportTickets.status, ["open", "in_progress"]), lte(s.supportTickets.slaDueAt, now)))
    .limit(100);
  if (!late.length) return 0;
  const supervisors = await staffUserIds(d, ["supervisor", "super_admin"]);
  let n = 0;
  for (const t of late) {
    const to = t.assignedToUserId ? [t.assignedToUserId] : supervisors;
    if (!to.length) continue;
    await notify(d, to, {
      type: "support.sla_overdue",
      titleAr: `تجاوزت التذكرة ${t.ticketNo} موعد الرد`, titleEn: `Ticket ${t.ticketNo} is past its reply deadline`,
      bodyAr: t.subject.slice(0, 160), bodyEn: t.subject.slice(0, 160),
      link: `/admin/tickets/${t.id}`, priority: "high", dedupeKey: `sla:${t.id}`,
    });
    n++;
  }
  return n;
}

/* ------------------------------------------------------------- 7. digest */
type DigestMode = "off" | "daily" | "weekly";
export async function digestFigures(since: Date) {
  const d = db();
  const one = async (q: ReturnType<typeof sql>) => Number(rows<{ c: number }>(await d.execute(q))[0]?.c ?? 0);
  const [users, requests, offers, awards, ticketsOpen, ticketsLate, verifWaiting, disputesOpen, errorsOpen] = await Promise.all([
    one(sql`SELECT COUNT(*) c FROM users WHERE createdAt >= ${since}`),
    one(sql`SELECT COUNT(*) c FROM service_requests WHERE status <> 'draft' AND createdAt >= ${since}`),
    one(sql`SELECT COUNT(*) c FROM quotations WHERE status NOT IN ('draft') AND createdAt >= ${since}`),
    one(sql`SELECT COUNT(*) c FROM awards WHERE createdAt >= ${since}`),
    one(sql`SELECT COUNT(*) c FROM support_tickets WHERE status NOT IN ('resolved','closed')`),
    one(sql`SELECT COUNT(*) c FROM support_tickets WHERE status IN ('open','in_progress') AND slaDueAt < NOW()`),
    one(sql`SELECT (SELECT COUNT(*) FROM provider_profiles WHERE verificationStatus IN ('pending','needs_information')) + (SELECT COUNT(*) FROM organizations WHERE verificationStatus IN ('pending','needs_information') AND sourceOrgId IS NULL) c`),
    one(sql`SELECT COUNT(*) c FROM disputes WHERE status NOT IN ('cancelled','resolved_buyer','resolved_provider','resolved_split')`),
    one(sql`SELECT COUNT(*) c FROM error_events WHERE status = 'open'`),
  ]);
  return { users, requests, offers, awards, ticketsOpen, ticketsLate, verifWaiting, disputesOpen, errorsOpen };
}

export function digestText(f: Awaited<ReturnType<typeof digestFigures>>, mode: "daily" | "weekly", locale: "ar" | "en") {
  const period = locale === "ar" ? (mode === "daily" ? "آخر 24 ساعة" : "آخر 7 أيام") : (mode === "daily" ? "last 24 hours" : "last 7 days");
  const lines = locale === "ar" ? [
    `ملخص المنصة (${period})`,
    `حسابات جديدة: ${f.users} · طلبات جديدة: ${f.requests} · عروض: ${f.offers} · ترسيات: ${f.awards}`,
    `بانتظار الإدارة الآن: توثيق ${f.verifWaiting} · تذاكر مفتوحة ${f.ticketsOpen} (متأخرة ${f.ticketsLate}) · نزاعات ${f.disputesOpen} · أخطاء مفتوحة ${f.errorsOpen}`,
  ] : [
    `Platform summary (${period})`,
    `New accounts: ${f.users} · New requests: ${f.requests} · Offers: ${f.offers} · Awards: ${f.awards}`,
    `Waiting for staff now: verification ${f.verifWaiting} · open tickets ${f.ticketsOpen} (late ${f.ticketsLate}) · disputes ${f.disputesOpen} · open errors ${f.errorsOpen}`,
  ];
  return { title: lines[0], body: lines.slice(1).join("\n") };
}

/** Sends the staff digest when one is due: daily after 07:00 UAE time, weekly on Sundays. Once per period (audit marks it). */
export async function sweepAdminDigest(now = new Date()): Promise<number> {
  const mode = ((await getSettings()).platform as { adminDigest?: DigestMode }).adminDigest ?? "off";
  if (mode === "off") return 0;
  const uae = new Date(now.getTime() + 4 * 3600_000);
  if (uae.getUTCHours() < 7) return 0;
  if (mode === "weekly" && uae.getUTCDay() !== 0) return 0;
  const key = `${mode}:${uae.toISOString().slice(0, 10)}`;
  const d = db();
  const done = (await d.select({ id: s.auditLogs.id }).from(s.auditLogs).where(and(eq(s.auditLogs.action, "admin.digest_sent"), eq(s.auditLogs.entityId, key))).limit(1))[0];
  if (done) return 0;
  const since = new Date(now.getTime() - (mode === "daily" ? 1 : 7) * 86400_000);
  const f = await digestFigures(since);
  const ids = await staffUserIds(d, ["supervisor", "super_admin"]);
  const people = ids.length ? await d.select({ id: s.users.id, email: s.users.email, locale: s.userSettings.locale }).from(s.users).leftJoin(s.userSettings, eq(s.userSettings.userId, s.users.id)).where(and(inArray(s.users.id, ids), eq(s.users.status, "active"))) : [];
  let sent = 0;
  const brand = String(((await getSettings()).brand as { brandName?: string }).brandName ?? "LabiBid");
  for (const p of people) {
    if (!p.email) continue;
    const locale = p.locale === "en" ? "en" : "ar";
    const t = digestText(f, mode, locale);
    const mail = renderNotificationEmail({ locale, brand, baseUrl: ENV.appBaseUrl, notification: { type: "admin.digest", titleAr: t.title, titleEn: t.title, bodyAr: t.body, bodyEn: t.body, link: "/admin" }, category: "account", unsubscribeUrl: null, settingsPath: "/admin/settings" });
    await sendTransactionalEmail({ to: p.email, subject: mail.subject, text: mail.text, html: mail.html }).then(() => { sent++; }).catch(() => undefined);
  }
  await audit(d, { action: "admin.digest_sent", entityType: "system", entityId: key, after: { recipients: sent, emailConfigured: emailSendingConfigured() } });
  return sent;
}

/* ----------------------------------------------------- 6. suspicious accounts */
async function suspicious() {
  const d = db();
  // the same licence or tax number on companies whose owners are different people (one owner opening a provider
  // company and a merchant from their own company is expected and is not listed)
  const sameLicence = rows<{ v: string; n: number; owners: number; ids: string }>(await d.execute(sql`
    SELECT o.licenseNo v, COUNT(DISTINCT o.id) n, COUNT(DISTINCT m.userId) owners, GROUP_CONCAT(DISTINCT o.id) ids
    FROM organizations o LEFT JOIN organization_members m ON m.orgId = o.id AND m.orgRole = 'owner' AND m.status = 'active'
    WHERE o.licenseNo IS NOT NULL AND o.licenseNo <> '' GROUP BY o.licenseNo HAVING COUNT(DISTINCT m.userId) > 1 ORDER BY n DESC LIMIT 50`));
  const sameTax = rows<{ v: string; n: number; owners: number; ids: string }>(await d.execute(sql`
    SELECT o.taxRegNo v, COUNT(DISTINCT o.id) n, COUNT(DISTINCT m.userId) owners, GROUP_CONCAT(DISTINCT o.id) ids
    FROM organizations o LEFT JOIN organization_members m ON m.orgId = o.id AND m.orgRole = 'owner' AND m.status = 'active'
    WHERE o.taxRegNo IS NOT NULL AND o.taxRegNo <> '' GROUP BY o.taxRegNo HAVING COUNT(DISTINCT m.userId) > 1 ORDER BY n DESC LIMIT 50`));
  const provLicence = rows<{ v: string; n: number; ids: string }>(await d.execute(sql`
    SELECT licenseNo v, COUNT(DISTINCT userId) n, GROUP_CONCAT(DISTINCT userId) ids FROM provider_profiles
    WHERE licenseNo IS NOT NULL AND licenseNo <> '' AND orgId IS NULL GROUP BY licenseNo HAVING COUNT(DISTINCT userId) > 1 ORDER BY n DESC LIMIT 50`));
  const samePhone = rows<{ v: string; n: number; ids: string }>(await d.execute(sql`
    SELECT phone v, COUNT(*) n, GROUP_CONCAT(id) ids FROM users WHERE phone IS NOT NULL AND phone <> '' AND status <> 'closed'
    GROUP BY phone HAVING COUNT(*) > 1 ORDER BY n DESC LIMIT 50`));
  // many first sign-ins from one network (masked address) in the last 7 days
  const sameNetwork = rows<{ v: string; n: number; ids: string }>(await d.execute(sql`
    SELECT f.ipMasked v, COUNT(*) n, GROUP_CONCAT(f.userId) ids FROM (
      SELECT us.userId, SUBSTRING_INDEX(GROUP_CONCAT(us.ipMasked ORDER BY us.createdAt), ',', 1) ipMasked, MIN(us.createdAt) firstAt
      FROM user_sessions us GROUP BY us.userId) f
    WHERE f.firstAt > DATE_SUB(NOW(), INTERVAL 7 DAY) AND f.ipMasked IS NOT NULL AND f.ipMasked <> ''
    GROUP BY f.ipMasked HAVING COUNT(*) >= 4 ORDER BY n DESC LIMIT 30`));
  const orgIds = [...new Set([...sameLicence, ...sameTax].flatMap((r) => String(r.ids).split(",")))].filter(Boolean);
  const userIds = [...new Set([...provLicence, ...samePhone, ...sameNetwork].flatMap((r) => String(r.ids).split(",").map(Number)))].filter((x) => Number.isFinite(x) && x > 0);
  const [orgs, users] = await Promise.all([
    orgIds.length ? d.select({ id: s.organizations.id, name: s.organizations.name, orgNo: s.organizations.orgNo, type: s.organizations.type, verificationStatus: s.organizations.verificationStatus }).from(s.organizations).where(inArray(s.organizations.id, orgIds)) : [],
    userIds.length ? d.select({ id: s.users.id, name: s.users.name, accountNo: s.users.accountNo, status: s.users.status, createdAt: s.users.createdAt }).from(s.users).where(inArray(s.users.id, userIds)) : [],
  ]);
  const og = (ids: string) => String(ids).split(",").map((id) => orgs.find((o) => o.id === id)).filter(Boolean);
  const us = (ids: string) => String(ids).split(",").map((id) => users.find((u) => u.id === Number(id))).filter(Boolean);
  const mask = (v: string) => (v.length > 4 ? `${"•".repeat(Math.max(0, v.length - 4))}${v.slice(-4)}` : v);
  return {
    groups: [
      ...sameLicence.map((r) => ({ kind: "licence" as const, value: r.v, count: Number(r.n), orgs: og(r.ids), users: [] as typeof users })),
      ...sameTax.map((r) => ({ kind: "tax" as const, value: r.v, count: Number(r.n), orgs: og(r.ids), users: [] as typeof users })),
      ...provLicence.map((r) => ({ kind: "provider_licence" as const, value: r.v, count: Number(r.n), orgs: [] as typeof orgs, users: us(r.ids) })),
      ...samePhone.map((r) => ({ kind: "phone" as const, value: mask(r.v), count: Number(r.n), orgs: [] as typeof orgs, users: us(r.ids) })),
      ...sameNetwork.map((r) => ({ kind: "network" as const, value: r.v, count: Number(r.n), orgs: [] as typeof orgs, users: us(r.ids) })),
    ],
  };
}

/* -------------------------------------------------------------- 8. trends */
async function weeklyTrends(weeks: number) {
  const d = db();
  const since = new Date(Date.now() - weeks * 7 * 86400_000);
  const series = async (table: string, where = "1=1") => rows<{ wk: string; c: number }>(await d.execute(sql.raw(
    `SELECT DATE_FORMAT(DATE_SUB(DATE(createdAt), INTERVAL WEEKDAY(createdAt) DAY), '%Y-%m-%d') wk, COUNT(*) c FROM ${table} WHERE createdAt >= '${since.toISOString().slice(0, 19).replace("T", " ")}' AND ${where} GROUP BY wk ORDER BY wk`)));
  const [users, requests, offers, awards, tickets] = await Promise.all([
    series("users"), series("service_requests", "status <> 'draft'"), series("quotations", "status <> 'draft'"), series("awards"), series("support_tickets"),
  ]);
  // every week present (zeros included), Monday-based
  const start = new Date(since); start.setUTCHours(0, 0, 0, 0); start.setUTCDate(start.getUTCDate() - ((start.getUTCDay() + 6) % 7));
  const keys: string[] = [];
  for (let t = start.getTime(); t <= Date.now(); t += 7 * 86400_000) keys.push(new Date(t).toISOString().slice(0, 10));
  const fill = (r: Array<{ wk: string; c: number }>) => keys.map((k) => Number(r.find((x) => x.wk === k)?.c ?? 0));
  return { weeks: keys, users: fill(users), requests: fill(requests), offers: fill(offers), awards: fill(awards), tickets: fill(tickets) };
}

/* ------------------------------------------------------- 10. email wording */
const NOTIFICATION_TYPES = [
  "*", "request.matched", "request.matched_reminder", "request.invited", "request.deadline", "request.extended", "request.recategorized", "quote.received", "quote.shortlisted",
  "quote.awarded", "quote.rejected", "award.created", "message.new", "verification.reminder", "verification.approved", "verification.rejected",
  "support.reply", "dispute.opened", "invoice.due", "admin.broadcast", "auth.new_device",
] as const;
const templateInput = z.object({
  type: z.string().trim().min(1).max(60),
  subjectAr: z.string().trim().max(200).optional().nullable(), subjectEn: z.string().trim().max(200).optional().nullable(),
  introAr: z.string().trim().max(1000).optional().nullable(), introEn: z.string().trim().max(1000).optional().nullable(),
  buttonAr: z.string().trim().max(60).optional().nullable(), buttonEn: z.string().trim().max(60).optional().nullable(),
  footerAr: z.string().trim().max(400).optional().nullable(), footerEn: z.string().trim().max(400).optional().nullable(),
  isActive: z.boolean().default(true),
});
const toOverride = (t: z.infer<typeof templateInput> | typeof s.emailTemplates.$inferSelect, locale: "ar" | "en"): EmailTemplateOverride => locale === "ar"
  ? { subject: t.subjectAr || null, intro: t.introAr || null, button: t.buttonAr || null, footer: t.footerAr || null }
  : { subject: t.subjectEn || null, intro: t.introEn || null, button: t.buttonEn || null, footer: t.footerEn || null };

/* ================================================================== router */
export const adminToolsRouter = router({
  /* 1 ─ notes */
  notes: staffProcedure("support.manage").input(noteEntity).query(async ({ input }) => {
    const d = db();
    const list = await d.select().from(s.staffNotes).where(and(eq(s.staffNotes.entityType, input.entityType), eq(s.staffNotes.entityId, input.entityId), isNull(s.staffNotes.removedAt))).orderBy(desc(s.staffNotes.pinned), desc(s.staffNotes.createdAt)).limit(200);
    const ids = [...new Set(list.map((n) => n.authorUserId))];
    const authors = ids.length ? await d.select({ id: s.users.id, name: s.users.name }).from(s.users).where(inArray(s.users.id, ids)) : [];
    return list.map((n) => ({ id: n.id, body: n.body, pinned: n.pinned, createdAt: n.createdAt, authorUserId: n.authorUserId, authorName: authors.find((a) => a.id === n.authorUserId)?.name ?? null }));
  }),
  addNote: staffProcedure("support.manage").input(noteEntity.extend({ body: z.string().trim().min(2).max(4000), pinned: z.boolean().default(false) })).mutation(async ({ ctx, input }) => {
    const d = db();
    const id = newId();
    await d.insert(s.staffNotes).values({ id, entityType: input.entityType, entityId: input.entityId, body: input.body, pinned: input.pinned, authorUserId: ctx.actor.user.id });
    await audit(d, { actorUserId: ctx.actor.user.id, actorRole: actorLabel(ctx.actor), action: "staff.note_add", entityType: input.entityType, entityId: input.entityId, after: { noteId: id, pinned: input.pinned } });
    return { id };
  }),
  setNotePinned: staffProcedure("support.manage").input(z.object({ id: z.string().max(26), pinned: z.boolean() })).mutation(async ({ input }) => {
    await db().update(s.staffNotes).set({ pinned: input.pinned }).where(eq(s.staffNotes.id, input.id));
    return { ok: true };
  }),
  /** The author or a supervisor hides a note (kept in the database, with who and when). */
  removeNote: staffProcedure("support.manage").input(z.object({ id: z.string().max(26) })).mutation(async ({ ctx, input }) => {
    const d = db();
    const n = (await d.select().from(s.staffNotes).where(eq(s.staffNotes.id, input.id)).limit(1))[0];
    if (!n || n.removedAt) throw notFound("Note");
    const senior = ctx.actor.platformAdmin || ctx.actor.roles.some((r) => r.role === "supervisor" || r.role === "super_admin");
    if (n.authorUserId !== ctx.actor.user.id && !senior) throw new TRPCError({ code: "FORBIDDEN", message: "Only the author or a supervisor can remove a note" });
    await d.update(s.staffNotes).set({ removedAt: new Date(), removedByUserId: ctx.actor.user.id }).where(eq(s.staffNotes.id, n.id));
    await audit(d, { actorUserId: ctx.actor.user.id, actorRole: actorLabel(ctx.actor), action: "staff.note_remove", entityType: n.entityType, entityId: n.entityId, before: { noteId: n.id } });
    return { ok: true };
  }),

  /* 2 ─ view as (read only) */
  startViewAs: staffProcedure("users.manage").input(z.object({ userId: z.number().int().positive(), reason: z.string().trim().min(3).max(400) })).mutation(async ({ ctx, input }) => {
    await assertRecentlyConfirmed(ctx);
    if (!(await canViewAs(ctx.actor.user.id, input.userId))) throw new TRPCError({ code: "FORBIDDEN", message: "This account cannot be viewed this way" });
    const u = (await db().select({ id: s.users.id, name: s.users.name, accountNo: s.users.accountNo }).from(s.users).where(eq(s.users.id, input.userId)).limit(1))[0];
    await audit(db(), { actorUserId: ctx.actor.user.id, actorRole: actorLabel(ctx.actor), action: "user.view_as", entityType: "user", entityId: String(input.userId), reason: input.reason });
    return { userId: u.id, name: u.name, accountNo: u.accountNo };
  }),

  /* 3 ─ invite providers to a request */
  inviteCandidates: staffProcedure("moderation.manage").input(z.object({ requestId: z.string().max(26), q: z.string().trim().max(80).optional() })).query(async ({ input }) => {
    const d = db();
    const r = (await d.select().from(s.serviceRequests).where(eq(s.serviceRequests.id, input.requestId)).limit(1))[0];
    if (!r) throw notFound("Request");
    const invited = new Set((await d.select({ u: s.requestInvitations.providerUserId }).from(s.requestInvitations).where(eq(s.requestInvitations.requestId, r.id))).map((x) => x.u));
    const like = input.q ? `%${input.q.replace(/[\\%_]/g, (c) => `\\${c}`)}%` : null;
    const list = await d.select({ userId: s.providerProfiles.userId, profileId: s.providerProfiles.id, name: s.providerProfiles.displayName, providerNo: s.providerProfiles.providerNo, verificationStatus: s.providerProfiles.verificationStatus, inCategory: sql<number>`EXISTS (SELECT 1 FROM provider_categories pc WHERE pc.providerProfileId = ${s.providerProfiles.id} AND pc.categoryId = ${r.categoryId ?? ""})` })
      .from(s.providerProfiles)
      .where(like ? sql`(${s.providerProfiles.displayName} LIKE ${like} OR ${s.providerProfiles.providerNo} LIKE ${like})` : sql`EXISTS (SELECT 1 FROM provider_categories pc WHERE pc.providerProfileId = ${s.providerProfiles.id} AND pc.categoryId = ${r.categoryId ?? ""})`)
      .orderBy(desc(sql`verificationStatus = 'verified'`), asc(s.providerProfiles.displayName))
      .limit(40);
    return { request: { id: r.id, requestNo: r.requestNo, title: r.title, status: r.status }, candidates: list.filter((p) => p.userId !== r.buyerUserId).map((p) => ({ ...p, inCategory: Boolean(Number(p.inCategory)), invited: invited.has(p.userId) })) };
  }),
  inviteProviders: staffProcedure("moderation.manage").input(z.object({ requestId: z.string().max(26), providerUserIds: z.array(z.number().int().positive()).min(1).max(30), reason: z.string().trim().min(3).max(400) })).mutation(async ({ ctx, input }) => {
    const d = db();
    return d.transaction(async (tx) => {
      const r = (await tx.select().from(s.serviceRequests).where(eq(s.serviceRequests.id, input.requestId)).limit(1))[0];
      if (!r) throw notFound("Request");
      if (r.status !== "published") throw badRequest("Providers can be invited only while the request is open");
      const already = new Set((await tx.select({ u: s.requestInvitations.providerUserId }).from(s.requestInvitations).where(eq(s.requestInvitations.requestId, r.id))).map((x) => x.u));
      const profiles = await tx.select({ userId: s.providerProfiles.userId, id: s.providerProfiles.id }).from(s.providerProfiles).where(inArray(s.providerProfiles.userId, input.providerUserIds));
      const fresh = profiles.filter((p) => !already.has(p.userId) && p.userId !== r.buyerUserId);
      const uniq = [...new Map(fresh.map((p) => [p.userId, p])).values()];
      for (const p of uniq) await tx.insert(s.requestInvitations).values({ id: newId(), requestId: r.id, providerUserId: p.userId, invitedByUserId: ctx.actor.user.id });
      if (uniq.length) await notifyMatched(tx, uniq.map((p) => ({ userId: p.userId, profileId: p.id })), r.id, {
        type: "request.invited", titleAr: "دعوة لتقديم عرض على فرصة", titleEn: "You are invited to make an offer",
        bodyAr: `دعاك فريق لبيبد إلى فرصة تناسب تخصصك: ${r.title.slice(0, 120)}`, bodyEn: `The LabiBid team invited you to an opportunity that fits your work: ${r.title.slice(0, 120)}`,
        dedupeKey: `admin-invite:${r.id}`,
      });
      await audit(tx, { actorUserId: ctx.actor.user.id, actorRole: actorLabel(ctx.actor), action: "request.admin_invite", entityType: "service_request", entityId: r.id, requestId: r.id, reason: input.reason, after: { invited: uniq.map((p) => p.userId) } });
      return { invited: uniq.length, skipped: input.providerUserIds.length - uniq.length };
    });
  }),

  /* 4 ─ saved replies */
  cannedReplies: staffProcedure("support.manage").input(z.object({ all: z.boolean().default(false) }).optional()).query(async ({ input }) => {
    return db().select().from(s.cannedReplies).where(input?.all ? undefined : eq(s.cannedReplies.isActive, true)).orderBy(asc(s.cannedReplies.titleAr)).limit(200);
  }),
  saveCannedReply: staffProcedure("moderation.manage").input(z.object({
    id: z.string().max(26).optional(), titleAr: z.string().trim().min(2).max(120), titleEn: z.string().trim().min(2).max(120),
    bodyAr: z.string().trim().min(2).max(4000), bodyEn: z.string().trim().min(2).max(4000), category: z.string().max(40).nullable().optional(), isActive: z.boolean().default(true),
  })).mutation(async ({ ctx, input }) => {
    const d = db();
    const vals = { titleAr: input.titleAr, titleEn: input.titleEn, bodyAr: input.bodyAr, bodyEn: input.bodyEn, category: input.category || null, isActive: input.isActive };
    let id = input.id;
    if (id) await d.update(s.cannedReplies).set(vals).where(eq(s.cannedReplies.id, id));
    else { id = newId(); await d.insert(s.cannedReplies).values({ id, ...vals, createdByUserId: ctx.actor.user.id }); }
    await audit(d, { actorUserId: ctx.actor.user.id, actorRole: actorLabel(ctx.actor), action: input.id ? "support.canned_update" : "support.canned_create", entityType: "canned_reply", entityId: id, after: { titleAr: input.titleAr, isActive: input.isActive } });
    return { id };
  }),

  /* 5 ─ scheduled broadcasts */
  scheduleBroadcast: staffProcedure("settings.manage").input(broadcastPayload.extend({ sendAt: z.coerce.date() })).mutation(async ({ ctx, input }) => {
    await assertRecentlyConfirmed(ctx);
    const { sendAt, ...payload } = input;
    if (sendAt.getTime() < Date.now() + 60_000) throw badRequest("Choose a time at least one minute from now");
    if (sendAt.getTime() > Date.now() + 90 * 86400_000) throw badRequest("Choose a time within 90 days");
    if (payload.link && (!payload.link.startsWith("/") || payload.link.startsWith("//"))) throw badRequest("Broadcast link must be an internal path starting with /");
    const id = newId();
    await db().insert(s.scheduledBroadcasts).values({ id, payload, sendAt, createdByUserId: ctx.actor.user.id });
    await audit(db(), { actorUserId: ctx.actor.user.id, actorRole: actorLabel(ctx.actor), action: "admin.broadcast_scheduled", entityType: "broadcast", entityId: id, after: { ...payload, sendAt } });
    return { id };
  }),
  scheduledBroadcasts: staffProcedure("settings.manage").query(async () => {
    const d = db();
    const list = await d.select().from(s.scheduledBroadcasts).orderBy(desc(s.scheduledBroadcasts.sendAt)).limit(50);
    const ids = [...new Set(list.map((b) => b.createdByUserId))];
    const names = ids.length ? await d.select({ id: s.users.id, name: s.users.name }).from(s.users).where(inArray(s.users.id, ids)) : [];
    return list.map((b) => ({ ...b, createdByName: names.find((n) => n.id === b.createdByUserId)?.name ?? null }));
  }),
  cancelScheduledBroadcast: staffProcedure("settings.manage").input(z.object({ id: z.string().max(26) })).mutation(async ({ ctx, input }) => {
    const d = db();
    const r = await d.update(s.scheduledBroadcasts).set({ status: "cancelled" }).where(and(eq(s.scheduledBroadcasts.id, input.id), eq(s.scheduledBroadcasts.status, "scheduled")));
    if (!Number((r as unknown as [{ affectedRows?: number }])[0]?.affectedRows ?? 0)) throw badRequest("Only a broadcast that has not been sent can be cancelled");
    await audit(d, { actorUserId: ctx.actor.user.id, actorRole: actorLabel(ctx.actor), action: "admin.broadcast_cancelled", entityType: "broadcast", entityId: input.id });
    return { ok: true };
  }),

  /* 6 ─ suspicious accounts */
  suspicious: staffProcedure("verification.review").query(() => suspicious()),

  /* 7 ─ digest */
  digestSettings: staffProcedure("settings.manage").query(async () => {
    const mode = ((await getSettings()).platform as { adminDigest?: DigestMode }).adminDigest ?? "off";
    return { mode, emailConfigured: emailSendingConfigured(), preview: digestText(await digestFigures(new Date(Date.now() - (mode === "weekly" ? 7 : 1) * 86400_000)), mode === "weekly" ? "weekly" : "daily", "ar") };
  }),
  setDigest: staffProcedure("settings.manage").input(z.object({ mode: z.enum(["off", "daily", "weekly"]) })).mutation(async ({ ctx, input }) => {
    const d = db();
    const before = ((await getSettings()).platform as { adminDigest?: DigestMode }).adminDigest ?? "off";
    await d.execute(sql`UPDATE system_settings SET value = JSON_SET(value, '$.adminDigest', ${input.mode}) WHERE \`key\` = 'platform' AND JSON_VALID(value)`);
    invalidateSettings();
    await audit(d, { actorUserId: ctx.actor.user.id, actorRole: actorLabel(ctx.actor), action: "settings.admin_digest", entityType: "system_setting", entityId: "platform", before: { adminDigest: before }, after: { adminDigest: input.mode } });
    return { ok: true };
  }),

  /* 8 ─ trends */
  trends: staffProcedure("reports.view").input(z.object({ weeks: z.number().int().min(4).max(26).default(12) }).optional()).query(({ input }) => weeklyTrends(input?.weeks ?? 12)),

  /* 9 ─ bulk reminder: every account stuck without documents for over a day (each at most once a day) */
  remindStuckAtDocuments: staffProcedure("verification.review").mutation(async ({ ctx }) => {
    const d = db();
    const dayAgo = new Date(Date.now() - 86400_000);
    const [orgs, provs] = await Promise.all([
      d.select({ id: s.organizations.id }).from(s.organizations).where(and(eq(s.organizations.verificationStatus, "not_submitted"), isNull(s.organizations.sourceOrgId), lte(s.organizations.createdAt, dayAgo))).limit(500),
      d.select({ id: s.providerProfiles.id }).from(s.providerProfiles).where(and(eq(s.providerProfiles.verificationStatus, "not_submitted"), isNull(s.providerProfiles.orgId), lte(s.providerProfiles.createdAt, dayAgo))).limit(500),
    ]);
    let sent = 0, skipped = 0;
    for (const o of orgs) { const r = await remindAccount(d, { kind: "organization", id: o.id }); if (r.sent) sent++; else skipped++; }
    for (const p of provs) { const r = await remindAccount(d, { kind: "provider", id: p.id }); if (r.sent) sent++; else skipped++; }
    await audit(d, { actorUserId: ctx.actor.user.id, actorRole: actorLabel(ctx.actor), action: "verification.bulk_remind", entityType: "system", entityId: "documents", after: { sent, skipped } });
    return { sent, skipped };
  }),

  /* 10 ─ email wording */
  emailTemplates: staffProcedure("settings.manage").query(async () => {
    const saved = await db().select().from(s.emailTemplates).orderBy(asc(s.emailTemplates.type));
    return { types: [...NOTIFICATION_TYPES], categories: [...EMAIL_CATEGORIES], saved };
  }),
  saveEmailTemplate: staffProcedure("settings.manage").input(templateInput).mutation(async ({ ctx, input }) => {
    const d = db();
    const existing = (await d.select().from(s.emailTemplates).where(eq(s.emailTemplates.type, input.type)).limit(1))[0];
    const vals = { subjectAr: input.subjectAr || null, subjectEn: input.subjectEn || null, introAr: input.introAr || null, introEn: input.introEn || null, buttonAr: input.buttonAr || null, buttonEn: input.buttonEn || null, footerAr: input.footerAr || null, footerEn: input.footerEn || null, isActive: input.isActive, updatedByUserId: ctx.actor.user.id };
    if (existing) await d.update(s.emailTemplates).set(vals).where(eq(s.emailTemplates.id, existing.id));
    else await d.insert(s.emailTemplates).values({ id: newId(), type: input.type, ...vals });
    invalidateEmailTemplates();
    await audit(d, { actorUserId: ctx.actor.user.id, actorRole: actorLabel(ctx.actor), action: "email.template_save", entityType: "email_template", entityId: input.type, before: existing ? { subjectAr: existing.subjectAr, subjectEn: existing.subjectEn, isActive: existing.isActive } : null, after: { subjectAr: vals.subjectAr, subjectEn: vals.subjectEn, isActive: vals.isActive } });
    return { ok: true };
  }),
  previewEmail: staffProcedure("settings.manage").input(templateInput.extend({ locale: z.enum(["ar", "en"]) })).query(async ({ input }) => {
    const brand = String(((await getSettings()).brand as { brandName?: string }).brandName ?? "LabiBid");
    const sample = { type: input.type === "*" ? "request.matched" : input.type, titleAr: "فرصة جديدة مطابقة لتخصصك", titleEn: "A new opportunity matches your work", bodyAr: "صيانة مكيفات سبليت في فيلا · دبي", bodyEn: "Split AC maintenance in a villa · Dubai", link: "/provider/opportunities" };
    return renderNotificationEmail({ locale: input.locale, brand, baseUrl: ENV.appBaseUrl, notification: sample, category: "opportunities", unsubscribeUrl: null, settingsPath: "/account/notifications", override: input.isActive ? toOverride(input, input.locale) : null });
  }),
});

export type { DbOrTx };
