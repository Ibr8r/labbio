/**
 * MWV-B2 (owner decision, 28 Dec 2026): both parties sign the contract within 3 days of its issue. Until then the award
 * stands and no dispute can be opened on it. Once the deadline passes without both signatures the award lapses
 * (MWV-N8, signing sweep): if the buyer did not sign the request is cancelled; if only the provider did not, the request
 * goes back to the buyer's decision (FX-1). The buyer (or staff) may also cancel it themselves after the deadline.
 */
export const SIGNING_DEADLINE_DAYS = 3;
const DAY = 86_400_000;

export function signingDeadline(issuedAt: Date | string): Date {
  return new Date(new Date(issuedAt).getTime() + SIGNING_DEADLINE_DAYS * DAY);
}

/** Whether the signing deadline of a not yet fully signed contract has passed. */
export function signingOverdue(c: { issuedAt: Date | string; buyerSignedAt: Date | string | null; providerSignedAt: Date | string | null }, now = new Date()): boolean {
  if (c.buyerSignedAt && c.providerSignedAt) return false;
  return now.getTime() > signingDeadline(c.issuedAt).getTime();
}

/**
 * MWV-N8 (owner decision, 28 Dec 2026): whoever has not signed yet is reminded twice a day, in the morning (from 09:00)
 * and the evening (from 18:00) UAE time, until the deadline; the last day's reminders say the award is about to lapse.
 * Returns the slot to remind for now (its key de-duplicates the notice), or null: outside the slots, in the first two
 * hours after issue (the award notice is still fresh), or once the deadline passed (the award lapses instead).
 */
export function signingReminderSlot(issuedAt: Date | string, now = new Date()): { key: string; lastDay: boolean; hoursLeft: number } | null {
  const issued = new Date(issuedAt).getTime();
  const left = signingDeadline(issuedAt).getTime() - now.getTime();
  if (left <= 0 || now.getTime() - issued < 2 * 3_600_000) return null;
  const uae = new Date(now.getTime() + 4 * 3_600_000);
  const hour = uae.getUTCHours();
  const slot = hour >= 18 ? "pm" : hour >= 9 ? "am" : null;
  if (!slot) return null;
  return { key: `${uae.toISOString().slice(0, 10)}-${slot}`, lastDay: left <= DAY, hoursLeft: Math.max(1, Math.ceil(left / 3_600_000)) };
}
