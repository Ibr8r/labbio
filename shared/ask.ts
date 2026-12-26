// «اسأل لبيبد»: understanding a question without an AI model. Shared by the server and its tests.
import { normalizeSearch } from "./search";

export type AskIntent =
  | "greeting" | "thanks" | "pending" | "requests" | "offers" | "projects" | "contracts" | "invoices" | "warranty"
  | "opportunities" | "my_quotes" | "human" | "new_request" | "time"
  | "about" | "notifications" | "auctions" | "visits" | "maintenance" | "verification" | "fees" | "help"
  /** phase 3: a market price question (answered only from the market index), or a request for pricing advice / competitors' prices (always declined) */
  | "market_price" | "pricing_advice";

/** Keywords per intent, written as normalizeSearch leaves them (no hamza forms, ة → ه, ى → ي). Gulf and Levantine wording included. */
const WORDS: Array<[AskIntent, string[]]> = [
  ["pricing_advice", ["كم اسعر", "بكم اسعر", "كيف اسعر", "كيف احدد سعري", "سعر المنافس", "اسعار المنافس", "عروض المنافس", "عرض المنافس", "سعر منافس", "اسعار منافس", "how should i price", "what price should i quote", "price should i quote", "price to win", "what should i bid", "how much should i bid", "what should i charge", "how much should i charge", "competitor price", "competitors price", "competitor's price", "competitor offer", "competitors offers", "competitor bids"]],
  ["market_price", ["كم سعر", "كم اسعار", "كم يكلف", "كم تكلف", "كم تكلفه", "قديش سعر", "وش سعر", "ايش سعر", "شو سعر", "سعر السوق", "اسعار السوق", "الاسعار المعتاده", "السعر المعتاد", "متوسط سعر", "متوسط اسعار", "how much does", "how much is", "how much for", "how much do", "market price", "usual price", "typical price", "average price", "going rate"]],
  ["about", ["من انت", "مين انت", "ماذا تستطيع", "ماذا تفعل", "شو بتعرف", "شو بتقدر", "شو تقدر", "وش تقدر", "ايش تقدر", "بماذا تساعد", "كيف تساعدني", "who are you", "what can you do", "how can you help"]],
  ["time", ["كم الساعه", "الساعه كم", "قديش الساعه", "الوقت الان", "كم الوقت", "الوقت كم", "تاريخ اليوم", "اليوم كم", "اي يوم", "اي تاريخ", "ما اليوم", "شو اليوم", "وش اليوم", "التاريخ اليوم", "what time", "the time", "today's date", "todays date", "what date", "what day"]],
  ["human", ["موظف", "خدمه العملاء", "كلم احد", "اكلم", "انسان", "شكوي", "تذكره دعم", "agent", "human", "support ticket", "complaint", "talk to someone"]],
  ["new_request", ["سوي لي طلب", "سويلي طلب", "سوي طلب", "اعمل لي طلب", "اعملي طلب", "جهز لي طلب", "جهزلي طلب", "انشي لي طلب", "اكتب لي طلب", "ارفع لي طلب", "افتح لي طلب", "make me a request", "create me a request", "draft a request", "طلب جديد", "اطلب خدمه", "انشي طلب", "انشاء طلب", "ابي اطلب", "بدي اطلب", "ابغي اطلب", "كيف اطلب", "new request", "create a request", "post a request"]],
  ["pending", ["بانتظاري", "بانتظارك", "مطلوب مني", "شو لازم", "وش لازم", "ايش لازم", "ماذا علي", "شو علي", "المطلوب", "مهامي", "waiting for me", "to do", "todo", "pending", "what should i do", "what do i need"]],
  ["notifications", ["اشعار", "اشعارات", "تنبيه", "تنبيهات", "شو الجديد", "وش الجديد", "ايش الجديد", "ما الجديد", "اي جديد", "notification", "notifications", "what's new", "whats new", "anything new"]],
  ["maintenance", ["عقد صيانه", "عقد الصيانه", "زياره الصيانه", "زيارات الصيانه", "موعد الصيانه", "الصيانه الدوريه", "صيانه دوريه", "الصيانه القادمه", "maintenance visit", "maintenance plan", "next maintenance", "maintenance contract"]],
  ["visits", ["زياره", "زيارات", "معاينه", "المعاينه", "site visit", "inspection visit"]],
  ["verification", ["توثيق", "موثق", "التوثيق", "تحقق الحساب", "التحقق من الحساب", "رخصه", "الرخصه", "verification", "verified", "licence", "license"]],
  ["auctions", ["مزاد", "مزادات", "مزادي", "مناقصه", "مناقصات", "مناقصتي", "auction", "auctions", "tender", "tenders"]],
  ["fees", ["عموله", "العموله", "رسوم المنصه", "رسوم لبيبد", "كم تاخذ", "هل المنصه مجانيه", "مجانيه", "commission", "platform fee", "is it free"]],
  ["warranty", ["ضمان", "كفاله", "warranty", "guarantee"]],
  ["invoices", ["فاتوره", "فواتير", "دفعه", "دفعات", "ادفع", "مستحق", "invoice", "payment", "pay", "due"]],
  ["contracts", ["عقد", "عقود", "توقيع", "اوقع", "contract", "sign"]],
  ["projects", ["مشروع", "مشاريع", "التنفيذ", "تنفيذ", "الشغل", "العمل وين", "project", "work progress", "progress"]],
  ["my_quotes", ["عروضي", "عرضي", "قدمت عرض", "قدمته", "my offers", "my quotes", "my bid", "my bids"]],
  ["opportunities", ["فرص", "فرصه", "طلبات جديده", "opportunit", "new jobs", "leads"]],
  ["offers", ["عروض", "عرض", "اسعار", "سعر", "offer", "quote", "bid", "price"]],
  ["requests", ["طلبي", "طلباتي", "الطلب", "طلب", "ماذا حدث", "الذي حدث", "شو صار", "وش صار", "ايش صار", "وين وصل", "حاله", "request", "status", "what happened"]],
  ["thanks", ["شكرا", "مشكور", "يعطيك العافيه", "thank", "thanks"]],
  ["greeting", ["مرحبا", "السلام عليكم", "هلا", "اهلا", "صباح الخير", "مساء الخير", "hello", "hi", "hey"]],
];

