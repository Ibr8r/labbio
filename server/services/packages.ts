/**
 * Fixed-price service packages (approved by the owner as a second way to buy, next to the reverse tender).
 *
 * A provider publishes a ready service with its price («Cleaning of 3 AC units — 250 AED»). A client orders it
 * directly: the order is recorded with the platform's own documents — a request (invited to that provider only,
 * marked with the package), the provider's standing offer at the package price, and an immediate award — so the
 * contract, project, invoices, warranty, reviews and disputes are exactly those of any other deal. A company's award
 * approval rules still apply (the order then waits for its approvers).
 *
 * A provider in «busy» mode, paused, unverified or outside the client's emirate cannot be ordered from.
 */
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import * as s from "../../drizzle/schema";
import { router } from "../_core/trpc";
import { actorProcedure, actorLabel, audit, badRequest, db, forbidden, newId, notFound, optionalActorProcedure, rateLimit, requireOrgCap, type Actor, type DbOrTx } from "./core";
import { computeQuote, D, round2 } from "../domain/money";
import { nextDocNo } from "../domain/docnum";
import { invalidateMatchCache, isBusy, saveInto } from "./requests";
import { nextAlias, standardTaxRate } from "./quotes";
import { acceptAwardTx } from "./deals";
import { publicWhere } from "./providerPages";

const MAX_PACKAGES = 30;
const money = z.string().regex(/^\d{1,9}(\.\d{1,2})?$/);

const packageInput = z.object({
  id: z.string().max(26).optional(),
  categoryId: z.string().max(26),
  title: z.string().trim().min(5).max(200),
  description: z.string().trim().min(20).max(4000),
  includes: z.string().trim().max(2000).optional(),
  price: money,
  unitLabel: z.string().trim().max(60).optional(),
  maxUnits: z.number().int().min(1).max(100).default(1),
  durationDays: z.number().int().min(1).max(365).optional(),
  warrantyMonths: z.number().int().min(0).max(120).optional(),
  emirates: z.array(z.string().max(8)).max(10).default([]),
});

/** The service profile that owns packages; a provider company's packages are managed by those who manage the company. */
function packageOwner(a: Actor) {
  const p = a.serviceProvider;
  if (!p) throw forbidden("Packages belong to a service provider account");
  if (p.orgId) requireOrgCap(a, p.orgId, "org.manage");
  return p;
}

async function providerAreas(d: DbOrTx, profileId: string) {
  return (await d.select({ e: s.serviceAreas.emirateCode }).from(s.serviceAreas).where(eq(s.serviceAreas.providerProfileId, profileId))).map((x) => x.e);
}

export async function servedEmirates(d: DbOrTx, pkg: typeof s.servicePackages.$inferSelect) {
  const own = (pkg.emirates as string[] | null) ?? [];
  return own.length ? own : providerAreas(d, pkg.providerProfileId);
}

/** Price of an order: units × package price, VAT at the standard rate. */
async function orderTotals(d: DbOrTx, price: string, units: number) {
  const tax = await standardTaxRate(d);
  const totals = computeQuote({ items: [{ description: "x", quantity: units, unitPrice: price, taxRatePct: tax.rate }] });
  return { totals, tax };
}

export function publicPackage(p: typeof s.servicePackages.$inferSelect) {
  return {
    id: p.id, packageNo: p.packageNo, categoryId: p.categoryId, title: p.title, description: p.description, includes: p.includes,
    price: round2(p.price), currency: p.currency, unitLabel: p.unitLabel, maxUnits: p.maxUnits, durationDays: p.durationDays, warrantyMonths: p.warrantyMonths,
    emirates: (p.emirates as string[] | null) ?? [], ordersCount: p.ordersCount,
  };
}


const orderInput = z.object({
    packageId: z.string().max(26),
    units: z.number().int().min(1).max(100),
    emirateCode: z.string().max(8),
    city: z.string().trim().max(120).optional(),
    area: z.string().trim().max(200).optional(),
    addressLine: z.string().trim().max(300).optional(),
    siteId: z.string().max(26).optional(),
    startDate: z.coerce.date().optional(),
    notes: z.string().trim().max(1000).optional(),
    buyerOrgId: z.string().max(26).optional(),
    branchId: z.string().max(26).optional(),
    costCenterId: z.string().max(26).optional(),
    clientRef: z.string().regex(/^[A-Za-z0-9_-]{8,64}$/).optional(),
  });
