import { describe, expect, it } from "vitest";
import { priceForQty } from "./supplier";
import { SUPPLIER_CAPABILITIES, supplierCan } from "../domain/permissions";
import { ORG_ROLES } from "../domain/constants";

describe("supplier pricing", () => {
  const tiers = [{ minQty: "10", unitPrice: "850" }, { minQty: "2", unitPrice: "900" }];
  it("uses the highest quantity break not above the quantity", () => {
    expect(priceForQty("1000", tiers, "1")).toBe("1000.0000");
    expect(priceForQty("1000", tiers, "2")).toBe("900.0000");
    expect(priceForQty("1000", tiers, "9.5")).toBe("900.0000");
    expect(priceForQty("1000", tiers, "10")).toBe("850.0000");
  });
  it("returns null when there is no list price and no break applies", () => {
    expect(priceForQty(null, tiers, "1")).toBeNull();
    expect(priceForQty(null, [], "5")).toBeNull();
  });
});

describe("supplier permission matrix", () => {
  it("covers every org role, and only owner/manager manage staff and branches", () => {
    for (const r of ORG_ROLES) expect(SUPPLIER_CAPABILITIES[r]).toContain("supplier.view");
    const staff = ORG_ROLES.filter((r) => supplierCan(r, "staff.manage"));
    expect(staff.sort()).toEqual(["manager", "owner"]);
    expect(ORG_ROLES.filter((r) => supplierCan(r, "branches.manage")).sort()).toEqual(["manager", "owner"]);
  });
  it("separates duties: warehouse cannot price, finance cannot move stock, read-only cannot act", () => {
    expect(supplierCan("project_manager", "inventory.manage")).toBe(true);
    expect(supplierCan("project_manager", "pricing.manage")).toBe(false);
    expect(supplierCan("finance", "finance.view")).toBe(true);
    expect(supplierCan("finance", "inventory.manage")).toBe(false);
    expect(supplierCan("reader", "orders.fulfil")).toBe(false);
    expect(supplierCan(null, "supplier.view")).toBe(false);
  });
});
