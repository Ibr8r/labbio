import { deflateSync } from "node:zlib";
/**
 * Demo marketplace (demo databases only): ready-made providers, a merchant, and requests at every stage, so the person
 * testing the demo can try comparing offers, awarding, the contract, work in progress and a finished project with a review,
 * without creating everything by hand first.
 *
 * - Its own fictional accounts (…@demo.labbio.test); the accounts someone already uses on the demo are not touched.
 * - Everything goes through the real tRPC procedures, so it obeys the same rules as a person using the site
 *   (company first, verification by platform staff, eligibility to quote, contract before work …).
 * - Idempotent: every step looks for what it would create first, and a marker ends it once complete.
 */
import { and, eq } from "drizzle-orm";
import * as s from "../drizzle/schema";
import type { User } from "../drizzle/schema";
import { db } from "./services/core";
import { appRouter } from "./routers";
import { invalidateMatchCache } from "./services/requests";

const DAY = 86400_000;
const KEY = "demo_marketplace_v1";
const log = (...a: unknown[]) => console.log("[seed:demo:market]", ...a);
const soon = (days: number) => new Date(Date.now() + days * DAY);
const caller = (user: User) => appRouter.createCaller({ user, req: { headers: {} } as never, res: {} as never });

/** Demo accounts of the marketplace, by email: used by the demo sign-in page to group them. */
export const DEMO_MARKET_EMAILS = {
  personal: "personal.noura@demo.labbio.test",
  company: "company.alwaha@demo.labbio.test",
  merchant: "merchant.khaleej@demo.labbio.test",
};

async function userFor(name: string, email: string): Promise<User> {
  const d = db();
  const openId = `demo:${email}`;
  let u = (await d.select().from(s.users).where(eq(s.users.openId, openId)).limit(1))[0];
  if (!u) {
    await d.insert(s.users).values({ openId, name, email, loginMethod: "demo", role: "user", status: "active" });
    u = (await d.select().from(s.users).where(eq(s.users.openId, openId)).limit(1))[0];
    await d.insert(s.userSettings).values({ userId: u.id, locale: "ar" } as never).catch(() => undefined);
  }
  const prof = (await d.select({ id: s.buyerProfiles.userId }).from(s.buyerProfiles).where(eq(s.buyerProfiles.userId, u.id)).limit(1))[0];
  if (!prof) await caller(u).buyer.completeOnboarding({ fullName: name, emirateCode: "DXB" });
  return u;
}

/** A buyer company of this person (company first), approved by platform staff as a reviewer would. */
async function companyFor(owner: User, staff: User, biz: { nameAr: string; nameEn: string; licenseNo: string; emirateCode: string }) {
  const d = db();
  let org = (await d.select().from(s.organizations).where(and(eq(s.organizations.licenseNo, biz.licenseNo), eq(s.organizations.type, "buyer_company"))).limit(1))[0];
  if (!org) {
    const { id } = await caller(owner).org.create({
      type: "buyer_company", countryCode: "AE", name: biz.nameEn, nameAr: biz.nameAr, nameEn: biz.nameEn, licenseNo: biz.licenseNo,
      licenseAuthority: "دائرة التنمية الاقتصادية (حساب تجريبي)", licenseExpiresAt: soon(300), emirateCode: biz.emirateCode,
    } as never);
    org = (await d.select().from(s.organizations).where(eq(s.organizations.id, id)).limit(1))[0];
  }
  if (org.verificationStatus !== "verified") {
    await caller(staff).admin.setOrganizationStatus({ orgId: org.id, decision: "approve", reason: "حساب تجريبي — موافقة العرض التوضيحي", licenseExpiresAt: soon(300) });
  }
  return org.id;
}

type Prov = { user: User; name: string };

async function providerFor(staff: User, p: { person: string; email: string; nameAr: string; nameEn: string; license: string; years: number; headline: string; cats: string[] }): Promise<Prov> {
  const d = db();
  const user = await userFor(p.person, p.email);
  const fromOrgId = await companyFor(user, staff, { nameAr: p.nameAr, nameEn: p.nameEn, licenseNo: p.license, emirateCode: "DXB" });
  const has = (await d.select({ id: s.providerProfiles.id }).from(s.providerProfiles).where(eq(s.providerProfiles.userId, user.id)).limit(1))[0];
  if (!has) {
    await caller(user).provider.saveProfile({
      displayName: p.nameAr, legalName: p.nameEn, businessType: "company", experienceYears: p.years, headline: p.headline,
      bio: "حساب مزود تجريبي (بيانات وهمية للعرض فقط).", categoryIds: p.cats, emirateCodes: ["AUH", "DXB", "SHJ"], fromOrgId,
    } as never);
  }
  return { user, name: p.nameAr };
}

async function catIds(slugs: string[]) {
  const rows = await db().select({ id: s.categories.id, slug: s.categories.slug }).from(s.categories);
  const m = new Map(rows.map((r) => [r.slug, r.id]));
  return Object.fromEntries(slugs.map((sl) => {
    const id = m.get(sl);
    if (!id) throw new Error(`demo market: missing category ${sl}`);
    return [sl, id];
  })) as Record<string, string>;
}

