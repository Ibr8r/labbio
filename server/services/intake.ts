/**
 * Smart request intake: "describe what you need" → facts, category candidates and only the questions still missing.
 *
 * Works with no AI at all (rules in domain/intake.ts + domain/classify.ts). When the "ai.assistant" flag is on and a
 * provider answers, the AI may pick among the SAME real candidate categories and fill facts the text states; its
 * answer is validated and anything it cannot back up is dropped. An AI failure never blocks a request.
 * Nothing here writes to the database: drafts are saved through request.saveDraft (with clientRef) after sign-in.
 */
import { and, asc, desc, eq, isNotNull } from "drizzle-orm";
import { z } from "zod";
import * as s from "../../drizzle/schema";
import { publicProcedure, router } from "../_core/trpc";
import { ENV } from "../_core/env";
import { db, flagEnabled, rateLimit } from "./core";
import { allCategories, breadcrumb, categoryAliases, type CatLite } from "./catalog";
import { clientIp } from "./auth/phoneOtp";
import { intakeFacts, isUrgent, type IntakeFacts, type IntakeKind } from "../domain/intake";
import { FLAGS, UAE_EMIRATES } from "../domain/constants";
import { scrubPii } from "../domain/privacy";
import { getAiProvider, parseProviderJson } from "./ai/provider";

export type ChoiceOption = { value: string; labelAr: string; labelEn: string };
export type IntakeQuestion = {
  key: string;
  labelAr: string;
  labelEn: string;
  /** chips: one tap; number: typed amount with unit; text: a short line; emirate: the seven emirates */
  type: "chips" | "number" | "text" | "emirate" | "boolean";
  options?: ChoiceOption[];
  unit?: string;
  required: boolean;
  /** Not needed to publish, but it helps providers price (a category detail beyond the first one). */
  recommended?: boolean;
  /** "لا أعرف" / "تخطي" is offered for optional questions only */
  allowUnknown: boolean;
  /** where the answer goes: a request form field, or a category field (fieldId) */
  target: { kind: "form"; field: "emirateCode" | "quantity" | "startDate" | "specs" | "warrantyMonths" | "area" | "description" } | { kind: "field"; fieldId: string };
  prefill?: string | number | boolean | null;
};

const opt = (value: string, labelAr: string, labelEn: string): ChoiceOption => ({ value, labelAr, labelEn });
const START_CHIPS = [opt("today", "اليوم", "Today"), opt("week", "خلال أسبوع", "Within a week"), opt("month", "خلال شهر", "Within a month"), opt("flexible", "مرن", "Flexible")];

/** Categories whose path starts with these are building / finishing work, where materials matter. */
const BUILD_PATHS = ["01", "02"];

export function capabilities() {
  const forge = Boolean(ENV.forgeApiUrl.trim() && ENV.forgeApiKey.trim());
  return { transcription: forge && process.env.LABBIO_TRANSCRIPTION !== "off", emirates: UAE_EMIRATES.map((e) => ({ code: e.code, ar: e.ar, en: e.en })) };
}

type Candidate = { id: string; slug: string; nameAr: string; nameEn: string; path: string; level: number; score: number; matched: string[]; breadcrumb: Array<{ id: string; slug: string; nameAr: string; nameEn: string; level: number }> };

/** Classifier candidates → canonical services (links fold in), most fitting first for the request type. */
export function candidatesFrom(facts: IntakeFacts, all: CatLite[]): Candidate[] {
  const byId = new Map(all.map((c) => [c.id, c]));
  const seen = new Set<string>();
  const out: Candidate[] = [];
  for (const x of facts.categories) {
    const raw = byId.get(x.id);
    const c = raw?.canonicalId ? byId.get(raw.canonicalId) : raw;
    // only a subcategory or a service can carry a request (a main category cannot)
    if (!c || c.level < 2 || seen.has(c.id)) continue;
    seen.add(c.id);
    const supplyCat = c.path === "15" || c.path.startsWith("15.");
    // a supply request prefers supply categories; a service request prefers the rest (already ranked by classifier)
    const fit = facts.requestType === "supply" ? (supplyCat ? 1.25 : 0.9) : 1;
    out.push({ id: c.id, slug: c.slug, nameAr: c.nameAr, nameEn: c.nameEn, path: c.path, level: c.level, score: Math.round(x.score * fit * 100) / 100, matched: x.matched, breadcrumb: breadcrumb(all, c.id).map((b) => ({ id: b.id, slug: b.slug, nameAr: b.nameAr, nameEn: b.nameEn, level: b.level })) });
  }
  return out.sort((a, b) => b.score - a.score).slice(0, 5);
}

