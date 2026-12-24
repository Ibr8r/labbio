import { TRPCClientError } from "@trpc/client";
import { describe, expect, it } from "vitest";
import { errMsg } from "./format";

const trpcErr = (message: string, code: string) => {
  const e = new TRPCClientError(message);
  (e as unknown as { data: unknown }).data = { code };
  return e;
};

// No document in this test environment: the page language falls back to Arabic.
describe("errMsg in Arabic", () => {
  it("translates server messages", () => {
    expect(errMsg(trpcErr("Pick a service (level 3) or subcategory (level 2)", "BAD_REQUEST"))).toMatch(/تصنيفاً فرعياً/);
    expect(errMsg(trpcErr("Only company accounts can create tenders", "FORBIDDEN"))).toBe("حسابات الشركات وحدها تستطيع إنشاء المناقصات");
    expect(errMsg(trpcErr("Tender not found", "NOT_FOUND"))).toBe("لم يُعثر على المناقصة");
  });
  it("never shows raw English or input-check JSON", () => {
    expect(errMsg(trpcErr('[{"code":"too_small","path":["title"]}]', "BAD_REQUEST"))).not.toMatch(/[A-Za-z]{3}/);
    expect(errMsg(trpcErr("Database unavailable", "INTERNAL_SERVER_ERROR"))).not.toMatch(/[A-Za-z]{3}/);
    expect(errMsg(trpcErr("Some message nobody translated", "BAD_REQUEST"))).not.toMatch(/[A-Za-z]{3}/);
    expect(errMsg(new Error("Upload failed"))).toBe("تعذّر رفع الملف");
  });
  it("an input check with its own message says what to fix (payment stage without a name)", () => {
    const list = JSON.stringify([{ code: "too_small", path: ["paymentPlan", "stages", 1, "label"], message: "Each payment stage needs a name of at least 2 characters" }]);
    expect(errMsg(trpcErr(list, "BAD_REQUEST"))).toBe("اكتب اسماً لكل دفعة، من حرفين على الأقل");
    // a default check message still gives the general "check the fields" text
    expect(errMsg(trpcErr(JSON.stringify([{ code: "too_small", message: "String must contain at least 2 character(s)" }]), "BAD_REQUEST"))).not.toMatch(/[A-Za-z]{3}/);
  });
});
