import { and, desc, eq, inArray, or, sql } from "drizzle-orm";
import * as s from "../../drizzle/schema";
import { notify, staffUserIds, type DbOrTx } from "./core";
import { VERIF_LATE_HOURS, typicalReviewHours, waitHours } from "../../shared/verificationWait";

/**
 * One verification queue for every account that uploads documents.
 *
 * A provider profile (independent, provider company or merchant) is reviewed as itself, together with
 * the documents of the company it is linked to. A company with no linked provider profile (a buyer
 * company, or a company whose owner never made a provider profile) is reviewed as the company.
 * So each business shows once, and no uploaded document is left without a place in the queue.
 */

export type VerifStatus = "not_submitted" | "pending" | "needs_information" | "verified" | "rejected" | "suspended" | "expired";
export type AccountType = "provider_independent" | "provider_company" | "supplier" | "buyer_company";
export type QueueRow = {
  id: string;
  subject: "provider" | "organization";
  href: string;
  displayName: string;
  /** Account number (digits, e.g. 00307), once given. */
  refNo?: string | null;
  accountType: AccountType;
  verificationStatus: VerifStatus;
  createdAt: Date;
  updatedAt: Date;
  docCounts: { total: number; pending: number };
  /** Waiting for staff since (the oldest document not yet reviewed); null when not waiting for staff. */
  waitingSince: Date | null;
};

/** Statuses an upload sends back for review. A suspension is lifted by staff only. */
export const RESUBMIT_FROM = ["not_submitted", "needs_information", "rejected", "expired"] as const;

export const providerAccountType = (businessType: string): AccountType =>
  businessType === "supplier" ? "supplier" : businessType === "company" ? "provider_company" : "provider_independent";

export const verificationHref = (subject: "provider" | "organization", id: string) =>
  subject === "provider" ? `/admin/verification/${id}` : `/admin/verification/org/${id}`;

/** Pure: merge provider and company rows, newest first, and count each one's documents once. */
export function buildQueue(
  providers: Array<{ id: string; providerNo?: string | null; orgId: string | null; displayName: string; businessType: string; verificationStatus: VerifStatus; createdAt: Date; updatedAt: Date }>,
  orgs: Array<{ id: string; orgNo?: string | null; name: string; nameAr: string | null; type: string; verificationStatus: VerifStatus; createdAt: Date; updatedAt: Date }>,
  docs: Array<{ id: string; providerProfileId: string | null; orgId: string | null; status: string; createdAt?: Date | null }>,
): QueueRow[] {
  const count = (pick: (d: (typeof docs)[number]) => boolean) => {
    const mine = docs.filter(pick);
    return { total: mine.length, pending: mine.filter((d) => d.status === "pending").length };
  };
  // only "pending" waits on staff (needs_information waits on the account); from the oldest unreviewed document
  const since = (status: VerifStatus, updatedAt: Date, pick: (d: (typeof docs)[number]) => boolean): Date | null => {
    if (status !== "pending") return null;
    const times = docs.filter((d) => pick(d) && d.status === "pending" && d.createdAt).map((d) => new Date(d.createdAt!).getTime());
    return times.length ? new Date(Math.min(...times)) : updatedAt;
  };
  const rows: QueueRow[] = [
    ...providers.map((p) => ({
      id: p.id, subject: "provider" as const, href: verificationHref("provider", p.id), displayName: p.displayName, refNo: p.providerNo ?? null,
      accountType: providerAccountType(p.businessType), verificationStatus: p.verificationStatus, createdAt: p.createdAt, updatedAt: p.updatedAt,
      docCounts: count((d) => d.providerProfileId === p.id || (!!p.orgId && d.orgId === p.orgId)),
      waitingSince: since(p.verificationStatus, p.updatedAt, (d) => d.providerProfileId === p.id || (!!p.orgId && d.orgId === p.orgId)),
    })),
    ...orgs.map((o) => ({
      id: o.id, subject: "organization" as const, href: verificationHref("organization", o.id), displayName: o.nameAr || o.name, refNo: o.orgNo ?? null,
      accountType: (o.type === "supplier" ? "supplier" : o.type === "provider_company" ? "provider_company" : "buyer_company") as AccountType,
      verificationStatus: o.verificationStatus, createdAt: o.createdAt, updatedAt: o.updatedAt,
      docCounts: count((d) => d.orgId === o.id),
      waitingSince: since(o.verificationStatus, o.updatedAt, (d) => d.orgId === o.id),
    })),
  ];
  return rows.sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime());
}

