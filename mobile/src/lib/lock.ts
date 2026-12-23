/** Away longer than this and the saved session asks for Face ID / fingerprint again. */
export const LOCK_AFTER_MS = 2 * 60_000;

export function shouldLock(enabled: boolean, leftAt: number | null, now: number): boolean {
  if (!enabled || leftAt === null) return false;
  return now < leftAt || now - leftAt >= LOCK_AFTER_MS; // a clock moved back locks too
}
