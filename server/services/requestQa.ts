/**
 * Public clarifications on a request. A provider who can see the request asks; the buyer answers once and the
 * question with its answer becomes visible to every provider who can see the request, without naming the asker.
 * Private, one-to-one clarifications stay in the request conversation (messaging.ts).
 */
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import * as s from "../../drizzle/schema";
import { router } from "../_core/trpc";
import { actorProcedure, actorLabel, audit, badRequest, db, forbidden, newId, notFound, notify, rateLimit, type Actor, type DbOrTx } from "./core";
import { assertBuyerAccess } from "./quotes";
import { providerRequestAccess } from "./requests";
import { containsIdentityLeak, filterContactInfo } from "../domain/privacy";

export const QA_OPEN_PER_PROVIDER = 5;

async function loadReq(d: DbOrTx, id: string) {
  const r = (await d.select().from(s.serviceRequests).where(eq(s.serviceRequests.id, id)))[0];
  if (!r) throw notFound("Request");
  return r;
}

function isBuyerSide(a: Actor, r: typeof s.serviceRequests.$inferSelect) {
  try { assertBuyerAccess(a, r, "quote.view"); return true; } catch { return false; }
}

function cleanText(text: string, who: { displayName?: string | null; legalName?: string | null } | null) {
  const t = text.trim();
  if (filterContactInfo(t).blocked) throw badRequest("Remove phone numbers, emails, links and other contact details: questions and answers are shared on the platform only");
  if (who && containsIdentityLeak(t, who)) throw badRequest("Remove your business name: the question is shown to other bidders without your name");
  return t;
}

/** Everyone engaged with the request: providers with an offer (even a draft), who asked, or who opened it. */
async function engagedProviders(d: DbOrTx, requestId: string) {
  const [q, asked, viewed] = await Promise.all([
    d.select({ u: s.quotations.providerUserId }).from(s.quotations).where(and(eq(s.quotations.requestId, requestId), sql`${s.quotations.status} <> 'withdrawn'`)),
    d.select({ u: s.requestQuestions.askedByUserId }).from(s.requestQuestions).where(eq(s.requestQuestions.requestId, requestId)),
    d.select({ u: s.requestViews.providerUserId }).from(s.requestViews).where(eq(s.requestViews.requestId, requestId)),
  ]);
  return [...new Set([...q, ...asked, ...viewed].map((x) => x.u))];
}

