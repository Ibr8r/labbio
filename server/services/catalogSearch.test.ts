import { describe, expect, it } from "vitest";
import { normalizeSearch } from "../../shared/search";
import { catalogNameKey } from "./catalogLinks";
import { rankCategories } from "./catalog";

const cat = (id: string, parentId: string | null, level: number, path: string, nameAr: string, nameEn: string, extra: Record<string, unknown> = {}) =>
  ({ id, parentId, level, path, slug: id, nameAr, nameEn, icon: null, isActive: true, isRegulated: false, requiresLicense: false, sortOrder: 0, canonicalId: null, ...extra });

const ALL = [
  cat("fac", null, 1, "01", "الواجهات والعزل", "Facades and insulation"),
  cat("alu", null, 1, "02", "الألمنيوم والزجاج", "Aluminium and glass"),
  cat("gf", "alu", 2, "02.01", "واجهات زجاجية", "Glass facades"),
  cat("gf2", "fac", 2, "01.01", "واجهات زجاجية", "Glass facades", { canonicalId: "gf" }),
  cat("ac", null, 1, "03", "التكييف", "Air conditioning"),
  cat("acm", "ac", 2, "03.01", "صيانة المكيفات", "AC maintenance"),
  cat("paint", null, 1, "04", "الدهانات", "Painting"),
  cat("epoxy", "paint", 2, "04.01", "أرضيات إيبوكسي", "Epoxy flooring"),
  cat("off", null, 1, "05", "قسم موقوف", "Disabled section", { isActive: false }),
  cat("offkid", "off", 2, "05.01", "صيانة مكيفات قديمة", "Old AC maintenance"),
];
const ids = (q: string) => rankCategories(ALL as never, new Map([["acm", ["تكييف", "air con"]]]), q).map((r) => r.cat.id);

describe("catalog search normalisation", () => {
  it("ignores hamza forms, taa marbuta, alif maqsura, diacritics, tatweel, case and punctuation", () => {
    expect(normalizeSearch("إيبوكسي")).toBe(normalizeSearch("ايبوكسى"));
    expect(normalizeSearch("صِيَانَة")).toBe(normalizeSearch("صيانه"));
    expect(normalizeSearch("مـكـيـفـات")).toBe("مكيفات");
    expect(normalizeSearch("Glass-Facades!")).toBe("glass facades");
    expect(catalogNameKey("واجهات  زجاجيّة")).toBe(catalogNameKey("واجهات زجاجية"));
  });
});

describe("catalog search ranking", () => {
  it("finds Arabic with letter variants and English case-insensitively", () => {
    expect(ids("ايبوكسى")).toEqual(["epoxy"]);
    expect(ids("EPOXY")).toEqual(["epoxy"]);
  });
  it("returns a service listed in two places once, with the other place in alsoIn", () => {
    const r = rankCategories(ALL as never, new Map(), "واجهات زجاجية");
    expect(r.map((x) => x.cat.id)).toEqual(["gf"]);
    expect(r[0].alsoIn).toEqual(["gf2"]);
  });
  it("uses synonyms and tolerates small typos", () => {
    expect(ids("air con")).toContain("acm");
    expect(ids("facdes")).toContain("gf"); // one letter missing
    expect(ids("مكيفت")).toContain("acm"); // one letter missing in Arabic
  });
  it("ranks exact and name matches above path-only matches and hides inactive sections", () => {
    const r = ids("التكييف");
    expect(r[0]).toBe("ac");
    expect(r).toContain("acm"); // matched through its path
    expect(ids("old ac")).not.toContain("offkid");
  });
});
