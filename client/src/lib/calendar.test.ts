import { describe, expect, it } from "vitest";
import { buildIcs, googleCalendarUrl } from "./calendar";

describe("calendar export", () => {
  it("builds a valid ics with all-day dates in Dubai time, escaping and folding", () => {
    const ics = buildIcs([
      { uid: "ms-1", title: "LAB-PRJ-1 · تركيب, تشغيل; فحص", start: new Date("2026-12-31T21:00:00Z"), allDay: true },
      { uid: "wv-2", title: "Warranty visit", start: new Date("2026-12-24T06:30:00Z"), description: "line1\nline2 " + "x".repeat(120) },
    ]);
    expect(ics.startsWith("BEGIN:VCALENDAR\r\n")).toBe(true);
    expect(ics.trimEnd().endsWith("END:VCALENDAR")).toBe(true);
    // 21:00Z on Dec 31 is already Jan 1 in Dubai
    expect(ics).toContain("DTSTART;VALUE=DATE:20270101");
    expect(ics).toContain("DTEND;VALUE=DATE:20270102");
    expect(ics).toContain("DTSTART:20261224T063000Z");
    expect(ics).toContain("DTEND:20261224T073000Z");
    expect(ics).toContain("تركيب\\, تشغيل\\; فحص");
    expect(ics).toContain("line1\\nline2");
    for (const line of ics.split("\r\n")) expect(new TextEncoder().encode(line).length).toBeLessThanOrEqual(75);
    expect(ics.match(/BEGIN:VEVENT/g)).toHaveLength(2);
  });
  it("makes a Google Calendar link for one event", () => {
    const u = new URL(googleCalendarUrl({ uid: "x", title: "زيارة", start: new Date("2026-12-24T06:30:00Z") }));
    expect(u.hostname).toBe("calendar.google.com");
    expect(u.searchParams.get("dates")).toBe("20261224T063000Z/20261224T073000Z");
    expect(u.searchParams.get("text")).toBe("زيارة");
  });
});
