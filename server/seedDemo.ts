/**
 * Demo seed (opt-in: `pnpm tsx server/seed.ts --demo`). Runs ONLY with APP_ENV != production.
 * Every action goes through the real tRPC procedures (callers) so the demo data obeys the same
 * validation, permissions and state machines as user actions. All people/companies are fictional.
 */
import { and, eq, inArray, isNull, or, sql } from "drizzle-orm";
import * as s from "../drizzle/schema";
import { db, newId } from "./services/core";
import { appRouter } from "./routers";
import { sweepDeadlines } from "./services/workers";
import { invalidateMatchCache } from "./services/requests";
import type { User } from "../drizzle/schema";
import { seedDemoApprovals, seedDemoMarketplace, seedDemoValidityDocsTemplates, seedDemoWarrantyProof } from "./seedDemoMarket";

const DAY = 86400_000;
const log = (...a: unknown[]) => console.log("[seed:demo]", ...a);

import { categoryIdsBySlug } from "./services/taxonomy";

async function findCat(slugs: string[]) {
  // slugs of the first catalog resolve to the category of the detailed taxonomy they were carried into
  const m = await categoryIdsBySlug(db(), slugs);
  for (const sl of slugs) if (!m.get(sl)) throw new Error(`demo seed: missing category ${sl}`);
  return m;
}

async function upsertUser(name: string, email: string): Promise<User> {
  const d = db();
  const openId = `demo:${email}`;
  const ex = await d.select().from(s.users).where(eq(s.users.openId, openId)).limit(1);
  if (ex[0]) return ex[0];
  await d.insert(s.users).values({ openId, name, email, loginMethod: "demo", role: "user", status: "active" });
  const u = await d.select().from(s.users).where(eq(s.users.openId, openId)).limit(1);
  return u[0];
}

const caller = (user: User) => appRouter.createCaller({ user, req: { headers: {} } as never, res: {} as never });

/**
 * Specialty details for demo providers (main activity, offer types, keywords, capacity) so smart matching
 * has something to show. Runs on every demo seed but only fills rows that still have no attributes,
 * so changes made in the demo UI are never overwritten.
 */
async function seedSpecialtyDetails() {
  const d = db();
  const details: Record<string, { offerTypes: string[]; keywords: string[]; capacityQty?: string; capacityUnit?: string }> = {
    "owner.safescaff@demo.labbio.test": { offerTypes: ["rental", "service"], keywords: ["كويك لوك", "كب لوك", "quick-lock", "cup-lock"], capacityQty: "8000", capacityUnit: "m3" },
    "owner.gulfcool@demo.labbio.test": { offerTypes: ["service"], keywords: ["سبليت", "split", "VRF", "تنظيف مكيفات"] },
    "owner.coolline@demo.labbio.test": { offerTypes: ["service"], keywords: ["سبليت", "split", "صيانة دورية"] },
    "owner.brightnest@demo.labbio.test": { offerTypes: ["service"], keywords: ["تنظيف مكاتب", "office cleaning", "تعقيم"] },
    "owner.falconit@demo.labbio.test": { offerTypes: ["service"], keywords: ["شبكات", "network", "helpdesk"] },
    "owner.aquashield@demo.labbio.test": { offerTypes: ["service"], keywords: ["عزل أسطح", "membrane", "bitumen"] },
  };
  let n = 0;
  for (const [email, v] of Object.entries(details)) {
    const res = await d.execute(sql`UPDATE provider_categories pc JOIN provider_profiles p ON p.id = pc.providerProfileId JOIN users u ON u.id = p.userId
      SET pc.isPrimary = true, pc.offerTypes = ${JSON.stringify(v.offerTypes)}, pc.keywords = ${JSON.stringify(v.keywords)}, pc.capacityQty = ${v.capacityQty ?? null}, pc.capacityUnit = ${v.capacityUnit ?? null}
      WHERE u.email = ${email} AND pc.offerTypes IS NULL`);
    n += Number((res as unknown as [{ affectedRows?: number }])[0]?.affectedRows ?? 0);
  }
  if (n) log(`specialty details filled for ${n} demo specialties`);
}

/**
 * Bilingual company identity for the demo companies (Arabic + English name, licence, responsible person).
 * Only fills companies that have no Arabic name yet, so edits made in the demo UI are kept.
 */
