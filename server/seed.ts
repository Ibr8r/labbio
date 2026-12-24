/* eslint-disable no-console */
/**
 * LabiBid seed. Idempotent: safe to re-run; updates by natural key, never deletes user data.
 *
 *   pnpm seed              # platform base data (countries, regions, tax, flags, settings, plans, CMS, FAQ, catalog, fields)
 *   pnpm seed --demo       # base + labelled demo dataset for local development (NOT for production)
 *   pnpm seed --test       # base + test accounts for the isolated test database only
 *
 * Never run --demo/--test against the production database. Demo data is clearly marked (openId prefix seed-demo-).
 */
import fs from "node:fs";
import path from "node:path";
import { eq, sql } from "drizzle-orm";
import { getDb } from "./db";
import * as s from "../drizzle/schema";
import { FLAGS, FLAGS_ON_BY_DEFAULT, FLAG_EXTERNAL_REQUIREMENTS, UAE_EMIRATES, UAE_CITIES, GCC_COUNTRIES, brandDefaults } from "./domain/constants";
import { newId } from "./domain/ids";
import { CMS_PAGES, CMS_TERMS_REVISIONS, CMS_TEXT_FIXES } from "./seedCmsContent";
import { applyCatalogLinks } from "./services/catalogLinks";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;

function catalogFile(): string {
  const candidates = [path.resolve(process.cwd(), "seed/catalog.json"), path.resolve(import.meta.dirname, "../seed/catalog.json"), path.resolve(import.meta.dirname, "seed/catalog.json")];
  const f = candidates.find((c) => fs.existsSync(c));
  if (!f) throw new Error("seed/catalog.json not found (run node scripts/gen-catalog-seed.mjs)");
  return f;
}

async function upsertSetting(db: Db, key: string, value: unknown) {
  await db.execute(sql`INSERT INTO system_settings (\`key\`, \`value\`) VALUES (${key}, ${JSON.stringify(value)}) ON DUPLICATE KEY UPDATE \`key\` = \`key\``);
}

