/** MWV-N8: the twice-daily signing reminder slots (UAE time) and the last-day notice. */
import { describe, expect, it } from "vitest";
import { signingDeadline, signingOverdue, signingReminderSlot } from "./signingDeadline";

const uae = (day: string, hour: number) => new Date(`${day}T${String(hour - 4).padStart(2, "0")}:00:00Z`); // UTC+4
const issued = uae("2026-12-28", 8);

describe("signing reminders", () => {
  it("morning from 09:00 and evening from 18:00 UAE, one key per slot", () => {
    expect(signingReminderSlot(issued, uae("2026-12-29", 7))).toBeNull();
    expect(signingReminderSlot(issued, uae("2026-12-29", 9))?.key).toBe("2026-12-29-am");
    expect(signingReminderSlot(issued, uae("2026-12-29", 13))?.key).toBe("2026-12-29-am");
    expect(signingReminderSlot(issued, uae("2026-12-29", 18))?.key).toBe("2026-12-29-pm");
    expect(signingReminderSlot(issued, uae("2026-12-29", 23))?.key).toBe("2026-12-29-pm");
  });
  it("not in the first two hours after issue, nor after the deadline", () => {
    expect(signingReminderSlot(issued, uae("2026-12-28", 9))).toBeNull();
    expect(signingReminderSlot(issued, uae("2026-12-28", 10))?.key).toBe("2026-12-28-am");
    expect(signingReminderSlot(issued, new Date(signingDeadline(issued).getTime() + 1000))).toBeNull();
  });
  it("the last day says how many hours are left", () => {
    expect(signingReminderSlot(issued, uae("2026-12-29", 18))?.lastDay).toBe(false);
    expect(signingReminderSlot(issued, uae("2026-12-30", 9))).toMatchObject({ lastDay: true, hoursLeft: 23 });
    const last = signingReminderSlot(issued, uae("2026-12-30", 18));
    expect(last).toMatchObject({ key: "2026-12-30-pm", lastDay: true, hoursLeft: 14 });
  });
  it("overdue only when not signed by both", () => {
    const late = new Date(signingDeadline(issued).getTime() + 1);
    expect(signingOverdue({ issuedAt: issued, buyerSignedAt: issued, providerSignedAt: null }, late)).toBe(true);
    expect(signingOverdue({ issuedAt: issued, buyerSignedAt: issued, providerSignedAt: issued }, late)).toBe(false);
  });
});
