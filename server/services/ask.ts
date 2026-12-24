/**
 * «اسأل لبيبد»: the assistant in every dashboard.
 * Phase 1 answers without an AI model: it reads the asker's own records for the account they are in
 * (the same account filters as the dashboard lists), and the published help answers that staff write.
 * Questions it cannot answer are kept for staff; the answer staff write becomes a help answer it knows from then on.
 * It never acts on anything (decision D-015): it answers and links to the page where the person decides.
 */
import { and, desc, eq, inArray, isNull, isNotNull, sql } from "drizzle-orm";
import { z } from "zod";
import * as s from "../../drizzle/schema";
import { router } from "../_core/trpc";
import { actorLabel, actorProcedure, audit, badRequest, db, flagEnabled, newId, notFound, rateLimit, staffProcedure, type Actor } from "./core";
import { accountInput, accountSide, parseAccount, partyFilter, type AccountScope } from "./accountScope";
import { approvalsFor, pendingFor, withAccounts, type PendingItem } from "./pending";
import { FLAGS } from "../domain/constants";
import { scrubPii } from "../domain/privacy";
import { detectIntent, isHowQuestion, rankHelp, sameQuestion, type AskAction, type AskAnswer, type AskIntent, type AskItem, type HelpEntry } from "../../shared/ask";

export const ASK_PROMPT_VERSION = "ask.rules.v1";
const LIST = 5;

const REQUEST_STATUS: Record<string, [string, string]> = {
  draft: ["مسودة لم تُنشر", "Draft, not published"], pending_approval: ["بانتظار الموافقة الداخلية", "Awaiting internal approval"],
  published: ["منشور ويستقبل العروض", "Published, receiving offers"], closed: ["انتهى استقبال العروض — بانتظار قرارك", "Offers closed — awaiting your decision"],
  awarded: ["تمت الترسية", "Awarded"], partially_awarded: ["ترسية جزئية", "Partly awarded"], no_award: ["أُغلق دون ترسية", "Closed without award"],
  in_progress: ["قيد التنفيذ", "In progress"], completed: ["مكتمل", "Completed"], cancelled: ["ملغى", "Cancelled"], expired: ["انتهت مدته", "Expired"], disputed: ["عليه نزاع", "In dispute"],
};
const PROJECT_STATUS: Record<string, [string, string]> = {
  awaiting_confirmation: ["بانتظار التأكيد", "Awaiting confirmation"], scheduled: ["مجدول", "Scheduled"], in_progress: ["قيد التنفيذ", "In progress"],
  awaiting_acceptance: ["سُلّم العمل — بانتظار القبول", "Delivered — awaiting acceptance"], completed: ["مكتمل", "Completed"], cancelled: ["ملغى", "Cancelled"], disputed: ["عليه نزاع", "In dispute"],
};
const QUOTE_STATUS: Record<string, [string, string]> = {
  draft: ["مسودة", "Draft"], submitted: ["مقدَّم", "Submitted"], revised: ["معدَّل", "Revised"], withdrawn: ["مسحوب", "Withdrawn"], shortlisted: ["في القائمة المختصرة", "Shortlisted"],
  accepted: ["فاز", "Won"], rejected: ["لم يفز", "Not chosen"], expired: ["انتهت صلاحيته", "Expired"],
};
const INVOICE_STATUS: Record<string, [string, string]> = {
  issued: ["صادرة — بانتظار الدفع", "Issued — awaiting payment"], pending: ["بانتظار الدفع", "Awaiting payment"], partially_paid: ["مدفوعة جزئياً", "Partly paid"], overdue: ["متأخرة", "Overdue"],
};
const PENDING_LABEL: Partial<Record<PendingItem["kind"], [string, string]>> = {
  sign_contract: ["عقد بانتظار توقيعك", "Contract awaiting your signature"], decide_offers: ["عروض بانتظار قرارك", "Offers awaiting your decision"],
  accept_delivery: ["عمل مسلَّم بانتظار قبولك", "Delivered work awaiting your acceptance"], accept_milestone: ["مرحلة منجزة بانتظار قبولك", "A finished milestone awaits your acceptance"],
  pay_invoice: ["فاتورة بانتظار الدفع", "Invoice to pay"], approve_request: ["طلب بانتظار موافقتك", "Request awaiting your approval"], no_offers: ["طلب لم يصله عرض بعد", "Request with no offers yet"],
  answer_questions: ["أسئلة بانتظار جوابك", "Questions awaiting your answer"], final_offer: ["دعوة لتقديم عرض نهائي", "Invited to give a final offer"],
  start_work: ["عمل مجدول للبدء", "Work scheduled to start"], reconfirm_quote: ["عرض يحتاج إعادة تأكيد", "An offer to reconfirm"], warranty_claim: ["طلب ضمان", "Warranty claim"],
};

