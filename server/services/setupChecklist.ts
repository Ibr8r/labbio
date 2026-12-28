import { and, eq, inArray, sql } from "drizzle-orm";
import { storageHas } from "../storage";
import { z } from "zod";
import * as s from "../../drizzle/schema";
import { actorProcedure, db, merchantSlot, notFound, orgMembership, type Actor } from "./core";

/**
 * "Complete your account": what each workspace still needs, read from the data that already exists
 * (profiles, specialties, documents, members, products). Nothing is stored; an item is done when the
 * thing it asks for is really there. Labels live in the client (by key), links are built here so they
 * carry the right workspace and organization.
 */

export type ChecklistItem = { key: string; done: boolean; href: string; optional?: boolean };
export type ChecklistAlert = {
  kind: "expired" | "expiring" | "needs_information" | "rejected" | "suspended" | "pending" | "doc_expiring" | "doc_expired";
  /** ISO date for expiry alerts */
  date?: string | null;
  note?: string | null;
  href: string;
};
export type Checklist = { items: ChecklistItem[]; done: number; total: number; percent: number; alerts: ChecklistAlert[]; canEdit: boolean };

const SOON_DAYS = 30;
const DAY = 86400_000;

type VerifFacts = { status: string; expiresAt: Date | null; note: string | null };
type DocFacts = { type: string; status: string; expiresAt: Date | null };

/** Alerts for a verification state and its documents (pure). */
export function verificationAlerts(v: VerifFacts, docs: DocFacts[], href: string, now = Date.now()): ChecklistAlert[] {
  const out: ChecklistAlert[] = [];
  const iso = (d: Date | null) => (d ? new Date(d).toISOString() : null);
  if (v.status === "expired") out.push({ kind: "expired", date: iso(v.expiresAt), href });
  else if (v.status === "needs_information") out.push({ kind: "needs_information", note: v.note, href });
  else if (v.status === "rejected") out.push({ kind: "rejected", note: v.note, href });
  else if (v.status === "suspended") out.push({ kind: "suspended", note: v.note, href });
  else if (v.status === "pending") out.push({ kind: "pending", href });
  else if (v.status === "verified" && v.expiresAt) {
    const left = new Date(v.expiresAt).getTime() - now;
    if (left <= 0) out.push({ kind: "expired", date: iso(v.expiresAt), href });
    else if (left <= SOON_DAYS * DAY) out.push({ kind: "expiring", date: iso(v.expiresAt), href });
  }
  // the earliest live document that has expired or will soon
  const live = docs.filter((d) => d.expiresAt && !["rejected", "quarantined"].includes(d.status)).sort((a, b) => new Date(a.expiresAt!).getTime() - new Date(b.expiresAt!).getTime());
  const first = live[0];
  if (first && !out.some((a) => a.kind === "expired")) {
    const left = new Date(first.expiresAt!).getTime() - now;
    if (left <= 0 || first.status === "expired") out.push({ kind: "doc_expired", date: iso(first.expiresAt), href });
    else if (left <= SOON_DAYS * DAY) out.push({ kind: "doc_expiring", date: iso(first.expiresAt), href });
  }
  return out;
}

const hasLicenceDoc = (docs: DocFacts[]) => docs.some((d) => d.type === "trade_license" && !["rejected", "expired", "quarantined"].includes(d.status));
const filled = (v: unknown) => typeof v === "string" ? v.trim().length > 0 : v != null;

export function summarize(items: ChecklistItem[], alerts: ChecklistAlert[], canEdit: boolean): Checklist {
  const counted = items.filter((i) => !i.optional);
  const done = counted.filter((i) => i.done).length;
  return { items, done, total: counted.length, percent: counted.length ? Math.round((done / counted.length) * 100) : 100, alerts, canEdit };
}

async function providerFacts(profileId: string) {
  const d = db();
  const [cats, areas, docs] = await Promise.all([
    d.select({ n: sql<number>`COUNT(*)` }).from(s.providerCategories).where(eq(s.providerCategories.providerProfileId, profileId)),
    d.select({ n: sql<number>`COUNT(*)` }).from(s.serviceAreas).where(eq(s.serviceAreas.providerProfileId, profileId)),
    d.select({ type: s.verificationDocuments.type, status: s.verificationDocuments.status, expiresAt: s.verificationDocuments.expiresAt }).from(s.verificationDocuments).where(eq(s.verificationDocuments.providerProfileId, profileId)),
  ]);
  return { categories: Number(cats[0]?.n ?? 0), areas: Number(areas[0]?.n ?? 0), docs };
}

