import { describe, expect, it } from "vitest";
import { extractBudget, extractPlace, extractQuantities, extractTiming, hasPhrase, intakeFacts, isUrgent, titleFrom } from "./intake";
import type { ClassifiableCategory } from "./classify";
import { candidatesFrom, confidentPick, questionsFor } from "../services/intake";

const c = (id: string, parentId: string | null, path: string, nameAr: string, nameEn: string): ClassifiableCategory & { slug: string; icon: null; isRegulated: false; requiresLicense: false; sortOrder: 0; canonicalId: null } =>
  ({ id, parentId, level: path.split(".").length, path, nameAr, nameEn, isActive: true, slug: id, icon: null, isRegulated: false, requiresLicense: false, sortOrder: 0, canonicalId: null });
const cats = [
  c("fin", null, "02", "التشطيبات", "Finishing"),
  c("paint", "fin", "02.05", "الدهانات", "Painting"),
  c("mep", null, "90", "الكهرباء والسباكة والتكييف", "MEP"),
  c("plumb", "mep", "90.02", "السباكة", "Plumbing"),
  c("pool", "plumb", "90.02.07", "حمامات سباحة", "Swimming pools"),
  c("hvac", "mep", "90.03", "التكييف والتبريد", "Air conditioning"),
  c("acin", "hvac", "90.03.01", "تركيب مكيفات", "AC installation"),
  c("acm", "hvac", "90.03.02", "صيانة وتنظيف", "Maintenance and cleaning"),
  c("gen", null, "91", "الصيانة العامة", "General maintenance"),
  c("home", "gen", "91.01.01", "صيانة منازل", "Home maintenance"),
  c("sec", null, "92", "الأمن", "Security"),
  c("cctv", "sec", "92.08.01", "كاميرات مراقبة", "CCTV cameras"),
  c("b2b", null, "13", "التوريد", "Supply"),
  c("paints", "b2b", "13.01.07", "دهانات", "Paints"),
  c("lap", "b2b", "13.10.01", "أجهزة لابتوب وكمبيوتر مكتبي", "Laptops and desktops"),
];
const NOW = new Date("2026-12-20T08:00:00Z"); // 12:00 in the UAE

