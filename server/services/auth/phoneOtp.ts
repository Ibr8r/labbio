/**
 * Phone sign-in with one-time SMS codes, and adding a verified phone to an existing account.
 *
 * Flow: start(phone) stores an HMAC of a 6-digit code and sends it by SMS; verify(challengeId, code)
 * checks it at most MAX_ATTEMPTS times within CODE_TTL_MS, consumes it once, then signs the person in
 * (creating an account for a new number) or attaches the number to the signed-in account.
 *
 * Abuse limits are counted from the challenges table, so they hold across server instances:
 * a resend cooldown and hourly/daily caps per number, an hourly cap per IP, and a platform-wide daily cap.
 * start() answers the same way whether or not the number has an account.
 */
import { assertRecentlyConfirmed } from "./reauth";
import crypto from "node:crypto";
import { TRPCError } from "@trpc/server";
import { and, eq, gt, gte, isNull, lt, sql } from "drizzle-orm";
import type { Request, Response } from "express";
import { z } from "zod";
import * as s from "../../../drizzle/schema";
import type { User } from "../../../drizzle/schema";
import { COOKIE_NAME, ONE_YEAR_MS } from "@shared/const";
import { ENV } from "../../_core/env";
import { getSessionCookieOptions } from "../../_core/cookies";
import { sdk } from "../../_core/sdk";
import { publicProcedure, router } from "../../_core/trpc";
import { FLAGS } from "../../domain/constants";
import { normalizeDigits } from "../../domain/privacy";
import { actorProcedure, audit, badRequest, db, flagEnabled, forbidden, isDup, newId } from "../core";
import { sendSms, SmsSendError, smsSendingConfigured } from "../sms/send";
import { maskPhone, normalizeUaeMobile } from "./phoneNumber";

export const CODE_TTL_MS = 5 * 60_000;
export const MAX_ATTEMPTS = 5;
export const RESEND_COOLDOWN_MS = 60_000;
export const PER_PHONE_HOUR = 5;
export const PER_PHONE_DAY = 10;
/** Mobile carriers share public IPs (CGNAT), so this is generous; per-number limits do the real work. */
export const PER_IP_HOUR = 30;
export const PHONE_OPEN_ID_PREFIX = "phone:";

export type Purpose = "login" | "link";

export const hmac = (v: string) => crypto.createHmac("sha256", ENV.otpSecret).update(v).digest("hex");
export const codeHashFor = (challengeId: string, code: string) => hmac(`otp:${challengeId}:${code}`);

/** Client IP: the entry X-Forwarded-For gained from the nearest trusted proxy, else the socket address. */
export function clientIp(req: Pick<Request, "headers" | "ip" | "socket"> | undefined): string | null {
  if (!req) return null;
  const hops = ENV.trustedProxyHops;
  const xff = req.headers?.["x-forwarded-for"];
  const list = (Array.isArray(xff) ? xff.join(",") : String(xff ?? "")).split(",").map((v) => v.trim()).filter(Boolean);
  if (hops > 0 && list.length) return list[Math.max(0, list.length - hops)] ?? null;
  return req.ip ?? req.socket?.remoteAddress ?? null;
}

export function affected(result: unknown): number {
  const r = Array.isArray(result) ? result[0] : result;
  return Number((r as { affectedRows?: number } | undefined)?.affectedRows ?? 0);
}

export const tooMany = (message: string) => new TRPCError({ code: "TOO_MANY_REQUESTS", message });

function smsBody(code: string, locale: "ar" | "en"): string {
  const minutes = CODE_TTL_MS / 60_000;
  const text =
    locale === "en"
      ? `Your LabiBid code is ${code}. It expires in ${minutes} minutes. Never share it with anyone.`
      : `رمز التحقق في لبيبد هو ${code}. صالح لمدة ${minutes} دقائق. لا تشاركه مع أي شخص.`;
  // WebOTP line: lets Android browsers offer the code automatically on this site's sign-in page.
  let host = "";
  try { host = ENV.appBaseUrl ? new URL(ENV.appBaseUrl).host : ""; } catch { host = ""; }
  return host ? `${text}\n\n@${host} #${code}` : text;
}