/** Oldest wait first (accounts not waiting on staff after them, newest change first), or newest change first. */
export function sortQueue(rows: QueueRow[], sort: "oldest" | "newest"): QueueRow[] {
  if (sort === "newest") return rows;
  const w = (r: QueueRow) => (r.waitingSince ? new Date(r.waitingSince).getTime() : Infinity);
  return [...rows].sort((a, b) => w(a) - w(b) || new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime());
}

export const isLate = (r: QueueRow, now = Date.now()) => (waitHours(r.waitingSince, now) ?? 0) >= VERIF_LATE_HOURS;

export async function loadQueue(d: DbOrTx, input: { status: VerifStatus | "all"; subject: "all" | "provider" | "organization"; q?: string; sort?: "oldest" | "newest"; lateOnly?: boolean }) {
  const pStatus = input.status === "all" ? undefined : eq(s.providerProfiles.verificationStatus, input.status);
  const oStatus = input.status === "all" ? undefined : eq(s.organizations.verificationStatus, input.status);
  const providers = input.subject === "organization" ? [] : await d
    .select({ id: s.providerProfiles.id, providerNo: s.providerProfiles.providerNo, orgId: s.providerProfiles.orgId, displayName: s.providerProfiles.displayName, businessType: s.providerProfiles.businessType, verificationStatus: s.providerProfiles.verificationStatus, createdAt: s.providerProfiles.createdAt, updatedAt: s.providerProfiles.updatedAt })
    .from(s.providerProfiles)
    // a profile of an account opened from a company is reviewed through that company
    .where(and(pStatus, sql`NOT EXISTS (SELECT 1 FROM organizations so WHERE so.id = provider_profiles.orgId AND so.sourceOrgId IS NOT NULL)`))
    .orderBy(desc(s.providerProfiles.updatedAt)).limit(1000);
  const orgs = input.subject === "provider" ? [] : await d
    .select({ id: s.organizations.id, orgNo: s.organizations.orgNo, name: s.organizations.name, nameAr: s.organizations.nameAr, type: s.organizations.type, verificationStatus: s.organizations.verificationStatus, createdAt: s.organizations.createdAt, updatedAt: s.organizations.updatedAt })
    .from(s.organizations)
    .where(and(oStatus, sql`${s.organizations.sourceOrgId} IS NULL`, sql`NOT EXISTS (SELECT 1 FROM provider_profiles pp WHERE pp.orgId = organizations.id)`))
    .orderBy(desc(s.organizations.updatedAt)).limit(1000);
  const pIds = providers.map((p) => p.id);
  const oIds = [...new Set([...orgs.map((o) => o.id), ...providers.map((p) => p.orgId).filter((x): x is string => !!x)])];
  const docs = pIds.length || oIds.length
    ? await d.select({ id: s.verificationDocuments.id, providerProfileId: s.verificationDocuments.providerProfileId, orgId: s.verificationDocuments.orgId, status: s.verificationDocuments.status, createdAt: s.verificationDocuments.createdAt })
      .from(s.verificationDocuments)
      .where(or(pIds.length ? inArray(s.verificationDocuments.providerProfileId, pIds) : sql`0=1`, oIds.length ? inArray(s.verificationDocuments.orgId, oIds) : sql`0=1`))
    : [];
  let rows = buildQueue(providers, orgs, docs);
  const needle = input.q?.trim().toLowerCase();
  if (needle) rows = rows.filter((r) => r.displayName.toLowerCase().includes(needle) || (r.refNo ?? "").toLowerCase().includes(needle));
  if (input.lateOnly) rows = rows.filter((r) => isLate(r));
  return sortQueue(rows, input.sort ?? "oldest");
}

