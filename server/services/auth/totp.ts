/**
 * Staff two-step verification with an authenticator app (Google Authenticator, Microsoft Authenticator, 1Password
 * and others: the standard RFC 6238 six-digit code that changes every 30 seconds).
 *
 * - A staff member turns it on from "حسابي ← الأمان" (admin security page): scan the QR code, type a code, keep
 *   the ten one-time recovery codes.
 * - Once on, every staff action from a device needs that device to have entered a valid code once (the session row
 *   remembers it). Signing in again on a new device asks again.
 * - The platform setting `requireStaffTotp` (Settings ← platform) makes it compulsory for all staff: a staff member
 *   without it set up can only open the set-up page until they do.
 * - A super admin can reset another staff member's verification (lost phone) after confirming it is them; audited.
 *
 * No external service is involved; the secret is encrypted with the server key (SESSION_SECRET).
 */
import crypto from "node:crypto";
import { TRPCError } from "@trpc/server";
import { and, eq, isNotNull } from "drizzle-orm";
import QRCode from "qrcode";
import { z } from "zod";
import * as s from "../../../drizzle/schema";
import { ENV } from "../../_core/env";
import { protectedProcedure, router } from "../../_core/trpc";
import { audit, badRequest, db, getSettings, newId } from "../core";
import { assertRecentlyConfirmed } from "./reauth";
import { currentSid } from "./sessions";

export const TOTP_REQUIRED = "TOTP_REQUIRED";
export const TOTP_SETUP_REQUIRED = "TOTP_SETUP_REQUIRED";
const STEP = 30;
const ISSUER = "LabiBid";

