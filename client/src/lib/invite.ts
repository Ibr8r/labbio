/** Keeps an invite code from /join/<code> for 7 days, so it counts when the visitor makes an account. */
const KEY = "labbio-invite";
const TTL = 7 * 86_400_000;

export function rememberInvite(code: string) {
  try { localStorage.setItem(KEY, JSON.stringify({ code, at: Date.now() })); } catch { /* storage off */ }
}
export function pendingInvite(): string | null {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? "null") as { code?: string; at?: number } | null;
    if (!v?.code || !v.at || Date.now() - v.at > TTL) return null;
    return v.code;
  } catch { return null; }
}
export function clearInvite() {
  try { localStorage.removeItem(KEY); } catch { /* storage off */ }
}