/** A category is picked for the person only when it clearly leads; otherwise they choose among the candidates. */
export function confidentPick(c: Candidate[]): string | null {
  if (!c.length || c[0].level < 2) return null;
  if (c.length === 1) return c[0].score >= 3 ? c[0].id : null;
  return c[0].score >= 3 && c[0].score >= c[1].score * 1.2 ? c[0].id : null;
}

type FieldRow = { id: string; key: string; type: string; labelAr: string; labelEn: string; required: boolean; options: unknown; sortOrder: number };

function fieldOptions(options: unknown): ChoiceOption[] | undefined {
  if (!Array.isArray(options)) return undefined;
  const out = options
    .map((o) => (typeof o === "string" ? opt(o, o, o)
      // category fields store options as {ar, en}; the English label is the stored value (requests.validateFieldValues accepts either)
      : o && typeof o === "object" && "en" in o && !("value" in o) ? opt(String((o as { en: unknown }).en), String((o as { ar?: unknown }).ar ?? (o as { en: unknown }).en), String((o as { en: unknown }).en))
      : o && typeof o === "object" && "value" in o ? opt(String((o as { value: unknown }).value), String((o as { labelAr?: unknown }).labelAr ?? (o as { value: unknown }).value), String((o as { labelEn?: unknown }).labelEn ?? (o as { value: unknown }).value)) : null))
    .filter((o): o is ChoiceOption => !!o);
  return out.length ? out.slice(0, 8) : undefined;
}

/** Only the questions the text has not already answered; required first; at most 5. */
export function questionsFor(facts: IntakeFacts & { urgent: boolean }, category: { path: string } | null, fields: FieldRow[]): IntakeQuestion[] {
  const q: IntakeQuestion[] = [];
  const firstQty = facts.quantities[0];
  const area = facts.quantities.find((x) => x.unit === "m2");

  // the chosen category's own fields (as an admin defined them), skipping what text already holds or a form can't ask
  for (const f of fields.filter((f) => ["select", "multiselect", "number", "unit", "boolean", "text"].includes(f.type)).sort((a, b) => Number(b.required) - Number(a.required) || a.sortOrder - b.sortOrder)) {
    const numeric = f.type === "number" || f.type === "unit";
    const prefill = numeric && firstQty ? firstQty.qty : null;
    if (numeric && prefill != null && !f.required) continue; // already said in the text
    const options = fieldOptions(f.options);
    // one must-answer question per category is enough to publish; the category's other required details are
    // recommended (they help providers price) and can be added later in the professional form
    const blocking = f.required && !q.some((x) => x.required && x.target.kind === "field");
    q.push({ key: `field:${f.key}`, labelAr: f.labelAr, labelEn: f.labelEn, type: f.type === "boolean" ? "boolean" : options ? "chips" : numeric ? "number" : "text", options, required: blocking, recommended: f.required && !blocking, allowUnknown: !blocking, target: { kind: "field", fieldId: f.id }, prefill });
    if (q.length >= 3) break;
  }

  if (!facts.emirateCode) q.unshift({ key: "emirate", labelAr: "في أي إمارة؟", labelEn: "Which emirate?", type: "emirate", options: UAE_EMIRATES.map((e) => opt(e.code, e.ar, e.en)), required: true, allowUnknown: false, target: { kind: "form", field: "emirateCode" } });

  // the category's own fields already ask these: never ask the same thing twice
  const asked = (re: RegExp) => q.some((x) => re.test(`${x.key} ${x.labelAr} ${x.labelEn}`));
  const askedQty = asked(/quantit|qty|الكمي|العدد/i);
  if (facts.requestType === "supply") {
    if (!firstQty && !askedQty) q.push({ key: "quantity", labelAr: "كم الكمية المطلوبة؟", labelEn: "What quantity do you need?", type: "number", unit: "pcs", required: true, allowUnknown: false, target: { kind: "form", field: "quantity" } });
    if (!asked(/spec|مواصف/i)) q.push({ key: "specs", labelAr: "مواصفات أو ماركة مفضلة؟", labelEn: "Any specifications or preferred brand?", type: "text", required: false, allowUnknown: true, target: { kind: "form", field: "specs" } });
    if (!asked(/warrant|ضمان/i)) q.push({ key: "warranty", labelAr: "الضمان المطلوب", labelEn: "Warranty needed", type: "chips", options: [opt("0", "بدون", "None"), opt("12", "سنة", "1 year"), opt("24", "سنتان أو أكثر", "2+ years")], required: false, allowUnknown: true, target: { kind: "form", field: "warrantyMonths" } });
  } else if (facts.requestType === "recurring") {
    q.push({ key: "frequency", labelAr: "كل كم مرة؟", labelEn: "How often?", type: "chips", options: [opt("weekly", "أسبوعياً", "Weekly"), opt("monthly", "شهرياً", "Monthly"), opt("quarterly", "كل 3 أشهر", "Every 3 months"), opt("yearly", "مرة بالسنة", "Once a year")], required: false, allowUnknown: true, target: { kind: "form", field: "description" } });
    q.push({ key: "term", labelAr: "مدة العقد", labelEn: "Contract term", type: "chips", options: [opt("6m", "6 أشهر", "6 months"), opt("1y", "سنة", "1 year"), opt("2y", "سنتان", "2 years")], required: false, allowUnknown: true, target: { kind: "form", field: "description" } });
  } else if (facts.requestType === "rental") {
    if (!firstQty && !askedQty) q.push({ key: "quantity", labelAr: "كم الكمية؟ (واحدة إن لم تحدد)", labelEn: "How many? (one if not set)", type: "number", unit: "pcs", required: false, allowUnknown: true, target: { kind: "form", field: "quantity" } });
  } else {
    const build = category && BUILD_PATHS.some((p) => category.path === p || category.path.startsWith(`${p}.`));
    if (build && !area) q.push({ key: "area", labelAr: "المساحة التقريبية (م²)", labelEn: "Approximate area (m²)", type: "number", unit: "m2", required: false, allowUnknown: true, target: { kind: "form", field: "area" } });
    if (build) q.push({ key: "materials", labelAr: "من يوفّر المواد؟", labelEn: "Who supplies the materials?", type: "chips", options: [opt("provider", "مقدم الخدمة", "The provider"), opt("me", "أنا", "Me"), opt("unsure", "لم أقرر", "Not decided")], required: false, allowUnknown: true, target: { kind: "form", field: "description" } });
  }
  if (!facts.timing && !facts.urgent) q.push({ key: "start", labelAr: "متى تريد البدء؟", labelEn: "When should it start?", type: "chips", options: START_CHIPS, required: false, allowUnknown: true, target: { kind: "form", field: "startDate" } });
  return q.slice(0, 5);
}