export type PackageOrderInput = z.infer<typeof orderInput>;

/**
 * Order a package inside a transaction, as the client `a`. `opts.unitPrice` (a «حارتي» neighbourhood offer's
 * discounted price) replaces the package price; everything else is the ordinary package order.
 */
export async function orderPackageTx(tx: DbOrTx, a: Actor, input: PackageOrderInput, opts: { unitPrice?: string; note?: string } = {}) {
    // the same click twice returns the same order
    if (input.clientRef) {
      const prior = (await tx.select({ id: s.serviceRequests.id, status: s.serviceRequests.status }).from(s.serviceRequests).where(and(eq(s.serviceRequests.buyerUserId, a.user.id), eq(s.serviceRequests.clientRef, input.clientRef))).limit(1))[0];
      if (prior) {
        const prj = (await tx.select({ id: s.projects.id }).from(s.projects).where(eq(s.projects.requestId, prior.id)).limit(1))[0];
        return { requestId: prior.id, projectId: prj?.id ?? null, pendingApproval: !prj, duplicate: true };
      }
    }
    const pkg = (await tx.select().from(s.servicePackages).where(eq(s.servicePackages.id, input.packageId)).for("update"))[0];
    if (!pkg || pkg.status !== "active") throw notFound("Package");
    const prov = (await tx.select().from(s.providerProfiles).where(and(eq(s.providerProfiles.id, pkg.providerProfileId), publicWhere())).limit(1))[0];
    if (!prov || prov.status !== "active" || prov.verificationStatus !== "verified") throw badRequest("This provider is not taking orders now");
    if (isBusy(prov.busyUntil)) throw badRequest("This provider is busy and takes no new orders until the date shown");
    if (prov.userId === a.user.id) throw badRequest("You cannot order your own package");
    if (input.buyerOrgId && prov.orgId && input.buyerOrgId === prov.orgId) throw badRequest("You cannot order your own company's package");
    if (input.units > pkg.maxUnits) throw badRequest(`This package can be ordered for up to ${pkg.maxUnits} units`);
    const emirates = await servedEmirates(tx, pkg);
    if (!emirates.includes(input.emirateCode)) throw badRequest("This package is not offered in your emirate");
    const price = opts.unitPrice ?? pkg.price;
    const { totals, tax } = await orderTotals(tx, price, input.units);
    const now = new Date();
    const unit = pkg.unitLabel || "unit";
    const description = [pkg.description, pkg.includes ? `\n${pkg.includes}` : "", input.notes ? `\n— ${input.notes}` : ""].join("").slice(0, 8000);
    // 1. the request, in the client's name (personal or company), as a draft first: every usual check applies
    const saved = await saveInto(tx, a, {
      title: pkg.title, description, categoryId: pkg.categoryId, requestType: "service", competitionMode: "rfq", currency: pkg.currency,
      budgetVisible: false, emirateCode: input.emirateCode, city: input.city, area: input.area,
      privateAddress: input.addressLine ? { line1: input.addressLine } : undefined, siteId: input.siteId ?? null,
      executionMode: "onsite", urgency: "normal", startDate: input.startDate, quotesDeadline: new Date(now.getTime() + 7 * 86_400_000),
      warrantyMonths: pkg.warrantyMonths ?? undefined, siteVisitRequired: false, allowPartialAward: false, visibility: "invited",
      buyerOrgId: input.buyerOrgId, branchId: input.branchId, costCenterId: input.costCenterId,
      items: [{ description: pkg.title, quantity: String(input.units), unit, alternativesAllowed: false, isMandatory: true, sortOrder: 0 }],
      fieldValues: [], invitedUserIds: [], attachmentIds: [], clientRef: input.clientRef,
    } as never, "draft", "create");
    const r = (await tx.select().from(s.serviceRequests).where(eq(s.serviceRequests.id, saved.id)).limit(1))[0]!;
    await tx.update(s.serviceRequests).set({ packageId: pkg.id, status: "published", publishedAt: now }).where(eq(s.serviceRequests.id, r.id));
    await tx.insert(s.requestInvitations).values({ id: newId(), requestId: r.id, providerUserId: prov.userId, invitedByUserId: a.user.id });
    const reqItem = (await tx.select().from(s.requestItems).where(eq(s.requestItems.requestId, r.id)).limit(1))[0]!;
    // 2. the provider's standing offer: the package at its price
    const qId = newId();
    const line = totals.items[0];
    await tx.insert(s.quotations).values({
      id: qId, quoteNo: await nextDocNo(tx, "LAB-QTN"), requestId: r.id, providerUserId: prov.userId, providerProfileId: prov.id, providerOrgId: prov.orgId ?? null,
      alias: await nextAlias(tx, r.id), status: "submitted", currency: pkg.currency, pricingModel: "unit_price", taxInclusive: false,
      subtotal: totals.subtotal, discountTotal: totals.discountTotal, transportFee: totals.transportFee, installationFee: totals.installationFee, taxTotal: totals.taxTotal, grandTotal: totals.grandTotal,
      timelineDays: pkg.durationDays ?? null, warrantyMonths: pkg.warrantyMonths ?? null, validUntil: new Date(now.getTime() + 30 * 86_400_000),
      inclusions: pkg.includes ?? null, notes: opts.note ?? `Fixed-price package ${pkg.packageNo}`, submittedAt: now, forRequestVersion: 1,
      taxSnapshot: { id: tax.id, nameAr: tax.nameAr, nameEn: tax.nameEn, rate: tax.rate, defaultRatePct: tax.rate, computedAt: now.toISOString(), policy: "package price × units; VAT per line" } as object,
    });
    await tx.insert(s.quotationItems).values({ id: newId(), quotationId: qId, requestItemId: reqItem.id, description: pkg.title, quantity: String(input.units), unit, unitPrice: round2(price), discountPct: "0", taxRatePct: String(line.taxRatePct), lineNet: line.lineNet, taxAmount: line.taxAmount, lineTotal: line.lineTotal, sortOrder: 0 });
    const q = (await tx.select().from(s.quotations).where(eq(s.quotations.id, qId)).limit(1))[0]!;
    const items = await tx.select().from(s.quotationItems).where(eq(s.quotationItems.quotationId, qId));
    await tx.insert(s.quotationVersions).values({ id: newId(), quotationId: qId, version: 1, snapshot: { quotation: q, items } as object });
    // 3. the award: contract and project as in any deal (a company's award approvals apply)
    const award = await acceptAwardTx(tx, a, { quotationId: qId, confirm: true, reason: `Fixed-price package ${pkg.packageNo}` });
    await tx.update(s.servicePackages).set({ ordersCount: sql`${s.servicePackages.ordersCount} + 1` }).where(eq(s.servicePackages.id, pkg.id));
    invalidateMatchCache();
    await audit(tx, { actorUserId: a.user.id, actorRole: actorLabel(a), action: "package.order", entityType: "service_package", entityId: pkg.id, requestId: r.id, after: { units: input.units, total: totals.grandTotal, pendingApproval: award.pendingApproval } });
    return { requestId: r.id, projectId: award.projectId, pendingApproval: award.pendingApproval, duplicate: false };
}