export async function bulk(db: Db, table: string, cols: string[], rows: unknown[][], updateCols: string[] = [], chunk = 40) {
  if (!rows.length) return;
  const colSql = sql.join(cols.map((c) => sql.raw(`\`${c}\``)), sql`, `);
  for (let i = 0; i < rows.length; i += chunk) {
    const part = rows.slice(i, i + chunk);
    const vals = sql.join(part.map((r) => sql`(${sql.join(r.map((v) => sql`${v === undefined ? null : typeof v === "object" && v !== null && !(v instanceof Date) ? JSON.stringify(v) : v}`), sql`, `)})`), sql`, `);
    const upd = updateCols.length ? sql.raw(` ON DUPLICATE KEY UPDATE ${updateCols.map((c) => `\`${c}\`=VALUES(\`${c}\`)`).join(", ")}`) : sql.raw(` ON DUPLICATE KEY UPDATE \`${cols[0]}\`=\`${cols[0]}\``);
    await db.execute(sql`INSERT INTO ${sql.raw(`\`${table}\``)} (${colSql}) VALUES ${vals}${upd}`);
  }
}

export async function seedBase(db: Db) {
  // countries + regions (bulk)
  await bulk(db, "countries", ["code", "nameAr", "nameEn", "currency", "timezone", "isActive", "settings"],
    GCC_COUNTRIES.map((c, i) => [c.code, c.ar, c.en, c.currency, c.tz, c.active, { sortOrder: i, currencyDecimals: 2 }]),
    ["nameAr", "nameEn", "currency", "timezone"]);
  const regExisting = (await db.select({ id: s.regions.id, code: s.regions.code }).from(s.regions).where(eq(s.regions.countryCode, "AE"))) as Array<{ id: string; code: string }>;
  const regId = new Map(regExisting.map((r) => [r.code, r.id]));
  const regRows: unknown[][] = [];
  for (const [i, e] of UAE_EMIRATES.entries()) {
    const rid = regId.get(e.code) ?? newId();
    regId.set(e.code, rid);
    regRows.push([rid, "AE", e.code, e.ar, e.en, null, "emirate", i, true]);
    for (const [j, city] of (UAE_CITIES[e.code] ?? []).entries()) {
      const code = `${e.code}-${j + 1}`;
      regRows.push([regId.get(code) ?? newId(), "AE", code, city.ar, city.en, rid, "city", j, true]);
    }
  }
  await bulk(db, "regions", ["id", "countryCode", "code", "nameAr", "nameEn", "parentId", "kind", "sortOrder", "isActive"], regRows, ["nameAr", "nameEn", "parentId", "sortOrder"], 60);

  // tax rules (data-driven; never hardcoded in code)
  const tr = (await db.select({ id: s.taxRules.id }).from(s.taxRules).where(eq(s.taxRules.countryCode, "AE"))) as Array<{ id: string }>;
  if (!tr.length) {
    await db.insert(s.taxRules).values({ id: newId(), countryCode: "AE", nameAr: "ضريبة القيمة المضافة القياسية (5%)", nameEn: "Standard VAT (5%)", rate: "5", effectiveFrom: new Date("2018-01-01T00:00:00Z"), isActive: true });
  }

  // feature flags — every growth/billing flag OFF by default; only free in-app helpers (FLAGS_ON_BY_DEFAULT) start ON
  await bulk(db, "feature_flags", ["key", "enabled", "descriptionAr", "descriptionEn"],
    Object.values(FLAGS).map((k) => [k, FLAGS_ON_BY_DEFAULT.includes(k), FLAG_EXTERNAL_REQUIREMENTS[k]?.ar ?? null, FLAG_EXTERNAL_REQUIREMENTS[k]?.en ?? null]), [], 60);

  // system settings
  const b = brandDefaults();
  await upsertSetting(db, "brand", b);
  await upsertSetting(db, "platform", {
    platformFeePercent: "0",
    commissionMandatory: false,
    defaultLocale: "ar",
    supportedLocales: ["ar", "en"],
    countriesActive: ["AE"],
    timezone: "Asia/Dubai",
    anonymousAliasStyle: "A",
    quotationValidityDays: 30,
    requestMinQuoteWindowHours: 24,
    auctionDefaultAntiSnipeWindowSec: 120,
    dataRetentionDays: 730,
  });
  await upsertSetting(db, "legal", { termsVersion: "2026-draft-1", privacyVersion: "2026-draft-1", needsProfessionalReview: true });

  // plans (all inactive except free)
  await bulk(db, "plans", ["id", "key", "nameAr", "nameEn", "price", "currency", "interval", "isActive"], [
    ["free", "المجاني", "Free"],
    ["pro_individual", "Pro للأفراد", "Pro (individuals)"],
    ["company_standard", "شركات - أساسي", "Business - Standard"],
    ["company_enterprise", "شركات - مؤسسي", "Business - Enterprise"],
  ].map(([k, ar, en]) => [newId(), k, ar, en, "0", "AED", "monthly", k === "free"]));

  await seedCms(db);
  await applyBrandRename(db);
  await seedCatalog(db);
  console.log("[seed] base data ready");
}

/**
 * The platform's name changed from labbio to LabiBid (لبيبد). Updates only site content that shows the name:
 * the brand setting, CMS pages, FAQ and flag descriptions. Idempotent (only rows that still hold the old name).
 * User data, emails, sign-in ids and past notifications/messages are left exactly as they were.
 */
export async function applyBrandRename(db: Db) {
  await db.execute(sql`UPDATE system_settings SET \`value\` = JSON_SET(\`value\`, '$.brandName', 'LabiBid', '$.arabicMarketingName', 'لبيبد') WHERE \`key\` = 'brand' AND JSON_UNQUOTE(JSON_EXTRACT(\`value\`, '$.brandName')) = 'labbio'`);
  const targets: Array<[string, string[], string[]]> = [
    ["cms_pages", ["titleAr", "bodyAr"], ["titleEn", "bodyEn"]],
    ["faq_entries", ["questionAr", "answerAr"], ["questionEn", "answerEn"]],
    ["feature_flags", ["descriptionAr"], ["descriptionEn"]],
  ];
  for (const [table, arCols, enCols] of targets) {
    for (const [cols, to] of [[arCols, "لبيبد"], [enCols, "LabiBid"]] as const) {
      for (const col of cols) {
        const c = sql.raw(`\`${col}\``);
        await db.execute(sql`UPDATE ${sql.raw(`\`${table}\``)} SET ${c} = REPLACE(REPLACE(REPLACE(${c}, 'لابيو', 'لبيبد'), 'labbio', ${to}), 'Labbio', ${to}) WHERE ${c} LIKE '%labbio%' OR ${c} LIKE '%لابيو%'`);
      }
    }
  }
}

export async function seedCms(db: Db) {
  const pages = CMS_PAGES;
  const ex = (await db.select({ id: s.cmsPages.id, slug: s.cmsPages.slug }).from(s.cmsPages)) as Array<{ id: string; slug: string }>;
  const exMap = new Map(ex.map((p) => [p.slug, p.id]));
  await bulk(db, "cms_pages", ["id", "slug", "kind", "titleAr", "titleEn", "bodyAr", "bodyEn", "isPublished", "needsLegalReview", "sortOrder"],
    pages.map((p) => [exMap.get(p.slug) ?? newId(), p.slug, p.kind, p.titleAr, p.titleEn, p.bodyAr, p.bodyEn, true, p.needsLegalReview, p.sortOrder]),
    [], 30);
  // pages seeded by an older version: replace only the outdated sentences, keep everything else as it is
  for (const [from, to] of CMS_TEXT_FIXES) {
    for (const col of ["bodyAr", "bodyEn"] as const) {
      // only where the new text is not there yet, so a fix whose result still contains its old text applies once
      await db.execute(sql`UPDATE cms_pages SET ${sql.raw(`\`${col}\``)} = REPLACE(${sql.raw(`\`${col}\``)}, ${from}, ${to}) WHERE INSTR(${sql.raw(`\`${col}\``)}, ${from}) > 0 AND INSTR(${sql.raw(`\`${col}\``)}, ${to}) = 0`);
    }
  }
  // substantive terms revisions: once, only on the untouched old text, and everyone accepts the new version
  for (const rv of CMS_TERMS_REVISIONS) {
    await db.execute(sql`UPDATE cms_pages SET bodyAr = REPLACE(bodyAr, ${rv.fromAr}, ${rv.toAr}), bodyEn = REPLACE(bodyEn, ${rv.fromEn}, ${rv.toEn}), acceptVersion = acceptVersion + 1 WHERE slug = ${rv.slug} AND INSTR(bodyAr, ${rv.fromAr}) > 0 AND INSTR(bodyEn, ${rv.fromEn}) > 0`);
  }

  const faqs = (await db.select({ id: s.faqEntries.id }).from(s.faqEntries)) as Array<{ id: string }>;
  if (!faqs.length) {
    const items = [
      { qa: "هل استخدام لبيبد مجاني؟", qe: "Is LabiBid free to use?", aa: "نعم، نشر الطلبات وتقديم العروض مجاني عند الإطلاق للأفراد والشركات والمزودين. لا توجد عمولة إجبارية أو اشتراك مدفوع أو رسوم مخفية.", ae: "Yes — posting requests and submitting offers is free at launch for individuals, companies and providers. No mandatory commission, paid subscription or hidden fees." },
      { qa: "هل يجب عليّ اختيار الأرخص؟", qe: "Must I pick the cheapest offer?", aa: "لا. تقارن السعر والجودة والمدة والضمان والتقييم، وتختار الأنسب لك.", ae: "No. Compare price, quality, timeline, warranty and rating, and choose what fits you." },
      { qa: "كيف تحمون خصوصيتي؟", qe: "How do you protect my privacy?", aa: "قبل الترسية تظهر عروض المزودين بأسماء مستعارة (مقدم خدمة A، B...) دون أسماء أو وسائل اتصال. بياناتك وعنوانك الدقيق لا تُكشف للمزودين.", ae: "Before award, provider offers appear under per-request aliases (Provider A, B...) with no names or contacts. Your contact data and exact address are not shared with providers." },
      { qa: "ماذا يحدث إذا لم يتفق الطرفان؟", qe: "What if the parties do not agree?", aa: "يمكنك فتح نزاع من المشروع مع الأدلة، ويراجع الدعم الحالة وفق العقد. لا يعدّل الدعم مستندات مالية دون سجل.", ae: "Open a dispute from the project with evidence; support reviews the case against the contract and never edits financial documents without a log." },
      { qa: "هل يمكن الدفع داخل المنصة؟", qe: "Can I pay inside the platform?", aa: "عند الإطلاق يتم الدفع بالتحويل البنكي أو الدفع المباشر الموثق، وتُسجَّل الدفعات في سجل الفواتير. الدفع الإلكتروني والضمان المالي معطلان حتى يتم ربط مزود مرخص.", ae: "At launch, payments are bank transfers or documented direct payments recorded against invoices. Online payment and escrow are disabled until a licensed provider is connected." },
      { qa: "كيف يصبح المزود موثقاً؟", qe: "How does a provider become verified?", aa: "يرفع الوثائق الخاصة (الرخصة، الهوية، التأمين عند اللزوم) فيظهر في حالة «قيد المراجعة»، ثم يتحقق فريقنا. الوثائق لا تظهر للعموم، ولا تُشترى الشارة.", ae: "Upload private documents (license, ID, insurance if needed); the status becomes pending review and our team verifies them. Documents are never public and the badge cannot be bought." },
    ];
    await bulk(db, "faq_entries", ["id", "questionAr", "questionEn", "answerAr", "answerEn", "sortOrder"], items.map((f, i) => [newId(), f.qa, f.qe, f.aa, f.ae, i]));
  }
}

export async function seedCatalog(db: Db) {
  const tree = JSON.parse(fs.readFileSync(catalogFile(), "utf8")) as Array<Record<string, any>>;
  const existing = (await db.select({ id: s.categories.id, path: s.categories.path }).from(s.categories)) as Array<{ id: string; path: string }>;
  const byPath = new Map(existing.map((c) => [c.path, c.id]));
  const rows: unknown[][] = [];
  const walk = (node: any, parentId: string | null) => {
    const id = byPath.get(node.path) ?? newId();
    byPath.set(node.path, id);
    rows.push([
      id, parentId, node.level, node.path, node.slug, node.nameAr, node.nameEn,
      node.descriptionAr ?? null, node.descriptionEn ?? null,
      node.level === 1 ? node.icon : null,
      Number(node.path.split(".").pop() ?? 0),
      true,
      Boolean(node.requiresLicense),
      Boolean(node.isRegulated),
      node.level === 1 && node.isRegulated ? "Regulated category — contracting disabled until market/licensing review" : null,
    ]);
    for (const sub of node.subs ?? []) walk(sub, id);
    for (const svc of node.services ?? []) walk(svc, id);
  };
  for (const top of tree) walk(top, null);
  await bulk(db, "categories", ["id", "parentId", "level", "path", "slug", "nameAr", "nameEn", "descriptionAr", "descriptionEn", "icon", "sortOrder", "isActive", "requiresLicense", "isRegulated", "regulatedReason"], rows,
    [], 60);
  console.log(`[seed] catalog: ${rows.length} categories/subcategories/services`);
  // reviewed duplicates become links to one canonical service (idempotent, nothing deleted)
  const links = await applyCatalogLinks(db as never);
  if (links.linked || links.renamed) console.log(`[seed] catalog links: ${links.linked} linked, ${links.renamed} renamed`);

  // custom fields for representative services + generic supply fields (single read, bulk write)
  const catIds = (await db.select({ id: s.categories.id, path: s.categories.path }).from(s.categories)) as Array<{ id: string; path: string }>;
  const fieldRows: unknown[][] = [];
  const add = (catId: string | undefined, fields: Array<[string, string, string, string, boolean, any?, any?]>) => {
    if (!catId) return;
    fields.forEach(([key, type, ar, en, required, options, validation], i) => fieldRows.push([newId(), catId, key, type, ar, en, required, options ?? null, validation ?? null, null, i + 1, true]));
  };
  const scaffold = catIds.find((c) => c.path === "01.03.01");
  add(scaffold?.id, [
    ["scaffold_type", "select", "نوع السقالة", "Scaffold type", true, [{ ar: "معدنية", en: "Steel" }, { ar: "خشبية", en: "Timber" }, { ar: "ألمنيوم", en: "Aluminium" }]],
    ["area_size", "unit", "المساحة / الحجم", "Area / size", true],
    ["height", "number", "الارتفاع (م)", "Height (m)", false, null, { min: 0, max: 500 }],
    ["rental_duration", "unit", "مدة الإيجار", "Rental duration", true],
    ["include_installation", "boolean", "يشمل التركيب والفك", "Includes installation and dismantling", false],
    ["include_transport", "boolean", "يشمل النقل", "Includes transport", false],
    ["site_drawings", "file", "مخططات الموقع", "Site drawings", false],
    ["site_location", "location", "الموقع", "Location", true],
  ]);
  const ac = catIds.find((c) => c.path === "03.03.01");
  add(ac?.id, [
    ["ac_units", "number", "عدد الأجهزة", "Number of units", true, null, { min: 1, max: 1000, integer: true }],
    ["ac_type", "select", "النوع", "Type", true, [{ ar: "سبليت", en: "Split" }, { ar: "شباك", en: "Window" }, { ar: "مركزي", en: "Central" }, { ar: "VRF", en: "VRF" }, { ar: "مبرد", en: "Chiller" }]],
    ["capacity", "select", "القدرة", "Capacity", false, [{ ar: "1 طن", en: "1 ton" }, { ar: "1.5 طن", en: "1.5 tons" }, { ar: "2 طن", en: "2 tons" }, { ar: "3 طن", en: "3 tons" }, { ar: "أخرى", en: "Other" }]],
    ["visit_required", "boolean", "زيارة مطلوبة", "Site visit required", false],
    ["location", "location", "الموقع", "Location", true],
  ]);
  for (const c of catIds.filter((c) => c.path.startsWith("15.") && c.path.split(".").length === 3)) {
    add(c.id, [
      ["quantity", "number", "الكمية", "Quantity", true, null, { min: 1 }],
      ["specification", "text", "المواصفة", "Specification", true],
      ["unit", "text", "وحدة القياس", "Unit of measure", false],
      ["brand", "text", "العلامة التجارية", "Brand", false],
      ["delivery_date", "date", "تاريخ التسليم", "Delivery date", false],
    ]);
  }
  const have = (await db.select({ categoryId: s.categoryFields.categoryId, key: s.categoryFields.key }).from(s.categoryFields)) as Array<{ categoryId: string; key: string }>;
  const haveSet = new Set(have.map((h) => `${h.categoryId}:${h.key}`));
  const toInsert = fieldRows.filter((r) => !haveSet.has(`${r[1]}:${r[2]}`));
  await bulk(db, "category_fields", ["id", "categoryId", "key", "type", "labelAr", "labelEn", "required", "options", "validation", "conditional", "sortOrder", "isActive"], toInsert, [], 60);
  console.log("[seed] category fields ready");
}

export async function seedTest(db: Db) {
  // test accounts only for the isolated test database (openId prefix seed-test-)
  const mk = async (openId: string, name: string, role: "user" | "admin") => {
    await db.execute(sql`INSERT INTO users (openId, name, role, status) VALUES (${openId}, ${name}, ${role}, 'active') ON DUPLICATE KEY UPDATE name=VALUES(name)`);
    const [r] = (await db.execute(sql`SELECT id FROM users WHERE openId=${openId}`)) as unknown as [Array<{ id: number }>];
    return r[0].id;
  };
  await mk("seed-test-admin", "Test Super Admin", "admin");
  await mk("seed-test-support", "Test Support", "user");
  console.log("[seed] test accounts ready");
}

async function main() {
  const db = await getDb();
  if (!db) throw new Error("DATABASE_URL missing");
  await seedBase(db);
  if (process.argv.includes("--test")) {
    if (process.env.APP_ENV !== "test" && !process.env.ALLOW_TEST_SEED) throw new Error("Refusing --test seed outside APP_ENV=test (set ALLOW_TEST_SEED=1 only for the isolated test database)");
    await seedTest(db);
  }
  if (process.argv.includes("--demo")) {
    if (process.env.NODE_ENV === "production" && !process.env.ALLOW_DEMO_SEED) throw new Error("Refusing --demo seed in production");
    const { seedDemo } = await import("./seedDemo");
    await seedDemo();
  }
  process.exit(0);
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith("seed.ts")) main().catch((e) => { console.error(e); process.exit(1); });
