import { describe, expect, it } from "vitest";
import { addMonths, agreedWarrantyMonths, warrantyOf } from "./warranty";

describe("warranty dates", () => {
  it("adds months keeping the day, or the last day of a shorter month", () => {
    expect(addMonths(new Date("2026-01-31T10:00:00Z"), 1).toISOString()).toBe("2026-02-28T10:00:00.000Z");
    expect(addMonths(new Date("2028-01-31T10:00:00Z"), 1).toISOString()).toBe("2028-02-29T10:00:00.000Z");
    expect(addMonths(new Date("2026-05-15T00:00:00Z"), 12).toISOString()).toBe("2027-05-15T00:00:00.000Z");
    expect(addMonths(new Date("2026-11-30T00:00:00Z"), 3).toISOString()).toBe("2027-02-28T00:00:00.000Z");
  });

  it("reads the agreed months from the contract snapshot, ignoring empty or bad values", () => {
    expect(agreedWarrantyMonths({ request: { warrantyMonths: 12 } })).toBe(12);
    expect(agreedWarrantyMonths({ request: { warrantyMonths: "6" } })).toBe(6);
    expect(agreedWarrantyMonths({ request: { warrantyMonths: 0 } })).toBeNull();
    expect(agreedWarrantyMonths({ request: {} })).toBeNull();
    expect(agreedWarrantyMonths(null)).toBeNull();
  });

  it("uses the stored end date, counts older completed projects from their end date, and is active only while it runs", () => {
    const now = new Date("2026-12-23T00:00:00Z");
    const stored = warrantyOf({ status: "completed", warrantyMonths: 6, warrantyEndsAt: new Date("2027-01-12T00:00:00Z"), endDate: null }, null, now);
    expect(stored).toMatchObject({ months: 6, active: true, daysLeft: 20 });
    const legacy = warrantyOf({ status: "completed", warrantyMonths: null, warrantyEndsAt: null, endDate: new Date("2026-06-01T00:00:00Z") }, { request: { warrantyMonths: 12 } }, now);
    expect(legacy.endsAt?.toISOString()).toBe("2027-06-01T00:00:00.000Z");
    expect(legacy.active).toBe(true);
    const ended = warrantyOf({ status: "completed", warrantyMonths: 3, warrantyEndsAt: new Date("2026-12-01T00:00:00Z"), endDate: null }, null, now);
    expect(ended).toMatchObject({ active: false, daysLeft: 0 });
    const running = warrantyOf({ status: "in_progress", warrantyMonths: null, warrantyEndsAt: null, endDate: null }, { request: { warrantyMonths: 12 } }, now);
    expect(running).toMatchObject({ months: 12, endsAt: null, active: false });
  });
});
