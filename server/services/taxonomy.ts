/**
 * The detailed taxonomy (seed/taxonomy-v2.json: 12 display groups, 44 sections, 256 subcategories, 1,104 specialties).
 *
 * applyTaxonomyV2 carries a database from the first catalog to this taxonomy, safely and only once:
 * - an old category whose equivalent is a node of the same level keeps its id and takes the new name and place
 *   ("reused"), so every request, contract, specialty and link that uses it keeps working;
 * - other old categories with an equivalent are archived and what can move is moved to the equivalent ("merged"):
 *   provider/merchant specialties, saved alerts, packages, products, campaigns, templates and requests still open;
 *   finished requests, offers and contracts keep the category they were made under (history is never rewritten);
 * - old categories with no safe equivalent are archived and kept ("archived");
 * - every old category gets one row in category_migration_map. Nothing is deleted.
 * After that it only adds what is missing (new groups or nodes), so staff edits are never overwritten.
 */
import fs from "node:fs";
import path from "node:path";
import { eq, inArray, sql } from "drizzle-orm";
import * as s from "../../drizzle/schema";
import { newId } from "../domain/ids";
import type { DbOrTx } from "./core";

export type TaxNode = {
  level: number; path: string; slug: string; nameAr: string; nameEn: string; icon?: string | null; group?: string;
  requiresLicense: boolean; isRegulated: boolean; licence: { ar: string; en: string } | null;
  synonyms: { ar: string[]; en: string[] }; subs?: TaxNode[]; services?: TaxNode[];
};
export type TaxGroup = { key: string; nameAr: string; nameEn: string; icon: string; sortOrder: number; sections: string[] };
export type Taxonomy = { version: number; counts: Record<string, number>; groups: TaxGroup[]; tree: TaxNode[] };

function seedFile(rel: string): string {
  const candidates = [path.resolve(process.cwd(), rel), path.resolve(import.meta.dirname, "../..", rel), path.resolve(import.meta.dirname, "..", rel), path.resolve(import.meta.dirname, rel)];
  const f = candidates.find((c) => fs.existsSync(c));
  if (!f) throw new Error(`${rel} not found`);
  return f;
}

let cached: Taxonomy | null = null;
export function loadTaxonomy(): Taxonomy {
  cached ??= JSON.parse(fs.readFileSync(seedFile("seed/taxonomy-v2.json"), "utf8")) as Taxonomy;
  return cached;
}

/** Every node with its parent path, parents before children. */
export function flatTaxonomy(t: Taxonomy = loadTaxonomy()) {
  const out: Array<TaxNode & { parentPath: string | null; sortOrder: number }> = [];
  const walk = (n: TaxNode, parentPath: string | null) => {
    out.push({ ...n, parentPath, sortOrder: Number(n.path.split(".").pop()) });
    for (const c of [...(n.subs ?? []), ...(n.services ?? [])]) walk(c, n.path);
  };
  t.tree.forEach((n) => walk(n, null));
  return out;
}

/** Old catalog path → new taxonomy path (null = no safe equivalent), from seed/taxonomy/old-to-new.txt. */
export function loadOldToNew(text = fs.readFileSync(seedFile("seed/taxonomy/old-to-new.txt"), "utf8")): Map<string, string | null> {
  const map = new Map<string, string | null>();
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    if (line.startsWith("S ")) { const [, o, n] = line.split(/\s+/); map.set(o, n); continue; }
    const [head, targets] = line.split(" | ");
    const [oldSub, newSub] = head.trim().split(/\s+/);
    map.set(oldSub, newSub);
    targets.split(";").map((x) => x.trim()).forEach((tg, i) => map.set(`${oldSub}.${String(i + 1).padStart(2, "0")}`, tg === "-" ? null : tg));
  }
  return map;
}

type OldRow = { id: string; parentId: string | null; level: number; path: string; slug: string; nameAr: string; nameEn: string; canonicalId: string | null; aliases: unknown };
export type Plan = {
  reuse: Map<string, string>; // new path -> old id
  rows: Array<{ old: OldRow; target: string | null; method: "reused" | "merged" | "archived"; reason: string }>;
};

