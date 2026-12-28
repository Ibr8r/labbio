import { describe, expect, it } from "vitest";
import { invoiceLineText } from "./invoiceLine";

describe("invoice line text", () => {
  it("shows the platform's own lines in Arabic and leaves everything else", () => {
    expect(invoiceLineText("Invoice for LAB-PRJ-2026-000001", "ar")).toBe("فاتورة المشروع LAB-PRJ-2026-000001");
    expect(invoiceLineText("Payment claim for accepted work on LAB-PRJ-1", "ar")).toBe("مطالبة دفع عن الأعمال المقبولة في المشروع LAB-PRJ-1");
    expect(invoiceLineText("Payment stage 2 of 3: عند التسليم (LAB-PRJ-1)", "ar")).toBe("الدفعة 2 من 3: عند التسليم (LAB-PRJ-1)");
    expect(invoiceLineText("Maintenance period 1 (2026-01-01 – 2026-01-31) for LAB-PRJ-1", "ar")).toBe("فترة الصيانة 1 (2026-01-01 – 2026-01-31) للمشروع LAB-PRJ-1");
    expect(invoiceLineText("Invoice for LAB-PRJ-1", "en")).toBe("Invoice for LAB-PRJ-1");
    expect(invoiceLineText("كابل نحاسي", "ar")).toBe("كابل نحاسي");
  });
});
