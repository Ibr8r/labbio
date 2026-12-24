/**
 * Sends one SMS. Providers:
 * - "twilio": Twilio Programmable Messaging REST API (no SDK). Uses TWILIO_MESSAGING_SERVICE_SID
 *   when set (recommended in the UAE, where a registered alphanumeric sender ID is required), else SMS_FROM.
 * - "log": writes the message to the server log. For local development only; refused in production.
 * Tests swap the sender with setSmsSenderForTests.
 */
import { ENV } from "../../_core/env";

export type SmsMessage = { to: string; body: string };
export type SmsSender = { send(m: SmsMessage): Promise<{ id?: string }> };

export class SmsSendError extends Error {
  constructor(message: string, readonly permanent: boolean) {
    super(message);
  }
}

let testSender: SmsSender | null = null;
/** Integration tests only: capture messages instead of calling a provider. */
export function setSmsSenderForTests(sender: SmsSender | null) {
  testSender = sender;
}

const isProduction = () => process.env.NODE_ENV === "production" || process.env.APP_ENV === "production";

export function missingSmsSettings(): string[] {
  if (testSender) return [];
  const missing: string[] = [];
  if (!ENV.otpSecret) missing.push("OTP_SECRET or SESSION_SECRET");
  const p = ENV.smsProvider;
  if (p === "twilio") {
    if (!ENV.twilioAccountSid) missing.push("TWILIO_ACCOUNT_SID");
    if (!ENV.twilioAuthToken) missing.push("TWILIO_AUTH_TOKEN");
    if (!ENV.twilioMessagingServiceSid && !ENV.smsFrom) missing.push("TWILIO_MESSAGING_SERVICE_SID or SMS_FROM");
  } else if (p === "log") {
    if (isProduction()) missing.push("SMS_PROVIDER=twilio (the log provider is for development only)");
  } else {
    missing.push("SMS_PROVIDER");
  }
  return missing;
}

export function smsSendingConfigured(): boolean {
  return missingSmsSettings().length === 0;
}

const twilioSender: SmsSender = {
  async send({ to, body }) {
    const form = new URLSearchParams({ To: to, Body: body });
    if (ENV.twilioMessagingServiceSid) form.set("MessagingServiceSid", ENV.twilioMessagingServiceSid);
    else form.set("From", ENV.smsFrom);
    const sid = encodeURIComponent(ENV.twilioAccountSid);
    let res: Response;
    try {
      res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json`, {
        method: "POST",
        headers: {
          Authorization: `Basic ${Buffer.from(`${ENV.twilioAccountSid}:${ENV.twilioAuthToken}`).toString("base64")}`,
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: form,
        signal: AbortSignal.timeout(10_000),
      });
    } catch (e) {
      throw new SmsSendError(`twilio_unreachable: ${(e as Error).name}`, false);
    }
    const json = (await res.json().catch(() => ({}))) as { sid?: string; code?: number; message?: string };
    if (!res.ok) {
      // 4xx other than 429 is a request problem (bad number, unregistered sender...): retrying won't help.
      throw new SmsSendError(`twilio_${res.status}${json.code ? `_${json.code}` : ""}`, res.status >= 400 && res.status < 500 && res.status !== 429);
    }
    return { id: json.sid };
  },
};

const logSender: SmsSender = {
  async send({ to, body }) {
    console.info(`[SMS:log] to ${to}: ${body}`);
    return {};
  },
};

export async function sendSms(m: SmsMessage): Promise<{ id?: string }> {
  if (testSender) return testSender.send(m);
  const missing = missingSmsSettings();
  if (missing.length) throw new SmsSendError(`sms_not_configured: missing ${missing.join(", ")}`, true);
  return (ENV.smsProvider === "twilio" ? twilioSender : logSender).send(m);
}

/* ------------------------------------------------------------ WhatsApp */
/**
 * WhatsApp alerts (Twilio): business-started messages must use a template Meta approved, so the message is the
 * template TWILIO_WHATSAPP_CONTENT_SID filled with {{1}} = the alert text and {{2}} = the link.
 */
export type WhatsAppMessage = { to: string; text: string; link: string };
export type WhatsAppSender = { send(m: WhatsAppMessage): Promise<{ id?: string }> };
let testWhatsApp: WhatsAppSender | null = null;
export function setWhatsAppSenderForTests(sender: WhatsAppSender | null) {
  testWhatsApp = sender;
}

export function whatsAppSendingConfigured(): boolean {
  if (testWhatsApp) return true;
  return Boolean(ENV.twilioAccountSid && ENV.twilioAuthToken && ENV.twilioWhatsAppFrom && ENV.twilioWhatsAppContentSid);
}

export async function sendWhatsApp(m: WhatsAppMessage): Promise<{ id?: string }> {
  if (testWhatsApp) return testWhatsApp.send(m);
  if (!whatsAppSendingConfigured()) throw new SmsSendError("whatsapp_not_configured", true);
  const from = ENV.twilioWhatsAppFrom.startsWith("whatsapp:") ? ENV.twilioWhatsAppFrom : `whatsapp:${ENV.twilioWhatsAppFrom}`;
  const form = new URLSearchParams({ To: `whatsapp:${m.to}`, From: from, ContentSid: ENV.twilioWhatsAppContentSid, ContentVariables: JSON.stringify({ 1: m.text, 2: m.link }) });
  const sid = encodeURIComponent(ENV.twilioAccountSid);
  let res: Response;
  try {
    res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json`, {
      method: "POST",
      headers: { Authorization: `Basic ${Buffer.from(`${ENV.twilioAccountSid}:${ENV.twilioAuthToken}`).toString("base64")}`, "Content-Type": "application/x-www-form-urlencoded" },
      body: form,
      signal: AbortSignal.timeout(10_000),
    });
  } catch (e) {
    throw new SmsSendError(`twilio_unreachable: ${(e as Error).name}`, false);
  }
  const json = (await res.json().catch(() => ({}))) as { sid?: string; code?: number };
  if (!res.ok) throw new SmsSendError(`twilio_wa_${res.status}${json.code ? `_${json.code}` : ""}`, res.status >= 400 && res.status < 500 && res.status !== 429);
  return { id: json.sid };
}
