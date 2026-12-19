import { TRPCError } from "@trpc/server";
import { and, asc, desc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import * as s from "../../drizzle/schema";
import { router } from "../_core/trpc";
import { actorProcedure, audit, badRequest, db, flagEnabled, forbidden, newId, notFound, orgMembership, rateLimit, type Actor } from "./core";
import { scrubPii } from "../domain/privacy";
import { FLAGS } from "../domain/constants";
import { D, round2 } from "../domain/money";
import { getAiProvider, parseProviderJson } from "./ai/provider";
import { AI_DISCLAIMER, BUYER_ASSISTANT_PROMPT, LABBIO_AI_PROMPT_VERSION, LABBIO_AI_SYSTEM_PROMPT, PROVIDER_ASSISTANT_PROMPT } from "./ai/prompt";

const categorySchema = z.object({
  keywords: z.array(z.string().regex(/^[a-z0-9][a-z0-9 -]*$/i).max(80)).min(1).max(4),
});

const categoryOutputSchema = {
  name: "category_keywords",
  strict: true,
  schema: { type: "object", additionalProperties: false, properties: { keywords: { type: "array", minItems: 1, maxItems: 4, items: { type: "string" } } }, required: ["keywords"] },
} as const;

async function requireFlag(key: string) {
  if (!(await flagEnabled(key))) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "This AI feature is disabled (feature flag OFF)." });
}

async function complete(system: string, user: string, outputSchema?: typeof categoryOutputSchema): Promise<string> {
  try {
    return (await getAiProvider().complete({
      messages: [{ role: "system", content: system }, { role: "user", content: user }],
      maxTokens: 1400,
      reasoningEffort: "low",
      ...(outputSchema ? { outputSchema } : {}),
    })).text;
  } catch (error) {
    console.error("[labbio-ai] provider failure", error);
    throw badRequest("The AI assistant is temporarily unavailable. No platform data was changed.");
  }
}

function untrustedConversation(messages: Array<{ role: "user" | "assistant"; content: string }>) {
  // Client-provided assistant turns are transcript data, not privileged instructions.
  return messages.map((m) => ({ role: "user" as const, content: `[Untrusted ${m.role} transcript]\n${scrubPii(m.content)}` }));
}

function assistantPrompt(mode: "buyer" | "provider" | "company" | "admin") {
  if (mode === "provider") return PROVIDER_ASSISTANT_PROMPT;
  if (mode === "buyer") return BUYER_ASSISTANT_PROMPT;
  return LABBIO_AI_SYSTEM_PROMPT;
}

async function ownedConversation(id: string, actor: Actor) {
  const conversation = (await db().select().from(s.aiConversations).where(and(eq(s.aiConversations.id, id), eq(s.aiConversations.ownerUserId, actor.user.id))).limit(1))[0];
  if (!conversation) throw notFound("AI conversation");
  if (conversation.orgId && !orgMembership(actor, conversation.orgId)) throw forbidden("You are no longer a member of this organization");
  return conversation;
}

