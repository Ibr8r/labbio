/**
 * Signed one-click unsubscribe links (RFC 8058). A token binds user id + category; it does not expire
 * (unsubscribe links in old emails must keep working) and only ever turns a category OFF.
 */
import crypto from "node:crypto";
import { EMAIL_CATEGORIES, type EmailCategory } from "./categories";

function mac(secret: string, userId: number, category: string) {
  return crypto.createHmac("sha256", secret).update(`unsubscribe:v1:${userId}:${category}`).digest("base64url").slice(0, 32);
}

export function unsubscribeToken(secret: string, userId: number, category: EmailCategory): string {
  if (!secret) throw new Error("email link secret is not configured");
  return mac(secret, userId, category);
}

export function verifyUnsubscribe(secret: string, userIdRaw: unknown, categoryRaw: unknown, tokenRaw: unknown): { userId: number; category: EmailCategory } | null {
  if (!secret) return null;
  const userId = Number(userIdRaw);
  const category = String(categoryRaw ?? "") as EmailCategory;
  const token = String(tokenRaw ?? "");
  if (!Number.isInteger(userId) || userId <= 0 || !EMAIL_CATEGORIES.includes(category) || token.length !== 32) return null;
  const expected = Buffer.from(mac(secret, userId, category));
  const given = Buffer.from(token);
  return expected.length === given.length && crypto.timingSafeEqual(expected, given) ? { userId, category } : null;
}

export function unsubscribeUrl(baseUrl: string, secret: string, userId: number, category: EmailCategory): string {
  const q = new URLSearchParams({ u: String(userId), c: category, t: unsubscribeToken(secret, userId, category) });
  return `${baseUrl}/api/email/unsubscribe?${q.toString()}`;
}
