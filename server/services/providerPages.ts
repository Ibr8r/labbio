/**
 * Public provider pages (/providers/<id>): opt-in only.
 *
 * A provider's name is private before award (offers stay anonymous). A provider may choose to publish
 * a page about the business; until they do, nothing here returns them. The page never carries contact
 * details (phone, email, address, website, licence number) and never links to an offer or a request:
 * buyers still meet providers through requests and the anonymous offer comparison.
 */
import { z } from "zod";
import { and, eq, gt, inArray, isNull, or, type SQL } from "drizzle-orm";
import * as s from "../../drizzle/schema";
import { router, publicProcedure } from "../_core/trpc";
import { db, type DbOrTx } from "./core";
import { allCategories } from "./catalog";
import { breadcrumbJsonLd, indexingOn, type PageHead } from "./servicePages";
import { responseStatsFor } from "./responseTime";
import { EMIRATE_PLACES } from "../../shared/places";

/** Published, verified (and not expired), active. */
export function publicWhere(now = new Date()): SQL {
  return and(
    eq(s.providerProfiles.publicProfile, true),
    eq(s.providerProfiles.status, "active"),
    eq(s.providerProfiles.verificationStatus, "verified"),
    or(isNull(s.providerProfiles.verificationExpiresAt), gt(s.providerProfiles.verificationExpiresAt, now)),
  )!;
}

type Profile = typeof s.providerProfiles.$inferSelect;
type Org = Pick<typeof s.organizations.$inferSelect, "id" | "name" | "nameAr" | "nameEn" | "aboutAr" | "aboutEn">;

function identity(p: Profile, org: Org | undefined) {
  const ar = org?.nameAr || org?.name || p.displayName;
  const en = org?.nameEn || org?.name || p.displayName;
  return { nameAr: ar, nameEn: en, aboutAr: org?.aboutAr || p.bio || null, aboutEn: org?.aboutEn || p.bio || null };
}

async function orgsFor(d: DbOrTx, profiles: Profile[]): Promise<Map<string, Org>> {
  const ids = [...new Set(profiles.map((p) => p.orgId).filter((x): x is string => !!x))];
  if (!ids.length) return new Map();
  const rows = await d.select({ id: s.organizations.id, name: s.organizations.name, nameAr: s.organizations.nameAr, nameEn: s.organizations.nameEn, aboutAr: s.organizations.aboutAr, aboutEn: s.organizations.aboutEn })
    .from(s.organizations).where(inArray(s.organizations.id, ids));
  return new Map(rows.map((o) => [o.id, o]));
}

const ratingOf = (p: Profile) => (p.reviewCount ? Math.round((p.ratingSum / p.reviewCount) * 10) / 10 : null);

/** The public page's data, or null when there is no published page for this id. */
export async function loadPublicProvider(id: string) {
  const d = db();
  const p = (await d.select().from(s.providerProfiles).where(and(eq(s.providerProfiles.id, id), publicWhere())).limit(1))[0];
  if (!p) return null;
  const org = (await orgsFor(d, [p])).get(p.orgId ?? "");
  const [cats, areas, portfolio, speed, all] = await Promise.all([
    d.select({ categoryId: s.providerCategories.categoryId, isPrimary: s.providerCategories.isPrimary }).from(s.providerCategories).where(eq(s.providerCategories.providerProfileId, p.id)),
    d.selectDistinct({ e: s.serviceAreas.emirateCode }).from(s.serviceAreas).where(eq(s.serviceAreas.providerProfileId, p.id)),
    d.select({ id: s.portfolioItems.id, title: s.portfolioItems.title, summary: s.portfolioItems.anonymizedSummary }).from(s.portfolioItems)
      .where(and(eq(s.portfolioItems.providerProfileId, p.id), eq(s.portfolioItems.status, "approved"), eq(s.portfolioItems.consentConfirmed, true))).limit(12),
    responseStatsFor(d, [{ userId: p.userId, responseMinutesSum: p.responseMinutesSum, responseCount: p.responseCount }]),
    allCategories(),
  ]);
  const services = cats
    .map((c) => ({ c, cat: all.find((x) => x.id === c.categoryId) }))
    .filter((x) => x.cat && x.cat.isActive && !x.cat.canonicalId)
    .sort((a, b) => Number(b.c.isPrimary) - Number(a.c.isPrimary))
    .map(({ c, cat }) => ({ id: cat!.id, slug: cat!.slug, nameAr: cat!.nameAr, nameEn: cat!.nameEn, isPrimary: c.isPrimary }));
  const order: string[] = EMIRATE_PLACES.map((e) => e.code);
  const emirates = areas.map((a) => a.e).filter((e) => order.includes(e)).sort((a, b) => order.indexOf(a) - order.indexOf(b));
  const sp = speed.get(p.userId);
  // the page's image (company logo, else the owner's photo), served by /api/providers/<id>/image
  const logo = p.orgId ? (await d.select({ k: s.organizations.logoKey }).from(s.organizations).where(eq(s.organizations.id, p.orgId)).limit(1))[0]?.k : null;
  const photo = logo ? null : (await d.select({ k: s.users.avatarKey }).from(s.users).where(eq(s.users.id, p.userId)).limit(1))[0]?.k;
  return {
    id: p.id, ...identity(p, org), headline: p.headline, businessType: p.businessType,
    image: logo || photo ? `/api/providers/${p.id}/image` : null,
    experienceYears: p.experienceYears, memberSince: (p.onboardedAt ?? p.createdAt).getFullYear(),
    completedCount: p.completedCount, rating: ratingOf(p), reviewCount: p.reviewCount,
    response: { replyHours: sp?.replyHours ?? null, offerHours: sp?.offerHours ?? null },
    services, emirates, portfolio,
  };
}