/** Provider (independent or company provider): base is /provider, or /supplier for a merchant's profile. */
async function providerChecklist(a: Actor, base: "/provider" | "/supplier", p = a.provider): Promise<Checklist | null> {
  if (!p) return null;
  const f = await providerFacts(p.id);
  const verified = p.verificationStatus === "verified";
  const items: ChecklistItem[] = [
    { key: "provider.about", done: filled(p.headline) || filled(p.bio), href: `${base}/profile` },
    { key: "provider.licence", done: filled(p.licenseNo), href: `${base}/profile` },
    { key: "provider.specialties", done: f.categories > 0, href: `${base}/specialties` },
    { key: "provider.areas", done: f.areas > 0, href: `${base}/specialties` },
    { key: "provider.documents", done: hasLicenceDoc(f.docs) || verified, href: `${base}/verification` },
    { key: "provider.verified", done: verified, href: `${base}/verification` },
    { key: "provider.firstQuote", done: p.quotesSubmitted > 0, href: `${base}/opportunities` },
    // a company provider shows its company logo, an independent provider its own logo; shown to the client after award
    { key: "provider.image", done: await hasProfileImage(p), href: `${base}/profile`, optional: true },
  ];
  const alerts = verificationAlerts({ status: p.verificationStatus, expiresAt: p.verificationExpiresAt, note: p.verificationNote }, f.docs, `${base}/verification`);
  return summarize(items, alerts, true);
}

/** The provider account's own image: its company logo for a company profile, else its own logo (never the person's photo). */
async function hasProfileImage(p: { orgId: string | null; logoKey?: string | null }) {
  // AUD-1: a logo whose file was lost counts as missing, so the checklist asks for it again
  if (!p.orgId) return filled(p.logoKey) && (await storageHas(p.logoKey));
  const o = (await db().select({ logoKey: s.organizations.logoKey }).from(s.organizations).where(eq(s.organizations.id, p.orgId)).limit(1))[0];
  return filled(o?.logoKey) && (await storageHas(o?.logoKey));
}

async function orgDocs(orgId: string) {
  return db().select({ type: s.verificationDocuments.type, status: s.verificationDocuments.status, expiresAt: s.verificationDocuments.expiresAt }).from(s.verificationDocuments).where(eq(s.verificationDocuments.orgId, orgId));
}

async function memberCount(orgId: string) {
  const r = await db().select({ n: sql<number>`COUNT(*)` }).from(s.organizationMembers).where(and(eq(s.organizationMembers.orgId, orgId), inArray(s.organizationMembers.status, ["active", "invited"])));
  return Number(r[0]?.n ?? 0);
}

const MANAGERS = ["owner", "manager"];

/** A buyer or provider company. */
async function companyChecklist(a: Actor, orgId: string): Promise<Checklist> {
  const m = orgMembership(a, orgId);
  if (!m || m.org.type === "supplier") throw notFound("Organization");
  const o = m.org;
  const q = (path: string) => `${path}?org=${encodeURIComponent(orgId)}`;
  const d = db();
  const [docs, members, policies, requests] = await Promise.all([
    orgDocs(orgId),
    memberCount(orgId),
    o.type === "buyer_company" ? d.select({ n: sql<number>`COUNT(*)` }).from(s.approvalPolicies).where(and(eq(s.approvalPolicies.orgId, orgId), eq(s.approvalPolicies.isActive, true))) : Promise.resolve([{ n: 0 }]),
    o.type === "buyer_company" ? d.select({ n: sql<number>`COUNT(*)` }).from(s.serviceRequests).where(eq(s.serviceRequests.buyerOrgId, orgId)) : Promise.resolve([{ n: 0 }]),
  ]);
  const verified = o.verificationStatus === "verified";
  const items: ChecklistItem[] = [
    { key: "org.details", done: filled(o.licenseNo) && filled(o.emirateCode), href: q("/company/settings") },
    { key: "org.contact", done: filled(o.contactPersonName) && (filled(o.phone) || filled(o.email)), href: q("/company/settings") },
    { key: "org.about", done: filled(o.aboutAr) || filled(o.aboutEn), href: q("/company/settings") },
    { key: "org.logo", done: filled(o.logoKey), href: q("/company/settings"), optional: true },
    { key: "org.documents", done: hasLicenceDoc(docs) || verified, href: q("/company/verification") },
    { key: "org.verified", done: verified, href: q("/company/verification") },
    { key: "org.team", done: members > 1, href: q("/company/members") },
    ...(o.type === "buyer_company" ? [
      { key: "org.approvals", done: Number(policies[0]?.n ?? 0) > 0, href: q("/company/approvals"), optional: true },
      { key: "org.firstRequest", done: Number(requests[0]?.n ?? 0) > 0, href: `/request?org=${encodeURIComponent(orgId)}` },
    ] : []),
  ];
  const alerts = verificationAlerts({ status: o.verificationStatus, expiresAt: o.licenseExpiresAt, note: o.verificationNote }, docs, q("/company/verification"));
  return summarize(items, alerts, MANAGERS.includes(m.role));
}

