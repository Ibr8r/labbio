/**
 * Verification happens once. After approval the documents are locked: new uploads open again only near the
 * licence / verification expiry (for the renewal), or when staff ask for more (status needs_information, which
 * is not "verified"). A change of legal name or licence sends the account back to review, which also opens them.
 */
export const RENEWAL_WINDOW_DAYS = 60;

export function uploadsLocked(status: string, expiresAt: Date | string | null | undefined, now = Date.now()): boolean {
  if (status !== "verified") return false;
  if (!expiresAt) return true;
  const at = new Date(expiresAt).getTime();
  return !Number.isFinite(at) || at - now > RENEWAL_WINDOW_DAYS * 86_400_000;
}
