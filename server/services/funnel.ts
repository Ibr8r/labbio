/**
 * The platform's conversion funnel for a period, for staff: people who signed up and how many went on to use
 * LabiBid, then the requests posted in the period and how far they got. Each stage is counted within its own
 * cohort (the same people / the same requests), so the percentages are true conversion rates.
 */
import { sql } from "drizzle-orm";
import type { DbOrTx } from "./core";

export const FUNNEL_PERIODS = [7, 30, 90, 0] as const; // 0 = since launch
export type FunnelStageKey = "signedUp" | "active" | "posted" | "gotOffer" | "awarded" | "completed";

const rows = (r: unknown) => (r as [Array<Record<string, unknown>>])[0];
const n = (v: unknown) => Number(v ?? 0);

export async function platformFunnel(d: DbOrTx, days: number) {
  const since = days > 0 ? new Date(Date.now() - days * 86400_000) : new Date(0);
  // people: not staff, not deleted
  const notStaff = sql`u.role = 'user' AND u.loginMethod <> 'deleted' AND NOT EXISTS (SELECT 1 FROM user_roles r WHERE r.userId = u.id AND r.status = 'active' AND r.role IN ('support','supervisor','super_admin'))`;
  const [people] = rows(await d.execute(sql`
    SELECT COUNT(*) AS signedUp,
      SUM(EXISTS (SELECT 1 FROM service_requests q WHERE (q.buyerUserId = u.id OR q.createdByUserId = u.id) AND q.status <> 'draft')) AS buyers,
      SUM(EXISTS (SELECT 1 FROM quotations o WHERE o.providerUserId = u.id AND o.status NOT IN ('draft'))) AS sellers,
      SUM(EXISTS (SELECT 1 FROM service_requests q WHERE (q.buyerUserId = u.id OR q.createdByUserId = u.id) AND q.status <> 'draft')
        OR EXISTS (SELECT 1 FROM quotations o WHERE o.providerUserId = u.id AND o.status NOT IN ('draft'))) AS active
    FROM users u WHERE u.createdAt >= ${since} AND ${notStaff}`));
  // requests posted in the period (by when they were published, else created)
  const [reqs] = rows(await d.execute(sql`
    SELECT COUNT(*) AS posted,
      SUM(EXISTS (SELECT 1 FROM quotations o WHERE o.requestId = r.id AND o.status NOT IN ('draft','withdrawn'))) AS gotOffer,
      SUM(r.status IN ('awarded','partially_awarded','in_progress','completed','disputed')) AS awarded,
      SUM(EXISTS (SELECT 1 FROM projects p WHERE p.requestId = r.id AND p.status = 'completed')) AS completed,
      SUM(r.status IN ('cancelled','expired','closed','no_award') AND NOT EXISTS (SELECT 1 FROM quotations o WHERE o.requestId = r.id AND o.status NOT IN ('draft','withdrawn'))) AS endedNoOffer
    FROM service_requests r WHERE r.status NOT IN ('draft','pending_approval') AND COALESCE(r.publishedAt, r.createdAt) >= ${since}`));
  // hours from publishing to the first offer, for requests of the period that got one
  const waits = rows(await d.execute(sql`
    SELECT TIMESTAMPDIFF(MINUTE, COALESCE(r.publishedAt, r.createdAt), MIN(o.submittedAt)) AS m
    FROM service_requests r JOIN quotations o ON o.requestId = r.id AND o.submittedAt IS NOT NULL AND o.status NOT IN ('draft')
    WHERE r.status NOT IN ('draft','pending_approval') AND COALESCE(r.publishedAt, r.createdAt) >= ${since}
    GROUP BY r.id`)).map((x) => Math.max(0, n(x.m))).sort((a, b) => a - b);
  const median = waits.length ? (waits.length % 2 ? waits[(waits.length - 1) / 2] : (waits[waits.length / 2 - 1] + waits[waits.length / 2]) / 2) : null;

  const stages: Array<{ key: FunnelStageKey; count: number; of: FunnelStageKey | null }> = [
    { key: "signedUp", count: n(people?.signedUp), of: null },
    { key: "active", count: n(people?.active), of: "signedUp" },
    { key: "posted", count: n(reqs?.posted), of: null },
    { key: "gotOffer", count: n(reqs?.gotOffer), of: "posted" },
    { key: "awarded", count: n(reqs?.awarded), of: "gotOffer" },
    { key: "completed", count: n(reqs?.completed), of: "awarded" },
  ];
  const byKey = new Map(stages.map((s) => [s.key, s.count]));
  const withRates = stages.map((s) => {
    const base = s.of ? byKey.get(s.of)! : null;
    return { ...s, pct: base ? Math.round((s.count / base) * 100) : null, lost: base != null ? Math.max(0, base - s.count) : null };
  });
  // the biggest drop among stages with enough to judge (at least 3 in the stage before)
  // (not "completed": an awarded project still running has not stopped anywhere)
  const drop = withRates.filter((s) => s.of && s.key !== "completed" && (byKey.get(s.of) ?? 0) >= 3 && s.pct != null).sort((a, b) => a.pct! - b.pct!)[0] ?? null;
  return {
    days,
    since: days > 0 ? since : null,
    stages: withRates,
    people: { buyers: n(people?.buyers), sellers: n(people?.sellers) },
    endedNoOffer: n(reqs?.endedNoOffer),
    firstOffer: { medianHours: median == null ? null : Math.round((median / 60) * 10) / 10, samples: waits.length },
    biggestDrop: drop ? { key: drop.key, from: drop.of!, pct: drop.pct!, lost: drop.lost! } : null,
  };
}