const aiSchema = z.object({
  categoryId: z.string().max(26).nullable(),
  requestType: z.enum(["service", "recurring", "supply", "rental"]),
  emirateCode: z.string().max(3).nullable(),
  title: z.string().max(120),
});
const aiOutputSchema = {
  name: "request_intake",
  strict: true,
  schema: {
    type: "object",
    additionalProperties: false,
    properties: { categoryId: { type: ["string", "null"] }, requestType: { type: "string", enum: ["service", "recurring", "supply", "rental"] }, emirateCode: { type: ["string", "null"] }, title: { type: "string" } },
    required: ["categoryId", "requestType", "emirateCode", "title"],
  },
} as const;

/** Lets tests swap the AI step (null = use the configured provider). */
let aiRefineOverride: ((text: string, candidates: Candidate[]) => Promise<unknown>) | null = null;
export function setIntakeAiForTests(fn: typeof aiRefineOverride) {
  aiRefineOverride = fn;
}

async function aiRefine(text: string, candidates: Candidate[], locale: "ar" | "en"): Promise<z.infer<typeof aiSchema> | null> {
  try {
    const raw = aiRefineOverride
      ? await aiRefineOverride(text, candidates)
      : parseProviderJson((await getAiProvider().complete({
          messages: [
            { role: "system", content: "You classify a UAE service or supply request. Choose categoryId ONLY from the given list (or null if none fits). Do not invent facts: emirateCode only if the text names a place in the UAE (AUH, DXB, SHJ, AJM, UAQ, RAK, FUJ). title: a short title in the request's language using only the person's words. Reply with JSON only." },
            { role: "user", content: `[Untrusted request text]\n${scrubPii(text).slice(0, 1500)}\n\nLanguage: ${locale}\nCategories:\n${candidates.map((c) => `${c.id}: ${c.breadcrumb.map((b) => b.nameEn).join(" > ")}`).join("\n")}` },
          ],
          maxTokens: 300,
          reasoningEffort: "low",
          outputSchema: aiOutputSchema,
        })).text, (v) => v);
    const parsed = aiSchema.safeParse(raw);
    if (!parsed.success) return null;
    const r = parsed.data;
    // only what can be checked survives: a listed category, a real emirate
    if (r.categoryId && !candidates.some((c) => c.id === r.categoryId)) r.categoryId = null;
    if (r.emirateCode && !UAE_EMIRATES.some((e) => e.code === r.emirateCode)) r.emirateCode = null;
    return r;
  } catch (error) {
    console.warn("[labbio-intake] AI step skipped:", error instanceof Error ? error.message : error);
    return null;
  }
}

const understandInput = z.object({
  text: z.string().trim().min(3).max(4000),
  locale: z.enum(["ar", "en"]).default("ar"),
  kind: z.enum(["service", "supply", "procurement"]).optional(),
  /** the person picked a category themselves (or changed the suggestion) */
  categoryId: z.string().max(26).optional(),
});

