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
import { FLAGS, UAE_EMIRATES, type OrgRole } from "../domain/constants";
import { orgCan } from "../domain/permissions";
import { understand } from "./intake";
import { scrubPii } from "../domain/privacy";
import { ASK_CLAUDE_PROMPT_VERSION, askClaude } from "./askClaude";
import { audienceOf, partsOn } from "./marketIndex/userView";
import { priceCardFor } from "./marketIndex/userRouter";
import { periodName, unitLabel } from "../../shared/marketIndex";
import { detectIntent, findReference, isCancel, isSkip, requestNeed, type AskChip, type AskDraft, type AskDraftQuestion, isHowQuestion, isWhereQuestion, rankHelp, sameQuestion, vatAmount, type AskAction, type AskAnswer, type AskIntent, type AskItem, type HelpEntry } from "../../shared/ask";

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
  sign_contract: ["عقد بانتظار توقيعك", "Contract awaiting your signature"], decide_offers: ["عروض بانتظار قرارك", "Offers awaiting your decision"], award_remaining: ["بنود لم تُرسَ بعد", "Items not awarded yet"],
  accept_delivery: ["عمل مسلَّم بانتظار قبولك", "Delivered work awaiting your acceptance"], accept_milestone: ["مرحلة منجزة بانتظار قبولك", "A finished milestone awaits your acceptance"],
  pay_invoice: ["فاتورة بانتظار الدفع", "Invoice to pay"], approve_request: ["طلب بانتظار موافقتك", "Request awaiting your approval"], no_offers: ["طلب لم يصله عرض بعد", "Request with no offers yet"],
  answer_questions: ["أسئلة بانتظار جوابك", "Questions awaiting your answer"], final_offer: ["دعوة لتقديم عرض نهائي", "Invited to give a final offer"],
  redo_milestone: ["مرحلة أعادها العميل لاستكمال العمل", "A milestone the client sent back"], submit_delivery: ["تسليم بانتظار تقديمه", "Delivery to submit"],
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

/** A company's invoices (and a merchant's) follow invoice.view, as the invoices list does: other roles see none here either. */
function invoicesVisible(a: Actor, scope: AccountScope) {
  if (scope.kind !== "company" && scope.kind !== "supplier") return true;
  const m = a.memberships.find((x) => x.orgId === scope.orgId);
  return Boolean(m && orgCan(m.role as OrgRole, "invoice.view"));
}

