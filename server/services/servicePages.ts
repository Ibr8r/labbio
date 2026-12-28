/**
 * Public service pages per emirate (/categories/<service>/<emirate>): real figures only, read from
 * the existing tables (no new data). A page with no verified provider serving that emirate stays open
 * to visitors but is not offered to search engines (thin page), and nothing is indexed unless
 * SEO_INDEX=yes (the demo and development never are).
 */
import { sql } from "drizzle-orm";
import { db } from "./core";
import { allCategories, breadcrumb, type CatLite } from "./catalog";
import { EMIRATE_PLACES, findPlace, servicePagePath, type EmiratePlace } from "../../shared/places";

/** Request states that count as "posted" (drafts, approvals waiting and cancelled ones do not). */
const POSTED = ["published", "closed", "awarded", "partially_awarded", "no_award", "in_progress", "completed", "expired", "disputed"] as const;

export function indexingOn(): boolean {
  return (process.env.SEO_INDEX ?? "").toLowerCase() === "yes";
}

/** The category and every active category under it (paths look like 01.03.01). */
export function subtreeOf(all: CatLite[], cat: Pick<CatLite, "path">): CatLite[] {
  return all.filter((c) => c.isActive && (c.path === cat.path || c.path.startsWith(`${cat.path}.`)));
}

const inList = (ids: string[]) => sql.join(ids.map((i) => sql`${i}`), sql`, `);

/** Verified, active providers per emirate for these categories, plus the total (each provider once). */
export async function providersByEmirate(ids: string[]): Promise<{ total: number; byEmirate: Record<string, number> }> {
  if (!ids.length) return { total: 0, byEmirate: {} };
  const [rows] = (await db().execute(sql`SELECT sa.emirateCode AS e, COUNT(DISTINCT p.id) AS c FROM provider_profiles p JOIN provider_categories pc ON pc.providerProfileId = p.id JOIN service_areas sa ON sa.providerProfileId = p.id WHERE pc.categoryId IN (${inList(ids)}) AND p.verificationStatus='verified' AND p.status='active' GROUP BY sa.emirateCode`)) as unknown as [Array<{ e: string; c: number | string }>];
  const [tot] = (await db().execute(sql`SELECT COUNT(DISTINCT p.id) AS c FROM provider_profiles p JOIN provider_categories pc ON pc.providerProfileId = p.id WHERE pc.categoryId IN (${inList(ids)}) AND p.verificationStatus='verified' AND p.status='active'`)) as unknown as [Array<{ c: number | string }>];
  const byEmirate: Record<string, number> = {};
  for (const r of rows) byEmirate[r.e] = Number(r.c);
  return { total: Number(tot[0]?.c ?? 0), byEmirate };
}

/** How many requests were posted in these categories in one emirate (a count only; nothing about them). */
export async function postedRequests(ids: string[], emirateCode: string): Promise<number> {
  if (!ids.length) return 0;
  const [rows] = (await db().execute(sql`SELECT COUNT(*) AS c FROM service_requests WHERE categoryId IN (${inList(ids)}) AND emirateCode = ${emirateCode} AND status IN (${inList([...POSTED])})`)) as unknown as [Array<{ c: number | string }>];
  return Number(rows[0]?.c ?? 0);
}

export type PlaceInfo = { code: string; slug: string; ar: string; en: string; providerCount: number; requestCount: number };

/** The emirate part of a service page: figures for this emirate, the other emirates and nearby services. */
export async function placeSection(all: CatLite[], cat: CatLite, place: EmiratePlace | null) {
  const ids = subtreeOf(all, cat).map((c) => c.id);
  const providers = await providersByEmirate(ids);
  const emirates = EMIRATE_PLACES.map((p) => ({ code: p.code, slug: p.slug, ar: p.ar, en: p.en, providerCount: providers.byEmirate[p.code] ?? 0 }));
  if (!place) return { providerCount: providers.total, emirates, place: null as PlaceInfo | null, nearby: [] as Array<Pick<CatLite, "id" | "slug" | "nameAr" | "nameEn" | "icon">> };
  const requestCount = await postedRequests(ids, place.code);
  // services next to this one (same parent), so a visitor can move sideways in the same emirate
  const nearby = all.filter((c) => c.isActive && !c.canonicalId && c.parentId === cat.parentId && c.id !== cat.id).slice(0, 8).map((c) => ({ id: c.id, slug: c.slug, nameAr: c.nameAr, nameEn: c.nameEn, icon: c.icon }));
  return { providerCount: providers.total, emirates, place: { code: place.code, slug: place.slug, ar: place.ar, en: place.en, providerCount: providers.byEmirate[place.code] ?? 0, requestCount }, nearby };
}