/* -------------------------------------------------------------- RFC 4648 / 6238 */
const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
export function base32Encode(buf: Buffer): string {
  let bits = 0, value = 0, out = "";
  for (const b of buf) {
    value = (value << 8) | b; bits += 8;
    while (bits >= 5) { out += B32[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}
export function base32Decode(str: string): Buffer {
  const clean = str.replace(/=+$/, "").replace(/\s+/g, "").toUpperCase();
  let bits = 0, value = 0;
  const out: number[] = [];
  for (const ch of clean) {
    const i = B32.indexOf(ch);
    if (i < 0) throw new Error("bad base32");
    value = (value << 5) | i; bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(out);
}
export function hotp(secret: Buffer, counter: number): string {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const h = crypto.createHmac("sha1", secret).update(msg).digest();
  const off = h[h.length - 1] & 0x0f;
  const code = ((h[off] & 0x7f) << 24) | (h[off + 1] << 16) | (h[off + 2] << 8) | h[off + 3];
  return String(code % 1_000_000).padStart(6, "0");
}
export const stepAt = (ms = Date.now()) => Math.floor(ms / 1000 / STEP);
/** The accepted step for a code (current one, or one step either side for clock drift), or null. */
export function matchStep(secret: Buffer, code: string, now = Date.now()): number | null {
  const c = code.replace(/\s+/g, "");
  if (!/^\d{6}$/.test(c)) return null;
  const st = stepAt(now);
  for (const d of [0, -1, 1]) {
    const want = hotp(secret, st + d);
    if (crypto.timingSafeEqual(Buffer.from(want), Buffer.from(c))) return st + d;
  }
  return null;
}

/* ------------------------------------------------------------- secret at rest */
const key = () => crypto.createHash("sha256").update(`labbio-totp:${ENV.cookieSecret || "dev-only-secret"}`).digest();
function encrypt(plain: string) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv("aes-256-gcm", key(), iv);
  const enc = Buffer.concat([c.update(plain, "utf8"), c.final()]);
  return [iv, c.getAuthTag(), enc].map((b) => b.toString("base64url")).join(".");
}
function decrypt(blob: string) {
  const [iv, tag, enc] = blob.split(".").map((p) => Buffer.from(p, "base64url"));
  const d = crypto.createDecipheriv("aes-256-gcm", key(), iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(enc), d.final()]).toString("utf8");
}
const hashRecovery = (code: string) => crypto.createHash("sha256").update(`labbio-recovery:${code.replace(/[\s-]+/g, "").toUpperCase()}`).digest("hex");
function newRecoveryCodes() {
  return Array.from({ length: 10 }, () => {
    const raw = base32Encode(crypto.randomBytes(5)).slice(0, 8);
    return `${raw.slice(0, 4)}-${raw.slice(4)}`;
  });
}

/* ------------------------------------------------------------------- state */
type Ctx = { user: { id: number } | null; req: Parameters<typeof currentSid>[0] };
async function rowFor(userId: number) {
  return (await db().select().from(s.staffTotp).where(eq(s.staffTotp.userId, userId)).limit(1))[0] ?? null;
}
// a short cache: staff pages send many requests at once
const cache = new Map<string, { at: number; enabled: boolean; sessionOk: boolean }>();
export function clearTotpCache() { cache.clear(); }

async function sessionVerified(ctx: Ctx) {
  const sid = currentSid(ctx.req);
  if (!sid || !ctx.user) return false;
  const r = (await db().select({ t: s.userSessions.totpAt }).from(s.userSessions).where(and(eq(s.userSessions.id, sid), eq(s.userSessions.userId, ctx.user.id))).limit(1))[0];
  return Boolean(r?.t);
}

/** Called by every staff procedure: stops the action until this device passed the second step. */
export async function assertStaffSecondStep(ctx: Ctx) {
  if (!ctx.user || ctx.user.id <= 0) return;
  const k = `${ctx.user.id}:${currentSid(ctx.req) ?? "-"}`;
  let c = cache.get(k);
  if (!c || Date.now() - c.at > 20_000) {
    const row = await rowFor(ctx.user.id);
    const enabled = Boolean(row?.enabledAt);
    c = { at: Date.now(), enabled, sessionOk: enabled ? await sessionVerified(ctx) : false };
    cache.set(k, c);
    if (cache.size > 2000) cache.clear();
  }
  if (c.enabled) {
    if (!c.sessionOk) throw new TRPCError({ code: "PRECONDITION_FAILED", message: TOTP_REQUIRED });
    return;
  }
  const platform = (await getSettings()).platform as { requireStaffTotp?: boolean };
  if (platform.requireStaffTotp === true) throw new TRPCError({ code: "PRECONDITION_FAILED", message: TOTP_SETUP_REQUIRED });
}

async function markSession(ctx: Ctx) {
  const sid = currentSid(ctx.req);
  if (!sid) throw badRequest("Sign in again on this device first");
  await db().update(s.userSessions).set({ totpAt: new Date() }).where(and(eq(s.userSessions.id, sid), eq(s.userSessions.userId, ctx.user!.id)));
  clearTotpCache();
}

async function isStaff(userId: number) {
  const u = (await db().select({ role: s.users.role }).from(s.users).where(eq(s.users.id, userId)).limit(1))[0];
  if (u?.role === "admin") return true;
  const roles = await db().select({ role: s.userRoles.role }).from(s.userRoles).where(and(eq(s.userRoles.userId, userId), eq(s.userRoles.status, "active")));
  return roles.some((x) => x.role === "support" || x.role === "supervisor" || x.role === "super_admin");
}
const staffOnly = protectedProcedure.use(async ({ ctx, next }) => {
  if (!(await isStaff(ctx.user.id))) throw new TRPCError({ code: "FORBIDDEN", message: "Staff only" });
  return next({ ctx });
});

const codeInput = z.string().trim().min(6).max(12);

export const totpRouter = router({
  status: staffOnly.query(async ({ ctx }) => {
    const row = await rowFor(ctx.user.id);
    const platform = (await getSettings()).platform as { requireStaffTotp?: boolean };
    return {
      enabled: Boolean(row?.enabledAt),
      enabledAt: row?.enabledAt ?? null,
      recoveryLeft: row?.enabledAt ? (row.recoveryHashes ?? []).length : 0,
      thisDeviceVerified: row?.enabledAt ? await sessionVerified(ctx) : false,
      required: platform.requireStaffTotp === true,
    };
  }),

  /** Starts (or restarts) set-up: a new secret, shown once as a QR code and as text. */
  startSetup: staffOnly.mutation(async ({ ctx }) => {
    const existing = await rowFor(ctx.user.id);
    if (existing?.enabledAt) throw badRequest("Two-step verification is already on. Turn it off first to set up a new phone");
    const secret = base32Encode(crypto.randomBytes(20));
    const u = (await db().select({ email: s.users.email, accountNo: s.users.accountNo, name: s.users.name }).from(s.users).where(eq(s.users.id, ctx.user.id)).limit(1))[0];
    const label = encodeURIComponent(`${ISSUER}:${u?.email || u?.accountNo || u?.name || `staff-${ctx.user.id}`}`);
    const uri = `otpauth://totp/${label}?secret=${secret}&issuer=${ISSUER}&algorithm=SHA1&digits=6&period=${STEP}`;
    if (existing) await db().update(s.staffTotp).set({ secretEnc: encrypt(secret), lastStep: null, recoveryHashes: null }).where(eq(s.staffTotp.id, existing.id));
    else await db().insert(s.staffTotp).values({ id: newId(), userId: ctx.user.id, secretEnc: encrypt(secret) });
    return { secret, uri, qr: await QRCode.toDataURL(uri, { margin: 1, width: 220 }) };
  }),

  /** Confirms set-up with a first code; turns it on and returns the recovery codes (shown once). */
  confirmSetup: staffOnly.input(z.object({ code: codeInput })).mutation(async ({ ctx, input }) => {
    const row = await rowFor(ctx.user.id);
    if (!row || row.enabledAt) throw badRequest("Start the set-up first");
    const step = matchStep(base32Decode(decrypt(row.secretEnc)), input.code);
    if (step === null) throw badRequest("The code is not correct. Check the phone's time and try the newest code");
    const codes = newRecoveryCodes();
    await db().update(s.staffTotp).set({ enabledAt: new Date(), lastStep: step, recoveryHashes: codes.map(hashRecovery) }).where(eq(s.staffTotp.id, row.id));
    await markSession(ctx);
    await audit(db(), { actorUserId: ctx.user.id, action: "auth.totp_enabled", entityType: "user", entityId: String(ctx.user.id) });
    return { recoveryCodes: codes };
  }),

  /** This device enters a code (or a one-time recovery code) to pass the second step. */
  verify: staffOnly.input(z.object({ code: codeInput })).mutation(async ({ ctx, input }) => {
    const row = await rowFor(ctx.user.id);
    if (!row?.enabledAt) throw badRequest("Two-step verification is not on");
    const step = matchStep(base32Decode(decrypt(row.secretEnc)), input.code);
    if (step !== null) {
      if (row.lastStep !== null && step <= row.lastStep) throw badRequest("This code was already used. Wait for the next one");
      await db().update(s.staffTotp).set({ lastStep: step }).where(eq(s.staffTotp.id, row.id));
      await markSession(ctx);
      await audit(db(), { actorUserId: ctx.user.id, action: "auth.totp_verified", entityType: "user", entityId: String(ctx.user.id) });
      return { ok: true, recoveryUsed: false };
    }
    const h = hashRecovery(input.code);
    const left = row.recoveryHashes ?? [];
    if (left.includes(h)) {
      await db().update(s.staffTotp).set({ recoveryHashes: left.filter((x) => x !== h) }).where(eq(s.staffTotp.id, row.id));
      await markSession(ctx);
      await audit(db(), { actorUserId: ctx.user.id, action: "auth.totp_recovery_used", entityType: "user", entityId: String(ctx.user.id), after: { left: left.length - 1 } });
      return { ok: true, recoveryUsed: true };
    }
    throw badRequest("The code is not correct");
  }),

  /** Turns it off for oneself: needs a current code and a recently confirmed device. Not allowed when compulsory. */
  disable: staffOnly.input(z.object({ code: codeInput })).mutation(async ({ ctx, input }) => {
    await assertRecentlyConfirmed(ctx);
    const platform = (await getSettings()).platform as { requireStaffTotp?: boolean };
    if (platform.requireStaffTotp === true) throw badRequest("Two-step verification is compulsory for staff on this platform");
    const row = await rowFor(ctx.user.id);
    if (!row?.enabledAt) throw badRequest("Two-step verification is not on");
    if (matchStep(base32Decode(decrypt(row.secretEnc)), input.code) === null) throw badRequest("The code is not correct");
    await db().update(s.staffTotp).set({ enabledAt: null, lastStep: null, recoveryHashes: null }).where(eq(s.staffTotp.id, row.id));
    clearTotpCache();
    await audit(db(), { actorUserId: ctx.user.id, action: "auth.totp_disabled", entityType: "user", entityId: String(ctx.user.id) });
    return { ok: true };
  }),
});

/** For the admin side: who has it on (staff list), and the super admin reset for a lost phone. */
export async function totpEnabledUserIds(): Promise<Set<number>> {
  const rows = await db().select({ userId: s.staffTotp.userId }).from(s.staffTotp).where(isNotNull(s.staffTotp.enabledAt));
  return new Set(rows.map((r) => r.userId));
}
export async function resetTotpFor(userId: number) {
  await db().update(s.staffTotp).set({ enabledAt: null, lastStep: null, recoveryHashes: null }).where(eq(s.staffTotp.userId, userId));
  clearTotpCache();
}
