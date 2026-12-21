import { describe, expect, it } from "vitest";
import { formatWait, median, typicalReviewHours, waitHours, waitLevel } from "../../shared/verificationWait";
import { buildQueue, isLate, sortQueue } from "./verification";

const H = 3600_000;
const now = new Date("2026-12-10T12:00:00Z").getTime();
const ago = (h: number) => new Date(now - h * H);

describe("verification wait", () => {
  it("grades the wait: under 24 h fine, to 48 h due soon, after that overdue", () => {
    expect(waitLevel(waitHours(ago(5), now))).toBe("ok");
    expect(waitLevel(waitHours(ago(30), now))).toBe("warn");
    expect(waitLevel(waitHours(ago(48), now))).toBe("late");
    expect(waitLevel(null)).toBe("ok");
  });
  it("says the usual review time only from enough real reviews", () => {
    expect(typicalReviewHours([10, 20, 30, 40])).toBeNull();
    expect(typicalReviewHours([10, 20, 30, 40, 50])).toBe(30);
    expect(median([4, 1, 3, 2])).toBe(2.5);
  });
  it("writes the wait in Arabic and English, with the form Arabic takes after a preposition", () => {
    expect(formatWait(0.5, "ar")).toBe("أقل من ساعة");
    expect(formatWait(52, "ar")).toBe("يومان و4 ساعات");
    expect(formatWait(50, "ar", "gen")).toBe("يومين وساعتين");
    expect(formatWait(24 * 12 + 11, "ar")).toBe("12 يوماً و11 ساعة");
    expect(formatWait(25, "ar")).toBe("يوم واحد وساعة واحدة");
    expect(formatWait(52, "en")).toBe("2 days 4 h");
  });
  it("waits from the oldest unreviewed document, only while waiting on staff, and lists the longest wait first", () => {
    const p = (id: string, status: "pending" | "needs_information", updatedAt: Date) => ({ id, orgId: null, displayName: id, businessType: "independent", verificationStatus: status, createdAt: ago(500), updatedAt });
    const rows = buildQueue(
      [p("NEW", "pending", ago(1)), p("OLD", "pending", ago(2)), p("ASKED", "needs_information", ago(0))],
      [],
      [
        { id: "a", providerProfileId: "OLD", orgId: null, status: "pending", createdAt: ago(60) },
        { id: "b", providerProfileId: "OLD", orgId: null, status: "pending", createdAt: ago(10) },
        { id: "c", providerProfileId: "OLD", orgId: null, status: "approved", createdAt: ago(200) },
        { id: "d", providerProfileId: "NEW", orgId: null, status: "pending", createdAt: ago(3) },
      ],
    );
    const old = rows.find((r) => r.id === "OLD")!;
    expect(new Date(old.waitingSince!).getTime()).toBe(ago(60).getTime());
    expect(rows.find((r) => r.id === "ASKED")!.waitingSince).toBeNull();
    expect(sortQueue(rows, "oldest").map((r) => r.id)).toEqual(["OLD", "NEW", "ASKED"]);
    expect(sortQueue(rows, "newest").map((r) => r.id)).toEqual(["ASKED", "NEW", "OLD"]);
    expect(isLate(old, now)).toBe(true);
    expect(isLate(rows.find((r) => r.id === "NEW")!, now)).toBe(false);
  });
});
