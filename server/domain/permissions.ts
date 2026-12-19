import type { OrgRole, AppRole } from "./constants";

/**
 * Server-side RBAC/ABAC matrix. The UI mirrors this for affordances only; every API procedure checks it here.
 */
export type OrgCapability =
  | "org.manage"
  | "org.billing"
  | "org.members.invite"
  | "org.members.remove"
  | "org.branches.manage"
  | "org.approvalPolicies.manage"
  | "request.create"
  | "request.publish"
  | "request.cancel"
  | "request.approve"
  | "quote.view"
  | "quote.decide"
  | "contract.sign"
  | "invoice.create"
  | "invoice.view"
  | "payment.confirm"
  | "project.update"
  | "project.accept"
  | "reports.view"
  | "export";

const ALL: OrgCapability[] = [
  "org.manage",
  "org.billing",
  "org.members.invite",
  "org.members.remove",
  "org.branches.manage",
  "org.approvalPolicies.manage",
  "request.create",
  "request.publish",
  "request.cancel",
  "request.approve",
  "quote.view",
  "quote.decide",
  "contract.sign",
  "invoice.create",
  "invoice.view",
  "payment.confirm",
  "project.update",
  "project.accept",
  "reports.view",
  "export",
];

export const ORG_CAPABILITIES: Record<OrgRole, OrgCapability[]> = {
  owner: ALL,
  manager: ALL.filter((c) => c !== "org.billing" && c !== "org.members.remove"),
  procurement: ["request.create", "request.publish", "request.cancel", "quote.view", "quote.decide", "contract.sign", "reports.view", "export", "invoice.view"],
  project_manager: ["request.create", "quote.view", "project.update", "project.accept", "reports.view", "export"],
  finance: ["quote.view", "invoice.create", "invoice.view", "payment.confirm", "reports.view", "export", "org.billing"],
  approver: ["request.approve", "quote.view", "reports.view"],
  employee: ["request.create", "quote.view"],
  reader: ["quote.view", "reports.view"],
};

export function orgCan(role: OrgRole | null | undefined, cap: OrgCapability): boolean {
  if (!role) return false;
  return ORG_CAPABILITIES[role]?.includes(cap) ?? false;
}

/** Platform-side (staff) capabilities. Staff never get implicit access to sealed content. */
export type StaffCapability = "verification.review" | "users.manage" | "catalog.manage" | "flags.manage" | "audit.view" | "disputes.manage" | "support.manage" | "reports.view" | "settings.manage" | "moderation.manage" | "ai.manage";

export const STAFF_CAPABILITIES: Record<"support" | "supervisor" | "super_admin", StaffCapability[]> = {
  support: ["support.manage"],
  supervisor: ["verification.review", "disputes.manage", "reports.view", "support.manage", "moderation.manage", "audit.view"],
  super_admin: ["verification.review", "users.manage", "catalog.manage", "flags.manage", "audit.view", "disputes.manage", "support.manage", "reports.view", "settings.manage", "moderation.manage", "ai.manage"],
};

export function staffCan(roles: AppRole[], cap: StaffCapability): boolean {
  return roles.some((r) => (r === "support" || r === "supervisor" || r === "super_admin") && STAFF_CAPABILITIES[r].includes(cap));
}

export const ADMIN_APP_ROLES: AppRole[] = ["support", "supervisor", "super_admin"];

/** Approval steps in policy JSON. */
export type ApprovalStep = { step: number; orgRole: OrgRole; userId?: number; slaHours?: number };

/**
 * Supplier (merchant) workspace capabilities, derived from the member's existing organization role
 * (organization_members.orgRole) in an organization of type "supplier". No separate staff table.
 */
export type SupplierCapability =
  | "supplier.view"
  | "catalog.manage"
  | "pricing.manage"
  | "inventory.manage"
  | "sales.manage"
  | "orders.fulfil"
  | "finance.view"
  | "returns.manage"
  | "reports.view"
  | "staff.manage"
  | "branches.manage";

const SUPPLIER_ALL: SupplierCapability[] = ["supplier.view", "catalog.manage", "pricing.manage", "inventory.manage", "sales.manage", "orders.fulfil", "finance.view", "returns.manage", "reports.view", "staff.manage", "branches.manage"];

export const SUPPLIER_CAPABILITIES: Record<OrgRole, SupplierCapability[]> = {
  owner: SUPPLIER_ALL,
  manager: SUPPLIER_ALL,
  /** Sales & purchasing. */
  procurement: ["supplier.view", "catalog.manage", "pricing.manage", "inventory.manage", "sales.manage", "orders.fulfil", "reports.view"],
  /** Operations & warehouse. */
  project_manager: ["supplier.view", "inventory.manage", "orders.fulfil", "returns.manage"],
  finance: ["supplier.view", "finance.view", "returns.manage", "reports.view", "pricing.manage"],
  approver: ["supplier.view", "reports.view"],
  employee: ["supplier.view", "orders.fulfil"],
  reader: ["supplier.view", "reports.view"],
};

export function supplierCan(role: OrgRole | null | undefined, cap: SupplierCapability): boolean {
  if (!role) return false;
  return SUPPLIER_CAPABILITIES[role]?.includes(cap) ?? false;
}