describe("smart request intake (rules, no AI)", () => {
  it("understands Levantine wording: painting a villa in Sharjah is a service, not a paint purchase", () => {
    const f = intakeFacts("بدي أصبغ فيلا من طابقين في الشارقة", cats, undefined, NOW);
    expect(f.requestType).toBe("service");
    expect(f.categories[0].id).toBe("paint");
    expect(f.emirateCode).toBe("SHJ");
    expect(f.title).toBe("أصبغ فيلا من طابقين في الشارقة");
    expect(f.quantities).toEqual([]); // "طابقين" is not a quantity to invent
    expect(f.budget).toBeNull();
  });

  it("AC maintenance in Dubai tomorrow: count, emirate and day, maintenance before installation", () => {
    const f = intakeFacts("أحتاج صيانة 5 مكيفات في دبي بكرة", cats, undefined, NOW);
    expect(f.categories[0].id).toBe("acm");
    expect(f.emirateCode).toBe("DXB");
    expect(f.city).toBeNull(); // "احتاج" contains "حتا" (Hatta): whole words only
    expect(f.quantities[0]).toMatchObject({ qty: 5, unit: "pcs" });
    expect(f.timing).toEqual({ date: "2026-12-21", phrase: "بكره", urgency: "high" });
  });

  it("the place (a villa) does not outweigh the thing (AC units)", () => {
    expect(intakeFacts("أحتاج صيانة 5 مكيفات في دبي، وحدات سبليت في فيلا", cats).categories[0].id).toBe("acm");
    expect(intakeFacts("صيانة فيلا", cats).categories[0].id).toBe("home");
  });

  it("laptop supply in Abu Dhabi with a stated budget", () => {
    const f = intakeFacts("أريد توريد 50 جهاز لابتوب لشركة في أبوظبي ميزانية 120 ألف", cats, undefined, NOW);
    expect(f.requestType).toBe("supply");
    expect(f.categories[0].id).toBe("lap");
    expect(f.quantities[0].qty).toBe(50);
    expect(f.budget).toEqual({ amount: 120000, currency: "AED" });
  });

  it("a leak in the bathroom is plumbing, not swimming pools; Gulf and English wording", () => {
    expect(intakeFacts("تسريب مي بالحمام", cats).categories[0].id).toBe("plumb");
    const cam = intakeFacts("بدنا نركب كاميرات مراقبة لمحل بالعين", cats);
    expect(cam.categories[0].id).toBe("cctv");
    expect(cam).toMatchObject({ emirateCode: "AUH", city: "Al Ain" });
    expect(intakeFacts("need AC maintenance in Ajman", cats).emirateCode).toBe("AJM");
  });

  it("never assumes a budget, a quantity or a date", () => {
    expect(extractBudget("صيانة 5 مكيفات")).toBeNull();
    expect(extractBudget("budget 5k")).toEqual({ amount: 5000, currency: "AED" });
    expect(extractBudget("بحدود ٣٠٠٠ درهم")).toEqual({ amount: 3000, currency: "AED" });
    expect(extractQuantities("3 men painting 200 sqm", null).map((q) => `${q.qty}${q.unit}`)).toEqual(["3pcs", "200m2"]);
    expect(extractQuantities("لمدة 3 أشهر بميزانية 5000 درهم", null)).toEqual([]);
    expect(extractTiming("دهان غرفة", NOW)).toBeNull();
    expect(extractTiming("by 15/1", NOW)?.date).toBe("2027-01-15");
    expect(extractTiming("next week", NOW)?.date).toBe("2026-12-27");
    // a stated limit is its last day (RC-17)
    expect(extractTiming("تركيب مكيفات خلال أسبوعين", NOW)?.date).toBe("2027-01-03");
    expect(extractTiming("خلال أسبوع", NOW)?.date).toBe("2026-12-27");
    expect(extractTiming("within two weeks", NOW)?.date).toBe("2027-01-03");
    expect(isUrgent("ضروري")).toBe(true);
  });

  it("titles drop the opener and keep the person's words", () => {
    expect(titleFrom("ابغى سباك ضروري اليوم في ديرة")).toBe("سباك ضروري اليوم في ديرة");
    expect(titleFrom("I need 20 office chairs in Dubai")).toBe("20 office chairs in Dubai");
    // digits inside a name are not quantities
    expect(extractQuantities("E2E test: refill R410A gas for 3 units", null).map((q) => q.qty)).toEqual([3]);
    // a decimal point is not the end of the first sentence
    expect(titleFrom("Supply and install four 1.5-ton split units. Old units removed")).toBe("Supply and install four 1.5-ton split units");
    expect(titleFrom("بدي دهان جدار بارتفاع 2.5 متر. في الشارقة")).toBe("دهان جدار بارتفاع 2.5 متر");
    expect(hasPhrase("سباك في ديره", "ديرة")).toBe(true);
    expect(extractPlace("سباك في ديرة")).toEqual({ emirateCode: "DXB", city: "Deira" });
  });

  it("asks only what is missing", () => {
    const facts = intakeFacts("أحتاج صيانة 5 مكيفات في دبي بكرة", cats, undefined, NOW);
    const q = questionsFor({ ...facts, urgent: true }, { path: "90.03.02" }, []);
    expect(q.map((x) => x.key)).not.toContain("emirate");
    expect(q.map((x) => x.key)).not.toContain("start");
    const vague = intakeFacts("أريد توريد لابتوبات", cats);
    const vq = questionsFor({ ...vague, urgent: false }, { path: "13.10.01" }, []);
    expect(vq.map((x) => x.key)).toEqual(["emirate", "quantity", "specs", "warranty", "start"]);
    expect(vq.find((x) => x.key === "emirate")).toMatchObject({ required: true, allowUnknown: false });
    expect(vq.find((x) => x.key === "specs")).toMatchObject({ required: false, allowUnknown: true });
    const paint = questionsFor({ ...intakeFacts("بدي أصبغ فيلا في الشارقة", cats), urgent: false }, { path: "02.05" }, []);
    expect(paint.map((x) => x.key)).toEqual(["area", "materials", "start"]);
  });

  it("picks a category only when it clearly leads", () => {
    const f = intakeFacts("بدي أصبغ فيلا في الشارقة", cats);
    const cand = candidatesFrom(f, cats);
    expect(cand.map((x) => x.id)).toEqual(expect.arrayContaining(["paint", "paints"]));
    expect(confidentPick(cand)).toBe("paint");
    expect(confidentPick([])).toBeNull();
  });
});
