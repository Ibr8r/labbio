import { describe, expect, it } from "vitest";
import { detectIntent, rankHelp, sameQuestion } from "../../shared/ask";

describe("Ask LabiBid: understanding a question", () => {
  it("reads Gulf, Levantine and standard Arabic and English", () => {
    expect(detectIntent("شو صار بطلبي؟", "buyer")).toBe("requests");
    expect(detectIntent("وش صار على طلباتي", "buyer")).toBe("requests");
    expect(detectIntent("كم عرض وصلني؟", "buyer")).toBe("offers");
    expect(detectIntent("شو لازم اعمل هلأ", "buyer")).toBe("pending");
    expect(detectIntent("عندي عقد لازم اوقعه", "buyer")).toBe("contracts");
    expect(detectIntent("متى ينتهي الضمان", "buyer")).toBe("warranty");
    expect(detectIntent("عندي فاتورة؟", "buyer")).toBe("invoices");
    expect(detectIntent("بدي احكي مع موظف", "buyer")).toBe("human");
    expect(detectIntent("بدي اطلب سباك", "buyer")).toBe("new_request");
    expect(detectIntent("what happened to my request", "buyer")).toBe("requests");
    expect(detectIntent("مرحبا", "buyer")).toBe("greeting");
    expect(detectIntent("شكراً", "buyer")).toBe("thanks");
  });
  it("gives the provider their own offers and opportunities", () => {
    expect(detectIntent("شو صار بعروضي", "provider")).toBe("my_quotes");
    expect(detectIntent("في عروض؟", "provider")).toBe("my_quotes");
    expect(detectIntent("في فرص جديدة؟", "provider")).toBe("opportunities");
    expect(detectIntent("في فرص جديدة؟", "buyer")).toBe("help");
  });
  it("falls back to help for anything else", () => {
    expect(detectIntent("كيف أغير كلمة السر", "buyer")).toBe("help");
    expect(detectIntent("   ", "buyer")).toBe("help");
  });
});

describe("Ask LabiBid: market prices (phase 3)", () => {
  it("routes general price questions to the market read layer, for every account", () => {
    for (const side of ["buyer", "provider"] as const) {
      expect(detectIntent("كم سعر صبغ شقة غرفتين؟", side)).toBe("market_price");
      expect(detectIntent("ما سعر السوق لتركيب مكيف", side)).toBe("market_price");
      expect(detectIntent("how much is AC cleaning?", side)).toBe("market_price");
    }
  });
  it("recognises pricing advice and competitors' prices (always declined, no numbers)", () => {
    for (const side of ["buyer", "provider"] as const) {
      expect(detectIntent("كم أسعر عرضي حتى أفوز؟", side)).toBe("pricing_advice");
      expect(detectIntent("ما سعر المنافس؟", side)).toBe("pricing_advice");
      expect(detectIntent("what price should I quote to win?", side)).toBe("pricing_advice");
    }
  });
  it("leaves questions about the person's own records alone", () => {
    expect(detectIntent("كم سعر عرضي؟", "provider")).toBe("my_quotes");
    expect(detectIntent("كم سعر عرضي؟", "buyer")).toBe("offers");
  });
});

describe("Ask LabiBid: help answers", () => {
  const e = (id: string, qa: string, aa: string) => ({ id, questionAr: qa, questionEn: id, answerAr: aa, answerEn: aa });
  const entries = [e("verify", "كيف أوثق حسابي؟", "ارفع الرخصة التجارية من صفحة التوثيق"), e("cancel", "كيف ألغي طلباً؟", "افتح الطلب واضغط إلغاء")];
  it("finds the closest answer and ignores unrelated ones", () => {
    expect(rankHelp("ابي اوثق الحساب", entries)[0]?.id).toBe("verify");
    expect(rankHelp("الغاء الطلب كيف", entries)[0]?.id).toBe("cancel");
    expect(rankHelp("الطقس اليوم", entries)).toEqual([]);
  });
  it("treats reworded copies of a question as the same", () => {
    expect(sameQuestion("كيف أوثق حسابي؟", "حسابي كيف اوثق")).toBe(true);
    expect(sameQuestion("كيف أوثق حسابي؟", "كيف ألغي طلباً؟")).toBe(false);
  });
});

describe("Ask LabiBid: how-to questions", () => {
  it("spots questions about using the platform", async () => {
    const { isHowQuestion } = await import("../../shared/ask");
    expect(isHowQuestion("كيف ألغي طلباً؟")).toBe(true);
    expect(isHowQuestion("شلون اوثق حسابي")).toBe(true);
    expect(isHowQuestion("how do I cancel a request")).toBe(true);
    expect(isHowQuestion("شو صار بطلبي")).toBe(false);
  });
});