/** Providers with a published page serving these categories (and emirate), best track record first. */
export async function publicProvidersFor(categoryIds: string[], emirateCode: string | null, limit = 6) {
  if (!categoryIds.length) return [];
  const d = db();
  const conds = [publicWhere(), inArray(s.providerCategories.categoryId, categoryIds)];
  const base = d.selectDistinct({ id: s.providerProfiles.id }).from(s.providerProfiles)
    .innerJoin(s.providerCategories, eq(s.providerCategories.providerProfileId, s.providerProfiles.id));
  const ids = emirateCode
    ? await base.innerJoin(s.serviceAreas, eq(s.serviceAreas.providerProfileId, s.providerProfiles.id)).where(and(...conds, eq(s.serviceAreas.emirateCode, emirateCode)))
    : await base.where(and(...conds));
  if (!ids.length) return [];
  const profiles = await d.select().from(s.providerProfiles).where(inArray(s.providerProfiles.id, ids.map((x) => x.id)));
  const orgs = await orgsFor(d, profiles);
  return profiles
    .sort((a, b) => b.completedCount - a.completedCount || (ratingOf(b) ?? 0) - (ratingOf(a) ?? 0) || a.id.localeCompare(b.id))
    .slice(0, limit)
    .map((p) => { const i = identity(p, orgs.get(p.orgId ?? "")); return { id: p.id, nameAr: i.nameAr, nameEn: i.nameEn, headline: p.headline, completedCount: p.completedCount, rating: ratingOf(p), reviewCount: p.reviewCount }; });
}

export function providerPagePath(id: string): string {
  return `/providers/${id}`;
}

/** Title, description and indexing for /providers/<id>; null when the address is not a published page. */
export async function providerHead(pathname: string, base: string): Promise<PageHead | null> {
  const m = /^\/providers\/([0-9A-Za-z]{26})\/?$/.exec(pathname);
  if (!m) return null;
  const p = await loadPublicProvider(m[1]);
  if (!p) return null;
  const servicesAr = p.services.slice(0, 3).map((x) => x.nameAr).join("، ");
  const servicesEn = p.services.slice(0, 3).map((x) => x.nameEn).join(", ");
  const title = `${p.nameAr} — مزود موثّق | ${p.nameEn} — verified provider | LabiBid`;
  const description = `${p.nameAr}: مزود موثّق على لبيبد${servicesAr ? ` في ${servicesAr}` : ""}. اطلب عروض أسعار وقارن بينها. ${p.nameEn}: verified provider on لبيبد${servicesEn ? ` for ${servicesEn}` : ""}.`;
  const canonical = `${base}${providerPagePath(p.id)}`;
  const org: Record<string, unknown> = {
    "@context": "https://schema.org", "@type": "Organization", name: p.nameAr, alternateName: p.nameEn, url: canonical,
    description: p.aboutAr || p.aboutEn || p.headline || undefined,
    areaServed: p.emirates.map((code) => { const pl = EMIRATE_PLACES.find((e) => e.code === code)!; return { "@type": "AdministrativeArea", name: pl.en, alternateName: pl.ar }; }),
    knowsAbout: p.services.map((x) => x.nameEn),
    // only ratings people really left on LabiBid, and only when there is at least one
    ...(p.rating != null && p.reviewCount > 0 ? { aggregateRating: { "@type": "AggregateRating", ratingValue: p.rating, reviewCount: p.reviewCount, bestRating: 5, worstRating: 1 } } : {}),
  };
  const crumbs = breadcrumbJsonLd([{ name: "LabiBid", url: `${base}/` }, { name: p.nameAr, url: canonical }]);
  return { title, description, canonical, index: indexingOn(), jsonLd: [org, crumbs] };
}

export async function sitemapProviderPaths(): Promise<string[]> {
  const rows = await db().select({ id: s.providerProfiles.id }).from(s.providerProfiles).where(publicWhere());
  return rows.map((r) => providerPagePath(r.id));
}

export const providerPageRouter = router({
  get: publicProcedure.input(z.object({ id: z.string().length(26) })).query(async ({ input }) => loadPublicProvider(input.id)),
});