const st = (m: Record<string, [string, string]>, k: string) => m[k] ?? [k, k];

/** Where the account's pages live. */
function bases(scope: AccountScope) {
  const q = scope.kind === "company" || scope.kind === "supplier" ? `?org=${scope.orgId}` : "";
  const root = scope.kind === "buyer" ? "/app" : scope.kind === "company" ? "/company" : scope.kind === "provider" ? "/provider" : "/supplier";
  return { root, q, side: accountSide(scope) };
}

const answer = (ar: string, en: string, items: AskItem[] = [], actions: AskAction[] = []): AskAnswer => ({ ar, en, items, actions });
const link = (labelAr: string, labelEn: string, href: string): AskAction => ({ kind: "link", labelAr, labelEn, href });

async function requestsAnswer(a: Actor, scope: AccountScope, onlyWithOffers: boolean): Promise<AskAnswer> {
  const d = db();
  const { root, q } = bases(scope);
  const where = partyFilter(a, scope, s.serviceRequests as never);
  const offers = sql<number>`(SELECT COUNT(*) FROM quotations q WHERE q.requestId = service_requests.id AND q.status IN ('submitted','revised','shortlisted'))`;
  const rows = await d.select({ id: s.serviceRequests.id, no: s.serviceRequests.requestNo, title: s.serviceRequests.title, status: s.serviceRequests.status, deadline: s.serviceRequests.quotesDeadline, offers })
    .from(s.serviceRequests).where(onlyWithOffers ? and(where, inArray(s.serviceRequests.status, ["published", "closed"]), sql`${offers} > 0`) : where)
    .orderBy(desc(s.serviceRequests.updatedAt)).limit(LIST);
  const items = rows.map((r) => {
    const [ar, en] = st(REQUEST_STATUS, r.status);
    const n = Number(r.offers ?? 0);
    const live = r.status === "published" || r.status === "closed";
    return { title: r.title, ref: r.no, subAr: live ? `${ar} · العروض: ${n}` : ar, subEn: live ? `${en} · Offers: ${n}` : en, href: `${root}/requests/${r.id}${q}` };
  });
  const all = link("كل الطلبات", "All requests", `${root}/requests${q}`);
  if (!items.length) {
    return onlyWithOffers
      ? answer("لا توجد عروض مفتوحة على طلباتك في هذا الحساب الآن.", "No open offers on your requests in this account right now.", [], [all])
      : answer("لا توجد طلبات في هذا الحساب بعد. يمكنك إنشاء طلبك الأول الآن.", "There are no requests in this account yet. You can create your first one now.", [], [link("طلب جديد", "New request", `/request${q}`)]);
  }
  return onlyWithOffers
    ? answer("هذه طلباتك التي وصلتها عروض. افتح الطلب لتقارن العروض وتختار؛ القرار لك وحدك.", "These are your requests with offers. Open one to compare and choose; the decision is yours alone.", items, [all])
    : answer(`هذه آخر طلباتك في هذا الحساب (${items.length}):`, `Your latest requests in this account (${items.length}):`, items, [all]);
}

