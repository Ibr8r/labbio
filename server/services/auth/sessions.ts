/**
 * Signed-in devices. Every sign-in creates a `user_sessions` row and its id goes into the session cookie (`sid`).
 * Each request checks the row: a device signed out from another device stops working on its next request.
 * Cookies from before devices were tracked are adopted (given a row) on their next API call, and
 * "sign out of other devices" also ends any such cookie that was not adopted yet (users.sessionsValidFrom).
 */
import { assertRecentlyConfirmed } from "./reauth";
import type { Request, Response } from "express";
import { decodeJwt } from "jose";
import { z } from "zod";
import { and, desc, eq, gt, isNull, ne, sql } from "drizzle-orm";
import { COOKIE_NAME, ONE_YEAR_MS } from "@shared/const";
import { parseUserAgent } from "@shared/userAgent";
import * as s from "../../../drizzle/schema";
import { getSessionCookieOptions } from "../../_core/cookies";
import { sdk } from "../../_core/sdk";
import { protectedProcedure, router } from "../../_core/trpc";
import { audit, badRequest, db, newId, notFound, notify } from "../core";
import { clientIp } from "./phoneOtp";

export type SessionMethod = "email_otp" | "phone_otp" | "oauth" | "demo" | "upgraded";
/** Browsers keep the session in an httpOnly cookie; the native app gets the token in the response and keeps it in the device keychain. */
export type SessionClient = "web" | "mobile";
type SessionUser = { id: number; openId: string; name: string | null };

/** 94.200.12.7 → 94.200.x.x · 2001:db8:1:2::5 → 2001:db8:1::/48 */
export function maskIp(ip: string | null | undefined): string | null {
  if (!ip) return null;
  const v = ip.replace(/^::ffff:/, "");
  const v4 = /^(\d{1,3})\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/.exec(v);
  if (v4) return `${v4[1]}.${v4[2]}.x.x`;
  if (v.includes(":")) return `${v.split(":").slice(0, 3).join(":")}::/48`.slice(0, 64);
  return null;
}

/** The session token a request carries: the cookie, or the Authorization header used by the preview. */
export function requestToken(req: Pick<Request, "headers">): { token: string; fromCookie: boolean } | null {
  const raw = req.headers?.cookie ?? "";
  for (const part of raw.split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === COOKIE_NAME) return { token: decodeURIComponent(part.slice(i + 1).trim()), fromCookie: true };
  }
  const auth = req.headers?.authorization;
  if (typeof auth === "string" && auth.startsWith("Bearer ")) return { token: auth.slice(7), fromCookie: false };
  return null;
}

const claims = (token: string): { sid?: string; iat?: number } => {
  try { return decodeJwt(token) as { sid?: string; iat?: number }; } catch { return {}; }
};

/**
 * Signs the person in on this device: a new device row, its id in the session token.
 * The token goes to browsers as a cookie only; `token` is returned for the native app only.
 */
export async function openSession(opts: { req: Request; res: Response | undefined; user: SessionUser; method: SessionMethod; client?: SessionClient; tellOtherDevices?: boolean }) {
  const { req, res, user, method } = opts;
  const id = newId();
  const userAgent = String(req.headers?.["user-agent"] ?? "").slice(0, 300) || null;
  const d = db();
  await d.insert(s.userSessions).values({ id, userId: user.id, method, userAgent, ipMasked: maskIp(clientIp(req)), expiresAt: new Date(Date.now() + ONE_YEAR_MS) });
  const token = await sdk.createSessionToken(user.openId, { name: user.name ?? "", expiresInMs: ONE_YEAR_MS, sid: id });
  const native = opts.client === "mobile";
  if (!native && typeof res?.cookie === "function") res.cookie(COOKIE_NAME, token, { ...getSessionCookieOptions(req), maxAge: ONE_YEAR_MS });
  if (opts.tellOtherDevices !== false) {
    // a sign-in while another device is signed in: tell the person, in case it was not them
    const others = await d.select({ id: s.userSessions.id }).from(s.userSessions)
      .where(and(eq(s.userSessions.userId, user.id), ne(s.userSessions.id, id), isNull(s.userSessions.revokedAt), gt(s.userSessions.expiresAt, new Date()))).limit(1);
    if (others.length) {
      const dev = parseUserAgent(userAgent);
      const what = [dev.browser, dev.os].filter(Boolean).join(" · ") || "—";
      await notify(d, [user.id], {
        type: "auth.new_device",
        titleAr: "دخول جديد إلى حسابك",
        titleEn: "New sign-in to your account",
        bodyAr: `دخل أحدهم إلى حسابك من ${what}. إن لم تكن أنت، سجّل خروج ذلك الجهاز من «الأجهزة المسجّلة».`,
        bodyEn: `Someone signed in to your account from ${what}. If it was not you, sign that device out in “Signed-in devices”.`,
        link: "/account/devices",
        priority: "security",
        dedupeKey: `newdev:${id}`,
      });
    }
  }
  return { id, token: native ? token : undefined };
}

