import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import * as s from "../../drizzle/schema";
import { router, publicProcedure } from "../_core/trpc";
import { db, flags, getSettings, optionalActorProcedure, pageInput, likeTerm } from "./core";
import { FLAGS } from "../domain/constants";
import { classifyText } from "../domain/classify";
import { normalizeSearch } from "./catalogLinks";
import { fieldsForCategory } from "./categoryFields";
import { placeSection, resolveService, resolveServiceOrOld, subtreeOf } from "./servicePages";
import { publicProvidersFor } from "./providerPages";
import { findPlace } from "../../shared/places";

type Cat = typeof s.categories.$inferSelect;
export type CatLite = { id: string; parentId: string | null; level: number; path: string; slug: string; nameAr: string; nameEn: string; icon: string | null; isActive: boolean; isRegulated: boolean; requiresLicense: boolean; sortOrder: number; canonicalId: string | null; groupId?: string | null };

let treeCache: { at: number; all: CatLite[] } | null = null;
export async function allCategories(): Promise<CatLite[]> {
  if (treeCache && Date.now() - treeCache.at < 60_000) return treeCache.all;
  const rows = await db().select({
    id: s.categories.id, parentId: s.categories.parentId, level: s.categories.level, path: s.categories.path, slug: s.categories.slug,
    nameAr: s.categories.nameAr, nameEn: s.categories.nameEn, icon: s.categories.icon, isActive: s.categories.isActive,
    isRegulated: s.categories.isRegulated, requiresLicense: s.categories.requiresLicense, sortOrder: s.categories.sortOrder, canonicalId: s.categories.canonicalId,
    groupId: s.categories.groupId,
  }).from(s.categories).orderBy(asc(s.categories.path));
  treeCache = { at: Date.now(), all: rows as CatLite[] };
  return treeCache.all;
}
export function invalidateCatalog() {
  treeCache = null;
  groupCache = null;
  aliasCache = null;
}

