/**
 * Email sign-in with one-time codes: the sign-in that needs no outside identity provider (independent
 * hosting without Manus OAuth). Same rules as phone codes, in the same challenges table (channel = "email"):
 * only an HMAC of the code is stored, 5 tries within 5 minutes, single use, resend cooldown, per-address,
 * per-IP and platform-wide daily limits. start() answers the same way whether or not the address has an account.
 *
 * Available when email sending is configured (SMTP_URL, SMTP_FROM, APP_BASE_URL); LABBIO_EMAIL_LOGIN=off hides it.
 * LABBIO_ADMIN_EMAILS (comma separated) makes those verified addresses platform admins on sign-in, so the
 * first administrator can be created without Manus.
 */
import crypto from "node:crypto";
import { TRPCError } from "@trpc/server";
import { and, asc, eq, gt, gte, isNull, lt, sql } from "drizzle-orm";
import type { Request, Response } from "express";
import { z } from "zod";
import * as s from "../../../drizzle/schema";
import type { User } from "../../../drizzle/schema";
import { COOKIE_NAME, ONE_YEAR_MS } from "@shared/const";
import { getSessionCookieOptions } from "../../_core/cookies";
import { sdk } from "../../_core/sdk";
import { publicProcedure, router } from "../../_core/trpc";
import { normalizeDigits } from "../../domain/privacy";
import { audit, badRequest, db, forbidden, isDup, newId } from "../core";
import { emailSendingConfigured, sendTransactionalEmail } from "../email/send";
import { affected, clientIp, codeHashFor, CODE_TTL_MS, hmac, MAX_ATTEMPTS, PER_IP_HOUR, PER_PHONE_DAY, PER_PHONE_HOUR, RESEND_COOLDOWN_MS, tooMany } from "./phoneOtp";

export const EMAIL_OPEN_ID_PREFIX = "email:";
const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export function emailLoginAvailable(): boolean {
  return (process.env.LABBIO_EMAIL_LOGIN ?? "").trim().toLowerCase() !== "off" && emailSendingConfigured();
}

export function normalizeEmail(raw: string): string | null {
  const e = normalizeDigits(raw).trim().toLowerCase();
  return e.length <= 254 && EMAIL_SHAPE.test(e) ? e : null;
}

function adminEmails(): Set<string> {
  return new Set((process.env.LABBIO_ADMIN_EMAILS ?? "").split(",").map((v) => v.trim().toLowerCase()).filter(Boolean));
}

export function maskEmail(email: string): string {
  const [local, domain] = email.split("@");
  return `${local.slice(0, 2)}${"•".repeat(Math.max(1, Math.min(6, local.length - 2)))}@${domain}`;
}

function codeEmail(code: string, locale: "ar" | "en") {
  const minutes = CODE_TTL_MS / 60_000;
  const subject = locale === "en" ? `Your labbio sign-in code: ${code}` : `رمز الدخول إلى labbio: ${code}`;
  const lines = locale === "en"
    ? [`Your sign-in code is ${code}.`, `It expires in ${minutes} minutes. If you did not ask for it, ignore this email.`, "Never share this code with anyone, including labbio staff."]
    : [`رمز الدخول الخاص بك هو ${code}.`, `صالح لمدة ${minutes} دقائق. إذا لم تطلبه فتجاهل هذه الرسالة.`, "لا تشارك هذا الرمز مع أي شخص، ولا حتى فريق labbio."];
  const dir = locale === "en" ? "ltr" : "rtl";
  const html = `<div dir="${dir}" style="font-family:Arial,sans-serif;font-size:15px;line-height:1.7;color:#0f172a"><p>${lines[0].replace(code, `<strong style="font-size:22px;letter-spacing:4px">${code}</strong>`)}</p><p>${lines[1]}</p><p style="color:#566375;font-size:13px">${lines[2]}</p></div>`;
  return { subject, text: lines.join("\n\n"), html };
}

const count = async (...conds: Parameters<typeof and>) =>
  Number((await db().select({ c: sql<number>`COUNT(*)` }).from(s.phoneOtpChallenges).where(and(...conds)))[0]?.c ?? 0);

