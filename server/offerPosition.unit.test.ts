import { describe, expect, it } from "vitest";
import { positionOf } from "@shared/offerPosition";

const o = (id: string, total: number, days: number | null, currency = "AED") => ({ id, total, days, currency });

describe("offer position after the decision", () => {
  it("needs three offers in the same currency", () => {
    expect(positionOf(o("a", 100, 5), [o("a", 100, 5), o("b", 90, 4)])).toBeNull();
    expect(positionOf(o("a", 100, 5), [o("a", 100, 5), o("b", 90, 4), o("c", 80, 3, "USD")])).toBeNull();
  });
  it("ranks price and timeline, ties share the better rank", () => {
    const all = [o("a", 100, 5), o("b", 90, 9), o("c", 100, 3), o("d", 120, null)];
    expect(positionOf(all[0], all)).toEqual({ offers: 4, priceRank: 2, timelineRank: 2, timelineOf: 3 });
    expect(positionOf(all[3], all)).toEqual({ offers: 4, priceRank: 4, timelineRank: null, timelineOf: 0 });
  });
});