let aliasCache: { at: number; map: Map<string, unknown> } | null = null;
export async function categoryAliases(): Promise<Map<string, unknown>> {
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

let groupCache: { at: number; rows: Array<typeof s.categoryGroups.$inferSelect> } | null = null;
export async function categoryGroups() {
  if (groupCache && Date.now() - groupCache.at < 60_000) return groupCache.rows;
  const rows = await db().select().from(s.categoryGroups).orderBy(asc(s.categoryGroups.sortOrder));
  groupCache = { at: Date.now(), rows };
  return rows;
}
export function invalidateGroups() { groupCache = null; }

export const catalogRouter = router({
  /**
   * The display groups (12) with their active sections, for choosing a category step by step:
   * group → section → subcategory → specialty. Names in both languages; the page shows the person's language.
   */
  groups: publicProcedure.query(async () => {
    const [groups, all] = await Promise.all([categoryGroups(), allCategories()]);
    const sections = all.filter((c) => c.level === 1 && c.isActive && !c.canonicalId);
    const childCount = new Map<string, number>();
    for (const c of all) if (c.parentId && c.isActive) childCount.set(c.parentId, (childCount.get(c.parentId) ?? 0) + 1);
    const out = groups.filter((g) => g.isActive).map((g) => ({
      id: g.id, key: g.key, nameAr: g.nameAr, nameEn: g.nameEn, icon: g.icon,
      sections: sections.filter((c) => c.groupId === g.id).sort((a, b) => a.sortOrder - b.sortOrder).map((c) => ({ id: c.id, slug: c.slug, nameAr: c.nameAr, nameEn: c.nameEn, icon: c.icon, isRegulated: c.isRegulated, subCount: childCount.get(c.id) ?? 0 })),
    })).filter((g) => g.sections.length);
    // sections staff added without a group still show, under "Other"
    const loose = sections.filter((c) => !c.groupId || !groups.some((g) => g.id === c.groupId && g.isActive));
    if (loose.length) out.push({ id: "other", key: "other", nameAr: "أقسام أخرى", nameEn: "Other sections", icon: "Shapes", sections: loose.map((c) => ({ id: c.id, slug: c.slug, nameAr: c.nameAr, nameEn: c.nameEn, icon: c.icon, isRegulated: c.isRegulated, subCount: childCount.get(c.id) ?? 0 })) });
    return out;
  }),

  /** Active children of a category (subcategories of a section, specialties of a subcategory), for step-by-step choosing. */
  children: publicProcedure.input(z.object({ parentId: z.string().max(26) })).query(async ({ input }) => {
    const all = await allCategories();
    const kids = all.filter((c) => c.parentId === input.parentId && c.isActive);
    const childCount = new Map<string, number>();
    for (const c of all) if (c.parentId && c.isActive) childCount.set(c.parentId, (childCount.get(c.parentId) ?? 0) + 1);
    return kids.sort((a, b) => a.sortOrder - b.sortOrder).map((c) => ({ ...c, childCount: childCount.get(c.id) ?? 0, breadcrumb: breadcrumb(all, c.id).map((b) => ({ id: b.id, nameAr: b.nameAr, nameEn: b.nameEn })) }));
  }),

  /**
   * «Didn't find it?»: the person describes the need; the platform suggests existing categories (rules, and AI when
   * it is switched on) and keeps the description for staff, who add a specialty when the catalog really lacks one.
   */
  suggest: optionalActorProcedure.input(z.object({ text: z.string().trim().min(5).max(1000), locale: z.enum(["ar", "en"]).default("ar") })).mutation(async ({ ctx, input }) => {
    const { understand } = await import("./intake");
    const { rateLimit } = await import("./core");
    const { clientIp } = await import("./auth/phoneOtp");
    rateLimit(`cat-suggest:${ctx.actor?.user.id ?? clientIp(ctx.req) ?? "?"}`, 20, 600_000);
    const r = await understand({ text: input.text, locale: input.locale });
    const top = r.candidates?.[0] ?? null;
    const { newId } = await import("./core");
    await db().insert(s.categorySuggestions).values({
      id: newId(), userId: ctx.actor?.user.id ?? null, text: input.text, suggestedCategoryId: r.categoryId ?? top?.id ?? null,
      source: r.source === "ai" ? "ai" : "rules", status: "pending",
    });
    return { source: r.source, categoryId: r.categoryId ?? null, candidates: (r.candidates ?? []).slice(0, 5) };
  }),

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
    // a link resolves to its canonical service, so the same service is never suggested twice
    const byId = new Map(all.map((c) => [c.id, c]));
    const seen = new Set<string>();
    const cats = r.categories.map((x) => { const k = byId.get(x.id)?.canonicalId; const c = k ? byId.get(k) : undefined; return c ? { ...x, id: c.id, slug: c.slug, nameAr: c.nameAr, nameEn: c.nameEn, level: c.level } : x; }).filter((x) => !seen.has(x.id) && seen.add(x.id));
    return { ...r, categories: cats.map((x) => ({ ...x, breadcrumb: breadcrumb(all, x.id).map((b) => ({ id: b.id, slug: b.slug, nameAr: b.nameAr, nameEn: b.nameEn, level: b.level })) })) };
  }),

  /** Flat list (for selects / admin). */
  flat: publicProcedure.query(async () => allCategories()),

  get: publicProcedure.input(z.object({ slugOrId: z.string().max(160), emirate: z.string().max(40).optional() })).query(async ({ input }) => {
    const all = await allCategories();
    // a link (same service listed under another parent) shows its canonical service
    // an old address (first catalog slug) opens the category it was carried into
    const cat = await resolveServiceOrOld(all, input.slugOrId);
    if (!cat) return null;
    // an emirate address that is not one of the seven is not a page
    const place = input.emirate ? findPlace(input.emirate) : null;
    if (input.emirate && !place) return null;
    const full = (await db().select().from(s.categories).where(eq(s.categories.id, cat.id)))[0];
    const nestedChildren = (parentId: string): Array<CatLite & { children: Array<CatLite & { children: unknown[] }> }> =>
      all.filter((c) => c.parentId === parentId && c.isActive).map((child) => ({ ...child, children: nestedChildren(child.id) }));
    const children = nestedChildren(cat.id);
    const crumb = breadcrumb(all, cat.id);
    const fieldRows = await fieldsForCategory(db(), cat.id);
    // verified providers specialized in this category and the ones under it (real numbers; 0 = not shown as a promise)
    const sec = await placeSection(all, cat, place);
    // providers who published a page, for this service (and emirate)
    const publicProviders = await publicProvidersFor(subtreeOf(all, cat).map((c) => c.id), place?.code ?? null);
    return { ...full, children, breadcrumb: crumb, fields: fieldRows, providerCount: sec.providerCount, emirates: sec.emirates, place: sec.place, nearby: sec.nearby, publicProviders };
  }),

  /**
   * Search across Arabic and English names, synonyms and the category path. Public.
   * Arabic letter variants and diacritics are ignored, small typos are tolerated, results are ranked by
   * relevance, and a service listed under two parents appears once (with the other place in alsoIn).
   */
  search: publicProcedure.input(z.object({ q: z.string().trim().min(2).max(80), limit: z.number().int().min(1).max(30).default(10), offset: z.number().int().min(0).max(600).default(0) })).query(async ({ input }) => {
    const [all, aliases] = await Promise.all([allCategories(), categoryAliases()]);
    const ranked = rankCategories(all, aliases, input.q);
    return ranked.slice(input.offset, input.offset + input.limit).map(({ cat, score, alsoIn }) => ({ ...cat, score, breadcrumb: breadcrumb(all, cat.id), alsoIn: alsoIn.map((id) => breadcrumb(all, id)) }));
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
    const ro = await (await import("./readOnly")).readOnlyState();
    return {
      readOnly: ro.enabled ? { messageAr: ro.messageAr, messageEn: ro.messageEn, since: ro.since } : null,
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
  /** Real, non-fake provider reviews shown on the landing page: only published reviews with a verified completed project.
   *  N1: reviews of the service only, never a provider's review of a buyer. */
  recentReviews: publicProcedure.query(async () => {
    const rows = await db()
      .select({ rating: s.reviews.rating, comment: s.reviews.comment, createdAt: s.reviews.createdAt, targetType: s.reviews.targetType })
      .from(s.reviews)
      .innerJoin(s.projects, eq(s.projects.id, s.reviews.projectId))
      .where(and(eq(s.reviews.status, "published"), eq(s.reviews.targetType, "provider"), eq(s.projects.status, "completed")))
      .orderBy(sql`${s.reviews.createdAt} DESC`).limit(6);
    return rows;
  }),
});

export const meRouterFactory = null;

// Optional-actor helper used by other routers (kept here to avoid cycles)
export const optionalActor = optionalActorProcedure;
export { likeTerm, inArray };

/** Edit distance with an early exit (enough for typo tolerance on short words). */
function editDistance(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let best = i;
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      best = Math.min(best, cur[j]);
    }
    if (best > max) return max + 1;
    prev = cur;
  }
  return prev[b.length];
}

