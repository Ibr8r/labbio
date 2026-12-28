import { sweepWarrantyEnding } from "./warranty";
import { bumpDataEpoch } from "../_core/dataEpoch";
import { deliverTextAlert, TEXT_EVENT } from "./textAlerts";
import { deliverWebhook, WEBHOOK_EVENT } from "./companyApi";
import { sweepSiteVisitReminders } from "./siteVisits";
import { withOwner } from "./projectOwner";
import { creditedFor, invoiceBalance } from "./credits";
import { INVOICE_OPEN, dueStage } from "../../shared/invoiceDue";
import { writeAllowed } from "./readOnly";
import { isLate, loadQueue, syncDerivedVerification, verificationReviewers } from "./verification";
import { assignRecordNumbers } from "./recordNumbers";
import { VERIF_LATE_HOURS, formatWait, waitHours } from "../../shared/verificationWait";
import { and, asc, eq, gt, inArray, isNotNull, isNull, lte, sql } from "drizzle-orm";
import { RENEWAL_WINDOW_DAYS } from "../../shared/verificationLock";
import * as s from "../../drizzle/schema";
import { sweepFinalOfferRounds } from "./finalOffer";
import { sweepMaintenance } from "./maintenance";
import { db, notify, notifySides, audit, newId, staffUserIds } from "./core";
import { matchProviders, notifyMatched, profileBase } from "./requests";

/** A profile's verification page: the merchant's own (with its account) or the service provider's. */
const verificationLink = (slot: string) => { const { base, org } = profileBase(slot); return `${base}/verification${org ? `?org=${org}` : ""}`; };
import { noOfferAlertDue } from "../../shared/noOffers";
import { QUOTE_REMIND_BEFORE_MS, hoursLeft, quoteReminderWindow, viewerIsDue } from "../../shared/quoteReminder";
import { EMAIL_EVENT, deliverNotificationEmail } from "./email/send";
import { sweepPaymentStages } from "./paymentStages";
import { sweepGroupAutoPublish } from "./groupAutoPublish";
import { sweepSigning } from "./signingLapse";
import { moveStatus } from "./transitions";
import { INVOICE_SM, type InvoiceStatus } from "../domain/statemachine";
import { TRPCError } from "@trpc/server";

/**
 * In-process worker: outbox dispatcher + deadline sweeper.
 * Single-instance limitation: the sweeper is idempotent (all updates are guarded by status predicates), but the
 * interval runner is not coordinated across replicas. Move to a queue/scheduler when running more than one instance
 * (see architecture.md). Email is delivered over SMTP (services/email); important events also go by SMS/WhatsApp to those who choose it (services/textAlerts); push is not implemented.
 */

type OutboxRow = typeof s.outboxEvents.$inferSelect;
type HandleResult = { ok: true; note?: string } | { ok: false; reason: string; permanent?: boolean } | { deferUntil: Date; note: string };

async function handleEvent(ev: OutboxRow): Promise<HandleResult> {
  if (ev.type === EMAIL_EVENT) return deliverNotificationEmail((ev.payload ?? {}) as Record<string, unknown>);
  if (ev.type === TEXT_EVENT) return deliverTextAlert(db(), (ev.payload ?? {}) as Record<string, unknown>);
  if (ev.type === WEBHOOK_EVENT) return deliverWebhook((ev.payload ?? {}) as Record<string, unknown>);
  // Pre-SMTP builds queued template-only events without a recipient; email now follows each in-app notification.
  if (ev.type === "notify.email") return { ok: true, note: "superseded: email is sent from the in-app notification (email.notification)" };
  return { ok: false, reason: `unknown_event_type:${ev.type}`, permanent: true };
}

export async function processOutbox(limit = 20): Promise<{ processed: number; failed: number }> {
  const d = db();
  const now = new Date();
  const due = await d
    .select()
    .from(s.outboxEvents)
    .where(sql`(${s.outboxEvents.status} = 'pending' OR (${s.outboxEvents.status} = 'processing' AND ${s.outboxEvents.lockedUntil} < ${now})) AND ${s.outboxEvents.availableAt} <= ${now}`)
    .orderBy(asc(s.outboxEvents.createdAt))
    .limit(limit);
  let processed = 0, failed = 0;
  for (const ev of due) {
    // claim: only one worker wins the row
    const [res] = await d.execute(sql`UPDATE outbox_events SET status='processing', attempts=attempts+1, lockedUntil=DATE_ADD(NOW(), INTERVAL 60 SECOND) WHERE id=${ev.id} AND (status='pending' OR (status='processing' AND lockedUntil < NOW()))`);
    if (Number((res as { affectedRows?: number }).affectedRows ?? 0) === 0) continue;
    try {
      const out = await handleEvent(ev);
      if ("deferUntil" in out) {
        // not a failure (e.g. no texts at night): back to the queue for later, without using up an attempt
        await d.update(s.outboxEvents).set({ status: "pending", lockedUntil: null, attempts: ev.attempts, availableAt: out.deferUntil, lastError: out.note.slice(0, 500) }).where(eq(s.outboxEvents.id, ev.id));
        continue;
      }
      if (out.ok) {
        await d.update(s.outboxEvents).set({ status: "done", processedAt: new Date(), lockedUntil: null, lastError: out.note?.slice(0, 500) ?? null }).where(eq(s.outboxEvents.id, ev.id));
        processed++;
      } else {
        const retryable = ev.attempts + 1 < 5 && !out.permanent;
        await d
          .update(s.outboxEvents)
          .set({ status: retryable ? "pending" : "failed", lockedUntil: null, lastError: out.reason.slice(0, 500), availableAt: new Date(Date.now() + Math.min(600_000, 30_000 * Math.pow(2, ev.attempts))) })
          .where(eq(s.outboxEvents.id, ev.id));
        failed++;
      }
    } catch (e) {
      await d.update(s.outboxEvents).set({ status: ev.attempts + 1 >= 5 ? "failed" : "pending", lockedUntil: null, lastError: String((e as Error).message).slice(0, 500) }).where(eq(s.outboxEvents.id, ev.id));
      failed++;
    }
  }
  return { processed, failed };
}

export type SweepResult = { auctionsStarted: number; auctionsClosed: number; requestsClosed: number; quotesExpired: number; verificationsExpired: number; disputesEscalated: number; nearDeadline: number; finalRoundsClosed: number; visitsMissed: number; siteVisitReminders: number; maintenancePlansEnded: number; licencesExpired: number; expiryReminders: number; noOfferAlerts: number; verificationLate: number; quoteReminders: number; tenderReminders: number; warrantyEnding: number; invoicesDue: number; paymentStagesDue: number; groupsPublished: number; broadcastsSent?: number; ticketsLate?: number; digestsSent?: number; signReminders?: number; awardsLapsed?: number };

const EMPTY_SWEEP: SweepResult = { auctionsStarted: 0, auctionsClosed: 0, requestsClosed: 0, quotesExpired: 0, verificationsExpired: 0, disputesEscalated: 0, nearDeadline: 0, finalRoundsClosed: 0, visitsMissed: 0, siteVisitReminders: 0, maintenancePlansEnded: 0, licencesExpired: 0, expiryReminders: 0, noOfferAlerts: 0, verificationLate: 0, quoteReminders: 0, tenderReminders: 0, warrantyEnding: 0, invoicesDue: 0, paymentStagesDue: 0, groupsPublished: 0 };

