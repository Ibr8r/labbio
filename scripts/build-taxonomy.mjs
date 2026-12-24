// Builds seed/taxonomy-v2.json (the LabiBid detailed taxonomy) from:
//   seed/taxonomy/source-ar.md  the owner's file (Arabic, section names also in English)
//   seed/taxonomy/en.txt        the English for every subcategory and specialty, in the same order
// plus the display groups, icons, licence rules and search synonyms below.
// Usage: node scripts/build-taxonomy.mjs   (deterministic; commit the output)
import fs from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const src = fs.readFileSync(path.join(root, "seed/taxonomy/source-ar.md"), "utf8").split(/\r?\n/);
const en = fs.readFileSync(path.join(root, "seed/taxonomy/en.txt"), "utf8").split(/\r?\n/);

// ---- parse the Arabic file
const sections = [];
let top = null, sub = null;
for (const l of src) {
  let m = l.match(/^## (\d+)\. (.+?) \| (.+)$/);
  if (m) { top = { no: Number(m[1]), ar: m[2].trim(), en: m[3].trim().replace(/&/g, "&"), subs: [] }; sections.push(top); sub = null; continue; }
  if (l.startsWith("## ")) { top = null; continue; }
  m = l.match(/^### (.+)$/);
  if (m && top) { sub = { ar: m[1].trim(), items: [] }; top.subs.push(sub); continue; }
  if (l.startsWith("- ") && sub && top) sub.items.push({ ar: l.slice(2).trim() });
}

// ---- attach the English, checking the shape matches exactly
let cur = null, si = 0;
for (const l of en) {
  const m = l.match(/^## (\d+)$/);
  if (m) { cur = sections.find((s) => s.no === Number(m[1])); if (!cur) throw new Error(`unknown section ${m[1]}`); si = 0; continue; }
  if (!l.startsWith("# ")) continue;
  const [subEn, itemsEn] = l.slice(2).split(" | ");
  const sb = cur.subs[si++];
  if (!sb) throw new Error(`section ${cur.no}: extra subcategory ${subEn}`);
  const items = itemsEn.split(";").map((x) => x.trim()).filter(Boolean);
  if (items.length !== sb.items.length) throw new Error(`section ${cur.no} «${sb.ar}»: ${sb.items.length} Arabic vs ${items.length} English`);
  sb.en = subEn.trim();
  sb.items.forEach((it, i) => { it.en = items[i]; });
}
for (const s of sections) for (const sb of s.subs) if (!sb.en) throw new Error(`no English for «${sb.ar}» in section ${s.no}`);

// ---- Arabic display names for the few entries the source file wrote as a Latin abbreviation only
// (the abbreviation stays in the name and in the search words)
const AR_NAMES = {
  "03.05.03": "ألواح MDF", "04.05.01": "نمذجة معلومات البناء BIM", "06.01.02": "سيارات دفع رباعي SUV", "06.03.04": "دراجات رباعية ATV",
  "13.03.01": "أقراص SSD", "13.03.02": "أقراص صلبة HDD", "15.05.01": "أنظمة تحكم PLC", "18.03.01": "أنظمة تخطيط الموارد ERP",
  "18.03.02": "أنظمة إدارة العملاء CRM", "18.03.03": "أنظمة الموارد البشرية HRM", "19.05.01": "تحسين محركات البحث SEO",
  "20.04.01": "شهادة الجودة ISO 9001", "20.04.02": "شهادة البيئة ISO 14001", "20.04.03": "شهادة السلامة المهنية ISO 45001",
  "35.01.03": "مسجلات NVR", "35.01.04": "مسجلات DVR", "37.02.02": "أنظمة الطاقة غير المنقطعة UPS",
};
for (const sec of sections) sec.subs.forEach((sb, si) => sb.items.forEach((it, ii) => {
  const p = `${String(sec.no).padStart(2, "0")}.${String(si + 1).padStart(2, "0")}.${String(ii + 1).padStart(2, "0")}`;
  if (AR_NAMES[p]) { it.sourceAr = it.ar; it.ar = AR_NAMES[p]; }
}));

// ---- display groups (12) and section icons
const GROUPS = [
  { key: "construction", ar: "البناء والهندسة", en: "Construction & Engineering", icon: "HardHat", sections: [1, 3, 4] },
  { key: "maintenance", ar: "الصيانة والتنظيف", en: "Maintenance & Cleaning", icon: "Wrench", sections: [2, 17] },
  { key: "property", ar: "العقارات والمشاريع التجارية", en: "Property & Businesses", icon: "Building2", sections: [5, 41] },
  { key: "mobility", ar: "المركبات والنقل والبحرية", en: "Vehicles, Transport & Marine", icon: "Truck", sections: [6, 8, 9] },
  { key: "industry", ar: "المعدات والصناعة والطاقة النفطية", en: "Equipment, Industry & Oil", icon: "Factory", sections: [7, 15, 39] },
  { key: "home", ar: "المنزل والأثاث والأجهزة", en: "Home, Furniture & Appliances", icon: "Sofa", sections: [10, 11, 40] },
  { key: "technology", ar: "التقنية والإلكترونيات", en: "Technology & Electronics", icon: "Monitor", sections: [12, 13, 18] },
  { key: "business", ar: "خدمات الأعمال والمستلزمات", en: "Business Services & Supplies", icon: "Briefcase", sections: [16, 19, 20, 21, 22, 23] },
  { key: "hospitality", ar: "الغذاء والضيافة والفعاليات", en: "Food, Hospitality & Events", icon: "UtensilsCrossed", sections: [24, 25, 26] },
  { key: "wellbeing", ar: "الصحة والجمال والتعليم والرياضة", en: "Health, Beauty, Education & Sport", icon: "HeartPulse", sections: [27, 28, 29, 30] },
  { key: "safety", ar: "السلامة والطاقة والبيئة والزراعة", en: "Safety, Energy, Environment & Farming", icon: "ShieldCheck", sections: [33, 35, 36, 37, 38] },
  { key: "lifestyle", ar: "أسلوب الحياة ومنتجات أخرى", en: "Lifestyle & Other", icon: "Shapes", sections: [14, 31, 32, 34, 42, 43, 44] },
];
const ICONS = { 1: "HardHat", 2: "Wrench", 3: "BrickWall", 4: "DraftingCompass", 5: "Building2", 6: "Car", 7: "Construction", 8: "Truck", 9: "Sailboat", 10: "Sofa", 11: "Refrigerator", 12: "Smartphone", 13: "Monitor", 14: "Shirt", 15: "Factory", 16: "Printer", 17: "SprayCan", 18: "Code", 19: "Megaphone", 20: "Briefcase", 21: "Calculator", 22: "Scale", 23: "Umbrella", 24: "Apple", 25: "UtensilsCrossed", 26: "PartyPopper", 27: "HeartPulse", 28: "Sparkles", 29: "GraduationCap", 30: "Dumbbell", 31: "Plane", 32: "Tent", 33: "Sprout", 34: "PawPrint", 35: "ShieldCheck", 36: "FireExtinguisher", 37: "Sun", 38: "Recycle", 39: "Fuel", 40: "Baby", 41: "Store", 42: "Tags", 43: "Palette", 44: "MoreHorizontal" };

// ---- licences. requiresLicense: the provider's licence for the activity is checked before they receive these
// requests. isRegulated keeps today's rule for the sectors that were already closed to contracting pending a
// licensing review (finance, legal, insurance, health services, guarding, manpower); staff can open them later.
const L = (ar, en) => ({ ar, en });
const LIC = {
  contracting: L("رخصة تجارية سارية بنشاط المقاولات وتصنيف المقاول من البلدية", "A valid trade licence for contracting and the municipality contractor classification"),
  realestate: L("ترخيص الوساطة أو التقييم العقاري من الجهة العقارية في الإمارة", "A brokerage or valuation licence from the emirate's real estate regulator"),
  transport: L("ترخيص النقل من هيئة الطرق والمواصلات أو الجهة المختصة", "A transport permit from the roads and transport authority"),
  customs: L("ترخيص التخليص الجمركي", "A customs brokerage licence"),
  domestic: L("ترخيص مكتب استقدام أو خدمات منزلية معتمد", "A licence as an approved domestic services agency"),
  pest: L("ترخيص مكافحة الآفات من البلدية", "A pest control licence from the municipality"),
  cyber: L("تفويض كتابي من مالك النظام ورخصة نشاط تقني", "Written authorisation from the system owner and an IT activity licence"),
  pro: L("رخصة تجارية بنشاط خدمات رجال الأعمال أو المندوب", "A trade licence for business or PRO services"),
  manpower: L("ترخيص توريد العمالة من وزارة الموارد البشرية والتوطين", "A manpower supply licence from the Ministry of Human Resources and Emiratisation"),
  audit: L("ترخيص مدقق حسابات معتمد", "A licence as an approved auditor"),
  tax: L("اعتماد وكيل ضريبي من الهيئة الاتحادية للضرائب عند تمثيل العميل", "Federal Tax Authority tax agent approval when representing the client"),
  legal: L("ترخيص مزاولة المهنة القانونية أو الترجمة القانونية", "A licence to practise law or legal translation"),
  insurance: L("ترخيص وسيط أو شركة تأمين من الجهة الرقابية", "An insurance company or broker licence from the regulator"),
  health: L("ترخيص منشأة أو مهني صحي من الجهة الصحية", "A health facility or professional licence from the health authority"),
  vet: L("ترخيص مزاولة الطب البيطري", "A veterinary practice licence"),
  guarding: L("ترخيص الحراسة الأمنية من الجهة المختصة", "A security guarding licence from the competent authority"),
  security: L("اعتماد تركيب أنظمة المراقبة من الجهة الأمنية المختصة", "Approval to install surveillance systems from the competent security authority"),
  fire: L("اعتماد الدفاع المدني لأعمال الحماية من الحريق", "Civil Defence approval for fire protection works"),
  waste: L("ترخيص نقل النفايات من البلدية أو الجهة البيئية", "A waste transport licence from the municipality or environment authority"),
  tourism: L("ترخيص سياحي من دائرة السياحة", "A tourism licence from the tourism department"),
  education: L("تصريح التدريب أو التدريس من الجهة التعليمية", "A training or tutoring permit from the education authority"),
};
// [section, subcategory index or null for the whole section, specialty index or null, licence key, regulated?]
const LICENCE_RULES = [
  [1, 0, null, "contracting"], [1, 8, null, "contracting"], [5, 5, 1, "realestate"], [5, 5, 2, "realestate"],
  [8, 2, 1, "transport"], [8, 6, 2, "customs"], [17, 4, null, "pest"], [17, 5, 2, "domestic"],
  [18, 5, 0, "cyber"], [20, 0, null, "pro"], [20, 2, 3, "manpower", true], [20, 2, null, "manpower", true],
  [21, null, null, "audit", true], [21, 1, null, "tax", true], [22, null, null, "legal", true], [23, null, null, "insurance", true],
  [27, 4, null, "health", true], [34, 5, 3, "vet"], [35, 5, 0, "guarding", true], [35, 5, 2, "security"], [35, 0, null, "security"],
  [36, 4, null, "fire"], [38, 3, 1, "waste"], [31, 3, 1, "tourism"], [29, 0, null, "education"],
];

// ---- search synonyms (Arabic and English, common and colloquial words). Applied when a node's name contains the key.
const SYN = [
  ["مكيف|تكييف|التكييف", ["مكيفات", "تبريد", "اي سي", "AC", "air conditioner", "aircon", "HVAC"]],
  ["سباكة|السباكة|تسرب|مجاري", ["سباك", "بلمبر", "تمديدات مياه", "plumber", "plumbing"]],
  ["كهرباء|الكهرباء|كهربائي", ["كهربائي", "فني كهرباء", "electrician", "electrical"]],
  ["نجارة|النجارة|أبواب|خزائن", ["نجار", "carpenter", "joinery"]],
  ["دهان", ["صباغ", "صبغ", "بوية", "painter", "painting"]],
  ["سقالات|السقالات", ["سقالة", "شدات", "scaffold", "scaffolding"]],
  ["تنظيف|التنظيف|غسيل", ["نظافة", "تنضيف", "cleaning", "cleaner"]],
  ["تنظيف دوري|تنظيف عميق|أعمال منزلية", ["عاملة تنظيف", "خادمة بالساعة", "maid", "housekeeping"]],
  ["آفات|حشرات|قوارض|نمل", ["رش مبيدات", "مكافحة حشرات", "pest control", "fumigation", "exterminator"]],
  ["مصاعد|سلالم متحركة", ["اسانسير", "مصعد", "elevator", "lift"]],
  ["عزل", ["عازل", "waterproofing", "insulation"]],
  ["بلاط|سيراميك|بورسلان", ["تبليط", "tiles", "tiling"]],
  ["جبس", ["جبسن بورد", "gypsum", "drywall"]],
  ["ستائر", ["برادي", "curtains", "blinds"]],
  ["رافعة|ونش", ["كرين", "رافعه", "crane"]],
  ["حفارة|جرافة|بلدوزر|باكهو", ["شيول", "بوكلين", "حفار", "excavator", "JCB"]],
  ["مولد", ["جنريتر", "مولد كهرباء", "generator", "genset"]],
  ["شاحنة|تريلا|سطحة", ["تريله", "لوري", "دينا", "truck", "lorry"]],
  ["نقل أثاث|رفع أثاث|فك وتركيب", ["نقل عفش", "عفش", "movers", "moving company"]],
  ["شحن", ["شحنة", "freight", "shipping", "cargo"]],
  ["سيارة|سيارات|سيدان", ["عربية", "مركبة", "car", "vehicle"]],
  ["إطارات", ["كفرات", "تواير", "tyres", "tires"]],
  ["تظليل", ["تانت", "عازل شمس", "tint", "tinting"]],
  ["تلميع|حماية PPF", ["بوليش", "نانو سيراميك", "detailing", "polish"]],
  ["لابتوب|كمبيوتر|حاسوب|الحواسيب", ["حاسب", "لاب توب", "PC", "computer", "laptop"]],
  ["طابعات|أحبار|تونر", ["برنتر", "printer", "toner", "cartridge"]],
  ["كاميرات|المراقبة", ["كاميرا مراقبة", "CCTV", "surveillance camera"]],
  ["مواقع|متاجر إلكترونية|صفحات هبوط", ["موقع إلكتروني", "ويب سايت", "website", "web design"]],
  ["تطبيق", ["أبلكيشن", "app", "application", "mobile app"]],
  ["شعار|هوية", ["لوجو", "logo", "branding"]],
  ["تصوير", ["مصور", "فوتوغرافر", "photographer", "photography"]],
  ["ترجمة", ["مترجم", "translator", "translation"]],
  ["تأسيس شركة|رخصة", ["رخصة تجارية", "فتح شركة", "company setup", "trade licence"]],
  ["رواتب", ["WPS", "payroll"]],
  ["VAT|ضريبة", ["ضريبة القيمة المضافة", "VAT", "tax"]],
  ["تأمين", ["بوليصة", "insurance", "policy"]],
  ["زفاف|مناسبة|حفل", ["عرس", "فرح", "wedding", "party", "event"]],
  ["خيام", ["خيمة", "tent", "marquee"]],
  ["تموين|وجبات|بوفيه", ["كاترينج", "catering", "meals"]],
  ["طاقة شمسية|ألواح|انفرتر", ["سولار", "solar", "PV"]],
  ["شاحن|الشحن الكهربائي|محطة شحن", ["شاحن سيارة كهربائية", "EV charger", "wallbox"]],
  ["خزانات", ["تانكي", "water tank"]],
  ["حريق|طفايات|إطفاء", ["دفاع مدني", "fire fighting", "fire alarm"]],
  ["عشب|حدائق|نباتات|ري", ["زراعة", "لاندسكيب", "landscaping", "gardening"]],
  ["مسبح|مسابح", ["حوض سباحة", "swimming pool", "pool"]],
  ["ثلاجة|ثلاجات|غسالة|غسالات|فرن|أفران", ["أجهزة منزلية", "appliance"]],
  ["حديد تسليح|شبك حديد", ["حديد", "rebar", "steel"]],
  ["خرسانة|أسمنت", ["كونكريت", "اسمنت", "concrete", "cement"]],
  ["بلوك|طابوق", ["طوب", "block", "brick"]],
  ["رمل|حصى", ["رمال", "sand", "gravel", "aggregate"]],
  ["شقة|فيلا|استوديو|تاون هاوس", ["سكن", "إيجار", "apartment", "flat", "villa", "rent"]],
  ["مستودع", ["مخزن", "warehouse", "store"]],
  ["دروس|رياضيات|فيزياء|كيمياء", ["مدرس خصوصي", "معلم", "tutor", "private lessons"]],
  ["تدريب شخصي", ["مدرب", "personal trainer", "coach"]],
  ["حلاقة|تصفيف", ["حلاق", "صالون", "barber", "hairdresser"]],
  ["رعاية منزلية|علاج طبيعي", ["تمريض منزلي", "home nursing", "physio"]],
  ["يخت|قارب", ["لنش", "boat", "yacht"]],
  ["نفايات|مخلفات|خردة", ["زبالة", "سكراب", "waste", "scrap", "skip"]],
];

// ---- assemble
const slugify = (s) => s.toLowerCase().replace(/&/g, " and ").replace(/['’()]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
const pad = (n) => String(n).padStart(2, "0");
const slugs = new Set();
const uniqueSlug = (base, parentSlug, sectionSlug) => {
  let s = base || "item";
  // taken: prefix the parent, or the section when the parent has the same name (never "it-support-it-support")
  if (slugs.has(s)) s = parentSlug && !parentSlug.endsWith(base) && !base.endsWith(parentSlug) ? `${parentSlug}-${base}` : `${sectionSlug ?? parentSlug}-${base}`;
  let i = 2; const b = s;
  while (slugs.has(s)) s = `${b}-${i++}`;
  slugs.add(s);
  return s;
};
const stripAl = (w) => w.split(" ").map((x) => x.replace(/^ال(?=..)/, "")).join(" ");
const synonymsFor = (ar, en) => {
  const a = new Set(), e = new Set();
  const alt = stripAl(ar); if (alt !== ar) a.add(alt);
  for (const [keys, words] of SYN) {
    if (new RegExp(keys).test(ar)) for (const w of words) (/[a-z]/i.test(w) ? e : a).add(w);
  }
  a.delete(ar); e.delete(en);
  return { ar: [...a].slice(0, 12), en: [...e].slice(0, 12) };
};
const groupOf = new Map(GROUPS.flatMap((g) => g.sections.map((n) => [n, g.key])));
const licFor = (no, si, ii) => {
  // the most specific rule written for exactly this node wins; children inherit from their parent otherwise
  let best = null, bestScore = -1;
  for (const [s, sb, it, key, reg] of LICENCE_RULES) {
    if (s !== no) continue;
    const level = ii !== undefined ? 3 : si !== undefined ? 2 : 1;
    const ruleLevel = it !== null ? 3 : sb !== null ? 2 : 1;
    if (ruleLevel !== level) continue;
    if (sb !== null && sb !== si) continue;
    if (it !== null && it !== ii) continue;
    const score = ruleLevel;
    if (score >= bestScore) { best = { key, reg: Boolean(reg) }; bestScore = score; }
  }
  return best;
};

const tree = sections.map((s) => {
  if (!groupOf.has(s.no)) throw new Error(`section ${s.no} has no display group`);
  const tSlug = uniqueSlug(slugify(s.en));
  const tLic = licFor(s.no, undefined, undefined);
  return {
    level: 1, path: pad(s.no), slug: tSlug, nameAr: s.ar, nameEn: s.en, icon: ICONS[s.no], group: groupOf.get(s.no),
    requiresLicense: Boolean(tLic), isRegulated: Boolean(tLic?.reg), licence: tLic ? LIC[tLic.key] : null,
    synonyms: synonymsFor(s.ar, s.en),
    subs: s.subs.map((sb, si) => {
      const subSlug = uniqueSlug(slugify(sb.en), tSlug);
      const sLic = licFor(s.no, si, undefined) ?? tLic;
      return {
        level: 2, path: `${pad(s.no)}.${pad(si + 1)}`, slug: subSlug, nameAr: sb.ar, nameEn: sb.en,
        requiresLicense: Boolean(sLic), isRegulated: Boolean(sLic?.reg), licence: sLic ? LIC[sLic.key] : null,
        synonyms: synonymsFor(sb.ar, sb.en),
        services: sb.items.map((it, ii) => {
          const iLic = licFor(s.no, si, ii) ?? sLic;
          return {
            level: 3, path: `${pad(s.no)}.${pad(si + 1)}.${pad(ii + 1)}`, slug: uniqueSlug(slugify(it.en), subSlug, tSlug), nameAr: it.ar, nameEn: it.en,
            requiresLicense: Boolean(iLic), isRegulated: Boolean(iLic?.reg), licence: iLic ? LIC[iLic.key] : null,
            synonyms: synonymsFor(it.ar, it.en),
          };
        }),
      };
    }),
  };
});

const counts = { sections: tree.length, subcategories: tree.reduce((n, t) => n + t.subs.length, 0), specialties: tree.reduce((n, t) => n + t.subs.reduce((m, s) => m + s.services.length, 0), 0) };
const out = { version: 2, source: "LabiBid_Detailed_Taxonomy.md", counts, groups: GROUPS.map(({ key, ar, en, icon, sections }, i) => ({ key, nameAr: ar, nameEn: en, icon, sortOrder: i + 1, sections: sections.map(pad) })), tree };
fs.writeFileSync(path.join(root, "seed/taxonomy-v2.json"), JSON.stringify(out, null, 1) + "\n");
console.log(`taxonomy v2: ${counts.sections} sections, ${counts.subcategories} subcategories, ${counts.specialties} specialties (${counts.sections + counts.subcategories + counts.specialties} nodes), ${GROUPS.length} groups`);
