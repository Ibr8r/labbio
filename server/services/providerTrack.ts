/** Track records for the providers behind a set of offers (the competition profile: person + company). */
import { and, eq, inArray, sql } from "drizzle-orm";
import * as s from "../../drizzle/schema";
import { computeTrack, type ProviderTrack } from "@shared/providerTrack";
import type { DbOrTx } from "./core";

export type TrackKey = { userId: number; orgId: string | null };
export const trackKey = (k: TrackKey) => `${k.userId}:${k.orgId ?? ""}`;

export async function providerTracksFor(d: DbOrTx, keys: TrackKey[]): Promise<Map<string, ProviderTrack>> {
  const out = new Map<string, ProviderTrack>();
  const userIds = [...new Set(keys.map((k) => k.userId))];
  if (!userIds.length) return out;
  const projects = await d.select({ id: s.projects.id, userId: s.projects.providerUserId, orgId: s.projects.providerOrgId, status: s.projects.status, endDate: s.projects.endDate })
    .from(s.projects).where(and(inArray(s.projects.providerUserId, userIds), inArray(s.projects.status, ["completed", "cancelled", "disputed"])));
  const done = projects.filter((p) => p.status === "completed").map((p) => p.id);
  // delivered = the last accepted delivery receipt, else the last completed milestone
  const receipts = done.length ? await d.select({ projectId: s.deliveryReceipts.projectId, at: sql<Date>`MAX(${s.deliveryReceipts.acceptedAt})` }).from(s.deliveryReceipts)
    .where(and(inArray(s.deliveryReceipts.projectId, done), eq(s.deliveryReceipts.status, "accepted"))).groupBy(s.deliveryReceipts.projectId) : [];
  const miles = done.length ? await d.select({ projectId: s.milestones.projectId, at: sql<Date>`MAX(${s.milestones.completedAt})` }).from(s.milestones)
    .where(inArray(s.milestones.projectId, done)).groupBy(s.milestones.projectId) : [];
  const deliveredAt = new Map<string, Date>();
  for (const m of miles) if (m.at) deliveredAt.set(m.projectId, new Date(m.at));
  for (const r of receipts) if (r.at) deliveredAt.set(r.projectId, new Date(r.at));
  // disputes decided for the buyer, counted against the account that ran the project
  const lost = await d.select({ userId: s.projects.providerUserId, orgId: s.projects.providerOrgId, n: sql<number>`COUNT(*)` }).from(s.disputes)
    .innerJoin(s.projects, eq(s.projects.id, s.disputes.projectId))
    .where(and(inArray(s.projects.providerUserId, userIds), eq(s.disputes.status, "resolved_buyer"))).groupBy(s.projects.providerUserId, s.projects.providerOrgId);
  for (const k of keys) {
    const key = trackKey(k);
    if (out.has(key)) continue;
    const mine = projects.filter((p) => p.userId === k.userId && (p.orgId ?? null) === (k.orgId ?? null));
    out.set(key, computeTrack(mine.map((p) => ({ status: p.status, endDate: p.endDate, deliveredAt: deliveredAt.get(p.id) ?? null })), Number(lost.find((l) => l.userId === k.userId && (l.orgId ?? null) === (k.orgId ?? null))?.n ?? 0)));
  }
  return out;
}