const has = (text: string, w: string) => (w.includes(" ") ? text.includes(w) : new RegExp(`(^|\\s)(ال|و|ب|ل|ك|بال|وال|لل|فال)?${w}`).test(text));

/** The intent of one question. Account words ("my offers") win over general ones ("offers"); a bare greeting stays a greeting. */
export function detectIntent(question: string, side: "buyer" | "provider"): AskIntent {
  const t = normalizeSearch(question);
  if (!t) return "help";
  for (const [intent, words] of WORDS) {
    if (!words.some((w) => has(t, normalizeSearch(w)))) continue;
    if ((intent === "greeting" || intent === "thanks") && t.split(" ").length > 4) continue;
    // «when is my offer due / what date is the deadline» is about the account, not the clock
    if (intent === "time" && /(طلب|عرض|عقد|فاتور|مشروع|موعد|مزاد|مناقص|اغلاق|ينتهي|يغلق|request|offer|quote|contract|invoice|project|deadline|auction|tender|close|end)/.test(t)) continue;
    // «how much is my invoice / my offer» is about the account's own records, not the market
    if (intent === "market_price" && /(عرضي|طلبي|فاتورتي|عقدي|دفعتي|مشروعي|my |invoice|فاتوره)/.test(t)) continue;
    // a provider asking about «offers» means their own offers; a buyer about «opportunities» has none
    if (intent === "offers" && side === "provider") return "my_quotes";
    if ((intent === "opportunities" || intent === "my_quotes") && side === "buyer") return intent === "my_quotes" ? "offers" : "help";
    return intent;
  }
  return "help";
}

export type HelpEntry = { id: string; questionAr: string; questionEn: string; answerAr: string; answerEn: string };

const STOP = new Set(["في", "من", "على", "الى", "عن", "ما", "ماذا", "كيف", "هل", "لماذا", "متي", "اين", "شو", "وش", "ايش", "كيفيه", "انا", "لي", "the", "a", "an", "to", "of", "in", "on", "for", "how", "what", "is", "do", "i", "my", "can", "why", "when", "where"]);
const tokens = (s: string) => normalizeSearch(s).split(" ").filter((w) => w.length > 1 && !STOP.has(w)).map((w) => w.replace(/^(ال|وال|بال|لل)/, ""));

/** The help answers that best match a question: word overlap, the question text weighing more than the answer. */
export function rankHelp(question: string, entries: HelpEntry[], limit = 2, minScore = 1): HelpEntry[] {
  const q = new Set(tokens(question));
  if (!q.size) return [];
  const scored = entries.map((e) => {
    const head = new Set(tokens(`${e.questionAr} ${e.questionEn}`));
    const body = new Set(tokens(`${e.answerAr} ${e.answerEn}`));
    let score = 0;
    for (const w of Array.from(q)) score += head.has(w) ? 3 : body.has(w) ? 1 : 0;
    return { e, score: score / q.size };
  });
  return scored.filter((x) => x.score >= minScore && x.score > 0).sort((a, b) => b.score - a.score).slice(0, limit).map((x) => x.e);
}

