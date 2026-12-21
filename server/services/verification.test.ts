import { describe, expect, it } from "vitest";
import { buildQueue, providerAccountType, verificationHref } from "./verification";

const at = (d: string) => new Date(d);

describe("verification queue", () => {
  const providers = [
    { id: "P1", orgId: "O1", displayName: "Gulf Cool", businessType: "company", verificationStatus: "pending" as const, createdAt: at("2026-01-01"), updatedAt: at("2026-03-01") },
    { id: "P2", orgId: null, displayName: "Ali", businessType: "independent", verificationStatus: "pending" as const, createdAt: at("2026-01-01"), updatedAt: at("2026-01-05") },
  ];
  const orgs = [{ id: "O2", name: "Reem", nameAr: "ريم", type: "buyer_company", verificationStatus: "pending" as const, createdAt: at("2026-01-01"), updatedAt: at("2026-02-01") }];
  const docs = [
    { id: "D1", providerProfileId: "P1", orgId: "O1", status: "pending" },
    { id: "D2", providerProfileId: null, orgId: "O1", status: "approved" },
    { id: "D3", providerProfileId: "P2", orgId: null, status: "pending" },
    { id: "D4", providerProfileId: null, orgId: "O2", status: "pending" },
  ];

  it("lists providers and companies together, newest first", () => {
    expect(buildQueue(providers, orgs, docs).map((r) => r.id)).toEqual(["P1", "O2", "P2"]);
  });

  it("counts a provider's own documents and its company's once each", () => {
    const rows = buildQueue(providers, orgs, docs);
    expect(rows.find((r) => r.id === "P1")!.docCounts).toEqual({ total: 2, pending: 1 });
    expect(rows.find((r) => r.id === "O2")).toMatchObject({ subject: "organization", href: "/admin/verification/org/O2", displayName: "ريم", accountType: "buyer_company", docCounts: { total: 1, pending: 1 } });
  });

  it("names the account type and the review page", () => {
    expect(providerAccountType("supplier")).toBe("supplier");
    expect(providerAccountType("company")).toBe("provider_company");
    expect(providerAccountType("independent")).toBe("provider_independent");
    expect(verificationHref("provider", "P1")).toBe("/admin/verification/P1");
  });
});