/** Decide, for each old category, what happens to it (pure: tested without a database). */
export function planMigration(oldRows: OldRow[], oldToNew: Map<string, string | null>, nodes: Map<string, { level: number }>): Plan {
  const byId = new Map(oldRows.map((r) => [r.id, r]));
  const targetOf = (r: OldRow): { target: string | null; reason: string } => {
    if (r.canonicalId && byId.has(r.canonicalId)) {
      const c = byId.get(r.canonicalId)!;
      const t = oldToNew.get(c.path) ?? null;
      return { target: t && nodes.has(t) ? t : null, reason: "a link to another category" };
    }
    if (!oldToNew.has(r.path)) return { target: null, reason: "not in the first catalog (added later)" };
    const t = oldToNew.get(r.path) ?? null;
    if (!t) return { target: null, reason: "no safe equivalent in the detailed taxonomy" };
    if (!nodes.has(t)) return { target: null, reason: `target ${t} is not in the taxonomy` };
    return { target: t, reason: "equivalent" };
  };
  const planned = oldRows.map((old) => ({ old, ...targetOf(old) }));
  // one old row per target keeps its id: same level first, then the original (non-link) row in tree order
  const reuse = new Map<string, string>();
  const sorted = [...planned].filter((p) => p.target && !p.old.canonicalId).sort((a, b) => a.old.path.localeCompare(b.old.path));
  for (const p of sorted) if (nodes.get(p.target!)!.level === p.old.level && !reuse.has(p.target!)) reuse.set(p.target!, p.old.id);
  const reusedIds = new Set(reuse.values());
  return {
    reuse,
    rows: planned.map((p) => ({
      old: p.old, target: p.target,
      method: reusedIds.has(p.old.id) ? "reused" : p.target ? "merged" : "archived",
      reason: reusedIds.has(p.old.id) ? "same category in the detailed taxonomy" : p.target ? `merged: ${p.reason}` : p.reason,
    })),
  };
}

const OPEN_REQUEST_STATUSES = ["draft", "pending_approval", "published"];

function stringList(v: unknown): string[] {
  const x = typeof v === "string" ? (() => { try { return JSON.parse(v); } catch { return []; } })() : v;
  return Array.isArray(x) ? x.filter((i): i is string => typeof i === "string") : [];
}

export type ApplyResult = { firstRun: boolean; inserted: number; reused: number; merged: number; archived: number; groups: number; moved: Record<string, number> };