/** openSession for browser sign-ins, where only the device row's id is of interest. */
export async function startSession(opts: Parameters<typeof openSession>[0]): Promise<string> {
  return (await openSession(opts)).id;
}

// recently checked device rows, so a page load's parallel requests do not each read the row
const CACHE_MS = 15_000;
const checked = new Map<string, { ok: boolean; userId: number; at: number }>();
const forget = (ids: string[]) => { for (const id of ids) checked.delete(id); };
// cookies from before devices were tracked, being given a row (one row per cookie, even across parallel requests)
const adopting = new Map<string, Promise<string>>();

/**
 * Is this request's session still signed in? Device cookies: their row exists, belongs to the user and
 * was not signed out. Older cookies: issued after the person last signed out other devices.
 */
export async function sessionAllowed(req: Pick<Request, "headers">, user: { id: number; sessionsValidFrom?: Date | null }): Promise<{ ok: boolean; sid: string | null; legacy: boolean }> {
  const t = requestToken(req);
  if (!t) return { ok: true, sid: null, legacy: true };
  const { sid, iat } = claims(t.token);
  if (!sid) {
    const ok = !user.sessionsValidFrom || (typeof iat === "number" && iat > Math.floor(user.sessionsValidFrom.getTime() / 1000));
    return { ok, sid: null, legacy: true };
  }
  const hit = checked.get(sid);
  if (hit && Date.now() - hit.at < CACHE_MS) return { ok: hit.ok && hit.userId === user.id, sid, legacy: false };
  const row = (await db().select().from(s.userSessions).where(eq(s.userSessions.id, sid)).limit(1))[0];
  const ok = Boolean(row && row.userId === user.id && !row.revokedAt && row.expiresAt.getTime() > Date.now());
  if (checked.size > 5000) checked.clear();
  checked.set(sid, { ok, userId: row?.userId ?? -1, at: Date.now() });
  // "last active", at most every five minutes
  if (ok && row && Date.now() - row.lastSeenAt.getTime() > 5 * 60_000) {
    void db().update(s.userSessions).set({ lastSeenAt: new Date() }).where(eq(s.userSessions.id, sid)).catch(() => undefined);
  }
  return { ok, sid, legacy: false };
}

/** Gives a cookie from before devices were tracked its device row, so it shows in the list and can be signed out. */
export async function adoptLegacySession(req: Request, res: Response, user: SessionUser) {
  const t = requestToken(req);
  if (!t?.fromCookie) return;
  const key = t.token.slice(-32);
  if (!adopting.has(key)) {
    adopting.set(key, startSession({ req, res, user, method: "upgraded", tellOtherDevices: false }));
    setTimeout(() => adopting.delete(key), 60_000).unref?.();
  }
  await adopting.get(key)!.catch(() => undefined);
}

/** Signs out this device (logout). */
export async function endCurrentSession(req: Pick<Request, "headers">) {
  const t = requestToken(req);
  const sid = t ? claims(t.token).sid : undefined;
  if (!sid) return;
  await db().update(s.userSessions).set({ revokedAt: new Date(), revokedReason: "logout" }).where(and(eq(s.userSessions.id, sid), isNull(s.userSessions.revokedAt)));
  forget([sid]);
}

/** Signs out every device of a person (account suspended or closed). */
export async function endAllSessions(userId: number, reason: string) {
  const d = db();
  const rows = await d.select({ id: s.userSessions.id }).from(s.userSessions).where(and(eq(s.userSessions.userId, userId), isNull(s.userSessions.revokedAt)));
  if (rows.length) await d.update(s.userSessions).set({ revokedAt: new Date(), revokedReason: reason.slice(0, 30) }).where(and(eq(s.userSessions.userId, userId), isNull(s.userSessions.revokedAt)));
  await d.update(s.users).set({ sessionsValidFrom: new Date() }).where(eq(s.users.id, userId));
  forget(rows.map((r) => r.id));
}

export const currentSid = (req: Pick<Request, "headers">) => {
  const t = requestToken(req);
  return t ? claims(t.token).sid ?? null : null;
};

