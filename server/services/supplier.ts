/**
 * Merchant & supplier workspace.
 *
 * A supplier is an organization of type "supplier". Its staff are the organization's members; what each
 * member may do comes from their existing org role (see SUPPLIER_CAPABILITIES). Competition on buyer requests
 * and auctions reuses the provider machinery: the supplier's provider profile (businessType "supplier",
 * orgId = the supplier org) quotes and bids anonymously like any provider, and awarded work becomes a
 * project ("sales order") with the existing contract, delivery, invoice, payment and refund flows.
 *
 * This module adds what a merchant needs on top: catalog with prices and quantity breaks, warehouses,
 * an append-only stock ledger, dispatch of goods against orders, goods returns, and sales reports.
 */
import { withOwner } from "./projectOwner";
import { LOSS_INSIGHT_DAYS, tallyLossReasons } from "../../shared/lossReasons";
import { canonicalIds } from "./catalogLinks";
import { TRPCError } from "@trpc/server";
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import * as s from "../../drizzle/schema";
import { router } from "../_core/trpc";
import { actorProcedure, audit, badRequest, db, forbidden, isDup, merchantSlot, newId, notFound, notify, rateLimit, type Actor, type DbOrTx, textMatch } from "./core";
import { SUPPLIER_RETURN_SM, type SupplierReturnStatus } from "../domain/statemachine";
import { moveStatus } from "./transitions";
import { assertMayOwn, businessFrom } from "./accountLimits";
import { syncDerivedVerification } from "./verification";
import { assertNewBusinessRequirements, assertNoDuplicateOrg, companyProfileFields, companyProfileValues } from "./companyProfile";
import Dec from "decimal.js";
import { D, round2, round4 } from "../domain/money";
import { nextAccountNo, nextDocNo } from "../domain/docnum";
import { supplierCan, SUPPLIER_CAPABILITIES, type SupplierCapability } from "../domain/permissions";
import type { OrgRole } from "../domain/constants";
import { invalidateMatchCache } from "./requests";
import { partyAccess } from "./deals";
import { issueReturnCredits } from "./credits";

const decimalInput = z.string().trim().regex(/^\d{1,14}(\.\d{1,4})?$/, "Must be a non-negative decimal with up to 4 places");
const signedDecimal = z.string().trim().regex(/^-?\d{1,14}(\.\d{1,4})?$/, "Must be a decimal with up to 4 places");
const orgIdInput = z.string().max(26).optional();
const id26 = z.string().max(26);
const emirate = z.string().max(8);

/* --------------------------------------------------------------- access */

export type SupplierMembership = { orgId: string; role: OrgRole; org: typeof s.organizations.$inferSelect };

export function supplierMemberships(actor: Actor): SupplierMembership[] {
  return actor.memberships.filter((m) => m.org.type === "supplier").map((m) => ({ orgId: m.orgId, role: m.role, org: m.org }));
}

/** Resolves the supplier org for this call (the given one, else the first) and checks the capability. */
export function supplierAccess(actor: Actor, cap: SupplierCapability, orgId?: string | null): SupplierMembership {
  const list = supplierMemberships(actor);
  const m = orgId ? list.find((x) => x.orgId === orgId) : list[0];
  if (!m) throw orgId ? notFound("Supplier organization") : forbidden("A supplier organization is required");
  if (m.org.status !== "active") throw forbidden("This supplier organization is suspended");
  if (!supplierCan(m.role, cap)) throw forbidden(`Your role (${m.role}) cannot perform this action`);
  return m;
}

async function ownedProduct(tx: DbOrTx, orgId: string, productId: string) {
  const product = (await tx.select().from(s.supplierProducts).where(and(eq(s.supplierProducts.id, productId), eq(s.supplierProducts.orgId, orgId))).limit(1))[0];
  if (!product) throw notFound("Product");
  return product;
}

async function ownedWarehouse(tx: DbOrTx, orgId: string, warehouseId: string) {
  const w = (await tx.select().from(s.supplierWarehouses).where(and(eq(s.supplierWarehouses.id, warehouseId), eq(s.supplierWarehouses.orgId, orgId))).limit(1))[0];
  if (!w) throw notFound("Warehouse");
  return w;
}

const rows = <T>(r: unknown) => (r as [T[]])[0] ?? [];
const num = (v: unknown) => Number(v ?? 0);

/* ------------------------------------------------------------ stock ledger */

type StockChange = {
  orgId: string;
  productId: string;
  warehouseId: string;
  type: (typeof s.supplierStockMovements.$inferInsert)["type"];
  quantityDelta?: string;
  reservedDelta?: string;
  reason?: string | null;
  refType?: string | null;
  refId?: string | null;
  userId: number;
};

/**
 * The only way stock changes: locks the balance row, refuses to go below zero (or reserve more than is on hand),
 * updates the balance and appends a movement. Must run inside a transaction.
 */
export async function applyStock(tx: DbOrTx, c: StockChange) {
  const w = await ownedWarehouse(tx, c.orgId, c.warehouseId);
  let inv = (await tx.select().from(s.supplierInventory).where(and(eq(s.supplierInventory.productId, c.productId), eq(s.supplierInventory.warehouseId, w.id))).for("update").limit(1))[0];
  if (!inv) {
    // A legacy row may exist under the same label without a warehouse id: adopt it instead of duplicating.
    inv = (await tx.select().from(s.supplierInventory).where(and(eq(s.supplierInventory.productId, c.productId), eq(s.supplierInventory.warehouseLabel, w.code))).for("update").limit(1))[0];
    if (inv) await tx.update(s.supplierInventory).set({ warehouseId: w.id }).where(eq(s.supplierInventory.id, inv.id));
  }
  if (!inv) {
    const id = newId();
    await tx.insert(s.supplierInventory).values({ id, orgId: c.orgId, productId: c.productId, warehouseLabel: w.code, warehouseId: w.id, quantity: "0", reservedQuantity: "0", reorderPoint: "0" });
    inv = (await tx.select().from(s.supplierInventory).where(eq(s.supplierInventory.id, id)).for("update").limit(1))[0]!;
  }
  const qty = D(inv.quantity).plus(c.quantityDelta ?? 0);
  const reserved = D(inv.reservedQuantity).plus(c.reservedDelta ?? 0);
  if (qty.lt(0)) throw badRequest(`Not enough stock in ${w.name}: ${round4(inv.quantity)} on hand`);
  if (reserved.lt(0)) throw badRequest("Cannot release more than is reserved");
  if (reserved.gt(qty)) throw badRequest(`Not enough free stock in ${w.name}: ${round4(D(inv.quantity).minus(inv.reservedQuantity))} available`);
  await tx.update(s.supplierInventory).set({ quantity: round4(qty), reservedQuantity: round4(reserved) }).where(eq(s.supplierInventory.id, inv.id));
  // a change of nothing is not a movement: the stock ledger lists only real changes (B16)
  if (D(c.quantityDelta ?? 0).isZero() && D(c.reservedDelta ?? 0).isZero()) return { inventoryId: inv.id, quantity: round4(qty), reserved: round4(reserved) };
  await tx.insert(s.supplierStockMovements).values({ id: newId(), orgId: c.orgId, productId: c.productId, inventoryId: inv.id, warehouseId: w.id, type: c.type, quantityDelta: round4(c.quantityDelta ?? 0), reservedDelta: round4(c.reservedDelta ?? 0), balanceAfter: round4(qty), reason: c.reason ?? null, refType: c.refType ?? null, refId: c.refId ?? null, userId: c.userId });
  return { inventoryId: inv.id, quantity: round4(qty), reserved: round4(reserved) };
}

/* ------------------------------------------------------ quote integration */

/**
 * Quote lines may reference catalog products. The products must belong to a supplier org the quoting user
 * belongs to (with sales rights) and be active. Called by quotes.saveDraft / submitRevision.
 */
export async function assertQuotableProducts(tx: DbOrTx, actor: Actor, productIds: string[]) {
  const ids = [...new Set(productIds.filter(Boolean))];
  if (!ids.length) return;
  const orgIds = supplierMemberships(actor).filter((m) => supplierCan(m.role, "sales.manage") && m.org.status === "active").map((m) => m.orgId);
  if (!orgIds.length) throw forbidden("Only supplier staff with sales rights can quote catalog products");
  const found = await tx.select({ id: s.supplierProducts.id, status: s.supplierProducts.status }).from(s.supplierProducts).where(and(inArray(s.supplierProducts.id, ids), inArray(s.supplierProducts.orgId, orgIds)));
  if (found.length !== ids.length) throw badRequest("Unknown catalog product on a quote line");
  if (found.some((p) => p.status !== "active")) throw badRequest("Only active catalog products can be quoted");
}