async function requestFor(buyer: User, title: string, input: Record<string, unknown>) {
  const d = db();
  const ex = (await d.select({ id: s.serviceRequests.id }).from(s.serviceRequests).where(and(eq(s.serviceRequests.buyerUserId, buyer.id), eq(s.serviceRequests.title, title))).limit(1))[0];
  if (ex) return ex.id;
  const r = await caller(buyer).request.publish({ currency: "AED", executionMode: "onsite", competitionMode: "rfq", requestType: "service", fieldValues: [], invitedUserIds: [], attachmentIds: [], title, ...input } as never);
  return (r as { id: string }).id;
}

type Line = { unitPrice: string; description?: string; isAlternative?: boolean };
/** The provider's offer on the request: one price per request line, submitted (kept as it is when already sent). */
async function offerFor(p: Prov, requestId: string, lines: Line[], extra: Record<string, unknown>) {
  const d = db();
  const have = (await d.select({ id: s.quotations.id, status: s.quotations.status }).from(s.quotations).where(and(eq(s.quotations.requestId, requestId), eq(s.quotations.providerUserId, p.user.id))).limit(1))[0];
  if (have && have.status !== "draft") return have.id;
  const items = await d.select().from(s.requestItems).where(eq(s.requestItems.requestId, requestId)).orderBy(s.requestItems.itemNo);
  const c = caller(p.user);
  const draft = await c.quote.saveDraft({
    requestId, pricingModel: "unit_price", validUntil: soon(30),
    items: items.map((it, i) => ({ requestItemId: it.id, description: lines[i]?.description ?? it.description, quantity: it.quantity, unit: it.unit ?? undefined, unitPrice: lines[i]?.unitPrice ?? "0", ...(lines[i]?.isAlternative ? { isAlternative: true } : {}) })),
    ...extra,
  } as never);
  await c.quote.submit({ quotationId: draft.id, confirmAccuracy: true });
  return draft.id;
}