export const requestQaRouter = router({
  /** Buyer side: every question (asker never named). Provider side: answered ones plus the provider's own. */
  list: actorProcedure.input(z.object({ requestId: z.string().max(26) })).query(async ({ ctx, input }) => {
    const a = ctx.actor;
    const d = db();
    const r = await loadReq(d, input.requestId);
    const rows = await d.select().from(s.requestQuestions).where(eq(s.requestQuestions.requestId, r.id)).orderBy(asc(s.requestQuestions.createdAt));
    if (isBuyerSide(a, r)) {
      return { side: "buyer" as const, canAnswer: (() => { try { assertBuyerAccess(a, r, "request.publish"); return true; } catch { return false; } })(), open: ["published", "closed"].includes(r.status),
        items: rows.map((x) => ({ id: x.id, question: x.question, answer: x.answer, status: x.status, createdAt: x.createdAt, answeredAt: x.answeredAt, mine: false })) };
    }
    const acc = await providerRequestAccess(d, a, r);
    if (!acc.canSee) throw notFound("Request");
    const deadlineOk = r.status === "published" && (!r.quotesDeadline || r.quotesDeadline.getTime() > Date.now());
    const openMine = rows.filter((x) => x.askedByUserId === a.user.id && x.status === "open").length;
    return {
      side: "provider" as const, canAnswer: false, open: deadlineOk,
      canAsk: deadlineOk && !acc.previewOnly && openMine < QA_OPEN_PER_PROVIDER,
      items: rows.filter((x) => x.status === "answered" || x.askedByUserId === a.user.id)
        .map((x) => ({ id: x.id, question: x.question, answer: x.status === "answered" ? x.answer : null, status: x.status, createdAt: x.createdAt, answeredAt: x.answeredAt, mine: x.askedByUserId === a.user.id })),
    };
  }),

  ask: actorProcedure.input(z.object({ requestId: z.string().max(26), question: z.string().trim().min(8).max(1000) })).mutation(async ({ ctx, input }) => {
    const a = ctx.actor;
    if (!a.provider) throw forbidden("Only providers can ask about a request");
    rateLimit(`qa-ask:${a.user.id}`, 10, 3600_000);
    const d = db();
    const r = await loadReq(d, input.requestId);
    if (r.buyerUserId === a.user.id) throw badRequest("This is your own request");
    const acc = await providerRequestAccess(d, a, r);
    if (!acc.canSee) throw notFound("Request");
    if (acc.previewOnly) throw forbidden("Complete verification to ask about requests");
    if (r.status !== "published" || (r.quotesDeadline && r.quotesDeadline.getTime() <= Date.now())) throw badRequest("Questions close with the offers deadline");
    const open = await d.select({ c: sql<number>`COUNT(*)` }).from(s.requestQuestions).where(and(eq(s.requestQuestions.requestId, r.id), eq(s.requestQuestions.askedByUserId, a.user.id), eq(s.requestQuestions.status, "open")));
    if (Number(open[0]?.c ?? 0) >= QA_OPEN_PER_PROVIDER) throw badRequest(`You already have ${QA_OPEN_PER_PROVIDER} questions waiting for an answer on this request`);
    const question = cleanText(input.question, { displayName: a.provider.displayName, legalName: a.provider.legalName });
    const id = newId();
    await d.insert(s.requestQuestions).values({ id, requestId: r.id, askedByUserId: a.user.id, question });
    await notify(d, [r.buyerUserId], {
      type: "request.question",
      titleAr: "سؤال جديد على طلبك", titleEn: "New question on your request",
      bodyAr: `${r.requestNo}: ${question.slice(0, 160)}`, bodyEn: `${r.requestNo}: ${question.slice(0, 160)}`,
      link: `/app/requests/${r.id}?tab=questions`, priority: "high", dedupeKey: `qa-ask:${id}`,
    });
    await audit(d, { actorUserId: a.user.id, actorRole: "provider", action: "request.question.ask", entityType: "request_question", entityId: id, requestId: r.id });
    return { id };
  }),

  answer: actorProcedure.input(z.object({ questionId: z.string().max(26), answer: z.string().trim().min(2).max(2000) })).mutation(async ({ ctx, input }) => {
    const a = ctx.actor;
    const d = db();
    const q = (await d.select().from(s.requestQuestions).where(eq(s.requestQuestions.id, input.questionId)))[0];
    if (!q) throw notFound("Question");
    const r = await loadReq(d, q.requestId);
    assertBuyerAccess(a, r, "request.publish");
    if (!["published", "closed"].includes(r.status)) throw badRequest(`Request is ${r.status}`);
    const answer = cleanText(input.answer, null);
    const first = q.status !== "answered";
    await d.update(s.requestQuestions).set({ answer, status: "answered", answeredByUserId: a.user.id, answeredAt: new Date() }).where(eq(s.requestQuestions.id, q.id));
    const to = (await engagedProviders(d, r.id)).filter((u) => u !== r.buyerUserId);
    await notify(d, to, {
      type: "request.clarification",
      titleAr: first ? "توضيح جديد على طلب تتابعه" : "تعديل توضيح على طلب تتابعه", titleEn: first ? "New clarification on a request you follow" : "Updated clarification on a request you follow",
      bodyAr: `${r.requestNo}: ${q.question.slice(0, 100)} — راجع الجواب قبل إرسال عرضك أو تعديله.`, bodyEn: `${r.requestNo}: ${q.question.slice(0, 100)} — read the answer before sending or revising your offer.`,
      link: `/provider/opportunities/${r.id}#questions`, dedupeKey: `qa-ans:${q.id}:${Date.now()}`,
    });
    await audit(d, { actorUserId: a.user.id, actorRole: actorLabel(a), action: first ? "request.question.answer" : "request.question.edit", entityType: "request_question", entityId: q.id, requestId: r.id });
    return { ok: true, notified: to.length };
  }),

  /** Buyer sets a question aside (off-topic, duplicate). Only the asker still sees it, marked as not answered publicly. */
  hide: actorProcedure.input(z.object({ questionId: z.string().max(26) })).mutation(async ({ ctx, input }) => {
    const a = ctx.actor;
    const d = db();
    const q = (await d.select().from(s.requestQuestions).where(eq(s.requestQuestions.id, input.questionId)))[0];
    if (!q) throw notFound("Question");
    const r = await loadReq(d, q.requestId);
    assertBuyerAccess(a, r, "request.publish");
    await d.update(s.requestQuestions).set({ status: "hidden" }).where(eq(s.requestQuestions.id, q.id));
    await audit(d, { actorUserId: a.user.id, actorRole: actorLabel(a), action: "request.question.hide", entityType: "request_question", entityId: q.id, requestId: r.id });
    return { ok: true };
  }),
});

/** Open questions per request for a buyer (used by "waiting for you"). */
export async function openQuestionCounts(d: DbOrTx, requestIds: string[]) {
  if (!requestIds.length) return new Map<string, number>();
  const rows = await d.select({ id: s.requestQuestions.requestId, c: sql<number>`COUNT(*)` }).from(s.requestQuestions).where(and(inArray(s.requestQuestions.requestId, requestIds), eq(s.requestQuestions.status, "open"))).groupBy(s.requestQuestions.requestId);
  return new Map(rows.map((x) => [x.id, Number(x.c)]));
}