export const sessionsRouter = router({
  /** The person's signed-in devices, this one first, then by last activity. */
  list: protectedProcedure.query(async ({ ctx }) => {
    const me = currentSid(ctx.req);
    const rows = await db().select().from(s.userSessions)
      .where(and(eq(s.userSessions.userId, ctx.user!.id), isNull(s.userSessions.revokedAt), gt(s.userSessions.expiresAt, new Date())))
      .orderBy(desc(s.userSessions.lastSeenAt)).limit(50);
    return rows
      .map((r) => ({ id: r.id, current: r.id === me, method: r.method, device: parseUserAgent(r.userAgent), ipMasked: r.ipMasked, createdAt: r.createdAt, lastSeenAt: r.lastSeenAt }))
      .sort((a, b) => Number(b.current) - Number(a.current));
  }),

  /** Signs one other device out. */
  revoke: protectedProcedure.input(z.object({ id: z.string().max(26) })).mutation(async ({ ctx, input }) => {
    if (input.id === currentSid(ctx.req)) throw badRequest("To sign out of this device, use Log out");
    const d = db();
    const row = (await d.select().from(s.userSessions).where(and(eq(s.userSessions.id, input.id), eq(s.userSessions.userId, ctx.user!.id))).limit(1))[0];
    if (!row || row.revokedAt) throw notFound("Device");
    await d.update(s.userSessions).set({ revokedAt: new Date(), revokedReason: "revoked" }).where(eq(s.userSessions.id, row.id));
    forget([row.id]);
    await audit(d, { actorUserId: ctx.user!.id, action: "auth.session_revoke", entityType: "user", entityId: String(ctx.user!.id), after: { session: row.id, device: parseUserAgent(row.userAgent) }, ip: clientIp(ctx.req) });
    return { ok: true as const };
  }),

  /** Signs every other device out, including cookies from before devices were tracked. */
  revokeOthers: protectedProcedure.mutation(async ({ ctx }) => {
    await assertRecentlyConfirmed(ctx);
    const me = currentSid(ctx.req);
    if (!me) throw badRequest("Sign in again on this device first");
    const d = db();
    const others = await d.select({ id: s.userSessions.id }).from(s.userSessions)
      .where(and(eq(s.userSessions.userId, ctx.user!.id), ne(s.userSessions.id, me), isNull(s.userSessions.revokedAt)));
    if (others.length) await d.update(s.userSessions).set({ revokedAt: new Date(), revokedReason: "revoked_others" }).where(and(eq(s.userSessions.userId, ctx.user!.id), ne(s.userSessions.id, me), isNull(s.userSessions.revokedAt)));
    await d.update(s.users).set({ sessionsValidFrom: sql`CURRENT_TIMESTAMP` }).where(eq(s.users.id, ctx.user!.id));
    forget(others.map((r) => r.id));
    await audit(d, { actorUserId: ctx.user!.id, action: "auth.sessions_revoke_others", entityType: "user", entityId: String(ctx.user!.id), after: { count: others.length }, ip: clientIp(ctx.req) });
    return { ok: true as const, count: others.length };
  }),
});

/** A page of this site to go to: a plain path, never another host ("//x", "/\\x") or an API address. */
export function sitePath(v: unknown): string {
  const to = typeof v === "string" ? v : "";
  return /^\/(?![/\\])[^\\\u0000-\u0020\u007f]*$/.test(to) && !/^\/api(\/|$|\?)/i.test(to) && to.length <= 600 ? to : "/app";
}

/**
 * The phone app opens a page of the site inside itself. It sends its session token in the Authorization header
 * (a link or another site cannot do that) and the page gets the same session as an httpOnly cookie:
 * one device row, so signing out in the app or from another device ends both.
 */
export async function openSiteForApp(req: Request, res: Response) {
  res.setHeader("Cache-Control", "no-store");
  // the header is read on its own: a cookie left by someone who used the phone before must not win
  const only = { headers: { authorization: req.headers.authorization } } as Pick<Request, "headers">;
  const t = requestToken(only);
  const user = t ? await sdk.authenticateRequest({ ...only, header: () => undefined } as unknown as Request).catch(() => null) : null;
  const check = user ? await sessionAllowed(only, user) : null;
  if (!t || !user || user.status !== "active" || !check?.ok || !check.sid) return res.status(401).json({ error: "Authentication required" });
  res.cookie(COOKIE_NAME, t.token, { ...getSessionCookieOptions(req), maxAge: ONE_YEAR_MS });
  return res.redirect(302, sitePath(req.query.to));
}
