// «اسأل لبيبد»: understanding a question without an AI model. Shared by the server and its tests.
import { normalizeSearch } from "./search";

export type AskIntent =
  | "greeting" | "thanks" | "pending" | "requests" | "offers" | "projects" | "contracts" | "invoices" | "warranty"
  | "opportunities" | "my_quotes" | "human" | "new_request" | "time" | "help";

/** Keywords per intent, written as normalizeSearch leaves them (no hamza forms, ة → ه, ى → ي). Gulf and Levantine wording included. */
const WORDS: Array<[AskIntent, string[]]> = [
  ["time", ["كم الساعه", "الساعه كم", "قديش الساعه", "الوقت الان", "كم الوقت", "الوقت كم", "تاريخ اليوم", "اليوم كم", "اي يوم", "اي تاريخ", "ما اليوم", "شو اليوم", "وش اليوم", "التاريخ اليوم", "what time", "the time", "today's date", "todays date", "what date", "what day"]],
  ["human", ["موظف", "خدمه العملاء", "كلم احد", "اكلم", "انسان", "شكوي", "تذكره دعم", "agent", "human", "support ticket", "complaint", "talk to someone"]],
  ["new_request", ["طلب جديد", "اطلب خدمه", "انشي طلب", "انشاء طلب", "ابي اطلب", "بدي اطلب", "ابغي اطلب", "كيف اطلب", "new request", "create a request", "post a request"]],
  ["pending", ["بانتظاري", "بانتظارك", "مطلوب مني", "شو لازم", "وش لازم", "ايش لازم", "ماذا علي", "شو علي", "المطلوب", "مهامي", "waiting for me", "to do", "todo", "pending", "what should i do", "what do i need"]],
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
export function rankHelp(question: string, entries: HelpEntry[], limit = 2): HelpEntry[] {
  const q = new Set(tokens(question));
  if (!q.size) return [];
  const scored = entries.map((e) => {
    const head = new Set(tokens(`${e.questionAr} ${e.questionEn}`));
    const body = new Set(tokens(`${e.answerAr} ${e.answerEn}`));
    let score = 0;
    for (const w of Array.from(q)) score += head.has(w) ? 3 : body.has(w) ? 1 : 0;
    return { e, score: score / q.size };
  });
  return scored.filter((x) => x.score >= 1).sort((a, b) => b.score - a.score).slice(0, limit).map((x) => x.e);
}

/** Two questions are the same for staff review when their words are. */
export const sameQuestion = (a: string, b: string) => tokens(a).sort().join(" ") === tokens(b).sort().join(" ");

export type AskItem = { title: string; ref?: string | null; subAr: string; subEn: string; href: string };
export type AskAction = { kind: "link"; labelAr: string; labelEn: string; href: string } | { kind: "support" };
/** What the assistant stores and returns for one answer. */
export type AskAnswer = { ar: string; en: string; items: AskItem[]; actions: AskAction[] };

/** «How do I…», «why…», «can I…»: a question about using the platform, which a help answer serves better than a list of records. */
export function isHowQuestion(question: string): boolean {
  return /(^|\s)(كيف|كيفيه|ليش|لماذا|هل يمكن|هل استطيع|اقدر|بقدر|يمكنني|طريقه|شلون|how do|how can|how to|why|can i|is it possible)(\s|$)/.test(normalizeSearch(question));
}
