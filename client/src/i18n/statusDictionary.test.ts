import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { dict } from "./dict";

/** W9: one source for status names. A status reads the same in every screen because every screen asks st.<kind>.<status>. */
describe("status dictionary (W9)", () => {
  const keys = [...dict.ar.keys(), ...dict.en.keys()].filter((k) => k.startsWith("st."));
  it("every status has Arabic and English", () => {
    const missing = [...new Set(keys)].filter((k) => !dict.ar.get(k) || !dict.en.get(k));
    expect(missing).toEqual([]);
  });
  it("the kinds that had local tables are in the dictionary", () => {
    for (const k of ["st.plan.active", "st.milestone.rejected", "st.change.buyer_approved", "st.return.requested", "st.claim.fixed"]) expect(dict.ar.get(k), k).toBeTruthy();
  });
  it("the contract reads the same as its hub card did (ساري، بانتظار التوقيع)", () => {
    expect(dict.ar.get("st.contract.active")).toBe("ساري");
    expect(dict.ar.get("st.contract.issued")).toBe("بانتظار التوقيع");
    expect(dict.ar.get("st.plan.active")).toBe(dict.ar.get("st.contract.active"));
  });
  it("the hub and the project page keep no private status tables", () => {
    const hub = readFileSync(new URL("../pages/shared/TransactionHub.tsx", import.meta.url), "utf8");
    const projects = readFileSync(new URL("../pages/shared/Projects.tsx", import.meta.url), "utf8");
    expect(hub).not.toMatch(/contractLabel: Record<string, string>/);
    expect(hub).not.toMatch(/planLabel: Record<string, string>/);
    expect(projects).not.toMatch(/milestone: \(status: string\) => \(\{/);
    expect(projects).not.toMatch(/change: \(status: string\) => \(\{/);
  });
  it("R5: the hub timeline and merchant returns read the dictionary too; receipts, visits and approvals are in it", () => {
    const views = readFileSync(new URL("../pages/shared/TransactionHubViews.tsx", import.meta.url), "utf8");
    const supplier = readFileSync(new URL("../pages/supplier/_shared.tsx", import.meta.url), "utf8");
    expect(views).not.toMatch(/pending: L\("قيد الانتظار"/);
    expect(supplier).not.toMatch(/requested: L\("بانتظار القرار"/);
    for (const k of ["st.receipt.submitted", "st.visit.missed", "st.approval.pending"]) expect(dict.ar.get(k), k).toBeTruthy();
    expect(dict.ar.get("st.return.requested")).toBe("بانتظار القرار"); // the merchant screens keep their words
  });
});