async function seedCompanyProfiles() {
  const d = db();
  const rows: Array<[string, Record<string, unknown>]> = [
    ["Reem Property Management LLC", { nameAr: "ريم لإدارة العقارات ذ.م.م", nameEn: "Reem Property Management LLC", licenseNo: "CN-1100231", licenseAuthority: "ADDED Abu Dhabi", licenseDays: 240, contactPersonName: "مريم الهاشمي", contactPersonTitle: "مديرة المرافق", city: "أبوظبي", addressLine: "جزيرة الريم، برج 3", aboutAr: "إدارة وتشغيل أبراج سكنية وتجارية في أبوظبي.", aboutEn: "Managing and operating residential and commercial towers in Abu Dhabi." }],
    ["Gulf Cool Air Conditioning LLC", { nameAr: "الخليج كول للتكييف ذ.م.م", nameEn: "Gulf Cool Air Conditioning LLC", licenseNo: "DED-778201", licenseAuthority: "DED Dubai", licenseDays: 300, contactPersonName: "Rashid Al Marri", city: "Dubai", aboutAr: "تركيب وصيانة أنظمة التكييف المركزية والسبليت.", aboutEn: "Installation and maintenance of central and split AC systems." }],
    ["Cool Line Technical Services", { nameAr: "كول لاين للخدمات الفنية", nameEn: "Cool Line Technical Services", licenseNo: "SEDD-55120", licenseAuthority: "SEDD Sharjah", licenseDays: 25, city: "Sharjah" }],
    ["Bright Nest Cleaning Services", { nameAr: "برايت نست لخدمات التنظيف", nameEn: "Bright Nest Cleaning Services", licenseNo: "DED-660914", licenseAuthority: "DED Dubai", licenseDays: 180, city: "Dubai" }],
    ["Falcon IT Solutions", { nameAr: "فالكون لحلول تقنية المعلومات", nameEn: "Falcon IT Solutions", licenseNo: "DED-901277", licenseAuthority: "DED Dubai", licenseDays: 400, city: "Dubai" }],
    ["SafeScaff Rentals", { nameAr: "سيف سكاف لتأجير السقالات", nameEn: "SafeScaff Rentals", licenseNo: "ADDED-331870", licenseAuthority: "ADDED Abu Dhabi", licenseDays: 200, city: "Abu Dhabi" }],
    ["AquaShield Waterproofing", { nameAr: "أكوا شيلد للعزل المائي", nameEn: "AquaShield Waterproofing", licenseNo: "AJ-44018", licenseAuthority: "Ajman DED", licenseDays: 150, city: "Ajman" }],
    ["مؤسسة الخليج للتبريد التجارية", { nameAr: "مؤسسة الخليج للتبريد التجارية", nameEn: "Gulf Refrigeration Trading Est.", licenseNo: "DED-512006", licenseAuthority: "DED Dubai", licenseDays: 330, contactPersonName: "Omar Haddad", city: "Dubai", aboutAr: "توريد قطع ومكيفات وغاز تبريد بالجملة والتجزئة.", aboutEn: "Wholesale and retail supply of AC units, parts and refrigerant." }],
  ];
  let n = 0;
  for (const [name, v] of rows) {
    const { licenseDays, ...rest } = v as { licenseDays: number } & Record<string, unknown>;
    const res = await d.update(s.organizations).set({ ...(rest as object), licenseExpiresAt: new Date(Date.now() + licenseDays * 86_400_000) }).where(and(or(eq(s.organizations.name, name), eq(s.organizations.nameEn, name)), or(isNull(s.organizations.nameAr), sql`${s.organizations.nameAr} LIKE ${"%(تجريبي)"}`)));
    n += Number((res as unknown as [{ affectedRows?: number }])[0]?.affectedRows ?? 0);
  }
  if (n) log(`bilingual company profiles filled for ${n} demo companies`);
}

/**
 * Offers showcase (demo only, idempotent): one villa AC request with five different offers so the buyer's
 * offers page, filters and side-by-side comparison show real differences — a complete mid-price offer, a
 * cheap partial one, a fast premium one, one with an alternative brand and a revised one. Fictional data.
 */