async function projectsAnswer(a: Actor, scope: AccountScope): Promise<AskAnswer> {
  const { root, q } = bases(scope);
  const rows = await db().select({ id: s.projects.id, no: s.projects.projectNo, title: s.projects.title, status: s.projects.status, progress: s.projects.progress })
    .from(s.projects).where(partyFilter(a, scope, s.projects as never)).orderBy(desc(s.projects.updatedAt)).limit(LIST);
  if (!rows.length) return answer("لا توجد مشاريع في هذا الحساب بعد. يبدأ المشروع بعد الترسية وتوقيع العقد.", "No projects in this account yet. A project starts after the award and the signed contract.");
  const items = rows.map((r) => {
    const [ar, en] = st(PROJECT_STATUS, r.status);
    const started = r.status === "in_progress" || r.status === "awaiting_acceptance";
    return { title: r.title, ref: r.no, subAr: started ? `${ar} · الإنجاز ${r.progress}%` : ar, subEn: started ? `${en} · ${r.progress}% done` : en, href: `${root}/projects/${r.id}${q}` };
  });
  return answer("هذه آخر مشاريعك وحالتها:", "Your latest projects and where they stand:", items, [link("كل المشاريع", "All projects", `${root}/projects${q}`)]);
}

async function contractsAnswer(a: Actor, scope: AccountScope): Promise<AskAnswer> {
  const { root, q, side } = bases(scope);
  const mine = side === "buyer" ? ["issued", "signed_provider"] : ["issued", "signed_buyer"];
  const rows = await db().select({ id: s.contracts.id, no: s.contracts.contractNo, status: s.contracts.status, title: s.serviceRequests.title })
    .from(s.contracts).innerJoin(s.serviceRequests, eq(s.serviceRequests.id, s.contracts.requestId))
    .where(partyFilter(a, scope, s.contracts as never)).orderBy(desc(s.contracts.updatedAt)).limit(LIST);
  if (!rows.length) return answer("لا توجد عقود في هذا الحساب بعد.", "No contracts in this account yet.");
  const items = rows.map((r) => {
    const toSign = mine.includes(r.status);
    const waitOther = r.status === "signed_buyer" || r.status === "signed_provider";
    const [ar, en] = toSign ? ["بانتظار توقيعك", "Awaiting your signature"] : waitOther ? ["بانتظار توقيع الطرف الآخر", "Awaiting the other party's signature"] : r.status === "active" ? ["نشط", "Active"] : r.status === "completed" ? ["مكتمل", "Completed"] : r.status === "cancelled" ? ["ملغى", "Cancelled"] : [r.status, r.status];
    return { title: r.title, ref: r.no, subAr: ar, subEn: en, href: `${root}/contracts/${r.id}${q}` };
  });
  const toSign = rows.filter((r) => mine.includes(r.status)).length;
  return answer(toSign ? `لديك عقود بانتظار توقيعك: ${toSign}. راجع العقد قبل التوقيع.` : "هذه آخر عقودك:", toSign ? `Contracts awaiting your signature: ${toSign}. Review before signing.` : "Your latest contracts:", items, [link("كل العقود", "All contracts", `${root}/contracts${q}`)]);
}

async function invoicesAnswer(a: Actor, scope: AccountScope): Promise<AskAnswer> {
  const { root, q, side } = bases(scope);
  const rows = await db().select({ id: s.invoices.id, no: s.invoices.invoiceNo, status: s.invoices.status, total: s.invoices.total, dueAt: s.invoices.dueDate })
    .from(s.invoices).where(and(partyFilter(a, scope, s.invoices as never), inArray(s.invoices.status, ["issued", "pending", "partially_paid", "overdue"])))
    .orderBy(desc(s.invoices.updatedAt)).limit(LIST);
  const all = link("كل الفواتير", "All invoices", `${root}/invoices${q}`);
  if (!rows.length) return answer(side === "buyer" ? "لا توجد فواتير مستحقة عليك في هذا الحساب." : "لا توجد فواتير غير مدفوعة لك في هذا الحساب.", side === "buyer" ? "No invoices due in this account." : "No unpaid invoices for you in this account.", [], [all]);
  const items = rows.map((r) => {
    const [ar, en] = st(INVOICE_STATUS, r.status);
    return { title: `${r.total} AED`, ref: r.no, subAr: ar, subEn: en, href: `${root}/invoices/${r.id}${q}` };
  });
  return answer(side === "buyer" ? "هذه الفواتير غير المدفوعة. الدفع يتم من صفحة الفاتورة فقط." : "هذه فواتيرك التي لم تُدفع بعد:", side === "buyer" ? "These invoices are unpaid. Payment happens on the invoice page only." : "Your invoices not paid yet:", items, [all]);
}

