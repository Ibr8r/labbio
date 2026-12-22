import { and, desc, eq, inArray, isNull, like, sql } from "drizzle-orm";
import * as s from "../../drizzle/schema";
import { type DbOrTx, notify } from "./core";
import { verificationHref } from "./verification";
import { RENEWAL_WINDOW_DAYS } from "../../shared/verificationLock";

const DAY = 86_400_000;

/**
 * Where a new account stands on its way to verification:
 * documents (opened, nothing sent) → review (with staff) → info (staff asked for more, or rejected) → done,
 * and later renewal (licence ends within the renewal window, or verification expired).
 */
export type BoardStage = "documents" | "review" | "info" | "renewal" | "done" | "suspended";
export type BoardRow = {
  kind: "organization" | "provider";
  id: string;
  refNo: string | null;
  name: string;
  /** The other-language or legal name, for search. */
  altName: string | null;
  accountType: "buyer_company" | "provider_company" | "supplier" | "independent";
  verificationStatus: string;
  stage: BoardStage;
  createdAt: Date;
  updatedAt: Date;
  expiresAt: Date | null;
  owner: { id: number; name: string | null; accountNo: string | null } | null;
  docs: { total: number; pending: number };
  /** Accounts opened from this company (provider company, merchant) that follow its verification. */
  derived: number;
  lastRemindedAt: Date | null;
  href: string;
};

export function stageOf(status: string, expiresAt: Date | null, now = Date.now()): BoardStage {
  if (status === "not_submitted") return "documents";
  if (status === "pending") return "review";
  if (status === "needs_information" || status === "rejected") return "info";
  if (status === "expired") return "renewal";
  if (status === "suspended") return "suspended";
  if (status === "verified" && expiresAt && expiresAt.getTime() - now <= RENEWAL_WINDOW_DAYS * DAY) return "renewal";
  return "done";
}

const remindKey = (id: string, now: Date) => `vremind:${id}:${now.toISOString().slice(0, 10)}`;

/**
 * Every account that verifies on its own: companies and merchants (not those opened from a company,
 * which follow it) and independent service providers.
 */
