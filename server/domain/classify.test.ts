import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { classifyText, type ClassifiableCategory } from "./classify";

// the full taxonomy as shipped (seed/taxonomy-v2.json), ids = paths
const tax = JSON.parse(readFileSync(new URL("../../seed/taxonomy-v2.json", import.meta.url), "utf8"));
const cats: ClassifiableCategory[] = [];
const walk = (n: any, parent: string | null) => {
  cats.push({ id: n.path, parentId: parent, level: n.level, path: n.path, nameAr: n.nameAr, nameEn: n.nameEn, aliases: [...(n.synonyms?.ar ?? []), ...(n.synonyms?.en ?? [])], isActive: true });
  for (const k of ["subs", "services"]) for (const c of n[k] ?? []) walk(c, n.path);
};
for (const t of tax.tree) walk(t, null);
const top = (text: string) => classifyText(text, cats).categories[0]?.id;

describe("classify against the full taxonomy", () => {
  it("carpet washing is a cleaning service, not a laundry appliance or water tanks", () => {
    expect(top("غسيل سجاد في ابوظبي")).toBe("17.03.02");
  });
  it("split AC repair beats car AC (a broad search word does not cover the whole name)", () => {
    expect(top("صيانة مكيف سبليت")).toBe("02.01.02");
  });
  it("a garden request reaches the gardens section", () => {
    expect(top("تنسيق حديقة وزراعة")?.startsWith("33")).toBe(true);
  });
  it("still finds the direct cases", () => {
    expect(top("تنظيف خزان مياه")).toBe("17.04.01");
    expect(top("تنظيف شقة بعد الانتقال")).toBe("17.01.03");
    expect(top("تصليح غسالة")).toBe("02.08.02");
  });
});