export async function seedDemoMarketplace() {
  if (process.env.APP_ENV === "production" || process.env.NODE_ENV === "production") throw new Error("Refusing to seed demo data in production");
  const d = db();
  if ((await d.select().from(s.systemSettings).where(eq(s.systemSettings.key, KEY)).limit(1))[0]) return;
  const staff = (await d.select().from(s.users).where(eq(s.users.openId, "demo:admin.staff@demo.labbio.test")).limit(1))[0];
  if (!staff) { log("skipped: the demo staff account is missing"); return; }
  const cat = await catIds(["air-conditioning-installation", "hvac-maintenance-cleaning", "office-commercial-cleaning", "pest-control"]);
  const AC = cat["air-conditioning-installation"], HVAC = cat["hvac-maintenance-cleaning"], CLEAN = cat["office-commercial-cleaning"], PEST = cat["pest-control"];

  // ------------------------------------------------------------------ providers (company first, verified once)
  const saqr = await providerFor(staff, { person: "سعيد المزروعي", email: "owner.saqr@demo.labbio.test", nameAr: "الصقر للتكييف والتبريد", nameEn: "Al Saqr Air Conditioning (Demo)", license: "DEMO-TL-7101", years: 11, headline: "توريد وتركيب وصيانة المكيفات", cats: [AC, HVAC] });
  const naseem = await providerFor(staff, { person: "هالة الشامسي", email: "owner.naseem@demo.labbio.test", nameAr: "نسيم الخليج للخدمات الفنية", nameEn: "Naseem Al Khaleej Technical Services (Demo)", license: "DEMO-TL-7102", years: 6, headline: "تكييف وتنظيف تجاري", cats: [AC, HVAC, CLEAN] });
  const lamaan = await providerFor(staff, { person: "رامي حداد", email: "owner.lamaan@demo.labbio.test", nameAr: "لمعان لخدمات التنظيف", nameEn: "Lamaan Cleaning Services (Demo)", license: "DEMO-TL-7103", years: 8, headline: "تنظيف المكاتب ومكافحة الحشرات", cats: [CLEAN, PEST, AC] });
  const qimma = await providerFor(staff, { person: "يوسف النعيمي", email: "owner.qimma@demo.labbio.test", nameAr: "القمة للمقاولات الفنية", nameEn: "Al Qimma Technical Contracting (Demo)", license: "DEMO-TL-7104", years: 15, headline: "مقاولات فنية وصيانة شاملة", cats: [AC, HVAC, CLEAN, PEST] });
  invalidateMatchCache();

  // ------------------------------------------------------------------ merchant with a small catalogue
  const merchantUser = await userFor("خالد البلوشي", DEMO_MARKET_EMAILS.merchant);
  const mFrom = await companyFor(merchantUser, staff, { nameAr: "الخليج لمواد التكييف", nameEn: "Al Khaleej AC Supplies (Demo)", licenseNo: "DEMO-TL-7201", emirateCode: "SHJ" });
  let merchantOrg = (await d.select({ id: s.organizations.id }).from(s.organizations).where(and(eq(s.organizations.sourceOrgId, mFrom), eq(s.organizations.type, "supplier"))).limit(1))[0]?.id;
  if (!merchantOrg) merchantOrg = ((await caller(merchantUser).supplier.register({ fromOrgId: mFrom, categoryIds: [AC, HVAC], emirateCodes: ["SHJ", "DXB", "AUH"] } as never)) as { orgId: string }).orgId;
  const haveProducts = (await d.select({ id: s.supplierProducts.id }).from(s.supplierProducts).where(eq(s.supplierProducts.orgId, merchantOrg)).limit(1))[0];
  if (!haveProducts) {
    const mc = caller(merchantUser);
    const products = [
      { sku: "AC-SPL-15", name: "مكيف سبليت 1.5 طن إنفرتر", unit: "unit", price: "1850", brand: "CoolStar", leadTimeDays: 2, warrantyMonths: 24 },
      { sku: "AC-SPL-20", name: "مكيف سبليت 2 طن إنفرتر", unit: "unit", price: "2350", brand: "CoolStar", leadTimeDays: 2, warrantyMonths: 24 },
      { sku: "CU-PIPE-38", name: "أنبوب نحاس معزول 3/8 × 5/8 (لفة 15 م)", unit: "roll", price: "420", leadTimeDays: 1 },
      { sku: "GAS-R410", name: "غاز تبريد R410A — أسطوانة 11.3 كغ", unit: "cylinder", price: "390", leadTimeDays: 1 },
    ];
    for (const p of products) {
      const r = await mc.supplier.create({ orgId: merchantOrg, kind: "product", minOrderQty: "1", taxRatePct: "5", categoryId: AC, ...p } as never);
      await mc.supplier.setStatus({ orgId: merchantOrg, id: (r as { id: string }).id, status: "active" } as never).catch((e) => log("product status", (e as Error).message));
    }
  }

  // ------------------------------------------------------------------ personal buyer: one request, four offers to compare
  const noura = await userFor("نورة الكعبي", DEMO_MARKET_EMAILS.personal);
  const acReq = await requestFor(noura, "توريد وتركيب 3 مكيفات سبليت لشقة في دبي", {
    categoryId: AC, emirateCode: "DXB", city: "Dubai", area: "Jumeirah Village Circle", budget: "9000", budgetVisible: false,
    description: "شقة من غرفتين وصالة: توريد وتركيب 3 مكيفات سبليت إنفرتر مع التمديدات النحاسية والعزل والتشغيل التجريبي.",
    quotesDeadline: soon(5), startDate: soon(10), warrantyMonths: 12, paymentTerms: "50% مقدم، 50% بعد التركيب",
    privateAddress: { line1: "Apartment 1204, JVC (demo)", notes: "بيانات تجريبية" },
    items: [
      { description: "مكيف سبليت 1.5 طن إنفرتر — توريد وتركيب", quantity: "3", unit: "unit", alternativesAllowed: true, isMandatory: true, sortOrder: 0 },
      { description: "تمديدات نحاسية وعزل حتى 4 م لكل وحدة", quantity: "3", unit: "unit", isMandatory: true, sortOrder: 1 },
    ],
  });
  await offerFor(saqr, acReq, [{ unitPrice: "2450" }, { unitPrice: "350" }], { timelineDays: 2, warrantyMonths: 24, paymentTerms: "50% مقدم، 50% بعد التركيب", inclusions: "التوريد والتركيب والتمديدات والتشغيل التجريبي" });
  await offerFor(naseem, acReq, [{ unitPrice: "2190" }, { unitPrice: "300" }], { timelineDays: 4, warrantyMonths: 12, paymentTerms: "60% مقدم، 40% بعد التركيب", inclusions: "التوريد والتركيب والتمديدات", exclusions: "تمديد الكهرباء غير مشمول" });
  await offerFor(lamaan, acReq, [{ unitPrice: "2100", isAlternative: true, description: "بديل: مكيف سبليت 1.5 طن (علامة بديلة) — توريد وتركيب" }, { unitPrice: "320" }], { timelineDays: 5, warrantyMonths: 12, paymentTerms: "50% مقدم، 50% بعد التركيب", alternatives: "علامة بديلة بنفس السعة وتوفير في السعر." });
  await offerFor(qimma, acReq, [{ unitPrice: "2600" }, { unitPrice: "380" }], { timelineDays: 1, warrantyMonths: 36, paymentTerms: "30% مقدم، 70% بعد الاستلام", inclusions: "فريقان للتركيب في يوم واحد، ضمان 3 سنوات على الضاغط" });

  // ------------------------------------------------------------------ buyer company: branch, cost centre, three requests
  const owner = await userFor("مريم الظاهري", DEMO_MARKET_EMAILS.company);
  const orgId = await companyFor(owner, staff, { nameAr: "الواحة لإدارة المرافق", nameEn: "Al Waha Facilities Management (Demo)", licenseNo: "DEMO-TL-7301", emirateCode: "AUH" });
  const oc = caller(owner);
  let branchId = (await d.select({ id: s.branches.id }).from(s.branches).where(eq(s.branches.orgId, orgId)).limit(1))[0]?.id;
  if (!branchId) {
    await oc.org.saveBranch({ orgId, name: "المقر الرئيسي — أبوظبي", emirateCode: "AUH", city: "Abu Dhabi", address: "شارع المطار (عنوان تجريبي)" } as never);
    branchId = (await d.select({ id: s.branches.id }).from(s.branches).where(eq(s.branches.orgId, orgId)).limit(1))[0]?.id;
  }
  let ccId = (await d.select({ id: s.costCenters.id }).from(s.costCenters).where(eq(s.costCenters.orgId, orgId)).limit(1))[0]?.id;
  if (!ccId) {
    await oc.org.saveCostCenter({ orgId, code: "FM-01", name: "صيانة المرافق", branchId, budgetAmount: "120000", isActive: true } as never);
    await oc.org.saveCostCenter({ orgId, code: "ADM-02", name: "الخدمات الإدارية", branchId, budgetAmount: "60000", isActive: true } as never);
    ccId = (await d.select({ id: s.costCenters.id }).from(s.costCenters).where(and(eq(s.costCenters.orgId, orgId), eq(s.costCenters.code, "FM-01"))).limit(1))[0]?.id;
  }
  const admCc = (await d.select({ id: s.costCenters.id }).from(s.costCenters).where(and(eq(s.costCenters.orgId, orgId), eq(s.costCenters.code, "ADM-02"))).limit(1))[0]?.id ?? ccId;
  const company = { buyerOrgId: orgId, branchId, emirateCode: "AUH", city: "Abu Dhabi", privateAddress: { line1: "المقر الرئيسي، شارع المطار (تجريبي)", notes: "بيانات تجريبية" } };

  // 1) cleaning: three offers, awarded, contract signed by both, work started, first milestone done and waiting for the company's acceptance
  const cleanReq = await requestFor(owner, "تنظيف يومي لمكاتب المقر الرئيسي — 12 شهراً", {
    ...company, costCenterId: admCc, internalRef: "PR-2026-014", categoryId: CLEAN, requestType: "recurring", budget: "48000", budgetVisible: false,
    description: "تنظيف يومي لمكاتب بمساحة 900 م² خمسة أيام في الأسبوع، مع المواد والمعدات وتقرير شهري.",
    quotesDeadline: soon(4), startDate: soon(7), paymentTerms: "شهرياً خلال 30 يوماً من الفاتورة",
    items: [{ description: "خدمة تنظيف يومي (شهرياً)", quantity: "12", unit: "month", isMandatory: true, sortOrder: 0 }],
  });
  const qClean = {
    naseem: await offerFor(naseem, cleanReq, [{ unitPrice: "3900" }], { timelineDays: 3, warrantyMonths: 0, paymentTerms: "شهرياً خلال 30 يوماً", inclusions: "عاملتان وفني إشراف، المواد والمعدات" }),
    lamaan: await offerFor(lamaan, cleanReq, [{ unitPrice: "3650" }], { timelineDays: 2, warrantyMonths: 0, paymentTerms: "شهرياً خلال 30 يوماً", inclusions: "ثلاث عاملات، المواد والمعدات، تقرير شهري بالصور" }),
    qimma: await offerFor(qimma, cleanReq, [{ unitPrice: "4400" }], { timelineDays: 5, warrantyMonths: 0, paymentTerms: "ربع سنوي مقدماً", inclusions: "فريق كامل مع تنظيف الواجهات الزجاجية مرة شهرياً" }),
  };
  await awardAndWork(owner, lamaan, cleanReq, qClean.lamaan, { reason: "أفضل سعر مع تقرير شهري بالصور", lossReasons: ["price", "payment_terms"], finish: false });

  // 2) AC preventive maintenance: two offers, awarded, finished, delivery accepted, reviewed, invoiced
  const hvacReq = await requestFor(owner, "صيانة وقائية ربع سنوية لـ 20 مكيفاً — المبنى الإداري", {
    ...company, costCenterId: ccId, internalRef: "PR-2026-009", categoryId: HVAC, requestType: "service", budget: "9000", budgetVisible: false,
    description: "تنظيف الفلاتر والملفات، فحص الغاز والضغط، وتقرير مكتوب لكل وحدة.",
    quotesDeadline: soon(3), warrantyMonths: 3, paymentTerms: "بعد الاستلام",
    items: [{ description: "صيانة وقائية لكل وحدة مكيف", quantity: "20", unit: "unit", isMandatory: true, sortOrder: 0 }],
  });
  const qHvac = {
    saqr: await offerFor(saqr, hvacReq, [{ unitPrice: "380" }], { timelineDays: 3, warrantyMonths: 3, paymentTerms: "بعد الاستلام", inclusions: "العمالة والمواد الاستهلاكية وتقرير لكل وحدة" }),
    qimma: await offerFor(qimma, hvacReq, [{ unitPrice: "420" }], { timelineDays: 2, warrantyMonths: 3, paymentTerms: "بعد الاستلام" }),
  };
  void qHvac.qimma;
  await awardAndWork(owner, saqr, hvacReq, qHvac.saqr, { reason: "سعر أقل وتقرير مكتوب لكل وحدة", lossReasons: ["price"], finish: true });

  // 3) pest control: open, one offer so far (the other providers still see the opportunity)
  const pestReq = await requestFor(owner, "مكافحة حشرات ربع سنوية للمقر والمستودع", {
    ...company, costCenterId: ccId, internalRef: "PR-2026-021", categoryId: PEST, requestType: "recurring", budget: "6000", budgetVisible: false,
    description: "أربع زيارات في السنة للمقر (900 م²) والمستودع (1,500 م²) بمواد معتمدة من البلدية، مع شهادة بعد كل زيارة.",
    quotesDeadline: soon(6), paymentTerms: "بعد كل زيارة",
    items: [{ description: "زيارة مكافحة حشرات (المقر والمستودع)", quantity: "4", unit: "visit", isMandatory: true, sortOrder: 0 }],
  });
  await offerFor(lamaan, pestReq, [{ unitPrice: "1350" }], { timelineDays: 2, warrantyMonths: 3, paymentTerms: "بعد كل زيارة", inclusions: "مواد معتمدة وشهادة بعد كل زيارة" });

  await d.insert(s.systemSettings).values({ key: KEY, value: { at: new Date().toISOString() } } as never).catch(() => undefined);
  log("demo marketplace ready: 4 providers, 1 merchant, a personal buyer and a buyer company with requests at every stage");
}