/** Real review times (hours from upload to decision) of documents reviewed in the last 30 days. */
export async function recentReviewHours(d: DbOrTx, now = new Date()): Promise<number[]> {
  const rows = await d.select({ createdAt: s.verificationDocuments.createdAt, reviewedAt: s.verificationDocuments.reviewedAt })
    .from(s.verificationDocuments)
    .where(and(inArray(s.verificationDocuments.status, ["approved", "rejected"]), sql`${s.verificationDocuments.reviewedAt} >= ${new Date(now.getTime() - 30 * 86400_000)}`))
    .limit(2000);
  return rows.filter((r) => r.reviewedAt && r.createdAt).map((r) => Math.max(0, (new Date(r.reviewedAt!).getTime() - new Date(r.createdAt).getTime()) / 3600_000));
}

/** For staff: how many wait, the longest wait, how many are late, and the usual review time. */
export async function waitSummary(d: DbOrTx, now = new Date()) {
  const rows = await loadQueue(d, { status: "pending", subject: "all", sort: "oldest" });
  const hours = rows.map((r) => waitHours(r.waitingSince, now.getTime()) ?? 0);
  const samples = await recentReviewHours(d, now);
  return {
    waiting: rows.length,
    oldestHours: hours.length ? Math.max(...hours) : null,
    late: hours.filter((h) => h >= VERIF_LATE_HOURS).length,
    lateHours: VERIF_LATE_HOURS,
    typicalHours: typicalReviewHours(samples),
    samples: samples.length,
  };
}

/** Staff who can review verification: legacy admins, super admins and supervisors. */
export const verificationReviewers = (tx: DbOrTx) => staffUserIds(tx, ["super_admin", "supervisor"]);

/**
 * After a verification document is stored: send the account (and the company's linked provider
 * profile) back to "pending" when it was waiting for documents, and tell reviewers, once a day per account.
 */
export async function afterVerificationUpload(tx: DbOrTx, at: { providerId: string | null; orgId: string | null }) {
  if (at.orgId) {
    await tx.update(s.organizations).set({ verificationStatus: "pending" }).where(and(eq(s.organizations.id, at.orgId), inArray(s.organizations.verificationStatus, [...RESUBMIT_FROM])));
    await syncDerivedVerification(tx, at.orgId);
  }
  const providerWhere = at.providerId && at.orgId
    ? or(eq(s.providerProfiles.id, at.providerId), eq(s.providerProfiles.orgId, at.orgId))
    : at.providerId ? eq(s.providerProfiles.id, at.providerId) : at.orgId ? eq(s.providerProfiles.orgId, at.orgId) : undefined;
  if (providerWhere) await tx.update(s.providerProfiles).set({ verificationStatus: "pending" }).where(and(providerWhere, inArray(s.providerProfiles.verificationStatus, [...RESUBMIT_FROM])));

  // Where does a reviewer open it: the linked provider profile when there is one, else the company.
  let subject: { kind: "provider" | "organization"; id: string; name: string } | null = null;
  const prov = at.providerId
    ? (await tx.select({ id: s.providerProfiles.id, name: s.providerProfiles.displayName }).from(s.providerProfiles).where(eq(s.providerProfiles.id, at.providerId)).limit(1))[0]
    : at.orgId ? (await tx.select({ id: s.providerProfiles.id, name: s.providerProfiles.displayName }).from(s.providerProfiles).where(eq(s.providerProfiles.orgId, at.orgId)).limit(1))[0] : undefined;
  if (prov) subject = { kind: "provider", id: prov.id, name: prov.name };
  else if (at.orgId) {
    const org = (await tx.select({ id: s.organizations.id, name: s.organizations.name, nameAr: s.organizations.nameAr }).from(s.organizations).where(eq(s.organizations.id, at.orgId)).limit(1))[0];
    if (org) subject = { kind: "organization", id: org.id, name: org.nameAr || org.name };
  }
  if (!subject) return;
  const reviewers = await verificationReviewers(tx);
  await notify(tx, reviewers, {
    type: "verification.submitted",
    titleAr: `مستندات توثيق جديدة: ${subject.name}`,
    titleEn: `New verification documents: ${subject.name}`,
    bodyAr: "رُفع مستند توثيق جديد وينتظر المراجعة.",
    bodyEn: "A new verification document is waiting for review.",
    link: verificationHref(subject.kind, subject.id),
    priority: "normal",
    dedupeKey: `verif-submitted:${subject.id}:${new Date().toISOString().slice(0, 10)}`,
  });
}

