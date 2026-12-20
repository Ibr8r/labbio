import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import * as s from "../../drizzle/schema";
import { router, publicProcedure } from "../_core/trpc";
import { db, flags, getSettings, optionalActorProcedure, pageInput, likeTerm } from "./core";
import { FLAGS } from "../domain/constants";
import { classifyText } from "../domain/classify";

type Cat = typeof s.categories.$inferSelect;
type CatLite = { id: string; parentId: string | null; level: number; path: string; slug: string; nameAr: string; nameEn: string; icon: string | null; isActive: boolean; isRegulated: boolean; requiresLicense: boolean; sortOrder: number };

let treeCache: { at: number; all: CatLite[] } | null = null;
async function allCategories(): Promise<CatLite[]> {
  if (treeCache && Date.now() - treeCache.at < 60_000) return treeCache.all;
  const rows = await db().select({
    id: s.categories.id, parentId: s.categories.parentId, level: s.categories.level, path: s.categories.path, slug: s.categories.slug,
    nameAr: s.categories.nameAr, nameEn: s.categories.nameEn, icon: s.categories.icon, isActive: s.categories.isActive,
    isRegulated: s.categories.isRegulated, requiresLicense: s.categories.requiresLicense, sortOrder: s.categories.sortOrder,
  }).from(s.categories).orderBy(asc(s.categories.path));
  treeCache = { at: Date.now(), all: rows as CatLite[] };
  return treeCache.all;
}
export function invalidateCatalog() {
  treeCache = null;
  aliasCache = null;
}

let aliasCache: { at: number; map: Map<string, unknown> } | null = null;
async function categoryAliases(): Promise<Map<string, unknown>> {
  if (aliasCache && Date.now() - aliasCache.at < 60_000) return aliasCache.map;
  const rows = await db().select({ id: s.categories.id, aliases: s.categories.aliases }).from(s.categories).where(sql`${s.categories.aliases} IS NOT NULL`);
  aliasCache = { at: Date.now(), map: new Map(rows.map((r) => [r.id, r.aliases])) };
  return aliasCache.map;
}

export function buildTree(all: CatLite[]) {
  const byParent = new Map<string | null, CatLite[]>();
  const active = new Set(all.filter((c) => c.isActive).map((c) => c.id));
  for (const c of all) {
    if (!c.isActive || (c.parentId !== null && !active.has(c.parentId))) continue;
    const k = c.parentId;
    if (!byParent.has(k)) byParent.set(k, []);
    byParent.get(k)!.push(c);
  }
  const mk = (c: CatLite, seen = new Set<string>()): unknown => {
    if (seen.has(c.id)) return { ...c, children: [] };
    const next = new Set(seen).add(c.id);
    return { ...c, children: (byParent.get(c.id) ?? []).map((child) => mk(child, next)) };
  };
  return (byParent.get(null) ?? []).map((c) => mk(c));
}

export function breadcrumb(all: CatLite[], id: string): CatLite[] {
  const map = new Map(all.map((c) => [c.id, c]));
  const out: CatLite[] = [];
  let cur = map.get(id);
  const seen = new Set<string>();
  while (cur && !seen.has(cur.id)) {
    seen.add(cur.id);
    out.unshift(cur);
    cur = cur.parentId ? map.get(cur.parentId) : undefined;
  }
  return out;
}

