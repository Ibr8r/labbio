import { describe, expect, it } from "vitest";
import { openItems, requestSettledStatus, type SettleInput } from "./requestSettle";

const line = (quantity: string, awardedQuantity: string, o: Partial<{ isMandatory: boolean; closedWithoutAward: boolean }> = {}) => ({ quantity, awardedQuantity, isMandatory: o.isMandatory ?? true, closedWithoutAward: o.closedWithoutAward ?? false });
const base = (o: Partial<SettleInput>): SettleInput => ({ status: "partially_awarded", allowPartialAward: true, items: [line("1", "1")], liveAwards: 1, parts: ["awaiting_confirmation"], ...o });

describe("WF-N6: one rule for the request's status after an award", () => {
  it("lines still open keep the request partially awarded, even after a part started or was disputed", () => {
    const items = [line("1", "1"), line("1", "0")];
    expect(requestSettledStatus(base({ status: "in_progress", items, parts: ["in_progress"] }))).toBe("partially_awarded");
    expect(requestSettledStatus(base({ items, parts: ["disputed"] }))).toBe("partially_awarded");
    expect(requestSettledStatus(base({ status: "disputed", items, parts: ["disputed"] }))).toBe("partially_awarded");
  });
  it("every line settled: awarded before any start, in progress once one part started, completed when all live parts are", () => {
    const items = [line("2", "2"), line("1", "1")];
    expect(requestSettledStatus(base({ items, parts: ["awaiting_confirmation", "scheduled"] }))).toBe("awarded");
    expect(requestSettledStatus(base({ items, parts: ["in_progress", "scheduled"] }))).toBe("in_progress");
    expect(requestSettledStatus(base({ items, parts: ["completed", "awaiting_acceptance"] }))).toBe("in_progress");
    expect(requestSettledStatus(base({ items, parts: ["completed", "completed"] }))).toBe("completed");
  });
  it("a cancelled part does not hold the request back; an unawarded line does", () => {
    expect(requestSettledStatus(base({ status: "in_progress", items: [line("1", "1")], parts: ["completed", "cancelled"] }))).toBe("completed");
    expect(requestSettledStatus(base({ status: "in_progress", items: [line("1", "1"), line("1", "0")], parts: ["completed"] }))).toBe("partially_awarded");
  });
  it("a line ended without award is settled; an optional line never holds the request", () => {
    expect(requestSettledStatus(base({ items: [line("1", "1"), line("1", "0", { closedWithoutAward: true })], parts: ["completed"] }))).toBe("completed");
    expect(requestSettledStatus(base({ items: [line("1", "1"), line("1", "0", { isMandatory: false })], parts: ["scheduled"] }))).toBe("awarded");
    // part of a line's quantity awarded, the rest ended
    expect(openItems({ allowPartialAward: true, liveAwards: 1, items: [line("10", "4", { closedWithoutAward: true })] })).toBe(0);
  });
  it("a dispute stops the request only when its part is the only one and nothing is left to award", () => {
    expect(requestSettledStatus(base({ status: "in_progress", parts: ["disputed"] }))).toBe("disputed");
    expect(requestSettledStatus(base({ status: "in_progress", items: [line("1", "1"), line("1", "1")], parts: ["disputed", "in_progress"] }))).toBe("in_progress");
  });
  it("nothing awarded any more: closed (the buyer decides again); every part cancelled: closed, or cancelled after a single-part dispute as before", () => {
    expect(requestSettledStatus(base({ status: "awarded", liveAwards: 0, parts: [] }))).toBe("closed");
    expect(requestSettledStatus(base({ status: "in_progress", parts: ["cancelled"] }))).toBe("closed");
    expect(requestSettledStatus(base({ status: "disputed", parts: ["cancelled"] }))).toBe("cancelled");
  });
  it("WF-N8: without partial award, the live award settles the whole request even when its offer linked no line", () => {
    const items = [line("1", "0"), line("3", "0")];
    expect(requestSettledStatus(base({ status: "published", allowPartialAward: false, items, parts: ["awaiting_confirmation"] }))).toBe("awarded");
    expect(requestSettledStatus(base({ status: "in_progress", allowPartialAward: false, items, parts: ["completed"] }))).toBe("completed");
    // with partial award allowed, an unlinked line stays open for another award or for ending it
    expect(requestSettledStatus(base({ status: "published", allowPartialAward: true, items, parts: ["awaiting_confirmation"] }))).toBe("partially_awarded");
  });
  it("never reopens a competition: before an award, or after the request ended, the rule does not apply", () => {
    for (const status of ["draft", "pending_approval", "no_award", "cancelled", "expired"]) expect(requestSettledStatus(base({ status }))).toBeNull();
    expect(requestSettledStatus(base({ status: "published", liveAwards: 0, parts: [] }))).toBeNull();
    const all = ["partially_awarded", "awarded", "in_progress", "completed", "closed", "disputed"].flatMap((status) =>
      [0, 1, 2].flatMap((liveAwards) => [[], ["in_progress"], ["cancelled"], ["disputed", "completed"]].map((parts) => requestSettledStatus(base({ status, liveAwards, parts, items: [line("1", "0")] })))));
    expect(all).not.toContain("published");
  });
});
