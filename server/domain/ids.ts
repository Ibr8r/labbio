import { ulid } from "ulid";
import { randomBytes, createHash, timingSafeEqual } from "node:crypto";

export const newId = () => ulid();
export const newToken = () => randomBytes(32).toString("base64url");
export const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
export const tokenHash = (s: string) => sha256(`labbio-invite:${s}`);
export function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(sha256(a));
  const y = Buffer.from(sha256(b));
  return timingSafeEqual(x, y);
}

/** Per-request anonymous aliases: A, B, C ... Z, AA ... */
export function aliasFor(index: number): string {
  let n = index;
  let s = "";
  do {
    s = String.fromCharCode(65 + (n % 26)) + s;
    n = Math.floor(n / 26) - 1;
  } while (n >= 0);
  return s;
}
