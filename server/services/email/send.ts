/**
 * Delivery of one "email.notification" outbox event: load the in-app notification, re-check the
 * flag, the recipient and their preferences at send time, render it in the recipient's language and send via SMTP.
 */
import crypto from "node:crypto";
import { eq } from "drizzle-orm";
import nodemailer, { type Transporter } from "nodemailer";
import * as s from "../../../drizzle/schema";
import { ENV } from "../../_core/env";
import { FLAGS } from "../../domain/constants";
import { db, flagEnabled, getSettings } from "../core";
import { categoryOf, emailAllowed } from "./categories";
import { unsubscribeUrl } from "./links";
import { renderNotificationEmail } from "./template";

export const EMAIL_EVENT = "email.notification";
export const EMAIL_SETTINGS_PATH = "/account/notifications";

type MailMessage = { from: string; to: string; replyTo?: string; subject: string; text: string; html: string; headers: Record<string, string> };
type Sender = { sendMail(m: MailMessage): Promise<unknown> };

let testSender: Sender | null = null;
/** Integration tests only: capture messages instead of opening an SMTP connection. */
export function setEmailSenderForTests(sender: Sender | null) {
  testSender = sender;
}

/**
 * Demo mailbox: EMAIL_TRANSPORT=demo-mailbox keeps every message on the server (last 100, in memory) instead of
 * sending it, so sign-in codes can be tried on the demo without SMTP and without mailing anyone.
 * Refused in production and wherever demo sign-in is off.
 */
export type MailboxMessage = { id: number; at: string; to: string; subject: string; text: string };
const mailbox: MailboxMessage[] = [];
let mailboxSeq = 0;
export function demoMailboxOn(): boolean {
  const prod = process.env.NODE_ENV === "production" || process.env.APP_ENV === "production";
  return !prod && process.env.LABBIO_ENABLE_DEMO_LOGIN === "true" && (process.env.EMAIL_TRANSPORT ?? "").trim() === "demo-mailbox";
}
export function demoMailbox(): MailboxMessage[] {
  return demoMailboxOn() ? [...mailbox].reverse() : [];
}
const mailboxSender: Sender = {
  async sendMail(m) {
    mailbox.push({ id: ++mailboxSeq, at: new Date().toISOString(), to: m.to, subject: m.subject, text: m.text });
    if (mailbox.length > 100) mailbox.shift();
  },
};

let cached: { url: string; transport: Transporter } | null = null;
function sender(): Sender {
  if (testSender) return testSender;
  if (demoMailboxOn()) return mailboxSender;
  if (!cached || cached.url !== ENV.smtpUrl) cached = { url: ENV.smtpUrl, transport: nodemailer.createTransport(ENV.smtpUrl) };
  return cached.transport as unknown as Sender;
}

