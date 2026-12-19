// Platform values are read at use time. See the Webdev service/authentication skills.
export const ENV = {
  get appId() { return process.env.MANUS_PROJECT_ID ?? ""; },
  get cookieSecret() { return process.env.MANUS_JWT_SECRET ?? ""; },
  get databaseUrl() { return process.env.DATABASE_URL ?? ""; },
  get oAuthServerUrl() { return process.env.MANUS_OAUTH_API_URL ?? ""; },
  // Preserve the legacy hint when supplied; otherwise roles remain application data.
  get ownerOpenId() { return process.env.OWNER_OPEN_ID ?? ""; },
  get isProduction() { return process.env.NODE_ENV === "production"; },
  get demoLoginEnabled() { return process.env.LABBIO_ENABLE_DEMO_LOGIN === "true"; },
  get cronSecret() { return process.env.LABBIO_CRON_SECRET ?? ""; },
  get forgeApiUrl() { return process.env.MANUS_API_URL ?? ""; },
  get forgeApiKey() { return process.env.MANUS_API_KEY ?? ""; },
  // Email notifications (SMTP works with SES, SendGrid, Mailgun, Microsoft 365, ...).
  get smtpUrl() { return process.env.SMTP_URL ?? ""; },
  get smtpFrom() { return process.env.SMTP_FROM ?? ""; },
  get emailReplyTo() { return process.env.EMAIL_REPLY_TO ?? ""; },
  /** Public origin used to build links in emails, e.g. https://labbio.app (no trailing path). */
  get appBaseUrl() { return (process.env.APP_BASE_URL ?? "").replace(/\/+$/, ""); },
  /** Signs unsubscribe links. Falls back to the session secret so links work without extra setup. */
  get emailLinkSecret() { return process.env.EMAIL_LINK_SECRET || process.env.MANUS_JWT_SECRET || ""; },
  /** Test harness only: allow sending to reserved test domains (.test, .example, .invalid, .localhost). */
  get emailAllowReservedDomains() { return process.env.EMAIL_ALLOW_RESERVED_DOMAINS === "1"; },
};