export async function loadAccountsBoard(d: DbOrTx, now = new Date()): Promise<BoardRow[]> {
  const orgs = await d.select({
    id: s.organizations.id, orgNo: s.organizations.orgNo, name: s.organizations.name, nameAr: s.organizations.nameAr, nameEn: s.organizations.nameEn, type: s.organizations.type,
    verificationStatus: s.organizations.verificationStatus, createdAt: s.organizations.createdAt, updatedAt: s.organizations.updatedAt, licenseExpiresAt: s.organizations.licenseExpiresAt,
  }).from(s.organizations).where(and(isNull(s.organizations.sourceOrgId), eq(s.organizations.status, "active"))).orderBy(desc(s.organizations.createdAt)).limit(2000);
  const provs = await d.select({
    id: s.providerProfiles.id, providerNo: s.providerProfiles.providerNo, userId: s.providerProfiles.userId, displayName: s.providerProfiles.displayName,
    verificationStatus: s.providerProfiles.verificationStatus, createdAt: s.providerProfiles.createdAt, updatedAt: s.providerProfiles.updatedAt, expiresAt: s.providerProfiles.verificationExpiresAt,
  }).from(s.providerProfiles).where(and(isNull(s.providerProfiles.orgId), eq(s.providerProfiles.businessType, "independent"))).orderBy(desc(s.providerProfiles.createdAt)).limit(2000);

  const orgIds = orgs.map((o) => o.id);
  const provIds = provs.map((p) => p.id);
  const owners = orgIds.length ? await d.select({ orgId: s.organizationMembers.orgId, userId: s.organizationMembers.userId }).from(s.organizationMembers)
    .where(and(inArray(s.organizationMembers.orgId, orgIds), eq(s.organizationMembers.orgRole, "owner"), eq(s.organizationMembers.status, "active"))) : [];
  const ownerOf = new Map(owners.filter((o) => o.userId != null).map((o) => [o.orgId, o.userId as number]));
  const userIds = [...new Set([...ownerOf.values(), ...provs.map((p) => p.userId)])];
  const users = userIds.length ? await d.select({ id: s.users.id, name: s.users.name, accountNo: s.users.accountNo }).from(s.users).where(inArray(s.users.id, userIds)) : [];
  const userById = new Map(users.map((u) => [u.id, u]));
  const docs = orgIds.length || provIds.length ? await d.select({ orgId: s.verificationDocuments.orgId, providerProfileId: s.verificationDocuments.providerProfileId, status: s.verificationDocuments.status })
    .from(s.verificationDocuments).where(sql`${orgIds.length ? inArray(s.verificationDocuments.orgId, orgIds) : sql`0=1`} OR ${provIds.length ? inArray(s.verificationDocuments.providerProfileId, provIds) : sql`0=1`}`) : [];
  const docCount = (match: (x: (typeof docs)[number]) => boolean) => {
    const mine = docs.filter(match);
    return { total: mine.length, pending: mine.filter((x) => x.status === "pending").length };
  };
  const derivedRows = orgIds.length ? await d.select({ src: s.organizations.sourceOrgId, n: sql<number>`count(*)` }).from(s.organizations)
    .where(and(inArray(s.organizations.sourceOrgId, orgIds), eq(s.organizations.status, "active"))).groupBy(s.organizations.sourceOrgId) : [];
  const derivedOf = new Map(derivedRows.map((r) => [r.src!, Number(r.n)]));
  const reminders = await d.select({ key: s.notifications.dedupeKey, at: s.notifications.createdAt }).from(s.notifications)
    .where(and(eq(s.notifications.type, "verification.reminder"), like(s.notifications.dedupeKey, "vremind:%"), sql`${s.notifications.createdAt} >= ${new Date(now.getTime() - 180 * DAY)}`));
  const lastReminder = new Map<string, Date>();
  for (const r of reminders) {
    const id = r.key?.split(":")[1];
    if (id && (!lastReminder.has(id) || lastReminder.get(id)! < r.at)) lastReminder.set(id, r.at);
  }
  const ownerRow = (userId: number | undefined) => {
    const u = userId ? userById.get(userId) : undefined;
    return u ? { id: u.id, name: u.name, accountNo: u.accountNo } : null;
  };
  const rows: BoardRow[] = [
    ...orgs.map((o) => ({
      kind: "organization" as const, id: o.id, refNo: o.orgNo ?? null, name: o.nameAr || o.name, altName: o.nameEn || o.name,
      accountType: (o.type === "supplier" ? "supplier" : o.type === "provider_company" ? "provider_company" : "buyer_company") as BoardRow["accountType"],
      verificationStatus: o.verificationStatus, stage: stageOf(o.verificationStatus, o.licenseExpiresAt, now.getTime()),
      createdAt: o.createdAt, updatedAt: o.updatedAt, expiresAt: o.licenseExpiresAt, owner: ownerRow(ownerOf.get(o.id)),
      docs: docCount((x) => x.orgId === o.id), derived: derivedOf.get(o.id) ?? 0, lastRemindedAt: lastReminder.get(o.id) ?? null, href: verificationHref("organization", o.id),
    })),
    ...provs.map((p) => ({
      kind: "provider" as const, id: p.id, refNo: p.providerNo ?? null, name: p.displayName, altName: null, accountType: "independent" as const,
      verificationStatus: p.verificationStatus, stage: stageOf(p.verificationStatus, p.expiresAt, now.getTime()),
      createdAt: p.createdAt, updatedAt: p.updatedAt, expiresAt: p.expiresAt, owner: ownerRow(p.userId),
      docs: docCount((x) => x.providerProfileId === p.id), derived: 0, lastRemindedAt: lastReminder.get(p.id) ?? null, href: verificationHref("provider", p.id),
    })),
  ];
  return rows.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
}

/** Counts for the board: accounts opened in the period and where they stand now, plus every account waiting at each stage. */
export function boardSummary(rows: BoardRow[], days: number, now = Date.now()) {
  const since = now - days * DAY;
  const opened = rows.filter((r) => r.createdAt.getTime() >= since);
  const at = (stage: BoardStage, list = rows) => list.filter((r) => r.stage === stage).length;
  return {
    days,
    opened: opened.length,
    openedVerified: opened.filter((r) => r.verificationStatus === "verified").length,
    stages: { documents: at("documents"), review: at("review"), info: at("info"), renewal: at("renewal") },
    /** Opened in the period and still without documents after a day. */
    stuckAtDocuments: opened.filter((r) => r.stage === "documents" && now - r.createdAt.getTime() > DAY).length,
  };
}

