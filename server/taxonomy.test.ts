import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

type Node = { level: number; path: string; slug: string; nameAr: string; nameEn: string; icon?: string; group?: string; subs?: Node[]; services?: Node[]; requiresLicense: boolean; licence: { ar: string; en: string } | null };
const data = JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, "../seed/taxonomy-v2.json"), "utf8")) as { counts: Record<string, number>; groups: Array<{ key: string; nameAr: string; nameEn: string; sections: string[] }>; tree: Node[] };
const all: Node[] = [];
const walk = (n: Node) => { all.push(n); (n.subs ?? []).forEach(walk); (n.services ?? []).forEach(walk); };
data.tree.forEach(walk);

describe("taxonomy v2 (the owner's detailed taxonomy)", () => {
  it("has exactly the counts of the source file", () => {
    expect(data.counts).toEqual({ sections: 44, subcategories: 256, specialties: 1104 });
    expect(all.length).toBe(1404);
    expect(all.filter((n) => n.level === 3).length).toBe(1104);
  });
  it("every node has an approved Arabic and English name, unique path and slug", () => {
    for (const n of all) {
      expect(n.nameAr.trim(), n.path).not.toBe("");
      expect(n.nameEn.trim(), n.path).not.toBe("");
      expect(/[\u0600-\u06FF]/.test(n.nameEn), `${n.path} English has Arabic: ${n.nameEn}`).toBe(false);
      expect(/[\u0600-\u06FF]/.test(n.nameAr), `${n.path} Arabic name: ${n.nameAr}`).toBe(true);
    }
    expect(new Set(all.map((n) => n.path)).size).toBe(all.length);
    expect(new Set(all.map((n) => n.slug)).size).toBe(all.length);
  });
  it("12 display groups cover every section once, each section has an icon", () => {
    expect(data.groups.length).toBe(12);
    const inGroups = data.groups.flatMap((g) => g.sections);
    expect(inGroups.sort()).toEqual(data.tree.map((t) => t.path).sort());
    for (const t of data.tree) expect(t.icon, t.path).toBeTruthy();
  });
  it("licensed specialties say which licence, in both languages", () => {
    for (const n of all.filter((x) => x.requiresLicense)) { expect(n.licence?.ar, n.path).toBeTruthy(); expect(n.licence?.en, n.path).toBeTruthy(); }
  });
});

import { flatTaxonomy, loadOldToNew, planMigration } from "./services/taxonomy";
import { FIELD_TEMPLATES } from "./services/categoryFields";

describe("first catalog → detailed taxonomy mapping", () => {
  const oldTree = JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, "../seed/catalog.json"), "utf8")) as Array<{ path: string; slug: string; level: number; nameAr: string; nameEn: string; subs?: any[]; services?: any[] }>;
  const oldRows: any[] = [];
  const walkOld = (n: any, parentId: string | null) => { const id = `id-${n.path}`; oldRows.push({ id, parentId, level: n.level, path: n.path, slug: n.slug, nameAr: n.nameAr, nameEn: n.nameEn, canonicalId: null, aliases: null }); [...(n.subs ?? []), ...(n.services ?? [])].forEach((c) => walkOld(c, id)); };
  oldTree.forEach((n) => walkOld(n, null));
  const map = loadOldToNew();
  const nodes = new Map(flatTaxonomy().map((n) => [n.path, n]));

  it("every old category has a decision and every target exists", () => {
    for (const r of oldRows) expect(map.has(r.path), r.path).toBe(true);
    for (const [, t] of map) if (t) expect(nodes.has(t), String(t)).toBe(true);
  });
  it("one old category keeps its id per new node, of the same level; the rest merge or are archived", () => {
    const plan = planMigration(oldRows, map, nodes);
    const reusedTargets = [...plan.reuse.keys()];
    expect(new Set(reusedTargets).size).toBe(reusedTargets.length);
    for (const [p, id] of plan.reuse) expect(oldRows.find((r) => r.id === id)!.level).toBe(nodes.get(p)!.level);
    const by = (m: string) => plan.rows.filter((r) => r.method === m).length;
    expect(by("reused") + by("merged") + by("archived")).toBe(oldRows.length);
    expect(by("archived")).toBe([...map.values()].filter((t) => t === null).length);
    // a category added later by staff (not in the first catalog) is archived, never guessed
    const extra = planMigration([...oldRows, { id: "x", parentId: null, level: 3, path: "01.01.99", slug: "x", nameAr: "س", nameEn: "X", canonicalId: null, aliases: null }], map, nodes);
    expect(extra.rows.find((r) => r.old.id === "x")!.method).toBe("archived");
  });
  it("field families point at taxonomy nodes", () => {
    for (const t of FIELD_TEMPLATES) for (const p of t.paths) expect(nodes.has(p), `${t.family} ${p}`).toBe(true);
  });
});
