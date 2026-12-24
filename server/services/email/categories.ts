/**
 * Which in-app notifications are also emailed, grouped into categories the user can switch off.
 * Pure module (no DB) so the mapping is unit-tested.
 */

export const EMAIL_CATEGORIES = ["opportunities", "offers", "auctions", "messages", "deals", "account"] as const;
export type EmailCategory = (typeof EMAIL_CATEGORIES)[number];

/** Stored in user_settings.notifPrefs as `{ "email.<category>": boolean }`; a missing key means ON. */
export const prefKey = (c: EmailCategory) => `email.${c}`;

/** Never emailed: in-app only (mass broadcasts must not turn into bulk email without a separate decision). */
const IN_APP_ONLY = new Set(["admin.broadcast"]);

/** Account and security notices are always sent: the user cannot opt out of them. */
const MANDATORY = new Set<EmailCategory>(["account"]);

const BY_PREFIX: Array<[string, EmailCategory]> = [
  ["request.matched", "opportunities"],
  ["request.alert", "opportunities"],
  ["request.emergency", "opportunities"],
  ["visit.", "offers"],
  ["group.", "deals"],
  ["package.", "deals"],
  ["request.moderated", "account"],
  ["request.", "offers"],
  ["quote.", "offers"],
  ["approval.", "offers"],
  ["auction.", "auctions"],
  ["message.", "messages"],
  ["award.", "deals"],
  ["contract.", "deals"],
  ["project.", "deals"],
  ["milestone.", "deals"],
  ["delivery.", "deals"],
  ["return.", "deals"],
  ["change.", "deals"],
  ["invoice.", "deals"],
  ["payment.", "deals"],
  ["refund.", "deals"],
  ["review.", "deals"],
  ["dispute.", "deals"],
  ["ticket.", "account"],
  ["verification.", "account"],
  ["account.", "account"],
  ["organization.", "account"],
  ["moderation.", "account"],
];

/** Category for a notification type, or null when the type is never emailed. Unknown types go to "account" when security-priority, otherwise "deals". */
export function categoryOf(type: string, priority?: string | null): EmailCategory | null {
  if (IN_APP_ONLY.has(type)) return null;
  for (const [prefix, cat] of BY_PREFIX) if (type === prefix || (prefix.endsWith(".") && type.startsWith(prefix))) return cat;
  return priority === "security" ? "account" : "deals";
}

export function emailAllowed(type: string, priority: string | null | undefined, prefs: unknown): boolean {
  const cat = categoryOf(type, priority);
  if (!cat) return false;
  if (priority === "security" || MANDATORY.has(cat)) return true;
  const p = (prefs && typeof prefs === "object" ? prefs : {}) as Record<string, unknown>;
  return p[prefKey(cat)] !== false;
}

export function isMandatory(c: EmailCategory) {
  return MANDATORY.has(c);
}

/**
 * Bursty notifications are collapsed: at most one email per user, type and thread in each window.
 * The in-app notification is still created every time.
 */
const THROTTLE_WINDOW_MS: Record<string, number> = {
  "message.new": 15 * 60_000,
  "auction.rank_changed": 30 * 60_000,
  "auction.bid": 30 * 60_000,
  "auction.extended": 30 * 60_000,
};

/** Outbox dedupe key (≤ 120 chars). Throttled types share one key per window; others are one email per notification. */
export function emailDedupeKey(input: { userId: number; type: string; link?: string | null; notificationId: string; now?: Date }, hash: (s: string) => string): string {
  const win = THROTTLE_WINDOW_MS[input.type];
  if (!win) return `email:n:${input.notificationId}`;
  const bucket = Math.floor((input.now ?? new Date()).getTime() / win);
  return `email:t:${input.userId}:${input.type}:${hash(input.link ?? "").slice(0, 16)}:${bucket}`.slice(0, 120);
}