/** Carry the database to the detailed taxonomy (first run) and add anything missing (later runs). Idempotent. */
export async function applyTaxonomyV2(db: DbOrTx & { transaction: (fn: (tx: any) => Promise<unknown>) => Promise<unknown> }): Promise<ApplyResult> {
  const tax = loadTaxonomy();
  const flat = flatTaxonomy(tax);
  const nodes = new Map(flat.map((n) => [n.path, n]));
  const result: ApplyResult = { firstRun: false, inserted: 0, reused: 0, merged: 0, archived: 0, groups: 0, moved: {} };

  await db.transaction(async (tx: DbOrTx) => {
    // groups: add the missing ones (staff may rename or reorder them later)
    const haveGroups = await tx.select({ id: s.categoryGroups.id, key: s.categoryGroups.key }).from(s.categoryGroups);
    const groupId = new Map(haveGroups.map((g) => [g.key, g.id]));
    for (const g of tax.groups) {
      if (groupId.has(g.key)) continue;
      const id = newId();
      await tx.insert(s.categoryGroups).values({ id, key: g.key, nameAr: g.nameAr, nameEn: g.nameEn, icon: g.icon, sortOrder: g.sortOrder });
      groupId.set(g.key, id);
      result.groups++;
    }
    const sectionGroup = new Map(tax.groups.flatMap((g) => g.sections.map((p) => [p, g.key] as const)));

    const all = await tx.select({
      id: s.categories.id, parentId: s.categories.parentId, level: s.categories.level, path: s.categories.path, slug: s.categories.slug,
      nameAr: s.categories.nameAr, nameEn: s.categories.nameEn, canonicalId: s.categories.canonicalId, aliases: s.categories.aliases,
      taxonomyVersion: s.categories.taxonomyVersion,
    }).from(s.categories);
    const v2Slugs = new Set(all.filter((c) => c.taxonomyVersion >= 2).map((c) => c.slug));
    const mapped = await tx.select({ oldCategoryId: s.categoryMigrationMap.oldCategoryId }).from(s.categoryMigrationMap);
    const alreadyMapped = new Set(mapped.map((m) => m.oldCategoryId));
    const oldRows = all.filter((c) => c.taxonomyVersion < 2 && !alreadyMapped.has(c.id));
    const plan = planMigration(oldRows, loadOldToNew(), nodes);
    result.firstRun = oldRows.length > 0 || v2Slugs.size === 0;
    const now = new Date();

    if (oldRows.length) {
      // free the paths and slugs the taxonomy uses (old links keep working through category_migration_map.oldSlug)
      const ids = oldRows.map((r) => r.id);
      for (let i = 0; i < ids.length; i += 500) {
        await tx.execute(sql`UPDATE categories SET path = CONCAT('old.', id), slug = CONCAT('old-', LOWER(id)) WHERE id IN (${sql.join(ids.slice(i, i + 500).map((x) => sql`${x}`), sql`, `)})`);
      }
    }

    // old names become search words of the node they were carried into
    const oldNames = new Map<string, string[]>();
    for (const p of plan.rows) if (p.target) oldNames.set(p.target, [...(oldNames.get(p.target) ?? []), p.old.nameAr, p.old.nameEn]);

    // nodes: reuse, insert missing; never touch a node that exists already (staff may have edited it)
    const idByPath = new Map<string, string>();
    for (const c of all) if (c.taxonomyVersion >= 2) idByPath.set(c.path, c.id);
    const existingBySlug = new Map(all.filter((c) => c.taxonomyVersion >= 2).map((c) => [c.slug, c.id]));
    for (const n of flat) {
      if (existingBySlug.has(n.slug)) { idByPath.set(n.path, existingBySlug.get(n.slug)!); continue; }
      const parentId = n.parentPath ? idByPath.get(n.parentPath) ?? null : null;
      const words = [...new Set([...n.synonyms.ar, ...n.synonyms.en, ...(oldNames.get(n.path) ?? [])].filter((w) => w && w !== n.nameAr && w !== n.nameEn))];
      const vals = {
        parentId, level: n.level, path: n.path, slug: n.slug, nameAr: n.nameAr, nameEn: n.nameEn, descriptionAr: null, descriptionEn: null,
        icon: n.level === 1 ? n.icon ?? null : null, aliases: words.length ? words : null, canonicalId: null, sortOrder: n.sortOrder, isActive: true,
        requiresLicense: n.requiresLicense, isRegulated: n.isRegulated,
        regulatedReason: n.isRegulated ? "Regulated category — contracting disabled until market/licensing review" : null,
        licenceAr: n.licence?.ar ?? null, licenceEn: n.licence?.en ?? null, archivedAt: null, archivedReason: null, taxonomyVersion: 2,
        groupId: n.level === 1 ? groupId.get(sectionGroup.get(n.path) ?? "") ?? null : null,
      };
      const reuseId = plan.reuse.get(n.path);
      if (reuseId) {
        await tx.update(s.categories).set(vals).where(eq(s.categories.id, reuseId));
        idByPath.set(n.path, reuseId);
        result.reused++;
      } else {
        const id = newId();
        await tx.insert(s.categories).values({ id, ...vals });
        idByPath.set(n.path, id);
        result.inserted++;
      }
    }

    // merged and archived old categories
    const moved: Record<string, number> = { providerSpecialties: 0, alerts: 0, packages: 0, products: 0, campaigns: 0, templates: 0, openRequests: 0 };
    const merges = new Map<string, string>(); // old id -> new id
    for (const p of plan.rows) {
      if (p.method === "reused") continue;
      const newCategoryId = p.target ? idByPath.get(p.target) ?? null : null;
      await tx.update(s.categories).set({ isActive: false, archivedAt: now, archivedReason: p.reason.slice(0, 300) }).where(eq(s.categories.id, p.old.id));
      if (p.method === "merged" && newCategoryId) merges.set(p.old.id, newCategoryId);
      if (p.method === "merged") result.merged++; else result.archived++;
    }
    const rowMoves = new Map<string, Record<string, number>>();
    const count = (oldId: string, key: string, n: number) => {
      if (!n) return;
      const m = rowMoves.get(oldId) ?? {};
      m[key] = (m[key] ?? 0) + n;
      rowMoves.set(oldId, m);
      moved[key] += n;
    };
    const affected = (r: unknown) => Number((Array.isArray(r) ? (r[0] as { affectedRows?: number }) : (r as { affectedRows?: number }))?.affectedRows ?? 0);
    for (const [oldId, newCatId] of merges) {
      // a profile that already has the new specialty keeps both rows (UPDATE IGNORE skips the duplicate)
      count(oldId, "providerSpecialties", affected(await tx.execute(sql`UPDATE IGNORE provider_categories SET categoryId = ${newCatId} WHERE categoryId = ${oldId}`)));
      count(oldId, "packages", affected(await tx.execute(sql`UPDATE service_packages SET categoryId = ${newCatId} WHERE categoryId = ${oldId}`)));
      count(oldId, "products", affected(await tx.execute(sql`UPDATE supplier_products SET categoryId = ${newCatId} WHERE categoryId = ${oldId}`)));
      count(oldId, "campaigns", affected(await tx.execute(sql`UPDATE neighbourhood_campaigns SET categoryId = ${newCatId} WHERE categoryId = ${oldId}`)));
      count(oldId, "openRequests", affected(await tx.execute(sql`UPDATE service_requests SET categoryId = ${newCatId} WHERE categoryId = ${oldId} AND status IN (${sql.join(OPEN_REQUEST_STATUSES.map((x) => sql`${x}`), sql`, `)})`)));
    }
    if (merges.size) {
      const alerts = await tx.select({ id: s.opportunityAlerts.id, categoryIds: s.opportunityAlerts.categoryIds }).from(s.opportunityAlerts);
      for (const a of alerts) {
        const list = stringList(a.categoryIds);
        const hit = list.filter((id) => merges.has(id));
        if (!hit.length) continue;
        await tx.update(s.opportunityAlerts).set({ categoryIds: [...new Set(list.map((id) => merges.get(id) ?? id))] }).where(eq(s.opportunityAlerts.id, a.id));
        hit.forEach((id) => count(id, "alerts", 1));
      }
      const templates = await tx.select({ id: s.requestTemplates.id, payload: s.requestTemplates.payload }).from(s.requestTemplates);
      for (const t of templates) {
        const p = (typeof t.payload === "string" ? JSON.parse(t.payload) : t.payload) as Record<string, unknown> | null;
        const cid = p && typeof p.categoryId === "string" ? p.categoryId : null;
        if (!cid || !merges.has(cid)) continue;
        await tx.update(s.requestTemplates).set({ payload: { ...p, categoryId: merges.get(cid) } }).where(eq(s.requestTemplates.id, t.id));
        count(cid, "templates", 1);
      }
    }

    // the record of what happened to each old category
    for (const p of plan.rows) {
      const newCategoryId = p.method === "reused" ? p.old.id : p.target ? idByPath.get(p.target) ?? null : null;
      await tx.insert(s.categoryMigrationMap).values({
        id: newId(), oldCategoryId: p.old.id, oldPath: p.old.path, oldSlug: p.old.slug, oldLevel: p.old.level,
        oldNameAr: p.old.nameAr.slice(0, 200), oldNameEn: p.old.nameEn.slice(0, 200), newCategoryId, method: p.method, moved: rowMoves.get(p.old.id) ?? null,
      });
    }
    result.moved = moved;
  });
  return result;
}