/** Award the offer, both sign the contract, the provider starts and reports the first milestone done; with finish the work is delivered, accepted, reviewed and invoiced. */
async function awardAndWork(buyer: User, p: Prov, requestId: string, quotationId: string, o: { reason: string; lossReasons: string[]; finish: boolean }) {
  const d = db();
  const bc = caller(buyer), pc = caller(p.user);
  let project = (await d.select().from(s.projects).where(eq(s.projects.requestId, requestId)).limit(1))[0];
  if (!project) {
    await bc.award.accept({ quotationId, confirm: true, reason: o.reason, lossReasons: o.lossReasons } as never);
    project = (await d.select().from(s.projects).where(eq(s.projects.requestId, requestId)).limit(1))[0];
  }
  const contract = (await d.select().from(s.contracts).where(eq(s.contracts.id, project.contractId)).limit(1))[0];
  if (contract && contract.status !== "active") {
    await bc.contract.sign({ id: contract.id, confirmRead: true, typedName: buyer.name ?? "Buyer" }).catch((e) => log("buyer sign", (e as Error).message));
    await pc.contract.sign({ id: contract.id, confirmRead: true, typedName: p.name }).catch((e) => log("provider sign", (e as Error).message));
  }
  project = (await d.select().from(s.projects).where(eq(s.projects.id, project.id)).limit(1))[0];
  if (project.status !== "in_progress" && project.status !== "completed") await pc.project.start({ id: project.id });
  const ms = await d.select().from(s.milestones).where(eq(s.milestones.projectId, project.id)).orderBy(s.milestones.sortOrder);
  const todo = o.finish ? ms : ms.slice(0, 1);
  for (const m of todo) {
    if (m.status === "accepted") continue;
    if (m.status !== "completed") await pc.project.completeMilestone({ projectId: project.id, milestoneId: m.id, notes: "تم التنفيذ في الموقع (تجريبي)" } as never);
    // work in progress: the first milestone waits for the buyer's acceptance (an item in their «waiting for you»)
    if (o.finish) await bc.project.decideMilestone({ milestoneId: m.id, accept: true });
  }
  if (!o.finish) return;
  project = (await d.select().from(s.projects).where(eq(s.projects.id, project.id)).limit(1))[0];
  if (project.status !== "completed") {
    const rc = (await pc.project.submitDelivery({ projectId: project.id, type: "service_receipt", notes: "اكتملت الصيانة لكل الوحدات، والتقارير مرفقة (تجريبي)." } as never)) as { receiptId: string };
    await bc.project.decideDelivery({ receiptId: rc.receiptId, accept: true });
  }
  const rev = (await d.select({ id: s.reviews.id }).from(s.reviews).where(eq(s.reviews.projectId, project.id)).limit(1))[0];
  if (!rev) {
    await bc.review.create({ projectId: project.id, rating: 5, quality: 5, commitment: 5, price: 4, communication: 5, comment: "التزام بالموعد وتقرير واضح لكل وحدة. ننصح بهم." });
    const r2 = (await d.select({ id: s.reviews.id }).from(s.reviews).where(eq(s.reviews.projectId, project.id)).limit(1))[0];
    if (r2) await pc.review.reply({ reviewId: r2.id, text: "شكراً لثقتكم، سعدنا بالعمل معكم." }).catch(() => undefined);
  }
  const inv = (await d.select({ id: s.invoices.id }).from(s.invoices).where(eq(s.invoices.projectId, project.id)).limit(1))[0];
  if (!inv) await pc.billing.createInvoice({ projectId: project.id, type: "invoice", dueInDays: 14 }).catch((e) => log("invoice", (e as Error).message));
}