/** A merchant / supplier organization, with the competition profile linked to it. */
async function supplierChecklist(a: Actor, orgId: string): Promise<Checklist> {
  const m = orgMembership(a, orgId);
  if (!m || m.org.type !== "supplier") throw notFound("Organization");
  const o = m.org;
  const q = (path: string) => `${path}?org=${encodeURIComponent(orgId)}`;
  const d = db();
  // the merchant's own competition profile (never the person's service-provider profile)
  const p = a.providers.find((x) => x.slot === merchantSlot(orgId)) ?? null;
  const [docs, members, products, stock, pf] = await Promise.all([
    orgDocs(orgId),
    memberCount(orgId),
    d.select({ n: sql<number>`COUNT(*)` }).from(s.supplierProducts).where(and(eq(s.supplierProducts.orgId, orgId), eq(s.supplierProducts.status, "active"))),
    d.select({ n: sql<number>`COUNT(*)` }).from(s.supplierInventory).where(and(eq(s.supplierInventory.orgId, orgId), sql`${s.supplierInventory.quantity} > 0`)),
    p ? providerFacts(p.id) : Promise.resolve(null),
  ]);
  const verified = p ? p.verificationStatus === "verified" : o.verificationStatus === "verified";
  const allDocs = [...docs, ...(pf?.docs ?? [])];
  const items: ChecklistItem[] = [
    { key: "org.details", done: filled(o.licenseNo) && filled(o.emirateCode), href: q("/supplier/company") },
    { key: "org.contact", done: filled(o.contactPersonName) && (filled(o.phone) || filled(o.email)), href: q("/supplier/company") },
    { key: "org.logo", done: filled(o.logoKey), href: q("/supplier/company"), optional: true },
    { key: "supplier.profile", done: Boolean(p), href: q("/supplier/profile") },
    { key: "provider.specialties", done: (pf?.categories ?? 0) > 0, href: q("/supplier/specialties") },
    { key: "org.documents", done: hasLicenceDoc(allDocs) || verified, href: q("/supplier/verification") },
    { key: "supplier.verified", done: verified, href: q("/supplier/verification") },
    { key: "supplier.products", done: Number(products[0]?.n ?? 0) > 0, href: q("/supplier/catalog") },
    { key: "supplier.stock", done: Number(stock[0]?.n ?? 0) > 0, href: q("/supplier/inventory") },
    { key: "org.team", done: members > 1, href: q("/supplier/staff"), optional: true },
  ];
  const v = p ? { status: p.verificationStatus, expiresAt: p.verificationExpiresAt, note: p.verificationNote } : { status: o.verificationStatus, expiresAt: o.licenseExpiresAt, note: o.verificationNote };
  const alerts = verificationAlerts(v, allDocs, q("/supplier/verification"));
  return summarize(items, alerts, MANAGERS.includes(m.role));
}

export const setupChecklistProcedure = actorProcedure
  .input(z.object({ workspace: z.enum(["provider", "company", "supplier"]), orgId: z.string().max(26).optional() }))
  .query(async ({ ctx, input }): Promise<Checklist | null> => {
    if (input.workspace === "provider") return providerChecklist(ctx.actor, "/provider", ctx.actor.serviceProvider);
    if (!input.orgId) return null;
    return input.workspace === "company" ? companyChecklist(ctx.actor, input.orgId) : supplierChecklist(ctx.actor, input.orgId);
  });