const DAY = 86_400_000;
const dayKey = (d: Date) => d.toISOString().slice(0, 10);
const fmtDay = (d: Date, locale: "ar" | "en") => d.toLocaleDateString(locale === "ar" ? "ar-AE" : "en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "Asia/Dubai" });

/**
 * Verification and licence expiry. Reminders go 60 (when uploads open again for the renewal), 30 and 7 days before (once per expiry date, so a renewal
 * with a new date reminds again). On the day: a provider account's verification and a company's
 * verification (when its trade licence lapses) become "expired", and the people concerned are told.
 * Idempotent: every write is guarded by the current status and every notice has a dedupe key.
 */
export async function sweepVerificationExpiry(now = new Date()) {
  const d = db();
  const out = { providersExpired: 0, licencesExpired: 0, reminders: 0 };
  const inWindow = new Date(now.getTime() + RENEWAL_WINDOW_DAYS * DAY);
  const stage = (at: Date) => { const left = at.getTime() - now.getTime(); return left <= 7 * DAY ? 7 : left <= 30 * DAY ? 30 : 60; };
  const within = (n: number, ar: boolean) => (n === 7 ? (ar ? "أسبوع" : "a week") : n === 30 ? (ar ? "شهر" : "a month") : (ar ? "شهرين" : "two months"));
  // renewed documents already sent and waiting for staff: no more reminders for this expiry
  const renewalSent = async (where: { providerId?: string; orgId?: string }, at: Date) => !!(await d.select({ id: s.verificationDocuments.id }).from(s.verificationDocuments)
    .where(and(where.providerId ? eq(s.verificationDocuments.providerProfileId, where.providerId) : eq(s.verificationDocuments.orgId, where.orgId!), eq(s.verificationDocuments.type, "trade_license"), eq(s.verificationDocuments.status, "pending"),
      gt(s.verificationDocuments.createdAt, new Date(at.getTime() - RENEWAL_WINDOW_DAYS * DAY)))).limit(1))[0];

  // providers: reminders
  const provs = await d.select({ id: s.providerProfiles.id, userId: s.providerProfiles.userId, slot: s.providerProfiles.slot, at: s.providerProfiles.verificationExpiresAt }).from(s.providerProfiles)
    .where(and(eq(s.providerProfiles.verificationStatus, "verified"), isNotNull(s.providerProfiles.verificationExpiresAt), lte(s.providerProfiles.verificationExpiresAt, inWindow), sql`${s.providerProfiles.verificationExpiresAt} >= ${now}`,
      // an account opened from a company is reminded through that company's licence
      sql`NOT EXISTS (SELECT 1 FROM organizations so WHERE so.id = provider_profiles.orgId AND so.sourceOrgId IS NOT NULL)`));
  for (const p of provs) {
    const at = p.at!;
    const n = stage(at);
    if (await renewalSent({ providerId: p.id }, at)) continue;
    await notify(d, [p.userId], { type: "verification.expiring", titleAr: `توثيق حسابك ينتهي خلال ${within(n, true)}`, titleEn: `Your verification expires within ${within(n, false)}`, bodyAr: `ينتهي التوثيق في ${fmtDay(at, "ar")}. رفع المستندات المجدّدة مفتوح الآن: ارفعها حتى لا يتوقف تقديم العروض.`, bodyEn: `Verification ends on ${fmtDay(at, "en")}. Uploads are open now: send the renewed documents so you can keep quoting.`, link: verificationLink(p.slot), priority: n === 7 ? "high" : "normal", dedupeKey: `vexp${n}:${p.id}:${dayKey(at)}` });
    out.reminders++;
  }
  // providers: expiry
  const lapsed = await d.select({ id: s.providerProfiles.id, userId: s.providerProfiles.userId, slot: s.providerProfiles.slot }).from(s.providerProfiles)
    .where(and(eq(s.providerProfiles.verificationStatus, "verified"), isNotNull(s.providerProfiles.verificationExpiresAt), sql`${s.providerProfiles.verificationExpiresAt} < ${now}`));
  for (const p of lapsed) {
    const [res] = await d.execute(sql`UPDATE provider_profiles SET verificationStatus='expired' WHERE id=${p.id} AND verificationStatus='verified'`);
    if (!Number((res as { affectedRows?: number }).affectedRows ?? 0)) continue;
    out.providersExpired++;
    await notify(d, [p.userId], { type: "verification.expired", titleAr: "انتهى توثيق حسابك", titleEn: "Your verification has expired", bodyAr: "لا يمكنك تقديم عروض جديدة حتى تُجدّد المستندات ويعتمدها الفريق.", bodyEn: "You cannot submit new offers until renewed documents are approved.", link: verificationLink(p.slot), priority: "high", dedupeKey: `vexpired:${p.id}` });
  }
  out.reminders += await sweepDocumentExpiry(now);
  await d.execute(sql`UPDATE verification_documents SET status='expired' WHERE status='approved' AND expiresAt IS NOT NULL AND expiresAt < ${now}`);

  // companies: trade licence reminders (owners and managers), then expiry of a verified company
  const managersOf = async (orgId: string) => (await d.select({ userId: s.organizationMembers.userId }).from(s.organizationMembers)
    .where(and(eq(s.organizationMembers.orgId, orgId), eq(s.organizationMembers.status, "active"), inArray(s.organizationMembers.orgRole, ["owner", "manager"])))).map((m) => m.userId);
  const orgLink = (o: { id: string; type: string }) => (o.type === "supplier" ? `/supplier/verification?org=${o.id}` : `/company/verification?org=${o.id}`);
  const soon = await d.select({ id: s.organizations.id, type: s.organizations.type, name: s.organizations.name, at: s.organizations.licenseExpiresAt }).from(s.organizations)
    // accounts opened from a company carry its licence: the company is reminded, for all of them
    .where(and(eq(s.organizations.status, "active"), isNull(s.organizations.sourceOrgId), isNotNull(s.organizations.licenseExpiresAt), lte(s.organizations.licenseExpiresAt, inWindow), sql`${s.organizations.licenseExpiresAt} >= ${now}`));
  for (const o of soon) {
    const at = o.at!;
    const n = stage(at);
    if (await renewalSent({ orgId: o.id }, at)) continue;
    const derived = (await d.select({ n: sql<number>`count(*)` }).from(s.organizations).where(and(eq(s.organizations.sourceOrgId, o.id), eq(s.organizations.status, "active"))))[0]?.n ?? 0;
    const alsoAr = Number(derived) ? ` يتبعها توثيق ${Number(derived) === 1 ? "حساب آخر مفتوح منها" : `${derived} حسابات مفتوحة منها`} (مزوّد خدمة أو تاجر).` : "";
    const alsoEn = Number(derived) ? ` ${derived} account(s) opened from it (service provider or merchant) follow this verification.` : "";
    await notify(d, await managersOf(o.id), { type: "org.licence_expiring", titleAr: `الرخصة التجارية تنتهي خلال ${within(n, true)}`, titleEn: `Trade licence expires within ${within(n, false)}`, bodyAr: `تنتهي رخصة ${o.name} في ${fmtDay(at, "ar")}. رفع الرخصة المجدّدة مفتوح الآن في صفحة التوثيق، ويحدّث فريق لبيبد تاريخها الجديد عند اعتمادها.${alsoAr}`, bodyEn: `${o.name}'s licence ends on ${fmtDay(at, "en")}. Uploading the renewed licence is open now on the verification page; LabiBid staff set its new date when they approve it.${alsoEn}`, link: orgLink(o), priority: n === 7 ? "high" : "normal", dedupeKey: `licexp${n}:${o.id}:${dayKey(at)}` });
    out.reminders++;
  }
  const lapsedOrgs = await d.select({ id: s.organizations.id, type: s.organizations.type, name: s.organizations.name, at: s.organizations.licenseExpiresAt }).from(s.organizations)
    .where(and(eq(s.organizations.verificationStatus, "verified"), isNotNull(s.organizations.licenseExpiresAt), sql`${s.organizations.licenseExpiresAt} < ${now}`));
  for (const o of lapsedOrgs) {
    const note = `Trade licence expired on ${dayKey(o.at!)}`;
    const [res] = await d.execute(sql`UPDATE organizations SET verificationStatus='expired', verificationNote=${note} WHERE id=${o.id} AND verificationStatus='verified'`);
    if (!Number((res as { affectedRows?: number }).affectedRows ?? 0)) continue;
    out.licencesExpired++;
    await syncDerivedVerification(d, o.id);
    await audit(d, { actorUserId: null, actorRole: "system", action: "org.licence_expired", entityType: "organization", entityId: o.id, after: { verificationStatus: "expired" } });
    await notify(d, await managersOf(o.id), { type: "org.licence_expired", titleAr: "انتهت الرخصة التجارية — التوثيق منتهٍ", titleEn: "Trade licence expired — verification expired", bodyAr: `انتهت رخصة ${o.name}. لا يمكن نشر طلبات جديدة باسم المنشأة حتى تُجدّد الرخصة ويعتمدها الفريق.`, bodyEn: `${o.name}'s licence has expired. New requests cannot be published in the company's name until the renewed licence is approved.`, link: orgLink(o), priority: "high", dedupeKey: `licexpired:${o.id}:${dayKey(o.at!)}` });
  }
  return out;
}

/** Documents with their own expiry date that are not the trade licence (that one is followed above). */
const DATED_DOCS = ["insurance", "certification"] as const;
const DOC_NAME = { insurance: { ar: "وثيقة التأمين", en: "insurance certificate" }, certification: { ar: "الشهادة المهنية", en: "professional certificate" } } as const;

/**
 * Insurance and certificates: reminders 30 and 7 days before the date staff recorded on approval, and a notice on
 * the day it lapses (the document then reads "expired"). Nothing is suspended: verification itself follows the trade
 * licence; this keeps the provider and the company informed. No reminder once a newer document of the same kind
 * was sent. Idempotent through dedupe keys and the status guard.
 */
export async function sweepDocumentExpiry(now = new Date()): Promise<number> {
  const d = db();
  let sent = 0;
  const docs = await d.select({ id: s.verificationDocuments.id, type: s.verificationDocuments.type, owner: s.verificationDocuments.ownerUserId, providerId: s.verificationDocuments.providerProfileId, orgId: s.verificationDocuments.orgId, at: s.verificationDocuments.expiresAt, status: s.verificationDocuments.status, createdAt: s.verificationDocuments.createdAt })
    .from(s.verificationDocuments)
    .where(and(inArray(s.verificationDocuments.type, [...DATED_DOCS]), eq(s.verificationDocuments.status, "approved"), isNotNull(s.verificationDocuments.expiresAt), lte(s.verificationDocuments.expiresAt, new Date(now.getTime() + 30 * DAY))));
  for (const doc of docs) {
    const at = doc.at!;
    const renewed = (await d.select({ id: s.verificationDocuments.id }).from(s.verificationDocuments).where(and(
      eq(s.verificationDocuments.type, doc.type), gt(s.verificationDocuments.createdAt, doc.createdAt), inArray(s.verificationDocuments.status, ["pending", "approved"]),
      doc.providerId ? eq(s.verificationDocuments.providerProfileId, doc.providerId) : doc.orgId ? eq(s.verificationDocuments.orgId, doc.orgId) : eq(s.verificationDocuments.ownerUserId, doc.owner),
    )).limit(1))[0];
    if (renewed) continue;
    // who hears about it: the provider account it belongs to, the company's owners and managers, and whoever uploaded it
    const prof = doc.providerId ? (await d.select({ userId: s.providerProfiles.userId, slot: s.providerProfiles.slot, orgId: s.providerProfiles.orgId }).from(s.providerProfiles).where(eq(s.providerProfiles.id, doc.providerId)).limit(1))[0] : undefined;
    // an account opened from a company keeps its documents on that company: send people there
    const viaOrg = !doc.orgId && prof?.orgId ? (await d.select({ src: s.organizations.sourceOrgId }).from(s.organizations).where(eq(s.organizations.id, prof.orgId)).limit(1))[0]?.src ?? null : null;
    const orgId = doc.orgId ?? viaOrg;
    const org = orgId ? (await d.select({ id: s.organizations.id, type: s.organizations.type }).from(s.organizations).where(eq(s.organizations.id, orgId)).limit(1))[0] : undefined;
    const managers = org ? (await d.select({ userId: s.organizationMembers.userId }).from(s.organizationMembers)
      .where(and(eq(s.organizationMembers.orgId, org.id), eq(s.organizationMembers.status, "active"), inArray(s.organizationMembers.orgRole, ["owner", "manager"])))).map((m) => m.userId) : [];
    const to = [...new Set([doc.owner, ...(prof ? [prof.userId] : []), ...managers])];
    const link = org ? (org.type === "supplier" ? `/supplier/verification?org=${org.id}` : `/company/verification?org=${org.id}`) : prof ? verificationLink(prof.slot) : "/provider/verification";
    const name = DOC_NAME[doc.type as keyof typeof DOC_NAME];
    if (at.getTime() < now.getTime()) {
      await notify(d, to, { type: "verification.document_expired", titleAr: `انتهت صلاحية ${name.ar}`, titleEn: `Your ${name.en} has expired`, bodyAr: `انتهت في ${fmtDay(at, "ar")}. ارفع النسخة المجدّدة من صفحة التوثيق ليراجعها الفريق.`, bodyEn: `It expired on ${fmtDay(at, "en")}. Upload the renewed one on the verification page for review.`, link, priority: "high", dedupeKey: `dexp0:${doc.id}:${dayKey(at)}` });
      sent++;
      continue;
    }
    const n = at.getTime() - now.getTime() <= 7 * DAY ? 7 : 30;
    await notify(d, to, { type: "verification.document_expiring", titleAr: `${name.ar} تنتهي خلال ${n === 7 ? "أسبوع" : "شهر"}`, titleEn: `Your ${name.en} expires within ${n === 7 ? "a week" : "a month"}`, bodyAr: `تنتهي في ${fmtDay(at, "ar")}. ارفع النسخة المجدّدة من صفحة التوثيق قبل ذلك.`, bodyEn: `It ends on ${fmtDay(at, "en")}. Upload the renewed one on the verification page before then.`, link, priority: n === 7 ? "high" : "normal", dedupeKey: `dexp${n}:${doc.id}:${dayKey(at)}` });
    sent++;
  }
  return sent;
}

/** Idempotent deadline sweeper. Safe to call repeatedly (guards every write by current status). */
export async function sweepDeadlines(now = new Date()): Promise<SweepResult> {
  const d = db();
  const out: SweepResult = { auctionsStarted: 0, auctionsClosed: 0, requestsClosed: 0, quotesExpired: 0, verificationsExpired: 0, disputesEscalated: 0, nearDeadline: 0, finalRoundsClosed: 0, visitsMissed: 0, siteVisitReminders: 0, maintenancePlansEnded: 0, licencesExpired: 0, expiryReminders: 0, noOfferAlerts: 0, verificationLate: 0, quoteReminders: 0, tenderReminders: 0, warrantyEnding: 0, invoicesDue: 0, paymentStagesDue: 0, groupsPublished: 0 };

  // 1. auctions that reached their start time
  const toStart = await d.select().from(s.auctions).where(and(eq(s.auctions.status, "scheduled"), lte(s.auctions.startAt, now)));
  for (const au of toStart) {
    const [res] = await d.execute(sql`UPDATE auctions SET status='running' WHERE id=${au.id} AND status='scheduled'`);
    if (Number((res as { affectedRows?: number }).affectedRows ?? 0) === 0) continue;
    out.auctionsStarted++;
    const r = (await d.select().from(s.serviceRequests).where(eq(s.serviceRequests.id, au.requestId)).limit(1))[0];
    if (r) {
      const qs = await d.select({ u: s.quotations.providerUserId }).from(s.quotations).where(eq(s.quotations.requestId, r.id));
      await notifySides(d, { buyers: [r.buyerUserId], providers: qs.map((q) => q.u) }, { type: "auction.started", titleAr: "بدأ المزاد العكسي", titleEn: "Reverse auction started", bodyAr: `بدأ المزاد على ${r.requestNo}.`, bodyEn: `The auction on ${r.requestNo} has started.`, dedupeKey: `au-start:${au.id}` }, { buyer: `/app/requests/${r.id}`, provider: `/provider/opportunities/${r.id}` });
    }
  }

  // 2. auctions past their end time → closed. A closed auction is NOT an automatic award: the buyer decides.
  const toClose = await d.select().from(s.auctions).where(and(inArray(s.auctions.status, ["running", "scheduled"]), lte(s.auctions.endAt, now)));
  for (const au of toClose) {
    const [res] = await d.execute(sql`UPDATE auctions SET status='closed' WHERE id=${au.id} AND status IN ('running','scheduled') AND endAt <= ${now}`);
    if (Number((res as { affectedRows?: number }).affectedRows ?? 0) === 0) continue;
    out.auctionsClosed++;
    const r = (await d.select().from(s.serviceRequests).where(eq(s.serviceRequests.id, au.requestId)).limit(1))[0];
    if (!r) continue;
    const bids = await d.select({ u: s.bids.providerUserId }).from(s.bids).where(and(eq(s.bids.requestId, r.id), eq(s.bids.status, "active")));
    await notifySides(d, { buyers: [r.buyerUserId], providers: bids.map((b) => b.u) }, { type: "auction.ended", titleAr: "انتهى المزاد", titleEn: "Auction ended", bodyAr: `انتهى المزاد على ${r.requestNo}. سيختار المشتري دون ترسية تلقائية.`, bodyEn: `The auction on ${r.requestNo} has ended. The buyer will choose; there is no automatic award.`, dedupeKey: `au-end:${au.id}` }, { buyer: `/app/requests/${r.id}`, provider: `/provider/opportunities/${r.id}` });
  }

  // 3. published requests past the offers deadline → closed (results ready for the buyer)
  const due = await d.select().from(s.serviceRequests).where(and(eq(s.serviceRequests.status, "published"), lte(s.serviceRequests.quotesDeadline, now)));
  for (const r of due) {
    if (r.competitionMode === "auction") {
      const au = (await d.select().from(s.auctions).where(eq(s.auctions.requestId, r.id)).limit(1))[0];
      if (au && au.endAt > now) continue; // anti-snipe may extend the auction end past the original deadline
    }
    const [res] = await d.execute(sql`UPDATE service_requests SET status='closed', closedAt=${now} WHERE id=${r.id} AND status='published'`);
    if (Number((res as { affectedRows?: number }).affectedRows ?? 0) === 0) continue;
    out.requestsClosed++;
    await d.update(s.auctions).set({ status: "closed" }).where(and(eq(s.auctions.requestId, r.id), inArray(s.auctions.status, ["scheduled", "running"])));
    const quotes = await d.select({ u: s.quotations.providerUserId, status: s.quotations.status }).from(s.quotations).where(eq(s.quotations.requestId, r.id));
    const provs = quotes;
    const live = quotes.filter((q) => ["submitted", "revised", "shortlisted"].includes(q.status)).length;
    if (live > 0) await notify(d, [r.buyerUserId], { type: "request.results_ready", titleAr: "العروض جاهزة للمقارنة", titleEn: "Offers are ready to compare", bodyAr: `أُغلق الطلب ${r.requestNo}. قارن العروض واختر الأفضل لك.`, bodyEn: `${r.requestNo} closed. Compare the offers and choose what suits you.`, link: `/app/requests/${r.id}`, priority: "high", dedupeKey: `results:${r.id}` });
    // no offer to compare: say so, and point to what the buyer can do (edit and re-open with a new deadline, or repost)
    else await notify(d, [r.buyerUserId], { type: "request.no_offers", titleAr: "انتهت المهلة دون عروض", titleEn: "No offers by the deadline", bodyAr: `لم تصل عروض على الطلب ${r.requestNo}. يمكنك تعديله وإعادة فتحه بموعد جديد، أو توسيع المنطقة أو الخدمة.`, bodyEn: `${r.requestNo} received no offers. You can edit it and re-open it with a new deadline, or widen the area or service.`, link: `/app/requests/${r.id}`, priority: "high", dedupeKey: `no-offers:${r.id}` });
    await notify(d, provs.map((p) => p.u), { type: "request.closed", titleAr: "أُغلق الطلب", titleEn: "Request closed", bodyAr: `أُغلق الطلب ${r.requestNo} أمام العروض.`, bodyEn: `${r.requestNo} is now closed for offers.`, link: "/provider/quotes", dedupeKey: `req-closed:${r.id}` });
  }

  // 3b. published requests still without an offer: tell the buyer what to change, remind the matched providers, flag it to staff
  out.noOfferAlerts = await sweepNoOffers(now);

  // 3b2. providers who opened (or were invited to) a request closing within 24 hours and have not sent an offer
  out.quoteReminders = await sweepQuoteReminders(now);

  // 3b3. company tenders: decisions before prequalification closes, addenda/bonds before bidding closes, committee duties after
  out.tenderReminders = await sweepTenderReminders(now);

  // 3c. verification reviews waiting past the target: remind reviewers once per wait
  out.verificationLate = await sweepVerificationLate(now);

  // 4. quote expiry (only for open requests that are closed/finished — open requests keep offers valid until they close)
  const expired = await d.select().from(s.quotations).where(and(inArray(s.quotations.status, ["submitted", "revised", "shortlisted"]), isNotNull(s.quotations.validUntil), lte(s.quotations.validUntil, now)));
  for (const q of expired) {
    const r = (await d.select({ status: s.serviceRequests.status }).from(s.serviceRequests).where(eq(s.serviceRequests.id, q.requestId)).limit(1))[0];
    if (!r || r.status === "published") continue;
    const [res] = await d.execute(sql`UPDATE quotations SET status='expired' WHERE id=${q.id} AND status IN ('submitted','revised','shortlisted')`);
    if (Number((res as { affectedRows?: number }).affectedRows ?? 0) === 0) continue;
    out.quotesExpired++;
    await notify(d, [q.providerUserId], { type: "quote.expired", titleAr: "انتهت صلاحية عرضك", titleEn: "Your offer expired", bodyAr: "انتهت صلاحية عرضك ولم يتم قبوله بعد.", bodyEn: "Your offer passed its validity date before it was accepted.", link: "/provider/quotes", dedupeKey: `qexp:${q.id}` });
  }

  // 4b. final-offer (BAFO) rounds past their deadline
  out.finalRoundsClosed = await sweepFinalOfferRounds(now);
  // 4c. maintenance contracts: missed visits, reminders, plan end
  const amc = await sweepMaintenance(now);
  out.visitsMissed = amc.visitsMissed;
  out.maintenancePlansEnded = amc.plansEnded;

  // 5. verification expiry: reminders 60, 30 and 7 days ahead, then expiry (provider accounts and company licences)
  const ver = await sweepVerificationExpiry(now);
  out.verificationsExpired = ver.providersExpired;
  out.licencesExpired = ver.licencesExpired;
  out.expiryReminders = ver.reminders;

  // 5b. warranties ending within a month: the buyer hears once, while defects can still be reported
  out.warrantyEnding = await sweepWarrantyEnding(d, now);

  // 5b2. booked site visits: both sides hear a day before (once per booking)
  out.siteVisitReminders = await sweepSiteVisitReminders(d, now);

  // 5c. invoices: a reminder before the due date, overdue once it passes (both sides hear), later reminders to the buyer
  out.invoicesDue = await sweepInvoiceDue(now);

  // 5c2. MWV-N8: contracts not signed by both: reminders twice a day, and the award lapses at the 3-day deadline
  const sg = await sweepSigning(now);
  out.signReminders = sg.reminders;
  out.awardsLapsed = sg.lapsed;

  // 5d. agreed payment stages whose date (or moment) has come: both sides hear once
  out.paymentStagesDue = await sweepPaymentStages(d, now);

  // 5e. group requests whose wait for neighbours has ended publish by themselves
  out.groupsPublished = await sweepGroupAutoPublish(now);

  // 5f. admin tools: scheduled broadcasts that are due, tickets past their reply deadline, the staff digest
  const tools = await import("./adminTools");
  out.broadcastsSent = await tools.sweepScheduledBroadcasts(now);
  out.ticketsLate = await tools.sweepTicketSla(now);
  out.digestsSent = await tools.sweepAdminDigest(now);

  // 6. disputes past due → escalated
  const dsp = await d.execute(sql`UPDATE disputes SET status='escalated' WHERE status IN ('open','awaiting_response') AND dueAt IS NOT NULL AND dueAt < ${now}`);
  out.disputesEscalated = Number((dsp as { affectedRows?: number }[])[0]?.affectedRows ?? 0) || 0;

  // 7. near-deadline buyer reminders (within 24h, at most one per request)
  const soon = await d.select({ id: s.serviceRequests.id, requestNo: s.serviceRequests.requestNo, buyerUserId: s.serviceRequests.buyerUserId, competitionMode: s.serviceRequests.competitionMode }).from(s.serviceRequests).where(and(eq(s.serviceRequests.status, "published"), lte(s.serviceRequests.quotesDeadline, new Date(now.getTime() + 24 * 3600_000))));
  const soonOffers = soon.length ? new Set((await d.select({ r: s.quotations.requestId }).from(s.quotations).where(and(inArray(s.quotations.requestId, soon.map((r) => r.id)), sql`${s.quotations.status} NOT IN ('draft','withdrawn')`))).map((x) => x.r)) : new Set<string>();
  for (const r of soon) {
    // no offer yet: say so, and point to the one-click extension on the request page
    const none = !soonOffers.has(r.id) && r.competitionMode !== "auction";
    await notify(d, [r.buyerUserId], none
      ? { type: "request.deadline", titleAr: "يُغلق طلبك قريباً ولم يصله عرض", titleEn: "Your request closes soon with no offer", bodyAr: `يُغلق الطلب ${r.requestNo} خلال أقل من 24 ساعة ولم يصله أي عرض. مدّد موعده بنقرة من صفحة الطلب.`, bodyEn: `${r.requestNo} closes in less than 24 hours with no offer. Extend it in one click on the request page.`, link: `/app/requests/${r.id}`, priority: "high", dedupeKey: `deadline24:${r.id}` }
      : { type: "request.deadline", titleAr: "الطلب يقترب من موعد الإغلاق", titleEn: "Your request closes soon", bodyAr: `يُغلق الطلب ${r.requestNo} خلال أقل من 24 ساعة.`, bodyEn: `${r.requestNo} closes in less than 24 hours.`, link: `/app/requests/${r.id}`, dedupeKey: `deadline24:${r.id}` });
    out.nearDeadline++;
  }
  return out;
}

/** Once per request, however often the sweep runs: the notifications' de-duplication keys mark it done. */
export async function sweepNoOffers(now = new Date()): Promise<number> {
  const d = db();
  const open = await d.select().from(s.serviceRequests).where(and(eq(s.serviceRequests.status, "published"), isNotNull(s.serviceRequests.publishedAt), gt(s.serviceRequests.quotesDeadline, now))).limit(500);
  const due = open.filter((r) => noOfferAlertDue(r.publishedAt, r.quotesDeadline, now));
  if (!due.length) return 0;
  const ids = due.map((r) => r.id);
  const [offers, bids, alerted] = await Promise.all([
    d.select({ requestId: s.quotations.requestId }).from(s.quotations).where(and(inArray(s.quotations.requestId, ids), sql`${s.quotations.status} NOT IN ('draft','withdrawn')`)),
    d.select({ requestId: s.bids.requestId }).from(s.bids).where(inArray(s.bids.requestId, ids)),
    d.select({ k: s.notifications.dedupeKey }).from(s.notifications).where(inArray(s.notifications.dedupeKey, due.map((r) => `no-offers:${r.id}:${r.buyerUserId}`))),
  ]);
  const hasOffer = new Set([...offers, ...bids].map((x) => x.requestId));
  const done = new Set(alerted.map((x) => x.k));
  const staff = await staffUserIds(d, ["supervisor", "super_admin"]);
  let n = 0;
  for (const r of due) {
    if (hasOffer.has(r.id) || done.has(`no-offers:${r.id}:${r.buyerUserId}`)) continue;
    await notify(d, [r.buyerUserId], {
      type: "request.no_offers_yet",
      titleAr: "لم يصلك عرض بعد", titleEn: "No offers yet",
      bodyAr: `طلبك ${r.requestNo} منشور ولم يصله عرض حتى الآن. جرّب توسيع المنطقة أو اختيار فئة أوسع أو تمديد الموعد.`,
      bodyEn: `${r.requestNo} is published but has no offer yet. Try a wider area, a broader category or a later deadline.`,
      link: `/app/requests/${r.id}`, priority: "high", dedupeKey: `no-offers:${r.id}`,
    });
    const matched = await matchProviders(d, r);
    await notifyMatched(d, matched, r.id, {
      type: "request.matched_reminder",
      titleAr: "فرصة مطابقة ما زالت بلا عروض", titleEn: "A matching opportunity still has no offers",
      bodyAr: r.title.slice(0, 120), bodyEn: r.title.slice(0, 120),
      dedupeKey: `match-remind:${r.id}`,
    });
    await notify(d, staff, {
      type: "request.no_offers.staff",
      titleAr: `طلب بلا عروض: ${r.requestNo}`, titleEn: `Request without offers: ${r.requestNo}`,
      bodyAr: `${r.title.slice(0, 100)} · مزودون مطابقون: ${matched.length}`, bodyEn: `${r.title.slice(0, 100)} · matching providers: ${matched.length}`,
      link: "/admin/requests?zero=1", dedupeKey: `no-offers-staff:${r.id}`,
    });
    n++;
  }
  return n;
}

/** Once per request and provider, however often the sweep runs: the notifications' de-duplication keys mark it done. */
export async function sweepQuoteReminders(now = new Date()): Promise<number> {
  const d = db();
  const open = (await d.select({ id: s.serviceRequests.id, no: s.serviceRequests.requestNo, title: s.serviceRequests.title, buyerUserId: s.serviceRequests.buyerUserId, deadline: s.serviceRequests.quotesDeadline })
    .from(s.serviceRequests).where(and(eq(s.serviceRequests.status, "published"), gt(s.serviceRequests.quotesDeadline, now), lte(s.serviceRequests.quotesDeadline, new Date(now.getTime() + QUOTE_REMIND_BEFORE_MS)))).limit(500))
    .filter((r) => quoteReminderWindow(r.deadline, now));
  if (!open.length) return 0;
  const ids = open.map((r) => r.id);
  const [views, invites, quotes, active] = await Promise.all([
    d.select({ r: s.requestViews.requestId, u: s.requestViews.providerUserId, at: s.requestViews.lastViewedAt }).from(s.requestViews).where(inArray(s.requestViews.requestId, ids)),
    d.select({ r: s.requestInvitations.requestId, u: s.requestInvitations.providerUserId }).from(s.requestInvitations).where(and(inArray(s.requestInvitations.requestId, ids), inArray(s.requestInvitations.status, ["sent", "accepted"]))),
    d.select({ r: s.quotations.requestId, u: s.quotations.providerUserId, status: s.quotations.status }).from(s.quotations).where(inArray(s.quotations.requestId, ids)),
    d.select({ u: s.providerProfiles.userId }).from(s.providerProfiles).where(eq(s.providerProfiles.status, "active")),
  ]);
  const activeSet = new Set(active.map((x) => x.u));
  let n = 0;
  for (const r of open) {
    const sent = new Set(quotes.filter((q) => q.r === r.id && q.status !== "draft").map((q) => q.u));
    const drafts = new Set(quotes.filter((q) => q.r === r.id && q.status === "draft").map((q) => q.u));
    const who = new Set([
      ...views.filter((v) => v.r === r.id && viewerIsDue(v.at, now)).map((v) => v.u),
      ...invites.filter((i) => i.r === r.id).map((i) => i.u),
    ]);
    const targets = [...who].filter((u) => u !== r.buyerUserId && !sent.has(u) && activeSet.has(u));
    if (!targets.length) continue;
    const h = hoursLeft(r.deadline!, now);
    const withDraft = targets.filter((u) => drafts.has(u));
    const without = targets.filter((u) => !drafts.has(u));
    const base = { type: "request.quote_reminder" as const, link: `/provider/opportunities/${r.id}`, priority: "high" as const, dedupeKey: `quote-remind:${r.id}` };
    if (without.length) await notify(d, without, { ...base,
      titleAr: `يُغلق خلال ${h} ساعة ولم ترسل عرضك`, titleEn: `Closes in ${h}h and you have not sent an offer`,
      bodyAr: `${r.no}: ${r.title.slice(0, 120)}. أرسل عرضك قبل الإغلاق إن كان يناسبك.`, bodyEn: `${r.no}: ${r.title.slice(0, 120)}. Send your offer before it closes if it suits you.` });
    if (withDraft.length) await notify(d, withDraft, { ...base,
      titleAr: `مسودة عرضك لم تُرسل، والطلب يُغلق خلال ${h} ساعة`, titleEn: `Your draft offer is not sent; the request closes in ${h}h`,
      bodyAr: `${r.no}: ${r.title.slice(0, 120)}. المسودة لا يراها العميل حتى ترسلها.`, bodyEn: `${r.no}: ${r.title.slice(0, 120)}. The buyer cannot see a draft until you send it.` });
    n += targets.length;
  }
  return n;
}

/**
 * Company tender reminders, each once per tender and person (notification de-duplication keys):
 * the owner, 24 hours before prequalification closes with applications undecided; approved providers, 24 hours
 * before bidding closes with an addendum unacknowledged or a required bid bond missing; committee members once
 * bidding has closed, with their declaration or technical scores still missing.
 */
export async function sweepTenderReminders(now = new Date()): Promise<number> {
  const d = db();
  const soon = new Date(now.getTime() + QUOTE_REMIND_BEFORE_MS);
  const rows = await d.select({ t: s.tenders, id: s.serviceRequests.id, no: s.serviceRequests.requestNo, title: s.serviceRequests.title, buyerUserId: s.serviceRequests.buyerUserId, status: s.serviceRequests.status, deadline: s.serviceRequests.quotesDeadline })
    .from(s.tenders).innerJoin(s.serviceRequests, eq(s.serviceRequests.id, s.tenders.requestId))
    .where(and(sql`${s.tenders.cancelledAt} IS NULL`, inArray(s.serviceRequests.status, ["published", "closed"]))).limit(500);
  let n = 0;
  for (const r of rows) {
    const short = `${r.no}: ${r.title.slice(0, 120)}`;
    const buyerLink = `/app/requests/${r.id}?tab=tender`;
    // 1. owner: applications still undecided while prequalification closes within 24 hours
    const pq = r.t.prequalDeadline;
    if (r.t.participation === "prequal" && pq && pq > now && pq <= soon) {
      const [c] = await d.select({ n: sql<number>`COUNT(*)` }).from(s.tenderApplications).where(and(eq(s.tenderApplications.tenderId, r.t.id), eq(s.tenderApplications.status, "submitted")));
      if (Number(c?.n ?? 0) > 0) {
        await notify(d, [r.buyerUserId], { type: "tender.reminder.prequal", priority: "high", link: buyerLink, dedupeKey: `tender-prequal-remind:${r.t.id}`,
          titleAr: `التأهيل المسبق يُغلق خلال ${hoursLeft(pq, now)} ساعة`, titleEn: `Prequalification closes in ${hoursLeft(pq, now)}h`,
          bodyAr: `${short}. ${Number(c.n)} طلب تأهيل بانتظار قرارك.`, bodyEn: `${short}. ${Number(c.n)} application(s) await your decision.` });
        n++;
      }
    }
    // 2. approved providers: addenda or bond missing while bidding closes within 24 hours
    if (r.status === "published" && r.deadline > now && r.deadline <= soon) {
      const apps = await d.select({ u: s.tenderApplications.providerUserId }).from(s.tenderApplications).where(and(eq(s.tenderApplications.tenderId, r.t.id), eq(s.tenderApplications.status, "approved")));
      if (apps.length) {
        const users = apps.map((x) => x.u);
        const [addenda, acks, bonds, sent] = await Promise.all([
          d.select({ id: s.tenderAddenda.id }).from(s.tenderAddenda).where(eq(s.tenderAddenda.tenderId, r.t.id)),
          d.select({ a: s.tenderAddendumAcks.addendumId, u: s.tenderAddendumAcks.providerUserId }).from(s.tenderAddendumAcks).where(inArray(s.tenderAddendumAcks.providerUserId, users)),
          d.select({ u: s.tenderBidBonds.providerUserId }).from(s.tenderBidBonds).where(and(eq(s.tenderBidBonds.tenderId, r.t.id), inArray(s.tenderBidBonds.status, ["submitted", "accepted"]))),
          d.select({ u: s.quotations.providerUserId }).from(s.quotations).where(and(eq(s.quotations.requestId, r.id), sql`${s.quotations.status} NOT IN ('draft','withdrawn')`, eq(s.quotations.needsReconfirmation, false))),
        ]);
        const h = hoursLeft(r.deadline, now);
        const link = `/provider/opportunities/${r.id}`;
        const missingAck = users.filter((u) => addenda.some((ad) => !acks.some((k) => k.a === ad.id && k.u === u)));
        const missingBond = r.t.bidBondRequired ? users.filter((u) => !bonds.some((b) => b.u === u) && !sent.some((q) => q.u === u)) : [];
        if (missingAck.length) { await notify(d, missingAck, { type: "tender.reminder.addendum", priority: "high", link, dedupeKey: `tender-ack-remind:${r.t.id}`,
          titleAr: `ملحق مناقصة لم تقرّ بالاطلاع عليه، والإغلاق خلال ${h} ساعة`, titleEn: `Tender addendum not acknowledged; bidding closes in ${h}h`,
          bodyAr: `${short}. لا يمكن إرسال العرض قبل الإقرار بكل الملاحق.`, bodyEn: `${short}. Offers cannot be submitted until every addendum is acknowledged.` }); n += missingAck.length; }
        if (missingBond.length) { await notify(d, missingBond, { type: "tender.reminder.bond", priority: "high", link, dedupeKey: `tender-bond-remind:${r.t.id}`,
          titleAr: `ضمان العطاء مطلوب، والإغلاق خلال ${h} ساعة`, titleEn: `Bid bond required; bidding closes in ${h}h`,
          bodyAr: `${short}. سجّل بيانات ضمان العطاء قبل إرسال عرضك.`, bodyEn: `${short}. Record your bid bond before you submit your offer.` }); n += missingBond.length; }
      }
    }
    // 3. committee: after bidding closes, declarations and technical scores still missing
    if (r.deadline <= now && !r.t.technicalClosedAt && (r.t.committeeEnabled || r.t.coiRequired)) {
      const members = await d.select().from(s.tenderCommittee).where(eq(s.tenderCommittee.tenderId, r.t.id));
      const pending = members.filter((m) => m.coiStatus === "pending").map((m) => m.userId);
      if (pending.length) { await notify(d, pending, { type: "tender.reminder.coi", priority: "high", link: buyerLink, dedupeKey: `tender-coi-remind:${r.t.id}`,
        titleAr: "أُغلقت العروض: قدّم إقرار تضارب المصالح", titleEn: "Bidding closed: submit your conflict-of-interest declaration",
        bodyAr: `${short}. لا يمكنك الاطلاع على العروض أو تقييمها قبل الإقرار.`, bodyEn: `${short}. You cannot view or score the offers until you declare.` }); n += pending.length; }
      if (r.t.committeeEnabled) {
        const voters = members.filter((m) => m.role !== "observer" && m.coiStatus === "none").map((m) => m.userId);
        if (voters.length) {
          const offers = await d.select({ id: s.quotations.id }).from(s.quotations).where(and(eq(s.quotations.requestId, r.id), inArray(s.quotations.status, ["submitted", "revised", "shortlisted"]), sql`${s.quotations.excludedAt} IS NULL`));
          if (offers.length) {
            const evals = await d.select({ q: s.tenderEvaluations.quotationId, u: s.tenderEvaluations.evaluatorUserId }).from(s.tenderEvaluations).where(eq(s.tenderEvaluations.tenderId, r.t.id));
            const late = voters.filter((u) => offers.some((o) => !evals.some((e) => e.q === o.id && e.u === u)));
            if (late.length) { await notify(d, late, { type: "tender.reminder.score", priority: "high", link: buyerLink, dedupeKey: `tender-score-remind:${r.t.id}`,
              titleAr: "عروض المناقصة بانتظار تقييمك الفني", titleEn: "Tender offers await your technical score",
              bodyAr: `${short}. لا يمكن إغلاق التقييم الفني قبل أن يقيّم كل الأعضاء كل العروض.`, bodyEn: `${short}. The technical evaluation cannot close until every member scores every offer.` }); n += late.length; }
          }
        }
      }
    }
  }
  return n;
}

/** Once per waiting episode (keyed by when the wait began), however often the sweep runs. */
export async function sweepVerificationLate(now = new Date()): Promise<number> {
  const d = db();
  const late = (await loadQueue(d, { status: "pending", subject: "all", sort: "oldest" })).filter((r) => isLate(r, now.getTime()));
  if (!late.length) return 0;
  const reviewers = await verificationReviewers(d);
  if (!reviewers.length) return 0;
  const keyOf = (r: (typeof late)[number]) => `verif-late:${r.id}:${new Date(r.waitingSince!).getTime()}`;
  const sent = await d.select({ k: s.notifications.dedupeKey }).from(s.notifications).where(inArray(s.notifications.dedupeKey, late.map((r) => `${keyOf(r)}:${reviewers[0]}`)));
  const done = new Set(sent.map((x) => x.k));
  let n = 0;
  for (const r of late) {
    if (done.has(`${keyOf(r)}:${reviewers[0]}`)) continue;
    const hours = Math.floor(waitHours(r.waitingSince, now.getTime()) ?? 0);
    await notify(d, reviewers, {
      type: "verification.late",
      titleAr: `توثيق متأخر: ${r.displayName}`, titleEn: `Verification overdue: ${r.displayName}`,
      bodyAr: `ينتظر المراجعة منذ ${formatWait(hours, "ar", "gen")}، أكثر من ${VERIF_LATE_HOURS} ساعة.`,
      bodyEn: `Waiting for review for ${formatWait(hours, "en")}, past ${VERIF_LATE_HOURS} hours.`,
      link: r.href, priority: "high", dedupeKey: keyOf(r),
    });
    n++;
  }
  return n;
}

/** WF-N7: a sweep that changed records (closed a request, expired an offer…) makes cached heavy reads stale. */
function noteSweep(sw: SweepResult): SweepResult {
  if (Object.values(sw).some((n) => Number(n) > 0)) bumpDataEpoch();
  return sw;
}

export async function runSweep(reason: string): Promise<SweepResult> {
  const t0 = Date.now();
  if (!(await writeAllowed(null))) return { ...EMPTY_SWEEP };
  const ob = await processOutbox(50);
  const sw = noteSweep(await sweepDeadlines());
  if (ob.processed || ob.failed || sw.requestsClosed || sw.auctionsClosed) console.log(`[worker:${reason}] outbox=${ob.processed}/${ob.failed} sweep=${JSON.stringify(sw)} ${Date.now() - t0}ms`);
  return sw;
}

let timer: NodeJS.Timeout | null = null;
export function startWorkers() {
  if (timer || process.env.APP_ENV === "test" || process.env.DISABLE_WORKERS === "1") return;
  let running = false;
  timer = setInterval(async () => {
    if (running) return;
    running = true;
    try {
      // maintenance (read-only) mode: deadlines, emails and numbering wait until it is switched off
      if (!(await writeAllowed(null))) return;
      await processOutbox(50);
      noteSweep(await sweepDeadlines());
      await assignRecordNumbers();
      void maybeScheduledMarketBuild();
    } catch (e) {
      console.error("[worker] sweep failed", (e as Error).message);
    } finally {
      running = false;
    }
  }, 30_000);
  timer.unref?.();
  // number older records (and any created outside the usual screens) right away, then on every sweep
  void assignRecordNumbers().then((n) => { if (n) console.log(`[worker] numbered ${n} records`); }).catch((e) => console.error("[worker] numbering failed", (e as Error).message));
  console.log("[worker] deadline sweeper + outbox dispatcher started (30s interval; single-instance)");
}
/**
 * Market index: one internal build a day, inside 03:00–06:00 UAE time (P13), when enabled in the market settings.
 * A failed build is retried after 15 minutes, at most three tries a day; the last good build stays meanwhile.
 * Runs in the background so the 30-second sweep is never held up.
 */
let marketBusy = false;
export async function maybeScheduledMarketBuild(now = new Date()): Promise<"ran" | "skipped"> {
  if (marketBusy) return "skipped";
  marketBusy = true;
  try {
    const { getMarketSettings, scheduleDecision, windowStart } = await import("./marketIndex/settings");
    const d = db();
    const today = await d.select({ status: s.marketIndexBuilds.status, startedAt: s.marketIndexBuilds.startedAt }).from(s.marketIndexBuilds)
      .where(and(eq(s.marketIndexBuilds.trigger, "schedule"), sql`${s.marketIndexBuilds.startedAt} >= ${windowStart(now)}`));
    if (!scheduleDecision(now, today, (await getMarketSettings(d)).buildEnabled).run) return "skipped";
    const { runBuild } = await import("./marketIndex/build");
    const r = await runBuild(d, { trigger: "schedule", now });
    console.log(`[worker] market index build: ${r.status}${r.durationMs ? ` ${r.durationMs}ms` : ""}${r.reason ? ` (${r.reason})` : ""}`);
    return r.status === "ok" || r.status === "failed" ? "ran" : "skipped";
  } catch (e) {
    console.error("[worker] market index schedule failed", (e as Error).message);
    return "skipped";
  } finally {
    marketBusy = false;
  }
}

export function stopWorkers() {
  if (timer) clearInterval(timer);
  timer = null;
}

/**
 * Invoice due dates (LabiBid holds no money; this only reminds the parties). Each step is sent at most once per
 * invoice (notification de-duplication keys): the buyer 3 days before; on the day after it passes the invoice turns
 * "overdue" and the buyer and the provider hear; then the buyer again 7, 14 and 30 days late. A confirmed part
 * payment returns it to "partially paid" and the next run marks it overdue again while a balance is left.
 */
export async function sweepInvoiceDue(now = new Date()): Promise<number> {
  const d = db();
  const rows = await d.select({ inv: s.invoices, p: s.projects }).from(s.invoices).leftJoin(s.projects, eq(s.projects.id, s.invoices.projectId))
    .where(and(inArray(s.invoices.type, ["invoice", "payment_claim"]), inArray(s.invoices.status, [...INVOICE_OPEN]), isNotNull(s.invoices.dueDate), lte(s.invoices.dueDate, new Date(now.getTime() + 4 * 86_400_000)))).limit(1000);
  const credited = await creditedFor(d, rows.map((r) => r.inv.id));
  let n = 0;
  for (const { inv, p } of rows) {
    const stage = dueStage(inv.dueDate, now);
    if (!stage) continue;
    const balance = invoiceBalance(inv, credited.get(inv.id)).balanceDue;
    if (Number(balance) <= 0) continue;
    const buyers = p ? withOwner(p, "buyer") : [inv.buyerUserId];
    const providers = p ? withOwner(p, "provider") : [inv.providerUserId];
    const what = `${inv.invoiceNo}${p ? ` · ${p.projectNo}` : ""} · ${inv.currency} ${balance}`;
    const link = `/app/invoices/${inv.id}`;
    if (stage.kind === "soon") {
      await notify(d, buyers, { type: "invoice.due_soon", titleAr: `فاتورة مستحقة خلال ${stage.daysLeft} يوم`, titleEn: `Invoice due in ${stage.daysLeft} day${stage.daysLeft === 1 ? "" : "s"}`, bodyAr: `${what}. الدفع يتم مباشرة بينك وبين المزود، ثم سجّل الدفعة في الفاتورة.`, bodyEn: `${what}. Payment is made directly to the provider; then record it on the invoice.`, link, dedupeKey: `inv-due-soon:${inv.id}` });
      n++;
      continue;
    }
    if (inv.status !== "overdue") {
      // through the invoice machine, with its audit entry (MWV-N3); a row that changed meanwhile (paid, cancelled) is left alone
      if (!(["issued", "pending", "partially_paid"] as string[]).includes(inv.status)) continue;
      try {
        await moveStatus(d, { sm: INVOICE_SM, table: s.invoices, entityType: "invoice", id: inv.id, from: inv.status as InvoiceStatus, to: "overdue", by: "system", requestId: inv.requestId ?? null, reason: `past due date; balance ${inv.currency} ${balance}` });
      } catch (e) {
        if (e instanceof TRPCError && e.code === "CONFLICT") continue;
        throw e;
      }
    }
    await notify(d, buyers, { type: "invoice.overdue", titleAr: "فاتورة متأخرة السداد", titleEn: "Invoice overdue", bodyAr: `${what}. تجاوزت تاريخ الاستحقاق. إن دفعتها فسجّل الدفعة ليؤكدها المزود.`, bodyEn: `${what}. It is past its due date. If you have paid, record the payment for the provider to confirm.`, link, priority: "high", dedupeKey: `inv-overdue:${inv.id}` });
    await notify(d, providers, { type: "invoice.overdue", titleAr: "فاتورتك تجاوزت تاريخ الاستحقاق", titleEn: "Your invoice is past due", bodyAr: `${what}. أرسلنا تذكيراً للعميل. إن استلمت المبلغ فأكّد الدفعة أو سجّلها.`, bodyEn: `${what}. We reminded the client. If you have received it, confirm or record the payment.`, link, dedupeKey: `inv-overdue:${inv.id}` });
    if (stage.kind === "late") {
      await notify(d, buyers, { type: "invoice.overdue", titleAr: `فاتورة متأخرة ${stage.days} يوماً`, titleEn: `Invoice ${stage.days} days overdue`, bodyAr: `${what}. ما زال الرصيد غير مسجّل كمدفوع.`, bodyEn: `${what}. The balance is still not recorded as paid.`, link, priority: "high", dedupeKey: `inv-late:${inv.id}:${stage.days}` });
    }
    n++;
  }
  return n;
}
