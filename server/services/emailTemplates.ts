/** Staff wording for notification emails (admin «قوالب البريد»), cached for a minute. */
import { eq } from "drizzle-orm";
import * as s from "../../drizzle/schema";
import { db } from "./core";
import type { EmailTemplateOverride } from "./email/template";

let cache: { at: number; rows: Array<typeof s.emailTemplates.$inferSelect> } | null = null;
export function invalidateEmailTemplates() { cache = null; }

/** The wording for a notification type in a language: its own template, else the "*" template, else null. */
export async function emailOverrideFor(type: string, locale: "ar" | "en"): Promise<EmailTemplateOverride | null> {
  if (!cache || Date.now() - cache.at > 60_000) {
    const rows = await db().select().from(s.emailTemplates).where(eq(s.emailTemplates.isActive, true)).catch(() => []);
    cache = { at: Date.now(), rows };
  }
  const t = cache.rows.find((r) => r.type === type) ?? cache.rows.find((r) => r.type === "*");
  if (!t) return null;
  return locale === "ar"
    ? { subject: t.subjectAr || null, intro: t.introAr || null, button: t.buttonAr || null, footer: t.footerAr || null }
    : { subject: t.subjectEn || null, intro: t.introEn || null, button: t.buttonEn || null, footer: t.footerEn || null };
}
