/**
 * Important events by SMS or WhatsApp, for people who choose it (Notification settings → «التنبيه بالرسائل»).
 *
 * Only a short list of events that need a quick answer is sent (TEXT_EVENTS); everything else stays in-app and email.
 * Each person picks one channel (or none, the default) and needs a verified phone. Nothing is sent:
 * - when the channel's provider is not set up (SMS: SMS_PROVIDER=twilio + keys; WhatsApp: TWILIO_WHATSAPP_FROM and an
 *   approved template TWILIO_WHATSAPP_CONTENT_SID): the choice is kept and works once the owner sets it up;
 * - to demo accounts, inactive accounts, or more than DAILY_CAP times a day per person;
 * - at night: between 22:00 and 08:00 UAE time the message waits until 08:00.
 */
import { and, eq, gte, inArray, sql } from "drizzle-orm";
import * as s from "../../drizzle/schema";
import { ENV } from "../_core/env";
import { sendSms, sendWhatsApp, smsSendingConfigured, SmsSendError, whatsAppSendingConfigured } from "./sms/send";
import type { DbOrTx } from "./core";

export const TEXT_EVENT = "text.notification";
export type TextChannel = "sms" | "whatsapp";

/** The events worth a text message, with the label shown in settings. */
export const TEXT_EVENTS: Record<string, { ar: string; en: string }> = {
  "quote.new": { ar: "وصول عرض جديد على طلبك", en: "A new offer on your request" },
  "award.won": { ar: "فوز عرضك بالترسية", en: "Your offer won the award" },
  "request.emergency": { ar: "طلب عاجل في خدماتك ومنطقتك (للمزوّدين)", en: "An urgent request in your services and area (providers)" },
  "visit.reminder": { ar: "تذكير بزيارة معاينة قريبة", en: "Reminder of an upcoming site visit" },
  "invoice.issued": { ar: "فاتورة جديدة صادرة لك", en: "A new invoice issued to you" },
  "payment_stage.due": { ar: "دفعة مستحقة في مشروعك", en: "A payment due in your project" },
  "approval.needed": { ar: "طلب ينتظر موافقتك (الشركات)", en: "A request awaiting your approval (companies)" },
};

export const DAILY_CAP = 10;
export const isTextEvent = (type: string) => Object.prototype.hasOwnProperty.call(TEXT_EVENTS, type);

const prefsOf = (v: unknown) => (v && typeof v === "object" ? v : {}) as Record<string, unknown>;
/** Stored in user_settings.notifPrefs as booleans ("text.sms" / "text.whatsapp"); at most one is on. */
export function textChannelOf(notifPrefs: unknown): TextChannel | null {
  const p = prefsOf(notifPrefs);
  return p["text.whatsapp"] === true ? "whatsapp" : p["text.sms"] === true ? "sms" : null;
}
export function withTextChannel(notifPrefs: unknown, channel: TextChannel | null): Record<string, unknown> {
  return { ...prefsOf(notifPrefs), "text.sms": channel === "sms", "text.whatsapp": channel === "whatsapp" };
}

export const channelReady = (c: TextChannel) => (c === "sms" ? smsSendingConfigured() : whatsAppSendingConfigured());

/** 22:00–08:00 UAE time: the next 08:00 UAE time, else null. */
export function quietUntil(now = new Date()): Date | null {
  const uae = new Date(now.getTime() + 4 * 3600_000); // UAE is UTC+4 all year
  const h = uae.getUTCHours();
  if (h >= 8 && h < 22) return null;
  const morning = new Date(Date.UTC(uae.getUTCFullYear(), uae.getUTCMonth(), uae.getUTCDate(), 8, 0, 0) - 4 * 3600_000);
  return h >= 22 ? new Date(morning.getTime() + 86_400_000) : morning;
}