export async function phoneLoginAvailable() {
  return (await flagEnabled(FLAGS.phoneLogin)) && smsSendingConfigured();
}

export async function startChallenge(opts: { phone: string; purpose: Purpose; userId: number | null; ip: string | null; locale: "ar" | "en" }) {
  const d = db();
  const now = Date.now();
  const ipHash = opts.ip ? hmac(`ip:${opts.ip}`) : null;
  const count = async (...conds: Parameters<typeof and>) =>
    Number((await d.select({ c: sql<number>`COUNT(*)` }).from(s.phoneOtpChallenges).where(and(...conds)))[0]?.c ?? 0);

  const last = (await d.select({ createdAt: s.phoneOtpChallenges.createdAt }).from(s.phoneOtpChallenges).where(eq(s.phoneOtpChallenges.phone, opts.phone)).orderBy(sql`${s.phoneOtpChallenges.createdAt} DESC`).limit(1))[0];
  if (last) {
    const wait = Math.ceil((last.createdAt.getTime() + RESEND_COOLDOWN_MS - now) / 1000);
    if (wait > 0) throw tooMany(`Please wait ${wait} seconds before requesting another code`);
  }
  const byPhone = (ms: number) => count(eq(s.phoneOtpChallenges.phone, opts.phone), gte(s.phoneOtpChallenges.createdAt, new Date(now - ms)));
  if ((await byPhone(3600_000)) >= PER_PHONE_HOUR || (await byPhone(86_400_000)) >= PER_PHONE_DAY) throw tooMany("Too many codes were requested for this number. Try again later");
  if (ipHash && (await count(eq(s.phoneOtpChallenges.ipHash, ipHash), gte(s.phoneOtpChallenges.createdAt, new Date(now - 3600_000)))) >= PER_IP_HOUR) throw tooMany("Too many codes were requested from this network. Try again later");
  const dayStart = new Date(now); dayStart.setUTCHours(0, 0, 0, 0);
  if ((await count(eq(s.phoneOtpChallenges.channel, "sms"), gte(s.phoneOtpChallenges.createdAt, dayStart))) >= ENV.smsDailyCap) {
    console.error("[OTP] Daily SMS cap reached; phone codes are paused until 00:00 UTC");
    throw new TRPCError({ code: "SERVICE_UNAVAILABLE", message: "Phone codes are temporarily unavailable. Please try again later" });
  }

  const id = newId();
  const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, "0");
  await d.insert(s.phoneOtpChallenges).values({ id, phone: opts.phone, purpose: opts.purpose, userId: opts.userId, codeHash: codeHashFor(id, code), ipHash, expiresAt: new Date(now + CODE_TTL_MS) });
  try {
    await sendSms({ to: opts.phone, body: smsBody(code, opts.locale) });
    await d.update(s.phoneOtpChallenges).set({ sendStatus: "sent" }).where(eq(s.phoneOtpChallenges.id, id));
  } catch (e) {
    await d.update(s.phoneOtpChallenges).set({ sendStatus: "failed", consumedAt: new Date() }).where(eq(s.phoneOtpChallenges.id, id));
    console.error(`[OTP] SMS to ${maskPhone(opts.phone)} failed (${e instanceof SmsSendError ? e.message : (e as Error)?.name})`);
    throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "We could not send the code. Check the number and try again" });
  }
  return { challengeId: id, phoneMasked: maskPhone(opts.phone), expiresInSec: CODE_TTL_MS / 1000, resendInSec: RESEND_COOLDOWN_MS / 1000 };
}