const tolerance = (w: string) => (w.length >= 7 ? 2 : w.length >= 4 ? 1 : 0);
const stripAl = (w: string) => (w.length > 4 && w.startsWith("ال") ? w.slice(2) : w);

/** Rank active categories for a query; links fold into their canonical service. Exported for tests. */
export function rankCategories(all: CatLite[], aliases: Map<string, unknown>, query: string) {
  const q = normalizeSearch(query);
  const tokens = q.split(" ").filter(Boolean).map(stripAl);
  if (!tokens.length) return [];
  const byId = new Map(all.map((c) => [c.id, c]));
  const activeChain = (c: CatLite) => breadcrumb(all, c.id).every((a) => a.isActive);
  const scored = new Map<string, { cat: CatLite; score: number; alsoIn: string[] }>();
  for (const c of all) {
    if (!c.isActive || !activeChain(c)) continue;
    const names = normalizeSearch(`${c.nameAr} ${c.nameEn}`);
    const nameWords = names.split(" ").map(stripAl);
    const aliasText = normalizeSearch(JSON.stringify(aliases.get(c.id) ?? ""));
    const pathText = breadcrumb(all, c.id).slice(0, -1).map((p) => normalizeSearch(`${p.nameAr} ${p.nameEn}`)).join(" ");
    const has = (hay: string) => tokens.every((tk) => hay.includes(tk));
    let score = 0;
    if (normalizeSearch(c.nameAr) === q || normalizeSearch(c.nameEn) === q) score = 100;
    else if (nameWords.some((w) => w.startsWith(tokens[0])) && has(names)) score = 80;
    else if (has(names)) score = 65;
    else if (has(`${names} ${aliasText}`)) score = 50;
    else if (has(`${names} ${aliasText} ${pathText}`)) score = 30;
    else if (tokens.every((tk) => tolerance(tk) > 0 && nameWords.some((w) => editDistance(tk, w, tolerance(tk)) <= tolerance(tk) || (w.length > tk.length && editDistance(tk, w.slice(0, tk.length), tolerance(tk)) <= tolerance(tk))))) score = 20;
    if (!score) continue;
    score += c.level === 3 ? 4 : c.level === 2 ? 2 : 0;
    const target = c.canonicalId ? byId.get(c.canonicalId) : c;
    if (!target || !target.isActive) continue;
    const prev = scored.get(target.id);
    const alsoIn = c.canonicalId ? [c.id] : [];
    if (!prev) scored.set(target.id, { cat: target, score, alsoIn });
    else { prev.score = Math.max(prev.score, score); prev.alsoIn.push(...alsoIn); }
  }
  // links of a matched service are "also listed under" places even when only the canonical matched
  for (const c of all) if (c.canonicalId && c.isActive && scored.has(c.canonicalId)) { const e = scored.get(c.canonicalId)!; if (!e.alsoIn.includes(c.id)) e.alsoIn.push(c.id); }
  return [...scored.values()].sort((a, b) => b.score - a.score || b.cat.level - a.cat.level || a.cat.path.localeCompare(b.cat.path));
}