async function warrantyAnswer(a: Actor, scope: AccountScope): Promise<AskAnswer> {
  const { root, q } = bases(scope);
  const rows = await db().select({ id: s.projects.id, no: s.projects.projectNo, title: s.projects.title, ends: s.projects.warrantyEndsAt })
    .from(s.projects).where(and(partyFilter(a, scope, s.projects as never), isNotNull(s.projects.warrantyEndsAt), sql`${s.projects.warrantyEndsAt} > NOW()`))
    .orderBy(s.projects.warrantyEndsAt).limit(LIST);
  if (!rows.length) return answer("لا توجد ضمانات سارية في هذا الحساب الآن. يبدأ الضمان من تاريخ قبول العمل.", "No active warranties in this account now. A warranty starts when the work is accepted.");
  const items = rows.map((r) => ({ title: r.title, ref: r.no, subAr: `الضمان ساري حتى ${r.ends!.toISOString().slice(0, 10)}`, subEn: `Warranty until ${r.ends!.toISOString().slice(0, 10)}`, href: `${root}/projects/${r.id}${q}` }));
  return answer("هذه ضماناتك السارية. لطلب إصلاح ضمن الضمان افتح المشروع واضغط «طلب ضمان».", "Your active warranties. To claim a fix, open the project and choose «Warranty claim».", items);
}

async function pendingAnswer(a: Actor, key: string, scope: AccountScope): Promise<AskAnswer> {
  const { root, q } = bases(scope);
  const items = [...(await withAccounts(a.user.id, await pendingFor(a.user.id))), ...(await approvalsFor(a))].filter((i) => i.account === key);
  const page = link("كل ما بانتظارك", "Everything waiting for you", `${root}/pending${q}`);
  if (!items.length) return answer("لا شيء بانتظارك في هذا الحساب الآن.", "Nothing is waiting for you in this account right now.", [], [page]);
  items.sort((x, y) => (x.priority === y.priority ? 0 : x.priority === "high" ? -1 : 1));
  const out = items.slice(0, LIST).map((i) => {
    const [ar, en] = PENDING_LABEL[i.kind] ?? ["خطوة بانتظارك", "A step waiting for you"];
    return { title: i.title, ref: i.ref, subAr: ar, subEn: en, href: i.href ?? `${root}${i.path.startsWith("/") ? i.path : `/${i.path}`}${i.path.includes("?") || !q ? "" : q}` };
  });
  return answer(`بانتظارك ${items.length} ${items.length === 1 ? "خطوة" : "خطوات"}. الأهم أولاً:`, `${items.length} step(s) waiting for you, most urgent first:`, out, [page]);
}

async function myQuotesAnswer(a: Actor, scope: AccountScope): Promise<AskAnswer> {
  const { root, q } = bases(scope);
  const rows = await db().select({ id: s.quotations.id, no: s.quotations.quoteNo, status: s.quotations.status, requestId: s.quotations.requestId, title: s.serviceRequests.title })
    .from(s.quotations).innerJoin(s.serviceRequests, eq(s.serviceRequests.id, s.quotations.requestId))
    .where(partyFilter(a, scope, { buyerUserId: sql`NULL`, buyerOrgId: sql`NULL`, providerUserId: s.quotations.providerUserId, providerOrgId: s.quotations.providerOrgId } as never))
    .orderBy(desc(s.quotations.updatedAt)).limit(LIST);
  if (!rows.length) return answer("لم تقدّم عروضاً من هذا الحساب بعد. تصفّح الفرص المناسبة لك.", "You have not sent offers from this account yet. Browse the opportunities that fit you.", [], [link("الفرص", "Opportunities", `${root}/opportunities${q}`)]);
  const items = rows.map((r) => {
    const [ar, en] = st(QUOTE_STATUS, r.status);
    return { title: r.title, ref: r.no, subAr: ar, subEn: en, href: `${root}/opportunities/${r.requestId}${q}` };
  });
  return answer("هذه آخر عروضك وحالتها:", "Your latest offers and their status:", items, [link("كل عروضي", "All my offers", `${root}/quotes${q}`)]);
}