/** Where an old category link should go now (old slug → the category it was carried into), or null. */
export async function resolveOldCategorySlug(tx: DbOrTx, slug: string): Promise<{ id: string; slug: string } | null> {
  const [m] = await tx.select({ newCategoryId: s.categoryMigrationMap.newCategoryId }).from(s.categoryMigrationMap).where(eq(s.categoryMigrationMap.oldSlug, slug)).limit(1);
  if (!m?.newCategoryId) return null;
  const [c] = await tx.select({ id: s.categories.id, slug: s.categories.slug }).from(s.categories).where(inArray(s.categories.id, [m.newCategoryId])).limit(1);
  return c ?? null;
}

/** Category ids for slugs, old ones included: a slug of the first catalog resolves to the category it was carried into. */
export async function categoryIdsBySlug(tx: DbOrTx, slugs: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (!slugs.length) return out;
  const live = await tx.select({ id: s.categories.id, slug: s.categories.slug }).from(s.categories).where(inArray(s.categories.slug, slugs));
  live.forEach((r) => out.set(r.slug, r.id));
  const missing = slugs.filter((x) => !out.has(x));
  if (missing.length) {
    const old = await tx.select({ oldSlug: s.categoryMigrationMap.oldSlug, newCategoryId: s.categoryMigrationMap.newCategoryId }).from(s.categoryMigrationMap).where(inArray(s.categoryMigrationMap.oldSlug, missing));
    old.forEach((r) => { if (r.newCategoryId) out.set(r.oldSlug, r.newCategoryId); });
  }
  // a database created on the detailed taxonomy has no migration rows: the shipped old-to-new list answers instead
  const still = slugs.filter((x) => !out.has(x));
  if (still.length) {
    const first = flatTaxonomy({ tree: JSON.parse(fs.readFileSync(seedFile("seed/catalog.json"), "utf8")) } as Taxonomy);
    const map = loadOldToNew();
    const target = new Map(first.filter((n) => still.includes(n.slug)).map((n) => [n.slug, map.get(n.path) ?? null]));
    const paths = [...new Set([...target.values()].filter((p): p is string => !!p))];
    const rows = paths.length ? await tx.select({ id: s.categories.id, path: s.categories.path }).from(s.categories).where(inArray(s.categories.path, paths)) : [];
    for (const [slug, p] of target) { const hit = rows.find((r) => r.path === p); if (hit) out.set(slug, hit.id); }
  }
  return out;
}