export const catalogRouter = router({
  /** Full 3-level tree for the mega menu (active only). */
  tree: publicProcedure.query(async () => buildTree(await allCategories())),

  /**
   * Rule-based classification of a free-text need (no AI): suggested categories with breadcrumbs,
   * request type (service/supply/rental), quantity, rental period and emirate. Used by the request
   * wizard and the matching preview; the AI suggestion, when enabled, is offered next to it.
   */
  classify: publicProcedure.input(z.object({ text: z.string().trim().min(3).max(1000) })).query(async ({ input }) => {
    const [all, aliases] = await Promise.all([allCategories(), categoryAliases()]);
    const r = classifyText(input.text, all.map((c) => ({ ...c, aliases: aliases.get(c.id) })));
    return { ...r, categories: r.categories.map((x) => ({ ...x, breadcrumb: breadcrumb(all, x.id).map((b) => ({ id: b.id, slug: b.slug, nameAr: b.nameAr, nameEn: b.nameEn, level: b.level })) })) };
  }),

  /** Flat list (for selects / admin). */
  flat: publicProcedure.query(async () => allCategories()),

  get: publicProcedure.input(z.object({ slugOrId: z.string().max(160) })).query(async ({ input }) => {
    const all = await allCategories();
    const cat = all.find((c) => c.id === input.slugOrId || c.slug === input.slugOrId);
    if (!cat || !cat.isActive || breadcrumb(all, cat.id).some((c) => !c.isActive)) return null;
    const full = (await db().select().from(s.categories).where(eq(s.categories.id, cat.id)))[0];
    const nestedChildren = (parentId: string): Array<CatLite & { children: Array<CatLite & { children: unknown[] }> }> =>
      all.filter((c) => c.parentId === parentId && c.isActive).map((child) => ({ ...child, children: nestedChildren(child.id) }));
    const children = nestedChildren(cat.id);
    const crumb = breadcrumb(all, cat.id);
    const fieldRows = await db().select().from(s.categoryFields).where(and(eq(s.categoryFields.categoryId, cat.id), eq(s.categoryFields.isActive, true))).orderBy(asc(s.categoryFields.sortOrder));
    // verified providers count specialized in this category subtree (real number; 0 = not shown as a promise)
    const subtreeIds = all.filter((c) => c.path === cat.path || c.path.startsWith(`${cat.path}/`)).map((c) => c.id);
    const [pcRows] = (await db().execute(sql`SELECT COUNT(DISTINCT p.id) as c FROM provider_profiles p JOIN provider_categories pc ON pc.providerProfileId = p.id WHERE pc.categoryId IN (${sql.join(subtreeIds.map((i) => sql`${i}`), sql`, `)}) AND p.verificationStatus='verified' AND p.status='active'`)) as unknown as [Array<{ c: number }>];
    const providerCount = pcRows[0]?.c;
    return { ...full, children, breadcrumb: crumb, fields: fieldRows, providerCount: Number(providerCount) };
  }),

  /** Search across Arabic and English names, slugs and synonyms. Public. */
  search: publicProcedure.input(z.object({ q: z.string().trim().min(2).max(80), limit: z.number().int().min(1).max(30).default(10) })).query(async ({ input }) => {
    const all = await allCategories();
    const q = input.q.toLowerCase();
    const aliasHit = new Set([...(await categoryAliases())].filter(([, a]) => JSON.stringify(a ?? "").toLowerCase().includes(q)).map(([id]) => id));
    const hits = all
      .filter((c) => c.isActive && breadcrumb(all, c.id).every((a) => a.isActive) && (c.nameAr.toLowerCase().includes(q) || c.nameEn.toLowerCase().includes(q) || c.slug.includes(q.replace(/\s+/g, "-")) || aliasHit.has(c.id)))
      .sort((a, b) => (a.level === b.level ? a.path.localeCompare(b.path) : b.level - a.level))
      .slice(0, input.limit);
    return hits.map((c) => ({ ...c, breadcrumb: breadcrumb(all, c.id) }));
  }),

  regions: publicProcedure.query(async () => {
    const rows = await db().select().from(s.regions).where(and(eq(s.regions.countryCode, "AE"), eq(s.regions.isActive, true))).orderBy(asc(s.regions.kind), asc(s.regions.sortOrder));
    return rows;
  }),

  countries: publicProcedure.query(async () => db().select({ code: s.countries.code, nameAr: s.countries.nameAr, nameEn: s.countries.nameEn, currency: s.countries.currency, isActive: s.countries.isActive }).from(s.countries).orderBy(asc(s.countries.code))),

  taxRules: publicProcedure.query(async () => db().select({ countryCode: s.taxRules.countryCode, nameAr: s.taxRules.nameAr, nameEn: s.taxRules.nameEn, rate: s.taxRules.rate, isInclusive: s.taxRules.isInclusive }).from(s.taxRules).where(eq(s.taxRules.isActive, true))),

  /** Public platform info: brand, enabled/disabled integrations (honest), real aggregate stats. */
  publicInfo: publicProcedure.query(async () => {
    const settings = await getSettings();
    const f = await flags();
    const one = async (q: ReturnType<typeof sql>) => {
      const [r] = (await db().execute(q)) as unknown as [Array<{ c: number | string }>];
      return Number(r[0]?.c ?? 0);
    };
    const [requests, providers, completed] = await Promise.all([
      one(sql`SELECT COUNT(*) as c FROM service_requests WHERE status IN ('published','closed','awarded','in_progress','completed')`),
      one(sql`SELECT COUNT(*) as c FROM provider_profiles WHERE verificationStatus='verified' AND status='active'`),
      one(sql`SELECT COUNT(*) as c FROM projects WHERE status='completed'`),
    ]);
    return {
      brand: settings.brand,
      platform: { defaultCurrency: settings.platform.defaultCurrency ?? "AED", defaultLocale: settings.platform.defaultLocale ?? "ar" },
      announcement:
        settings.announcement?.enabled &&
        (!settings.announcement.expiresAt || new Date(settings.announcement.expiresAt).getTime() > Date.now())
          ? settings.announcement
          : null,
      integrations: {
        paymentsOnline: Boolean(f.get(FLAGS.paymentsOnline)),
        aiAssistant: Boolean(f.get(FLAGS.aiAssistant)),
        emailNotifications: Boolean(f.get(FLAGS.emailProvider)),
        pushNotifications: Boolean(f.get(FLAGS.pushProvider)),
        smsWhatsApp: Boolean(f.get(FLAGS.smsWhatsapp)),
        twoFactor: Boolean(f.get(FLAGS.identity2fa)),
        phoneLogin: Boolean(f.get(FLAGS.phoneLogin)),
      },
      stats: { requests, verifiedProviders: providers, completedDeals: completed },
    };
  }),
});

