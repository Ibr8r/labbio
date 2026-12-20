import { describe, expect, it } from "vitest";
import { evaluateProvider, neededOfferType, normalizeUnit, rankProviders, type MatchProvider, type MatchRequest } from "./matching";
import { classifyText, type ClassifiableCategory } from "./classify";

const base: MatchProvider = { userId: 1, verificationStatus: "verified", status: "active", categoryIds: ["scaf"], emirates: ["AUH"], rating: null, reviewCount: 0, completedCount: 0, responseMinutes: null };
const spec = (p: Partial<NonNullable<MatchProvider["specialties"]>[number]> = {}) => ({ categoryId: "scaf", isPrimary: false, offerTypes: null, minOrderValue: null, capacityQty: null, capacityUnit: null, keywords: [], ...p });
const req: MatchRequest = { categoryId: "scaf", categoryAncestors: ["constr", "scaf"], emirateCode: "AUH", executionMode: "onsite" };

describe("specialty-aware matching", () => {
  it("maps request types to the offer they need", () => {
    expect(neededOfferType("rental")).toBe("rental");
    expect(neededOfferType("supply")).toBe("sale");
    expect(neededOfferType("service")).toBe("service");
    expect(neededOfferType("rfq")).toBeNull();
  });

  it("keeps old rows (no attributes) eligible for every request type", () => {
    expect(evaluateProvider({ ...req, requestType: "rental" }, { ...base, specialties: [spec()] }).eligible).toBe(true);
    expect(evaluateProvider({ ...req, requestType: "rental" }, base).eligible).toBe(true);
  });

  it("excludes a specialty that does not offer the requested type", () => {
    const seller = { ...base, specialties: [spec({ offerTypes: ["sale"] })] };
    expect(evaluateProvider({ ...req, requestType: "rental" }, seller)).toMatchObject({ eligible: false, reasons: ["offer_type_not_offered"] });
    expect(evaluateProvider({ ...req, requestType: "supply" }, seller).reasons).toContain("offers_sale");
    expect(evaluateProvider({ ...req, requestType: "rfq" }, seller).eligible).toBe(true);
  });

  it("respects the minimum order against the stated budget", () => {
    const p = { ...base, specialties: [spec({ minOrderValue: 10000 })] };
    expect(evaluateProvider({ ...req, budget: 5000 }, p)).toMatchObject({ eligible: false, reasons: ["below_minimum_order"] });
    expect(evaluateProvider({ ...req, budget: 20000 }, p).eligible).toBe(true);
    expect(evaluateProvider({ ...req, budget: null }, p).eligible).toBe(true);
  });

  it("ranks main activity, keywords and capacity", () => {
    const text = "سقالات كويك لوك 5000 م3 أبوظبي";
    const r = { ...req, text, quantities: [{ qty: 5000, unit: "م³" }] };
    const plain = { ...base, userId: 1, specialties: [spec()] };
    const strong = { ...base, userId: 2, specialties: [spec({ isPrimary: true, keywords: ["كويك لوك"], capacityQty: 8000, capacityUnit: "m3" })] };
    const small = { ...base, userId: 3, specialties: [spec({ capacityQty: 1000, capacityUnit: "متر مكعب" })] };
    const ranked = rankProviders(r, [plain, strong, small]);
    expect(ranked.map((x) => x.userId)).toEqual([2, 1, 3]);
    expect(ranked[0].reasons).toEqual(expect.arrayContaining(["primary_activity", "keyword_match", "capacity_covers_quantity"]));
    expect(ranked[2].reasons).toContain("capacity_below_quantity");
  });

  it("lets the admin relax verification", () => {
    const pending = { ...base, verificationStatus: "pending" };
    expect(evaluateProvider(req, pending).eligible).toBe(false);
    expect(evaluateProvider({ ...req, rules: { requireVerified: false } }, pending).eligible).toBe(true);
  });

  it("normalises units across languages", () => {
    expect(normalizeUnit("م³")).toBe("m3");
    expect(normalizeUnit("متر مكعب")).toBe("m3");
    expect(normalizeUnit("CBM")).toBe("m3");
    expect(normalizeUnit("قطعة")).toBe("pcs");
    expect(normalizeUnit("م")).toBe("m");
    expect(normalizeUnit("م²")).toBe("m2");
  });
});

const cats: ClassifiableCategory[] = [
  { id: "c", parentId: null, level: 1, path: "01", nameAr: "المقاولات والبناء", nameEn: "Construction", isActive: true },
  { id: "s", parentId: "c", level: 2, path: "01.03", nameAr: "السقالات والشدات", nameEn: "Scaffolding and Formwork", isActive: true },
  { id: "sr", parentId: "s", level: 3, path: "01.03.01", nameAr: "تأجير سقالات", nameEn: "Scaffolding Rental", isActive: true },
  { id: "hv", parentId: null, level: 2, path: "03.03", nameAr: "التكييف والتبريد", nameEn: "HVAC and Refrigeration", isActive: true },
  { id: "hvm", parentId: "hv", level: 3, path: "03.03.01", nameAr: "صيانة وتنظيف", nameEn: "Maintenance and Cleaning", isActive: true },
  { id: "off", parentId: null, level: 3, path: "09.09.09", nameAr: "سقالات قديمة", nameEn: "Old scaffolds", isActive: false },
];

describe("rule-based request classification", () => {
  it("reads the scaffolding example", () => {
    const r = classifyText("أحتاج 5000 متر مكعب سقالات في أبوظبي لمدة 3 أشهر", cats);
    expect(r.categories[0].id).toBe("sr");
    expect(r.requestType).toBe("rental");
    expect(r.quantity).toEqual({ qty: 5000, unit: "m3" });
    expect(r.duration).toEqual({ value: 3, unit: "month" });
    expect(r.emirateCode).toBe("AUH");
    expect(r.categories.map((c) => c.id)).not.toContain("off");
  });

  it("understands English, synonyms and Arabic-Indic digits", () => {
    const r = classifyText("need AC maintenance in Dubai", cats);
    expect(r.categories[0].id).toBe("hvm");
    expect(r.emirateCode).toBe("DXB");
    expect(classifyText("توريد ٢٠٠ طن اسمنت", cats)).toMatchObject({ requestType: "supply", quantity: { qty: 200, unit: "t" } });
  });

  it("reads a plain count as pieces, but never money or a duration", () => {
    expect(classifyText("نحتاج توريد 25 لابتوب للموظفين", cats).quantity).toEqual({ qty: 25, unit: "pcs" });
    expect(classifyText("need 10 switches", cats).quantity).toEqual({ qty: 10, unit: "pcs" });
    // no buy/hire word: the category decides the type
    const it = [{ id: "b2b", parentId: null, level: 1, path: "15", nameAr: "التوريد", nameEn: "Supply", isActive: true }, { id: "lap", parentId: "b2b", level: 3, path: "15.10.01", nameAr: "أجهزة لابتوب", nameEn: "Laptops", isActive: true }];
    expect(classifyText("We need 25 laptops", it)).toMatchObject({ requestType: "supply", quantity: { qty: 25, unit: "pcs" } });
    expect(classifyText("need scaffolding", cats).requestType).toBe("rental");
    expect(classifyText("صيانة مكيفات بميزانية 5000 درهم", cats).quantity).toBeNull();
    expect(classifyText("تأجير سقالات لمدة 3 أشهر", cats).quantity).toBeNull();
  });
});
