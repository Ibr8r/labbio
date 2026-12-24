/**
 * Rule-based request classifier (works with no AI). Reads a free-text need such as
 * "أحتاج 5000 متر مكعب سقالات في أبوظبي لمدة 3 أشهر" and suggests:
 * categories (by name/alias token overlap, deeper levels preferred), the request type
 * (service / supply / rental), quantity + unit, rental duration and emirate.
 * Deterministic and explainable: every suggestion carries the words that produced it.
 */
import { isGoodsPath } from "../../shared/taxonomyKinds";
import { normalizeText, normalizeUnit } from "./matching";
import { UAE_EMIRATES } from "./constants";

export type ClassifiableCategory = { id: string; parentId: string | null; level: number; path: string; nameAr: string; nameEn: string; aliases?: unknown; isActive: boolean };
export type Classification = {
  categories: Array<{ id: string; score: number; matched: string[] }>;
  requestType: "service" | "recurring" | "supply" | "rental";
  requestTypeHint: string | null;
  quantity: { qty: number; unit: string } | null;
  duration: { value: number; unit: "day" | "week" | "month" | "year" } | null;
  emirateCode: string | null;
};

// common words that carry no category meaning
const STOP = new Set(
  ("احتاج نحتاج اريد نريد مطلوب طلب عرض سعر اسعار في من الى على عن مع او و لمدة مده خلال فوري سريع the a an for of in to with and or need needed want looking quote price please i we my our " +
    // everyday Gulf / Levantine / Egyptian wording ("I want", "we need", "please", "urgent", "for", "at")
    "بدي بدنا بدك ابغى ابغي ابي نبي نبغى ودي حابب حابه عايز عاوز عايزين محتاج محتاجين لو سمحت رجاء ضروري مستعجل بسرعه عندي عندنا لي لنا الي يلي اللي هيك شي حدا واحد بالمرة ممكن").split(" "),
);

/** Light Arabic stemming: definite article, attached prepositions and common plural/feminine endings. */
function stem(w: string): string {
  let x = w;
  // the conjunction "و" written onto a word ("وتنظيف" in "صيانة وتنظيف"), the same for text and names
  if (x.length > 4 && x.startsWith("و") && !x.startsWith("وال")) x = x.slice(1);
  if (x.length > 4 && /^(وال|بال|كال|فال|لل)/.test(x)) x = x.slice(3);
  else if (x.length > 3 && x.startsWith("ال")) x = x.slice(2);
  if (x.length > 4 && /(ات|ون|ين|يه)$/.test(x)) x = x.slice(0, -2);
  else if (x.length > 3 && /[هي]$/.test(x)) x = x.slice(0, -1);
  if (/^[a-z]+$/.test(x) && x.length > 4) x = x.replace(/(ings|ing|ies|es|s)$/, "");
  return x;
}

