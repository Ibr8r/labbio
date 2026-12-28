/**
 * MWV-B2 (owner decision, 28 Dec 2026): both parties sign the contract within 3 days of its issue. Until then the award
 * stands and no dispute can be opened on it; once the deadline passes without both signatures, the buyer (or staff) may
 * cancel the award even if one side signed, and the request goes back to the buyer's decision (FX-1).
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
