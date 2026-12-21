import { formatWait, median } from "./verificationWait";

/**
 * How quickly a provider usually answers, from real activity only:
 * - replies: buyer message → the provider's next message in the same conversation (last 90 days);
 * - offers: request published → the provider's first offer (the counters kept on the provider profile).
 * Below RESPONSE_MIN_SAMPLES nothing is claimed: no badge, no guess.
 */
export const RESPONSE_MIN_SAMPLES = 3;
export const RESPONSE_FAST_HOURS = 2;
export const REPLY_WINDOW_DAYS = 90;

export type ResponseStats = { replyHours: number | null; replySamples: number; offerHours: number | null; offerSamples: number };
export type ResponseTier = "fast" | "day" | "slow";

export function typicalHours(samples: number[]): number | null {
  return samples.length >= RESPONSE_MIN_SAMPLES ? median(samples) : null;
}

export function responseTier(hours: number | null): ResponseTier | null {
  if (hours == null) return null;
  return hours <= RESPONSE_FAST_HOURS ? "fast" : hours <= 24 ? "day" : "slow";
}

/** Rounded up for display: never promise faster than measured. "خلال 3 ساعات"، "خلال يومين". */
export function displayHours(hours: number): number {
  if (hours <= 1) return 1;
  if (hours < 24) return Math.ceil(hours);
  return Math.ceil(hours / 24) * 24;
}

export function formatWithin(hours: number, locale: "ar" | "en"): string {
  const t = formatWait(displayHours(hours), locale, "gen");
  return locale === "ar" ? `خلال ${t.replace(/^ساعة واحدة$/, "ساعة").replace(/^يوم واحد$/, "يوم")}` : `within ${t.replace(/^1 h$/, "an hour").replace(/^1 day$/, "a day")}`;
}

type Msg = { conversationId: string; senderUserId: number | null; createdAt: Date };

/**
 * Reply delays (hours) for one provider: each run of messages from others is answered by the provider's next message.
 * System messages (no sender) are skipped. Unanswered runs are not counted (no reply yet is not a measured time).
 */
export function replyDelays(messages: Msg[], providerUserId: number): number[] {
  const byConv = new Map<string, Msg[]>();
  for (const m of messages) {
    if (m.senderUserId == null) continue;
    const list = byConv.get(m.conversationId) ?? [];
    list.push(m);
    byConv.set(m.conversationId, list);
  }
  const out: number[] = [];
  for (const list of byConv.values()) {
    list.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
    let waitingSince: number | null = null;
    for (const m of list) {
      if (m.senderUserId === providerUserId) {
        if (waitingSince != null) out.push(Math.max(0, (m.createdAt.getTime() - waitingSince) / 3600_000));
        waitingSince = null;
      } else if (waitingSince == null) waitingSince = m.createdAt.getTime();
    }
  }
  return out;
}