async function startEmailChallenge(email: string, ip: string | null, locale: "ar" | "en") {
  const d = db();
  const now = Date.now();
  const ipHash = ip ? hmac(`ip:${ip}`) : null;
  const mine = eq(s.phoneOtpChallenges.email, email);
  const last = (await d.select({ createdAt: s.phoneOtpChallenges.createdAt }).from(s.phoneOtpChallenges).where(mine).orderBy(sql`${s.phoneOtpChallenges.createdAt} DESC`).limit(1))[0];
  if (last) {
    const wait = Math.ceil((last.createdAt.getTime() + RESEND_COOLDOWN_MS - now) / 1000);
    if (wait > 0) throw tooMany(`Please wait ${wait} seconds before requesting another code`);
  }
  const since = (ms: number) => gte(s.phoneOtpChallenges.createdAt, new Date(now - ms));
  if ((await count(mine, since(3600_000))) >= PER_PHONE_HOUR || (await count(mine, since(86_400_000))) >= PER_PHONE_DAY) throw tooMany("Too many codes were requested for this address. Try again later");
  if (ipHash && (await count(eq(s.phoneOtpChallenges.ipHash, ipHash), since(3600_000))) >= PER_IP_HOUR) throw tooMany("Too many codes were requested from this network. Try again later");
  const dayStart = new Date(now); dayStart.setUTCHours(0, 0, 0, 0);
  const cap = Number(process.env.EMAIL_LOGIN_DAILY_CAP ?? 5000) || 5000;
  if ((await count(eq(s.phoneOtpChallenges.channel, "email"), gte(s.phoneOtpChallenges.createdAt, dayStart))) >= cap) {
    console.error("[OTP] Daily email-code cap reached; email codes are paused until 00:00 UTC");
    throw new TRPCError({ code: "SERVICE_UNAVAILABLE", message: "Email codes are temporarily unavailable. Please try again later" });
  }

  const id = newId();
  const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, "0");
  await d.insert(s.phoneOtpChallenges).values({ id, phone: "", channel: "email", email, purpose: "login", userId: null, codeHash: codeHashFor(id, code), ipHash, expiresAt: new Date(now + CODE_TTL_MS) });
  try {
    await sendTransactionalEmail({ to: email, ...codeEmail(code, locale) });
    await d.update(s.phoneOtpChallenges).set({ sendStatus: "sent" }).where(eq(s.phoneOtpChallenges.id, id));
  } catch (e) {
    await d.update(s.phoneOtpChallenges).set({ sendStatus: "failed", consumedAt: new Date() }).where(eq(s.phoneOtpChallenges.id, id));
    console.error(`[OTP] email to ${maskEmail(email)} failed (${(e as Error)?.message?.slice(0, 80)})`);
    throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "We could not send the code. Check the address and try again" });
  }
  return { challengeId: id, emailMasked: maskEmail(email), expiresInSec: CODE_TTL_MS / 1000, resendInSec: RESEND_COOLDOWN_MS / 1000 };
}

async function checkEmailChallenge(challengeId: string, rawCode: string): Promise<string> {
  const d = db();
  const code = normalizeDigits(rawCode).replace(/\s/g, "");
  if (!/^\d{6}$/.test(code)) throw badRequest("Enter the 6-digit code");
  const open = and(
    eq(s.phoneOtpChallenges.id, challengeId),
    eq(s.phoneOtpChallenges.channel, "email"),
    eq(s.phoneOtpChallenges.purpose, "login"),
    isNull(s.phoneOtpChallenges.consumedAt),
    gt(s.phoneOtpChallenges.expiresAt, new Date()),
    lt(s.phoneOtpChallenges.attempts, MAX_ATTEMPTS),
  );
  const expired = () => badRequest("This code has expired or was tried too many times. Request a new code");
  if (!affected(await d.update(s.phoneOtpChallenges).set({ attempts: sql`${s.phoneOtpChallenges.attempts} + 1` }).where(open))) throw expired();
  const row = (await d.select().from(s.phoneOtpChallenges).where(eq(s.phoneOtpChallenges.id, challengeId)).limit(1))[0];
  if (!row?.email) throw expired();
  const a = Buffer.from(codeHashFor(challengeId, code)), b = Buffer.from(row.codeHash);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    const left = MAX_ATTEMPTS - row.attempts;
    throw badRequest(left > 0 ? `Incorrect code. ${left} attempt(s) left` : "Incorrect code. Request a new code");
  }
  if (!affected(await d.update(s.phoneOtpChallenges).set({ consumedAt: new Date() }).where(and(eq(s.phoneOtpChallenges.id, challengeId), isNull(s.phoneOtpChallenges.consumedAt))))) throw expired();
  return row.email;
}

