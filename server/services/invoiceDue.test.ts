import { describe, expect, it } from "vitest";
import { dueStage } from "../../shared/invoiceDue";

const now = new Date("2026-12-20T08:00:00Z");
const at = (h: number) => new Date(now.getTime() + h * 3_600_000);

describe("invoice due stages", () => {
  it("is quiet without a due date or more than three days ahead", () => {
    expect(dueStage(null, now)).toBeNull();
    expect(dueStage(at(24 * 3 + 1), now)).toBeNull();
  });
  it("reminds within three days, counting whole days left", () => {
    expect(dueStage(at(72), now)).toEqual({ kind: "soon", daysLeft: 3 });
    expect(dueStage(at(2), now)).toEqual({ kind: "soon", daysLeft: 1 });
  });
  it("turns overdue once passed, then names the last late reminder point reached", () => {
    expect(dueStage(at(0), now)).toEqual({ kind: "overdue" });
    expect(dueStage(at(-24 * 6), now)).toEqual({ kind: "overdue" });
    expect(dueStage(at(-24 * 7), now)).toEqual({ kind: "late", days: 7 });
    expect(dueStage(at(-24 * 20), now)).toEqual({ kind: "late", days: 14 });
    expect(dueStage(at(-24 * 90), now)).toEqual({ kind: "late", days: 30 });
  });
});