/** Two questions are the same for staff review when their words are. */
export const sameQuestion = (a: string, b: string) => tokens(a).sort().join(" ") === tokens(b).sort().join(" ");

export type AskItem = { title: string; ref?: string | null; subAr: string; subEn: string; href: string };
export type AskAction = { kind: "link"; labelAr: string; labelEn: string; href: string } | { kind: "support" };
/** What the assistant stores and returns for one answer. */
export type AskChip = { value: string; labelAr: string; labelEn: string };
/** One question of the request interview. */
export type AskDraftQuestion = { key: string; labelAr: string; labelEn: string; type: string; options?: AskChip[]; required?: boolean };
/**
 * A request being prepared in the chat: the assistant asks what is missing one question at a time, then shows it with
 * «أكمل الطلب». It is kept on the assistant's message only; nothing is saved as a request until the person publishes it.
 */
export type AskDraft = {
  text: string; title: string; catId: string; catAr: string; catEn: string; emirate: string | null; urgent: boolean; org: string | null;
  answers: Array<{ labelAr: string; labelEn: string; value: string }>; queue: AskDraftQuestion[]; pending: AskDraftQuestion | null; total: number;
};
export type AskAnswer = { ar: string; en: string; items: AskItem[]; actions: AskAction[]; chips?: AskChip[]; draft?: AskDraft };

/** «تخطَّ / skip» and «إلغاء / cancel» while the assistant is asking about a request. */
export const isSkip = (t: string) => /^(تخط|تخطي|تخطى|تجاوز|لا اعرف|مش عارف|ما بعرف|ما ادري|لا يهم|skip|don't know|dont know|not sure|any)(\s|$|[.!؟?])/.test(normalizeSearch(t));
export const isCancel = (t: string) => /^(الغ|الغاء|الغي|وقف|توقف|خلاص|بلاش|cancel|stop|never mind|nevermind)(\s|$|[.!؟?])/.test(normalizeSearch(t));

/** «How do I…», «why…», «can I…»: a question about using the platform, which a help answer serves better than a list of records. */
export function isHowQuestion(question: string): boolean {
  return /(^|\s)(كيف|كيفيه|ليش|لماذا|هل يمكن|هل استطيع|اقدر|بقدر|يمكنني|طريقه|شلون|how do|how can|how to|why|can i|is it possible)(\s|$)/.test(normalizeSearch(question));
}


/** A reference number in the question (LAB-REQ-2026-000083 and the like), upper-cased. */
export function findReference(question: string): string | null {
  const m = question.toUpperCase().match(/LAB-[A-Z]{3}-\d{4}-\d{3,8}/);
  return m ? m[0] : null;
}

const DIGITS: Record<string, string> = { "٠": "0", "١": "1", "٢": "2", "٣": "3", "٤": "4", "٥": "5", "٦": "6", "٧": "7", "٨": "8", "٩": "9", "٫": ".", "٬": "" };
/** «How much VAT on 1,000?»: the amount, when the question is about VAT and holds a number. */
export function vatAmount(question: string): number | null {
  const t = question.replace(/[٠-٩٫٬]/g, (c) => DIGITS[c]);
  if (!/(ضريب|VAT|vat|Vat|tax|Tax)/.test(t)) return null;
  const m = t.replace(/(\d),(\d{3})/g, "$1$2").match(/\d+(\.\d+)?/);
  if (!m) return null;
  const n = Number(m[0]);
  return n > 0 && n < 1e12 ? n : null;
}

/** «Where do I find …?»: a question asking for a page. */
export function isWhereQuestion(question: string): boolean {
  const t = normalizeSearch(question);
  // «وين وصل طلبي / where is my request at» asks for a status, not a page
  if (/(وصل|صار|حال|status|stand|progress)/.test(t)) return false;
  return /(^|\s)(وين|اين|فين|اجد|القي|الاقي|القا|صفحه|افتح|اروح|where|open|find|page)(\s|$)/.test(t);
}


/** The words that ask for a request («سوّي لي طلب …», «بدي أطلب …»), taken off so what is left describes the need. */
const REQUEST_ASK = /(سوي ?لي|سوي|اعمل ?لي|جهز ?لي|انشي ?لي|انشا ?لي|اكتب ?لي|ارفع ?لي|افتح ?لي|ابي|ابغي|بدي|اريد|حابب|ودي)\s*(اطلب|طلب|طلبا)?\s*(جديد)?\s*(ل|عن|في|الي|من اجل)?\s*|(make|create|draft|post)( me)? an? (new )?request( for)?\s*|i (want|would like) to (order|request)\s*|^(new request|request)( for)?\s*/g;
export function requestNeed(question: string): string {
  return normalizeSearch(question).replace(REQUEST_ASK, " ").replace(/\s+/g, " ").trim();
}
