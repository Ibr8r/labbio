import { describe, expect, it } from "vitest";
import { CHOOSABLE_REQUEST_TYPES, isChoosableRequestType, requestTypeAllowed } from "../../shared/requestTypes";
import { REQUEST_TYPES } from "../domain/constants";
import { neededOfferType } from "../domain/matching";
import { intakeFacts } from "../domain/intake";
import { questionsFor } from "./intake";

const cats = [
  { id: "hvac", parentId: null, level: 1, path: "03", nameAr: "التكييف والتبريد", nameEn: "Air conditioning", isActive: true },
  { id: "acm", parentId: "hvac", level: 2, path: "03.02", nameAr: "صيانة وتنظيف", nameEn: "Maintenance and cleaning", isActive: true },
  { id: "clean", parentId: null, level: 1, path: "06", nameAr: "التنظيف", nameEn: "Cleaning", isActive: true },
  { id: "b2b", parentId: null, level: 1, path: "15", nameAr: "التوريد", nameEn: "Supply", isActive: true },
];
const NOW = new Date("2026-12-20T08:00:00Z");

describe("request types", () => {
  it("offers only the four types with their own behaviour, all stored by the database", () => {
    expect([...CHOOSABLE_REQUEST_TYPES]).toEqual(["service", "recurring", "supply", "rental"]);
    for (const t of CHOOSABLE_REQUEST_TYPES) expect(REQUEST_TYPES).toContain(t);
    for (const t of CHOOSABLE_REQUEST_TYPES) expect(neededOfferType(t)).not.toBeNull();
  });
  it("a new request cannot take an older label; an existing one may keep it", () => {
    expect(requestTypeAllowed("rfp")).toBe(false);
    expect(requestTypeAllowed("rfp", "rfp")).toBe(true);
    expect(requestTypeAllowed("tender", "rfp")).toBe(false);
    expect(requestTypeAllowed("recurring", "rfp")).toBe(true);
    expect(isChoosableRequestType("multiphase")).toBe(false);
  });
  it("the smart request recognises a service asked for over time as recurring", () => {
    for (const text of ["صيانة دورية للمكيفات في المكتب بدبي", "عقد صيانة سنوي لـ 12 مكيف في أبوظبي", "تنظيف المكتب شهرياً في دبي", "Monthly AC maintenance for our office in Dubai", "AMC for 20 split units in Sharjah"]) {
      expect(intakeFacts(text, cats, undefined, NOW).requestType, text).toBe("recurring");
    }
  });
  it("one-off work, purchases and rentals stay what they are", () => {
    expect(intakeFacts("صيانة مكيف واحد لا يبرد في دبي", cats, undefined, NOW).requestType).toBe("service");
    expect(intakeFacts("شراء 20 مكيف سبليت للمكتب", cats, undefined, NOW).requestType).toBe("supply");
    expect(intakeFacts("ايجار مولد كهرباء شهرياً في دبي", cats, undefined, NOW).requestType).toBe("rental");
  });
  it("asks a recurring request how often and for how long, without blocking publishing", () => {
    const f = intakeFacts("صيانة دورية للمكيفات في المكتب بدبي", cats, undefined, NOW);
    const q = questionsFor({ ...f, urgent: false }, { path: "03.02" }, []);
    const keys = q.map((x) => x.key);
    expect(keys).toContain("frequency");
    expect(keys).toContain("term");
    expect(q.filter((x) => x.key === "frequency" || x.key === "term").every((x) => !x.required)).toBe(true);
  });
});
