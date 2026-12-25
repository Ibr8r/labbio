/**
 * Bilingual notification email (Arabic RTL / English LTR): subject, HTML and plain text.
 * Pure module. Everything that comes from the database is HTML-escaped; links are only ever
 * built from APP_BASE_URL + a relative in-app path, never taken as absolute URLs from data.
 */
import type { EmailCategory } from "./categories";

export type EmailLocale = "ar" | "en";

export type NotificationForEmail = {
  type: string;
  titleAr: string;
  titleEn: string;
  bodyAr: string | null;
  bodyEn: string | null;
  link: string | null;
};

export type RenderInput = {
  locale: EmailLocale;
  brand: string;
  baseUrl: string;
  notification: NotificationForEmail;
  category: EmailCategory;
  unsubscribeUrl: string | null;
  settingsPath: string;
  /** Staff wording for this notification type (admin «قوالب البريد»); null keeps the built-in wording. */
  override?: EmailTemplateOverride | null;
};

/** Placeholders: {title} {body} {brand}. Every value is still HTML-escaped after filling. */
export type EmailTemplateOverride = { subject: string | null; intro: string | null; button: string | null; footer: string | null };
const fill = (tpl: string, v: { title: string; body: string; brand: string }) => tpl.replace(/\{(title|body|brand)\}/g, (_m, k: "title" | "body" | "brand") => v[k]);

export type RenderedEmail = { subject: string; html: string; text: string };

/** Notification bodies that are not copied into email (the text stays inside the platform). */
const BODY_STAYS_IN_APP = new Set(["message.new"]);

export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

/** Absolute URL for an in-app path. Anything that is not a plain relative path falls back to the app root. */
export function appUrl(baseUrl: string, path: string | null | undefined): string {
  const base = baseUrl.replace(/\/+$/, "");
  const p = String(path ?? "");
  if (!p.startsWith("/") || p.startsWith("//") || /[\s\\]/.test(p)) return `${base}/`;
  return `${base}${p}`;
}

const oneLine = (s: string) => s.replace(/[\r\n]+/g, " ").trim();

const T = {
  ar: {
    open: "فتح في المنصة",
    why: (brand: string) => `وصلتك هذه الرسالة لأن لديك حساباً في ${brand}.`,
    manage: "إدارة إشعارات البريد",
    unsubscribe: "إيقاف هذا النوع من الرسائل",
    newMessage: "وصلتك رسالة جديدة. افتح المحادثة في المنصة لقراءتها والرد عليها.",
    noReply: "لا ترد على هذا البريد؛ استخدم المنصة للتواصل.",
  },
  en: {
    open: "Open in the platform",
    why: (brand: string) => `You received this email because you have a ${brand} account.`,
    manage: "Manage email notifications",
    unsubscribe: "Stop this type of email",
    newMessage: "You have a new message. Open the conversation in the platform to read and reply.",
    noReply: "Do not reply to this email; use the platform to communicate.",
  },
};

export function renderNotificationEmail(input: RenderInput): RenderedEmail {
  const { locale, brand, baseUrl, notification: n } = input;
  const t = T[locale];
  const rtl = locale === "ar";
  const title = oneLine((rtl ? n.titleAr : n.titleEn) || n.titleEn || n.titleAr);
  const body = BODY_STAYS_IN_APP.has(n.type) ? t.newMessage : ((rtl ? n.bodyAr : n.bodyEn) ?? (rtl ? n.bodyEn : n.bodyAr) ?? "").trim();
  const url = appUrl(baseUrl, n.link);
  const settingsUrl = appUrl(baseUrl, input.settingsPath);
  const o = input.override;
  const vars = { title, body, brand };
  const subject = (o?.subject ? oneLine(fill(o.subject, vars)) : `${title} · ${brand}`).slice(0, 200);
  const intro = o?.intro ? fill(o.intro, vars).trim() : "";
  const button = o?.button ? oneLine(fill(o.button, vars)) : t.open;
  const footer = o?.footer ? oneLine(fill(o.footer, vars)) : "";

  const text = [
    title,
    "",
    ...(intro ? [intro, ""] : []),
    body,
    "",
    `${button}: ${url}`,
    "",
    "—",
    ...(footer ? [footer] : []),
    t.noReply,
    t.why(brand),
    `${t.manage}: ${settingsUrl}`,
    ...(input.unsubscribeUrl ? [`${t.unsubscribe}: ${input.unsubscribeUrl}`] : []),
  ]
    .join("\n")
    .replace(/\n{3,}/g, "\n\n");

  const dir = rtl ? "rtl" : "ltr";
  const align = rtl ? "right" : "left";
  const font = rtl ? "Tahoma, 'Segoe UI', Arial, sans-serif" : "'Segoe UI', Arial, Helvetica, sans-serif";
  const html = `<!DOCTYPE html>
<html lang="${locale}" dir="${dir}">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escapeHtml(subject)}</title></head>
<body style="margin:0;padding:0;background:#F5F7FA;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#F5F7FA;padding:24px 12px;">
<tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" dir="${dir}" style="max-width:560px;background:#FFFFFF;border:1px solid #E2E8F0;border-radius:12px;font-family:${font};color:#0F172A;text-align:${align};">
<tr><td style="padding:20px 24px;border-bottom:1px solid #E2E8F0;font-size:20px;font-weight:800;color:#13294B;">${baseUrl ? `<img src="${escapeHtml(baseUrl)}/labibid-logo.png" alt="${escapeHtml(brand)}" width="117" height="48" style="display:block;border:0;height:48px;width:auto;">` : escapeHtml(brand)}</td></tr>
<tr><td style="padding:24px;">
<h1 style="margin:0 0 12px;font-size:18px;line-height:1.5;color:#13294B;">${escapeHtml(title)}</h1>
${intro ? `<p style="margin:0 0 12px;font-size:15px;line-height:1.8;white-space:pre-line;">${escapeHtml(intro)}</p>` : ""}
${body ? `<p style="margin:0 0 20px;font-size:15px;line-height:1.8;white-space:pre-line;">${escapeHtml(body)}</p>` : ""}
<a href="${escapeHtml(url)}" style="display:inline-block;background:#0D9488;color:#FFFFFF;text-decoration:none;font-weight:600;font-size:15px;padding:12px 20px;border-radius:8px;">${escapeHtml(button)}</a>
</td></tr>
<tr><td style="padding:16px 24px;border-top:1px solid #E2E8F0;font-size:12px;line-height:1.7;color:#64748B;">
${footer ? `${escapeHtml(footer)}<br>` : ""}${escapeHtml(t.noReply)}<br>${escapeHtml(t.why(brand))}<br>
<a href="${escapeHtml(settingsUrl)}" style="color:#0D9488;">${escapeHtml(t.manage)}</a>${input.unsubscribeUrl ? ` · <a href="${escapeHtml(input.unsubscribeUrl)}" style="color:#64748B;">${escapeHtml(t.unsubscribe)}</a>` : ""}
</td></tr>
</table>
</td></tr>
</table>
</body>
</html>`;

  return { subject, html, text };
}
