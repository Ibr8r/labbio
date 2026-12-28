/**
 * «رأيك في لبيبد»: a short platform satisfaction question in the dashboards and a staff board.
 *
 * Asked only to people who have used the platform (an account at least 7 days old with a published request, a
 * submitted offer or a project), at most once every 90 days; «later» hides it for 14 days. Comments are stored with
 * contact details masked and are shown to staff without names. The score is the usual 0–10 «would you recommend»
 * question: 9–10 promoters, 7–8 passives, 0–6 detractors; NPS = % promoters − % detractors.
 */
import { and, desc, eq, gte, isNotNull, or, sql } from "drizzle-orm";
import { z } from "zod";
import * as s from "../../drizzle/schema";
import { router } from "../_core/trpc";
import { scrubPii } from "../domain/privacy";
import { actorProcedure, badRequest, db, newId, rateLimit, staffProcedure } from "./core";

const ASK_EVERY_DAYS = 90, LATER_DAYS = 14, MIN_ACCOUNT_DAYS = 7;
const DAY = 86_400_000;
const accountKind = z.enum(["buyer", "company", "provider", "supplier"]);

export function nps(scores: number[]) {
  if (!scores.length) return { nps: null as number | null, promoters: 0, passives: 0, detractors: 0, answers: 0 };
  const promoters = scores.filter((x) => x >= 9).length, detractors = scores.filter((x) => x <= 6).length;
  return { nps: Math.round(((promoters - detractors) / scores.length) * 100), promoters, passives: scores.length - promoters - detractors, detractors, answers: scores.length };
}

async function isDue(userId: number, createdAt: Date, now = Date.now()) {
  if (now - new Date(createdAt).getTime() < MIN_ACCOUNT_DAYS * DAY) return false;
  const d = db();
  const last = (await d.select({ score: s.platformFeedback.score, at: s.platformFeedback.createdAt }).from(s.platformFeedback).where(eq(s.platformFeedback.userId, userId)).orderBy(desc(s.platformFeedback.createdAt)).limit(1))[0];
  if (last) {
    const age = now - new Date(last.at).getTime();
    if (last.score !== null && age < ASK_EVERY_DAYS * DAY) return false;
    if (last.score === null && age < LATER_DAYS * DAY) return false;
  }
  // has used the platform: a published request, a submitted offer or a project
  const [r, q, p] = await Promise.all([
    d.select({ id: s.serviceRequests.id }).from(s.serviceRequests).where(and(eq(s.serviceRequests.buyerUserId, userId), isNotNull(s.serviceRequests.publishedAt))).limit(1),
    d.select({ id: s.quotations.id }).from(s.quotations).where(and(eq(s.quotations.providerUserId, userId), isNotNull(s.quotations.submittedAt))).limit(1),
    d.select({ id: s.projects.id }).from(s.projects).where(or(eq(s.projects.buyerUserId, userId), eq(s.projects.providerUserId, userId))).limit(1),
  ]);
  return Boolean(r.length || q.length || p.length);
}

export const satisfactionRouter = router({
  due: actorProcedure.query(async ({ ctx }) => ({ due: await isDue(ctx.actor.user.id, ctx.actor.user.createdAt) })),

  answer: actorProcedure.input(z.object({ score: z.number().int().min(0).max(10), comment: z.string().trim().max(1000).optional(), accountKind })).mutation(async ({ ctx, input }) => {
    const me = ctx.actor.user.id;
    rateLimit(`satisfaction:${me}`, 5, 3600_000);
    const d = db();
    const recent = await d.select({ id: s.platformFeedback.id }).from(s.platformFeedback).where(and(eq(s.platformFeedback.userId, me), isNotNull(s.platformFeedback.score), gte(s.platformFeedback.createdAt, new Date(Date.now() - ASK_EVERY_DAYS * DAY)))).limit(1);
    if (recent.length) throw badRequest("You already answered recently. Thank you");
    await d.insert(s.platformFeedback).values({ id: newId(), userId: me, score: input.score, comment: input.comment ? scrubPii(input.comment) : null, accountKind: input.accountKind });
    return { ok: true };
  }),

  later: actorProcedure.input(z.object({ accountKind })).mutation(async ({ ctx, input }) => {
    await db().insert(s.platformFeedback).values({ id: newId(), userId: ctx.actor.user.id, score: null, accountKind: input.accountKind });
    return { ok: true };
  }),

  /** Staff board: NPS for the period, by account type and by month, and the latest comments (no names). */
  board: staffProcedure("reports.view").input(z.object({ days: z.number().int().min(7).max(730).default(90) })).query(async ({ input }) => {
    const d = db();
    const since = new Date(Date.now() - input.days * DAY);
    const rows = await d.select({ score: s.platformFeedback.score, comment: s.platformFeedback.comment, accountKind: s.platformFeedback.accountKind, createdAt: s.platformFeedback.createdAt })
      .from(s.platformFeedback).where(and(isNotNull(s.platformFeedback.score), gte(s.platformFeedback.createdAt, since))).orderBy(desc(s.platformFeedback.createdAt)).limit(5000);
    const later = (await d.select({ n: sql<number>`COUNT(*)` }).from(s.platformFeedback).where(and(sql`${s.platformFeedback.score} IS NULL`, gte(s.platformFeedback.createdAt, since))))[0]?.n ?? 0;
    const scores = rows.map((r) => r.score!);
    const byKind = ["buyer", "company", "provider", "supplier"].map((k) => ({ kind: k, ...nps(rows.filter((r) => r.accountKind === k).map((r) => r.score!)) }));
    const months = new Map<string, number[]>();
    for (const r of rows) { const m = new Date(r.createdAt).toISOString().slice(0, 7); months.set(m, [...(months.get(m) ?? []), r.score!]); }
    const byMonth = [...months.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([month, sc]) => ({ month, ...nps(sc) }));
    const distribution = Array.from({ length: 11 }, (_, i) => scores.filter((x) => x === i).length);
    const comments = rows.filter((r) => r.comment).slice(0, 30).map((r) => ({ score: r.score!, comment: r.comment!, accountKind: r.accountKind, createdAt: r.createdAt }));
    return { days: input.days, overall: nps(scores), laterCount: Number(later), byKind, byMonth, distribution, comments };
  }),
});
