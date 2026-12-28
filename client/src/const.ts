export { COOKIE_NAME, ONE_YEAR_MS } from "@shared/const";

/** A same-origin path to continue to after sign-in (query string allowed). */
export function isSafeNext(next: string): boolean {
  return next.startsWith("/") && !next.startsWith("//") && !next.includes("\\") && !/[\u0000-\u0020]/.test(next) && next.length <= 512;
}