/** Unit price for a quantity: the highest quantity break at or below it, else the list price. */
export function priceForQty(listPrice: string | null, tiers: Array<{ minQty: string; unitPrice: string }>, qty: string): string | null {
  const q = D(qty);
  const hit = [...tiers].filter((t) => D(t.minQty).lte(q)).sort((a, b) => D(b.minQty).cmp(D(a.minQty)))[0];
  return hit ? round4(hit.unitPrice) : listPrice === null ? null : round4(listPrice);
}

/* ---------------------------------------------------------------- inputs */

const productFields = {
  sku: z.string().trim().max(80).optional(),
  name: z.string().trim().min(2).max(240),
  description: z.string().trim().max(5000).optional(),
  categoryId: z.string().max(26).optional(),
  kind: z.enum(["product", "service"]).default("product"),
  unit: z.string().trim().min(1).max(32).default("unit"),
  minOrderQty: decimalInput.default("1"),
  leadTimeDays: z.number().int().min(0).max(3650).optional(),
  warrantyMonths: z.number().int().min(0).max(120).optional(),
  price: decimalInput.optional(),
  taxRatePct: z.string().trim().regex(/^\d{1,2}(\.\d{1,4})?$/).optional(),
  brand: z.string().trim().max(120).optional(),
  barcode: z.string().trim().max(64).optional(),
  status: z.enum(["draft", "active", "archived"]).optional(),
};

function productValues(input: Partial<{ [K in keyof typeof productFields]: unknown }> & Record<string, unknown>) {
  return {
    sku: (input.sku as string) || null,
    name: input.name as string,
    description: (input.description as string) || null,
    categoryId: (input.categoryId as string) || null,
    kind: input.kind as "product" | "service",
    unit: input.unit as string,
    minOrderQty: input.minOrderQty as string,
    leadTimeDays: (input.leadTimeDays as number | undefined) ?? null,
    warrantyMonths: (input.warrantyMonths as number | undefined) ?? null,
    price: (input.price as string | undefined) ?? null,
    taxRatePct: (input.taxRatePct as string | undefined) ?? null,
    brand: (input.brand as string) || null,
    barcode: (input.barcode as string) || null,
  };
}

/** Checks the category and returns the service products are filed under: a catalog link resolves to its canonical service. */
async function assertCategory(tx: DbOrTx, categoryId?: string): Promise<string | undefined> {
  if (!categoryId) return categoryId;
  const c = (await tx.select({ id: s.categories.id, canonicalId: s.categories.canonicalId }).from(s.categories).where(eq(s.categories.id, categoryId)).limit(1))[0];
  if (!c) throw badRequest("Unknown category");
  return c.canonicalId ?? c.id;
}

const ORDER_OPEN = ["awaiting_confirmation", "scheduled", "in_progress", "awaiting_acceptance"] as const;

/** Ordered lines of a supplier order (the awarded quotation's items) with dispatched and returned quantities. */
export async function orderLines(tx: DbOrTx, project: typeof s.projects.$inferSelect) {
  const award = (await tx.select().from(s.awards).where(eq(s.awards.id, project.awardId)).limit(1))[0];
  if (!award) return [];
  const items = await tx.select().from(s.quotationItems).where(and(eq(s.quotationItems.quotationId, award.quotationId), eq(s.quotationItems.isAlternative, false))).orderBy(asc(s.quotationItems.sortOrder));
  const moves = await tx.select({ productId: s.supplierStockMovements.productId, type: s.supplierStockMovements.type, q: sql<string>`SUM(${s.supplierStockMovements.quantityDelta})` }).from(s.supplierStockMovements).where(and(eq(s.supplierStockMovements.refType, "project"), eq(s.supplierStockMovements.refId, project.id))).groupBy(s.supplierStockMovements.productId, s.supplierStockMovements.type);
  const dispatched = (pid: string | null) => (pid ? D(moves.filter((m) => m.productId === pid && m.type === "shipment").reduce((a, m) => a.plus(m.q ?? 0), D(0))).abs() : D(0));
  return items.map((i) => ({ id: i.id, supplierProductId: i.supplierProductId, description: i.description, unit: i.unit, quantity: round4(i.quantity), unitPrice: round4(i.unitPrice), lineNet: round2(i.lineNet), lineTotal: round2(i.lineTotal), dispatched: round4(dispatched(i.supplierProductId)) }));
}

/**
 * W1 (owner rules, 26 Dec 2026): what each order line may still be returned, decided in the server only.
 * received = what was dispatched from stock for the line, or the whole ordered quantity once the buyer accepted a
 * full delivery receipt (the only receipt source there is; no new table). returnable = received − every earlier
 * return of the line that is still requested, approved, received or closed (rejected ones free the quantity again).
 * Text lines (no catalog product) follow the same rules: without an accepted full delivery nothing is received.
 */
type ReturnItem = { lineId?: string | null; productId?: string | null; description: string; quantity: string; unitPrice?: string | null };
export async function returnableLines(tx: DbOrTx, project: typeof s.projects.$inferSelect) {
  const lines = await orderLines(tx, project);
  const fullDelivery = (await tx.select({ id: s.deliveryReceipts.id }).from(s.deliveryReceipts)
    .where(and(eq(s.deliveryReceipts.projectId, project.id), eq(s.deliveryReceipts.status, "accepted"), sql`${s.deliveryReceipts.type} <> 'partial_delivery'`)).limit(1)).length > 0;
  const prior = await tx.select({ items: s.supplierReturns.items }).from(s.supplierReturns)
    .where(and(eq(s.supplierReturns.projectId, project.id), inArray(s.supplierReturns.status, ["requested", "approved", "received", "closed"])));
  const norm = (t: string) => t.trim().toLowerCase();
  const lineOf = (it: ReturnItem) => (it.lineId ? lines.find((l) => l.id === it.lineId) : it.productId ? lines.find((l) => l.supplierProductId === it.productId) : lines.find((l) => !l.supplierProductId && norm(l.description) === norm(it.description))) ?? null;
  const used = new Map<string, Dec>();
  for (const r of prior) for (const it of (r.items ?? []) as ReturnItem[]) { const l = lineOf(it); if (l) used.set(l.id, (used.get(l.id) ?? D(0)).plus(it.quantity)); }
  return {
    lineOf,
    lines: lines.map((l) => {
      const received = fullDelivery ? D(l.quantity) : D(l.dispatched);
      const returned = used.get(l.id) ?? D(0);
      const returnable = Dec.max(received.minus(returned), 0);
      return { ...l, received: round4(received), returned: round4(returned), returnable: round4(returnable) };
    }),
  };
}

/* ---------------------------------------------------------------- router */

