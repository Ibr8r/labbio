// Platform values are read at use time. See the Webdev service/authentication skills.
export const ENV = {
  /** Session audience. MANUS_PROJECT_ID on Manus; "labbio" (or LABBIO_APP_ID) on independent hosting. */
  get appId() { return process.env.MANUS_PROJECT_ID || process.env.LABBIO_APP_ID || "labbio"; },
  /** Signs session cookies. SESSION_SECRET on independent hosting; MANUS_JWT_SECRET on Manus. */
  get cookieSecret() { return process.env.SESSION_SECRET || process.env.MANUS_JWT_SECRET || ""; },
  get databaseUrl() { return process.env.DATABASE_URL ?? ""; },
  get oAuthServerUrl() { return process.env.MANUS_OAUTH_API_URL ?? ""; },
  /**
   * The old Manus sign-in: on only where it is configured, and LABBIO_MANUS_LOGIN=off turns it off even then.
   * Accounts it created keep working: they sign in by email code with the same address (same id, companies, roles).
   */
  get manusLoginEnabled() { return Boolean(process.env.MANUS_OAUTH_API_URL) && (process.env.LABBIO_MANUS_LOGIN ?? "").trim().toLowerCase() !== "off"; },
  // Preserve the legacy hint when supplied; otherwise roles remain application data.
  get ownerOpenId() { return process.env.OWNER_OPEN_ID ?? ""; },
  get isProduction() { return process.env.NODE_ENV === "production"; },
  get demoLoginEnabled() { return process.env.LABBIO_ENABLE_DEMO_LOGIN === "true"; },
  get cronSecret() { return process.env.LABBIO_CRON_SECRET ?? ""; },
  get forgeApiUrl() { return process.env.MANUS_API_URL ?? ""; },
  get forgeApiKey() { return process.env.MANUS_API_KEY ?? ""; },
  /**
   * AI (smart request, voice to text): any OpenAI-compatible service — AI_API_URL (e.g. https://api.openai.com)
   * and AI_API_KEY. Falls back to the Manus gateway only where that is still configured. Without either, AI is off.
   */
  get aiApiUrl() { return process.env.AI_API_URL || process.env.MANUS_API_URL || ""; },
  get aiApiKey() { return process.env.AI_API_KEY || process.env.MANUS_API_KEY || ""; },
  // Email notifications (SMTP works with SES, SendGrid, Mailgun, Microsoft 365, ...).
  get smtpUrl() { return process.env.SMTP_URL ?? ""; },
  get smtpFrom() { return process.env.SMTP_FROM ?? ""; },
  get emailReplyTo() { return process.env.EMAIL_REPLY_TO ?? ""; },
  /** Public origin used to build links in emails, e.g. https://labibid.com (no trailing path). */
  get appBaseUrl() { return (process.env.APP_BASE_URL ?? "").replace(/\/+$/, ""); },
  /** Signs unsubscribe links. Falls back to the session secret so links work without extra setup. */
  get emailLinkSecret() { return process.env.EMAIL_LINK_SECRET || process.env.SESSION_SECRET || process.env.MANUS_JWT_SECRET || ""; },
  /** Test harness only: allow sending to reserved test domains (.test, .example, .invalid, .localhost). */
  get emailAllowReservedDomains() { return process.env.EMAIL_ALLOW_RESERVED_DOMAINS === "1"; },
  // Phone sign-in (one-time SMS codes).
  /** "twilio" in production. "log" prints codes to the server log and is refused in production. */
  get smsProvider() { return (process.env.SMS_PROVIDER ?? "").trim().toLowerCase(); },
  get twilioAccountSid() { return process.env.TWILIO_ACCOUNT_SID ?? ""; },
  get twilioAuthToken() { return process.env.TWILIO_AUTH_TOKEN ?? ""; },
  /** Registered alphanumeric sender ID or number, e.g. "labbio". Ignored when a messaging service SID is set. */
  get smsFrom() { return process.env.SMS_FROM ?? ""; },
  /** Twilio Messaging Service SID (MG...), preferred for UAE sender ID routing. */
  get twilioMessagingServiceSid() { return process.env.TWILIO_MESSAGING_SERVICE_SID ?? ""; },
  /** Hard ceiling on codes sent per UTC day across the platform (protects against SMS pumping). */
  get smsDailyCap() { const n = Number(process.env.SMS_DAILY_CAP ?? 1000); return Number.isFinite(n) && n > 0 ? Math.floor(n) : 1000; },
  /** Hashes codes and IP addresses. Falls back to the session secret. */
  get otpSecret() { return process.env.OTP_SECRET || process.env.SESSION_SECRET || process.env.MANUS_JWT_SECRET || ""; },
  /** Number of reverse proxies in front of the app; the client IP is read from X-Forwarded-For accordingly. */
  get trustedProxyHops() { const n = Number(process.env.TRUSTED_PROXY_HOPS ?? 1); return Number.isInteger(n) && n >= 0 ? n : 1; },
};