describe("Ask LabiBid: the suggested questions are understood", () => {
  it("buyer and provider suggestions, Arabic and English", () => {
    const buyer: Array<[string, string]> = [["ما الذي حدث لطلبي؟", "requests"], ["What happened to my request?", "requests"], ["ما الذي بانتظاري؟", "pending"], ["What is waiting for me?", "pending"], ["هل وصلتني عروض؟", "offers"], ["Have I got offers?", "offers"], ["أين وصل تنفيذ مشروعي؟", "projects"], ["How is my project going?", "projects"]];
    for (const [q, want] of buyer) expect([q, detectIntent(q, "buyer")]).toEqual([q, want]);
    const provider: Array<[string, string]> = [["ما الذي بانتظاري؟", "pending"], ["ما حالة عروضي؟", "my_quotes"], ["How are my offers doing?", "my_quotes"], ["هل توجد فرص جديدة؟", "opportunities"], ["Any new opportunities?", "opportunities"], ["ما الفواتير غير المدفوعة؟", "invoices"], ["Which invoices are unpaid?", "invoices"]];
    for (const [q, want] of provider) expect([q, detectIntent(q, "provider")]).toEqual([q, want]);
  });
});

describe("Ask LabiBid: status questions are not how-to questions", () => {
  it("keeps «how is my project going» on the data", async () => {
    const { isHowQuestion } = await import("../../shared/ask");
    expect(isHowQuestion("How is my project going?")).toBe(false);
    expect(isHowQuestion("How do I sign a contract?")).toBe(true);
  });
});

describe("ask: time and date", () => {
  it("knows clock questions, but not deadline questions", async () => {
    for (const q of ["كم الساعة الآن؟", "الساعة كم", "ما تاريخ اليوم", "اليوم كم؟", "what time is it", "what day is it today"]) expect(detectIntent(q, "buyer"), q).toBe("time");
    expect(detectIntent("ما موعد إغلاق العروض على طلبي؟", "buyer")).not.toBe("time");
    expect(detectIntent("what time does my auction close", "buyer")).not.toBe("time");
  });
  it("answers in UAE time", async () => {
    const { timeAnswer } = await import("../services/ask");
    const a = timeAnswer(new Date("2026-12-24T11:05:00Z"));
    expect(a.ar).toContain("3:05");
    expect(a.ar).toContain("بتوقيت الإمارات");
    expect(a.en).toContain("24 December 2026");
  });
});

describe("ask: more answers without an AI model", () => {
  it("new intents, Arabic dialects and English", async () => {
    const cases: Array<[string, string]> = [
      ["ماذا تستطيع أن تفعل؟", "about"], ["What can you do?", "about"], ["شو بتقدر تعمل", "about"],
      ["شو الجديد؟", "notifications"], ["عندي إشعارات؟", "notifications"], ["any new notifications", "notifications"],
      ["وين وصل المزاد تبعي؟", "auctions"], ["ما حالة مناقصتي؟", "auctions"], ["my auctions", "auctions"],
      ["متى زيارة المعاينة؟", "visits"], ["موعد الصيانة القادمة", "maintenance"], ["next maintenance visit", "maintenance"],
      ["هل حسابي موثق؟", "verification"], ["verification status", "verification"],
      ["كم العمولة؟", "fees"], ["هل المنصة مجانية؟", "fees"], ["is it free", "fees"],
    ];
    for (const [q, want] of cases) expect([q, detectIntent(q, "buyer")]).toEqual([q, want]);
  });
  it("reference numbers, VAT sums and «where is» questions", async () => {
    const { findReference, vatAmount, isWhereQuestion } = await import("../../shared/ask");
    expect(findReference("شو صار بالطلب lab-req-2026-000083؟")).toBe("LAB-REQ-2026-000083");
    expect(findReference("ما حالة طلبي")).toBeNull();
    expect(vatAmount("كم الضريبة على ١٬٠٠٠ درهم")).toBe(1000);
    expect(vatAmount("VAT on 2,500.50")).toBe(2500.5);
    expect(vatAmount("كم الضريبة؟")).toBeNull();
    expect(vatAmount("1000 درهم")).toBeNull();
    expect(isWhereQuestion("وين الاقي الفواتير؟")).toBe(true);
    expect(isWhereQuestion("Where are my invoices?")).toBe(true);
    expect(isWhereQuestion("وين وصل طلبي؟")).toBe(false);
    expect(isWhereQuestion("أين وصل تنفيذ مشروعي؟")).toBe(false);
  });
  it("VAT is 5% both ways", async () => {
    const { vatAnswer } = await import("../services/ask");
    const a = vatAnswer(1000);
    expect(a.ar).toContain("الضريبة 50");
    expect(a.ar).toContain("1,050");
    expect(a.ar).toContain("952.38");
  });
});

describe("حارتي: distance without addresses", () => {
  it("rounds, measures, buckets and matches compounds", async () => {
    const { roundCoord, distanceKm, distanceBucket, sameCommunity, inUae } = await import("../../shared/nearby");
    expect(roundCoord(25.08049)).toBe(25.08);
    expect(distanceKm({ lat: 25.08, lng: 55.14 }, { lat: 25.0935, lng: 55.14 })).toBeCloseTo(1.5, 1);
    expect(distanceBucket(0.4, false)).toBe("lt1");
    expect(distanceBucket(3, true)).toBe("same");
    expect(distanceBucket(null, false)).toBe("area");
    expect(sameCommunity("Marina Gate 2", "marina gate")).toBe(true);
    expect(sameCommunity("Marina", "Marina Gate")).toBe(true);
    expect(sameCommunity("Gate", "Marina Gate")).toBe(false);
    expect(inUae(25.2, 55.3)).toBe(true);
    expect(inUae(40.7, -74)).toBe(false);
  });
});