/** Counts one attempt, checks the code, and consumes the challenge on success. Returns the verified phone. */
export async function checkChallenge(challengeId: string, rawCode: string, purpose: Purpose, userId: number | null): Promise<string> {
  const d = db();
  const code = normalizeDigits(rawCode).replace(/\s/g, "");
  if (!/^\d{6}$/.test(code)) throw badRequest("Enter the 6-digit code");
  const now = new Date();
  const open = and(
    eq(s.phoneOtpChallenges.id, challengeId),
    eq(s.phoneOtpChallenges.channel, "sms"),
    eq(s.phoneOtpChallenges.purpose, purpose),
    userId === null ? isNull(s.phoneOtpChallenges.userId) : eq(s.phoneOtpChallenges.userId, userId),
    isNull(s.phoneOtpChallenges.consumedAt),
    gt(s.phoneOtpChallenges.expiresAt, now),
    lt(s.phoneOtpChallenges.attempts, MAX_ATTEMPTS),
  );
  const counted = affected(await d.update(s.phoneOtpChallenges).set({ attempts: sql`${s.phoneOtpChallenges.attempts} + 1` }).where(open));
  const expired = () => badRequest("This code has expired or was tried too many times. Request a new code");
  if (!counted) throw expired();
  const row = (await d.select().from(s.phoneOtpChallenges).where(eq(s.phoneOtpChallenges.id, challengeId)).limit(1))[0];
  if (!row) throw expired();
  const a = Buffer.from(codeHashFor(challengeId, code)), b = Buffer.from(row.codeHash);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    const left = MAX_ATTEMPTS - row.attempts;
    throw badRequest(left > 0 ? `Incorrect code. ${left} attempt(s) left` : "Incorrect code. Request a new code");
  }
  const consumed = affected(await d.update(s.phoneOtpChallenges).set({ consumedAt: new Date() }).where(and(eq(s.phoneOtpChallenges.id, challengeId), isNull(s.phoneOtpChallenges.consumedAt))));
  if (!consumed) throw expired();
  return row.phone;
}

async function userByPhone(phone: string): Promise<User | undefined> {
  return (await db().select().from(s.users).where(eq(s.users.phone, phone)).limit(1))[0];
}

/**
 * Finds the account for a verified number, or creates one. The openId is random, not derived from the
 * number: a number can later move to another person, who must never land in the previous owner's account.
 */
export async function findOrCreatePhoneUser(phone: string): Promise<{ user: User; created: boolean }> {
  const existing = await userByPhone(phone);
  if (existing) return { user: existing, created: false };
  let created = false;
  try {
    await db().insert(s.users).values({ openId: `${PHONE_OPEN_ID_PREFIX}${newId()}`, name: null, email: null, loginMethod: "phone", role: "user", status: "active", phone, phoneVerifiedAt: new Date(), lastSignedIn: new Date() });
    created = true;
  } catch (e) {
    // Same number verified twice at once: the other request created the account.
    if (!isDup(e)) throw e;
  }
  const user = await userByPhone(phone);
  if (!user) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Could not create the account" });
  return { user, created };
}

const phoneInput = z.string().trim().min(5).max(40);
const localeInput = z.enum(["ar", "en"]).default("ar");
const challengeInput = z.object({ challengeId: z.string().length(26), code: z.string().trim().min(6).max(20) });

const unavailable = () => new TRPCError({ code: "PRECONDITION_FAILED", message: "Phone sign-in is not available yet" });
const invalidPhone = () => badRequest("Enter a UAE mobile number, for example 050 123 4567");

