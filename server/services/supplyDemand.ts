/**
 * Supply and demand map for staff: for each category × emirate where requests were posted in a period, how many
 * requests, how many got an offer, how long the first offer took, and how many providers could receive them
 * (the same coverage rule as matching: the provider's specialty is the request's category, one above it or one under
 * it, and the provider serves that emirate). Gaps show where to recruit or speed up verification before launch.
 */
import { sql } from "drizzle-orm";
import type { DbOrTx } from "./core";
import { loadMatchData, type MatchData } from "./requests";

export type DemandRequest = { id: string; categoryId: string | null; emirateCode: string | null; publishedAt: Date; firstOfferAt: Date | null; ended: boolean };
export type SupplyCell = {
  categoryId: string; emirateCode: string; requests: number; withOffer: number; endedNoOffer: number;
  medianFirstOfferHours: number | null; verifiedProviders: number; pendingProviders: number;
  level: "gap" | "thin" | "ok";
};

const median = (xs: number[]) => {
  if (!xs.length) return null;
  const a = [...xs].sort((x, y) => x - y);
  return a.length % 2 ? a[(a.length - 1) / 2] : (a[a.length / 2 - 1] + a[a.length / 2]) / 2;
};

/** Whether the cell is a gap (nobody can serve it, or most requests end with no offer), thin, or fine. */
export function levelOf(c: Pick<SupplyCell, "requests" | "withOffer" | "endedNoOffer" | "verifiedProviders" | "medianFirstOfferHours">): SupplyCell["level"] {
  if (c.verifiedProviders === 0) return "gap";
  const decided = c.withOffer + c.endedNoOffer;
  if (decided >= 2 && c.endedNoOffer / decided >= 0.5) return "gap";
  if (c.verifiedProviders < 3 || c.requests / c.verifiedProviders >= 3 || (c.medianFirstOfferHours ?? 0) > 24 || (c.requests >= 2 && c.withOffer / c.requests < 0.5)) return "thin";
  return "ok";
}

/** Pure: builds the cells from requests and the matching data. */
export function buildSupplyDemand(reqs: DemandRequest[], data: Pick<MatchData, "allCats" | "providers" | "cats" | "areas">): SupplyCell[] {
  const cells = new Map<string, DemandRequest[]>();
  for (const r of reqs) {
    if (!r.categoryId || !r.emirateCode) continue;
    const k = `${r.categoryId}|${r.emirateCode}`;
    cells.set(k, [...(cells.get(k) ?? []), r]);
  }
  const out: SupplyCell[] = [];
  for (const [k, rs] of cells) {
    const [categoryId, emirateCode] = k.split("|");
    const cat = data.allCats.find((c) => c.id === categoryId);
    const related = new Set(cat ? data.allCats.filter((c) => c.id === cat.id || cat.path.startsWith(c.path + ".") || c.path.startsWith(cat.path + ".")).map((c) => c.id) : [categoryId]);
    const serving = data.providers.filter((p) =>
      data.cats.some((c) => c.providerProfileId === p.id && related.has(c.categoryId)) &&
      data.areas.some((a) => a.providerProfileId === p.id && a.emirateCode === emirateCode));
    const withOffer = rs.filter((r) => r.firstOfferAt).length;
    const cell = {
      categoryId, emirateCode, requests: rs.length, withOffer,
      endedNoOffer: rs.filter((r) => !r.firstOfferAt && r.ended).length,
      medianFirstOfferHours: median(rs.filter((r) => r.firstOfferAt).map((r) => Math.max(0, (r.firstOfferAt!.getTime() - r.publishedAt.getTime()) / 3_600_000))),
      verifiedProviders: serving.filter((p) => p.verificationStatus === "verified").length,
      pendingProviders: serving.filter((p) => p.verificationStatus === "pending" || p.verificationStatus === "needs_information").length,
    };
    out.push({ ...cell, medianFirstOfferHours: cell.medianFirstOfferHours === null ? null : Math.round(cell.medianFirstOfferHours * 10) / 10, level: levelOf(cell) });
  }
  const rank = { gap: 0, thin: 1, ok: 2 } as const;
  return out.sort((a, b) => rank[a.level] - rank[b.level] || b.requests - a.requests);
}

const rows = (r: unknown) => (r as [Array<Record<string, unknown>>])[0];

export async function supplyDemand(d: DbOrTx, days: number) {
  const since = days > 0 ? new Date(Date.now() - days * 86_400_000) : new Date(0);
  const raw = rows(await d.execute(sql`
    SELECT r.id, r.categoryId, r.emirateCode, COALESCE(r.publishedAt, r.createdAt) AS publishedAt,
      r.status IN ('cancelled','expired','closed','no_award') AS ended,
      (SELECT MIN(o.submittedAt) FROM quotations o WHERE o.requestId = r.id AND o.submittedAt IS NOT NULL AND o.status <> 'draft') AS firstOfferAt
    FROM service_requests r
    WHERE r.status NOT IN ('draft','pending_approval') AND r.visibility <> 'invited' AND COALESCE(r.publishedAt, r.createdAt) >= ${since}
    ORDER BY publishedAt DESC LIMIT 5000`));
  const reqs: DemandRequest[] = raw.map((x) => ({
    id: String(x.id), categoryId: (x.categoryId as string) ?? null, emirateCode: (x.emirateCode as string) ?? null,
    publishedAt: new Date(x.publishedAt as string), firstOfferAt: x.firstOfferAt ? new Date(x.firstOfferAt as string) : null, ended: Boolean(Number(x.ended)),
  }));
  const data = await loadMatchData(d);
  const cells = buildSupplyDemand(reqs, data);
  // emirate totals (distinct verified providers serving each emirate, whatever the category)
  const emirates = [...new Set([...reqs.map((r) => r.emirateCode).filter(Boolean) as string[], ...data.areas.map((a) => a.emirateCode)])].map((code) => {
    const rs = reqs.filter((r) => r.emirateCode === code);
    const verified = new Set(data.areas.filter((a) => a.emirateCode === code).map((a) => a.providerProfileId).filter((id) => data.providers.find((p) => p.id === id)?.verificationStatus === "verified"));
    return { emirateCode: code, requests: rs.length, withOffer: rs.filter((r) => r.firstOfferAt).length, verifiedProviders: verified.size };
  }).sort((a, b) => b.requests - a.requests);
  return {
    days, totalRequests: reqs.length,
    gaps: cells.filter((c) => c.level === "gap").length, thin: cells.filter((c) => c.level === "thin").length,
    cells: cells.slice(0, 60), emirates,
  };
}
