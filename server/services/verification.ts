import { and, desc, eq, inArray, or, sql } from "drizzle-orm";
import * as s from "../../drizzle/schema";
import { notify, staffUserIds, type DbOrTx } from "./core";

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
  accountType: AccountType;
  verificationStatus: VerifStatus;
  createdAt: Date;
  updatedAt: Date;
  docCounts: { total: number; pending: number };
};

/** Statuses an upload sends back for review. A suspension is lifted by staff only. */
export const RESUBMIT_FROM = ["not_submitted", "needs_information", "rejected", "expired"] as const;

export const providerAccountType = (businessType: string): AccountType =>
  businessType === "supplier" ? "supplier" : businessType === "company" ? "provider_company" : "provider_independent";

export const verificationHref = (subject: "provider" | "organization", id: string) =>
  subject === "provider" ? `/admin/verification/${id}` : `/admin/verification/org/${id}`;

/** Pure: merge provider and company rows, newest first, and count each one's documents once. */
export function buildQueue(
  providers: Array<{ id: string; orgId: string | null; displayName: string; businessType: string; verificationStatus: VerifStatus; createdAt: Date; updatedAt: Date }>,
  orgs: Array<{ id: string; name: string; nameAr: string | null; type: string; verificationStatus: VerifStatus; createdAt: Date; updatedAt: Date }>,
  docs: Array<{ id: string; providerProfileId: string | null; orgId: string | null; status: string }>,
): QueueRow[] {
  const count = (pick: (d: (typeof docs)[number]) => boolean) => {
    const mine = docs.filter(pick);
    return { total: mine.length, pending: mine.filter((d) => d.status === "pending").length };
  };
  const rows: QueueRow[] = [
    ...providers.map((p) => ({
      id: p.id, subject: "provider" as const, href: verificationHref("provider", p.id), displayName: p.displayName,
      accountType: providerAccountType(p.businessType), verificationStatus: p.verificationStatus, createdAt: p.createdAt, updatedAt: p.updatedAt,
      docCounts: count((d) => d.providerProfileId === p.id || (!!p.orgId && d.orgId === p.orgId)),
    })),
    ...orgs.map((o) => ({
      id: o.id, subject: "organization" as const, href: verificationHref("organization", o.id), displayName: o.nameAr || o.name,
      accountType: (o.type === "supplier" ? "supplier" : o.type === "provider_company" ? "provider_company" : "buyer_company") as AccountType,
      verificationStatus: o.verificationStatus, createdAt: o.createdAt, updatedAt: o.updatedAt,
      docCounts: count((d) => d.orgId === o.id),
    })),
  ];
  return rows.sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime());
}

export async function loadQueue(d: DbOrTx, input: { status: VerifStatus | "all"; subject: "all" | "provider" | "organization"; q?: string }) {
  const pStatus = input.status === "all" ? undefined : eq(s.providerProfiles.verificationStatus, input.status);
  const oStatus = input.status === "all" ? undefined : eq(s.organizations.verificationStatus, input.status);
  const providers = input.subject === "organization" ? [] : await d
    .select({ id: s.providerProfiles.id, orgId: s.providerProfiles.orgId, displayName: s.providerProfiles.displayName, businessType: s.providerProfiles.businessType, verificationStatus: s.providerProfiles.verificationStatus, createdAt: s.providerProfiles.createdAt, updatedAt: s.providerProfiles.updatedAt })
    .from(s.providerProfiles).where(pStatus).orderBy(desc(s.providerProfiles.updatedAt)).limit(1000);
  const orgs = input.subject === "provider" ? [] : await d
    .select({ id: s.organizations.id, name: s.organizations.name, nameAr: s.organizations.nameAr, type: s.organizations.type, verificationStatus: s.organizations.verificationStatus, createdAt: s.organizations.createdAt, updatedAt: s.organizations.updatedAt })
    .from(s.organizations)
    .where(and(oStatus, sql`NOT EXISTS (SELECT 1 FROM provider_profiles pp WHERE pp.orgId = organizations.id)`))
    .orderBy(desc(s.organizations.updatedAt)).limit(1000);
  const pIds = providers.map((p) => p.id);
  const oIds = [...new Set([...orgs.map((o) => o.id), ...providers.map((p) => p.orgId).filter((x): x is string => !!x)])];
  const docs = pIds.length || oIds.length
    ? await d.select({ id: s.verificationDocuments.id, providerProfileId: s.verificationDocuments.providerProfileId, orgId: s.verificationDocuments.orgId, status: s.verificationDocuments.status })
      .from(s.verificationDocuments)
      .where(or(pIds.length ? inArray(s.verificationDocuments.providerProfileId, pIds) : sql`0=1`, oIds.length ? inArray(s.verificationDocuments.orgId, oIds) : sql`0=1`))
    : [];
  let rows = buildQueue(providers, orgs, docs);
  const needle = input.q?.trim().toLowerCase();
  if (needle) rows = rows.filter((r) => r.displayName.toLowerCase().includes(needle));
  return rows;
}

/** Staff who can review verification: legacy admins, super admins and supervisors. */
export const verificationReviewers = (tx: DbOrTx) => staffUserIds(tx, ["super_admin", "supervisor"]);

/**
 * After a verification document is stored: send the account (and the company's linked provider
 * profile) back to "pending" when it was waiting for documents, and tell reviewers, once a day per account.
 */
export async function afterVerificationUpload(tx: DbOrTx, at: { providerId: string | null; orgId: string | null }) {
  if (at.orgId) await tx.update(s.organizations).set({ verificationStatus: "pending" }).where(and(eq(s.organizations.id, at.orgId), inArray(s.organizations.verificationStatus, [...RESUBMIT_FROM])));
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

