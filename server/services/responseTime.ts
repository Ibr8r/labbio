import { and, eq, gte, inArray } from "drizzle-orm";
import * as s from "../../drizzle/schema";
import type { DbOrTx } from "./core";
import { REPLY_WINDOW_DAYS, RESPONSE_MIN_SAMPLES, replyDelays, typicalHours, type ResponseStats } from "../../shared/responseTime";

/** The offer speed already kept on the provider profile (request published → first offer), as hours; null below the sample floor. */
export function offerHoursOf(p: { responseMinutesSum: number; responseCount: number } | null | undefined): number | null {
  if (!p || p.responseCount < RESPONSE_MIN_SAMPLES) return null;
  return p.responseMinutesSum / p.responseCount / 60;
}

/**
 * Response times for providers: replies measured from their messages (last 90 days), offers from the profile counters.
 * Two queries for any number of providers; providers with too little history get nulls (no badge).
 */
export async function responseStatsFor(d: DbOrTx, providers: Array<{ userId: number; responseMinutesSum: number; responseCount: number }>, now = Date.now()): Promise<Map<number, ResponseStats>> {
  const out = new Map<number, ResponseStats>();
  const ids = [...new Set(providers.map((p) => p.userId))];
  if (!ids.length) return out;
  const replySince = new Date(now - REPLY_WINDOW_DAYS * 86400_000);
  const mem = await d.select({ c: s.conversationMembers.conversationId, u: s.conversationMembers.userId })
    .from(s.conversationMembers).where(and(inArray(s.conversationMembers.userId, ids), eq(s.conversationMembers.role, "provider")));
  const convIds = [...new Set(mem.map((m) => m.c))];
  const msgs = convIds.length
    ? await d.select({ conversationId: s.messages.conversationId, senderUserId: s.messages.senderUserId, createdAt: s.messages.createdAt, type: s.messages.messageType })
      .from(s.messages).where(and(inArray(s.messages.conversationId, convIds), gte(s.messages.createdAt, replySince)))
    : [];
  const real = msgs.filter((m) => m.type !== "system");
  for (const p of providers) {
    if (out.has(p.userId)) continue;
    const mine = new Set(mem.filter((m) => m.u === p.userId).map((m) => m.c));
    const replies = replyDelays(real.filter((m) => mine.has(m.conversationId)), p.userId);
    out.set(p.userId, { replyHours: typicalHours(replies), replySamples: replies.length, offerHours: offerHoursOf(p), offerSamples: p.responseCount });
  }
  return out;
}
