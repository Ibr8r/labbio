import { describe, expect, it } from "vitest";
import { computeTrack } from "@shared/providerTrack";

const day = 86400_000;
const at = (n: number) => new Date(Date.UTC(2026, 0, 1) + n * day);

describe("provider track record", () => {
  it("shows no rates before three finished projects", () => {
    expect(computeTrack([{ status: "completed", endDate: at(10), deliveredAt: at(9) }, { status: "cancelled", endDate: at(10), deliveredAt: null }], 0))
      .toEqual({ completed: 1, closed: 2, completionPct: null, onTimePct: null, onTimeSamples: 1, disputesLost: 0 });
  });

  it("counts completion over closed projects and on time with a one-day grace", () => {
    const t = computeTrack([
      { status: "completed", endDate: at(10), deliveredAt: at(10.5) }, // within the grace
      { status: "completed", endDate: at(10), deliveredAt: at(9) },
      { status: "completed", endDate: at(10), deliveredAt: at(13) }, // late
      { status: "completed", endDate: null, deliveredAt: at(3) }, // no plan: not timed
      { status: "cancelled", endDate: at(10), deliveredAt: null },
      { status: "disputed", endDate: at(10), deliveredAt: null },
      { status: "in_progress", endDate: at(10), deliveredAt: null }, // not finished: ignored
    ], 1);
    expect(t).toEqual({ completed: 4, closed: 6, completionPct: 67, onTimePct: 67, onTimeSamples: 3, disputesLost: 1 });
  });
});