async function seedOffersShowcase() {
  const d = db();
  const KEY = "demo_offers_showcase";
  if ((await d.select().from(s.systemSettings).where(eq(s.systemSettings.key, KEY)).limit(1))[0]) return;
  const cat = await findCat(["air-conditioning-installation"]).catch(() => null);
  const catId = cat?.get("air-conditioning-installation");
  if (!catId) { log("offers showcase skipped: category missing"); return; }
  const maryam = await upsertUser("مريم الحمادي", "maryam.buyer@demo.labbio.test");
  const provs = [
    ["Frost Line AC Contracting", "owner.frostline@demo.labbio.test", "CN-DEMO-0101", 9],
    ["Desert Breeze Cooling", "owner.desertbreeze@demo.labbio.test", "CN-DEMO-0102", 4],
    ["Arctic Pro Technical Services", "owner.arcticpro@demo.labbio.test", "CN-DEMO-0103", 12],
    ["Oasis Air Systems", "owner.oasisair@demo.labbio.test", "CN-DEMO-0104", 6],
    ["Coastal HVAC Solutions", "owner.coastalhvac@demo.labbio.test", "CN-DEMO-0105", 8],
  ] as const;
  const users: User[] = [];
  for (const [name, email, license, years] of provs) {
    const u = await upsertUser(`${name} Owner`, email);
    await caller(u).provider.saveProfile({ displayName: name, legalName: `${name} LLC`, businessType: "independent", licenseNo: license, licenseAuthority: "Abu Dhabi Department of Economic Development", experienceYears: years, bio: "Demo provider account (fictional).", headline: "AC supply and installation", categoryIds: [catId], emirateCodes: ["AUH", "DXB"] } as never).catch((e) => log("showcase provider skip", name, (e as Error).message));
    await d.update(s.providerProfiles).set({ verificationStatus: "verified", verificationExpiresAt: new Date(Date.now() + 365 * DAY) }).where(eq(s.providerProfiles.userId, u.id));
    users.push(u);
  }
  invalidateMatchCache();
  const soon = (days: number) => new Date(Date.now() + days * DAY);
  const TITLE = "توريد وتركيب 6 مكيفات سبليت لفيلا في مدينة خليفة";
  // a previous partial run may have created the request already: reuse it instead of a duplicate
  const existing = (await d.select({ id: s.serviceRequests.id }).from(s.serviceRequests).where(and(eq(s.serviceRequests.buyerUserId, maryam.id), eq(s.serviceRequests.title, TITLE))).limit(1))[0];
  const req = existing ?? await caller(maryam).request.publish({
    emirateCode: "AUH", city: "Abu Dhabi", area: "Khalifa City", executionMode: "onsite", currency: "AED", budget: "42000", budgetVisible: false,
    title: TITLE,
    description: "فيلا من طابقين: توريد وتركيب 6 وحدات سبليت 2 طن إنفرتر مع التمديدات النحاسية والعزل، وتشغيل تجريبي، وصيانة دورية لمدة سنة بعد التركيب.",
    categoryId: catId, requestType: "service", competitionMode: "rfq", quotesDeadline: soon(6), startDate: soon(14), warrantyMonths: 24, paymentTerms: "30% مقدم، 70% بعد الاستلام",
    privateAddress: { line1: "Villa 7, Khalifa City A", notes: "Gate code on request" },
    evaluationCriteria: [{ key: "price", weight: 40 }, { key: "timeline", weight: 15 }, { key: "warranty", weight: 20 }, { key: "rating", weight: 15 }, { key: "verification", weight: 10 }],
    items: [
      { description: "مكيف سبليت 2 طن إنفرتر — توريد وتركيب", quantity: "6", unit: "unit", alternativesAllowed: true, isMandatory: true, sortOrder: 0 },
      { description: "تمديدات نحاسية وعزل حتى 5 م لكل وحدة", quantity: "6", unit: "unit", alternativesAllowed: false, isMandatory: true, sortOrder: 1 },
      { description: "صيانة دورية لمدة سنة بعد التركيب (4 زيارات)", quantity: "1", unit: "lot", alternativesAllowed: false, isMandatory: true, sortOrder: 2 },
    ],
    fieldValues: [], invitedUserIds: [], attachmentIds: [],
  } as never).catch((e) => { log("showcase request skip", (e as Error).message); return null; });
  if (!req?.id) return;
  const items = await d.select().from(s.requestItems).where(eq(s.requestItems.requestId, req.id)).orderBy(s.requestItems.itemNo);
  const [unit, pipe, amc] = items;
  const L = (it: typeof unit, unitPrice: string, extra: Record<string, unknown> = {}) => ({ requestItemId: it.id, description: it.description, quantity: it.quantity, unit: it.unit ?? undefined, unitPrice, ...extra });
  const offers: Array<[User, Record<string, unknown>]> = [
    // complete, balanced
    [users[0], { pricingModel: "unit_price", items: [L(unit, "4650"), L(pipe, "600"), L(amc, "2400")], timelineDays: 7, warrantyMonths: 24, validUntil: soon(30), paymentTerms: "30% مقدم، 70% بعد الاستلام", inclusions: "التوريد والتركيب والتمديدات والتشغيل التجريبي وإزالة المخلفات", exclusions: "أعمال الكهرباء خارج نقاط التوصيل الحالية" }],
    // cheapest but partial: no maintenance line, short warranty
    [users[1], { pricingModel: "unit_price", items: [L(unit, "4200"), L(pipe, "450")], timelineDays: 10, warrantyMonths: 12, validUntil: soon(15), paymentTerms: "50% مقدم، 50% بعد التركيب", inclusions: "التوريد والتركيب والتمديدات", exclusions: "الصيانة الدورية غير مشمولة\nالسقالات إن لزمت" }],
    // fastest, premium, long warranty
    [users[2], { pricingModel: "unit_price", items: [L(unit, "5300"), L(pipe, "700"), L(amc, "1800")], timelineDays: 3, warrantyMonths: 36, validUntil: soon(25), paymentTerms: "20% مقدم، 80% بعد الاستلام", inclusions: "فريقان للتركيب لإنهاء العمل في 3 أيام، ضمان 3 سنوات على الضاغط", exclusions: "—" }],
    // alternative brand on the main item + listed alternative
    [users[3], { pricingModel: "unit_price", items: [L(unit, "4400", { isAlternative: true, description: "بديل: مكيف سبليت 2 طن (علامة بديلة) — توريد وتركيب" }), L(pipe, "520"), L(amc, "2000")], timelineDays: 8, warrantyMonths: 24, validUntil: soon(20), paymentTerms: "40% مقدم، 60% بعد الاستلام", alternatives: "نقترح علامة بديلة بنفس السعة وكفاءة الطاقة مع توفير في السعر.", inclusions: "التوريد والتركيب والتمديدات والصيانة السنوية" }],
    // complete, later revised (lower price)
    [users[4], { pricingModel: "unit_price", items: [L(unit, "4900"), L(pipe, "580"), L(amc, "2200")], timelineDays: 6, warrantyMonths: 18, validUntil: soon(10), paymentTerms: "30% مقدم، 70% بعد الاستلام", inclusions: "التوريد والتركيب والتمديدات والصيانة السنوية" }],
  ];
  let i = 0, submitted = 0;
  for (const [u, body] of offers) {
    const c = caller(u);
    const have = (await d.select({ id: s.quotations.id, status: s.quotations.status, version: s.quotations.version }).from(s.quotations).where(and(eq(s.quotations.requestId, req.id), eq(s.quotations.providerUserId, u.id))))[0];
    let ok = Boolean(have && have.status !== "draft");
    if (!ok) {
      const draft = await c.quote.saveDraft({ requestId: req.id, ...body } as never).catch((e) => { log("showcase quote skip", (e as Error).message); return null; });
      if (draft) ok = await c.quote.submit({ quotationId: draft.id, confirmAccuracy: true }).then(() => true).catch((e) => { log("showcase submit skip", (e as Error).message); return false; });
    }
    if (ok) submitted++;
    if (ok && i === 4 && (!have || have.version < 2)) {
      // the provider revises its offer through the revision path: same lines, a better price on the units
      await c.quote.submitRevision({ requestId: req.id, ...body, items: [L(unit, "4700"), L(pipe, "580"), L(amc, "2200")], confirmAccuracy: true } as never).catch((e) => log("showcase revise skip", (e as Error).message));
    }
    i++;
  }
  if (submitted < offers.length) { log(`offers showcase incomplete (${submitted}/${offers.length}); will retry on the next run`); return; }
  await d.execute(sql`INSERT INTO system_settings (\`key\`, value) VALUES (${KEY}, ${JSON.stringify({ at: new Date().toISOString(), requestId: req.id })}) ON DUPLICATE KEY UPDATE \`key\`=\`key\``);
  log("offers showcase: request with five offers created");
}

