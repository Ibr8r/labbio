import { describe, expect, it } from "vitest";
import { lossReasonText, packLossReasons, tallyLossReasons, unpackLossReasons } from "../../shared/lossReasons";

describe("loss reasons", () => {
  it("packs known codes in list order, drops unknown and repeats, caps at 3", () => {
    expect(packLossReasons(["timeline", "price", "timeline", "nope"])).toBe("price,timeline");
    expect(packLossReasons(["other", "communication", "experience", "scope", "price"])).toBe("price,scope,experience");
    expect(packLossReasons([])).toBeNull();
    expect(packLossReasons(undefined)).toBeNull();
  });
  it("unpacks stored text safely", () => {
    expect(unpackLossReasons("price, warranty,bogus,price")).toEqual(["price", "warranty"]);
    expect(unpackLossReasons(null)).toEqual([]);
  });
  it("labels in both languages", () => {
    expect(lossReasonText(["price", "timeline"], "ar")).toBe("السعر، مدة التنفيذ");
    expect(lossReasonText(["price", "timeline"], "en")).toBe("Price, Timeline");
  });
  it("tallies reasons, counting only offers that carried one as explained", () => {
    const t = tallyLossReasons(["price,timeline", "price", null, "warranty", ""]);
    expect(t.lost).toBe(5);
    expect(t.explained).toBe(3);
    expect(t.top).toEqual([{ code: "price", count: 2 }, { code: "timeline", count: 1 }, { code: "warranty", count: 1 }]);
  });
});
