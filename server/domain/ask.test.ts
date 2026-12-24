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
