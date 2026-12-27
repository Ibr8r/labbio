import { describe, expect, it } from "vitest";
import { sysText } from "./systemText";

describe("sysText (L1)", () => {
  it("names a deleted account in the reader's language", () => {
    expect(sysText("حساب محذوف", "en")).toBe("Deleted account");
    expect(sysText("حساب محذوف", "ar")).toBe("حساب محذوف");
  });
  it("picks one side of a bilingual system text", () => {
    expect(sysText("المستودع الرئيسي / Main warehouse", "en")).toBe("Main warehouse");
    expect(sysText("المستودع الرئيسي / Main warehouse", "ar")).toBe("المستودع الرئيسي");
    expect(sysText("طلب حذف الحساب · Account deletion request", "en")).toBe("Account deletion request");
    expect(sysText("السبب · Reason: moving abroad\nأطلب حذف حسابي. · I ask to delete.", "en")).toBe("Reason: moving abroad\nI ask to delete.");
  });
  it("leaves people's own words alone", () => {
    expect(sysText("صيانة / تنظيف", "en")).toBe("صيانة / تنظيف");
    expect(sysText("Villa / فيلا", "ar")).toBe("Villa / فيلا");
    expect(sysText("Main store", "ar")).toBe("Main store");
    expect(sysText(null, "en")).toBe("");
  });
});