/**
 * Two company requests waiting for approval against the same cost center, so the approver's budget view can be
 * tried on the demo: a policy for purchases of AED 20,000 or more (the owner may decide, as the demo company has
 * no other member), and requests that together go past the yearly budget of FM-01.
 */
export async function seedDemoApprovals() {
  if (process.env.APP_ENV === "production" || process.env.NODE_ENV === "production") throw new Error("Refusing to seed demo data in production");
  const d = db();
  const KEY2 = "demo_budget_approvals_v1";
  if ((await d.select().from(s.systemSettings).where(eq(s.systemSettings.key, KEY2)).limit(1))[0]) return;
  const owner = (await d.select().from(s.users).where(eq(s.users.email, DEMO_MARKET_EMAILS.company)).limit(1))[0];
  const org = (await d.select({ id: s.organizations.id }).from(s.organizations).where(eq(s.organizations.licenseNo, "DEMO-TL-7301")).limit(1))[0];
  if (!owner || !org) { log("approvals skipped: the demo company is missing"); return; }
  const cc = (await d.select({ id: s.costCenters.id, branchId: s.costCenters.branchId }).from(s.costCenters).where(and(eq(s.costCenters.orgId, org.id), eq(s.costCenters.code, "FM-01"))).limit(1))[0];
  if (!cc) { log("approvals skipped: cost center FM-01 is missing"); return; }
  const oc = caller(owner);
  const name = "مشتريات 20,000 درهم فأكثر (تجريبي)";
  const has = (await d.select({ id: s.approvalPolicies.id }).from(s.approvalPolicies).where(and(eq(s.approvalPolicies.orgId, org.id), eq(s.approvalPolicies.name, name))).limit(1))[0];
  if (!has) await oc.org.saveApprovalPolicy({ orgId: org.id, name, entityType: "service_request", minAmount: "20000", steps: [{ step: 1, orgRole: "owner" }], preventSelfApproval: false, isActive: true } as never);
  const cat = await catIds(["hvac-maintenance-cleaning", "office-commercial-cleaning"]);
  const company = { buyerOrgId: org.id, branchId: cc.branchId ?? undefined, costCenterId: cc.id, emirateCode: "AUH", city: "Abu Dhabi", privateAddress: { line1: "المقر الرئيسي، شارع المطار (تجريبي)", notes: "بيانات تجريبية" } };
  await requestFor(owner, "استبدال 12 وحدة تكييف مركزي في المستودع", {
    ...company, categoryId: cat["hvac-maintenance-cleaning"], requestType: "service", budget: "78000", budgetVisible: false, internalRef: "PR-2026-030",
    description: "إزالة 12 وحدة قديمة وتوريد وتركيب وحدات بديلة بنفس السعة، مع التشغيل التجريبي وضمان سنتين.",
    quotesDeadline: soon(8), paymentTerms: "30% مقدم، 70% بعد الاستلام",
    items: [{ description: "توريد وتركيب وحدة تكييف مركزي", quantity: "12", unit: "unit", isMandatory: true, sortOrder: 0 }],
  });
  await requestFor(owner, "تنظيف عميق للمستودع بعد أعمال الصيانة", {
    ...company, categoryId: cat["office-commercial-cleaning"], requestType: "service", budget: "35000", budgetVisible: false, internalRef: "PR-2026-031",
    description: "تنظيف عميق لمستودع بمساحة 1,500 م² بعد أعمال الصيانة، مع إزالة المخلفات.",
    quotesDeadline: soon(8), paymentTerms: "بعد الاستلام",
    items: [{ description: "تنظيف عميق للمستودع", quantity: "1", unit: "job", isMandatory: true, sortOrder: 0 }],
  });
  await d.insert(s.systemSettings).values({ key: KEY2, value: { at: new Date().toISOString() } } as never).catch(() => undefined);
  log("demo approvals ready: two requests wait for approval against cost center FM-01");
}


