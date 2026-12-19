import { eq } from "drizzle-orm";
import * as s from "../../../drizzle/schema";
import { db } from "../core";
import { EMAIL_CATEGORIES, isMandatory, prefKey, type EmailCategory } from "./categories";

export type EmailPrefRow = { category: EmailCategory; enabled: boolean; mandatory: boolean };

export function readEmailPrefs(notifPrefs: unknown): EmailPrefRow[] {
  const p = (notifPrefs && typeof notifPrefs === "object" ? notifPrefs : {}) as Record<string, unknown>;
  return EMAIL_CATEGORIES.map((category) => ({ category, mandatory: isMandatory(category), enabled: isMandatory(category) || p[prefKey(category)] !== false }));
}

/** Turn one email category on or off, keeping every other stored preference. Mandatory categories cannot be turned off. */
export async function setEmailCategory(userId: number, category: EmailCategory, enabled: boolean): Promise<void> {
  if (isMandatory(category) && !enabled) throw new Error("This category cannot be turned off");
  const d = db();
  const row = (await d.select().from(s.userSettings).where(eq(s.userSettings.userId, userId)).limit(1))[0];
  const current = (row?.notifPrefs && typeof row.notifPrefs === "object" ? row.notifPrefs : {}) as Record<string, unknown>;
  const notifPrefs = { ...current, [prefKey(category)]: enabled };
  if (row) await d.update(s.userSettings).set({ notifPrefs }).where(eq(s.userSettings.userId, userId));
  else await d.insert(s.userSettings).values({ userId, notifPrefs });
}