/** Everyday words → words used in category names (both directions are covered by also indexing aliases). */
const SYNONYMS: Record<string, string[]> = {
  ac: ["تكييف"], aircon: ["تكييف"], مكيف: ["تكييف"], مكيفات: ["تكييف"], hvac: ["تكييف"], chiller: ["تكييف"],
  laptop: ["حاسوب", "اجهزه", "لابتوب"], laptops: ["لابتوب", "اجهزه"], notebook: ["لابتوب"], لابتوب: ["حاسوب", "اجهزه"], كمبيوتر: ["حاسوب", "اجهزه"], computer: ["حاسوب", "اجهزه", "كمبيوتر"], pc: ["حاسوب", "كمبيوتر"], desktop: ["كمبيوتر", "مكتبي"],
  monitor: ["شاشات"], monitors: ["شاشات"], screen: ["شاشات"], screens: ["شاشات"], شاشه: ["شاشات"], router: ["شبكات", "راوتر"], راوتر: ["شبكات"], switch: ["شبكات", "سويتش"], سويتش: ["شبكات"], wifi: ["شبكات"],
  iphone: ["هواتف"], phone: ["هواتف"], phones: ["هواتف"], موبايل: ["هواتف"], جوال: ["هواتف"], tablet: ["لوحيه"], ipad: ["لوحيه"], ايباد: ["لوحيه"], ups: ["ups"], server: ["سيرفرات"], سيرفر: ["سيرفرات"],
  scaffolding: ["سقال"], scaffold: ["سقال"], cement: ["اسمنت"], steel: ["حديد"], rebar: ["حديد"],
  car: ["سيار"], cars: ["سيار"], auto: ["سيار"], furniture: ["اثاث"], cleaning: ["تنظيف"], painting: ["دهان"],
  plumbing: ["سباك"], electrical: ["كهرباء"], moving: ["نقل"], movers: ["نقل"], pest: ["حشر"],
  // dialect and everyday wording
  صبغ: ["دهان"], اصبغ: ["دهان"], نصبغ: ["دهان"], صباغ: ["دهان"], صباغه: ["دهان"], صبغه: ["دهان"], طلاء: ["دهان"], بويه: ["دهان"], paint: ["دهان"],
  فيلا: ["منازل", "فلل"], فله: ["منازل", "فلل"], شقه: ["منازل", "شقق"], بيت: ["منازل"], منزل: ["منازل"], بيتي: ["منازل"], house: ["منازل"], villa: ["فلل", "منازل"], apartment: ["شقق", "منازل"], flat: ["شقق", "منازل"],
  تسريب: ["سباك"], تسرب: ["سباك"], تهريب: ["سباك"], مويه: ["سباك"], مي: ["سباك"], ماي: ["سباك"], حنفيه: ["سباك"], مغسله: ["سباك"], مجاري: ["سباك"], leak: ["سباك"], leaking: ["سباك"], pipe: ["سباك"],
  كهربائي: ["كهرباء"], كهربجي: ["كهرباء"], فيش: ["كهرباء"], electrician: ["كهرباء"],
  كاميرا: ["كاميرات"], كاميره: ["كاميرات"], cctv: ["كاميرات", "مراقبه"], camera: ["كاميرات"], cameras: ["كاميرات"],
  مقاول: ["مقاولات"], contractor: ["مقاولات"], warehouse: ["مستودع"], هنجر: ["مستودع"],
  ركب: ["تركيب"], نركب: ["تركيب"], تركب: ["تركيب"], install: ["تركيب"], installation: ["تركيب"], fix: ["صيان", "اصلاح"], repair: ["صيان", "اصلاح"], maintenance: ["صيان"], servicing: ["صيان"], تصليح: ["صيان", "اصلاح"], صلح: ["صيان", "اصلاح"],
  حمام: ["سباك"], الحمام: ["سباك"], بالحمام: ["سباك"], مطبخ: ["سباك"], bathroom: ["سباك"],
  نظافه: ["تنظيف"], تنضيف: ["تنظيف"], clean: ["تنظيف"],
  // "غسيل سجاد" is a cleaning service, not a laundry appliance
  غسيل: ["تنظيف"], غسل: ["تنظيف"], washing: ["تنظيف"], wash: ["تنظيف"],
  حديقه: ["حدائق"], حديقتي: ["حدائق"], جنينه: ["حدائق"], garden: ["حدائق"], landscaping: ["حدائق"],
  chairs: ["كراسي", "اثاث"], chair: ["كراسي", "اثاث"], desks: ["مكاتب", "اثاث"], كراسي: ["اثاث"], طاولات: ["اثاث"],
};
const UNIT_WORDS = new Set(["قطعه", "قطع", "طن", "متر", "مكعب", "مربع", "م3", "م2", "m3", "m2", "cbm", "sqm", "kg", "كغ", "كيلو", "ton", "tons", "pcs", "piece", "pieces"]);

export function tokens(s: string): string[] {
  return normalizeText(s)
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .split(" ")
    .filter((w) => w.length >= 2 && !STOP.has(w) && !UNIT_WORDS.has(w) && !/^\d/.test(w))
    .map(stem)
    .filter((w) => w.length >= 2);
}

const RENT = /(ايجار|تاجير|استئجار|للايجار|rent|rental|hire|lease|leasing)/;
const GENERIC_ACTIONS = new Set(["صيان", "تركيب", "تنظيف", "اصلاح", "توريد", "تاجير", "نقل", "فحص", "repair", "install", "maintenance", "supply", "clean"].map((w) => stem(normalizeText(w))));
const PLACE_WORDS = new Set(["منازل", "فلل", "شقق", "مكاتب", "محلات", "home", "homes", "house", "villa", "apartment", "office"].map((w) => stem(normalizeText(w))));
// wording that asks for work to be done (painting, fixing, installing, cleaning, building)
const SERVICE_VERBS = /(صيان|تصليح|اصلاح|صلح|تركيب|ركب|نركب|اصبغ|نصبغ|صبغ|دهان|تنظيف|تنضيف|نظف|تشطيب|ترميم|بناء|تنفيذ|مقاول|نقل|فحص|install|repair|fix|paint|clean|maintain|maintenance|build|renovat|move|moving)/;
const SALE = /(شراء|توريد|بيع|للبيع|اشتري|نشتري|supply|purchase|buy|procure|sale)/;