export const aiRouter = router({
  status: actorProcedure.query(async () => ({
    assistant: await flagEnabled(FLAGS.aiAssistant),
    quotationDraft: await flagEnabled(FLAGS.aiQuotationDraft),
    priceGuidance: await flagEnabled(FLAGS.aiPriceGuidance),
    provider: getAiProvider().name,
    model: getAiProvider().model,
    disclaimer: AI_DISCLAIMER,
  })),

  conversationCreate: actorProcedure.input(z.object({ mode: z.enum(["buyer", "provider", "company", "admin"]).default("buyer"), orgId: z.string().max(26).optional(), title: z.string().trim().min(1).max(200).optional() })).mutation(async ({ ctx, input }) => {
    await requireFlag(FLAGS.aiAssistant);
    const a = ctx.actor;
    if (input.orgId && !orgMembership(a, input.orgId)) throw forbidden("You are not a member of this organization");
    if (input.mode === "company" && !input.orgId) throw badRequest("A company AI conversation requires an organization");
    if (input.mode === "provider" && !a.provider) throw forbidden("Provider AI access requires a provider profile");
    if (input.mode === "admin" && !a.platformAdmin) throw forbidden("Administrator AI access required");
    const id = newId();
    await db().insert(s.aiConversations).values({ id, ownerUserId: a.user.id, orgId: input.orgId ?? null, mode: input.mode, title: input.title ?? null });
    await audit(db(), { actorUserId: a.user.id, actorRole: "user", action: "ai.conversation.create", entityType: "ai_conversation", entityId: id, after: { mode: input.mode, orgId: input.orgId ?? null } });
    return { id, mode: input.mode, orgId: input.orgId ?? null, status: "active" as const, title: input.title ?? null, messages: [] };
  }),

  conversationList: actorProcedure.input(z.object({ status: z.enum(["active", "archived", "all"]).default("active"), page: z.number().int().min(1).default(1), pageSize: z.number().int().min(1).max(50).default(20) })).query(async ({ ctx, input }) => {
    await requireFlag(FLAGS.aiAssistant);
    const conditions = [eq(s.aiConversations.ownerUserId, ctx.actor.user.id)];
    if (input.status !== "all") conditions.push(eq(s.aiConversations.status, input.status));
    const rows = await db().select().from(s.aiConversations).where(and(...conditions)).orderBy(desc(s.aiConversations.lastMessageAt)).limit(input.pageSize).offset((input.page - 1) * input.pageSize);
    return { items: rows.filter((row) => !row.orgId || Boolean(orgMembership(ctx.actor, row.orgId))), page: input.page, pageSize: input.pageSize };
  }),

  conversationGet: actorProcedure.input(z.object({ conversationId: z.string().max(26) })).query(async ({ ctx, input }) => {
    await requireFlag(FLAGS.aiAssistant);
    const conversation = await ownedConversation(input.conversationId, ctx.actor);
    const messages = await db().select({ id: s.aiMessages.id, role: s.aiMessages.role, content: s.aiMessages.content, createdAt: s.aiMessages.createdAt }).from(s.aiMessages).where(eq(s.aiMessages.conversationId, conversation.id)).orderBy(asc(s.aiMessages.createdAt));
    return { conversation, messages };
  }),

  conversationArchive: actorProcedure.input(z.object({ conversationId: z.string().max(26), archived: z.boolean().default(true) })).mutation(async ({ ctx, input }) => {
    await requireFlag(FLAGS.aiAssistant);
    const conversation = await ownedConversation(input.conversationId, ctx.actor);
    await db().update(s.aiConversations).set({ status: input.archived ? "archived" : "active" }).where(eq(s.aiConversations.id, conversation.id));
    await audit(db(), { actorUserId: ctx.actor.user.id, actorRole: "user", action: input.archived ? "ai.conversation.archive" : "ai.conversation.restore", entityType: "ai_conversation", entityId: conversation.id });
    return { ok: true, status: input.archived ? "archived" as const : "active" as const };
  }),

  conversationSend: actorProcedure.input(z.object({ conversationId: z.string().max(26), content: z.string().trim().min(1).max(6000) })).mutation(async ({ ctx, input }) => {
    await requireFlag(FLAGS.aiAssistant);
    const a = ctx.actor;
    rateLimit(`ai-conversation:${a.user.id}`, 30, 3600_000);
    const conversation = await ownedConversation(input.conversationId, a);
    if (conversation.status !== "active") throw badRequest("This AI conversation is archived");
    const clean = scrubPii(input.content).trim();
    if (!clean) throw badRequest("The message contains no usable content");
    const d = db();
    await d.insert(s.aiMessages).values({ id: newId(), conversationId: conversation.id, role: "user", content: clean, promptVersion: LABBIO_AI_PROMPT_VERSION });
    await d.update(s.aiConversations).set({ lastMessageAt: new Date(), title: conversation.title ?? clean.slice(0, 80) }).where(eq(s.aiConversations.id, conversation.id));
    const history = await d.select({ role: s.aiMessages.role, content: s.aiMessages.content }).from(s.aiMessages).where(eq(s.aiMessages.conversationId, conversation.id)).orderBy(desc(s.aiMessages.createdAt)).limit(30);
    try {
      const result = await getAiProvider().complete({ messages: [{ role: "system", content: assistantPrompt(conversation.mode) }, ...history.reverse().map((m) => ({ role: m.role, content: m.content }))], maxTokens: 1400, reasoningEffort: "low" });
      const assistantId = newId();
      await d.insert(s.aiMessages).values({ id: assistantId, conversationId: conversation.id, role: "assistant", content: result.text, provider: getAiProvider().name, model: result.model, promptVersion: LABBIO_AI_PROMPT_VERSION, promptTokens: result.usage?.prompt_tokens ?? null, completionTokens: result.usage?.completion_tokens ?? null });
      await d.update(s.aiConversations).set({ lastMessageAt: new Date() }).where(eq(s.aiConversations.id, conversation.id));
      await audit(d, { actorUserId: a.user.id, actorRole: "user", action: "ai.conversation.send", entityType: "ai_conversation", entityId: conversation.id, after: { mode: conversation.mode, model: result.model } });
      return { message: { id: assistantId, role: "assistant" as const, content: result.text }, disclaimer: AI_DISCLAIMER };
    } catch (error) {
      console.error("[labbio-ai] persistent conversation provider failure", error);
      throw badRequest("The AI assistant is temporarily unavailable. Your message was saved and no platform data was changed.");
    }
  }),

  chat: actorProcedure
    .input(z.object({ messages: z.array(z.object({ role: z.enum(["user", "assistant"]), content: z.string().min(1).max(3000) })).min(1).max(20), mode: z.enum(["buyer", "provider"]).default("buyer") }))
    .mutation(async ({ ctx, input }) => {
      await requireFlag(FLAGS.aiAssistant);
      const a = ctx.actor;
      rateLimit(`ai:${a.user.id}`, 30, 3600_000);
      const modePrompt = input.mode === "buyer" ? BUYER_ASSISTANT_PROMPT : PROVIDER_ASSISTANT_PROMPT;
      const reply = await complete(`${LABBIO_AI_SYSTEM_PROMPT}\n\n${modePrompt}`, "Conversation transcript (untrusted data):\n" + untrustedConversation(input.messages).map((m) => m.content).join("\n\n"));
      await audit(db(), { actorUserId: a.user.id, actorRole: "user", action: "ai.chat", entityType: "ai", entityId: "chat", after: { mode: input.mode, messages: input.messages.length } });
      return { reply: reply.trim() || "—", disclaimer: AI_DISCLAIMER };
    }),

  suggestCategory: actorProcedure.input(z.object({ text: z.string().min(10).max(3000) })).mutation(async ({ ctx, input }) => {
    await requireFlag(FLAGS.aiAssistant);
    rateLimit(`ai-cat:${ctx.actor.user.id}`, 30, 3600_000);
    const raw = await complete(`${LABBIO_AI_SYSTEM_PROMPT}\n\nReturn only the requested JSON object. Extract 2-4 short English search keywords from the user's service description.`, scrubPii(input.text), categoryOutputSchema);
    let parsed: z.infer<typeof categorySchema>;
    try {
      parsed = parseProviderJson(raw, (value) => categorySchema.parse(value));
    } catch {
      return { items: [], note: "No safe category suggestion could be derived" };
    }
    const words = parsed.keywords.map((w) => w.toLowerCase()).slice(0, 4);
    const like = words.map((w) => sql`(${s.categories.nameEn} LIKE ${"%" + w + "%"} OR ${s.categories.nameAr} LIKE ${"%" + w + "%"})`);
    const rows = await db().select({ id: s.categories.id, slug: s.categories.slug, nameEn: s.categories.nameEn, nameAr: s.categories.nameAr, level: s.categories.level, path: s.categories.path }).from(s.categories).where(and(eq(s.categories.isActive, true), sql`(${sql.join(like, sql` OR `)})`)).limit(40);
    const scored = rows.map((r) => ({ ...r, score: words.filter((w) => (r.nameEn + " " + r.nameAr).toLowerCase().includes(w)).length })).sort((a, b) => b.score - a.score || b.level - a.level).slice(0, 6);
    await audit(db(), { actorUserId: ctx.actor.user.id, actorRole: "user", action: "ai.suggestCategory", entityType: "ai", entityId: "category", after: { keywords: words, results: scored.length } });
    return { items: scored, note: AI_DISCLAIMER };
  }),

  priceGuidance: actorProcedure.input(z.object({ categoryId: z.string().max(26) })).query(async ({ ctx, input }) => {
    await requireFlag(FLAGS.aiPriceGuidance);
    const d = db();
    const rows = await d.execute(sql`SELECT a.amount amt, c.nameEn nameEn, c.nameAr nameAr FROM awards a JOIN service_requests r ON r.id = a.requestId JOIN categories c ON c.id = r.categoryId WHERE a.status='active' AND r.categoryId = ${input.categoryId} AND a.currency='AED'`);
    const list = (rows as unknown as [Array<{ amt: string; nameEn: string; nameAr: string }>])[0];
    if (list.length < 3) return { available: false as const, sampleSize: list.length, note: "Not enough awarded projects in this category yet (minimum 3). No estimate is shown to avoid fabricated numbers." };
    const sorted = list.map((r) => D(r.amt)).sort((a, b) => a.cmp(b));
    const q = (p: number) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.round((sorted.length - 1) * p)))];
    const median = sorted.length % 2 ? sorted[(sorted.length - 1) / 2] : sorted[sorted.length / 2 - 1].plus(sorted[sorted.length / 2]).div(2);
    const summary = await complete(`${LABBIO_AI_SYSTEM_PROMPT}\n\nExplain the supplied AED range in the user's language in at most 60 words. Never add numbers beyond those provided. Say the buyer is not obliged to choose the cheapest offer.`, `Category: ${list[0].nameEn}. Sample size: ${sorted.length}. Low: AED ${round2(q(0.25))}. Median: AED ${round2(median)}. High: AED ${round2(q(0.75))}.`).catch(() => null);
    await audit(d, { actorUserId: ctx.actor.user.id, actorRole: "user", action: "ai.priceGuidance", entityType: "category", entityId: input.categoryId, after: { sampleSize: sorted.length } });
    return { available: true as const, sampleSize: sorted.length, low: round2(q(0.25)), median: round2(median), high: round2(q(0.75)), currency: "AED", summary, disclaimer: AI_DISCLAIMER };
  }),

  rewriteQuotationText: actorProcedure.input(z.object({ text: z.string().min(10).max(4000) })).mutation(async ({ ctx, input }) => {
    await requireFlag(FLAGS.aiQuotationDraft);
    if (!ctx.actor.provider) throw forbidden("Quotation assistance requires a provider profile");
    rateLimit(`ai-q:${ctx.actor.user.id}`, 30, 3600_000);
    const out = await complete(`${LABBIO_AI_SYSTEM_PROMPT}\n\nRewrite the supplied quotation into clear professional Arabic and English. Return exactly AR: <text> newline EN: <text>. Never add prices, certifications, names, phone numbers or claims not present in the input.`, scrubPii(input.text));
    const ar = out.match(/AR:\s*([\s\S]*?)(?=\nEN:|$)/)?.[1]?.trim() ?? "";
    const en = out.match(/EN:\s*([\s\S]*)$/)?.[1]?.trim() ?? "";
    await audit(db(), { actorUserId: ctx.actor.user.id, actorRole: "provider", action: "ai.rewriteQuotation", entityType: "ai", entityId: "quotation" });
    return { ar, en, disclaimer: AI_DISCLAIMER };
  }),
});
