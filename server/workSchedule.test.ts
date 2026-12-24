import { describe, expect, it } from "vitest";
import { dayOffNow, parseSchedule, upcomingDaysOff, weekSummary, workingNow } from "../shared/workSchedule";

const week = [6, 0, 1, 2, 3].map((day) => ({ day, open: "08:00", close: "18:00" })).concat([{ day: 4, open: "08:00", close: "14:00" }]);
const s = parseSchedule({ week, off: [{ from: "2026-12-30", to: "2027-01-02", note: "Holiday" }] })!;

describe("work schedule (UAE time)", () => {
  it("drops malformed rows and treats an empty schedule as not stated", () => {
    expect(parseSchedule({ week: [{ day: 9, open: "8", close: "x" }], off: [{ from: "2027-01-05", to: "2027-01-01" }] })).toBeNull();
    expect(workingNow(null)).toBe(true);
  });
  it("is open inside hours and closed outside them, in UAE time", () => {
    // Thursday 24 Dec 2026, 10:00 UAE = 06:00 UTC → open; 15:00 UAE → closed (Thursday ends at 14:00)
    expect(workingNow(s, new Date("2026-12-24T06:00:00Z"))).toBe(true);
    expect(workingNow(s, new Date("2026-12-24T11:00:00Z"))).toBe(false);
    // Friday: not a working day
    expect(workingNow(s, new Date("2026-12-25T06:00:00Z"))).toBe(false);
  });
  it("night shifts run past midnight", () => {
    const night = parseSchedule({ week: [{ day: 1, open: "22:00", close: "06:00" }], off: [] });
    expect(workingNow(night, new Date("2026-12-21T19:00:00Z"))).toBe(true); // Mon 23:00 UAE
    expect(workingNow(night, new Date("2026-12-21T23:00:00Z"))).toBe(true); // Tue 03:00 UAE
    expect(workingNow(night, new Date("2026-12-22T04:00:00Z"))).toBe(false); // Tue 08:00 UAE
  });
  it("days off close the whole day", () => {
    expect(dayOffNow(s, new Date("2026-12-31T06:00:00Z"))?.note).toBe("Holiday");
    expect(workingNow(s, new Date("2026-12-31T06:00:00Z"))).toBe(false);
    expect(upcomingDaysOff(s, new Date("2027-01-03T06:00:00Z"))).toEqual([]);
  });
  it("summarises the week Saturday first", () => {
    expect(weekSummary(s, "ar")).toBe("السبت–الأربعاء 08:00–18:00، الخميس 08:00–14:00");
    expect(weekSummary(s, "en")).toBe("Sat–Wed 08:00–18:00, Thu 08:00–14:00");
  });
});
