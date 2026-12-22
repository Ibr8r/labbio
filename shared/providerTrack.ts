/**
 * A provider's track record, from finished projects only. Rates are shown only from MIN_SAMPLES projects,
 * so one cancelled job does not read as "50 %".
 */
export const TRACK_MIN_SAMPLES = 3;
/** a delivery accepted up to this long after the planned end still counts as on time */
export const ON_TIME_GRACE_MS = 24 * 3600_000;

export type TrackProject = { status: string; endDate: Date | null; deliveredAt: Date | null };
export type ProviderTrack = {
  completed: number;
  /** completed + cancelled + disputed */
  closed: number;
  completionPct: number | null;
  onTimePct: number | null;
  onTimeSamples: number;
  /** disputes decided for the buyer against this provider */
  disputesLost: number;
};

export function computeTrack(projects: TrackProject[], disputesLost: number): ProviderTrack {
  const completed = projects.filter((p) => p.status === "completed");
  const closed = projects.filter((p) => ["completed", "cancelled", "disputed"].includes(p.status)).length;
  const timed = completed.filter((p) => p.endDate && p.deliveredAt);
  const onTime = timed.filter((p) => p.deliveredAt!.getTime() <= p.endDate!.getTime() + ON_TIME_GRACE_MS).length;
  return {
    completed: completed.length,
    closed,
    completionPct: closed >= TRACK_MIN_SAMPLES ? Math.round((completed.length / closed) * 100) : null,
    onTimePct: timed.length >= TRACK_MIN_SAMPLES ? Math.round((onTime / timed.length) * 100) : null,
    onTimeSamples: timed.length,
    disputesLost,
  };
}