async function invoicesAnswer(a: Actor, scope: AccountScope): Promise<AskAnswer> {
  const { root, q, side } = bases(scope);
  if (!invoicesVisible(a, scope)) return answer("لا تتيح صلاحيتك في هذه الشركة عرض الفواتير ومطالبات الدفع. يراها المالك والمدير والمالية والمشتريات.", "Your role in this company does not show invoices and payment claims. Owners, managers, finance and procurement see them.");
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

const VERIFY_STATUS: Record<string, [string, string]> = {
  not_submitted: ["لم تُرسل وثائق التوثيق بعد", "Verification documents not sent yet"], pending: ["قيد المراجعة لدى فريق لبيبد", "Being reviewed by the LabiBid team"],
  needs_information: ["مطلوب منك معلومات إضافية", "More information is needed from you"], verified: ["موثَّق", "Verified"], rejected: ["رُفض التوثيق", "Verification rejected"],
  suspended: ["موقوف", "Suspended"], expired: ["انتهت صلاحية التوثيق — جدّد الرخصة", "Verification expired — renew the licence"],
};
const fmtDay = (d: Date | string, loc: string) => new Intl.DateTimeFormat(loc, { timeZone: "Asia/Dubai", weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }).format(new Date(d));

async function notificationsAnswer(a: Actor, key: string, scope: AccountScope): Promise<AskAnswer> {
  const { root, q } = bases(scope);
  const where = and(eq(s.notifications.userId, a.user.id), isNull(s.notifications.readAt), sql`(${s.notifications.scope} = ${key} OR ${s.notifications.scope} = 'all')`);
  const [c] = await db().select({ n: sql<number>`COUNT(*)` }).from(s.notifications).where(where);
  const rows = await db().select({ id: s.notifications.id, titleAr: s.notifications.titleAr, titleEn: s.notifications.titleEn, at: s.notifications.createdAt }).from(s.notifications).where(where).orderBy(desc(s.notifications.createdAt)).limit(LIST);
  const page = link("كل الإشعارات", "All notifications", `${root}/notifications${q}`);
  const n = Number(c?.n ?? 0);
  if (!n) return answer("لا إشعارات جديدة غير مقروءة في هذا الحساب.", "No new unread notifications in this account.", [], [page]);
  const items = rows.map((r) => ({ title: r.titleAr, ref: "", subAr: fmtDay(r.at, "ar-AE-u-nu-latn"), subEn: `${r.titleEn} · ${fmtDay(r.at, "en-GB")}`, href: `${root}/notifications${q}` }));
  return answer(`لديك ${n} إشعاراً غير مقروء. هذه أحدثها:`, `You have ${n} unread notifications. The latest:`, items, [page]);
}

async function auctionsAnswer(a: Actor, scope: AccountScope): Promise<AskAnswer> {
  const { root, q, side } = bases(scope);
  if (side === "provider") {
    const rows = await db().select({ id: s.quotations.id, no: s.quotations.quoteNo, status: s.quotations.status, requestId: s.quotations.requestId, title: s.serviceRequests.title, mode: s.serviceRequests.competitionMode })
      .from(s.quotations).innerJoin(s.serviceRequests, eq(s.serviceRequests.id, s.quotations.requestId))
      .where(and(partyFilter(a, scope, { buyerUserId: sql`NULL`, buyerOrgId: sql`NULL`, providerUserId: s.quotations.providerUserId, providerOrgId: s.quotations.providerOrgId } as never), sql`(${s.serviceRequests.competitionMode} = 'auction' OR ${s.serviceRequests.requestType} = 'tender')`))
      .orderBy(desc(s.quotations.updatedAt)).limit(LIST);
    const page = link("المزادات المفتوحة", "Open auctions", `${root}/auctions${q}`);
    if (!rows.length) return answer("لم تشارك في مزاد أو مناقصة من هذا الحساب بعد. المزادات المفتوحة المناسبة لك في صفحة المزادات.", "You have not joined an auction or tender from this account yet. Open auctions that fit you are on the auctions page.", [], [page]);
    return answer("هذه مشاركاتك في المزادات والمناقصات:", "Your auction and tender entries:", rows.map((r) => { const [ar, en] = st(QUOTE_STATUS, r.status); return { title: r.title, ref: r.no, subAr: ar, subEn: en, href: `${root}/opportunities/${r.requestId}${q}` }; }), [page]);
  }
  const rows = await db().select({ id: s.serviceRequests.id, no: s.serviceRequests.requestNo, title: s.serviceRequests.title, status: s.serviceRequests.status, deadline: s.serviceRequests.quotesDeadline, type: s.serviceRequests.requestType })
    .from(s.serviceRequests).where(and(partyFilter(a, scope, s.serviceRequests as never), sql`(${s.serviceRequests.competitionMode} = 'auction' OR ${s.serviceRequests.requestType} = 'tender')`))
    .orderBy(desc(s.serviceRequests.updatedAt)).limit(LIST);
  const actions = [link("كل الطلبات", "All requests", `${root}/requests${q}`), ...(scope.kind === "company" ? [link("المناقصات", "Tenders", `/company/tenders${q}`)] : [])];
  if (!rows.length) return answer("لا مزادات أو مناقصات في هذا الحساب بعد. عند إنشاء طلب اختر «مزاد عكسي» ليتنافس المزودون على السعر.", "No auctions or tenders in this account yet. When you create a request, choose «reverse auction» so providers compete on price.", [], actions);
  const items = rows.map((r) => {
    const [ar, en] = st(REQUEST_STATUS, r.status);
    const live = r.status === "published";
    return { title: r.title, ref: r.no, subAr: live ? `${ar} · يغلق ${fmtDay(r.deadline, "ar-AE-u-nu-latn")}` : ar, subEn: live ? `${en} · closes ${fmtDay(r.deadline, "en-GB")}` : en, href: `${root}/requests/${r.id}${q}` };
  });
  return answer("هذه مزاداتك ومناقصاتك وحالتها:", "Your auctions and tenders and where they stand:", items, actions);
}

async function visitsAnswer(a: Actor, scope: AccountScope): Promise<AskAnswer> {
  const { root, q, side } = bases(scope);
  const where = side === "provider" ? eq(s.siteVisits.providerUserId, a.user.id) : partyFilter(a, scope, s.serviceRequests as never);
  const rows = await db().select({ id: s.siteVisits.id, at: s.siteVisits.proposedAt, status: s.siteVisits.status, requestId: s.siteVisits.requestId, title: s.serviceRequests.title, no: s.serviceRequests.requestNo })
    .from(s.siteVisits).innerJoin(s.serviceRequests, eq(s.serviceRequests.id, s.siteVisits.requestId)).where(where).orderBy(desc(s.siteVisits.proposedAt)).limit(LIST);
  if (!rows.length) return answer("لا توجد زيارات معاينة في هذا الحساب. يمكن للمزود طلب زيارة للموقع من صفحة الطلب قبل تقديم عرضه.", "No site visits in this account. A provider can ask to visit the site from the request page before giving an offer.");
  const VS: Record<string, [string, string]> = { requested: ["بانتظار الموافقة", "Awaiting approval"], approved: ["مؤكدة", "Confirmed"], declined: ["مرفوضة", "Declined"], completed: ["تمت", "Done"], cancelled: ["ملغاة", "Cancelled"] };
  const items = rows.map((r) => { const [ar, en] = st(VS, r.status); return { title: r.title, ref: r.no, subAr: `${fmtDay(r.at, "ar-AE-u-nu-latn")} · ${ar}`, subEn: `${fmtDay(r.at, "en-GB")} · ${en}`, href: side === "provider" ? `${root}/opportunities/${r.requestId}${q}` : `${root}/requests/${r.requestId}${q}` }; });
  return answer("هذه زيارات المعاينة ومواعيدها (بتوقيت الإمارات):", "Site visits and their times (UAE time):", items);
}

async function maintenanceAnswer(a: Actor, scope: AccountScope): Promise<AskAnswer> {
  const { root, q } = bases(scope);
  const rows = await db().select({ id: s.maintenanceVisits.id, due: s.maintenanceVisits.dueDate, seq: s.maintenanceVisits.seq, projectId: s.projects.id, title: s.projects.title, no: s.projects.projectNo })
    .from(s.maintenanceVisits).innerJoin(s.maintenancePlans, eq(s.maintenancePlans.id, s.maintenanceVisits.planId)).innerJoin(s.projects, eq(s.projects.id, s.maintenancePlans.projectId))
    .where(and(partyFilter(a, scope, s.projects as never), eq(s.maintenanceVisits.status, "scheduled"), eq(s.maintenancePlans.status, "active")))
    .orderBy(s.maintenanceVisits.dueDate).limit(LIST);
  if (!rows.length) return answer("لا توجد زيارات صيانة مجدولة في هذا الحساب. يمكن إضافة عقد صيانة سنوي من صفحة المشروع بعد اكتماله.", "No scheduled maintenance visits in this account. An annual maintenance contract can be added from the project page once it is complete.", [], [link("المشاريع", "Projects", `${root}/projects${q}`)]);
  const items = rows.map((r) => ({ title: r.title, ref: r.no, subAr: `الزيارة ${r.seq} · ${fmtDay(r.due, "ar-AE-u-nu-latn")}`, subEn: `Visit ${r.seq} · ${fmtDay(r.due, "en-GB")}`, href: `${root}/projects/${r.projectId}${q}` }));
  return answer("زيارات الصيانة القادمة، الأقرب أولاً:", "Upcoming maintenance visits, soonest first:", items);
}

async function verificationAnswer(a: Actor, scope: AccountScope): Promise<AskAnswer> {
  const { root, q } = bases(scope);
  if (scope.kind === "buyer") return answer("الحساب الشخصي لا يحتاج إلى توثيق. التوثيق مطلوب لحسابات الشركات والمزودين والتجار، ويكفي مرة واحدة عند فتح الشركة.", "A personal account needs no verification. Verification is for company, provider and merchant accounts, once, when the company is opened.");
  let status: string | undefined;
  if (scope.kind === "company" || scope.kind === "supplier") status = a.memberships.find((m) => m.orgId === scope.orgId)?.org.verificationStatus;
  else status = a.serviceProvider?.verificationStatus;
  const [ar, en] = st(VERIFY_STATUS, status ?? "not_submitted");
  const page = link("صفحة التوثيق", "Verification page", scope.kind === "company" ? `/company/verification${q}` : `${root}/verification${q}`);
  return answer(`حالة توثيق هذا الحساب: ${ar}.`, `This account's verification: ${en}.`, [], [page]);
}

function feesAnswer(): AskAnswer {
  return answer("المنصة مجانية عند الإطلاق: لا عمولة إلزامية ولا رسوم خفية. ولا تحتفظ لبيبد بالأموال ولا تعالج المدفوعات؛ تدفع للمزود مباشرة. والفاتورة الضريبية الرسمية يصدرها الطرف المسؤول عنها وليس لبيبد.", "The platform is free at launch: no mandatory commission and no hidden fees. LabiBid does not hold money or process payments; you pay the provider directly. The official tax invoice comes from the party responsible for it, not from LabiBid.", [], [link("كيف تعمل المنصة", "How it works", "/how-it-works")]);
}

function aboutAnswer(scope: AccountScope): AskAnswer {
  const side = accountSide(scope);
  const ar = side === "buyer"
    ? "أنا «اسأل لبيبد»، أجيب من بيانات هذا الحساب فقط: طلباتك وعروضها، والمزادات والمناقصات، والعقود والفواتير، والمشاريع والضمان والصيانة وزيارات المعاينة، وما ينتظرك، وإشعاراتك، وحالة التوثيق. وأحسب الضريبة 5%، وأبحث برقم المرجع مثل LAB-REQ-…، وأدلّك على أي صفحة («أين أجد الفواتير؟»)، وأجيب عن الوقت وعن طريقة استخدام المنصة. لا أنفّذ أي إجراء بنفسي."
    : "أنا «اسأل لبيبد»، أجيب من بيانات هذا الحساب فقط: الفرص، وعروضك وحالتها، والمزادات، والعقود والفواتير، والمشاريع والصيانة وزيارات المعاينة، وما ينتظرك، وإشعاراتك، وحالة التوثيق. وأحسب الضريبة 5%، وأبحث برقم المرجع، وأدلّك على أي صفحة، وأجيب عن الوقت وعن طريقة استخدام المنصة. لا أنفّذ أي إجراء بنفسي.";
  const en = "I am «Ask LabiBid». I answer from this account's own records only: requests and offers, auctions and tenders, contracts and invoices, projects, warranty, maintenance and site visits, what is waiting for you, your notifications and verification. I also work out 5% VAT, look up a reference number (LAB-REQ-…), point you to any page («where are my invoices?»), and answer the time and how to use the platform. I never act on anything myself.";
  return answer(ar, en);
}

/** «How much VAT on 1,000?»: UAE VAT is 5%; both readings (before and including VAT) are given. */
export function vatAnswer(amount: number): AskAnswer {
  const r = (n: number) => (Math.round(n * 100) / 100).toLocaleString("en-US", { maximumFractionDigits: 2 });
  const tax = amount * 0.05, gross = amount + tax, net = amount / 1.05;
  return answer(
    `ضريبة القيمة المضافة في الإمارات 5%.\n• إذا كان ${r(amount)} درهم قبل الضريبة: الضريبة ${r(tax)} والمجموع ${r(gross)} درهم.\n• وإذا كان ${r(amount)} شاملاً للضريبة: المبلغ قبل الضريبة ${r(net)} والضريبة ${r(amount - net)} درهم.`,
    `UAE VAT is 5%.\n• If AED ${r(amount)} is before VAT: VAT ${r(tax)}, total AED ${r(gross)}.\n• If AED ${r(amount)} includes VAT: before VAT ${r(net)}, VAT ${r(amount - net)}.`,
  );
}

/** A reference number: found only among this account's own records (another account's number reads as not found). */
async function referenceAnswer(a: Actor, scope: AccountScope, ref: string): Promise<AskAnswer> {
  const { root, q, side } = bases(scope);
  const d = db();
  const one = async <T,>(p: Promise<T[]>) => (await p)[0];
  const req = await one(d.select({ id: s.serviceRequests.id, title: s.serviceRequests.title, status: s.serviceRequests.status }).from(s.serviceRequests).where(and(eq(s.serviceRequests.requestNo, ref), partyFilter(a, scope, s.serviceRequests as never))).limit(1));
  if (req) { const [ar, en] = st(REQUEST_STATUS, req.status); return answer(`وجدت الطلب ${ref}: ${ar}.`, `Found request ${ref}: ${en}.`, [{ title: req.title, ref, subAr: ar, subEn: en, href: `${root}/requests/${req.id}${q}` }]); }
  const prj = await one(d.select({ id: s.projects.id, title: s.projects.title, status: s.projects.status, progress: s.projects.progress }).from(s.projects).where(and(eq(s.projects.projectNo, ref), partyFilter(a, scope, s.projects as never))).limit(1));
  if (prj) { const [ar, en] = st(PROJECT_STATUS, prj.status); return answer(`وجدت المشروع ${ref}: ${ar}.`, `Found project ${ref}: ${en}.`, [{ title: prj.title, ref, subAr: ar, subEn: en, href: `${root}/projects/${prj.id}${q}` }]); }
  const ctr = await one(d.select({ id: s.contracts.id, status: s.contracts.status }).from(s.contracts).where(and(eq(s.contracts.contractNo, ref), partyFilter(a, scope, s.contracts as never))).limit(1));
  if (ctr) return answer(`وجدت العقد ${ref}.`, `Found contract ${ref}.`, [{ title: ref, ref, subAr: ctr.status, subEn: ctr.status, href: `${root}/contracts/${ctr.id}${q}` }]);
  // an invoice number reads as not found to a company role without invoice.view (nothing is confirmed)
  const inv = invoicesVisible(a, scope) ? await one(d.select({ id: s.invoices.id, status: s.invoices.status, total: s.invoices.total }).from(s.invoices).where(and(eq(s.invoices.invoiceNo, ref), partyFilter(a, scope, s.invoices as never))).limit(1)) : undefined;
  if (inv) { const [ar, en] = st(INVOICE_STATUS, inv.status); return answer(`وجدت الفاتورة ${ref}: ${inv.status === "paid" ? "مدفوعة" : ar} · ${inv.total} درهم.`, `Found invoice ${ref}: ${inv.status === "paid" ? "paid" : en} · AED ${inv.total}.`, [], [link("الفواتير", "Invoices", `${root}/invoices${q}`)]); }
  if (side === "provider") {
    const quo = await one(d.select({ requestId: s.quotations.requestId, status: s.quotations.status }).from(s.quotations).where(and(eq(s.quotations.quoteNo, ref), partyFilter(a, scope, { buyerUserId: sql`NULL`, buyerOrgId: sql`NULL`, providerUserId: s.quotations.providerUserId, providerOrgId: s.quotations.providerOrgId } as never))).limit(1));
    if (quo) { const [ar, en] = st(QUOTE_STATUS, quo.status); return answer(`وجدت عرضك ${ref}: ${ar}.`, `Found your offer ${ref}: ${en}.`, [], [link("افتح الطلب", "Open the request", `${root}/opportunities/${quo.requestId}${q}`)]); }
  }
  return answer(`لم أجد الرقم ${ref} في هذا الحساب. تأكد من الرقم، أو بدّل إلى الحساب الذي يخصه.`, `I could not find ${ref} in this account. Check the number, or switch to the account it belongs to.`);
}

/** «Where do I find …?»: the pages of this account by the words people use for them. */
/** The pages of this kind of account (null: the page is not in this kind of account). */
function accountPages(scope: AccountScope): Array<[RegExp, string, string, string | null]> {
  const { root, q, side } = bases(scope);
  const org = scope.kind === "company" || scope.kind === "supplier";
  const PAGES: Array<[RegExp, string, string, string | null]> = [
    [/(فاتور|فواتير|invoice)/, "الفواتير", "Invoices", `${root}/invoices${q}`],
    [/(عقد|عقود|contract)/, "العقود", "Contracts", `${root}/contracts${q}`],
    [/(مشروع|مشاريع|project)/, "المشاريع", "Projects", `${root}/projects${q}`],
    [/(ضمان|warrant)/, "الضمانات", "Warranties", side === "buyer" ? `${root}/warranties${q}` : null],
    [/(نزاع|نزاعات|شكوي|dispute)/, "النزاعات", "Disputes", `${root}/disputes${q}`],
    [/(رسائل|رساله|محادث|message)/, "الرسائل", "Messages", `${root}/messages${q}`],
    [/(دعم|تذكر|support|ticket)/, "الدعم", "Support", `${root}/support${q}`],
    [/(اعدادات الاشعار|notification settings)/, "إعدادات الإشعارات", "Notification settings", "/account/notifications"],
    [/(اشعار|notification)/, "الإشعارات", "Notifications", `${root}/notifications${q}`],
    [/(بانتظار|pending|waiting)/, "بانتظارك", "Waiting for you", `${root}/pending${q}`],
    [/(اجهز|جلس|device|session)/, "الأجهزة المسجّل دخولها", "Signed-in devices", "/account/devices"],
    [/(حذف الحساب|بياناتي|خصوصي|privacy|delete my account|my data)/, "الخصوصية وبياناتي", "Privacy and my data", "/account/privacy"],
    [/(صوره|صورتي|photo|avatar)/, "الصورة الشخصية", "Profile photo", "/account/photo"],
    [/(هاتف|جوال|رقمي|phone)/, "رقم الهاتف", "Phone number", "/account/phone"],
    [/(نوع الحساب|انواع الحساب|حساب جديد|account type)/, "أنواع الحسابات", "Account types", "/account/types"],
    [/(توثيق|رخص|verification|licen)/, "التوثيق", "Verification", side === "buyer" && !org ? null : `${root}/verification${q}`],
    [/(موظف|اعضاء|الفريق|فريقي|member|team|staff)/, "الفريق", "Team", scope.kind === "company" ? `/company/members${q}` : scope.kind === "supplier" ? `/supplier/staff${q}` : null],
    [/(موافق|approval)/, "الموافقات", "Approvals", scope.kind === "company" ? `/company/approvals${q}` : null],
    [/(فرع|فروع|branch)/, "الفروع", "Branches", org ? `${root}/branches${q}` : null],
    [/(تقرير|تقارير|report)/, "التقارير", "Reports", org ? `${root}/reports${q}` : null],
    [/(مناقص|tender)/, "المناقصات", "Tenders", scope.kind === "company" ? `/company/tenders${q}` : side === "provider" ? `${root}/auctions${q}` : null],
    [/(مزاد|auction)/, "المزادات", "Auctions", side === "provider" ? `${root}/auctions${q}` : `${root}/requests${q}`],
    [/(فرص|فرصه|opportunit)/, "الفرص", "Opportunities", side === "provider" ? `${root}/opportunities${q}` : null],
    [/(عروضي|my offers|my quotes)/, "عروضي", "My offers", side === "provider" ? `${root}/quotes${q}` : null],
    [/(مخزون|inventory|stock)/, "المخزون", "Inventory", scope.kind === "supplier" ? `/supplier/inventory${q}` : null],
    [/(كتالوج|منتجات|catalog|products)/, "الكتالوج", "Catalog", scope.kind === "supplier" ? `/supplier/catalog${q}` : null],
    [/(باق|package)/, "الباقات", "Packages", scope.kind === "provider" ? "/provider/packages" : null],
    [/(تخصص|specialt)/, "التخصصات", "Specialties", side === "provider" ? `${root}/specialties${q}` : null],
    [/(مواقعي|عقاراتي|موقع|عقار|site|propert)/, "مواقعي وعقاراتي", "My sites", scope.kind === "buyer" ? "/app/sites" : null],
    [/(ملف|بروفايل|profile)/, "الملف التعريفي", "Profile", side === "provider" ? `${root}/profile${q}` : scope.kind === "company" ? `/company/settings${q}` : "/account/photo"],
    [/(اعدادات|settings)/, "الإعدادات", "Settings", scope.kind === "company" ? `/company/settings${q}` : "/account/notifications"],
    [/(طلب|طلبات|request)/, "الطلبات", "Requests", side === "buyer" ? `${root}/requests${q}` : `${root}/opportunities${q}`],
    [/(مساعد|help|faq|اسئله)/, "مركز المساعدة", "Help center", "/help"],
  ];
  return PAGES;
}

function whereAnswer(question: string, scope: AccountScope): AskAnswer | null {
  const t = question.toLowerCase().replace(/[أإآ]/g, "ا").replace(/ة/g, "ه").replace(/ى/g, "ي");
  for (const [re, ar, en, href] of accountPages(scope)) {
    if (!re.test(t)) continue;
    if (!href) return answer(`صفحة «${ar}» ليست في هذا النوع من الحسابات. بدّل إلى الحساب المناسب من قائمة الحسابات أعلى الصفحة.`, `The «${en}» page is not in this kind of account. Switch to the right account from the accounts menu at the top.`);
    return answer(`تجد «${ar}» هنا:`, `You will find «${en}» here:`, [], [link(ar, en, href)]);
  }
  return null;
}

const SKIP_CHIP: AskChip = { value: "skip", labelAr: "تخطَّ", labelEn: "Skip" };
const CANCEL_CHIP: AskChip = { value: "cancel", labelAr: "إلغاء", labelEn: "Cancel" };
const WHEN_Q: AskDraftQuestion = { key: "when", labelAr: "متى تحتاج الخدمة؟", labelEn: "When do you need it?", type: "chips", options: [
  { value: "asap", labelAr: "في أقرب وقت", labelEn: "As soon as possible" }, { value: "week", labelAr: "خلال أسبوع", labelEn: "Within a week" },
  { value: "month", labelAr: "خلال شهر", labelEn: "Within a month" }, { value: "flexible", labelAr: "الموعد مرن", labelEn: "Flexible" }] };

const askNext = (d: AskDraft, leadAr = "", leadEn = ""): AskAnswer => {
  const q = d.pending!;
  const n = d.total - d.queue.length;
  const chips = [...(q.options ?? []), ...(q.required ? [] : [SKIP_CHIP]), CANCEL_CHIP];
  return { ...answer(`${leadAr}(${n}/${d.total}) ${q.labelAr}`, `${leadEn}(${n}/${d.total}) ${q.labelEn}`), chips, draft: d };
};

/** The request ready for review: «أكمل الطلب» opens the request page filled in; the person completes and publishes it there. */
function draftReady(d: AskDraft): AskAnswer {
  const emirate = d.emirate ? UAE_EMIRATES.find((e) => e.code === d.emirate) : null;
  const text = [d.text, ...d.answers.map((x) => `${x.labelAr}: ${x.value}`)].join("\n").slice(0, 2000);
  const q = new URLSearchParams();
  if (d.org) q.set("org", d.org); else q.set("for", "me");
  q.set("cat", d.catId);
  if (emirate) q.set("emirate", emirate.code);
  q.set("text", text);
  const href = `/request?${q.toString()}`;
  const subAr = [`الخدمة: ${d.catAr}`, `الإمارة: ${emirate ? emirate.ar : "لم تُحدَّد"}`, ...(d.urgent ? ["عاجل"] : [])].join(" · ");
  const subEn = [`Service: ${d.catEn}`, `Emirate: ${emirate ? emirate.en : "not set"}`, ...(d.urgent ? ["Urgent"] : [])].join(" · ");
  const linesAr = d.answers.map((x) => `• ${x.labelAr} ${x.value}`).join("\n");
  const linesEn = d.answers.map((x) => `• ${x.labelEn} ${x.value}`).join("\n");
  return answer(
    `طلبك جاهز للمراجعة. لم يُحفظ ولم يُنشر بعد: اضغط «أكمل الطلب» لتراجعه وتضيف الصور إن شئت ثم تنشره بنفسك.${linesAr ? `\n${linesAr}` : ""}`,
    `Your request is ready to review. It is not saved or published yet: press «Complete the request» to check it, add photos if you like, and publish it yourself.${linesEn ? `\n${linesEn}` : ""}`,
    [{ title: d.title || d.catAr, ref: "", subAr, subEn, href }],
    [link("أكمل الطلب", "Complete the request", href)],
  );
}

/**
 * «سوّي لي طلب تنظيف مكيفات في دبي»: the request is understood with the same rules as the smart request page; the assistant
 * then asks what is missing (emirate, the service's own details, when), one short question at a time. Nothing is saved or
 * published here (D-015).
 */
async function startDraft(a: Actor, scope: AccountScope, question: string): Promise<AskAnswer | null> {
  const need = requestNeed(question);
  if (need.split(" ").filter((w) => w.length > 1).length < 2) return null;
  const org = scope.kind === "company" ? scope.orgId : null;
  const u = await understand({ text: question.trim().slice(0, 2000), locale: "ar", kind: org ? "procurement" : undefined });
  const cat = u.candidates.find((c) => c.id === u.categoryId) ?? null;
  if (!cat) return null;
  const queue: AskDraftQuestion[] = u.questions.slice(0, 4).map((q) => ({
    key: q.key, labelAr: q.labelAr, labelEn: q.labelEn, type: q.type, required: q.key === "emirate",
    options: q.type === "emirate" ? UAE_EMIRATES.map((e) => ({ value: e.code, labelAr: e.ar, labelEn: e.en }))
      : q.type === "boolean" ? [{ value: "yes", labelAr: "نعم", labelEn: "Yes" }, { value: "no", labelAr: "لا", labelEn: "No" }]
      : q.options?.map((o) => ({ value: String(o.value), labelAr: o.labelAr, labelEn: o.labelEn })),
  }));
  if (!queue.some((q) => /(when|موعد|متي|date|timing)/i.test(`${q.key} ${q.labelAr} ${q.labelEn}`)) && !u.facts.urgent) queue.push(WHEN_Q);
  const d: AskDraft = { text: question.trim().slice(0, 1500), title: u.facts.title, catId: cat.id, catAr: cat.nameAr, catEn: cat.nameEn, emirate: u.facts.emirateCode ?? null, urgent: Boolean(u.facts.urgent), org, answers: [], queue, pending: null, total: queue.length };
  if (!queue.length) return draftReady(d);
  d.pending = d.queue.shift()!;
  return askNext(d, `فهمت أنك تحتاج: ${cat.nameAr}. سأسألك ${d.total} أسئلة قصيرة لأجهّز طلبك، ويمكنك تخطّي ما لا تعرفه.\n\n`, `Got it: you need ${cat.nameEn}. I will ask ${d.total} short questions to prepare your request; skip any you do not know.\n\n`);
}

/** The reply to the question the assistant asked about a request; null when the person moved on to something else. */
function continueDraft(prev: AskDraft, reply: string, side: "buyer" | "provider"): AskAnswer | null {
  const q = prev.pending!;
  if (isCancel(reply)) return answer("ألغيتُ تجهيز الطلب. لم يُحفظ شيء. اطلب مني ذلك متى شئت.", "I stopped preparing the request. Nothing was saved. Ask me again whenever you like.");
  const chip = q.options?.find((o) => [o.value, o.labelAr, o.labelEn].some((v) => v.toLowerCase() === reply.trim().toLowerCase()));
  // a question about something else (not an answer to a choice) leaves the request for later
  if (!chip && q.type !== "text" && q.type !== "number" && !isSkip(reply) && !["help", "new_request"].includes(detectIntent(reply, side))) return null;
  const d: AskDraft = { ...prev, answers: [...prev.answers], queue: [...prev.queue] };
  if (!isSkip(reply)) {
    if (q.key === "emirate") {
      const e = UAE_EMIRATES.find((x) => x.code === chip?.value || [x.ar, x.en].some((v) => reply.includes(v)));
      if (!e) return askNext(d, "لم أتعرّف على الإمارة. اختر من الأزرار:\n", "I did not recognise the emirate. Pick one below:\n");
      d.emirate = e.code;
    } else {
      d.answers.push({ labelAr: q.labelAr.replace(/[؟?]$/, ":").replace(/:?$/, ":"), labelEn: q.labelEn.replace(/\?$/, ":").replace(/:?$/, ":"), value: chip ? chip.labelAr : reply.trim().slice(0, 200) });
    }
  }
  d.pending = d.queue.shift() ?? null;
  return d.pending ? askNext(d) : draftReady({ ...d, pending: null });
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
export async function answerQuestion(a: Actor, key: string, scope: AccountScope, question: string, prev: AskAnswer | null = null): Promise<{ intent: AskIntent; answer: AskAnswer; answered: boolean; model?: string }> {
  const { q } = bases(scope);
  const side = accountSide(scope);
  // the person is answering the assistant's question about a request it is preparing
  if (prev?.draft?.pending) { const next = continueDraft(prev.draft, question, side); if (next) return { intent: "new_request", answered: true, answer: next }; }
  // a help answer that matches the question closely wins over a guessed data intent
  const help = rankHelp(question, await helpEntries(), 2);
  let intent = detectIntent(question, side);
  const helpAnswer = (): AskAnswer => answer(help[0].answerAr, help[0].answerEn, [], help[1] ? [link(help[1].questionAr, help[1].questionEn, "/help")] : []);
  // exact asks first: a reference number, a VAT sum, «where is the … page»
  const ref = findReference(question);
  if (ref) return { intent: "requests", answered: true, answer: await referenceAnswer(a, scope, ref) };
  const vat = vatAmount(question);
  if (vat != null) return { intent: "help", answered: true, answer: vatAnswer(vat) };
  if (isWhereQuestion(question)) { const w = whereAnswer(question, scope); if (w) return { intent: "help", answered: true, answer: w }; }
  if (help.length && isHowQuestion(question) && intent !== "human" && intent !== "pricing_advice" && intent !== "market_price") return { intent: "help", answered: true, answer: helpAnswer() };
  switch (intent) {
    case "greeting": return { intent, answered: true, answer: answer("أهلاً بك! أنا «اسأل لبيبد». اسألني عن طلباتك أو عروضك أو عقودك أو ما ينتظرك، أو عن طريقة استخدام المنصة.", "Hello! I am «Ask LabiBid». Ask me about your requests, offers, contracts or what is waiting for you, or how to use the platform.") };
    case "time": return { intent, answered: true, answer: timeAnswer() };
    case "about": return { intent, answered: true, answer: aboutAnswer(scope) };
    case "fees": return { intent, answered: true, answer: feesAnswer() };
    case "notifications": return { intent, answered: true, answer: await notificationsAnswer(a, key, scope) };
    case "auctions": return { intent, answered: true, answer: await auctionsAnswer(a, scope) };
    case "visits": return { intent, answered: true, answer: await visitsAnswer(a, scope) };
    case "maintenance": return { intent, answered: true, answer: await maintenanceAnswer(a, scope) };
    case "verification": return { intent, answered: true, answer: await verificationAnswer(a, scope) };
    case "thanks": return { intent, answered: true, answer: answer("على الرحب والسعة. أنا هنا متى احتجتني.", "You are welcome. I am here whenever you need me.") };
    case "human": return { intent, answered: true, answer: answer("سأحوّلك إلى فريق الدعم. اضغط الزر وسنرسل لهم المحادثة ليكملوا معك.", "I will pass you to the support team. Press the button and we will send them this conversation.", [], [{ kind: "support" }]) };
    case "new_request": {
      const draft = side === "buyer" ? await startDraft(a, scope, question) : null;
      if (draft) return { intent, answered: true, answer: draft };
      return { intent, answered: true, answer: answer("ابدأ طلباً جديداً واختر نوعه، ثم صِف ما تحتاجه وتصلك العروض من المزودين.", "Start a new request, choose its type, describe what you need and offers come to you.", [], [link("طلب جديد", "New request", `/request${q}`)]) };
    }
    case "pending": return { intent, answered: true, answer: await pendingAnswer(a, key, scope) };
    case "requests": return { intent, answered: true, answer: side === "buyer" ? await requestsAnswer(a, scope, false) : await myQuotesAnswer(a, scope) };
    case "offers": return { intent, answered: true, answer: await requestsAnswer(a, scope, true) };
    case "projects": return { intent, answered: true, answer: await projectsAnswer(a, scope) };
    case "contracts": return { intent, answered: true, answer: await contractsAnswer(a, scope) };
    case "invoices": return { intent, answered: true, answer: await invoicesAnswer(a, scope) };
    case "warranty": return { intent, answered: true, answer: await warrantyAnswer(a, scope) };
    case "my_quotes": return { intent, answered: true, answer: await myQuotesAnswer(a, scope) };
    case "opportunities": return { intent, answered: true, answer: await opportunitiesAnswer(scope) };
    case "market_price": return { intent, answered: true, answer: await marketPriceAnswer(scope, question) };
    case "pricing_advice": return { intent, answered: true, answer: await pricingAdviceAnswer(scope) };
    default: break;
  }
  intent = "help";
  if (help.length) return { intent, answered: true, answer: helpAnswer() };
  // nothing built in fits: Claude answers any question if the owner turned it on (ANTHROPIC_API_KEY); not sure → staff review too
  const pages = accountPages(scope).filter((p): p is [RegExp, string, string, string] => !!p[3]).map(([, ar, en, href]) => ({ labelAr: ar, labelEn: en, href }));
  const ai = await askClaude({ question: scrubPii(question), accountKind: scope.kind, help: rankHelp(question, await helpEntries(), 6, 0.2), pages: [...new Map(pages.map((p) => [p.href, p])).values()] });
  if (ai) return { intent, answered: ai.sure, answer: ai.answer, model: ai.model };
  return {
    intent, answered: false,
    answer: answer("لم أجد جواباً لهذا السؤال بعد. سجّلته ليضيف فريقنا الجواب، ويمكنك إرساله للدعم الآن.", "I do not have an answer to this yet. I saved it so our team adds one, and you can send it to support now.", [], [{ kind: "support" }, link("مركز المساعدة", "Help center", "/help")]),
  };
}

/* ------------------------------------------------------------------ market prices (phase 3) */

const SERIES_AR: Record<string, [string, string]> = { award: ["ترسيات بعد توقيع العقد", "awards after the contract was signed"], list: ["أسعار القوائم المعلنة", "published list prices"] };
const fmt = (v: number) => v.toLocaleString("en-US", { maximumFractionDigits: 2 });

/**
 * «كم سعر …؟»: numbers come ONLY from the market index's published release through the one read layer (the same as the
 * pages). With the part off or not enough data, the answer has no number at all, and the question never goes to Claude.
 */
async function marketPriceAnswer(scope: AccountScope, question: string): Promise<AskAnswer> {
  const { root, q } = bases(scope);
  const audience = audienceOf(scope);
  const on = await partsOn(audience);
  const ask = audience === "buyer" ? [link("طلب جديد", "New request", `/request${q}`)] : [];
  if (!on.ask) return answer("مؤشرات أسعار السوق غير متاحة في لبيبد حالياً، ولا أقدّم أسعاراً تقديرية من خارجها. أدق طريقة لمعرفة السعر أن تطلب عروضاً من المزودين وتقارن بينها.", "Market price indicators are not available on LabiBid yet, and I do not give estimates from elsewhere. The most accurate way to learn the price is to request offers and compare them.", [], ask);
  const page = link("تحليلات السوق", "Market analytics", `${root}/market${q}`);
  const u = await understand({ text: question.trim().slice(0, 500), locale: "ar" });
  const cat = u.candidates.find((c) => c.id === u.categoryId) ?? null;
  if (!cat) return answer("اذكر الخدمة أو المنتج الذي تسأل عن سعره (مثل: تنظيف المكيفات في دبي)، أو تصفّح المؤشرات في صفحة «تحليلات السوق».", "Name the service or product you are asking about (for example: AC cleaning in Dubai), or browse the indicators on the market analytics page.", [], [page]);
  const card = await priceCardFor(audience, { categoryId: cat.id, emirateCode: u.facts.emirateCode ?? null, kind: null });
  const place = (em: string | null) => { const e = UAE_EMIRATES.find((x) => x.code === em); return e ? [e.ar, e.en] : ["جميع الإمارات", "all emirates"]; };
  const lines: Array<[string, string]> = [];
  for (const c of [card.award, card.list]) {
    if (!c) continue;
    const [pa, pe] = place(c.emirateCode);
    const unitAr = c.basis === "lump" ? "مبلغاً مقطوعاً للبند" : `لكل ${unitLabel(c.unit, "ar")}`;
    const unitEn = c.basis === "lump" ? "as a lump sum per line" : `per ${unitLabel(c.unit, "en")}`;
    const band = c.transactions.to ? `${c.transactions.from}–${c.transactions.to}` : `${c.transactions.from}+`;
    lines.push([
      `${SERIES_AR[c.series][0]} (${pa}، ${periodName(c.period, "ar")}): السعر الوسيط نحو ${fmt(c.median)} درهم ${unitAr}، والنطاق المعتاد بين ${fmt(c.typicalLow)} و${fmt(c.typicalHigh)} درهم، من ${band} ${c.series === "list" ? "صنفاً" : "معاملة"}.${c.fellBack ? " لا تكفي بيانات الإمارة وحدها، فهذه أرقام جميع الإمارات." : ""}`,
      `${SERIES_AR[c.series][1]} (${pe}, ${periodName(c.period, "en")}): median about AED ${fmt(c.median)} ${unitEn}, typical range AED ${fmt(c.typicalLow)}–${fmt(c.typicalHigh)}, from ${band} ${c.series === "list" ? "items" : "transactions"}.${c.fellBack ? " The emirate alone does not have enough data, so these are all-emirates figures." : ""}`,
    ]);
  }
  if (!lines.length) return answer(`لا تتوفر بيانات كافية لعرض سعر موثوق لـ«${cat.nameAr}» بعد، فلا أعرض رقماً. اطلب عروضاً وقارن بينها.`, `There is not enough data yet to show a reliable price for «${cat.nameEn}», so I show no number. Request offers and compare them.`, [], [page, ...ask]);
  const tailAr = " الأرقام قبل الضريبة، وبعد الخصم، ودون النقل والتركيب. هي استرشادية وليست عرضاً ملزماً، ولست ملزماً باختيار الأرخص.";
  const tailEn = " Figures are before VAT, after discounts, without transport and installation. They are indicative, not a binding offer, and you need not choose the cheapest.";
  return answer(`«${cat.nameAr}»:\n${lines.map((l) => `• ${l[0]}`).join("\n")}\n${tailAr}`, `«${cat.nameEn}»:\n${lines.map((l) => `• ${l[1]}`).join("\n")}\n${tailEn}`, [], [page, ...ask]);
}

/** «كم أسعّر؟ / ما أسعار منافسيّ؟»: always declined, with or without the market index (owner decision; Federal Decree-Law 36 of 2023 on competition). */
async function pricingAdviceAnswer(scope: AccountScope): Promise<AskAnswer> {
  const { root, q } = bases(scope);
  const audience = audienceOf(scope);
  const on = await partsOn(audience);
  const actions = on.analytics ? [link("تحليلات السوق", "Market analytics", `${root}/market${q}`)] : [];
  if (audience === "supply") return answer("لا أقدّم توصيات تسعير، ولا أي معلومة عن عروض المنافسين أو أسعارهم الحالية: هذه معلومات سرية، وتبادلها قد يخالف قواعد المنافسة. سعرك قرارك، بحسب تكلفتك وجودة عملك.", "I do not give pricing advice or any information about competitors' offers or current prices: that is confidential, and sharing it can breach competition rules. Your price is your decision, based on your costs and the quality of your work.", [], actions);
  return answer("عروض المزودين الآخرين وأسعارهم سرية، ولا أكشفها. يمكنك مقارنة العروض التي وصلتك أنت في صفحة الطلب.", "Other providers' offers and prices are confidential, and I do not reveal them. You can compare the offers you received on the request page.", [], actions);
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
    const c = (await conversationFor(a.user.id, input.account, true))!;
    // the assistant's last answer, if recent: it may be asking about a request it is preparing
    const last = (await db().select({ content: s.aiMessages.content, at: s.aiMessages.createdAt }).from(s.aiMessages).where(and(eq(s.aiMessages.conversationId, c.id), eq(s.aiMessages.role, "assistant"))).orderBy(desc(s.aiMessages.createdAt), desc(s.aiMessages.id)).limit(1))[0];
    const prev = last && Date.now() - new Date(last.at).getTime() < 30 * 60_000 ? parseAnswer(last.content) : null;
    const res = await answerQuestion(a, input.account, scope, input.text, prev);
    const d = db();
    // ids order the question before its answer (they share the same second)
    const [qId, aId] = [newId(), newId()].sort();
    const now = new Date();
    // the question is kept as asked for its owner; staff review shows it with numbers and contacts masked
    await d.insert(s.aiMessages).values({ id: qId, conversationId: c.id, role: "user", content: input.text, provider: "rules", promptVersion: ASK_PROMPT_VERSION, intent: res.intent, answered: res.answered, createdAt: now });
    await d.insert(s.aiMessages).values({ id: aId, conversationId: c.id, role: "assistant", content: JSON.stringify(res.answer), provider: res.model ? "claude" : "rules", model: res.model ?? null, promptVersion: res.model ? ASK_CLAUDE_PROMPT_VERSION : ASK_PROMPT_VERSION, intent: res.intent, createdAt: new Date(now.getTime() + 1) });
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