/** Everything needed to send is present (SMTP_URL, SMTP_FROM, APP_BASE_URL and a link-signing secret). */
export function emailSendingConfigured(): boolean {
  return Boolean((ENV.smtpUrl || testSender || demoMailboxOn()) && ENV.smtpFrom && /^https?:\/\//.test(ENV.appBaseUrl) && ENV.emailLinkSecret);
}

export function missingEmailSettings(): string[] {
  const missing: string[] = [];
  if (!ENV.smtpUrl && !testSender && !demoMailboxOn()) missing.push("SMTP_URL");
  if (!ENV.smtpFrom) missing.push("SMTP_FROM");
  if (!/^https?:\/\//.test(ENV.appBaseUrl)) missing.push("APP_BASE_URL");
  if (!ENV.emailLinkSecret) missing.push("EMAIL_LINK_SECRET or SESSION_SECRET");
  return missing;
}

const RESERVED_TLD = /\.(test|example|invalid|localhost)$/i;
const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** One-off transactional email (sign-in codes). Same SMTP settings and reserved-domain rule as notifications. */
export async function sendTransactionalEmail(m: { to: string; subject: string; text: string; html: string }): Promise<void> {
  if (!emailSendingConfigured()) throw new Error(`email_not_configured: missing ${missingEmailSettings().join(", ")}`);
  if (!EMAIL_SHAPE.test(m.to)) throw new Error("invalid_address");
  if (RESERVED_TLD.test(m.to) && !ENV.emailAllowReservedDomains && !testSender && !demoMailboxOn()) throw new Error("reserved_domain");
  await sender().sendMail({ from: ENV.smtpFrom, to: m.to, ...(ENV.emailReplyTo ? { replyTo: ENV.emailReplyTo } : {}), subject: m.subject, text: m.text, html: m.html, headers: { "Auto-Submitted": "auto-generated" } });
}

export const hashLink = (v: string) => crypto.createHash("sha1").update(v).digest("hex");

export type SendOutcome = { ok: true; note?: string } | { ok: false; reason: string; permanent: boolean };

export async function deliverNotificationEmail(payload: Record<string, unknown>): Promise<SendOutcome> {
  if (!(await flagEnabled(FLAGS.emailProvider))) return { ok: true, note: "skipped: email flag is off" };
  if (!emailSendingConfigured()) return { ok: false, reason: `email_not_configured: missing ${missingEmailSettings().join(", ")}`, permanent: false };

  const d = db();
  const n = (await d.select().from(s.notifications).where(eq(s.notifications.id, String(payload.notificationId ?? ""))).limit(1))[0];
  if (!n) return { ok: true, note: "skipped: notification no longer exists" };
  const user = (await d.select().from(s.users).where(eq(s.users.id, n.userId)).limit(1))[0];
  if (!user || user.status !== "active") return { ok: true, note: "skipped: recipient is not active" };
  if (user.loginMethod === "demo") return { ok: true, note: "skipped: demo account" };
  const to = String(user.email ?? "").trim();
  if (!EMAIL_SHAPE.test(to)) return { ok: true, note: "skipped: recipient has no valid email" };
  if (RESERVED_TLD.test(to.split("@")[1] ?? "") && !ENV.emailAllowReservedDomains) return { ok: true, note: "skipped: reserved test domain" };

  const settings = (await d.select().from(s.userSettings).where(eq(s.userSettings.userId, user.id)).limit(1))[0];
  const category = categoryOf(n.type, n.priority);
  if (!category || !emailAllowed(n.type, n.priority, settings?.notifPrefs)) return { ok: true, note: "skipped: recipient opted out" };

  const locale = settings?.locale === "en" ? "en" : "ar";
  const brand = String(((await getSettings()).brand?.name as string | undefined) ?? "LabiBid");
  const unsub = category === "account" || n.priority === "security" ? null : unsubscribeUrl(ENV.appBaseUrl, ENV.emailLinkSecret, user.id, category);
  const { emailOverrideFor } = await import("../emailTemplates");
  const override = await emailOverrideFor(n.type, locale);
  const mail = renderNotificationEmail({ locale, brand, baseUrl: ENV.appBaseUrl, notification: n, category, unsubscribeUrl: unsub, settingsPath: EMAIL_SETTINGS_PATH, override });

  const headers: Record<string, string> = { "X-Labbio-Notification": n.type, "Auto-Submitted": "auto-generated" };
  if (unsub) {
    headers["List-Unsubscribe"] = `<${unsub}>`;
    headers["List-Unsubscribe-Post"] = "List-Unsubscribe=One-Click";
  }
  try {
    await sender().sendMail({ from: ENV.smtpFrom, to, ...(ENV.emailReplyTo ? { replyTo: ENV.emailReplyTo } : {}), subject: mail.subject, text: mail.text, html: mail.html, headers });
    return { ok: true };
  } catch (e) {
    const err = e as { responseCode?: number; code?: string; message?: string };
    // 5xx from the SMTP server = the message will never be accepted (bad address, policy): do not retry
    const permanent = typeof err.responseCode === "number" && err.responseCode >= 500 && err.responseCode < 600;
    return { ok: false, reason: `smtp_error${err.responseCode ? `_${err.responseCode}` : ""}: ${String(err.message ?? err.code ?? "send failed").slice(0, 300)}`, permanent };
  }
}