/**
 * Once per demo database: the demo accounts open in Arabic (one provider was seeded in English).
 * A marker keeps it to one run, so a language someone picks later on the demo is left alone.
 */
async function demoArabicOnce() {
  const d = db();
  const KEY = "demo_locale_ar";
  if ((await d.select().from(s.systemSettings).where(eq(s.systemSettings.key, KEY)).limit(1))[0]) return;
  await d.execute(sql`UPDATE user_settings us JOIN users u ON u.id = us.userId SET us.locale = 'ar' WHERE us.locale = 'en' AND u.email LIKE '%@demo.labbio.test'`);
  await d.insert(s.systemSettings).values({ key: KEY, value: true });
  log("demo accounts set to Arabic");
}

/** The demo buyers of a fresh demo database (buyer1..buyer4, and buyer.only): personal buyer account ready, Arabic, nothing else. */
export async function seedFreshBuyers() {
  const d = db();
  // buyer.only stays a personal buyer only (no company, provider or merchant), for testing that path
  const people = [...[1, 2, 3, 4].map((i) => ({ name: `مشتري ${i}`, email: `buyer${i}@demo.labbio.test` })), { name: "مشتري فقط", email: "buyer.only@demo.labbio.test" }];
  for (const { name, email } of people) {
    const u = await upsertUser(name, email);
    await d.execute(sql`INSERT INTO user_settings (userId, locale) VALUES (${u.id}, 'ar') ON DUPLICATE KEY UPDATE userId=userId`);
    const prof = await d.select({ id: s.buyerProfiles.userId }).from(s.buyerProfiles).where(eq(s.buyerProfiles.userId, u.id)).limit(1);
    if (!prof[0]) await caller(u).buyer.completeOnboarding({ fullName: name, emirateCode: "DXB" } as never);
  }
  log("fresh demo: admin + buyer1..buyer4 and buyer.only@demo.labbio.test");
}

