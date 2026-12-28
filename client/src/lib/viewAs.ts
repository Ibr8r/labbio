/** Read-only «view as» (admin tools): which user a platform admin is looking through, kept for this tab only. */
const KEY = "labbio.viewAs";
export type ViewAs = { userId: number; name: string | null; accountNo?: string | null };
export function getViewAs(): ViewAs | null {
  try { const v = sessionStorage.getItem(KEY); return v ? (JSON.parse(v) as ViewAs) : null; } catch { return null; }
}
export function startViewAs(v: ViewAs) { sessionStorage.setItem(KEY, JSON.stringify(v)); window.location.assign("/app"); }
export function stopViewAs() { sessionStorage.removeItem(KEY); window.location.assign("/admin/users"); }
export function viewAsHeader(): Record<string, string> {
  const v = getViewAs();
  return v ? { "x-labbio-view-as": String(v.userId) } : {};
}