/**
 * Demo data for offer validity, document expiry and company templates (demo database only, idempotent):
 * - Noura's AC request: one offer valid for 5 more days (she can ask to extend it) and one she already asked the
 *   provider (Al Saqr) to extend, so his «waiting for you» list shows it;
 * - Al Saqr: an approved insurance certificate that ends in 20 days (the reminder worker tells him);
 * - Al Waha: the preventive-maintenance request saved as a template.
 */
export async function seedDemoValidityDocsTemplates() {
  if (process.env.APP_ENV === "production" || process.env.NODE_ENV === "production") throw new Error("Refusing to seed demo data in production");
  const d = db();
  const KEY3 = "demo_validity_docs_templates_v1";
  if ((await d.select().from(s.systemSettings).where(eq(s.systemSettings.key, KEY3)).limit(1))[0]) return;
  const byEmail = async (email: string) => (await d.select().from(s.users).where(eq(s.users.email, email)).limit(1))[0];
  const noura = await byEmail(DEMO_MARKET_EMAILS.personal);
  const owner = await byEmail(DEMO_MARKET_EMAILS.company);
  const saqr = await byEmail("owner.saqr@demo.labbio.test");
  const naseem = await byEmail("owner.naseem@demo.labbio.test");
  if (!noura || !owner || !saqr || !naseem) { log("validity/docs/templates skipped: demo accounts are missing"); return; }

  // 1) offer validity on Noura's open AC request
  const ac = (await d.select({ id: s.serviceRequests.id }).from(s.serviceRequests).where(and(eq(s.serviceRequests.buyerUserId, noura.id), eq(s.serviceRequests.title, "توريد وتركيب 3 مكيفات سبليت لشقة في دبي"))).limit(1))[0];
  if (ac) {
    const q = async (u: User) => (await d.select().from(s.quotations).where(and(eq(s.quotations.requestId, ac.id), eq(s.quotations.providerUserId, u.id))).limit(1))[0];
    const qs = await q(saqr), qn = await q(naseem);
    if (qn && ["submitted", "revised", "shortlisted"].includes(qn.status)) await d.update(s.quotations).set({ validUntil: soon(5) }).where(eq(s.quotations.id, qn.id));
    if (qs && ["submitted", "revised", "shortlisted"].includes(qs.status)) {
      await d.update(s.quotations).set({ validUntil: soon(6) }).where(eq(s.quotations.id, qs.id));
      await caller(noura).quote.requestExtension({ quotationId: qs.id }).catch((e) => log("extension request", (e as Error).message));
    }
  }

  // 2) Al Saqr's insurance certificate, approved with its printed end date. His provider account is verified through
  //    the company it was opened from, so the document belongs to that company (as an upload there would)
  const prof = (await d.select({ id: s.providerProfiles.id, orgId: s.providerProfiles.orgId }).from(s.providerProfiles).where(eq(s.providerProfiles.userId, saqr.id)).limit(1))[0];
  const provOrg = prof?.orgId ? (await d.select({ id: s.organizations.id, sourceOrgId: s.organizations.sourceOrgId }).from(s.organizations).where(eq(s.organizations.id, prof.orgId)).limit(1))[0] : undefined;
  const docOrg = provOrg?.sourceOrgId ?? provOrg?.id ?? null;
  const hasIns = prof && (await d.select({ id: s.verificationDocuments.id }).from(s.verificationDocuments).where(and(eq(s.verificationDocuments.ownerUserId, saqr.id), eq(s.verificationDocuments.type, "insurance"))).limit(1))[0];
  if (prof && !hasIns) {
    const { storagePutPrivate } = await import("./storage");
    const pdf = "%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[]/Count 0>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n";
    const { key } = await storagePutPrivate(`verification/demo-insurance-${prof.id}.pdf`, Buffer.from(pdf), "application/pdf");
    const { newId } = await import("./services/core");
    await d.insert(s.verificationDocuments).values({ id: newId(), ownerUserId: saqr.id, providerProfileId: docOrg ? null : prof.id, orgId: docOrg, type: "insurance", storageKey: key, displayName: "insurance-demo.pdf", mime: "application/pdf", size: pdf.length, status: "approved", expiresAt: soon(20), reviewedAt: new Date(), reviewNote: "وثيقة تجريبية" });
  }

  // 3) Al Waha keeps its preventive-maintenance request as a template
  const hvac = (await d.select({ id: s.serviceRequests.id, orgId: s.serviceRequests.buyerOrgId }).from(s.serviceRequests).where(and(eq(s.serviceRequests.buyerUserId, owner.id), eq(s.serviceRequests.title, "صيانة وقائية ربع سنوية لـ 20 مكيفاً — المبنى الإداري"))).limit(1))[0];
  if (hvac?.orgId) {
    const name = "صيانة وقائية للمكيفات — المبنى الإداري";
    const has = (await d.select({ id: s.requestTemplates.id }).from(s.requestTemplates).where(and(eq(s.requestTemplates.orgId, hvac.orgId), eq(s.requestTemplates.name, name))).limit(1))[0];
    if (!has) await caller(owner).requestTemplate.saveFromRequest({ requestId: hvac.id, name });
  }
  await d.insert(s.systemSettings).values({ key: KEY3, value: { at: new Date().toISOString() } } as never).catch(() => undefined);
  log("demo validity/docs/templates ready: an offer to extend, an insurance certificate ending in 20 days, a company template");
}