const DURATION_UNITS: Array<[RegExp, "day" | "week" | "month" | "year"]> = [
  [/^(يوم|ايام|days?)$/, "day"],
  [/^(اسبوع|اسابيع|weeks?)$/, "week"],
  [/^(شهر|اشهر|شهور|months?)$/, "month"],
  [/^(سنه|سنوات|سنين|عام|اعوام|years?)$/, "year"],
];

const MONEY_WORDS = /^(درهم|دراهم|aed|dhs?|dirhams?|ريال|دولار|usd|الف|الاف|k)$/;
const QTY_UNITS = ["متر مكعب", "متر مربع", "م3", "م2", "m3", "m2", "cbm", "sqm", "طن", "ton", "tons", "kg", "كغ", "كيلو", "قطعه", "قطع", "pcs", "pieces", "piece", "متر", "m"];

export function classifyText(text: string, cats: ClassifiableCategory[]): Classification {
  const norm = normalizeText(text).replace(/[٠-٩]/g, (d) => String("٠١٢٣٤٥٦٧٨٩".indexOf(d))).replace(/[³]/g, "3").replace(/[²]/g, "2").replace(/(\d),(\d{3})/g, "$1$2");
  const words = new Set(tokens(norm));
  for (const raw of normalizeText(norm).split(/\s+/)) for (const syn of [...(SYNONYMS[raw] ?? []), ...(SYNONYMS[stem(raw)] ?? [])]) words.add(stem(syn));

  const saleEarly = norm.match(SALE);
  const serviceIntent = SERVICE_VERBS.test(norm);
  // categories: each word of a name/alias that appears in the text counts; whole-name hits count more
  const active = new Set(cats.filter((c) => c.isActive).map((c) => c.id));
  const own = new Map<string, { score: number; matched: Set<string>; coverage: number; contradicts: boolean }>();
  for (const c of cats) {
    if (!active.has(c.id)) continue;
    const aliases = Array.isArray(c.aliases) ? c.aliases.filter((a): a is string => typeof a === "string") : [];
    const matched = new Set<string>();
    let score = 0;
    let coverage = 0;
    let contradicts = false; // the name asks for a different action ("تركيب مكيفات" when the text says "صيانة") // the best share of one label's words found in the text ("حمامات سباحة" for "تسريب بالحمام": 1/2)
    const names = new Set([c.nameAr, c.nameEn]);
    for (const label of [c.nameAr, c.nameEn, ...aliases]) {
      const lt = tokens(label);
      if (!lt.length) continue;
      const hit = lt.filter((t) => words.has(t));
      // "صيانة وتنظيف" lists two actions: an action word the text did not use does not count against it
      const core = lt.filter((t) => words.has(t) || !GENERIC_ACTIONS.has(t));
      // a broad search word ("مكيفات" on "تكييف سيارات") cannot by itself say the whole name was asked for
      const cap = names.has(label) ? 1 : 0.6;
      coverage = Math.max(coverage, core.length ? Math.min(cap, hit.length / core.length) : 0);
      const acts = lt.filter((t) => GENERIC_ACTIONS.has(t));
      if (hit.length && acts.length && !acts.some((t) => words.has(t)) && [...words].some((w) => GENERIC_ACTIONS.has(w))) contradicts = true;
      hit.forEach((h) => matched.add(h));
      if (hit.length === lt.length) score += 2 + lt.length; // the whole label is present
      else score += hit.length / lt.length;
    }
    if (matched.size) own.set(c.id, { score, matched, coverage, contradicts });
  }
  // a category also earns (at a discount) the words its parents matched: "AC maintenance" → maintenance under HVAC
  const byId = new Map(cats.map((c) => [c.id, c]));
  const scored: Classification["categories"] = [];
  for (const c of cats) {
    if (!active.has(c.id) || (c.parentId && !active.has(c.parentId))) continue;
    const mine = own.get(c.id);
    const union = new Set(mine?.matched ?? []);
    let score = mine?.score ?? 0;
    for (let p = c.parentId ? byId.get(c.parentId) : undefined, depth = 0; p && depth < 3; p = p.parentId ? byId.get(p.parentId) : undefined, depth++) {
      const po = own.get(p.id);
      if (!po) continue;
      const fresh = [...po.matched].filter((w) => !union.has(w));
      fresh.forEach((w) => union.add(w));
      score += fresh.length * (depth === 0 ? 2 : 0.75) + po.score * 0.1;
    }
    if (!mine) continue; // only categories whose own name matched are suggested
    let total = (score + union.size * 2 + c.level * 0.25) * (0.3 + 0.7 * mine.coverage);
    // "أصبغ فيلا" asks for work, not for paint: with work wording and no buy wording, goods categories step back
    // a category that matched only an action word ("صيانة", "تركيب") loses to one that also matched the thing itself
    if ([...union].every((w) => GENERIC_ACTIONS.has(w))) total *= 0.6;
    // "a villa" says where, not what: action + place only ("صيانة منازل") steps back for one that names the thing (AC)
    else if ([...union].every((w) => GENERIC_ACTIONS.has(w) || PLACE_WORDS.has(w))) total *= 0.6;
    if (mine.contradicts) total *= 0.65;
    const isSupplyCat = isGoodsPath(c.path);
    if (isSupplyCat && serviceIntent && !saleEarly) total *= 0.6;
    if (!isSupplyCat && saleEarly && !serviceIntent) total *= 0.85;
    scored.push({ id: c.id, score: Math.round(total * 100) / 100, matched: [...union] });
  }
  scored.sort((a, b) => b.score - a.score);

  const rent = norm.match(RENT);
  const sale = saleEarly;
  // a hire period with no purchase wording ("for 3 months") means rental
  const periodWord = /(لمده|مده|for)\s*\d+\s*(يوم|ايام|اسبوع|اسابيع|شهر|اشهر|شهور|days?|weeks?|months?)/.test(norm);

  let quantity: Classification["quantity"] = null;
  const unitAlt = QTY_UNITS.map((u) => u.replace(/\s+/g, "\\s*")).join("|");
  const qm = norm.match(new RegExp(`(\\d+(?:\\.\\d+)?)\\s*(${unitAlt})(?![\\p{L}])`, "u"));
  if (qm) quantity = { qty: Number(qm[1]), unit: normalizeUnit(qm[2]) ?? qm[2] };
  if (!quantity) {
    // a count followed by the item itself ("25 لابتوب", "10 switches") means pieces; money, durations and percentages do not
    for (const m of norm.matchAll(/(\d+)\s*(\p{L}+)/gu)) {
      const w = m[2];
      if (DURATION_UNITS.some(([re]) => re.test(w)) || MONEY_WORDS.test(w)) continue;
      const n = Number(m[1]);
      if (n > 0 && n < 1_000_000) { quantity = { qty: n, unit: "pcs" }; break; }
    }
  }

  let duration: Classification["duration"] = null;
  const dm = norm.match(/(\d+)\s*(\p{L}+)/gu) ?? [];
  for (const m of dm) {
    const [, n, w] = m.match(/(\d+)\s*(\p{L}+)/u)!;
    const u = DURATION_UNITS.find(([re]) => re.test(w));
    if (u) { duration = { value: Number(n), unit: u[1] }; break; }
  }
  if (!duration) {
    if (/\b(شهرين)\b/.test(norm)) duration = { value: 2, unit: "month" };
    else if (/(سنه كامله|سنويا|annual|yearly)/.test(norm)) duration = { value: 1, unit: "year" };
  }

  // with no buy/hire wording, the best category decides: a goods category (shared/taxonomyKinds.ts) means supply,
  // a rental category means rental ("we need 25 laptops" → supply)
  const top = scored[0] ? byId.get(scored[0].id) : undefined;
  const fromCategory = !top ? null : isGoodsPath(top.path) ? "supply" : RENT.test(normalizeText(`${top.nameAr} ${top.nameEn}`)) ? "rental" : null;
  const requestType: Classification["requestType"] = rent ? "rental" : sale ? "supply" : periodWord ? "rental" : fromCategory ?? "service";

  const emirate = UAE_EMIRATES.find((e) => norm.includes(normalizeText(e.ar)) || norm.includes(e.en.toLowerCase()));

  return {
    categories: scored.slice(0, 6),
    requestType,
    requestTypeHint: (rent ?? sale)?.[0] ?? null,
    quantity,
    duration,
    emirateCode: emirate?.code ?? null,
  };
}
