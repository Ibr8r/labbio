import { describe, expect, it } from "vitest";
import { dayToStored, uaeDay } from "../../shared/dateOnly";

describe("calendar dates (B2: licence date must not move)", () => {
  it("keeps the same day through any number of read → save cycles", () => {
    let stored = dayToStored("2028-12-31");
    for (let i = 0; i < 5; i++) stored = dayToStored(uaeDay(stored));
    expect(uaeDay(stored)).toBe("2028-12-31");
    expect(stored.toISOString()).toBe("2028-12-31T12:00:00.000Z");
  });
  it("reads an older row saved at UAE midnight (20:00 UTC the day before) as the intended day", () => {
    expect(uaeDay(new Date("2028-12-30T20:00:00.000Z"))).toBe("2028-12-31");
    expect(dayToStored(new Date("2028-12-30T20:00:00.000Z")).toISOString()).toBe("2028-12-31T12:00:00.000Z");
  });
  it("noon UTC is the same calendar day from UTC-11 to UTC+11", () => {
    const d = dayToStored("2027-03-01");
    for (const tz of ["Pacific/Pago_Pago", "America/New_York", "UTC", "Asia/Dubai", "Asia/Tokyo", "Pacific/Noumea"]) {
      expect(new Intl.DateTimeFormat("en-CA", { timeZone: tz }).format(d)).toBe("2027-03-01");
    }
  });
  it("empty and invalid values", () => {
    expect(uaeDay(null)).toBe("");
    expect(uaeDay("not a date")).toBe("");
    expect(Number.isNaN(dayToStored("").getTime())).toBe(true);
  });
});