/** Resolve a public service address to its active category (a link resolves to its canonical service). */
export function resolveService(all: CatLite[], slugOrId: string): CatLite | null {
  const hit = all.find((c) => c.id === slugOrId || c.slug === slugOrId);
  const cat = hit?.canonicalId ? all.find((c) => c.id === hit.canonicalId) : hit;
  if (!cat || !cat.isActive || breadcrumb(all, cat.id).some((c) => !c.isActive)) return null;
  return cat;
}

/** Like resolveService; an address of the first catalog (old slug) opens the category it was carried into. */
export async function resolveServiceOrOld(all: CatLite[], slugOrId: string): Promise<CatLite | null> {
  const cat = resolveService(all, slugOrId);
  if (cat || all.some((c) => c.id === slugOrId || c.slug === slugOrId)) return cat;
  const { categoryIdsBySlug } = await import("./taxonomy");
  const { db } = await import("./core");
  const to = (await categoryIdsBySlug(db(), [slugOrId])).get(slugOrId);
  return to ? resolveService(all, to) : null;
}

/* ------------------------------------------------------------------ head tags */

export type PageHead = { title: string; description: string; canonical: string; index: boolean; jsonLd?: Array<Record<string, unknown>> };

/**
 * Structured data (schema.org JSON-LD) so search engines understand what a public page is. Built only from what the
 * page itself shows; nothing is added that a visitor cannot see.
 */
export function siteJsonLd(base: string): Array<Record<string, unknown>> {
  return [
    { "@context": "https://schema.org", "@type": "Organization", "@id": `${base}/#org`, name: "LabiBid", url: `${base}/`, logo: `${base}/labibid-logo-full.png`, areaServed: { "@type": "Country", name: "United Arab Emirates" } },
    { "@context": "https://schema.org", "@type": "WebSite", "@id": `${base}/#site`, name: "LabiBid", url: `${base}/`, inLanguage: ["ar", "en"], publisher: { "@id": `${base}/#org` } },
  ];
}

export function breadcrumbJsonLd(items: Array<{ name: string; url: string }>): Record<string, unknown> {
  return { "@context": "https://schema.org", "@type": "BreadcrumbList", itemListElement: items.map((it, i) => ({ "@type": "ListItem", position: i + 1, name: it.name, item: it.url })) };
}

const SITE_AR = "لبيبد";

