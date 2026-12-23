import { describe, expect, it } from "vitest";
import { buildSupplyDemand, levelOf } from "./services/supplyDemand";

const cats = [
  { id: "hvac", parentId: null, path: "01" },
  { id: "ac-install", parentId: "hvac", path: "01.01" },
  { id: "plumb", parentId: null, path: "02" },
];
const prov = (id: string, verificationStatus = "verified") => ({ id, userId: 1, slot: "service", businessType: "independent", verificationStatus, status: "active", ratingSum: 0, reviewCount: 0, completedCount: 0, responseCount: 0, responseMinutesSum: 0, capacityNote: null, busyUntil: null });
const cat = (providerProfileId: string, categoryId: string) => ({ providerProfileId, categoryId, isPrimary: true, offerTypes: null, minOrderValue: null, capacityQty: null, capacityUnit: null, keywords: null });
const t0 = new Date("2026-12-01T08:00:00Z");
const req = (id: string, categoryId: string, emirateCode: string, firstOfferHours: number | null, ended = false) => ({ id, categoryId, emirateCode, publishedAt: t0, firstOfferAt: firstOfferHours === null ? null : new Date(t0.getTime() + firstOfferHours * 3_600_000), ended });

describe("supply and demand map", () => {
  it("counts providers the way matching does: the category, one above or one under it, in that emirate", () => {
    const data = {
      allCats: cats,
      providers: [prov("p1"), prov("p2"), prov("p3", "pending"), prov("p4")],
      cats: [cat("p1", "hvac"), cat("p2", "ac-install"), cat("p3", "ac-install"), cat("p4", "plumb")],
      areas: [{ providerProfileId: "p1", emirateCode: "DXB" }, { providerProfileId: "p2", emirateCode: "DXB" }, { providerProfileId: "p3", emirateCode: "DXB" }, { providerProfileId: "p4", emirateCode: "DXB" }, { providerProfileId: "p2", emirateCode: "AUH" }],
    };
    const cells = buildSupplyDemand([req("r1", "ac-install", "DXB", 2), req("r2", "ac-install", "DXB", 5), req("r3", "plumb", "SHJ", null, true), req("r4", "hvac", "AUH", null)], data);
    const dxb = cells.find((c) => c.categoryId === "ac-install" && c.emirateCode === "DXB")!;
    expect(dxb).toMatchObject({ requests: 2, withOffer: 2, endedNoOffer: 0, medianFirstOfferHours: 3.5, verifiedProviders: 2, pendingProviders: 1, level: "thin" });
    // nobody serves plumbing in Sharjah: a gap, listed first
    expect(cells[0]).toMatchObject({ categoryId: "plumb", emirateCode: "SHJ", verifiedProviders: 0, level: "gap" });
    // a provider of a narrower specialty covers the broader request in its emirate
    expect(cells.find((c) => c.categoryId === "hvac")).toMatchObject({ emirateCode: "AUH", verifiedProviders: 1 });
  });

  it("marks gaps and thin coverage", () => {
    const base = { requests: 4, withOffer: 4, endedNoOffer: 0, verifiedProviders: 5, medianFirstOfferHours: 2 };
    expect(levelOf(base)).toBe("ok");
    expect(levelOf({ ...base, verifiedProviders: 0 })).toBe("gap");
    expect(levelOf({ ...base, withOffer: 1, endedNoOffer: 3 })).toBe("gap");
    expect(levelOf({ ...base, verifiedProviders: 2 })).toBe("thin");
    expect(levelOf({ ...base, medianFirstOfferHours: 30 })).toBe("thin");
    expect(levelOf({ ...base, requests: 15 })).toBe("thin");
  });
});
