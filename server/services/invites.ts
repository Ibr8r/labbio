/**
 * «ادعُ غيرك»: a personal invite link and how many people joined through it. No rewards, points or money:
 * the page only shows the count, so the platform's business model is unchanged.
 *
 * The link is /join/<code>. The browser keeps the code, and right after a new person signs in for the first time
 * the client calls claim(): it counts only for an account made in the last 7 days that has no inviter yet, and never
 * for the inviter themself. The inviter hears that someone joined, without the new person's name or contact.
 */
import { randomInt } from "node:crypto";
import { and, desc, eq, inArray, isNotNull, isNull } from "drizzle-orm";
import { z } from "zod";
import * as s from "../../drizzle/schema";
import { publicProcedure, router } from "../_core/trpc";
import { actorProcedure, db, notify, rateLimit } from "./core";

const ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"; // no 0/O, 1/I/L
const CLAIM_WINDOW_MS = 7 * 86_400_000;
export const codeInput = z.string().trim().toUpperCase().regex(/^[A-Z0-9]{8}$/);

const makeCode = () => Array.from({ length: 8 }, () => ALPHABET[randomInt(ALPHABET.length)]).join("");

/** The person's code, made on first use (retrying the rare clash). */
async function ensureCode(userId: number): Promise<string> {
  const d = db();
  const row = (await d.select({ c: s.users.inviteCode }).from(s.users).where(eq(s.users.id, userId)).limit(1))[0];
  if (row?.c) return row.c;
  for (let i = 0; i < 5; i++) {
    const code = makeCode();
    try {
      await d.update(s.users).set({ inviteCode: code }).where(and(eq(s.users.id, userId), isNull(s.users.inviteCode)));
      const again = (await d.select({ c: s.users.inviteCode }).from(s.users).where(eq(s.users.id, userId)).limit(1))[0];
      if (again?.c) return again.c;
    } catch (e) {
      if (!/Duplicate|ER_DUP_ENTRY/i.test(String((e as Error)?.message ?? e))) throw e;
    }
  }
  throw new Error("Could not make an invite code");
}

const firstName = (name: string | null | undefined) => (name ?? "").trim().split(/\s+/)[0]?.slice(0, 30) || null;

export const inviteRouter = router({
  /** My link and its count: joined, and how many of them have since posted a request or sent an offer. */
  mine: actorProcedure.query(async ({ ctx }) => {
    const me = ctx.actor.user.id;
    const code = await ensureCode(me);
    const d = db();
    const joined = await d.select({ id: s.users.id, at: s.users.invitedAt }).from(s.users).where(eq(s.users.invitedByUserId, me)).orderBy(desc(s.users.invitedAt));
    const ids = joined.map((j) => j.id);
    let active = 0;
    if (ids.length) {
      const [reqs, quotes] = await Promise.all([
        d.select({ u: s.serviceRequests.buyerUserId }).from(s.serviceRequests).where(and(inArray(s.serviceRequests.buyerUserId, ids), isNotNull(s.serviceRequests.publishedAt))).groupBy(s.serviceRequests.buyerUserId),
        d.select({ u: s.quotations.providerUserId }).from(s.quotations).where(and(inArray(s.quotations.providerUserId, ids), isNotNull(s.quotations.submittedAt))).groupBy(s.quotations.providerUserId),
      ]);
      active = new Set([...reqs.map((r) => r.u), ...quotes.map((q) => q.u)]).size;
    }
    return { code, path: `/join/${code}`, joined: ids.length, active, lastJoinedAt: joined[0]?.at ?? null };
  }),

  /** What the join page shows: whether the link works, and the inviter's first name (they shared the link). */
  preview: publicProcedure.input(z.object({ code: codeInput })).query(async ({ input }) => {
    const u = (await db().select({ name: s.users.name, status: s.users.status }).from(s.users).where(eq(s.users.inviteCode, input.code)).limit(1))[0];
    return u && u.status === "active" ? { valid: true as const, inviter: firstName(u.name) } : { valid: false as const, inviter: null };
  }),

  /** Called once by the client after a first sign-in. Silently does nothing when it does not apply. */
  claim: actorProcedure.input(z.object({ code: codeInput })).mutation(async ({ ctx, input }) => {
    const me = ctx.actor.user;
    rateLimit(`invite-claim:${me.id}`, 10, 3600_000);
    const d = db();
    const row = (await d.select({ createdAt: s.users.createdAt, invitedByUserId: s.users.invitedByUserId }).from(s.users).where(eq(s.users.id, me.id)).limit(1))[0];
    if (!row || row.invitedByUserId || Date.now() - new Date(row.createdAt).getTime() > CLAIM_WINDOW_MS) return { counted: false };
    const inviter = (await d.select({ id: s.users.id, status: s.users.status }).from(s.users).where(eq(s.users.inviteCode, input.code)).limit(1))[0];
    if (!inviter || inviter.status !== "active" || inviter.id === me.id) return { counted: false };
    // only while no inviter is set (two claims at once: the first wins)
    await d.update(s.users).set({ invitedByUserId: inviter.id, invitedAt: new Date() }).where(and(eq(s.users.id, me.id), isNull(s.users.invitedByUserId)));
    const fresh = (await d.select({ by: s.users.invitedByUserId }).from(s.users).where(eq(s.users.id, me.id)).limit(1))[0];
    if (fresh?.by !== inviter.id) return { counted: false };
    await notify(d, [inviter.id], { type: "invite.joined", titleAr: "انضم شخص جديد عبر دعوتك", titleEn: "Someone joined through your invite", bodyAr: "شكراً لتعريف غيرك بلبيبد.", bodyEn: "Thanks for telling others about LabiBid.", link: "/account/invite", dedupeKey: `invite:${me.id}` });
    return { counted: true };
  }),
});

