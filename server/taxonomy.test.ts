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
