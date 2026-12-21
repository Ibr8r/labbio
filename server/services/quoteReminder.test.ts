import { describe, expect, it } from "vitest";
import { hoursLeft, quoteReminderWindow, viewerIsDue } from "../../shared/quoteReminder";

const H = 3600_000;
const now = new Date("2026-12-21T10:00:00Z").getTime();

describe("quote reminder timing", () => {
  it("only in the last 24 hours, and not in the last 30 minutes", () => {
    expect(quoteReminderWindow(new Date(now + 30 * H), now)).toBe(false);
    expect(quoteReminderWindow(new Date(now + 24 * H), now)).toBe(true);
    expect(quoteReminderWindow(new Date(now + 2 * H), now)).toBe(true);
    expect(quoteReminderWindow(new Date(now + 20 * 60_000), now)).toBe(false);
    expect(quoteReminderWindow(new Date(now - H), now)).toBe(false);
    expect(quoteReminderWindow(null, now)).toBe(false);
  });
  it("leaves alone someone who opened the request in the last 2 hours", () => {
    expect(viewerIsDue(new Date(now - H), now)).toBe(false);
    expect(viewerIsDue(new Date(now - 2 * H), now)).toBe(true);
    expect(viewerIsDue(null, now)).toBe(false);
  });
  it("hours left rounds down, at least 1", () => {
    expect(hoursLeft(new Date(now + 5.9 * H), now)).toBe(5);
    expect(hoursLeft(new Date(now + 40 * 60_000), now)).toBe(1);
  });
});