export const supplierRouter = router({
  /** Supplier organizations the user belongs to, with what they may do in each. */
  myOrgs: actorProcedure.query(({ ctx }) =>
    supplierMemberships(ctx.actor).map((m) => ({ orgId: m.orgId, name: m.org.name, nameAr: m.org.nameAr, nameEn: m.org.nameEn, role: m.role, status: m.org.status, verificationStatus: m.org.verificationStatus, capabilities: SUPPLIER_CAPABILITIES[m.role] ?? [] })),
  ),

  /**
   * Merchant sign-up: creates the supplier organization (caller = owner), a main warehouse, and — when the user
   * has no provider profile yet — the anonymous provider profile used to quote and bid on buyer requests.
   */
  register: actorProcedure
    .input(z.object({
      name: z.string().trim().min(2).max(200).optional(),
      legalName: z.string().trim().max(300).optional(),
      website: z.string().trim().max(300).optional(),
      ...companyProfileFields,
      emirateCode: emirate.optional(),
      /** The person's buyer company this merchant is opened from (company first, same licence). */
      fromOrgId: z.string().max(26).optional(),
      taxRegNo: z.string().trim().max(40).optional(),
      licenseNo: z.string().trim().max(60).optional(),
      licenseAuthority: z.string().trim().max(120).optional(),
      phone: z.string().trim().max(40).optional(),
      email: z.string().trim().email().max(320).optional(),
      categoryIds: z.array(id26).max(60).default([]),
      emirateCodes: z.array(emirate).max(10).default([]),
    }))
    .mutation(async ({ ctx, input }) => {
      const a = ctx.actor;
      // account limits, and the merchant comes from one of the person's buyer companies (same licence)
      const src = (await assertMayOwn(db(), a, "supplier", { fromOrgId: input.fromOrgId, licenseNo: input.licenseNo }))!;
      input = { ...input, ...businessFrom(src) };
      assertNewBusinessRequirements(input);
      const emirateCode = input.emirateCode!;
      // every merchant competes with its own profile (separate from the person's service-provider account): it needs what it supplies
      if (!input.categoryIds.length) throw badRequest("Choose at least one category you supply");
      rateLimit(`org-create:${a.user.id}`, 5, 3600_000);
      const d = db();
      if (input.categoryIds.length) {
        const found = await d.select({ id: s.categories.id }).from(s.categories).where(inArray(s.categories.id, [...new Set(input.categoryIds)]));
        if (found.length !== new Set(input.categoryIds).size) throw badRequest("Unknown category");
      }
      const profile = companyProfileValues(input, { isCreate: true });
      const orgId = newId();
      let providerProfileCreated = false;
      await d.transaction(async (tx) => {
        await assertNoDuplicateOrg(tx, { type: "supplier", licenseNo: input.licenseNo, taxRegNo: input.taxRegNo });
        await tx.insert(s.organizations).values({ id: orgId, orgNo: await nextAccountNo(tx as never), ...profile, legalName: input.legalName ?? null, type: "supplier", sourceOrgId: src.id, countryCode: "AE", emirateCode: input.emirateCode, taxRegNo: input.taxRegNo || null, email: input.email ?? null, phone: input.phone ?? null, website: input.website || null, createdByUserId: a.user.id });
        await tx.insert(s.organizationMembers).values({ id: newId(), orgId, userId: a.user.id, orgRole: "owner", status: "active", acceptedAt: new Date(), invitedByUserId: a.user.id });
        await tx.insert(s.userRoles).values({ id: newId(), userId: a.user.id, role: "supplier", orgId, status: "active" });
        await tx.insert(s.supplierWarehouses).values({ id: newId(), orgId, code: "MAIN", name: "المستودع الرئيسي / Main warehouse", emirateCode });
        {
          const pid = newId();
          await tx.insert(s.providerProfiles).values({ id: pid, providerNo: await nextAccountNo(tx as never), userId: a.user.id, slot: merchantSlot(orgId), displayName: profile.name, legalName: input.legalName ?? profile.nameEn ?? null, businessType: "supplier", orgId, licenseNo: input.licenseNo ?? null, licenseAuthority: input.licenseAuthority ?? null, onboardedAt: new Date() });
          for (const cid of await canonicalIds(tx, input.categoryIds)) await tx.insert(s.providerCategories).values({ id: newId(), providerProfileId: pid, categoryId: cid });
          for (const code of new Set(input.emirateCodes.length ? input.emirateCodes : [emirateCode])) await tx.insert(s.serviceAreas).values({ id: newId(), providerProfileId: pid, emirateCode: code });
          providerProfileCreated = true;
        }
        await audit(tx, { actorUserId: a.user.id, actorRole: "supplier", action: "supplier.register", entityType: "organization", entityId: orgId, after: { name: profile.name, providerProfileCreated } });
      });
      // verification once: the merchant and its competition profile take the company's verification
      await syncDerivedVerification(d, src.id);
      if (providerProfileCreated) invalidateMatchCache();
      return { orgId, providerProfileCreated };
    }),

  dashboard: actorProcedure.input(z.object({ orgId: orgIdInput }).optional()).query(async ({ ctx, input }) => {
    const m = supplierAccess(ctx.actor, "supplier.view", input?.orgId);
    const orgId = m.orgId;
    const d = db();
    const canFinance = supplierCan(m.role, "finance.view");
    const [prod] = rows<{ products: number; activeProducts: number }>(await d.execute(sql`SELECT COUNT(*) AS products, SUM(CASE WHEN status='active' THEN 1 ELSE 0 END) AS activeProducts FROM supplier_products WHERE orgId=${orgId} AND status<>'archived'`));
    const [stock] = rows<{ lineCount: number; lowStock: number; stockValue: string }>(await d.execute(sql`
      SELECT COUNT(*) AS lineCount,
        SUM(CASE WHEN (i.quantity - i.reservedQuantity) <= i.reorderPoint THEN 1 ELSE 0 END) AS lowStock,
        COALESCE(SUM(i.quantity * COALESCE(p.price, 0)), 0) AS stockValue
      FROM supplier_inventory i JOIN supplier_products p ON p.id = i.productId
      WHERE i.orgId=${orgId} AND p.status<>'archived'`));
    const [quotes] = rows<{ active: number; won: number; lost: number }>(await d.execute(sql`SELECT SUM(CASE WHEN status IN ('submitted','revised','shortlisted') THEN 1 ELSE 0 END) AS active, SUM(CASE WHEN status='accepted' THEN 1 ELSE 0 END) AS won, SUM(CASE WHEN status IN ('rejected','expired') THEN 1 ELSE 0 END) AS lost FROM quotations WHERE providerOrgId=${orgId}`));
    const [orders] = rows<{ open: number; completed: number }>(await d.execute(sql`SELECT SUM(CASE WHEN status IN ('awaiting_confirmation','scheduled','in_progress','awaiting_acceptance') THEN 1 ELSE 0 END) AS open, SUM(CASE WHEN status='completed' THEN 1 ELSE 0 END) AS completed FROM projects WHERE providerOrgId=${orgId}`));
    const [money] = rows<{ revenue: string; outstanding: string }>(await d.execute(sql`SELECT COALESCE(SUM(amountPaid),0) AS revenue, COALESCE(SUM(CASE WHEN status IN ('issued','pending','partially_paid','overdue') THEN GREATEST(total - amountPaid - COALESCE((SELECT SUM(c.total) FROM invoices c WHERE c.creditForInvoiceId = invoices.id AND c.type = 'credit_note' AND c.status <> 'cancelled'),0), 0) ELSE 0 END),0) AS outstanding FROM invoices WHERE providerOrgId=${orgId} AND type IN ('invoice','payment_claim') AND status NOT IN ('draft','cancelled')`));
    const [rets] = rows<{ open: number }>(await d.execute(sql`SELECT COUNT(*) AS open FROM supplier_returns WHERE orgId=${orgId} AND status IN ('requested','approved')`));
    const lowList = rows<{ productId: string; name: string; warehouse: string; available: string; reorderPoint: string }>(await d.execute(sql`
      SELECT p.id AS productId, p.name, i.warehouseLabel AS warehouse, (i.quantity - i.reservedQuantity) AS available, i.reorderPoint
      FROM supplier_inventory i JOIN supplier_products p ON p.id=i.productId
      WHERE i.orgId=${orgId} AND p.status='active' AND (i.quantity - i.reservedQuantity) <= i.reorderPoint
      ORDER BY (i.quantity - i.reservedQuantity) ASC LIMIT 8`));
    const recentOrders = await d.select({ id: s.projects.id, projectNo: s.projects.projectNo, title: s.projects.title, status: s.projects.status, createdAt: s.projects.createdAt }).from(s.projects).where(eq(s.projects.providerOrgId, orgId)).orderBy(desc(s.projects.createdAt)).limit(5);
    const won = num(quotes?.won), lost = num(quotes?.lost);
    const lostRows = await d.select({ r: s.quotations.lossReasons }).from(s.quotations).where(and(eq(s.quotations.providerOrgId, orgId), eq(s.quotations.status, "rejected"), sql`${s.quotations.decidedAt} >= ${new Date(Date.now() - LOSS_INSIGHT_DAYS * 86_400_000)}`, sql`${s.quotations.decisionReason} = 'Another offer was selected'`));
    return {
      /** Why this merchant's offers lost to another offer recently (buyer-chosen codes, never identities), as on the provider dashboard. */
      lossInsights: { days: LOSS_INSIGHT_DAYS, ...tallyLossReasons(lostRows.map((x) => x.r)) },
      orgId,
      orgName: m.org.name,
      role: m.role,
      capabilities: SUPPLIER_CAPABILITIES[m.role] ?? [],
      verificationStatus: m.org.verificationStatus,
      hasProviderProfile: ctx.actor.providers.some((p) => p.slot === merchantSlot(orgId)),
      providerVerification: ctx.actor.providers.find((p) => p.slot === merchantSlot(orgId))?.verificationStatus ?? null,
      products: num(prod?.products),
      activeProducts: num(prod?.activeProducts),
      inventoryLines: num(stock?.lineCount),
      lowStock: num(stock?.lowStock),
      stockValue: canFinance ? round2(stock?.stockValue ?? 0) : null,
      activeQuotes: num(quotes?.active),
      won,
      lost,
      winRate: won + lost ? Math.round((won / (won + lost)) * 1000) / 10 : null,
      openOrders: num(orders?.open),
      completedOrders: num(orders?.completed),
      revenue: canFinance ? round2(money?.revenue ?? 0) : null,
      outstanding: canFinance ? round2(money?.outstanding ?? 0) : null,
      openReturns: num(rets?.open),
      lowStockItems: lowList.map((r) => ({ ...r, available: round4(r.available), reorderPoint: round4(r.reorderPoint) })),
      recentOrders,
    };
  }),

  /* ------------------------------------------------------------ catalog */

  list: actorProcedure.input(z.object({ orgId: orgIdInput, status: z.enum(["all", "draft", "active", "archived"]).default("all"), q: z.string().trim().max(120).optional(), page: z.number().int().min(1).default(1), pageSize: z.number().int().min(1).max(100).default(25) })).query(async ({ ctx, input }) => {
    const { orgId } = supplierAccess(ctx.actor, "supplier.view", input.orgId);
    const conditions = [eq(s.supplierProducts.orgId, orgId)];
    if (input.status !== "all") conditions.push(eq(s.supplierProducts.status, input.status));
    if (input.q) conditions.push(sql`(${textMatch(input.q, s.supplierProducts.name, s.supplierProducts.sku)} OR ${s.supplierProducts.barcode} = ${input.q})`);
    const d = db();
    const where = and(...conditions);
    const [items, countRows] = await Promise.all([
      d.select().from(s.supplierProducts).where(where).orderBy(desc(s.supplierProducts.updatedAt)).limit(input.pageSize).offset((input.page - 1) * input.pageSize),
      d.select({ total: sql<number>`COUNT(*)` }).from(s.supplierProducts).where(where),
    ]);
    const ids = items.map((item) => item.id);
    const [inventory, tiers] = ids.length
      ? await Promise.all([
          d.select().from(s.supplierInventory).where(and(eq(s.supplierInventory.orgId, orgId), inArray(s.supplierInventory.productId, ids))),
          d.select().from(s.supplierPriceTiers).where(and(eq(s.supplierPriceTiers.orgId, orgId), inArray(s.supplierPriceTiers.productId, ids))).orderBy(asc(s.supplierPriceTiers.minQty)),
        ])
      : [[], []];
    return {
      items: items.map((item) => {
        const inv = inventory.filter((line) => line.productId === item.id);
        const onHand = inv.reduce((acc, l) => acc.plus(l.quantity), D(0));
        const reserved = inv.reduce((acc, l) => acc.plus(l.reservedQuantity), D(0));
        return { ...item, inventory: inv, tiers: tiers.filter((t) => t.productId === item.id), onHand: round4(onHand), available: round4(onHand.minus(reserved)) };
      }),
      total: num(countRows[0]?.total),
      page: input.page,
      pageSize: input.pageSize,
    };
  }),

  create: actorProcedure.input(z.object({ orgId: orgIdInput, ...productFields })).mutation(async ({ ctx, input }) => {
    const { orgId } = supplierAccess(ctx.actor, "catalog.manage", input.orgId);
    if (input.price !== undefined) supplierAccess(ctx.actor, "pricing.manage", orgId);
    rateLimit(`supplier-product-create:${ctx.actor.user.id}`, 100, 3600_000);
    const d = db();
    input = { ...input, categoryId: await assertCategory(d, input.categoryId) };
    const id = newId();
    await d.insert(s.supplierProducts).values({ id, orgId, createdByUserId: ctx.actor.user.id, ...productValues(input), status: input.status ?? "draft" });
    await audit(d, { actorUserId: ctx.actor.user.id, actorRole: "supplier", action: "supplier.product.create", entityType: "supplier_product", entityId: id, after: { orgId, kind: input.kind, price: input.price ?? null } });
    return { id };
  }),

  update: actorProcedure.input(z.object({ orgId: orgIdInput, id: id26, ...productFields })).mutation(async ({ ctx, input }) => {
    const { orgId } = supplierAccess(ctx.actor, "catalog.manage", input.orgId);
    const d = db();
    const before = await ownedProduct(d, orgId, input.id);
    const vals = productValues(input);
    const priceChanged = (before.price === null ? null : round4(before.price)) !== (vals.price === null ? null : round4(vals.price)) || (before.taxRatePct ?? null) !== (vals.taxRatePct === null ? null : round4(vals.taxRatePct));
    if (priceChanged) supplierAccess(ctx.actor, "pricing.manage", orgId);
    vals.categoryId = (await assertCategory(d, input.categoryId)) || null;
    await d.update(s.supplierProducts).set({ ...vals, ...(input.status ? { status: input.status } : {}) }).where(and(eq(s.supplierProducts.id, input.id), eq(s.supplierProducts.orgId, orgId)));
    await audit(d, { actorUserId: ctx.actor.user.id, actorRole: "supplier", action: "supplier.product.update", entityType: "supplier_product", entityId: input.id, before: { price: before.price, status: before.status }, after: { price: vals.price, status: input.status ?? before.status } });
    return { ok: true };
  }),

  setStatus: actorProcedure.input(z.object({ orgId: orgIdInput, id: id26, status: z.enum(["draft", "active", "archived"]) })).mutation(async ({ ctx, input }) => {
    const { orgId } = supplierAccess(ctx.actor, "catalog.manage", input.orgId);
    const d = db();
    const before = await ownedProduct(d, orgId, input.id);
    await d.update(s.supplierProducts).set({ status: input.status }).where(and(eq(s.supplierProducts.id, input.id), eq(s.supplierProducts.orgId, orgId)));
    await audit(d, { actorUserId: ctx.actor.user.id, actorRole: "supplier", action: "supplier.product.status", entityType: "supplier_product", entityId: input.id, before: { status: before.status }, after: { status: input.status } });
    return { ok: true };
  }),

  setPriceTiers: actorProcedure.input(z.object({ orgId: orgIdInput, productId: id26, tiers: z.array(z.object({ minQty: decimalInput, unitPrice: decimalInput })).max(10) })).mutation(async ({ ctx, input }) => {
    const { orgId } = supplierAccess(ctx.actor, "pricing.manage", input.orgId);
    const keys = input.tiers.map((t) => round4(t.minQty));
    if (new Set(keys).size !== keys.length) throw badRequest("Each quantity break must be different");
    if (input.tiers.some((t) => D(t.minQty).lte(0))) throw badRequest("Quantity breaks start above zero");
    const d = db();
    await d.transaction(async (tx) => {
      await ownedProduct(tx, orgId, input.productId);
      await tx.delete(s.supplierPriceTiers).where(and(eq(s.supplierPriceTiers.productId, input.productId), eq(s.supplierPriceTiers.orgId, orgId)));
      for (const t of input.tiers) await tx.insert(s.supplierPriceTiers).values({ id: newId(), orgId, productId: input.productId, minQty: round4(t.minQty), unitPrice: round4(t.unitPrice) });
      await audit(tx, { actorUserId: ctx.actor.user.id, actorRole: "supplier", action: "supplier.price_tiers.set", entityType: "supplier_product", entityId: input.productId, after: { tiers: input.tiers } });
    });
    return { ok: true };
  }),

  /** Active products with prices and free stock, for filling quote lines. */
  catalogForQuote: actorProcedure.input(z.object({ q: z.string().trim().max(120).optional() }).optional()).query(async ({ ctx, input }) => {
    const orgIds = supplierMemberships(ctx.actor).filter((m) => supplierCan(m.role, "sales.manage") && m.org.status === "active").map((m) => m.orgId);
    if (!orgIds.length) return [];
    const d = db();
    const conds = [inArray(s.supplierProducts.orgId, orgIds), eq(s.supplierProducts.status, "active")];
    if (input?.q) conds.push(textMatch(input.q, s.supplierProducts.name, s.supplierProducts.sku));
    const products = await d.select().from(s.supplierProducts).where(and(...conds)).orderBy(asc(s.supplierProducts.name)).limit(200);
    const ids = products.map((p) => p.id);
    if (!ids.length) return [];
    const [tiers, inv] = await Promise.all([
      d.select().from(s.supplierPriceTiers).where(inArray(s.supplierPriceTiers.productId, ids)).orderBy(asc(s.supplierPriceTiers.minQty)),
      d.select({ productId: s.supplierInventory.productId, free: sql<string>`SUM(${s.supplierInventory.quantity} - ${s.supplierInventory.reservedQuantity})` }).from(s.supplierInventory).where(inArray(s.supplierInventory.productId, ids)).groupBy(s.supplierInventory.productId),
    ]);
    return products.map((p) => ({ id: p.id, sku: p.sku, name: p.name, description: p.description, unit: p.unit, kind: p.kind, price: p.price, taxRatePct: p.taxRatePct, minOrderQty: p.minOrderQty, leadTimeDays: p.leadTimeDays, warrantyMonths: p.warrantyMonths, tiers: tiers.filter((t) => t.productId === p.id).map((t) => ({ minQty: round4(t.minQty), unitPrice: round4(t.unitPrice) })), available: round4(inv.find((x) => x.productId === p.id)?.free ?? 0) }));
  }),

  /* ------------------------------------------------- warehouses & stock */

  warehouses: actorProcedure.input(z.object({ orgId: orgIdInput }).optional()).query(async ({ ctx, input }) => {
    const { orgId } = supplierAccess(ctx.actor, "supplier.view", input?.orgId);
    const d = db();
    const list = await d.select().from(s.supplierWarehouses).where(eq(s.supplierWarehouses.orgId, orgId)).orderBy(desc(s.supplierWarehouses.isActive), asc(s.supplierWarehouses.code));
    const totals = rows<{ warehouseId: string; lineCount: number; units: string }>(await d.execute(sql`SELECT warehouseId, COUNT(*) AS lineCount, COALESCE(SUM(quantity),0) AS units FROM supplier_inventory WHERE orgId=${orgId} AND warehouseId IS NOT NULL GROUP BY warehouseId`));
    return list.map((w) => ({ ...w, lines: num(totals.find((t) => t.warehouseId === w.id)?.lineCount), units: round4(totals.find((t) => t.warehouseId === w.id)?.units ?? 0) }));
  }),

  saveWarehouse: actorProcedure.input(z.object({ orgId: orgIdInput, id: id26.optional(), code: z.string().trim().min(1).max(40).regex(/^[A-Za-z0-9_-]+$/, "Use letters, digits, - or _"), name: z.string().trim().min(2).max(160), branchId: id26.optional(), emirateCode: emirate.optional(), city: z.string().trim().max(100).optional(), address: z.string().trim().max(500).optional(), isActive: z.boolean().default(true) })).mutation(async ({ ctx, input }) => {
    const { orgId } = supplierAccess(ctx.actor, "inventory.manage", input.orgId);
    const d = db();
    if (input.branchId) {
      const b = (await d.select({ id: s.branches.id }).from(s.branches).where(and(eq(s.branches.id, input.branchId), eq(s.branches.orgId, orgId))).limit(1))[0];
      if (!b) throw badRequest("Unknown branch");
    }
    const code = input.code.toUpperCase();
    const vals = { code, name: input.name, branchId: input.branchId ?? null, emirateCode: input.emirateCode ?? null, city: input.city ?? null, address: input.address ?? null, isActive: input.isActive };
    let id = input.id;
    try {
      await d.transaction(async (tx) => {
        if (id) {
          const before = await ownedWarehouse(tx, orgId, id);
          await tx.update(s.supplierWarehouses).set(vals).where(and(eq(s.supplierWarehouses.id, id), eq(s.supplierWarehouses.orgId, orgId)));
          // keep the balance rows' label in step with the warehouse code
          if (before.code !== code) await tx.update(s.supplierInventory).set({ warehouseLabel: code }).where(eq(s.supplierInventory.warehouseId, id));
        } else {
          id = newId();
          await tx.insert(s.supplierWarehouses).values({ id, orgId, ...vals });
        }
      });
    } catch (e) {
      if (isDup(e)) throw badRequest("Another warehouse already uses this code");
      throw e;
    }
    await audit(d, { actorUserId: ctx.actor.user.id, actorRole: "supplier", action: "supplier.warehouse.save", entityType: "supplier_warehouse", entityId: id!, after: vals });
    return { id: id! };
  }),

  /** Legacy-compatible: set the balance directly. Writes an adjustment movement for the difference. */
  setInventory: actorProcedure.input(z.object({ orgId: orgIdInput, productId: id26, warehouseId: id26.optional(), warehouseLabel: z.string().trim().min(1).max(120).default("MAIN"), quantity: decimalInput, reservedQuantity: decimalInput.default("0"), reorderPoint: decimalInput.default("0") })).mutation(async ({ ctx, input }) => {
    const { orgId } = supplierAccess(ctx.actor, "inventory.manage", input.orgId);
    if (D(input.reservedQuantity).gt(D(input.quantity))) throw badRequest("reservedQuantity cannot exceed quantity");
    const d = db();
    return d.transaction(async (tx) => {
      await ownedProduct(tx, orgId, input.productId);
      let w = input.warehouseId ? await ownedWarehouse(tx, orgId, input.warehouseId) : (await tx.select().from(s.supplierWarehouses).where(and(eq(s.supplierWarehouses.orgId, orgId), eq(s.supplierWarehouses.code, input.warehouseLabel.toUpperCase().slice(0, 40)))).limit(1))[0];
      if (!w) {
        const wid = newId();
        await tx.insert(s.supplierWarehouses).values({ id: wid, orgId, code: input.warehouseLabel.toUpperCase().replace(/[^A-Z0-9_-]+/g, "-").slice(0, 40) || "MAIN", name: input.warehouseLabel });
        w = (await tx.select().from(s.supplierWarehouses).where(eq(s.supplierWarehouses.id, wid)).limit(1))[0]!;
      }
      const cur = (await tx.select().from(s.supplierInventory).where(and(eq(s.supplierInventory.productId, input.productId), eq(s.supplierInventory.warehouseId, w.id))).limit(1))[0];
      const dq = D(input.quantity).minus(cur?.quantity ?? 0);
      const dr = D(input.reservedQuantity).minus(cur?.reservedQuantity ?? 0);
      // apply quantity first when increasing, reservations first when decreasing, so no intermediate state is invalid
      const r = dq.gte(0)
        ? (await applyStock(tx, { orgId, productId: input.productId, warehouseId: w.id, type: "adjustment", quantityDelta: round4(dq), reason: "Balance set", userId: ctx.actor.user.id }), await applyStock(tx, { orgId, productId: input.productId, warehouseId: w.id, type: dr.gte(0) ? "reservation" : "release", reservedDelta: round4(dr), reason: "Balance set", userId: ctx.actor.user.id }))
        : (await applyStock(tx, { orgId, productId: input.productId, warehouseId: w.id, type: dr.gte(0) ? "reservation" : "release", reservedDelta: round4(dr), reason: "Balance set", userId: ctx.actor.user.id }), await applyStock(tx, { orgId, productId: input.productId, warehouseId: w.id, type: "adjustment", quantityDelta: round4(dq), reason: "Balance set", userId: ctx.actor.user.id }));
      await tx.update(s.supplierInventory).set({ reorderPoint: round4(input.reorderPoint) }).where(eq(s.supplierInventory.id, r.inventoryId));
      await audit(tx, { actorUserId: ctx.actor.user.id, actorRole: "supplier", action: "supplier.inventory.set", entityType: "supplier_inventory", entityId: r.inventoryId, after: { productId: input.productId, warehouseId: w.id, quantity: input.quantity } });
      return { id: r.inventoryId };
    });
  }),

  /** Receive goods, adjust (signed), reserve or release stock. */
  moveStock: actorProcedure.input(z.object({ orgId: orgIdInput, productId: id26, warehouseId: id26, type: z.enum(["receipt", "adjustment", "reservation", "release"]), quantity: signedDecimal, reason: z.string().trim().min(2).max(300), reorderPoint: decimalInput.optional() })).mutation(async ({ ctx, input }) => {
    const { orgId } = supplierAccess(ctx.actor, "inventory.manage", input.orgId);
    const q = D(input.quantity);
    if (q.isZero()) throw badRequest("Quantity cannot be zero");
    if (input.type !== "adjustment" && q.lt(0)) throw badRequest("Use a positive quantity");
    const d = db();
    return d.transaction(async (tx) => {
      await ownedProduct(tx, orgId, input.productId);
      const change = input.type === "receipt" || input.type === "adjustment" ? { quantityDelta: round4(q) } : { reservedDelta: round4(input.type === "reservation" ? q : q.neg()) };
      const r = await applyStock(tx, { orgId, productId: input.productId, warehouseId: input.warehouseId, type: input.type, ...change, reason: input.reason, userId: ctx.actor.user.id });
      if (input.reorderPoint !== undefined) await tx.update(s.supplierInventory).set({ reorderPoint: round4(input.reorderPoint) }).where(eq(s.supplierInventory.id, r.inventoryId));
      return r;
    });
  }),

  transferStock: actorProcedure.input(z.object({ orgId: orgIdInput, productId: id26, fromWarehouseId: id26, toWarehouseId: id26, quantity: decimalInput, reason: z.string().trim().max(300).optional() })).mutation(async ({ ctx, input }) => {
    const { orgId } = supplierAccess(ctx.actor, "inventory.manage", input.orgId);
    if (input.fromWarehouseId === input.toWarehouseId) throw badRequest("Choose two different warehouses");
    if (D(input.quantity).lte(0)) throw badRequest("Quantity must be above zero");
    const d = db();
    return d.transaction(async (tx) => {
      await ownedProduct(tx, orgId, input.productId);
      const ref = newId();
      await applyStock(tx, { orgId, productId: input.productId, warehouseId: input.fromWarehouseId, type: "transfer_out", quantityDelta: round4(D(input.quantity).neg()), reason: input.reason ?? "Transfer", refType: "transfer", refId: ref, userId: ctx.actor.user.id });
      await applyStock(tx, { orgId, productId: input.productId, warehouseId: input.toWarehouseId, type: "transfer_in", quantityDelta: round4(input.quantity), reason: input.reason ?? "Transfer", refType: "transfer", refId: ref, userId: ctx.actor.user.id });
      return { ok: true, transferId: ref };
    });
  }),

  movements: actorProcedure.input(z.object({ orgId: orgIdInput, productId: id26.optional(), warehouseId: id26.optional(), page: z.number().int().min(1).default(1), pageSize: z.number().int().min(1).max(100).default(30) })).query(async ({ ctx, input }) => {
    const { orgId } = supplierAccess(ctx.actor, "supplier.view", input.orgId);
    const conds = [eq(s.supplierStockMovements.orgId, orgId)];
    if (input.productId) conds.push(eq(s.supplierStockMovements.productId, input.productId));
    if (input.warehouseId) conds.push(eq(s.supplierStockMovements.warehouseId, input.warehouseId));
    const d = db();
    const where = and(...conds);
    const [list, count] = await Promise.all([
      d.select({ m: s.supplierStockMovements, productName: s.supplierProducts.name, sku: s.supplierProducts.sku, warehouseCode: s.supplierWarehouses.code, userName: s.users.name })
        .from(s.supplierStockMovements)
        .leftJoin(s.supplierProducts, eq(s.supplierProducts.id, s.supplierStockMovements.productId))
        .leftJoin(s.supplierWarehouses, eq(s.supplierWarehouses.id, s.supplierStockMovements.warehouseId))
        .leftJoin(s.users, eq(s.users.id, s.supplierStockMovements.userId))
        .where(where).orderBy(desc(s.supplierStockMovements.createdAt)).limit(input.pageSize).offset((input.page - 1) * input.pageSize),
      d.select({ c: sql<number>`COUNT(*)` }).from(s.supplierStockMovements).where(where),
    ]);
    return { items: list.map((r) => ({ ...r.m, productName: r.productName, sku: r.sku, warehouseCode: r.warehouseCode, userName: r.userName })), total: num(count[0]?.c), page: input.page, pageSize: input.pageSize };
  }),

  /* ------------------------------------------------------------- orders */

  /** Sales orders = projects awarded to this supplier, with their product lines and dispatch progress. */
  orders: actorProcedure.input(z.object({ orgId: orgIdInput, status: z.enum(["open", "completed", "all"]).default("open") })).query(async ({ ctx, input }) => {
    const { orgId } = supplierAccess(ctx.actor, "supplier.view", input.orgId);
    const d = db();
    const conds = [eq(s.projects.providerOrgId, orgId)];
    if (input.status === "open") conds.push(inArray(s.projects.status, [...ORDER_OPEN]));
    if (input.status === "completed") conds.push(eq(s.projects.status, "completed"));
    const list = await d.select().from(s.projects).where(and(...conds)).orderBy(desc(s.projects.createdAt)).limit(100);
    const out = [];
    for (const p of list) {
      const lines = await orderLines(d, p);
      const priced = (p.priceSnapshot ?? {}) as { total?: string; currency?: string };
      out.push({ id: p.id, projectNo: p.projectNo, title: p.title, status: p.status, createdAt: p.createdAt, startDate: p.startDate, total: priced.total ?? null, currency: priced.currency ?? "AED", lines, fullyDispatched: lines.filter((l) => l.supplierProductId).every((l) => D(l.dispatched).gte(l.quantity)) });
    }
    return out;
  }),

  /** Dispatch goods for an order from a warehouse: writes shipment movements (partial dispatches allowed). */
  dispatch: actorProcedure.input(z.object({ orgId: orgIdInput, projectId: id26, warehouseId: id26, lines: z.array(z.object({ productId: id26, quantity: decimalInput })).min(1).max(100), note: z.string().trim().max(300).optional() })).mutation(async ({ ctx, input }) => {
    const { orgId } = supplierAccess(ctx.actor, "orders.fulfil", input.orgId);
    const d = db();
    return d.transaction(async (tx) => {
      const p = (await tx.select().from(s.projects).where(and(eq(s.projects.id, input.projectId), eq(s.projects.providerOrgId, orgId))).limit(1))[0];
      if (!p) throw notFound("Order");
      if (!["scheduled", "in_progress", "awaiting_confirmation"].includes(p.status)) throw badRequest(`The order is ${p.status}`);
      const lines = await orderLines(tx, p);
      for (const l of input.lines) {
        const ordered = lines.find((x) => x.supplierProductId === l.productId);
        if (!ordered) throw badRequest("This product is not on the order");
        if (D(l.quantity).lte(0)) throw badRequest("Quantity must be above zero");
        if (D(ordered.dispatched).plus(l.quantity).gt(ordered.quantity)) throw badRequest(`Cannot dispatch more than ordered for ${ordered.description}`);
        await applyStock(tx, { orgId, productId: l.productId, warehouseId: input.warehouseId, type: "shipment", quantityDelta: round4(D(l.quantity).neg()), reason: input.note ?? `Dispatch for ${p.projectNo}`, refType: "project", refId: p.id, userId: ctx.actor.user.id });
      }
      await notify(tx, withOwner(p, "buyer"), { type: "delivery.dispatched", titleAr: "تم شحن جزء من طلبك", titleEn: "Goods dispatched for your order", bodyAr: `شُحنت بضائع للطلب ${p.projectNo}.`, bodyEn: `Goods were dispatched for ${p.projectNo}.`, link: `/app/projects/${p.id}` });
      await audit(tx, { actorUserId: ctx.actor.user.id, actorRole: "supplier", action: "supplier.order.dispatch", entityType: "project", entityId: p.id, after: { warehouseId: input.warehouseId, lines: input.lines } });
      return { ok: true };
    });
  }),

  /* ------------------------------------------------------------ returns */

  /** Buyer side: whether a project is a goods order from a supplier, with what was dispatched (for returns). Never reveals more than the project already shows. */
  buyerOrderInfo: actorProcedure.input(z.object({ projectId: id26 })).query(async ({ ctx, input }) => {
    const d = db();
    const p = (await d.select().from(s.projects).where(eq(s.projects.id, input.projectId)).limit(1))[0];
    if (!p) throw notFound("Order");
    partyAccess(ctx.actor, { buyerUserId: p.buyerUserId, buyerOrgId: p.buyerOrgId, providerUserId: p.providerUserId, providerOrgId: p.providerOrgId }, "buyer");
    const org = p.providerOrgId ? (await d.select({ type: s.organizations.type }).from(s.organizations).where(eq(s.organizations.id, p.providerOrgId)).limit(1))[0] : null;
    if (org?.type !== "supplier") return { isSupplierOrder: false as const, canReturn: false, lines: [] };
    const rl = await returnableLines(d, p);
    const lines = rl.lines.map((l) => ({ lineId: l.id, productId: l.supplierProductId, description: l.description, unit: l.unit, quantity: l.quantity, dispatched: l.dispatched, received: l.received, returned: l.returned, returnable: l.returnable }));
    // the button shows only when some quantity is eligible (W1)
    return { isSupplierOrder: true as const, canReturn: ["in_progress", "awaiting_acceptance", "completed"].includes(p.status) && lines.some((l) => D(l.returnable).gt(0)), lines };
  }),

  /** Buyer side: request a goods return on a supplier order. */
  requestReturn: actorProcedure.input(z.object({ projectId: id26, items: z.array(z.object({ lineId: id26.optional(), productId: id26.optional(), description: z.string().trim().min(2).max(300), quantity: decimalInput })).min(1).max(50), reason: z.string().trim().min(5).max(500) })).mutation(async ({ ctx, input }) => {
    const a = ctx.actor;
    rateLimit(`return-request:${a.user.id}`, 20, 3600_000);
    const d = db();
    return d.transaction(async (tx) => {
      // the project row is locked so two return requests for the same order are counted one after the other (W1)
      const p = (await tx.select().from(s.projects).where(eq(s.projects.id, input.projectId)).for("update").limit(1))[0];
      if (!p) throw notFound("Order");
      partyAccess(a, { buyerUserId: p.buyerUserId, buyerOrgId: p.buyerOrgId, providerUserId: p.providerUserId, providerOrgId: p.providerOrgId }, "buyer", "project.accept");
      const org = p.providerOrgId ? (await tx.select().from(s.organizations).where(eq(s.organizations.id, p.providerOrgId)).limit(1))[0] : null;
      if (!org || org.type !== "supplier") throw badRequest("Returns apply to goods bought from a supplier");
      if (!["in_progress", "awaiting_acceptance", "completed"].includes(p.status)) throw badRequest(`The order is ${p.status}`);
      const rl = await returnableLines(tx, p);
      const asked = new Map<string, Dec>();
      const items = input.items.map((it) => {
        if (D(it.quantity).lte(0)) throw badRequest("Quantity must be above zero");
        const line = rl.lineOf(it);
        if (!line) throw badRequest(it.productId ? "This product is not on the order" : "This item is not on the order");
        const info = rl.lines.find((l) => l.id === line.id)!;
        const total = (asked.get(line.id) ?? D(0)).plus(it.quantity);
        asked.set(line.id, total);
        if (total.gt(info.returnable)) throw badRequest(D(info.received).lte(0) ? `Nothing was received yet for ${line.description}` : `You can return at most ${info.returnable} of ${line.description}`);
        return { lineId: line.id, productId: line.supplierProductId ?? null, description: line.description, quantity: round4(it.quantity), unitPrice: line.unitPrice ?? null };
      });
      const id = newId();
      const returnNo = await nextDocNo(tx as never, "LAB-RMA");
      const priced = (p.priceSnapshot ?? {}) as { currency?: string };
      await tx.insert(s.supplierReturns).values({ id, returnNo, orgId: org.id, projectId: p.id, buyerUserId: p.buyerUserId, buyerOrgId: p.buyerOrgId ?? null, items: items as object, reason: input.reason, currency: priced.currency ?? "AED", requestedByUserId: a.user.id });
      await notify(tx, withOwner(p, "provider"), { type: "return.requested", titleAr: "طلب إرجاع جديد", titleEn: "New return request", bodyAr: `طلب المشتري إرجاع بضائع من ${p.projectNo}.`, bodyEn: `The buyer requested a return on ${p.projectNo}.`, link: `/supplier/returns?org=${encodeURIComponent(org.id)}`, priority: "high" });
      await audit(tx, { actorUserId: a.user.id, actorRole: "buyer", action: "return.request", entityType: "supplier_return", entityId: id, after: { projectId: p.id, items: items.length } });
      return { id, returnNo };
    });
  }),

  /** Returns visible to the caller: the supplier's (staff) or the ones on the buyer's orders. */
  returns: actorProcedure.input(z.object({ orgId: orgIdInput, side: z.enum(["supplier", "buyer"]).default("supplier"), projectId: id26.optional() })).query(async ({ ctx, input }) => {
    const d = db();
    const conds = [];
    if (input.side === "supplier") conds.push(eq(s.supplierReturns.orgId, supplierAccess(ctx.actor, "supplier.view", input.orgId).orgId));
    else {
      const orgIds = ctx.actor.memberships.filter((m) => m.org.type === "buyer_company").map((m) => m.orgId);
      conds.push(orgIds.length ? sql`(${s.supplierReturns.buyerUserId} = ${ctx.actor.user.id} OR ${inArray(s.supplierReturns.buyerOrgId, orgIds)})` : eq(s.supplierReturns.buyerUserId, ctx.actor.user.id));
    }
    if (input.projectId) conds.push(eq(s.supplierReturns.projectId, input.projectId));
    const list = await d.select({ r: s.supplierReturns, projectNo: s.projects.projectNo, title: s.projects.title }).from(s.supplierReturns).leftJoin(s.projects, eq(s.projects.id, s.supplierReturns.projectId)).where(and(...conds)).orderBy(desc(s.supplierReturns.createdAt)).limit(200);
    return list.map((x) => ({ ...x.r, projectNo: x.projectNo, title: x.title }));
  }),

  decideReturn: actorProcedure.input(z.object({ orgId: orgIdInput, id: id26, approve: z.boolean(), amount: decimalInput.optional(), note: z.string().trim().max(500).optional() })).mutation(async ({ ctx, input }) => {
    const { orgId } = supplierAccess(ctx.actor, "returns.manage", input.orgId);
    const d = db();
    return d.transaction(async (tx) => {
      const r = (await tx.select().from(s.supplierReturns).where(and(eq(s.supplierReturns.id, input.id), eq(s.supplierReturns.orgId, orgId))).for("update").limit(1))[0];
      if (!r) throw notFound("Return");
      if (r.status !== "requested") throw badRequest(`The return is ${r.status}`);
      if (!input.approve && (!input.note || input.note.length < 3)) throw badRequest("Give the buyer a reason");
      const p = (await tx.select().from(s.projects).where(eq(s.projects.id, r.projectId)).for("update").limit(1))[0]!;
      const total = D(((p.priceSnapshot ?? {}) as { total?: string }).total ?? 0);
      // W1: all approved returns of the order together never exceed its total
      const before = D((await tx.select({ t: sql<string>`COALESCE(SUM(${s.supplierReturns.amount}), 0)` }).from(s.supplierReturns)
        .where(and(eq(s.supplierReturns.projectId, r.projectId), inArray(s.supplierReturns.status, ["approved", "received", "closed"]), sql`${s.supplierReturns.id} <> ${r.id}`)))[0]?.t ?? 0);
      const left = Dec.max(total.minus(before), 0);
      const items = r.items as Array<{ quantity: string; unitPrice: string | null }>;
      const suggested = Dec.min(items.reduce((acc, i) => acc.plus(D(i.quantity).times(i.unitPrice ?? 0)), D(0)), left);
      const amount = input.approve ? D(input.amount ?? suggested) : D(0);
      if (amount.lt(0)) throw badRequest("Amount cannot be negative");
      if (amount.gt(total)) throw badRequest("The refund amount cannot exceed the order total");
      if (amount.gt(left)) throw badRequest(`The refund amount cannot exceed what is left of the order after earlier returns (${round2(left)})`);
      await moveStatus(tx, { sm: SUPPLIER_RETURN_SM, table: s.supplierReturns, entityType: "supplier_return", id: r.id, from: r.status as SupplierReturnStatus, to: input.approve ? "approved" : "rejected", by: "provider", actorUserId: ctx.actor.user.id, auditRole: "supplier", reason: input.note ?? null, set: { amount: round2(amount), decisionNote: input.note ?? null, decidedByUserId: ctx.actor.user.id, decidedAt: new Date() } });
      await notify(tx, [r.buyerUserId], { type: input.approve ? "return.approved" : "return.rejected", titleAr: input.approve ? "تمت الموافقة على الإرجاع" : "رُفض طلب الإرجاع", titleEn: input.approve ? "Return approved" : "Return rejected", bodyAr: `${r.returnNo}${input.note ? `: ${input.note.slice(0, 140)}` : ""}`, bodyEn: `${r.returnNo}${input.note ? `: ${input.note.slice(0, 140)}` : ""}`, link: `/app/projects/${r.projectId}` });
      await audit(tx, { actorUserId: ctx.actor.user.id, actorRole: "supplier", action: input.approve ? "return.approve" : "return.reject", entityType: "supplier_return", entityId: r.id, after: { amount: round2(amount) }, reason: input.note ?? null });
      // B8: an approved return is credited against the order's invoice (or against the invoice once it is issued)
      const creditNotes = input.approve ? await issueReturnCredits(tx, r.projectId, ctx.actor.user.id) : [];
      return { ok: true, amount: round2(amount), creditNotes };
    });
  }),

  /** Goods are back: optionally restock catalog items into a warehouse. */
  receiveReturn: actorProcedure.input(z.object({ orgId: orgIdInput, id: id26, restockWarehouseId: id26.optional() })).mutation(async ({ ctx, input }) => {
    const { orgId } = supplierAccess(ctx.actor, "returns.manage", input.orgId);
    if (input.restockWarehouseId) supplierAccess(ctx.actor, "inventory.manage", orgId);
    const d = db();
    return d.transaction(async (tx) => {
      const r = (await tx.select().from(s.supplierReturns).where(and(eq(s.supplierReturns.id, input.id), eq(s.supplierReturns.orgId, orgId))).for("update").limit(1))[0];
      if (!r) throw notFound("Return");
      if (r.status !== "approved") throw badRequest(`The return is ${r.status}`);
      if (input.restockWarehouseId) {
        for (const it of r.items as Array<{ productId: string | null; quantity: string }>) {
          if (!it.productId) continue;
          await applyStock(tx, { orgId, productId: it.productId, warehouseId: input.restockWarehouseId, type: "return", quantityDelta: round4(it.quantity), reason: `Return ${r.returnNo}`, refType: "return", refId: r.id, userId: ctx.actor.user.id });
        }
      }
      await moveStatus(tx, { sm: SUPPLIER_RETURN_SM, table: s.supplierReturns, entityType: "supplier_return", id: r.id, from: "approved", to: "received", by: "provider", actorUserId: ctx.actor.user.id, auditRole: "supplier", set: { receivedAt: new Date(), restockWarehouseId: input.restockWarehouseId ?? null } });
      await audit(tx, { actorUserId: ctx.actor.user.id, actorRole: "supplier", action: "return.receive", entityType: "supplier_return", entityId: r.id, after: { restocked: Boolean(input.restockWarehouseId) } });
      return { ok: true };
    });
  }),

  closeReturn: actorProcedure.input(z.object({ orgId: orgIdInput, id: id26 })).mutation(async ({ ctx, input }) => {
    const { orgId } = supplierAccess(ctx.actor, "returns.manage", input.orgId);
    const d = db();
    const r = (await d.select().from(s.supplierReturns).where(and(eq(s.supplierReturns.id, input.id), eq(s.supplierReturns.orgId, orgId))).limit(1))[0];
    if (!r) throw notFound("Return");
    if (r.status !== "received") throw badRequest(`The return is ${r.status}`);
    await moveStatus(d, { sm: SUPPLIER_RETURN_SM, table: s.supplierReturns, entityType: "supplier_return", id: r.id, from: "received", to: "closed", by: "provider", actorUserId: ctx.actor.user.id, auditRole: "supplier" });
    await audit(d, { actorUserId: ctx.actor.user.id, actorRole: "supplier", action: "return.close", entityType: "supplier_return", entityId: r.id });
    return { ok: true };
  }),

  /* ------------------------------------------------------------ reports */

  reports: actorProcedure.input(z.object({ orgId: orgIdInput, months: z.number().int().min(1).max(24).default(6) })).query(async ({ ctx, input }) => {
    const m = supplierAccess(ctx.actor, "reports.view", input.orgId);
    const orgId = m.orgId;
    const d = db();
    const since = new Date(); since.setUTCDate(1); since.setUTCHours(0, 0, 0, 0); since.setUTCMonth(since.getUTCMonth() - (input.months - 1));
    const finance = supplierCan(m.role, "finance.view");
    const monthly = finance ? rows<{ month: string; invoiced: string; paid: string; count: number }>(await d.execute(sql`
      SELECT DATE_FORMAT(issuedAt, '%Y-%m') AS month, COALESCE(SUM(total),0) AS invoiced, COALESCE(SUM(amountPaid),0) AS paid, COUNT(*) AS count
      FROM invoices WHERE providerOrgId=${orgId} AND type IN ('invoice','payment_claim') AND status NOT IN ('draft','cancelled') AND issuedAt >= ${since}
      GROUP BY DATE_FORMAT(issuedAt, '%Y-%m') ORDER BY month`)) : [];
    const [q] = rows<{ submitted: number; won: number; lost: number; wonValue: string }>(await d.execute(sql`
      SELECT SUM(CASE WHEN status NOT IN ('draft') THEN 1 ELSE 0 END) AS submitted, SUM(CASE WHEN status='accepted' THEN 1 ELSE 0 END) AS won,
        SUM(CASE WHEN status IN ('rejected','expired') THEN 1 ELSE 0 END) AS lost, COALESCE(SUM(CASE WHEN status='accepted' THEN grandTotal ELSE 0 END),0) AS wonValue
      FROM quotations WHERE providerOrgId=${orgId}`));
    const topProducts = rows<{ productId: string; name: string; sku: string | null; quantity: string; revenue: string; orders: number }>(await d.execute(sql`
      SELECT p.id AS productId, p.name, p.sku, COALESCE(SUM(qi.quantity),0) AS quantity, COALESCE(SUM(qi.lineNet),0) AS revenue, COUNT(DISTINCT q.id) AS orders
      FROM quotation_items qi JOIN quotations q ON q.id=qi.quotationId JOIN supplier_products p ON p.id=qi.supplierProductId
      WHERE q.providerOrgId=${orgId} AND q.status='accepted' AND qi.isAlternative=false AND p.orgId=${orgId}
      GROUP BY p.id, p.name, p.sku ORDER BY revenue DESC LIMIT 10`));
    const returnsByStatus = rows<{ status: string; count: number; amount: string }>(await d.execute(sql`SELECT status, COUNT(*) AS count, COALESCE(SUM(amount),0) AS amount FROM supplier_returns WHERE orgId=${orgId} GROUP BY status`));
    const [orders] = rows<{ total: number; completed: number }>(await d.execute(sql`SELECT COUNT(*) AS total, SUM(CASE WHEN status='completed' THEN 1 ELSE 0 END) AS completed FROM projects WHERE providerOrgId=${orgId}`));
    const won = num(q?.won), lost = num(q?.lost);
    const returned = returnsByStatus.filter((r) => r.status !== "rejected").reduce((a, r) => a + num(r.count), 0);
    return {
      finance,
      months: input.months,
      monthly: monthly.map((r) => ({ month: r.month, invoiced: round2(r.invoiced), paid: round2(r.paid), count: num(r.count) })),
      totals: finance ? { invoiced: round2(monthly.reduce((a, r) => a.plus(r.invoiced), D(0))), paid: round2(monthly.reduce((a, r) => a.plus(r.paid), D(0))), refundsApproved: round2(returnsByStatus.filter((r) => r.status !== "rejected" && r.status !== "requested").reduce((a, r) => a.plus(r.amount), D(0))) } : null,
      quotes: { submitted: num(q?.submitted), won, lost, winRate: won + lost ? Math.round((won / (won + lost)) * 1000) / 10 : null, wonValue: finance ? round2(q?.wonValue ?? 0) : null },
      orders: { total: num(orders?.total), completed: num(orders?.completed), returnRate: num(orders?.total) ? Math.round((returned / num(orders?.total)) * 1000) / 10 : null },
      topProducts: topProducts.map((r) => ({ ...r, quantity: round4(r.quantity), revenue: finance ? round2(r.revenue) : null, orders: num(r.orders) })),
      returnsByStatus: returnsByStatus.map((r) => ({ status: r.status, count: num(r.count), amount: finance ? round2(r.amount) : null })),
    };
  }),
});

export { TRPCError };