export const packageRouter = router({
  /** Provider: my packages (all statuses but archived, unless asked). */
  mine: actorProcedure.input(z.object({ includeArchived: z.boolean().default(false) }).default({ includeArchived: false })).query(async ({ ctx, input }) => {
    const p = ctx.actor.serviceProvider;
    if (!p) return [];
    const d = db();
    const rows = await d.select().from(s.servicePackages).where(input.includeArchived ? eq(s.servicePackages.providerProfileId, p.id) : and(eq(s.servicePackages.providerProfileId, p.id), sql`${s.servicePackages.status} <> 'archived'`)).orderBy(desc(s.servicePackages.createdAt));
    const cats = rows.length ? await d.select({ id: s.categories.id, nameAr: s.categories.nameAr, nameEn: s.categories.nameEn }).from(s.categories).where(inArray(s.categories.id, [...new Set(rows.map((r) => r.categoryId))])) : [];
    return rows.map((r) => ({ ...publicPackage(r), status: r.status, category: cats.find((c) => c.id === r.categoryId) ?? null, createdAt: r.createdAt }));
  }),

  /** Provider: what a package can use — my specialties and emirates. */
  options: actorProcedure.query(async ({ ctx }) => {
    const p = ctx.actor.serviceProvider;
    if (!p) return { categories: [], emirates: [], verified: false, busyUntil: null };
    const d = db();
    const cats = await d.select({ id: s.categories.id, nameAr: s.categories.nameAr, nameEn: s.categories.nameEn }).from(s.providerCategories).innerJoin(s.categories, eq(s.categories.id, s.providerCategories.categoryId)).where(eq(s.providerCategories.providerProfileId, p.id)).orderBy(asc(s.categories.nameEn));
    return { categories: cats, emirates: await providerAreas(d, p.id), verified: p.verificationStatus === "verified", busyUntil: p.busyUntil };
  }),

  save: actorProcedure.input(packageInput).mutation(async ({ ctx, input }) => {
    const a = ctx.actor;
    const p = packageOwner(a);
    const d = db();
    const spec = (await d.select({ id: s.providerCategories.id }).from(s.providerCategories).where(and(eq(s.providerCategories.providerProfileId, p.id), eq(s.providerCategories.categoryId, input.categoryId))).limit(1))[0];
    if (!spec) throw badRequest("Choose one of your own specialties for this package");
    const areas = await providerAreas(d, p.id);
    if (input.emirates.some((e) => !areas.includes(e))) throw badRequest("A package can only cover emirates you serve");
    if (D(input.price).lte(0)) throw badRequest("The price must be greater than zero");
    const vals = {
      categoryId: input.categoryId, title: input.title, description: input.description, includes: input.includes || null, price: input.price, unitLabel: input.unitLabel || null,
      maxUnits: input.maxUnits, durationDays: input.durationDays ?? null, warrantyMonths: input.warrantyMonths ?? null, emirates: [...new Set(input.emirates)] as object,
    };
    let id = input.id;
    if (id) {
      const cur = (await d.select().from(s.servicePackages).where(and(eq(s.servicePackages.id, id), eq(s.servicePackages.providerProfileId, p.id))).limit(1))[0];
      if (!cur) throw notFound("Package");
      if (cur.status === "archived") throw badRequest("An archived package cannot be edited");
      await d.update(s.servicePackages).set(vals).where(eq(s.servicePackages.id, id));
    } else {
      const n = (await d.select({ id: s.servicePackages.id }).from(s.servicePackages).where(and(eq(s.servicePackages.providerProfileId, p.id), sql`${s.servicePackages.status} <> 'archived'`))).length;
      if (n >= MAX_PACKAGES) throw badRequest(`Up to ${MAX_PACKAGES} packages`);
      id = newId();
      await d.insert(s.servicePackages).values({ id, packageNo: await nextDocNo(d, "LAB-PKG"), providerProfileId: p.id, providerUserId: a.user.id, status: "active", ...vals });
    }
    await audit(d, { actorUserId: a.user.id, actorRole: actorLabel(a), action: input.id ? "package.update" : "package.create", entityType: "service_package", entityId: id, after: { title: input.title, price: input.price } });
    return { id };
  }),

  setStatus: actorProcedure.input(z.object({ id: z.string().max(26), status: z.enum(["active", "paused", "archived"]) })).mutation(async ({ ctx, input }) => {
    const a = ctx.actor;
    const p = packageOwner(a);
    const d = db();
    const cur = (await d.select().from(s.servicePackages).where(and(eq(s.servicePackages.id, input.id), eq(s.servicePackages.providerProfileId, p.id))).limit(1))[0];
    if (!cur) throw notFound("Package");
    if (cur.status === "archived") throw badRequest("An archived package stays archived");
    await d.update(s.servicePackages).set({ status: input.status }).where(eq(s.servicePackages.id, cur.id));
    await audit(d, { actorUserId: a.user.id, actorRole: actorLabel(a), action: `package.${input.status}`, entityType: "service_package", entityId: cur.id });
    return { ok: true };
  }),

  /** Anyone: active packages of active, verified providers with a published page (optionally by service and emirate). */
  browse: optionalActorProcedure.input(z.object({ categoryId: z.string().max(26).optional(), emirateCode: z.string().max(8).optional(), q: z.string().trim().max(100).optional(), limit: z.number().int().min(1).max(60).default(30) })).query(async ({ input }) => {
    const d = db();
    const conds = [eq(s.servicePackages.status, "active"), publicWhere()];
    if (input.categoryId) {
      const cat = (await d.select({ path: s.categories.path }).from(s.categories).where(eq(s.categories.id, input.categoryId)).limit(1))[0];
      if (cat) conds.push(sql`${s.servicePackages.categoryId} IN (SELECT id FROM categories WHERE id = ${input.categoryId} OR path LIKE ${cat.path + ".%"})`);
    }
    if (input.q) conds.push(sql`(${s.servicePackages.title} LIKE ${"%" + input.q + "%"} OR ${s.servicePackages.description} LIKE ${"%" + input.q + "%"})`);
    const rows = await d.select({ pkg: s.servicePackages, prov: { id: s.providerProfiles.id, displayName: s.providerProfiles.displayName, ratingSum: s.providerProfiles.ratingSum, reviewCount: s.providerProfiles.reviewCount, completedCount: s.providerProfiles.completedCount, busyUntil: s.providerProfiles.busyUntil } })
      .from(s.servicePackages).innerJoin(s.providerProfiles, eq(s.providerProfiles.id, s.servicePackages.providerProfileId))
      .where(and(...conds)).orderBy(desc(s.servicePackages.ordersCount), desc(s.servicePackages.createdAt)).limit(200);
    const areas = rows.length ? await d.select({ p: s.serviceAreas.providerProfileId, e: s.serviceAreas.emirateCode }).from(s.serviceAreas).where(inArray(s.serviceAreas.providerProfileId, [...new Set(rows.map((r) => r.prov.id))])) : [];
    const cats = rows.length ? await d.select({ id: s.categories.id, nameAr: s.categories.nameAr, nameEn: s.categories.nameEn }).from(s.categories).where(inArray(s.categories.id, [...new Set(rows.map((r) => r.pkg.categoryId))])) : [];
    const now = Date.now();
    return rows
      .map((r) => {
        const own = (r.pkg.emirates as string[] | null) ?? [];
        const emirates = own.length ? own : areas.filter((x) => x.p === r.prov.id).map((x) => x.e);
        return { ...publicPackage(r.pkg), emirates, category: cats.find((c) => c.id === r.pkg.categoryId) ?? null, provider: { id: r.prov.id, name: r.prov.displayName, rating: r.prov.reviewCount ? Math.round((r.prov.ratingSum / r.prov.reviewCount) * 10) / 10 : null, reviewCount: r.prov.reviewCount, completedCount: r.prov.completedCount, busy: isBusy(r.prov.busyUntil, now) } };
      })
      .filter((x) => !input.emirateCode || x.emirates.includes(input.emirateCode))
      .slice(0, input.limit);
  }),

  /** Anyone: one active package with its provider (for the order page). */
  get: optionalActorProcedure.input(z.object({ id: z.string().max(26) })).query(async ({ input }) => {
    const d = db();
    const row = (await d.select({ pkg: s.servicePackages, prov: s.providerProfiles }).from(s.servicePackages).innerJoin(s.providerProfiles, eq(s.providerProfiles.id, s.servicePackages.providerProfileId)).where(and(eq(s.servicePackages.id, input.id), publicWhere())).limit(1))[0];
    if (!row || row.pkg.status !== "active") return null;
    const cat = (await d.select({ id: s.categories.id, nameAr: s.categories.nameAr, nameEn: s.categories.nameEn }).from(s.categories).where(eq(s.categories.id, row.pkg.categoryId)).limit(1))[0] ?? null;
    const tax = await standardTaxRate(d);
    return {
      ...publicPackage(row.pkg), emirates: await servedEmirates(d, row.pkg), category: cat, vatRatePct: tax.rate,
      provider: { id: row.prov.id, name: row.prov.displayName, rating: row.prov.reviewCount ? Math.round((row.prov.ratingSum / row.prov.reviewCount) * 10) / 10 : null, reviewCount: row.prov.reviewCount, completedCount: row.prov.completedCount, busyUntil: isBusy(row.prov.busyUntil) ? row.prov.busyUntil : null },
    };
  }),

  /**
   * Client: order a package. Creates the request (marked with the package), the provider's offer at the package price
   * and the award in one go; returns the project, or the approval it waits for in a company with award rules.
   */
  order: actorProcedure.input(orderInput).mutation(async ({ ctx, input }) => {
    const a = ctx.actor;
    rateLimit(`package-order:${a.user.id}`, 20, 3600_000);
    return db().transaction((tx) => orderPackageTx(tx, a, input));
  }),
});
