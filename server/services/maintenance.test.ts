import { describe, expect, it } from "vitest";
import { addMonths, billingSchedule, visitDates } from "./maintenance";

describe("maintenance plan schedules", () => {
  const start = new Date("2027-01-31T08:00:00Z");
  it("adds months without overflowing short months", () => {
    expect(addMonths(start, 1).toISOString()).toBe("2027-02-28T08:00:00.000Z");
    expect(addMonths(start, 3).toISOString()).toBe("2027-04-30T08:00:00.000Z");
    expect(addMonths(start, 12).toISOString()).toBe("2028-01-31T08:00:00.000Z");
  });
  it("plans visits from the start date at each interval inside the term", () => {
    expect(visitDates(start, 12, "quarterly")).toHaveLength(4);
    expect(visitDates(start, 12, "monthly")).toHaveLength(12);
    expect(visitDates(start, 12, "annual")).toHaveLength(1);
    expect(visitDates(start, 18, "semiannual")).toHaveLength(3);
    expect(visitDates(start, 12, "quarterly")[1].toISOString()).toBe("2027-04-30T08:00:00.000Z");
  });
  it("splits billing into equal periods and the last takes the rounding remainder", () => {
    const q = billingSchedule({ startDate: start, termMonths: 12, billingCycle: "quarterly" }, "1000");
    expect(q.map((r) => r.amount)).toEqual(["250.00", "250.00", "250.00", "250.00"]);
    const m = billingSchedule({ startDate: start, termMonths: 12, billingCycle: "monthly" }, "1000");
    expect(m).toHaveLength(12);
    expect(m.slice(0, 11).every((r) => r.amount === "83.33")).toBe(true);
    expect(m[11].amount).toBe("83.37");
    expect(m.reduce((a, r) => a + Number(r.amount), 0).toFixed(2)).toBe("1000.00");
    const u = billingSchedule({ startDate: start, termMonths: 12, billingCycle: "upfront" }, "999.99");
    expect(u).toEqual([{ period: 1, from: start, to: addMonths(start, 12), amount: "999.99" }]);
    expect(m[11].to.toISOString()).toBe(addMonths(start, 12).toISOString());
  });
});
