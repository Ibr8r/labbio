import { and, desc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import * as s from "../../drizzle/schema";
import { router } from "../_core/trpc";
import { actorProcedure, audit, db, forbidden, newId, notFound, orgMembership, rateLimit, type Actor } from "./core";
import { D } from "../domain/money";

const decimalInput = z.string().trim().regex(/^\d{1,14}(\.\d{1,4})?$/, "Must be a non-negative decimal with up to 4 places");

function supplierOrg(actor: Actor): string {
  const role = actor.roles.find((item) => item.role === "supplier" && item.orgId);
  if (!role?.orgId) throw forbidden("A supplier organization is required");
  const membership = orgMembership(actor, role.orgId);
  if (!membership || membership.org.type !== "supplier") throw forbidden("Supplier organization membership required");
  if (!["owner", "manager", "procurement"].includes(membership.role)) throw forbidden("Your supplier role cannot manage catalog data");
  return role.orgId;
}

async function ownedProduct(actor: Actor, productId: string) {
  const orgId = supplierOrg(actor);
  const product = (await db().select().from(s.supplierProducts).where(and(eq(s.supplierProducts.id, productId), eq(s.supplierProducts.orgId, orgId))).limit(1))[0];
  if (!product) throw notFound("Supplier product");
  return { orgId, product };
}

function validateDecimal(value: string, label: string) {
  try {
    if (D(value).lt(0)) throw new Error("negative");
  } catch {
    throw new Error(`${label} must be a valid non-negative amount`);
  }
  return value;
}

export const supplierRouter = router({
  dashboard: actorProcedure.query(async ({ ctx }) => {
    const orgId = supplierOrg(ctx.actor);
    const d = db();
    const rows = (await d.execute(sql`
      SELECT
        COUNT(*) AS products,
        SUM(CASE WHEN status = 'active' THEN 1 ELSE 0 END) AS activeProducts
      FROM supplier_products
      WHERE orgId = ${orgId} AND status <> 'archived'
    `)) as unknown as [Array<{ products: number | string; activeProducts: number | string }>];
    const inventory = (await d.execute(sql`
      SELECT COUNT(*) AS lines,
        SUM(CASE WHEN (CAST(quantity AS DECIMAL(18,4)) - CAST(reservedQuantity AS DECIMAL(18,4))) <= CAST(reorderPoint AS DECIMAL(18,4)) THEN 1 ELSE 0 END) AS lowStock
      FROM supplier_inventory
      WHERE orgId = ${orgId}
    `)) as unknown as [Array<{ lines: number | string; lowStock: number | string }>];
    const item = rows[0]?.[0] ?? { products: 0, activeProducts: 0 };
    const stock = inventory[0]?.[0] ?? { lines: 0, lowStock: 0 };
    return {
      products: Number(item.products ?? 0),
      activeProducts: Number(item.activeProducts ?? 0),
      inventoryLines: Number(stock.lines ?? 0),
      lowStock: Number(stock.lowStock ?? 0),
      orgId,
    };
  }),

  list: actorProcedure.input(z.object({ status: z.enum(["all", "draft", "active", "archived"]).default("all"), page: z.number().int().min(1).default(1), pageSize: z.number().int().min(1).max(100).default(25) })).query(async ({ ctx, input }) => {
    const orgId = supplierOrg(ctx.actor);
    const conditions = [eq(s.supplierProducts.orgId, orgId)];
    if (input.status !== "all") conditions.push(eq(s.supplierProducts.status, input.status));
    const d = db();
    const [items, countRows] = await Promise.all([
      d.select().from(s.supplierProducts).where(and(...conditions)).orderBy(desc(s.supplierProducts.updatedAt)).limit(input.pageSize).offset((input.page - 1) * input.pageSize),
      d.execute(sql`SELECT COUNT(*) AS total FROM supplier_products WHERE orgId = ${orgId}${input.status === "all" ? sql`` : sql` AND status = ${input.status}`}`),
    ]);
    const total = Number(((countRows as unknown as [Array<{ total: number | string }>])[0]?.[0]?.total) ?? 0);
    const ids = items.map((item) => item.id);
    const inventory = ids.length ? await d.select().from(s.supplierInventory).where(and(eq(s.supplierInventory.orgId, orgId), sql`${s.supplierInventory.productId} IN (${sql.join(ids.map((id) => sql`${id}`), sql`, `)})`)) : [];
    return { items: items.map((item) => ({ ...item, inventory: inventory.filter((line) => line.productId === item.id) })), total, page: input.page, pageSize: input.pageSize };
  }),

  create: actorProcedure.input(z.object({ sku: z.string().trim().max(80).optional(), name: z.string().trim().min(2).max(240), description: z.string().trim().max(5000).optional(), categoryId: z.string().max(26).optional(), kind: z.enum(["product", "service"]).default("product"), unit: z.string().trim().min(1).max(32).default("unit"), minOrderQty: decimalInput.default("1"), leadTimeDays: z.number().int().min(0).max(3650).optional(), warrantyMonths: z.number().int().min(0).max(120).optional() })).mutation(async ({ ctx, input }) => {
    const orgId = supplierOrg(ctx.actor);
    rateLimit(`supplier-product-create:${ctx.actor.user.id}`, 100, 3600_000);
    validateDecimal(input.minOrderQty, "minOrderQty");
    const id = newId();
    await db().insert(s.supplierProducts).values({ id, orgId, createdByUserId: ctx.actor.user.id, sku: input.sku || null, name: input.name, description: input.description || null, categoryId: input.categoryId || null, kind: input.kind, unit: input.unit, minOrderQty: input.minOrderQty, leadTimeDays: input.leadTimeDays ?? null, warrantyMonths: input.warrantyMonths ?? null });
    await audit(db(), { actorUserId: ctx.actor.user.id, actorRole: "supplier", action: "supplier.product.create", entityType: "supplier_product", entityId: id, after: { orgId, kind: input.kind } });
    return { id };
  }),

  setInventory: actorProcedure.input(z.object({ productId: z.string().max(26), warehouseLabel: z.string().trim().min(1).max(120).default("Default"), quantity: decimalInput, reservedQuantity: decimalInput.default("0"), reorderPoint: decimalInput.default("0") })).mutation(async ({ ctx, input }) => {
    const { orgId } = await ownedProduct(ctx.actor, input.productId);
    validateDecimal(input.quantity, "quantity");
    validateDecimal(input.reservedQuantity, "reservedQuantity");
    validateDecimal(input.reorderPoint, "reorderPoint");
    if (D(input.reservedQuantity).gt(D(input.quantity))) throw new Error("reservedQuantity cannot exceed quantity");
    const d = db();
    const existing = (await d.select().from(s.supplierInventory).where(and(eq(s.supplierInventory.productId, input.productId), eq(s.supplierInventory.warehouseLabel, input.warehouseLabel))).limit(1))[0];
    if (existing) {
      await d.update(s.supplierInventory).set({ quantity: input.quantity, reservedQuantity: input.reservedQuantity, reorderPoint: input.reorderPoint }).where(eq(s.supplierInventory.id, existing.id));
      await audit(d, { actorUserId: ctx.actor.user.id, actorRole: "supplier", action: "supplier.inventory.update", entityType: "supplier_inventory", entityId: existing.id, after: { orgId, productId: input.productId } });
      return { id: existing.id };
    }
    const id = newId();
    await d.insert(s.supplierInventory).values({ id, orgId, productId: input.productId, warehouseLabel: input.warehouseLabel, quantity: input.quantity, reservedQuantity: input.reservedQuantity, reorderPoint: input.reorderPoint });
    await audit(d, { actorUserId: ctx.actor.user.id, actorRole: "supplier", action: "supplier.inventory.create", entityType: "supplier_inventory", entityId: id, after: { orgId, productId: input.productId } });
    return { id };
  }),
});