/** Staff nudge an account owner (or the company's owners and managers) once a day at most. */
export async function remindAccount(d: DbOrTx, input: { kind: "organization" | "provider"; id: string }, now = new Date()) {
  let recipients: number[] = [];
  let status: string;
  let expiresAt: Date | null;
  let name: string;
  let link: string;
  if (input.kind === "organization") {
    const o = (await d.select().from(s.organizations).where(eq(s.organizations.id, input.id)).limit(1))[0];
    if (!o || o.sourceOrgId) return { sent: false as const, reason: "not_found" as const };
    recipients = (await d.select({ userId: s.organizationMembers.userId }).from(s.organizationMembers)
      .where(and(eq(s.organizationMembers.orgId, o.id), eq(s.organizationMembers.status, "active"), inArray(s.organizationMembers.orgRole, ["owner", "manager"])))).map((m) => m.userId).filter((u): u is number => u != null);
    status = o.verificationStatus; expiresAt = o.licenseExpiresAt; name = o.nameAr || o.name;
    link = o.type === "supplier" ? `/supplier/verification?org=${o.id}` : `/company/verification?org=${o.id}`;
  } else {
    const p = (await d.select().from(s.providerProfiles).where(eq(s.providerProfiles.id, input.id)).limit(1))[0];
    if (!p || p.orgId) return { sent: false as const, reason: "not_found" as const };
    recipients = [p.userId];
    status = p.verificationStatus; expiresAt = p.verificationExpiresAt; name = p.displayName;
    link = "/provider/verification";
  }
  const stage = stageOf(status, expiresAt, now.getTime());
  if (stage === "done" || stage === "review" || stage === "suspended") return { sent: false as const, reason: "nothing_to_do" as const, stage };
  if (!recipients.length) return { sent: false as const, reason: "no_recipient" as const };
  const key = remindKey(input.id, now);
  const already = (await d.select({ id: s.notifications.id }).from(s.notifications).where(eq(s.notifications.dedupeKey, `${key}:${recipients[0]}`)).limit(1))[0];
  if (already) return { sent: false as const, reason: "already_today" as const };
  const text = {
    documents: {
      titleAr: "أكمل توثيق حسابك", titleEn: "Finish verifying your account",
      bodyAr: `لم تصلنا وثائق ${name} بعد. ارفع الرخصة التجارية وهوية المالك أو المفوّض، ويُراجعها فريق labbio.`,
      bodyEn: `We have not received ${name}'s documents yet. Upload the trade licence and the owner's or authorized person's ID for review.`,
    },
    info: {
      titleAr: "فريق labbio بانتظار معلومات منك", titleEn: "labbio is waiting for more information",
      bodyAr: `يحتاج توثيق ${name} إلى معلومات أو وثائق إضافية. افتح صفحة التوثيق لقراءة ملاحظة المراجعة ورفع المطلوب.`,
      bodyEn: `${name}'s verification needs more information or documents. Open the verification page to read the review note and upload what is needed.`,
    },
    renewal: {
      titleAr: "جدّد رخصتك لإبقاء التوثيق", titleEn: "Renew your licence to stay verified",
      bodyAr: status === "expired" ? `انتهى توثيق ${name}. ارفع الرخصة المجدّدة لإعادة التوثيق.` : `تنتهي رخصة ${name} قريباً${expiresAt ? ` (${expiresAt.toISOString().slice(0, 10)})` : ""}. ارفع الرخصة المجدّدة الآن حتى لا يتوقف التوثيق.`,
      bodyEn: status === "expired" ? `${name}'s verification has expired. Upload the renewed licence to be verified again.` : `${name}'s licence ends soon${expiresAt ? ` (${expiresAt.toISOString().slice(0, 10)})` : ""}. Upload the renewed licence now so verification does not stop.`,
    },
  }[stage];
  await notify(d, recipients, { type: "verification.reminder", ...text, link, priority: "normal", dedupeKey: key });
  return { sent: true as const, stage, recipients: recipients.length };
}