/** A small PNG (a coloured band picture) so proof photos show as real images on the demo. */
function demoPng(w: number, h: number, top: [number, number, number], bottom: [number, number, number]): Buffer {
  const table = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (b: Buffer) => { let c = 0xffffffff; for (const x of b) c = table[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type: string, data: Buffer) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]); };
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    const t = y / (h - 1);
    raw[y * (w * 3 + 1)] = 0;
    for (let x = 0; x < w; x++) {
      const stripe = Math.floor(x / (w / 6)) % 2 === 0 ? 1 : 0.92;
      for (let k = 0; k < 3; k++) raw[y * (w * 3 + 1) + 1 + x * 3 + k] = Math.round((top[k] * (1 - t) + bottom[k] * t) * stripe);
    }
  }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

/**
 * Proof photos on Lamaan's first cleaning milestone (waiting for Al Waha's acceptance), and a warranty claim on the
 * finished AC maintenance with Al Saqr (agreed warranty 3 months), open so it waits for Al Saqr. Demo database only.
 */
export async function seedDemoWarrantyProof() {
  if (process.env.APP_ENV === "production" || process.env.NODE_ENV === "production") throw new Error("Refusing to seed demo data in production");
  const d = db();
  const KEY4 = "demo_warranty_proof_v1";
  if ((await d.select().from(s.systemSettings).where(eq(s.systemSettings.key, KEY4)).limit(1))[0]) return;
  const byEmail = async (email: string) => (await d.select().from(s.users).where(eq(s.users.email, email)).limit(1))[0];
  const owner = await byEmail(DEMO_MARKET_EMAILS.company);
  const saqr = await byEmail("owner.saqr@demo.labbio.test");
  const lamaan = await byEmail("owner.lamaan@demo.labbio.test");
  if (!owner || !saqr || !lamaan) { log("warranty/proof skipped: demo accounts are missing"); return; }
  const { storagePutPrivate } = await import("./storage");
  const { newId } = await import("./services/core");
  const photo = async (u: User, projectId: string, name: string, colours: [[number, number, number], [number, number, number]], link: { milestoneId?: string }) => {
    const buf = demoPng(480, 300, colours[0], colours[1]);
    const id = newId();
    const { key } = await storagePutPrivate(`delivery/${projectId}/${id}.png`, buf, "image/png");
    await d.insert(s.attachments).values({ id, ownerUserId: u.id, projectId, context: "delivery", storageKey: key, displayName: name, mime: "image/png", size: buf.length, scanStatus: "clean", ...link } as never);
    return id;
  };

  // 1) proof photos on the cleaning milestone that waits for the company
  const clean = (await d.select().from(s.projects).where(and(eq(s.projects.buyerUserId, owner.id), eq(s.projects.providerUserId, lamaan.id))).limit(1))[0];
  if (clean) {
    const m = (await d.select().from(s.milestones).where(and(eq(s.milestones.projectId, clean.id), eq(s.milestones.status, "completed"))).limit(1))[0];
    const has = m && (await d.select({ id: s.attachments.id }).from(s.attachments).where(eq(s.attachments.milestoneId, m.id)).limit(1))[0];
    if (m && !has) {
      await photo(lamaan, clean.id, "قبل التنظيف — الاستقبال.png", [[150, 140, 120], [110, 100, 85]], { milestoneId: m.id });
      await photo(lamaan, clean.id, "بعد التنظيف — الاستقبال.png", [[225, 240, 250], [180, 210, 230]], { milestoneId: m.id });
    }
  }

  // 2) warranty on the finished AC maintenance, and one open claim from the company
  const hvac = (await d.select().from(s.projects).where(and(eq(s.projects.buyerUserId, owner.id), eq(s.projects.providerUserId, saqr.id), eq(s.projects.status, "completed"))).limit(1))[0];
  if (hvac) {
    if (!hvac.warrantyEndsAt) {
      const contract = (await d.select().from(s.contracts).where(eq(s.contracts.id, hvac.contractId)).limit(1))[0];
      const { agreedWarrantyMonths, addMonths } = await import("./services/warranty");
      const months = agreedWarrantyMonths(contract?.snapshot ?? null) ?? 3;
      await d.update(s.projects).set({ warrantyMonths: months, warrantyEndsAt: addMonths(hvac.endDate ?? new Date(), months) }).where(eq(s.projects.id, hvac.id));
    }
    const open = (await d.select({ id: s.warrantyClaims.id }).from(s.warrantyClaims).where(eq(s.warrantyClaims.projectId, hvac.id)).limit(1))[0];
    if (!open) {
      const att = await photo(owner, hvac.id, "تسريب مياه — مكيف الطابق الثاني.png", [[200, 205, 210], [120, 130, 140]], {});
      await caller(owner).warranty.open({ projectId: hvac.id, description: "مكيف غرفة الاجتماعات في الطابق الثاني يسرّب مياهاً من الوحدة الداخلية منذ يومين (تجريبي).", attachmentIds: [att] })
        .catch((e) => log("warranty claim", (e as Error).message));
    }
  }
  await d.insert(s.systemSettings).values({ key: KEY4, value: { at: new Date().toISOString() } } as never).catch(() => undefined);
  log("demo warranty/proof ready: proof photos on a milestone, a warranty with an open claim");
}