/** The text sent: brand, the notification title in the person's language, and the link. */
export function textBody(locale: "ar" | "en", title: string, link: string | null): { text: string; link: string } {
  const url = link ? (/^https?:\/\//.test(link) ? link : `${ENV.appBaseUrl}${link.startsWith("/") ? "" : "/"}${link}`) : ENV.appBaseUrl;
  const text = `${locale === "ar" ? "لبيبد" : "LabiBid"}: ${title.slice(0, 120)}`;
  return { text, link: url };
}

/** Called from notify(): queue a text for the new important notifications whose recipients chose a channel. */
export async function queueTextAlerts(tx: DbOrTx, created: Array<{ id: string; userId: number; type: string }>, enqueue: (tx: DbOrTx, type: string, aggregateType: string, aggregateId: string, payload: Record<string, unknown>, dedupeKey?: string) => Promise<void>) {
  const wanted = created.filter((r) => isTextEvent(r.type));
  if (!wanted.length) return;
  const rows = await tx.select({ userId: s.userSettings.userId, notifPrefs: s.userSettings.notifPrefs }).from(s.userSettings).where(inArray(s.userSettings.userId, [...new Set(wanted.map((r) => r.userId))]));
  const chosen = new Set(rows.filter((r) => textChannelOf(r.notifPrefs)).map((r) => r.userId));
  for (const r of wanted) if (chosen.has(r.userId)) await enqueue(tx, TEXT_EVENT, "notification", r.id, { notificationId: r.id, userId: r.userId }, `text:${r.id}`);
}

type Outcome = { ok: true; note?: string } | { ok: false; reason: string; permanent?: boolean } | { deferUntil: Date; note: string };

/** Deliver one queued text (outbox worker). Everything is re-checked at send time. */
export async function deliverTextAlert(d: DbOrTx, payload: Record<string, unknown>, now = new Date()): Promise<Outcome> {
  const n = (await d.select().from(s.notifications).where(eq(s.notifications.id, String(payload.notificationId ?? ""))).limit(1))[0];
  if (!n) return { ok: true, note: "skipped: notification no longer exists" };
  const user = (await d.select().from(s.users).where(eq(s.users.id, n.userId)).limit(1))[0];
  if (!user || user.status !== "active") return { ok: true, note: "skipped: recipient is not active" };
  if (user.loginMethod === "demo") return { ok: true, note: "skipped: demo account" };
  if (!user.phone || !user.phoneVerifiedAt) return { ok: true, note: "skipped: no verified phone" };
  const settings = (await d.select().from(s.userSettings).where(eq(s.userSettings.userId, user.id)).limit(1))[0];
  const channel = textChannelOf(settings?.notifPrefs);
  if (!channel) return { ok: true, note: "skipped: recipient turned text alerts off" };
  if (!channelReady(channel)) return { ok: true, note: `skipped: ${channel} is not set up on the platform` };
  const later = quietUntil(now);
  if (later) return { deferUntil: later, note: "night: waits until 08:00 UAE time" };
  const sent = await d.select({ n: sql<number>`count(*)` }).from(s.outboxEvents)
    .where(and(eq(s.outboxEvents.type, TEXT_EVENT), eq(s.outboxEvents.status, "done"), gte(s.outboxEvents.processedAt, new Date(now.getTime() - 86_400_000)), sql`JSON_EXTRACT(${s.outboxEvents.payload}, '$.userId') = ${user.id}`, sql`${s.outboxEvents.lastError} IS NULL`));
  if (Number(sent[0]?.n ?? 0) >= DAILY_CAP) return { ok: true, note: "skipped: daily limit reached" };
  const locale = settings?.locale === "en" ? "en" : "ar";
  const body = textBody(locale, locale === "en" ? n.titleEn : n.titleAr, n.link);
  try {
    if (channel === "sms") await sendSms({ to: user.phone, body: `${body.text}\n${body.link}` });
    else await sendWhatsApp({ to: user.phone, text: body.text, link: body.link });
    return { ok: true };
  } catch (e) {
    return { ok: false, reason: e instanceof SmsSendError ? e.message : `send_failed: ${(e as Error).name}`, permanent: e instanceof SmsSendError ? e.permanent : false };
  }
}