export const cmsRouter = router({
  pages: publicProcedure.input(pageInput.pick({ q: true }).partial().optional()).query(async () => {
    const rows = await db().select({ slug: s.cmsPages.slug, kind: s.cmsPages.kind, titleAr: s.cmsPages.titleAr, titleEn: s.cmsPages.titleEn, sortOrder: s.cmsPages.sortOrder, needsLegalReview: s.cmsPages.needsLegalReview }).from(s.cmsPages).where(eq(s.cmsPages.isPublished, true)).orderBy(asc(s.cmsPages.sortOrder));
    return rows;
  }),
  page: publicProcedure.input(z.object({ slug: z.string().max(120) })).query(async ({ input }) => {
    const rows = await db().select().from(s.cmsPages).where(and(eq(s.cmsPages.slug, input.slug), eq(s.cmsPages.isPublished, true)));
    return rows[0] ?? null;
  }),
  faq: publicProcedure.query(async () => db().select().from(s.faqEntries).where(eq(s.faqEntries.isPublished, true)).orderBy(asc(s.faqEntries.sortOrder))),
  /** Real, non-fake provider reviews shown on the landing page: only published reviews with a verified completed project. */
  recentReviews: publicProcedure.query(async () => {
    const rows = await db()
      .select({ rating: s.reviews.rating, comment: s.reviews.comment, createdAt: s.reviews.createdAt, targetType: s.reviews.targetType })
      .from(s.reviews)
      .innerJoin(s.projects, eq(s.projects.id, s.reviews.projectId))
      .where(and(eq(s.reviews.status, "published"), eq(s.projects.status, "completed")))
      .orderBy(sql`${s.reviews.createdAt} DESC`).limit(6);
    return rows;
  }),
});

export const meRouterFactory = null;

// Optional-actor helper used by other routers (kept here to avoid cycles)
export const optionalActor = optionalActorProcedure;
export { likeTerm, inArray };
