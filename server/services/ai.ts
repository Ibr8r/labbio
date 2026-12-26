import { TRPCError } from "@trpc/server";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import * as s from "../../drizzle/schema";
import { router } from "../_core/trpc";
import { actorProcedure, audit, badRequest, db, flagEnabled, forbidden, rateLimit } from "./core";
import { scrubPii } from "../domain/privacy";
import { FLAGS } from "../domain/constants";
import { D, round2 } from "../domain/money";
import { getAiProvider, parseProviderJson } from "./ai/provider";
import { AI_DISCLAIMER, LABBIO_AI_SYSTEM_PROMPT } from "./ai/prompt";
import { accountInput, parseAccount } from "./accountScope";
import { audienceOf, requirePart } from "./marketIndex/userView";
import { priceCardFor } from "./marketIndex/userRouter";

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
    throw badRequest("This AI feature is temporarily unavailable. No platform data was changed.");
  }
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

  /**
   * P24 (phase 3): the price guidance reads the market index's published release through the one user read layer, like
   * every other price shown to users. Its old own calculation (whole award amounts, no normalisation) is kept below as
   * legacyPriceGuidance and is no longer called (owner decision: out of use, not deleted without approval).
   */
  priceGuidance: actorProcedure.input(z.object({ categoryId: z.string().max(26), account: accountInput })).query(async ({ ctx, input }) => {
    await requireFlag(FLAGS.aiPriceGuidance);
    const scope = parseAccount(ctx.actor, input.account ?? "buyer")!;
    const audience = audienceOf(scope);
    await requirePart("price_card", audience);
    const card = await priceCardFor(audience, { categoryId: input.categoryId, emirateCode: null, kind: null });
    const c = card.award;
    await audit(db(), { actorUserId: ctx.actor.user.id, actorRole: "user", action: "ai.priceGuidance", entityType: "category", entityId: input.categoryId, after: { release: card.release?.version ?? null, shown: !!c } });
    if (!c) return { available: false as const, sampleSize: 0, note: "Not enough independent awarded work in this category yet. No estimate is shown, to protect providers' prices and avoid fabricated numbers." };
    // the count is a band (owner decision): its lower edge, never the exact number
    return { available: true as const, sampleSize: c.transactions.from, low: c.typicalLow, median: c.median, high: c.typicalHigh, currency: "AED", summary: null, disclaimer: AI_DISCLAIMER };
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

/**
 * P24: the price guidance's original calculation, out of use since phase 3 (owner decision: not deleted without
 * approval). It read whole award amounts per category without the index's normalisation. Not called anywhere.
 */
export async function legacyPriceGuidance(ctx: { actor: { user: { id: number } } }, input: { categoryId: string }) {
    await requireFlag(FLAGS.aiPriceGuidance);
    const d = db();
    // P1 (security, 26 Dec 2026): the same publication rule as the market index — at least 30 awards from 10
    // independent providers and 10 independent buyers, no provider above 20%, accounts of one establishment or owner
    // counted as one party, demo and test accounts (P11: the shared creation markers, demoMarker.ts) and self-dealing left out. Below that, no price is returned at all.
    const { makePartyResolver } = await import("./marketIndex/build");
    const { partyCounts, publishable } = await import("./marketIndex/stats");
    const { getMarketSettings } = await import("./marketIndex/settings");
    const { demoUserCondition } = await import("./marketIndex/demoMarker");
    const rows = await d.execute(sql`SELECT a.amount amt, a.providerUserId pu, q.providerOrgId po, a.buyerUserId bu, a.buyerOrgId bo, c.nameEn nameEn, c.nameAr nameAr
      FROM awards a JOIN service_requests r ON r.id = a.requestId JOIN categories c ON c.id = r.categoryId JOIN quotations q ON q.id = a.quotationId
      WHERE a.status='active' AND r.categoryId = ${input.categoryId} AND a.currency='AED'
        AND NOT EXISTS (SELECT 1 FROM users u WHERE u.id IN (a.providerUserId, a.buyerUserId) AND ${demoUserCondition("u")})`);
    const raw = (rows as unknown as [Array<{ amt: string; pu: number | null; po: string | null; bu: number | null; bo: string | null; nameEn: string; nameAr: string }>])[0];
    const [orgs, owners, settings] = await Promise.all([
      d.execute(sql`SELECT id, sourceOrgId, createdByUserId FROM organizations`),
      d.execute(sql`SELECT orgId, userId FROM organization_members WHERE orgRole = 'owner' AND status = 'active' AND userId IS NOT NULL ORDER BY createdAt`),
      getMarketSettings(d),
    ]);
    const parties = makePartyResolver((orgs as unknown as [Array<{ id: string; sourceOrgId: string | null; createdByUserId: number | null }>])[0], (owners as unknown as [Array<{ orgId: string; userId: number }>])[0]);
    const list = raw.map((r) => ({ ...r, providerParty: parties.provider(r.pu, r.po), buyerParty: parties.buyer(r.bu, r.bo) })).filter((r) => r.providerParty !== r.buyerParty);
    const blocked = publishable(partyCounts(list), settings.thresholds);
    if (blocked) return { available: false as const, sampleSize: 0, note: "Not enough independent awarded work in this category yet. No estimate is shown, to protect providers' prices and avoid fabricated numbers." };
    const sorted = list.map((r) => D(r.amt)).sort((a, b) => a.cmp(b));
    const q = (p: number) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.round((sorted.length - 1) * p)))];
    const median = sorted.length % 2 ? sorted[(sorted.length - 1) / 2] : sorted[sorted.length / 2 - 1].plus(sorted[sorted.length / 2]).div(2);
    const summary = await complete(`${LABBIO_AI_SYSTEM_PROMPT}\n\nExplain the supplied AED range in the user's language in at most 60 words. Never add numbers beyond those provided. Say the buyer is not obliged to choose the cheapest offer.`, `Category: ${list[0].nameEn}. Sample size: ${sorted.length}. Low: AED ${round2(q(0.25))}. Median: AED ${round2(median)}. High: AED ${round2(q(0.75))}.`).catch(() => null);
    await audit(d, { actorUserId: ctx.actor.user.id, actorRole: "user", action: "ai.priceGuidance", entityType: "category", entityId: input.categoryId, after: { sampleSize: sorted.length } });
    return { available: true as const, sampleSize: sorted.length, low: round2(q(0.25)), median: round2(median), high: round2(q(0.75)), currency: "AED", summary, disclaimer: AI_DISCLAIMER };
}