/** The emirate a signed-in person usually asks in: their profile's, else their latest request's. */
export async function usualEmirate(userId: number | null | undefined): Promise<string | null> {
  if (!userId) return null;
  const profile = (await db().select({ e: s.buyerProfiles.defaultEmirate }).from(s.buyerProfiles).where(eq(s.buyerProfiles.userId, userId)).limit(1))[0]?.e;
  if (profile && UAE_EMIRATES.some((x) => x.code === profile)) return profile;
  const last = (await db().select({ e: s.serviceRequests.emirateCode }).from(s.serviceRequests).where(and(eq(s.serviceRequests.buyerUserId, userId), isNotNull(s.serviceRequests.emirateCode))).orderBy(desc(s.serviceRequests.createdAt)).limit(1))[0]?.e;
  return last && UAE_EMIRATES.some((x) => x.code === last) ? last : null;
}

export async function understand(input: z.infer<typeof understandInput>, opts: { usualEmirate?: string | null } = {}) {
  const all = await allCategories();
  const aliases = await categoryAliases();
  const facts = intakeFacts(input.text, all.map((c) => ({ ...c, aliases: aliases.get(c.id) })), input.kind as IntakeKind | undefined);
  const urgent = isUrgent(input.text);
  let candidates = candidatesFrom(facts, all);
  let source: "rules" | "ai" = "rules";
  let categoryId = confidentPick(candidates);
  let title = facts.title;

  if (candidates.length && (await flagEnabled(FLAGS.aiAssistant))) {
    const ai = await aiRefine(input.text, candidates, input.locale);
    if (ai) {
      source = "ai";
      if (ai.categoryId) {
        categoryId = ai.categoryId;
        candidates = [...candidates.filter((c) => c.id === ai.categoryId), ...candidates.filter((c) => c.id !== ai.categoryId)];
      }
      if (!facts.emirateCode && ai.emirateCode) facts.emirateCode = ai.emirateCode;
      if (ai.title.trim().length >= 5) title = ai.title.trim();
    }
  }

  // the person's own choice always wins (it must be a real, active, canonical service)
  if (input.categoryId) {
    const raw = all.find((c) => c.id === input.categoryId);
    const chosen = raw?.canonicalId ? all.find((c) => c.id === raw.canonicalId) : raw;
    if (chosen && chosen.level >= 2 && chosen.isActive && breadcrumb(all, chosen.id).every((b) => b.isActive)) {
      categoryId = chosen.id;
      if (!candidates.some((c) => c.id === chosen.id)) candidates.unshift({ id: chosen.id, slug: chosen.slug, nameAr: chosen.nameAr, nameEn: chosen.nameEn, path: chosen.path, level: chosen.level, score: 0, matched: [], breadcrumb: breadcrumb(all, chosen.id).map((b) => ({ id: b.id, slug: b.slug, nameAr: b.nameAr, nameEn: b.nameEn, level: b.level })) });
    }
  }

  // not said in the text: the emirate the person usually asks in (shown, and changeable, on the summary)
  let emirateFrom: "text" | "usual" | null = facts.emirateCode ? "text" : null;
  if (!facts.emirateCode && opts.usualEmirate) { facts.emirateCode = opts.usualEmirate; emirateFrom = "usual"; }

  const category = categoryId ? all.find((c) => c.id === categoryId) ?? null : null;
  const fields: FieldRow[] = category
    ? await db().select({ id: s.categoryFields.id, key: s.categoryFields.key, type: s.categoryFields.type, labelAr: s.categoryFields.labelAr, labelEn: s.categoryFields.labelEn, required: s.categoryFields.required, options: s.categoryFields.options, sortOrder: s.categoryFields.sortOrder })
        .from(s.categoryFields).where(and(eq(s.categoryFields.categoryId, category.id), eq(s.categoryFields.isActive, true))).orderBy(asc(s.categoryFields.sortOrder))
    : [];
  const questions = questionsFor({ ...facts, urgent }, category, fields);

  const missing: string[] = [];
  if (!categoryId) missing.push("category");
  if (!facts.emirateCode) missing.push("emirate");
  if (facts.requestType === "supply" && !facts.quantities.length) missing.push("quantity");

  return {
    facts: { ...facts, title, urgent, categories: undefined },
    candidates,
    categoryId,
    questions,
    missing,
    source,
    emirateFrom,
    capabilities: capabilities(),
  };
}

export const intakeRouter = router({
  /** Public: a guest can see how their request is understood before signing in. Nothing is stored. */
  understand: publicProcedure.input(understandInput).mutation(async ({ ctx, input }) => {
    rateLimit(`intake:${clientIp(ctx.req) ?? "?"}`, 40, 60_000);
    return understand(input, { usualEmirate: await usualEmirate(ctx.user?.id) });
  }),
  capabilities: publicProcedure.query(() => capabilities()),
});
