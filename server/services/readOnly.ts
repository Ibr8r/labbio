/**
 * Maintenance (read-only) mode: while it is on, people can still open every page and sign in or out, but nothing
 * else is saved, the background jobs pause, and every page shows why. Used for a data move (for example a move
 * between hosts) or an upgrade, so no change made during the copy is lost.
 *
 * On by either: LABBIO_READ_ONLY=1 on the server (for the move itself, cannot be switched off from the site), or
 * the staff switch in the admin area (system setting `read_only`).
 */
import { sql } from "drizzle-orm";
import { db } from "./core";

export type ReadOnlyState = { enabled: boolean; source: "env" | "setting" | null; messageAr: string; messageEn: string; since: string | null };

export const READ_ONLY_ERROR = "The site is in maintenance mode: changes cannot be saved right now";
const DEFAULT_AR = "الموقع في وضع الصيانة. يمكنك التصفح، لكن لا يمكن حفظ أي تغيير مؤقتاً.";
const DEFAULT_EN = "The site is under maintenance. You can browse, but changes cannot be saved for now.";

/** Writes that stay open: signing in and out, and switching the mode itself off. */
export const READ_ONLY_ALLOWED = [/^auth\./, /^admin\.(getReadOnly|setReadOnly)$/];

let cache: { at: number; v: ReadOnlyState } | null = null;

export function envReadOnly() {
  return process.env.LABBIO_READ_ONLY === "1" || process.env.LABBIO_READ_ONLY === "true";
}

export async function readOnlyState(): Promise<ReadOnlyState> {
  if (envReadOnly()) return { enabled: true, source: "env", messageAr: DEFAULT_AR, messageEn: DEFAULT_EN, since: null };
  if (cache && Date.now() - cache.at < 5_000) return cache.v;
  let v: ReadOnlyState = { enabled: false, source: null, messageAr: DEFAULT_AR, messageEn: DEFAULT_EN, since: null };
  try {
    const [rows] = (await db().execute(sql`SELECT value FROM system_settings WHERE \`key\` = 'read_only' LIMIT 1`)) as unknown as [Array<{ value: unknown }>];
    const raw = rows[0]?.value;
    const p = (typeof raw === "string" ? JSON.parse(raw) : raw) as Partial<ReadOnlyState> | null;
    if (p?.enabled) v = { enabled: true, source: "setting", messageAr: p.messageAr?.trim() || DEFAULT_AR, messageEn: p.messageEn?.trim() || DEFAULT_EN, since: p.since ?? null };
  } catch (e) {
    console.error("[read-only] could not read the setting", (e as Error).message);
  }
  cache = { at: Date.now(), v };
  return v;
}

export function invalidateReadOnly() {
  cache = null;
}

export async function saveReadOnly(input: { enabled: boolean; messageAr?: string; messageEn?: string }, userId: number) {
  const payload = { enabled: input.enabled, messageAr: input.messageAr?.trim() || "", messageEn: input.messageEn?.trim() || "", since: input.enabled ? new Date().toISOString() : null };
  const json = JSON.stringify(payload);
  await db().execute(sql`INSERT INTO system_settings (\`key\`, value, updatedByUserId) VALUES ('read_only', ${json}, ${userId}) ON DUPLICATE KEY UPDATE value = ${json}, updatedByUserId = ${userId}`);
  invalidateReadOnly();
  return payload;
}

/** Whether a write may go through now. */
export async function writeAllowed(path: string | null): Promise<boolean> {
  // staff are blocked too: the point is that the data does not change during a move
  const st = await readOnlyState();
  if (!st.enabled) return true;
  return path != null && READ_ONLY_ALLOWED.some((r) => r.test(path));
}


