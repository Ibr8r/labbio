/**
 * Request intake: turns what a person types ("بدي أصبغ فيلا من طابقين في الشارقة") into the facts a request
 * needs, without inventing anything. Built on the rule-based classifier (classify.ts); an AI provider, when
 * enabled, may refine these facts but is checked against the same rules (see services/intake.ts).
 *
 * Only what the text states is extracted:
 *  - budget only next to a money word or the word "budget" ("10000 درهم", "budget 5k") — never guessed
 *  - a date only from an explicit day ("بكرة", "tomorrow", "next week", "15/1") — never assumed
 *  - quantities with their unit, as written
 */
import { classifyText, type ClassifiableCategory, type Classification } from "./classify";
import { normalizeText } from "./matching";
import { UAE_CITIES, UAE_EMIRATES } from "./constants";

/** Wording for a service repeated over time (normalised text: ة→ه, أ→ا). */
export const RECURRING = /(دوري|عقد صيانه|عقد تنظيف|عقد سنوي|سنويا|شهريا|اسبوعيا|يوميا|كل شهر|كل اسبوع|كل يوم|كل ثلاث اشهر|ربع سنوي|\bamc\b|annual (maintenance|contract|cleaning)|maintenance contract|monthly|weekly|quarterly|recurring|periodic|retainer)/;

export type IntakeKind = "service" | "supply" | "procurement";
export type Quantity = { qty: number; unit: string; text: string };
export type Timing = { date: string; phrase: string; urgency: "high" | "normal" };
export type IntakeFacts = {
  title: string;
  description: string;
  requestType: Classification["requestType"];
  categories: Classification["categories"];
  emirateCode: string | null;
  city: string | null;
  quantities: Quantity[];
  budget: { amount: number; currency: "AED" } | null;
  timing: Timing | null;
  duration: Classification["duration"];
};

const DIGITS = "٠١٢٣٤٥٦٧٨٩";
/** Arabic-Indic digits → ASCII, thousands separators removed, so numbers read the same in both languages. */
export function asciiDigits(s: string): string {
  return s.replace(/[٠-٩]/g, (d) => String(DIGITS.indexOf(d))).replace(/[۰-۹]/g, (d) => String("۰۱۲۳۴۵۶۷۸۹".indexOf(d))).replace(/(\d)[,،٬](\d{3})(?!\d)/g, "$1$2");
}

// words that open a request but say nothing about it ("I need", "بدي", "ابغى", ...), compared after normalisation
const OPENER_WORDS = new Set("انا احنا نحن بدي بدنا ابغى ابغي ابي نبي نبغى ودي حابب حابين عايز عاوز محتاج محتاجين احتاج نحتاج اريد نريد مطلوب لو سمحت please i we need want looking for".split(" "));

