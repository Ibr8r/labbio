import { inArray, sql } from "drizzle-orm";
import * as s from "../../drizzle/schema";
import { positionOf, type OfferPosition } from "@shared/offerPosition";
import type { DbOrTx } from "./core";

/** Positions for the given offers among their requests' offers (sent ones: not drafts or withdrawn). Auctions are left out. */
export async function offerPositions(d: DbOrTx, requestIds: string[]): Promise<(quoteId: string) => OfferPosition | null> {
  const ids = [...new Set(requestIds)];
  if (!ids.length) return () => null;
  const rows = await d.select({ id: s.quotations.id, requestId: s.quotations.requestId, total: s.quotations.grandTotal, days: s.quotations.timelineDays, currency: s.quotations.currency })
    .from(s.quotations).innerJoin(s.serviceRequests, sql`${s.serviceRequests.id} = ${s.quotations.requestId}`)
    .where(sql`${inArray(s.quotations.requestId, ids)} AND ${s.quotations.status} NOT IN ('draft','withdrawn') AND ${s.serviceRequests.competitionMode} <> 'auction'`);
  const byReq = new Map<string, Array<{ id: string; total: number; days: number | null; currency: string }>>();
  for (const r of rows) byReq.set(r.requestId, [...(byReq.get(r.requestId) ?? []), { id: r.id, total: Number(r.total), days: r.days ?? null, currency: r.currency }]);
  const byQuote = new Map(rows.map((r) => [r.id, r.requestId]));
  return (quoteId) => {
    const req = byQuote.get(quoteId);
    if (!req) return null;
    const all = byReq.get(req)!;
    return positionOf(all.find((o) => o.id === quoteId)!, all);
  };
}
