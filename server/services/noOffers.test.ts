import { describe, expect, it } from "vitest";
import { noOfferAlertAt, noOfferAlertDue } from "../../shared/noOffers";

const H = 3600_000;
const t0 = new Date("2026-12-01T08:00:00Z");
const at = (h: number) => new Date(t0.getTime() + h * H);

describe("no-offer alert time", () => {
  it("is 48 hours after publishing for a long offer window", () => {
    expect(noOfferAlertAt(t0, at(24 * 7)).getTime()).toBe(at(48).getTime());
  });
  it("is half the window when that is shorter", () => {
    expect(noOfferAlertAt(t0, at(48)).getTime()).toBe(at(24).getTime());
  });
  it("is due between the alert time and the last hour before the deadline", () => {
    const deadline = at(24 * 7);
    expect(noOfferAlertDue(t0, deadline, at(47))).toBe(false);
    expect(noOfferAlertDue(t0, deadline, at(48))).toBe(true);
    expect(noOfferAlertDue(t0, deadline, at(24 * 7 - 0.5))).toBe(false);
    expect(noOfferAlertDue(null, deadline, at(60))).toBe(false);
  });
});