async function opportunitiesAnswer(scope: AccountScope): Promise<AskAnswer> {
  const { root, q } = bases(scope);
  return answer("الفرص المناسبة لتخصصاتك تجدها في صفحة الفرص، مرتبة حسب الأنسب. ويمكنك حفظ بحث لتصلك فرص جديدة.", "Opportunities that fit your specialties are on the opportunities page, best fit first. You can save a search to be told about new ones.", [], [link("افتح الفرص", "Open opportunities", `${root}/opportunities${q}`)]);
}

async function helpEntries(): Promise<HelpEntry[]> {
  return db().select({ id: s.faqEntries.id, questionAr: s.faqEntries.questionAr, questionEn: s.faqEntries.questionEn, answerAr: s.faqEntries.answerAr, answerEn: s.faqEntries.answerEn })
    .from(s.faqEntries).where(eq(s.faqEntries.isPublished, true));
}

/** The time and date now, in UAE time (the platform's time zone, used for every deadline). */
export function timeAnswer(now = new Date()): AskAnswer {
  const f = (loc: string) => ({
    time: new Intl.DateTimeFormat(loc, { timeZone: "Asia/Dubai", hour: "numeric", minute: "2-digit" }).format(now),
    date: new Intl.DateTimeFormat(loc, { timeZone: "Asia/Dubai", weekday: "long", day: "numeric", month: "long", year: "numeric" }).format(now),
  });
  const ar = f("ar-AE-u-nu-latn"), en = f("en-GB");
  return answer(`الساعة الآن ${ar.time} بتوقيت الإمارات، واليوم ${ar.date}. مواعيد العروض والمزادات في المنصة كلها بهذا التوقيت.`, `It is ${en.time} UAE time, ${en.date}. All offer and auction deadlines on the platform use this time.`);
}

/** Answer one question for one account. Exported for tests. */
export async function answerQuestion(a: Actor, key: string, scope: AccountScope, question: string): Promise<{ intent: AskIntent; answer: AskAnswer; answered: boolean }> {
  const { q } = bases(scope);
  const side = accountSide(scope);
  // a help answer that matches the question closely wins over a guessed data intent
  const help = rankHelp(question, await helpEntries(), 2);
  let intent = detectIntent(question, side);
  const helpAnswer = (): AskAnswer => answer(help[0].answerAr, help[0].answerEn, [], help[1] ? [link(help[1].questionAr, help[1].questionEn, "/help")] : []);
  if (help.length && isHowQuestion(question) && intent !== "human") return { intent: "help", answered: true, answer: helpAnswer() };
  switch (intent) {
    case "greeting": return { intent, answered: true, answer: answer("أهلاً بك! أنا «اسأل لبيبد». اسألني عن طلباتك أو عروضك أو عقودك أو ما ينتظرك، أو عن طريقة استخدام المنصة.", "Hello! I am «Ask LabiBid». Ask me about your requests, offers, contracts or what is waiting for you, or how to use the platform.") };
    case "time": return { intent, answered: true, answer: timeAnswer() };
    case "thanks": return { intent, answered: true, answer: answer("على الرحب والسعة. أنا هنا متى احتجتني.", "You are welcome. I am here whenever you need me.") };
    case "human": return { intent, answered: true, answer: answer("سأحوّلك إلى فريق الدعم. اضغط الزر وسنرسل لهم المحادثة ليكملوا معك.", "I will pass you to the support team. Press the button and we will send them this conversation.", [], [{ kind: "support" }]) };
    case "new_request": return { intent, answered: true, answer: answer("ابدأ طلباً جديداً واختر نوعه، ثم صِف ما تحتاجه وتصلك العروض من المزودين.", "Start a new request, choose its type, describe what you need and offers come to you.", [], [link("طلب جديد", "New request", `/request${q}`)]) };
    case "pending": return { intent, answered: true, answer: await pendingAnswer(a, key, scope) };
    case "requests": return { intent, answered: true, answer: side === "buyer" ? await requestsAnswer(a, scope, false) : await myQuotesAnswer(a, scope) };
    case "offers": return { intent, answered: true, answer: await requestsAnswer(a, scope, true) };
    case "projects": return { intent, answered: true, answer: await projectsAnswer(a, scope) };
    case "contracts": return { intent, answered: true, answer: await contractsAnswer(a, scope) };
    case "invoices": return { intent, answered: true, answer: await invoicesAnswer(a, scope) };
    case "warranty": return { intent, answered: true, answer: await warrantyAnswer(a, scope) };
    case "my_quotes": return { intent, answered: true, answer: await myQuotesAnswer(a, scope) };
    case "opportunities": return { intent, answered: true, answer: await opportunitiesAnswer(scope) };
    default: break;
  }
  intent = "help";
  if (help.length) return { intent, answered: true, answer: helpAnswer() };
  return {
    intent, answered: false,
    answer: answer("لم أجد جواباً لهذا السؤال بعد. سجّلته ليضيف فريقنا الجواب، ويمكنك إرساله للدعم الآن.", "I do not have an answer to this yet. I saved it so our team adds one, and you can send it to support now.", [], [{ kind: "support" }, link("مركز المساعدة", "Help center", "/help")]),
  };
}