/** A short, faithful title: the person's own words without the opener, first sentence only. */
export function titleFrom(text: string): string {
  // a period between digits is a decimal ("1.5-ton", "2.5 م"), not the end of the sentence
  const first = text.trim().split(/[\n!؟?]|\.(?!\d)|(?<!\d)\./)[0]?.trim() ?? "";
  const words = first.split(/\s+/);
  let i = 0;
  while (i < words.length - 1 && i < 4 && OPENER_WORDS.has(normalizeText(words[i]).replace(/[^\p{L}]/gu, ""))) i++;
  let t = words.slice(i).join(" ");
  if (t.length < 5) t = first;
  if (t.length > 90) t = `${t.slice(0, 87).replace(/\s+\S*$/, "")}…`;
  return t ? t[0].toLocaleUpperCase() + t.slice(1) : t;
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** A whole word or phrase in normalised text, allowing an attached Arabic preposition ("بالعين", "لدبي"). */
export function hasPhrase(normText: string, phrase: string): boolean {
  const p = normalizeText(phrase);
  if (!p) return false;
  return new RegExp(`(^|[^\\p{L}])(?:و|ف)?(?:ب|ل|ك)?${escapeRe(p)}(?![\\p{L}])`, "u").test(normText);
}

const MONEY = "(?:درهم|دراهم|aed|dhs?|dirhams?)";
const BUDGET_WORD = "(?:ميزانيه|ميزانيتي|الميزانيه|budget|بحدود|حدود|بسعر|سعر لا يتجاوز|max|maximum)";
/** A number with k/الف/آلاف multipliers. */
function amount(n: string, mult?: string): number {
  const v = Number(n);
  if (!mult) return v;
  return /^(k|الف|الاف|آلاف|ألف)$/i.test(mult) ? v * 1000 : /^(m|مليون)$/i.test(mult) ? v * 1_000_000 : v;
}

export function extractBudget(text: string): IntakeFacts["budget"] {
  const n = normalizeText(asciiDigits(text));
  const num = "(\\d+(?:\\.\\d+)?)\\s*(k|الف|الاف|مليون|m)?";
  const patterns = [new RegExp(`${BUDGET_WORD}\\s*[:：]?\\s*(?:${MONEY}\\s*)?${num}`, "iu"), new RegExp(`${num}\\s*${MONEY}(?![\\p{L}])`, "iu"), new RegExp(`${MONEY}\\s*${num}`, "iu")];
  for (const re of patterns) {
    const m = n.match(re);
    if (m) {
      const v = amount(m[1], m[2]);
      if (v > 0 && v < 1e12) return { amount: Math.round(v * 100) / 100, currency: "AED" };
    }
  }
  return null;
}

const DAY_MS = 86_400_000;
/** Today's date in the UAE (UTC+4), as YYYY-MM-DD. */
function uaeDay(now: Date, plusDays = 0): string {
  return new Date(now.getTime() + 4 * 3_600_000 + plusDays * DAY_MS).toISOString().slice(0, 10);
}

export function extractTiming(text: string, now = new Date()): Timing | null {
  const n = normalizeText(asciiDigits(text));
  const rel: Array<[RegExp, number, "high" | "normal"]> = [
    [/(اليوم|today|tonight|الليله)/, 0, "high"],
    [/(بعد بكره|بعد بكرا|بعد الغد|day after tomorrow)/, 2, "normal"],
    [/(بكره|بكرا|بكرة|باكر|غدا|الغد|tomorrow)/, 1, "high"],
    [/(الاسبوع الجاي|الاسبوع القادم|الاسبوع المقبل|الجمعه الجايه|next week)/, 7, "normal"],
    // "within two weeks" states its last day; "within a week/month" likewise (RC-17)
    [/((?:خلال|في غضون) اسبوعين|(?:with)?in (?:two|2) weeks)/, 14, "normal"],
    [/((?:خلال|في غضون) اسبوع(?!\S)|within (?:a|one|1) week)/, 7, "normal"],
    [/((?:خلال|في غضون) شهر(?!\S)|within (?:a|one|1) month)/, 30, "normal"],
    [/(الشهر الجاي|الشهر القادم|الشهر المقبل|next month)/, 30, "normal"],
  ];
  for (const [re, days, urgency] of rel) {
    const m = n.match(re);
    if (m) return { date: uaeDay(now, days), phrase: m[1], urgency };
  }
  // 15/1, 15-1-2027, 2027-01-15
  const iso = n.match(/\b(20\d{2})-(\d{1,2})-(\d{1,2})\b/);
  const dmy = n.match(/\b(\d{1,2})[/-](\d{1,2})(?:[/-](20\d{2}))?\b/);
  const pick = iso ? { y: +iso[1], m: +iso[2], d: +iso[3], phrase: iso[0] } : dmy ? { y: dmy[3] ? +dmy[3] : NaN, m: +dmy[2], d: +dmy[1], phrase: dmy[0] } : null;
  if (pick && pick.m >= 1 && pick.m <= 12 && pick.d >= 1 && pick.d <= 31) {
    const today = uaeDay(now);
    let y = Number.isFinite(pick.y) ? pick.y : Number(today.slice(0, 4));
    let date = `${y}-${String(pick.m).padStart(2, "0")}-${String(pick.d).padStart(2, "0")}`;
    if (!Number.isFinite(pick.y) && date < today) { y += 1; date = `${y}-${String(pick.m).padStart(2, "0")}-${String(pick.d).padStart(2, "0")}`; }
    if (!Number.isNaN(Date.parse(date)) && date >= today) return { date, phrase: pick.phrase, urgency: "normal" };
  }
  return null; // "urgent" with no day stated: see isUrgent()
}

export function isUrgent(text: string): boolean {
  return /(ضروري|مستعجل|طارئ|عاجل|بسرعه|فورا|urgent|asap|emergency|اليوم|today)/.test(normalizeText(text));
}

const UNIT_LABEL: Record<string, string> = { m3: "m3", m2: "m2", m: "m", ton: "ton", kg: "kg", pcs: "pcs" };
/** Every "number + unit/thing" pair, as written (money, durations, dates and floors excluded). */
export function extractQuantities(text: string, first: Classification["quantity"]): Quantity[] {
  const n = normalizeText(asciiDigits(text));
  const out: Quantity[] = [];
  const seen = new Set<string>();
  // a number inside a word ("E2E", gas "R410A", model "X5") is part of a name, not a quantity
  const re = /(?<![\p{L}\d.])(\d+(?:\.\d+)?)\s*(متر مكعب|متر مربع|م3|م2|m3|m2|sqm|cbm|طن|ton|tons|kg|كغ|كيلو|متر|m|\p{L}+)(?![\p{L}\d])/gu;
  for (const m of n.matchAll(re)) {
    const word = m[2];
    if (/^(درهم|دراهم|aed|dhs?|dirhams?|k|الف|الاف|مليون|يوم|ايام|اسبوع|اسابيع|شهر|اشهر|شهور|سنه|سنوات|days?|weeks?|months?|years?|ساعه|ساعات|hours?|طابق|طوابق|floors?|storeys?|stories)$/.test(word)) continue;
    const qty = Number(m[1]);
    if (!(qty > 0 && qty < 10_000_000)) continue;
    const unit = /^(متر مكعب|م3|m3|cbm)$/.test(word) ? "m3" : /^(متر مربع|م2|m2|sqm)$/.test(word) ? "m2" : /^(متر|m)$/.test(word) ? "m" : /^(طن|ton|tons)$/.test(word) ? "ton" : /^(kg|كغ|كيلو)$/.test(word) ? "kg" : "pcs";
    const key = `${qty}:${unit}:${unit === "pcs" ? word : ""}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ qty, unit: UNIT_LABEL[unit] ?? unit, text: m[0] });
  }
  if (!out.length && first) out.push({ qty: first.qty, unit: first.unit, text: `${first.qty} ${first.unit}` });
  return out.slice(0, 6);
}

export function extractPlace(text: string): { emirateCode: string | null; city: string | null } {
  const n = normalizeText(text);
  for (const [code, cities] of Object.entries(UAE_CITIES)) {
    for (const c of cities) {
      const isEmirateName = UAE_EMIRATES.some((e) => e.code === code && e.ar === c.ar);
      if (isEmirateName) continue;
      if (hasPhrase(n, c.ar) || hasPhrase(n, c.en)) return { emirateCode: code, city: c.en };
    }
  }
  const e = UAE_EMIRATES.find((x) => hasPhrase(n, x.ar) || hasPhrase(n, x.en));
  return { emirateCode: e?.code ?? null, city: null };
}

/** All rule-based facts for one text. kind comes from the card the person started from (it never overrides the text). */
export function intakeFacts(text: string, cats: ClassifiableCategory[], kind?: IntakeKind, now = new Date()): IntakeFacts {
  const clean = text.replace(/\s+\n/g, "\n").trim();
  const c = classifyText(asciiDigits(clean), cats);
  const place = extractPlace(clean);
  let requestType = c.requestType;
  // "طلب توريد" card with no hire wording: supply
  if (kind === "supply" && requestType === "service") requestType = "supply";
  // "deliver 20 chairs" with no work wording is a supply request
  const n = normalizeText(clean);
  if (requestType === "service" && /(توصيل|delivery|deliver|بالجمله|wholesale)/.test(n) && !/(صيان|تصليح|اصلاح|تركيب|ركب|صبغ|دهان|تنظيف|ترميم|تشطيب|install|repair|fix|paint|clean|renovat)/.test(n)) requestType = "supply";
  // a service asked for over time ("monthly maintenance", "annual cleaning contract") is a recurring service
  if (requestType === "service" && RECURRING.test(n)) requestType = "recurring";
  return {
    title: titleFrom(clean),
    description: clean,
    requestType,
    categories: c.categories,
    emirateCode: place.emirateCode ?? c.emirateCode,
    city: place.city,
    quantities: extractQuantities(clean, c.quantity),
    budget: extractBudget(clean),
    timing: extractTiming(clean, now),
    duration: c.duration,
  };
}
