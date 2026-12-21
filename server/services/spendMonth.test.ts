import { describe, expect, it } from "vitest";
import { changePct, isMonthKey, monthOf, monthRange, monthsEnding, shiftMonth } from "../../shared/spendMonth";

describe("spend months (UAE time)", () => {
  it("counts by the calendar month in Dubai", () => {
    expect(monthOf(new Date("2026-12-31T19:59:00Z"))).toBe("2026-12");
    expect(monthOf(new Date("2026-12-31T20:00:00Z"))).toBe("2027-01");
    const { start, end } = monthRange("2026-12");
    expect(start.toISOString()).toBe("2026-11-30T20:00:00.000Z");
    expect(end.toISOString()).toBe("2026-12-31T20:00:00.000Z");
  });
  it("steps across years and lists the trend window oldest first", () => {
    expect(shiftMonth("2026-01", -1)).toBe("2025-12");
    expect(monthsEnding("2026-01", 12)[0]).toBe("2025-02");
    expect(monthsEnding("2026-01", 12)).toHaveLength(12);
  });
  it("validates keys and compares with the previous month only when there is one", () => {
    expect(isMonthKey("2026-07")).toBe(true);
    expect(isMonthKey("2026-7")).toBe(false);
    expect(isMonthKey("2026-00")).toBe(false);
    expect(changePct(150, 100)).toBe(50);
    expect(changePct(80, 100)).toBe(-20);
    expect(changePct(100, 0)).toBeNull();
  });
});
