import { describe, expect, it } from "vitest";
import { displayHours, formatWithin, replyDelays, responseTier, typicalHours } from "../../shared/responseTime";

const at = (h: number) => new Date(Date.UTC(2026, 0, 1) + h * 3600_000);

describe("response time", () => {
  it("measures each run of buyer messages to the provider's next reply, per conversation", () => {
    const msgs = [
      { conversationId: "a", senderUserId: 1, createdAt: at(0) },
      { conversationId: "a", senderUserId: 1, createdAt: at(1) }, // same run: still counted from hour 0
      { conversationId: "a", senderUserId: 9, createdAt: at(3) }, // reply after 3h
      { conversationId: "a", senderUserId: 9, createdAt: at(4) }, // provider again: nothing pending
      { conversationId: "b", senderUserId: 2, createdAt: at(10) },
      { conversationId: "a", senderUserId: 1, createdAt: at(20) },
      { conversationId: "b", senderUserId: 9, createdAt: at(10.5) }, // reply in b after 30 min
      { conversationId: "a", senderUserId: null, createdAt: at(21) }, // system: ignored
      { conversationId: "a", senderUserId: 1, createdAt: at(22) }, // never answered: not a sample
    ];
    expect(replyDelays(msgs, 9).sort((x, y) => x - y)).toEqual([0.5, 3]);
  });

  it("claims nothing below three samples and uses the median from three", () => {
    expect(typicalHours([1, 2])).toBeNull();
    expect(typicalHours([1, 50, 2])).toBe(2);
  });

  it("tiers and rounds up so the text never promises faster than measured", () => {
    expect(responseTier(null)).toBeNull();
    expect(responseTier(1.5)).toBe("fast");
    expect(responseTier(10)).toBe("day");
    expect(responseTier(30)).toBe("slow");
    expect(displayHours(0.2)).toBe(1);
    expect(displayHours(2.1)).toBe(3);
    expect(displayHours(25)).toBe(48);
    expect(formatWithin(0.3, "ar")).toBe("خلال ساعة");
    expect(formatWithin(1.5, "ar")).toBe("خلال ساعتين");
    expect(formatWithin(4.2, "ar")).toBe("خلال 5 ساعات");
    expect(formatWithin(20, "ar")).toBe("خلال 20 ساعة");
    expect(formatWithin(30, "ar")).toBe("خلال يومين");
    expect(formatWithin(0.3, "en")).toBe("within an hour");
    expect(formatWithin(30, "en")).toBe("within 2 days");
  });
});
