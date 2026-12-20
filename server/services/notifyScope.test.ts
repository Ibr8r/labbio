import { describe, expect, it } from "vitest";
import { linkHint, SCOPE_ALL } from "./notifyScope";

describe("linkHint: which account a notification link belongs to", () => {
  it("names the company or merchant from ?org=", () => {
    expect(linkHint("/company/requests?org=ORG1")).toEqual({ kind: "company", orgId: "ORG1" });
    expect(linkHint("/supplier/returns?org=S1")).toEqual({ kind: "supplier", orgId: "S1" });
    expect(linkHint("/company")).toEqual({ kind: "company", orgId: null });
  });
  it("sends buyer items to a lookup (personal or company request)", () => {
    expect(linkHint("/app/requests/R1")).toEqual({ kind: "buyerItem", table: "requests", id: "R1" });
    expect(linkHint("/app/projects/P1?tab=x")).toEqual({ kind: "buyerItem", table: "projects", id: "P1" });
    expect(linkHint("/app/disputes/D1")).toEqual({ kind: "buyerItem", table: "disputes", id: "D1" });
    expect(linkHint("/app/pending")).toEqual({ kind: "buyer" });
  });
  it("provider and admin pages", () => {
    expect(linkHint("/provider/quotes?quote=Q")).toEqual({ kind: "provider" });
    expect(linkHint("/admin/tickets/T")).toEqual({ kind: "fixed", scope: "admin" });
  });
  it("everything else is shown in every account", () => {
    for (const l of [null, undefined, "", "/support/T1", "/account/phone", "/request", "https://x.test/a"]) expect(linkHint(l)).toEqual({ kind: "fixed", scope: SCOPE_ALL });
  });
});