export const phoneAuthRouter = router({
  /** Whether the login page should offer phone sign-in. */
  available: publicProcedure.query(async () => ({ enabled: await phoneLoginAvailable() })),

  start: publicProcedure.input(z.object({ phone: phoneInput, locale: localeInput })).mutation(async ({ ctx, input }) => {
    if (!(await phoneLoginAvailable())) throw unavailable();
    const phone = normalizeUaeMobile(input.phone);
    if (!phone) throw invalidPhone();
    return startChallenge({ phone, purpose: "login", userId: null, ip: clientIp(ctx.req), locale: input.locale });
  }),

  verify: publicProcedure.input(challengeInput.extend({ client: z.enum(["web", "mobile"]).default("web") })).mutation(async ({ ctx, input }) => {
    if (!(await phoneLoginAvailable())) throw unavailable();
    const phone = await checkChallenge(input.challengeId, input.code, "login", null);
    const { user, created } = await findOrCreatePhoneUser(phone);
    if (user.status !== "active") throw forbidden("This account is suspended or closed. Contact support");
    const d = db();
    await d.update(s.users).set({ lastSignedIn: new Date() }).where(eq(s.users.id, user.id));
    await audit(d, { actorUserId: user.id, action: created ? "auth.phone_signup" : "auth.phone_login", entityType: "user", entityId: String(user.id), after: { phone: maskPhone(phone) }, ip: clientIp(ctx.req) });
    const session = await (await import("./sessions")).openSession({ req: ctx.req as Request, res: ctx.res as Response | undefined, user, method: "phone_otp", client: input.client });
    return { ok: true as const, isNew: created, needsProfile: !user.name, sessionToken: session.token };
  }),

  /** The person's own name: typed once after sign-up and changed later from «Your name and photo» in settings. */
  setName: actorProcedure.input(z.object({ name: z.string().trim().min(2).max(120) })).mutation(async ({ ctx, input }) => {
    const a = ctx.actor;
    if (a.user.loginMethod === "deleted") throw forbidden("Your name comes from your sign-in provider");
    const name = input.name.replace(/[\u0000-\u001f\u007f]/g, "").trim();
    if (name.length < 2) throw badRequest("Enter your name");
    if (name === a.user.name) return { ok: true as const };
    const d = db();
    await d.update(s.users).set({ name }).where(eq(s.users.id, a.user.id));
    await audit(d, { actorUserId: a.user.id, action: "account.name_changed", entityType: "user", entityId: String(a.user.id), before: { name: a.user.name ?? null }, after: { name }, ip: clientIp(ctx.req) });
    return { ok: true as const };
  }),

  /** The signed-in account's phone, for the account settings page. */
  mine: actorProcedure.query(async ({ ctx }) => {
    const u = (await db().select({ phone: s.users.phone, phoneVerifiedAt: s.users.phoneVerifiedAt, loginMethod: s.users.loginMethod }).from(s.users).where(eq(s.users.id, ctx.actor.user.id)).limit(1))[0];
    return { phone: u?.phone ?? null, verifiedAt: u?.phoneVerifiedAt ?? null, signsInWithPhoneOnly: u?.loginMethod === "phone", available: await phoneLoginAvailable() };
  }),

  startLink: actorProcedure.input(z.object({ phone: phoneInput, locale: localeInput })).mutation(async ({ ctx, input }) => {
    if (!(await phoneLoginAvailable())) throw unavailable();
    const phone = normalizeUaeMobile(input.phone);
    if (!phone) throw invalidPhone();
    if (ctx.actor.user.phone === phone) throw badRequest("This number is already verified on your account");
    // replacing a verified number moves the sign-in: confirm it is them first
    if (ctx.actor.user.phone && ctx.actor.user.phoneVerifiedAt) await assertRecentlyConfirmed(ctx);
    return startChallenge({ phone, purpose: "link", userId: ctx.actor.user.id, ip: clientIp(ctx.req), locale: input.locale });
  }),

  verifyLink: actorProcedure.input(challengeInput).mutation(async ({ ctx, input }) => {
    if (!(await phoneLoginAvailable())) throw unavailable();
    const a = ctx.actor;
    const phone = await checkChallenge(input.challengeId, input.code, "link", a.user.id);
    const owner = await userByPhone(phone);
    const taken = () => new TRPCError({ code: "CONFLICT", message: "This number is already used by another LabiBid account" });
    if (owner && owner.id !== a.user.id) throw taken();
    const d = db();
    const before = a.user.phone ? maskPhone(a.user.phone) : null;
    try {
      await d.update(s.users).set({ phone, phoneVerifiedAt: new Date() }).where(eq(s.users.id, a.user.id));
    } catch (e) {
      if (isDup(e)) throw taken();
      throw e;
    }
    await audit(d, { actorUserId: a.user.id, action: "auth.phone_linked", entityType: "user", entityId: String(a.user.id), before: { phone: before }, after: { phone: maskPhone(phone) }, ip: clientIp(ctx.req) });
    return { ok: true as const, phoneMasked: maskPhone(phone) };
  }),
});