async function userByEmail(email: string): Promise<User | undefined> {
  // the account already holding this address (any sign-in method) — oldest first, so it is stable
  return (await db().select().from(s.users).where(sql`LOWER(${s.users.email}) = ${email}`).orderBy(asc(s.users.id)).limit(1))[0];
}

/** Finds the account that holds a verified address (linking accounts created by Manus or by phone), or creates one. */
export async function findOrCreateEmailUser(email: string): Promise<{ user: User; created: boolean }> {
  const existing = await userByEmail(email);
  if (existing) return { user: existing, created: false };
  const openId = `${EMAIL_OPEN_ID_PREFIX}${newId()}`;
  try {
    await db().insert(s.users).values({ openId, name: null, email, loginMethod: "email", role: "user", status: "active", lastSignedIn: new Date() });
  } catch (e) {
    if (!isDup(e)) throw e;
  }
  // two first sign-ins at once can each insert a row; both land on the oldest one
  const user = await userByEmail(email);
  if (!user) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Could not create the account" });
  return { user, created: user.openId === openId };
}

const unavailable = () => new TRPCError({ code: "PRECONDITION_FAILED", message: "Email sign-in is not available yet" });

export const emailAuthRouter = router({
  available: publicProcedure.query(() => ({ enabled: emailLoginAvailable() })),

  start: publicProcedure.input(z.object({ email: z.string().trim().min(5).max(254), locale: z.enum(["ar", "en"]).default("ar") })).mutation(async ({ ctx, input }) => {
    if (!emailLoginAvailable()) throw unavailable();
    const email = normalizeEmail(input.email);
    if (!email) throw badRequest("Enter a valid email address");
    return startEmailChallenge(email, clientIp(ctx.req), input.locale);
  }),

  verify: publicProcedure.input(z.object({ challengeId: z.string().length(26), code: z.string().trim().min(6).max(20) })).mutation(async ({ ctx, input }) => {
    if (!emailLoginAvailable()) throw unavailable();
    const email = await checkEmailChallenge(input.challengeId, input.code);
    let { user, created } = await findOrCreateEmailUser(email);
    if (user.status !== "active") throw forbidden("This account is suspended or closed. Contact support");
    const d = db();
    const ip = clientIp(ctx.req);
    if (adminEmails().has(email) && user.role !== "admin") {
      await d.update(s.users).set({ role: "admin" }).where(eq(s.users.id, user.id));
      await audit(d, { actorUserId: user.id, action: "auth.bootstrap_admin", entityType: "user", entityId: String(user.id), before: { role: user.role }, after: { role: "admin" }, reason: "Address listed in LABBIO_ADMIN_EMAILS", ip });
      user = { ...user, role: "admin" };
    }
    await d.update(s.users).set({ lastSignedIn: new Date() }).where(eq(s.users.id, user.id));
    await audit(d, { actorUserId: user.id, action: created ? "auth.email_signup" : "auth.email_login", entityType: "user", entityId: String(user.id), after: { email: maskEmail(email), method: user.loginMethod }, ip });
    const token = await sdk.createSessionToken(user.openId, { name: user.name ?? "", expiresInMs: ONE_YEAR_MS });
    const res = ctx.res as Response | undefined;
    if (typeof res?.cookie === "function") res.cookie(COOKIE_NAME, token, { ...getSessionCookieOptions(ctx.req as Request), maxAge: ONE_YEAR_MS });
    return { ok: true as const, isNew: created, needsProfile: !user.name };
  }),
});
