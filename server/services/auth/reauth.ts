/**
 * "Confirm it's you" before sensitive actions (download my data, account deletion, signing out every other
 * device, changing a verified mobile number, changing a member's company role). A device counts as confirmed for
 * 10 minutes after signing in or after entering a fresh code sent to the person's own email or mobile.
 *
 * Codes reuse the sign-in code machinery (same limits, hashing and expiry). On a demo deployment, a demo sign-in
 * confirms without a code (said so on screen): demo users have no email or phone to receive one.
 */
import { TRPCError } from "@trpc/server";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import * as s from "../../../drizzle/schema";
import { protectedProcedure, router } from "../../_core/trpc";
import { audit, badRequest, db } from "../core";
import { emailLoginAvailable, maskEmail, checkEmailChallenge, startEmailChallenge } from "./emailOtp";
import { checkChallenge, clientIp, phoneLoginAvailable, startChallenge } from "./phoneOtp";
import { maskPhone } from "./phoneNumber";
import { currentSid } from "./sessions";

export const REAUTH_WINDOW_MS = 10 * 60_000;
export const REAUTH_REQUIRED = "REAUTH_REQUIRED";

const demoLoginOn = () => process.env.NODE_ENV !== "production" && process.env.APP_ENV !== "production" && process.env.LABBIO_ENABLE_DEMO_LOGIN === "true";

type Ctx = { user: { id: number } | null; req: Parameters<typeof currentSid>[0] };

async function thisSession(ctx: Ctx) {
  const sid = currentSid(ctx.req);
  if (!sid || !ctx.user) return null;
  return (await db().select().from(s.userSessions).where(and(eq(s.userSessions.id, sid), eq(s.userSessions.userId, ctx.user.id))).limit(1))[0] ?? null;
}

/** Until when this device counts as confirmed (sign-in or last code + 10 minutes); null when it does not. */
export async function confirmedUntil(ctx: Ctx): Promise<Date | null> {
  const row = await thisSession(ctx);
  if (!row || row.revokedAt) return null;
  const last = Math.max(row.createdAt.getTime(), row.reauthAt?.getTime() ?? 0);
  const until = last + REAUTH_WINDOW_MS;
  return until > Date.now() ? new Date(until) : null;
}

/** Stops a sensitive action until the person confirms it is them on this device. */
export async function assertRecentlyConfirmed(ctx: Ctx) {
  if (!(await confirmedUntil(ctx))) throw new TRPCError({ code: "PRECONDITION_FAILED", message: REAUTH_REQUIRED });
}

async function channels(ctx: Ctx) {
  const u = (await db().select().from(s.users).where(eq(s.users.id, ctx.user!.id)).limit(1))[0];
  const row = await thisSession(ctx);
  const email = u?.email && u.loginMethod !== "demo" && emailLoginAvailable() ? u.email : null;
  const phone = u?.phone && u.phoneVerifiedAt && (await phoneLoginAvailable()) ? u.phone : null;
  return { user: u, email, phone, demo: Boolean(row?.method === "demo" && demoLoginOn()) };
}

async function markConfirmed(ctx: Ctx, how: string) {
  const sid = currentSid(ctx.req);
  if (!sid) throw badRequest("Sign in again on this device first");
  const d = db();
  await d.update(s.userSessions).set({ reauthAt: new Date() }).where(and(eq(s.userSessions.id, sid), eq(s.userSessions.userId, ctx.user!.id)));
  await audit(d, { actorUserId: ctx.user!.id, action: "auth.reauth", entityType: "user", entityId: String(ctx.user!.id), after: { how }, ip: clientIp(ctx.req as never) });
  return { confirmedUntil: await confirmedUntil(ctx) };
}

const localeInput = z.enum(["ar", "en"]).default("ar");

export const reauthRouter = router({
  /** Whether this device is confirmed now, and how the person can confirm (masked addresses only). */
  status: protectedProcedure.query(async ({ ctx }) => {
    const c = await channels(ctx);
    return {
      confirmedUntil: await confirmedUntil(ctx),
      email: c.email ? maskEmail(c.email) : null,
      phone: c.phone ? maskPhone(c.phone) : null,
      demo: c.demo,
    };
  }),

  /** Sends a code to the person's own verified email or mobile (never to an address typed here). */
  start: protectedProcedure.input(z.object({ channel: z.enum(["email", "sms"]), locale: localeInput })).mutation(async ({ ctx, input }) => {
    const c = await channels(ctx);
    if (input.channel === "email") {
      if (!c.email) throw badRequest("Email codes are not available for this account");
      const r = await startEmailChallenge(c.email, clientIp(ctx.req as never), input.locale);
      return { challengeId: r.challengeId, sentTo: r.emailMasked, expiresInSec: r.expiresInSec, resendInSec: r.resendInSec };
    }
    if (!c.phone) throw badRequest("Mobile codes are not available for this account");
    const r = await startChallenge({ phone: c.phone, purpose: "link", userId: ctx.user!.id, ip: clientIp(ctx.req as never), locale: input.locale });
    return { challengeId: r.challengeId, sentTo: r.phoneMasked, expiresInSec: r.expiresInSec, resendInSec: r.resendInSec };
  }),

  verify: protectedProcedure.input(z.object({ channel: z.enum(["email", "sms"]), challengeId: z.string().length(26), code: z.string().trim().min(6).max(20) })).mutation(async ({ ctx, input }) => {
    const c = await channels(ctx);
    if (input.channel === "email") {
      const email = await checkEmailChallenge(input.challengeId, input.code);
      if (!c.email || email !== c.email.toLowerCase()) throw badRequest("This code was not sent to your email");
    } else {
      const phone = await checkChallenge(input.challengeId, input.code, "link", ctx.user!.id);
      if (!c.phone || phone !== c.phone) throw badRequest("This code was not sent to your mobile");
    }
    return markConfirmed(ctx, input.channel);
  }),

  /** Demo deployments only, for a demo sign-in: confirms without a code. */
  confirmDemo: protectedProcedure.mutation(async ({ ctx }) => {
    if (!(await channels(ctx)).demo) throw new TRPCError({ code: "FORBIDDEN", message: "Only demo accounts on a demo deployment can confirm without a code" });
    return markConfirmed(ctx, "demo");
  }),
});
