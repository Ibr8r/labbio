import { describe, expect, it } from "vitest";
import { candidatesFrom, confidentPick } from "./intake";
import type { CatLite } from "./catalog";

const cat = (id: string, level: number, parentId: string | null, path: string): CatLite => ({ id, parentId, level, path, slug: id, nameAr: id, nameEn: id, icon: null, isActive: true, isRegulated: false, requiresLicense: false, sortOrder: 0, canonicalId: null });
const all = [cat("mep", 1, null, "3"), cat("hvac", 2, "mep", "3.2"), cat("chiller", 3, "hvac", "3.2.1")];
const facts = (ids: Array<[string, number]>) => ({ title: "", description: "", requestType: "service", categories: ids.map(([id, score]) => ({ id, score, matched: [] })), emirateCode: null, city: null, quantities: [], budget: null, timing: null, duration: null }) as never;

describe("request category suggestions", () => {
  it("never suggest a main category, which cannot carry a request", () => {
    const c = candidatesFrom(facts([["mep", 9], ["chiller", 4], ["hvac", 2]]), all);
    expect(c.map((x) => x.id)).toEqual(["chiller", "hvac"]);
    expect(confidentPick(c)).toBe("chiller");
  });
  it("a main category alone gives no suggestion", () => {
    expect(candidatesFrom(facts([["mep", 9]]), all)).toEqual([]);
  });
});