/** Documents that belong to a provider profile under review: its own and its linked company's. */
export const providerDocsWhere = (providerId: string, orgId: string | null) =>
  orgId ? or(eq(s.verificationDocuments.providerProfileId, providerId), eq(s.verificationDocuments.orgId, orgId)) : eq(s.verificationDocuments.providerProfileId, providerId);


/**
 * Verification once: a provider company or merchant opened from a buyer company (organizations.sourceOrgId)
 * has no review of its own. It takes the company's verification status, note and licence expiry, and so do the
 * competition profiles linked to it. Call after anything that changes the company's verification: creating
 * the derived account, a staff decision, an upload, a licence expiry or an identity change. Accounts suspended
 * by staff on their own are left as they are.
 */
export async function syncDerivedVerification(tx: DbOrTx, sourceOrgId: string) {
  const src = (await tx.select().from(s.organizations).where(eq(s.organizations.id, sourceOrgId)).limit(1))[0];
  if (!src) return;
  const all = await tx.select({ id: s.organizations.id, status: s.organizations.status }).from(s.organizations).where(eq(s.organizations.sourceOrgId, src.id));
  if (!all.length) return;
  // identity always follows; the verification state skips an account staff suspended on its own
  await tx.update(s.organizations).set({ name: src.name, nameAr: src.nameAr, nameEn: src.nameEn, legalName: src.legalName, licenseNo: src.licenseNo, licenseAuthority: src.licenseAuthority, licenseExpiresAt: src.licenseExpiresAt, taxRegNo: src.taxRegNo })
    .where(inArray(s.organizations.id, all.map((o) => o.id)));
  const derived = all.filter((o) => o.status !== "suspended");
  if (!derived.length) return;
  const ids = derived.map((o) => o.id);
  const verified = src.verificationStatus === "verified";
  await tx.update(s.organizations).set({ verificationStatus: src.verificationStatus, verificationNote: src.verificationNote }).where(inArray(s.organizations.id, ids));
  await tx.update(s.providerProfiles).set({
    verificationStatus: src.verificationStatus,
    verificationNote: src.verificationNote,
    verificationExpiresAt: verified ? src.licenseExpiresAt ?? new Date(Date.now() + 12 * 30 * 86400_000) : null,
  }).where(and(inArray(s.providerProfiles.orgId, ids), sql`${s.providerProfiles.status} <> 'suspended'`));
}

/** The buyer company an account's verification comes from, if it was opened from one. */
export async function verificationSourceOf(tx: DbOrTx, orgId: string | null | undefined) {
  if (!orgId) return null;
  const o = (await tx.select({ sourceOrgId: s.organizations.sourceOrgId }).from(s.organizations).where(eq(s.organizations.id, orgId)).limit(1))[0];
  if (!o?.sourceOrgId) return null;
  return (await tx.select({ id: s.organizations.id, orgNo: s.organizations.orgNo, name: s.organizations.name, nameAr: s.organizations.nameAr, nameEn: s.organizations.nameEn, verificationStatus: s.organizations.verificationStatus, licenseExpiresAt: s.organizations.licenseExpiresAt })
    .from(s.organizations).where(eq(s.organizations.id, o.sourceOrgId)).limit(1))[0] ?? null;
}