async function conversationFor(userId: number, key: string, create: boolean) {
  const d = db();
  const c = (await d.select().from(s.aiConversations).where(and(eq(s.aiConversations.ownerUserId, userId), eq(s.aiConversations.account, key), eq(s.aiConversations.status, "active"))).orderBy(desc(s.aiConversations.lastMessageAt)).limit(1))[0];
  if (c || !create) return c ?? null;
  const id = newId();
  const orgId = key.includes(":") ? key.split(":")[1] : null;
  const mode = key === "buyer" ? "buyer" : key === "provider" || key.startsWith("supplier:") ? "provider" : "company";
  await d.insert(s.aiConversations).values({ id, ownerUserId: userId, orgId, account: key, mode, title: null });
  return (await d.select().from(s.aiConversations).where(eq(s.aiConversations.id, id)).limit(1))[0];
}

const parseAnswer = (content: string): AskAnswer | null => { try { return JSON.parse(content) as AskAnswer; } catch { return null; } };

async function requireOn() {
  if (!(await flagEnabled(FLAGS.askAssistant))) throw badRequest("The assistant is turned off.");
}

const accountKey = accountInput.unwrap();

export const askRouter = router({
  status: actorProcedure.query(async () => ({ enabled: await flagEnabled(FLAGS.askAssistant) })),

  history: actorProcedure.input(z.object({ account: accountKey })).query(async ({ ctx, input }) => {
    parseAccount(ctx.actor, input.account);
    const c = await conversationFor(ctx.actor.user.id, input.account, false);
    if (!c) return { messages: [] };
    const rows = await db().select().from(s.aiMessages).where(eq(s.aiMessages.conversationId, c.id))
      // a question and its answer share the same second: the answer comes after it
      .orderBy(desc(s.aiMessages.createdAt), desc(s.aiMessages.id)).limit(40);
    return {
      messages: rows.reverse().map((m) => ({ id: m.id, role: m.role, text: m.role === "user" ? m.content : null, answer: m.role === "assistant" ? parseAnswer(m.content) : null, feedback: m.feedback, at: m.createdAt })),
    };
  }),

  send: actorProcedure.input(z.object({ account: accountKey, text: z.string().trim().min(1).max(500) })).mutation(async ({ ctx, input }) => {
    await requireOn();
    const a = ctx.actor;
    rateLimit(`ask:${a.user.id}`, 30, 60_000);
    const scope = parseAccount(a, input.account)!;
    const res = await answerQuestion(a, input.account, scope, input.text);
    const c = (await conversationFor(a.user.id, input.account, true))!;
    const d = db();
    // ids order the question before its answer (they share the same second)
    const [qId, aId] = [newId(), newId()].sort();
    const now = new Date();
    // the question is kept as asked for its owner; staff review shows it with numbers and contacts masked
    await d.insert(s.aiMessages).values({ id: qId, conversationId: c.id, role: "user", content: input.text, provider: "rules", promptVersion: ASK_PROMPT_VERSION, intent: res.intent, answered: res.answered, createdAt: now });
    await d.insert(s.aiMessages).values({ id: aId, conversationId: c.id, role: "assistant", content: JSON.stringify(res.answer), provider: "rules", promptVersion: ASK_PROMPT_VERSION, intent: res.intent, createdAt: new Date(now.getTime() + 1) });
    await d.update(s.aiConversations).set({ lastMessageAt: now, ...(c.title ? {} : { title: input.text.slice(0, 200) }) }).where(eq(s.aiConversations.id, c.id));
    return { questionId: qId, id: aId, intent: res.intent, answered: res.answered, answer: res.answer };
  }),

  feedback: actorProcedure.input(z.object({ messageId: z.string().max(26), value: z.enum(["up", "down"]).nullable() })).mutation(async ({ ctx, input }) => {
    const d = db();
    const m = (await d.select({ id: s.aiMessages.id, role: s.aiMessages.role, owner: s.aiConversations.ownerUserId }).from(s.aiMessages)
      .innerJoin(s.aiConversations, eq(s.aiConversations.id, s.aiMessages.conversationId)).where(eq(s.aiMessages.id, input.messageId)).limit(1))[0];
    if (!m || m.owner !== ctx.actor.user.id || m.role !== "assistant") throw notFound("Message");
    await d.update(s.aiMessages).set({ feedback: input.value, resolvedAt: null }).where(eq(s.aiMessages.id, m.id));
    return { ok: true };
  }),

  /** Start over: the conversation is archived, not deleted. */
  clear: actorProcedure.input(z.object({ account: accountKey })).mutation(async ({ ctx, input }) => {
    parseAccount(ctx.actor, input.account);
    await db().update(s.aiConversations).set({ status: "archived" }).where(and(eq(s.aiConversations.ownerUserId, ctx.actor.user.id), eq(s.aiConversations.account, input.account), eq(s.aiConversations.status, "active")));
    return { ok: true };
  }),

  /* ------------------------------------------------------------ staff */

  stats: staffProcedure("support.manage").query(async () => {
    const d = db();
    const [r] = await d.select({
      questions: sql<number>`SUM(${s.aiMessages.role} = 'user')`,
      unanswered: sql<number>`SUM(${s.aiMessages.role} = 'user' AND ${s.aiMessages.answered} = false)`,
      open: sql<number>`SUM(${s.aiMessages.role} = 'user' AND ${s.aiMessages.answered} = false AND ${s.aiMessages.resolvedAt} IS NULL)`,
      up: sql<number>`SUM(${s.aiMessages.feedback} = 'up')`,
      down: sql<number>`SUM(${s.aiMessages.feedback} = 'down')`,
      learned: sql<number>`COUNT(DISTINCT ${s.aiMessages.faqEntryId})`,
    }).from(s.aiMessages).where(eq(s.aiMessages.promptVersion, ASK_PROMPT_VERSION));
    const n = (x: unknown) => Number(x ?? 0);
    return { questions: n(r?.questions), unanswered: n(r?.unanswered), open: n(r?.open), up: n(r?.up), down: n(r?.down), learned: n(r?.learned) };
  }),

  /** Questions with no answer, and answers people marked unhelpful (with the question before them), newest first. */
  review: staffProcedure("support.manage").input(z.object({ kind: z.enum(["unanswered", "down"]), showResolved: z.boolean().default(false) })).query(async ({ input }) => {
    const d = db();
    const conds = [eq(s.aiMessages.promptVersion, ASK_PROMPT_VERSION)];
    if (input.kind === "unanswered") conds.push(eq(s.aiMessages.role, "user"), eq(s.aiMessages.answered, false));
    else conds.push(eq(s.aiMessages.role, "assistant"), eq(s.aiMessages.feedback, "down"));
    if (!input.showResolved) conds.push(isNull(s.aiMessages.resolvedAt));
    const rows = await d.select({ m: s.aiMessages, account: s.aiConversations.account }).from(s.aiMessages)
      .innerJoin(s.aiConversations, eq(s.aiConversations.id, s.aiMessages.conversationId)).where(and(...conds)).orderBy(desc(s.aiMessages.createdAt)).limit(200);
    const out = [];
    for (const { m, account } of rows) {
      let question = m.content;
      let given: AskAnswer | null = null;
      if (m.role === "assistant") {
        given = parseAnswer(m.content);
        const prev = (await d.select({ content: s.aiMessages.content }).from(s.aiMessages)
          .where(and(eq(s.aiMessages.conversationId, m.conversationId), eq(s.aiMessages.role, "user"), sql`${s.aiMessages.createdAt} <= ${m.createdAt}`)).orderBy(desc(s.aiMessages.createdAt)).limit(1))[0];
        question = prev?.content ?? "";
      }
      out.push({ id: m.id, question: scrubPii(question), given: given ? { ar: given.ar, en: given.en } : null, side: account === "provider" || account?.startsWith("supplier:") ? "provider" : "buyer", at: m.createdAt, resolvedAt: m.resolvedAt, faqEntryId: m.faqEntryId });
    }
    // the same question asked many times is shown once, with its count
    const grouped: Array<(typeof out)[number] & { count: number; ids: string[] }> = [];
    for (const r of out) {
      const g = input.kind === "unanswered" ? grouped.find((x) => sameQuestion(x.question, r.question)) : undefined;
      if (g) { g.count += 1; g.ids.push(r.id); }
      else grouped.push({ ...r, count: 1, ids: [r.id] });
    }
    return grouped;
  }),

  /**
   * Staff answer a question once: the answer becomes a published help answer that the assistant (and the help page) use from now on.
   * Every open copy of the same question is marked answered with it. Or staff just mark it reviewed.
   */
  resolve: staffProcedure("support.manage").input(z.object({
    messageId: z.string().max(26),
    faq: z.object({ questionAr: z.string().trim().min(3).max(400), questionEn: z.string().trim().min(3).max(400), answerAr: z.string().trim().min(3).max(4000), answerEn: z.string().trim().min(3).max(4000) }).optional(),
  })).mutation(async ({ ctx, input }) => {
    const d = db();
    const m = (await d.select().from(s.aiMessages).where(eq(s.aiMessages.id, input.messageId)).limit(1))[0];
    if (!m || m.promptVersion !== ASK_PROMPT_VERSION) throw notFound("Question");
    const now = new Date();
    let faqEntryId: string | null = null;
    if (input.faq) {
      faqEntryId = newId();
      const [mx] = await d.select({ n: sql<number>`COALESCE(MAX(${s.faqEntries.sortOrder}), 0)` }).from(s.faqEntries);
      await d.insert(s.faqEntries).values({ id: faqEntryId, ...input.faq, sortOrder: Number(mx?.n ?? 0) + 1, isPublished: true });
    }
    const ids = [m.id];
    if (m.role === "user" && !m.answered) {
      const open = await d.select({ id: s.aiMessages.id, content: s.aiMessages.content }).from(s.aiMessages)
        .where(and(eq(s.aiMessages.promptVersion, ASK_PROMPT_VERSION), eq(s.aiMessages.role, "user"), eq(s.aiMessages.answered, false), isNull(s.aiMessages.resolvedAt)));
      for (const o of open) if (o.id !== m.id && sameQuestion(o.content, m.content)) ids.push(o.id);
    }
    await d.update(s.aiMessages).set({ resolvedAt: now, resolvedByUserId: ctx.actor.user.id, ...(faqEntryId ? { faqEntryId } : {}) }).where(inArray(s.aiMessages.id, ids));
    await audit(d, { actorUserId: ctx.actor.user.id, actorRole: actorLabel(ctx.actor), action: faqEntryId ? "ask.answer_added" : "ask.reviewed", entityType: "ai_message", entityId: m.id, after: { faqEntryId, count: ids.length } });
    return { ok: true, faqEntryId, resolved: ids.length };
  }),
});
