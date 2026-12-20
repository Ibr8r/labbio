/**
 * Catalog links: one service listed under more than one parent.
 *
 * A "link" row (categories.canonicalId set) keeps its place in the browse tree, but everything that
 * matters — requests, provider specialties, supplier products, matching and search results — uses the
 * canonical service. This avoids splitting providers and requests between two copies of the same service
 * without deleting any category.
 */
import { and, eq, inArray, sql } from "drizzle-orm";
import * as s from "../../drizzle/schema";
import { audit, type DbOrTx } from "./core";
import { normalizeSearch } from "../../shared/search";
export { normalizeSearch };

/** Map category ids to their canonical service (ids without a link are returned unchanged, order and duplicates removed). */
export async function canonicalIds(tx: DbOrTx, ids: string[]): Promise<string[]> {
  const uniq = [...new Set(ids.filter(Boolean))];
  if (!uniq.length) return [];
  const rows = await tx.select({ id: s.categories.id, canonicalId: s.categories.canonicalId }).from(s.categories).where(inArray(s.categories.id, uniq));
  const map = new Map(rows.map((r) => [r.id, r.canonicalId ?? r.id]));
  return [...new Set(uniq.map((id) => map.get(id) ?? id))];
}

export async function canonicalId(tx: DbOrTx, id: string): Promise<string> {
  return (await canonicalIds(tx, [id]))[0] ?? id;
}

/** Normalised name used to detect duplicates: Arabic letter variants, diacritics, punctuation and case are ignored. */
export function catalogNameKey(name: string): string {
  return normalizeSearch(name).replace(/\s+/g, " ").trim();
}

/**
 * Reviewed duplicates. Same scope -> the second entry becomes a link to the canonical service.
 * Different scope -> both stay, with names that make the difference clear.
 */
export const CATALOG_LINKS: Array<{ link: string; canonical: string; note: string }> = [
  { link: "glass-facades-2", canonical: "glass-facades", note: "Glass facades listed under Facades and under Aluminium & Glass" },
  { link: "building-management-2", canonical: "building-management", note: "Building management under Property management and Facilities management" },
  { link: "owners-association-management-2", canonical: "owners-association-management", note: "Owners association management under Property management and Facilities management" },
  { link: "event-photography-2", canonical: "event-photography", note: "Event photography under Photography and Private event services" },
  { link: "epoxy-floor-coating", canonical: "epoxy-flooring", note: "Epoxy floor coating (Painting) is the same work as Epoxy flooring (Flooring)" },
  { link: "bulk-rfq-excel-line-item-breakdown-2", canonical: "bulk-rfq-excel-line-item-breakdown", note: "Bulk RFQ repeated as its own only child" },
  { link: "unlisted-service-2", canonical: "unlisted-service", note: "Unlisted service repeated as its own only child" },
];

export const CATALOG_RENAMES: Array<{ slug: string; from: [string, string]; to: [string, string] }> = [
  { slug: "routine-maintenance", from: ["صيانة دورية", "Routine Maintenance"], to: ["صيانة دورية للمصاعد والسلالم المتحركة", "Elevator & Escalator Routine Maintenance"] },
  { slug: "feasibility-studies", from: ["دراسات جدوى", "Feasibility Studies"], to: ["دراسات جدوى اقتصادية وتسويقية", "Economic & Market Feasibility Studies"] },
];

/**
 * Apply the reviewed links and renames. Idempotent and non-destructive: nothing is deleted; requests,
 * specialties and products on a link move to the canonical service; names change only if still the original.
 */
export async function applyCatalogLinks(tx: DbOrTx, actorUserId: number | null = null) {
  const slugs = [...new Set(CATALOG_LINKS.flatMap((l) => [l.link, l.canonical]).concat(CATALOG_RENAMES.map((r) => r.slug)))];
  const rows = await tx.select().from(s.categories).where(inArray(s.categories.slug, slugs));
  const bySlug = new Map(rows.map((r) => [r.slug, r]));
  let linked = 0, renamed = 0;
  for (const l of CATALOG_LINKS) {
    const from = bySlug.get(l.link), into = bySlug.get(l.canonical);
    if (!from || !into || from.id === into.id || into.canonicalId) continue;
    if (from.canonicalId === into.id) continue;
    await tx.update(s.serviceRequests).set({ categoryId: into.id }).where(eq(s.serviceRequests.categoryId, from.id));
    await tx.update(s.supplierProducts).set({ categoryId: into.id }).where(eq(s.supplierProducts.categoryId, from.id));
    await tx.execute(sql`UPDATE provider_categories pc LEFT JOIN provider_categories t ON t.providerProfileId = pc.providerProfileId AND t.categoryId = ${into.id} SET pc.categoryId = ${into.id} WHERE pc.categoryId = ${from.id} AND t.id IS NULL`);
    // what is left on the link is a duplicate of a specialty the provider already has on the canonical service:
    // fill the canonical row's empty details from it, keep the whole row in the audit log, then remove it
    const dups = await tx.select().from(s.providerCategories).where(eq(s.providerCategories.categoryId, from.id));
    for (const dup of dups) {
      const keep = (await tx.select().from(s.providerCategories).where(and(eq(s.providerCategories.providerProfileId, dup.providerProfileId), eq(s.providerCategories.categoryId, into.id))).limit(1))[0];
      if (keep) {
        await tx.update(s.providerCategories).set({
          isPrimary: keep.isPrimary || dup.isPrimary,
          offerTypes: keep.offerTypes ?? dup.offerTypes, saleMode: keep.saleMode ?? dup.saleMode, minOrderValue: keep.minOrderValue ?? dup.minOrderValue,
          capacityQty: keep.capacityQty ?? dup.capacityQty, capacityUnit: keep.capacityUnit ?? dup.capacityUnit, keywords: keep.keywords ?? dup.keywords,
        }).where(eq(s.providerCategories.id, keep.id));
      }
      await audit(tx, { actorUserId, actorRole: actorUserId ? "admin" : "system", action: "catalog.link_specialty_merged", entityType: "provider_category", entityId: dup.id, reason: `Duplicate of ${keep?.id ?? "canonical specialty"} after linking ${l.link} to ${l.canonical}`, before: dup as never, after: { mergedInto: keep?.id ?? null } });
    }
    await tx.execute(sql`DELETE FROM provider_categories WHERE categoryId = ${from.id}`);
    await tx.update(s.categories).set({ canonicalId: into.id }).where(eq(s.categories.id, from.id));
    await audit(tx, { actorUserId, actorRole: actorUserId ? "admin" : "system", action: "catalog.link", entityType: "category", entityId: from.id, reason: l.note, after: { canonicalId: into.id } });
    linked++;
  }
  for (const r of CATALOG_RENAMES) {
    const c = bySlug.get(r.slug);
    if (!c || c.nameAr !== r.from[0] || c.nameEn !== r.from[1]) continue;
    await tx.update(s.categories).set({ nameAr: r.to[0], nameEn: r.to[1] }).where(eq(s.categories.id, c.id));
    await audit(tx, { actorUserId, actorRole: actorUserId ? "admin" : "system", action: "catalog.rename", entityType: "category", entityId: c.id, before: { nameAr: c.nameAr, nameEn: c.nameEn }, after: { nameAr: r.to[0], nameEn: r.to[1] } });
    renamed++;
  }
  return { linked, renamed };
}