/** Title, description and indexing for a public service page, or null when the address is not one. */
export async function serviceHead(pathname: string, base: string): Promise<PageHead | null> {
  const m = /^\/categories\/([^/?#]+)(?:\/([^/?#]+))?\/?$/.exec(pathname);
  if (!m) return null;
  const slug = decodeURIComponent(m[1]);
  const placeKey = m[2] ? decodeURIComponent(m[2]) : null;
  const place = placeKey ? findPlace(placeKey) : null;
  if (placeKey && !place) return null;
  const all = await allCategories();
  const cat = await resolveServiceOrOld(all, slug);
  if (!cat) return null;
  const sec = await placeSection(all, cat, place);
  const canonical = `${base}${servicePagePath(cat.slug, place?.slug)}`;
  const crumbs = [{ name: "LabiBid", url: `${base}/` }, { name: "الخدمات", url: `${base}/categories` },
    ...breadcrumb(all, cat.id).map((c) => ({ name: c.nameAr, url: `${base}${servicePagePath(c.slug)}` }))];
  if (place && sec.place) crumbs.push({ name: place.ar, url: canonical });
  const service = (description: string) => ({
    "@context": "https://schema.org", "@type": "Service", name: place ? `${cat.nameAr} في ${place.ar}` : cat.nameAr,
    alternateName: place ? `${cat.nameEn} in ${place.en}` : cat.nameEn, serviceType: cat.nameEn, description, url: canonical,
    areaServed: place ? { "@type": "AdministrativeArea", name: place.en, alternateName: place.ar } : { "@type": "Country", name: "United Arab Emirates" },
    provider: { "@id": `${base}/#org` },
  });
  if (place && sec.place) {
    const n = sec.place.providerCount;
    const title = `${cat.nameAr} في ${place.ar} — اطلب عروض أسعار | ${cat.nameEn} in ${place.en} | ${SITE_AR}`;
    const providersAr = n > 0 ? `${n} مزود موثّق يخدم ${place.ar}. ` : "";
    const description = `اطلب ${cat.nameAr} في ${place.ar} مجاناً واستلم عروض أسعار من مزودين موثّقين وقارن بينها. ${providersAr}Request ${cat.nameEn} in ${place.en} and compare quotes from verified providers.`;
    return { title, description, canonical, index: indexingOn() && n > 0, jsonLd: [service(description), breadcrumbJsonLd(crumbs)] };
  }
  const title = `${cat.nameAr} في الإمارات — اطلب عروض أسعار | ${cat.nameEn} in the UAE | ${SITE_AR}`;
  const description = `اطلب ${cat.nameAr} في الإمارات واستلم عروض أسعار من مزودين موثّقين وقارن بينها. Request ${cat.nameEn} in the UAE and compare quotes from verified providers.`;
  return { title, description, canonical, index: indexingOn(), jsonLd: [service(description), breadcrumbJsonLd(crumbs)] };
}

const esc = (v: string) => v.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** Put the page's own title, description, canonical address and robots rule into the HTML shell. */
export function applyHead(html: string, head: PageHead | null): string {
  let out = html;
  if (head) {
    out = out
      .replace(/<title>[\s\S]*?<\/title>/, `<title>${esc(head.title)}</title>`)
      .replace(/<meta name="description" content="[^"]*"\s*\/?>/, `<meta name="description" content="${esc(head.description)}" />`)
      .replace(/<meta property="og:title" content="[^"]*"\s*\/?>/, `<meta property="og:title" content="${esc(head.title)}" />`)
      .replace(/<meta property="og:description" content="[^"]*"\s*\/?>/, `<meta property="og:description" content="${esc(head.description)}" />`)
      .replace("</head>", `<link rel="canonical" href="${esc(head.canonical)}" />\n</head>`);
  }
  if (head?.jsonLd?.length) out = applyJsonLd(out, head.jsonLd);
  const index = head ? head.index : indexingOn();
  if (!index) out = out.replace("</head>", `<meta name="robots" content="noindex" />\n</head>`);
  return out;
}

export const SHARE_IMAGE = "/og-labibid.jpg";

/**
 * Link previews (WhatsApp, X, LinkedIn…) need absolute addresses: the shared image and the page's own address.
 * The page's title and description are already in og:title / og:description (applyHead).
 */
export function applySocial(html: string, base: string, path: string): string {
  const img = `${base}${SHARE_IMAGE}`;
  const url = `${base}${path === "/" ? "/" : path}`;
  const tags = [
    `<meta property="og:url" content="${esc(url)}" />`,
    `<meta property="og:image" content="${esc(img)}" />`,
    `<meta property="og:image:secure_url" content="${esc(img)}" />`,
    `<meta property="og:image:type" content="image/jpeg" />`,
    `<meta property="og:image:width" content="1200" />`,
    `<meta property="og:image:height" content="630" />`,
    `<meta property="og:image:alt" content="لبيبد — اطلب ما تحتاجه، ودع المحترفين يتنافسون لخدمتك | Tell us what you need. Let professionals compete for your business." />`,
    `<meta name="twitter:image" content="${esc(img)}" />`,
  ].join("\n");
  return html.replace("</head>", `${tags}\n</head>`);
}

/** Adds JSON-LD blocks to the page; "<" is escaped so a name can never close the script tag. */
export function applyJsonLd(html: string, items: Array<Record<string, unknown>>): string {
  const tags = items.map((x) => `<script type="application/ld+json">${JSON.stringify(x).replace(/</g, "\\u003c")}</script>`).join("\n");
  return html.replace("</head>", `${tags}\n</head>`);
}

/** Service × emirate addresses worth listing for search engines: at least one verified provider serves there. */
export async function sitemapServicePaths(): Promise<string[]> {
  const all = await allCategories();
  const [rows] = (await db().execute(sql`SELECT DISTINCT pc.categoryId AS id, sa.emirateCode AS e FROM provider_profiles p JOIN provider_categories pc ON pc.providerProfileId = p.id JOIN service_areas sa ON sa.providerProfileId = p.id WHERE p.verificationStatus='verified' AND p.status='active'`)) as unknown as [Array<{ id: string; e: string }>];
  const out = new Set<string>();
  for (const r of rows) {
    const place = findPlace(r.e);
    if (!place) continue;
    // the service and every category above it gains a page for that emirate
    for (const c of breadcrumb(all, r.id)) {
      if (!c.isActive || c.canonicalId) continue;
      out.add(servicePagePath(c.slug));
      out.add(servicePagePath(c.slug, place.slug));
    }
  }
  return [...out].sort();
}