export async function seedDemo() {
  if (process.env.APP_ENV === "production" || process.env.NODE_ENV === "production") throw new Error("Refusing to seed demo data in production");
  const d = db();
  // staff console demo account (super_admin in this dev database only; never created by the prod seed)
  const staffUser2 = await upsertUser("Layla (LabiBid staff)", "admin.staff@demo.labbio.test");
  const hasStaff = await d.select().from(s.userRoles).where(eq(s.userRoles.userId, staffUser2.id));
  if (!hasStaff.some((r) => r.role === "super_admin")) await d.insert(s.userRoles).values({ id: newId(), userId: staffUser2.id, role: "super_admin", orgId: null, status: "active" });
  await d.execute(sql`UPDATE users SET role='admin' WHERE id=${staffUser2.id}`);
  // demo staff account created before the rebrand still carries the old name: rename only that exact old value
  if (staffUser2.name === "Layla (labbio staff)") await d.update(s.users).set({ name: "Layla (LabiBid staff)" }).where(eq(s.users.id, staffUser2.id)); // brand-test: old value being replaced
  // After scripts/demo-reset-accounts.mjs the demo starts clean: only the admin and four empty buyer accounts.
  // The person testing creates companies, providers and merchants inside them; the sample dataset is not re-added.
  if ((await d.select().from(s.systemSettings).where(eq(s.systemSettings.key, "demo_accounts_fresh")).limit(1))[0]) {
    await seedFreshBuyers();
    // ready-made providers, a merchant and requests at every stage, in their own demo accounts (once per database)
    await seedDemoMarketplace().catch((e) => log("demo marketplace incomplete (retried on the next start):", (e as Error).message));
    await seedDemoApprovals().catch((e) => log("demo approvals incomplete (retried on the next start):", (e as Error).message));
    await seedDemoValidityDocsTemplates().catch((e) => log("demo validity/docs/templates incomplete (retried on the next start):", (e as Error).message));
    await seedDemoWarrantyProof().catch((e) => log("demo warranty/proof incomplete (retried on the next start):", (e as Error).message));
    return;
  }
  const done =await d.select().from(s.systemSettings).where(eq(s.systemSettings.key, "demo_seeded")).limit(1);
  if (done[0]) {
    log("already seeded — skipping");
    await demoArabicOnce();
    await seedSpecialtyDetails();
    await seedCompanyProfiles();
    await seedOffersShowcase();
    return;
  }
  const cat = await findCat(["hvac-maintenance-cleaning", "office-commercial-cleaning", "it-support-and-hardware-maintenance", "scaffolding-rental", "waterproofing"]).catch(async () => findCat(["hvac-maintenance-cleaning", "office-commercial-cleaning", "it-support-and-hardware-maintenance", "scaffolding-rental", "roof-bathroom-waterproofing"]));

  // ---------------------------------------------------------------- users
  const maryam = await upsertUser("مريم الحمادي", "maryam.buyer@demo.labbio.test");
  const khalid = await upsertUser("Khalid Al Hosani", "khalid.approver@demo.labbio.test");
  const sara = await upsertUser("Sara Ahmed", "sara.finance@demo.labbio.test");
  const ahmed = await upsertUser("Ahmed Al Mansoori", "ahmed.school@demo.labbio.test");
  const provUsers = {
    ac: await upsertUser("Gulf Cool AC Owner", "owner.gulfcool@demo.labbio.test"),
    clean: await upsertUser("Bright Nest Owner", "owner.brightnest@demo.labbio.test"),
    it: await upsertUser("Falcon IT Owner", "owner.falconit@demo.labbio.test"),
    scaff: await upsertUser("SafeScaff Owner", "owner.safescaff@demo.labbio.test"),
    ac2: await upsertUser("Cool Line Owner", "owner.coolline@demo.labbio.test"),
    water: await upsertUser("AquaShield Owner", "owner.aquashield@demo.labbio.test"),
  };
  await d.execute(sql`INSERT INTO user_settings (userId, locale) VALUES (${maryam.id}, 'ar') ON DUPLICATE KEY UPDATE userId=userId`);
  await d.execute(sql`INSERT INTO user_settings (userId, locale) VALUES (${provUsers.ac.id}, 'ar') ON DUPLICATE KEY UPDATE userId=userId`);

  // buyer onboarding (company workspace for maryam)
  for (const u of [maryam, ahmed]) {
    await caller(u).buyer.completeOnboarding({ fullName: u.name ?? "", phone: "+971500000001", defaultEmirate: u === maryam ? "AUH" : "DXB" } as never).catch((e) => log("onboard buyer skip", u.email, (e as Error).message));
  }
  const orgEx = await d.select({ id: s.organizations.id }).from(s.organizations).where(eq(s.organizations.name, "Reem Property Management LLC")).limit(1);
  const org = orgEx[0] ?? (await caller(maryam).org.create({ name: "Reem Property Management LLC", nameAr: "ريم لإدارة العقارات", nameEn: "Reem Property Management LLC", licenseNo: "CN-1100231", licenseAuthority: "ADDED Abu Dhabi", licenseExpiresAt: new Date(Date.now() + 240 * DAY), type: "buyer_company", emirateCode: "AUH", email: "ops@reem-property.example.test" } as never));
  const orgId = org.id as string;
  for (const [u, role] of [[khalid, "approver"], [sara, "finance"]] as const) {
    const existing = await d.select({ id: s.organizationMembers.id }).from(s.organizationMembers).where(and(eq(s.organizationMembers.orgId, orgId), eq(s.organizationMembers.userId, u.id), eq(s.organizationMembers.status, "active"))).limit(1);
    if (!existing[0]) await d.insert(s.organizationMembers).values({ id: newId(), orgId, userId: u.id, orgRole: role, status: "active", acceptedAt: new Date() });
    await d.insert(s.userRoles).values({ id: newId(), userId: u.id, role: "company_employee", orgId, status: "active" }).catch(() => undefined);
  }
  await caller(maryam).org.saveBranch({ orgId, name: "Al Reem Tower — Facility Office", emirateCode: "AUH", city: "Abu Dhabi", address: "Al Reem Island" } as never).catch(() => undefined);
  await caller(maryam)
    .org.saveApprovalPolicy({ orgId, name: "Requests above AED 50,000 need approval", entityType: "service_request", minAmount: "50000", steps: [{ step: 1, orgRole: "approver", slaHours: 48 }], preventSelfApproval: true } as never)
    .catch((e) => log("approval policy skip", (e as Error).message));

  // ------------------------------------------------------------- providers
  const mkProv = async (user: User, displayName: string, legalName: string, type: "independent" | "company", cats: string[], emirates: string[], license: string) => {
    const c = caller(user);
    let orgId: string | undefined;
    if (type === "company") {
      // AUD-6: company first (the rule since accounts were split): the company holds the licence, the provider account is opened from it
      const company = { name: displayName, nameAr: `شركة ${displayName} (تجريبي)`, nameEn: displayName, licenseNo: license, licenseAuthority: "Abu Dhabi Department of Economic Development", licenseExpiresAt: new Date(Date.now() + 365 * DAY), countryCode: "AE", emirateCode: "AUH", email: user.email ?? undefined };
      const openProvider = async () => {
        const src = (await c.org.create({ ...company, type: "buyer_company" } as never)) as { id: string };
        return (await c.org.create({ type: "provider_company", countryCode: "AE", fromOrgId: src.id } as never)) as { id: string };
      };
      const exProv = await d.select({ id: s.organizations.id }).from(s.organizations).where(and(eq(s.organizations.name, displayName), eq(s.organizations.type, "provider_company"))).limit(1);
      orgId = exProv[0]?.id ?? ((await openProvider().catch((e) => { log("org skip", displayName, (e as Error).message); return null; }))?.id as string | undefined);
    }
    await c.provider.saveProfile({ displayName, legalName, businessType: type, licenseNo: license, licenseAuthority: "Abu Dhabi Department of Economic Development", experienceYears: 7, bio: "Demo provider account (fictional).", headline: "Demo provider", categoryIds: cats, emirateCodes: emirates, orgId } as never).catch((e) => log("provider skip", displayName, (e as Error).message));
    await d.update(s.providerProfiles).set({ verificationStatus: "verified", verificationExpiresAt: new Date(Date.now() + 365 * DAY) }).where(eq(s.providerProfiles.userId, user.id));
    // the provider account takes its verification from the company it was opened from (verification once): verify both
    if (orgId) {
      const src = (await d.select({ sourceOrgId: s.organizations.sourceOrgId }).from(s.organizations).where(eq(s.organizations.id, orgId)).limit(1))[0]?.sourceOrgId;
      await d.update(s.organizations).set({ verificationStatus: "verified" }).where(inArray(s.organizations.id, [orgId, ...(src ? [src] : [])]));
    }
  };
  await mkProv(provUsers.ac, "Gulf Cool Air Conditioning LLC", "Gulf Cool Air Conditioning LLC", "company", [cat.get("hvac-maintenance-cleaning")!], ["AUH", "DXB"], "CN-DEMO-0001");
  await mkProv(provUsers.ac2, "Cool Line Technical Services", "Cool Line Technical Services", "company", [cat.get("hvac-maintenance-cleaning")!], ["AUH", "SHJ"], "CN-DEMO-0002");
  await mkProv(provUsers.clean, "Bright Nest Cleaning Services", "Bright Nest Cleaning Services", "company", [cat.get("office-commercial-cleaning")!], ["AUH", "DXB"], "CN-DEMO-0003");
  await mkProv(provUsers.it, "Falcon IT Solutions", "Falcon IT Solutions", "company", [cat.get("it-support-and-hardware-maintenance")!], ["DXB", "AUH"], "CN-DEMO-0004");
  await mkProv(provUsers.scaff, "SafeScaff Rentals", "SafeScaff Rentals", "company", [cat.get("scaffolding-rental")!], ["AUH", "DXB", "AJM"], "CN-DEMO-0005");
  await mkProv(provUsers.water, "AquaShield Waterproofing", "AquaShield Waterproofing", "company", [cat.get("roof-bathroom-waterproofing")!], ["DXB", "AUH", "SHJ"], "CN-DEMO-0006");

  const m = caller(maryam);
  const soon = (days: number) => new Date(Date.now() + days * DAY);
  const base = { emirateCode: "AUH", city: "Abu Dhabi", executionMode: "onsite" as const, currency: "AED" };

  /* ---- 1. published RFQ (AC maintenance) with 3 offers ------------------ */
  const acReq = await m.request.publish({ ...base, title: "AC maintenance for 12 units — Al Reem Tower", description: "Quarterly preventive maintenance for 12 split AC units in an office tower, including filter cleaning, gas check and a written report.", categoryId: cat.get("hvac-maintenance-cleaning")!, requestType: "recurring", competitionMode: "rfq", quotesDeadline: soon(5), privateAddress: { line1: "Floor 14, Al Reem Tower", notes: "Site access via reception; 8am–4pm" }, items: [{ description: "Quarterly preventive maintenance per AC unit", quantity: "12", unit: "unit", sortOrder: 0 }], buyerOrgId: orgId } as never).catch((e) => { log("req1 skip", (e as Error).message); return null; });
  const quoteFor = async (u: User, requestId: string, price: string, timeline: number, extra: Record<string, unknown> = {}) => {
    const c = caller(u);
    const draft = await c.quote.saveDraft({ requestId, pricingModel: "unit_price", items: [{ description: "Quarterly preventive maintenance per AC unit", quantity: "12", unit: "unit", unitPrice: price }], timelineDays: timeline, warrantyMonths: 6, paymentTerms: "30 days from acceptance", validUntil: soon(20), ...extra } as never).catch((e) => { log("quote skip", u.email, (e as Error).message); return null; });
    if (!draft) return null;
    await c.quote.submit({ quotationId: draft.id, confirmAccuracy: true }).catch((e) => log("submit skip", (e as Error).message));
    return draft.id;
  };
  if (acReq?.id) {
    await quoteFor(provUsers.ac, acReq.id, "85", 3, { inclusions: "Labour, consumables and filters up to AED 50 per unit" });
    await quoteFor(provUsers.ac2, acReq.id, "72", 5, { inclusions: "Labour and filters" });
    await quoteFor(provUsers.it, acReq.id, "80", 4).catch(() => undefined);
  }

  /* ---- 2. sealed-bid cleaning (closed after deadline) ------------------- */
  const cleanReq = await m.request.publish({ ...base, emirateCode: "DXB", city: "Dubai", title: "Annual office cleaning — Dubai campus", description: "Daily office cleaning for a 40-desk campus: 5 days a week, supplies included, monthly performance report.", categoryId: cat.get("office-commercial-cleaning")!, requestType: "recurring", competitionMode: "sealed", quotesDeadline: soon(3), items: [{ description: "Monthly cleaning service (12 months)", quantity: "12", unit: "month", sortOrder: 0 }] } as never).catch((e) => { log("req2 skip", (e as Error).message); return null; });
  if (cleanReq?.id) {
    await quoteFor(provUsers.clean, cleanReq.id, "4800", 7);
    await quoteFor(provUsers.ac, cleanReq.id, "5300", 9);
    await d.update(s.serviceRequests).set({ quotesDeadline: new Date(Date.now() - 60_000) }).where(eq(s.serviceRequests.id, cleanReq.id));
    await sweepDeadlines();
  }

  /* ---- 3. reverse auction (IT support retainer) ------------------------- */
  const itReq = await m.request.publish({ ...base, title: "IT support retainer for 25 users", description: "Remote and on-site IT support for 25 users: ticketing, hardware support, monthly reporting. Auction: please bid your best price.", categoryId: cat.get("it-support-and-hardware-maintenance")!, requestType: "recurring", competitionMode: "auction", quotesDeadline: soon(1), items: [{ description: "Monthly IT support retainer", quantity: "12", unit: "month", sortOrder: 0 }], auction: { startAt: new Date(Date.now() - 3600_000), endAt: soon(1), decrementType: "amount", decrementValue: "250", maxBid: "12000", minBid: "6000", antiSnipeEnabled: true, antiSnipeWindowSec: 120, antiSnipeExtendSec: 120, maxExtensions: 3 } } as never).catch((e) => { log("req3 skip", (e as Error).message); return null; });
  if (itReq?.id) {
    await sweepDeadlines();
    let n = 0;
    for (const [u, amt] of [[provUsers.it, "11500"], [provUsers.ac2, "11000"], [provUsers.it, "10500"]] as const) {
      await caller(u).auction.bid({ requestId: itReq.id, amount: amt, idempotencyKey: `demo-bid-${itReq.id}-${n++}`, confirm: true }).catch((e) => log("bid skip", (e as Error).message));
    }
  }

  /* ---- 4. scaffolding rental with BOQ (partial award enabled) ---------- */
  const scaffReq = await m.request.publish({ ...base, title: "Scaffolding rental for façade works — 6 weeks", description: "Rental of modular scaffolding for façade maintenance: approx. 400 m², 6-week period, delivery and collection included. See BOQ.", categoryId: cat.get("scaffolding-rental")!, requestType: "rental", competitionMode: "rfq", quotesDeadline: soon(7), allowPartialAward: true, items: [{ description: "Scaffolding hire (per m²) — 6 weeks", quantity: "400", unit: "m²", rentalPeriodValue: 6, rentalPeriodUnit: "month", sortOrder: 0 }, { description: "Delivery, collection and erection", quantity: "1", unit: "lot", sortOrder: 1 }] } as never).catch((e) => { log("req4 skip", (e as Error).message); return null; });
  if (scaffReq?.id) {
    await caller(provUsers.scaff).quote.saveDraft({ requestId: scaffReq.id, pricingModel: "unit_rental", items: [{ description: "Scaffolding hire (per m²) — 6 weeks", quantity: "400", unit: "m²", unitPrice: "38" }, { description: "Delivery, collection and erection", quantity: "1", unit: "lot", unitPrice: "4500" }], timelineDays: 7, warrantyMonths: 0, validUntil: soon(20) } as never).then((q) => caller(provUsers.scaff).quote.submit({ quotationId: q.id, confirmAccuracy: true })).catch((e) => log("scaff quote skip", (e as Error).message));
  }

  /* ---- 5. awarded project: completed + reviewed ------------------------ */
  const wpReq = await caller(ahmed).request.publish({ emirateCode: "DXB", city: "Dubai", executionMode: "onsite", currency: "AED", title: "Roof waterproofing for school building", description: "Waterproofing of approx. 300 m² roof with inspection report and 5-year warranty.", categoryId: cat.get("roof-bathroom-waterproofing")!, requestType: "service", competitionMode: "rfq", quotesDeadline: soon(4), items: [{ description: "Roof waterproofing (per m²)", quantity: "300", unit: "m²", sortOrder: 0 }] } as never).catch((e) => { log("req5 skip", (e as Error).message); return null; });
  if (wpReq?.id) {
    // pick any verified provider that can quote on this category: temporarily register the cleaning provider is not eligible,
    // so use Gulf Cool (eligible in AUH/DU, any category? no) → skip if no eligible provider (keeps demo honest).
    const q = await quoteFor(provUsers.water, wpReq.id, "55", 10).catch(() => null);
    if (q) {
      const acc = await caller(ahmed).award.accept({ quotationId: q, confirm: true }).catch((e) => { log("award skip", (e as Error).message); return null; });
      if (acc && !acc.pendingApproval) {
        await caller(ahmed).contract.sign({ id: acc.contractId, confirmRead: true, typedName: "Ahmed Al Mansoori" });
        await caller(provUsers.water).contract.sign({ id: acc.contractId, confirmRead: true, typedName: "AquaShield Waterproofing" });
        await caller(provUsers.water).project.start({ id: acc.projectId });
        const ms = await d.select().from(s.milestones).where(eq(s.milestones.projectId, acc.projectId));
        for (const x of ms) await caller(provUsers.water).project.completeMilestone({ projectId: acc.projectId, milestoneId: x.id, notes: "Completed on site" });
        await caller(provUsers.water).project.submitDelivery({ projectId: acc.projectId, notes: "Work completed; inspection photos shared via site visit." });
        const rc = (await d.select().from(s.deliveryReceipts).where(eq(s.deliveryReceipts.projectId, acc.projectId)))[0];
        if (rc) await caller(ahmed).project.decideDelivery({ receiptId: rc.id, accept: true });
        await caller(ahmed).review.create({ projectId: acc.projectId, rating: 5, quality: 5, commitment: 5, price: 4, communication: 5, comment: "Fast, clean work and a clear written report." }).catch((e) => log("review skip", (e as Error).message));
        await caller(provUsers.water).review.reply({ reviewId: (await d.select().from(s.reviews).where(eq(s.reviews.projectId, acc.projectId)))[0]?.id ?? "_", text: "Thank you! It was a pleasure working with you." }).catch(() => undefined);
        await caller(provUsers.water).billing.createInvoice({ projectId: acc.projectId, type: "invoice", dueInDays: 14 }).catch((e) => log("invoice skip", (e as Error).message));
        log("completed project flow done");
      }
    } else log("req5: no eligible provider could quote (skipped award flow)");
  }

  // public demo ratings for providers (shown as anonymous reviews need projects; use real reviews only)
  const provCount = await d.execute(sql`SELECT COUNT(*) c FROM provider_profiles`);
  if (Number(((provCount as unknown as [Array<{ c: number }>])[0][0]?.c) ?? 0) < 3) throw new Error("Demo seed failed: providers were not created (see logs)");
  await seedSpecialtyDetails();
  await seedCompanyProfiles();
  await seedOffersShowcase();
  await d.execute(sql`INSERT INTO system_settings (\`key\`, value) VALUES ('demo_seeded', ${JSON.stringify({ at: new Date().toISOString() })}) ON DUPLICATE KEY UPDATE \`key\`=\`key\``);
  log("done. demo users: maryam.buyer@demo.labbio.test (buyer), owner.gulfcool@demo.labbio.test (provider)");
  log("To sign in as a demo user, use the developer session switcher on /dev/demo (only available when APP_ENV is not production).");
}
