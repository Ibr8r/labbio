/**
 * labbio database schema (MySQL / TiDB compatible).
 *
 * Conventions
 * - `users.id` is the platform auth user (int; sign-in by email or phone code). Every other table uses ULID varchar(26) ids.
 * - Money/quantities: decimal(18,4) strings; all math is done in TypeScript with decimal.js.
 * - Timestamps are UTC (MySQL timestamp) and rendered in the viewer's locale/timezone.
 * - We intentionally do NOT declare FOREIGN KEY / CHECK / FULLTEXT constraints: the managed
 *   MySQL-compatible backend (TiDB) behaves inconsistently with them across DDL. Referential
 *   integrity and state machines are enforced in the application layer (see docs/ERD.md);
 *   uniqueness is enforced with UNIQUE indexes. Tenant isolation is enforced in queries.
 */
import { bigint, boolean, decimal, index, int, json, mysqlEnum, mysqlTable, text, timestamp, uniqueIndex, varchar } from "drizzle-orm/mysql-core";

const id = () => varchar("id", { length: 26 }).primaryKey();
const created = () => timestamp("createdAt").defaultNow().notNull();
const updated = () => timestamp("updatedAt").defaultNow().onUpdateNow().notNull();
const money = (name: string) => decimal(name, { precision: 18, scale: 4 });

/* ------------------------------------------------------------------ auth */
export const users = mysqlTable("users", {
  id: int("id").autoincrement().primaryKey(),
  openId: varchar("openId", { length: 64 }).notNull().unique(),
  /** Platform account number of the person (LAB-ACC-000123), shown to staff and to the person; never reused. */
  accountNo: varchar("accountNo", { length: 32 }).unique(),
  /** Staff override of how many accounts this person may own ({ buyerCompanies?, merchants? }); empty = platform defaults. */
  accountLimits: json("accountLimits"),
  name: text("name"),
  email: varchar("email", { length: 320 }),
  loginMethod: varchar("loginMethod", { length: 64 }),
  teamRole: varchar("teamRole", { length: 64 }),
  role: mysqlEnum("role", ["user", "admin"]).default("user").notNull(),
  status: mysqlEnum("status", ["active", "suspended", "closed"]).default("active").notNull(),
  /** Verified mobile number in E.164 (e.g. +971501234567); a sign-in identifier once set. */
  phone: varchar("phone", { length: 20 }).unique(),
  phoneVerifiedAt: timestamp("phoneVerifiedAt"),
  /** «ادعُ غيرك»: the person's own invite code (made the first time they open the page), and who invited them, if anyone. No rewards or money. */
  inviteCode: varchar("inviteCode", { length: 12 }).unique(),
  invitedByUserId: int("invitedByUserId"),
  invitedAt: timestamp("invitedAt"),
  createdAt: created(),
  updatedAt: updated(),
  lastSignedIn: timestamp("lastSignedIn").defaultNow().notNull(),
  /** "Sign out of other devices": session cookies issued before this moment without a device id stop working. */
  sessionsValidFrom: timestamp("sessionsValidFrom"),
  /** Optional personal photo (private storage key). Shown to the person and staff; to the other party only after award. */
  avatarKey: varchar("avatarKey", { length: 500 }),
});
export type User = typeof users.$inferSelect;
export type InsertUser = typeof users.$inferInsert;

/**
 * One-time codes (SMS or email) for sign-in and for adding a phone to an account.
 * Only an HMAC of the code is stored. Rows double as the send log used for
 * per-number, per-IP and daily limits, so limits hold across server instances.
 */
export const phoneOtpChallenges = mysqlTable(
  "phone_otp_challenges",
  {
    id: id(),
    /** E.164 number for SMS codes; empty for email codes. */
    phone: varchar("phone", { length: 20 }).notNull(),
    /** How the code was sent. Email codes or SMS codes. */
    channel: mysqlEnum("channel", ["sms", "email"]).default("sms").notNull(),
    /** Lower-cased address for email codes; NULL for SMS codes. */
    email: varchar("email", { length: 320 }),
    purpose: mysqlEnum("purpose", ["login", "link"]).notNull(),
    /** Set for purpose=link: the signed-in account the number will be added to. */
    userId: int("userId"),
    codeHash: varchar("codeHash", { length: 64 }).notNull(),
    attempts: int("attempts").default(0).notNull(),
    ipHash: varchar("ipHash", { length: 64 }),
    sendStatus: mysqlEnum("sendStatus", ["pending", "sent", "failed"]).default("pending").notNull(),
    expiresAt: timestamp("expiresAt").notNull(),
    consumedAt: timestamp("consumedAt"),
    createdAt: created(),
  },
  (t) => ({ byPhone: index("poc_phone_created").on(t.phone, t.createdAt), byIp: index("poc_ip_created").on(t.ipHash, t.createdAt), byCreated: index("poc_created").on(t.createdAt), byEmail: index("poc_email_created").on(t.email, t.createdAt) }),
);

export const userSettings = mysqlTable("user_settings", {
  userId: int("userId").primaryKey(),
  locale: mysqlEnum("locale", ["ar", "en"]).default("ar").notNull(),
  theme: varchar("theme", { length: 16 }).default("light").notNull(),
  activeWorkspace: varchar("activeWorkspace", { length: 32 }).default("buyer").notNull(),
  notifPrefs: json("notifPrefs"),
  quietHours: json("quietHours"),
  /** Account types whose first-visit tour the person finished or closed: kept on the account, so it does not come back on another device. */
  seenTours: json("seenTours").$type<string[]>(),
  updatedAt: updated(),
});

/** Multi-workspace roles: one identity, several role profiles. */
export const userRoles = mysqlTable(
  "user_roles",
  {
    id: id(),
    userId: int("userId").notNull(),
    role: mysqlEnum("role", [
      "buyer_individual",
      "company_employee",
      "provider_individual",
      "provider_company",
      "supplier",
      "support",
      "supervisor",
      "super_admin",
    ]).notNull(),
    orgId: varchar("orgId", { length: 26 }),
    status: mysqlEnum("status", ["active", "suspended"]).default("active").notNull(),
    createdAt: created(),
  },
  (t) => ({ userRole: uniqueIndex("ur_user_role_org").on(t.userId, t.role, t.orgId) }),
);

/* ----------------------------------------------------------- organizations */
export const organizations = mysqlTable("organizations", {
  id: id(),
  /** Account number by type: LAB-COM (buyer company), LAB-PCO (provider company), LAB-MER (merchant). */
  orgNo: varchar("orgNo", { length: 32 }).unique(),
  name: varchar("name", { length: 200 }).notNull(),
  legalName: varchar("legalName", { length: 300 }),
  type: mysqlEnum("type", ["buyer_company", "provider_company", "supplier"]).notNull(),
  countryCode: varchar("countryCode", { length: 2 }).default("AE").notNull(),
  emirateCode: varchar("emirateCode", { length: 8 }),
  taxRegNo: varchar("taxRegNo", { length: 40 }),
  email: varchar("email", { length: 320 }),
  phone: varchar("phone", { length: 40 }),
  website: varchar("website", { length: 300 }),
  logoKey: varchar("logoKey", { length: 500 }),
  /** Bilingual trade name, shown by UI language wherever identity may be shown. NULL on rows created before: `name` is the fallback. */
  nameAr: varchar("nameAr", { length: 200 }),
  nameEn: varchar("nameEn", { length: 200 }),
  aboutAr: text("aboutAr"),
  aboutEn: text("aboutEn"),
  licenseNo: varchar("licenseNo", { length: 60 }),
  licenseAuthority: varchar("licenseAuthority", { length: 120 }),
  licenseExpiresAt: timestamp("licenseExpiresAt"),
  contactPersonName: varchar("contactPersonName", { length: 200 }),
  contactPersonTitle: varchar("contactPersonTitle", { length: 120 }),
  city: varchar("city", { length: 120 }),
  addressLine: varchar("addressLine", { length: 400 }),
  /** Reviewer's reason for rejected / needs_information, shown to the company. */
  verificationNote: text("verificationNote"),
  status: mysqlEnum("status", ["active", "suspended"]).default("active").notNull(),
  verificationStatus: mysqlEnum("verificationStatus", ["not_submitted", "pending", "needs_information", "verified", "rejected", "suspended", "expired"]).default("not_submitted").notNull(),
  /** Paused by its owner (a break, not a staff decision): no new requests or offers until the owner resumes. Separate from staff suspension in status. */
  pausedAt: timestamp("pausedAt"),
  pausedByUserId: int("pausedByUserId"),
  createdByUserId: int("createdByUserId"),
  /**
   * The buyer company this provider company or merchant was opened from (same owner, same trade licence).
   * Such an account has no verification of its own: it follows this company's. NULL for buyer companies
   * and for provider companies / merchants created before the company-first rule.
   */
  sourceOrgId: varchar("sourceOrgId", { length: 26 }),
  createdAt: created(),
  updatedAt: updated(),
}, (t) => ({ byLicense: index("org_license").on(t.licenseNo), byTrn: index("org_trn").on(t.taxRegNo), byType: index("org_type").on(t.type, t.verificationStatus), bySource: index("org_source").on(t.sourceOrgId) }));

export const organizationMembers = mysqlTable(
  "organization_members",
  {
    id: id(),
    orgId: varchar("orgId", { length: 26 }).notNull(),
    userId: int("userId"),
    email: varchar("email", { length: 320 }),
    orgRole: mysqlEnum("orgRole", ["owner", "manager", "procurement", "project_manager", "finance", "approver", "employee", "reader"]).notNull(),
    status: mysqlEnum("status", ["invited", "active", "removed"]).notNull(),
    invitedByUserId: int("invitedByUserId"),
    inviteTokenHash: varchar("inviteTokenHash", { length: 128 }),
    inviteExpiresAt: timestamp("inviteExpiresAt"),
    acceptedAt: timestamp("acceptedAt"),
    createdAt: created(),
    updatedAt: updated(),
  },
  (t) => ({ byOrg: index("om_org").on(t.orgId), byUser: index("om_user").on(t.userId) }),
);

/* ------------------------------------------------------ supplier catalog */
export const supplierProducts = mysqlTable(
  "supplier_products",
  {
    id: id(),
    orgId: varchar("orgId", { length: 26 }).notNull(),
    createdByUserId: int("createdByUserId").notNull(),
    sku: varchar("sku", { length: 80 }),
    name: varchar("name", { length: 240 }).notNull(),
    description: text("description"),
    categoryId: varchar("categoryId", { length: 26 }),
    kind: mysqlEnum("kind", ["product", "service"]).default("product").notNull(),
    status: mysqlEnum("status", ["draft", "active", "archived"]).default("draft").notNull(),
    unit: varchar("unit", { length: 32 }).default("unit").notNull(),
    currency: varchar("currency", { length: 3 }).default("AED").notNull(),
    minOrderQty: decimal("minOrderQty", { precision: 18, scale: 4 }).default("1").notNull(),
    leadTimeDays: int("leadTimeDays"),
    warrantyMonths: int("warrantyMonths"),
    /** List price per unit (before tax). Null = price on request. Quotes may differ per buyer. */
    price: money("price"),
    /** Per-product VAT override; null uses the platform standard rate. */
    taxRatePct: decimal("taxRatePct", { precision: 6, scale: 4 }),
    brand: varchar("brand", { length: 120 }),
    barcode: varchar("barcode", { length: 64 }),
    createdAt: created(),
    updatedAt: updated(),
  },
  (t) => ({ byOrg: index("sp_org").on(t.orgId), byStatus: index("sp_org_status").on(t.orgId, t.status), bySku: index("sp_org_sku").on(t.orgId, t.sku) }),
);

export const supplierInventory = mysqlTable(
  "supplier_inventory",
  {
    id: id(),
    orgId: varchar("orgId", { length: 26 }).notNull(),
    productId: varchar("productId", { length: 26 }).notNull(),
    warehouseLabel: varchar("warehouseLabel", { length: 120 }).default("Default").notNull(),
    /** Set for stock kept in a managed warehouse (warehouseLabel then mirrors the warehouse code). */
    warehouseId: varchar("warehouseId", { length: 26 }),
    quantity: decimal("quantity", { precision: 18, scale: 4 }).default("0").notNull(),
    reservedQuantity: decimal("reservedQuantity", { precision: 18, scale: 4 }).default("0").notNull(),
    reorderPoint: decimal("reorderPoint", { precision: 18, scale: 4 }).default("0").notNull(),
    updatedAt: updated(),
  },
  (t) => ({ byOrg: index("si_org").on(t.orgId), byProduct: index("si_product").on(t.productId), uniqueWarehouse: uniqueIndex("si_product_warehouse").on(t.productId, t.warehouseLabel) }),
);

/** Quantity price breaks: unitPrice applies from minQty upwards. */
export const supplierPriceTiers = mysqlTable(
  "supplier_price_tiers",
  {
    id: id(),
    orgId: varchar("orgId", { length: 26 }).notNull(),
    productId: varchar("productId", { length: 26 }).notNull(),
    minQty: decimal("minQty", { precision: 18, scale: 4 }).notNull(),
    unitPrice: money("unitPrice").notNull(),
    createdAt: created(),
  },
  (t) => ({ byProduct: index("spt_product").on(t.productId), uniq: uniqueIndex("spt_product_qty").on(t.productId, t.minQty) }),
);

/** Supplier warehouses, optionally attached to one of the organization's branches. */
export const supplierWarehouses = mysqlTable(
  "supplier_warehouses",
  {
    id: id(),
    orgId: varchar("orgId", { length: 26 }).notNull(),
    branchId: varchar("branchId", { length: 26 }),
    code: varchar("code", { length: 40 }).notNull(),
    name: varchar("name", { length: 160 }).notNull(),
    emirateCode: varchar("emirateCode", { length: 8 }),
    city: varchar("city", { length: 100 }),
    address: varchar("address", { length: 500 }),
    isActive: boolean("isActive").default(true).notNull(),
    createdAt: created(),
    updatedAt: updated(),
  },
  (t) => ({ byOrg: index("sw_org").on(t.orgId), uniqCode: uniqueIndex("sw_org_code").on(t.orgId, t.code) }),
);

/** Append-only stock ledger. supplier_inventory holds the current balance; every change writes a movement. */
export const supplierStockMovements = mysqlTable(
  "supplier_stock_movements",
  {
    id: id(),
    orgId: varchar("orgId", { length: 26 }).notNull(),
    productId: varchar("productId", { length: 26 }).notNull(),
    inventoryId: varchar("inventoryId", { length: 26 }).notNull(),
    warehouseId: varchar("warehouseId", { length: 26 }),
    type: mysqlEnum("type", ["receipt", "adjustment", "transfer_in", "transfer_out", "reservation", "release", "shipment", "return"]).notNull(),
    /** Signed change to on-hand quantity (reservations change reserved quantity; see reservedDelta). */
    quantityDelta: decimal("quantityDelta", { precision: 18, scale: 4 }).default("0").notNull(),
    reservedDelta: decimal("reservedDelta", { precision: 18, scale: 4 }).default("0").notNull(),
    balanceAfter: decimal("balanceAfter", { precision: 18, scale: 4 }).notNull(),
    reason: varchar("reason", { length: 300 }),
    refType: varchar("refType", { length: 40 }),
    refId: varchar("refId", { length: 26 }),
    userId: int("userId").notNull(),
    createdAt: created(),
  },
  (t) => ({ byOrg: index("ssm_org_created").on(t.orgId, t.createdAt), byProduct: index("ssm_product").on(t.productId), byRef: index("ssm_ref").on(t.refType, t.refId) }),
);

/** Goods returns (RMA) against a supplier order (project). Money moves off-platform via the existing refund flow. */
export const supplierReturns = mysqlTable(
  "supplier_returns",
  {
    id: id(),
    returnNo: varchar("returnNo", { length: 32 }).notNull().unique(),
    orgId: varchar("orgId", { length: 26 }).notNull(),
    projectId: varchar("projectId", { length: 26 }).notNull(),
    buyerUserId: int("buyerUserId").notNull(),
    buyerOrgId: varchar("buyerOrgId", { length: 26 }),
    /** [{productId?, description, quantity, unitPrice}] */
    items: json("items").notNull(),
    reason: varchar("reason", { length: 500 }).notNull(),
    status: mysqlEnum("status", ["requested", "approved", "rejected", "received", "closed"]).default("requested").notNull(),
    amount: money("amount").default("0").notNull(),
    currency: varchar("currency", { length: 3 }).default("AED").notNull(),
    restockWarehouseId: varchar("restockWarehouseId", { length: 26 }),
    decisionNote: varchar("decisionNote", { length: 500 }),
    requestedByUserId: int("requestedByUserId").notNull(),
    decidedByUserId: int("decidedByUserId"),
    decidedAt: timestamp("decidedAt"),
    receivedAt: timestamp("receivedAt"),
    createdAt: created(),
    updatedAt: updated(),
  },
  (t) => ({ byOrg: index("sr_org_status").on(t.orgId, t.status), byProject: index("sr_project").on(t.projectId) }),
);

export const branches = mysqlTable("branches", {
  id: id(),
  orgId: varchar("orgId", { length: 26 }).notNull(),
  name: varchar("name", { length: 200 }).notNull(),
  emirateCode: varchar("emirateCode", { length: 8 }),
  city: varchar("city", { length: 100 }),
  address: varchar("address", { length: 500 }),
  phone: varchar("phone", { length: 40 }),
  isActive: boolean("isActive").default(true).notNull(),
  createdAt: created(),
  /** what kind of site this branch is (villa, office, shop, warehouse…) and its area, for requests and the site history */
  kind: varchar("kind", { length: 30 }),
  area: varchar("area", { length: 200 }),
  /** {areaSqm, rooms, floors, acUnits, notes}: the details a provider asks about */
  details: json("details"),
});

export const costCenters = mysqlTable("cost_centers", {
  id: id(),
  orgId: varchar("orgId", { length: 26 }).notNull(),
  branchId: varchar("branchId", { length: 26 }),
  code: varchar("code", { length: 40 }).notNull(),
  name: varchar("name", { length: 200 }).notNull(),
  budgetAmount: money("budgetAmount"),
  /** a cost center no longer used stays on its past requests, but is not offered for new ones */
  isActive: boolean("isActive").default(true).notNull(),
  createdAt: created(),
});

export const approvalPolicies = mysqlTable("approval_policies", {
  id: id(),
  orgId: varchar("orgId", { length: 26 }).notNull(),
  name: varchar("name", { length: 200 }).notNull(),
  entityType: mysqlEnum("entityType", ["service_request", "purchase_order", "change_order", "award"]).notNull(),
  isActive: boolean("isActive").default(true).notNull(),
  minAmount: money("minAmount"),
  maxAmount: money("maxAmount"),
  /** [{step:1, orgRole:'manager'|'finance'|'approver'|'procurement', userId?, slaHours}] */
  steps: json("steps").notNull(),
  preventSelfApproval: boolean("preventSelfApproval").default(true).notNull(),
  createdAt: created(),
});

export const approvalRequests = mysqlTable("approval_requests", {
  id: id(),
  orgId: varchar("orgId", { length: 26 }).notNull(),
  entityType: mysqlEnum("entityType", ["service_request", "purchase_order", "change_order", "award"]).notNull(),
  entityId: varchar("entityId", { length: 26 }).notNull(),
  policyId: varchar("policyId", { length: 26 }),
  status: mysqlEnum("status", ["pending", "approved", "rejected", "cancelled"]).default("pending").notNull(),
  requestedByUserId: int("requestedByUserId").notNull(),
  currentStep: int("currentStep").default(1).notNull(),
  amount: money("amount"),
  note: text("note"),
  createdAt: created(),
  decidedAt: timestamp("decidedAt"),
});

export const approvalDecisions = mysqlTable("approval_decisions", {
  id: id(),
  approvalRequestId: varchar("approvalRequestId", { length: 26 }).notNull(),
  step: int("step").notNull(),
  approverUserId: int("approverUserId").notNull(),
  decision: mysqlEnum("decision", ["approved", "rejected"]).notNull(),
  comment: text("comment"),
  decidedAt: timestamp("decidedAt").defaultNow().notNull(),
  /** Set when a stand-in decided while the assigned approver was away (approval_delegations). */
  onBehalfOfUserId: int("onBehalfOfUserId"),
});

/**
 * Saved opportunity alert of one provider or merchant profile (its own account): a new matched opportunity that also fits
 * these filters arrives as a highlighted notice. Empty lists mean "any".
 */
export const opportunityAlerts = mysqlTable(
  "opportunity_alerts",
  {
    id: id(),
    userId: int("userId").notNull(),
    providerProfileId: varchar("providerProfileId", { length: 26 }).notNull(),
    name: varchar("name", { length: 120 }).notNull(),
    categoryIds: json("categoryIds"),
    emirateCodes: json("emirateCodes"),
    minBudget: money("minBudget"),
    isActive: boolean("isActive").default(true).notNull(),
    hits: int("hits").default(0).notNull(),
    lastHitAt: timestamp("lastHitAt"),
    createdAt: created(),
  },
  (t) => ({ profile: index("oa_profile").on(t.providerProfileId, t.isActive) }),
);

/**
 * An approver away (leave, travel): a stand-in in the same company decides their approval steps between two dates.
 * Ended early by setting cancelledAt; rows are kept as the record of who could decide when.
 */
/**
 * Saved request templates of a company: the details of a request (items, fields, location, branch, cost center…)
 * kept under a name so the team can start the same kind of request again. Using one creates a draft; nothing is
 * published from a template directly. Archived templates are kept (archivedAt), never deleted.
 */
export const requestTemplates = mysqlTable(
  "request_templates",
  {
    id: id(),
    orgId: varchar("orgId", { length: 26 }).notNull(),
    name: varchar("name", { length: 120 }).notNull(),
    sourceRequestId: varchar("sourceRequestId", { length: 26 }),
    payload: json("payload").notNull(),
    createdByUserId: int("createdByUserId").notNull(),
    useCount: int("useCount").default(0).notNull(),
    lastUsedAt: timestamp("lastUsedAt"),
    archivedAt: timestamp("archivedAt"),
    createdAt: created(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  (t) => ({ org: index("rt_org").on(t.orgId, t.archivedAt) }),
);

export const approvalDelegations = mysqlTable(
  "approval_delegations",
  {
    id: id(),
    orgId: varchar("orgId", { length: 26 }).notNull(),
    fromUserId: int("fromUserId").notNull(),
    toUserId: int("toUserId").notNull(),
    startsAt: timestamp("startsAt").notNull(),
    endsAt: timestamp("endsAt").notNull(),
    reason: varchar("reason", { length: 300 }),
    createdByUserId: int("createdByUserId").notNull(),
    createdAt: created(),
    cancelledAt: timestamp("cancelledAt"),
  },
  (t) => ({ org: index("ad_org").on(t.orgId, t.toUserId), from: index("ad_from").on(t.orgId, t.fromUserId) }),
);

/* --------------------------------------------------------------- profiles */
export const buyerProfiles = mysqlTable("buyer_profiles", {
  userId: int("userId").primaryKey(),
  fullName: varchar("fullName", { length: 200 }),
  phone: varchar("phone", { length: 40 }),
  defaultEmirate: varchar("defaultEmirate", { length: 8 }),
  defaultArea: varchar("defaultArea", { length: 120 }),
  onboardedAt: timestamp("onboardedAt"),
  /** The personal buyer account on its own: staff can stop it without touching the person's companies or provider profile. */
  status: mysqlEnum("status", ["active", "suspended"]).default("active").notNull(),
  updatedAt: updated(),
});

export const providerProfiles = mysqlTable("provider_profiles", {
  id: id(),
  /** Provider account number (LAB-PRV-000123): staff-facing; buyers still see only the alias before award. */
  providerNo: varchar("providerNo", { length: 32 }).unique(),
  userId: int("userId").notNull(),
  /**
   * Which of the person's competition profiles this is: "service" (their service-provider account, independent or a
   * provider company) or "merchant:<orgId>" (a merchant's own profile). One of each per person; they never share offers.
   */
  slot: varchar("slot", { length: 40 }).default("service").notNull(),
  /** Legal/display name: PRIVATE before award. Never serialized to buyers/competitors pre-award. */
  displayName: varchar("displayName", { length: 200 }).notNull(),
  legalName: varchar("legalName", { length: 300 }),
  businessType: mysqlEnum("businessType", ["independent", "company", "supplier"]).notNull(),
  orgId: varchar("orgId", { length: 26 }),
  licenseNo: varchar("licenseNo", { length: 60 }),
  licenseAuthority: varchar("licenseAuthority", { length: 120 }),
  experienceYears: int("experienceYears").default(0).notNull(),
  bio: text("bio"),
  headline: varchar("headline", { length: 300 }),
  businessHours: json("businessHours"),
  capacityNote: varchar("capacityNote", { length: 300 }),
  /** «Busy» until this time: no new matched opportunities are announced to this profile (direct invitations still are). Work and offers already running are not affected. */
  busyUntil: timestamp("busyUntil"),
  /** Working days and hours plus days off (UAE time): {week:[{day,open,close}], off:[{from,to,note}]} — see shared/workSchedule. Days off mute new matched opportunities like «busy»; urgent requests go only to providers working at that moment. */
  workSchedule: json("workSchedule"),
  /** hears of urgent requests in its emirates (a few hours to answer); the provider can turn it off */
  emergencyAlerts: boolean("emergencyAlerts").default(true).notNull(),
  /** With saved opportunity alerts: hear only of new opportunities that match an alert (the list still shows all). */
  alertsOnly: boolean("alertsOnly").default(false).notNull(),
  verificationStatus: mysqlEnum("verificationStatus", ["not_submitted", "pending", "needs_information", "verified", "rejected", "suspended", "expired"]).default("not_submitted").notNull(),
  verificationExpiresAt: timestamp("verificationExpiresAt"),
  verificationNote: text("verificationNote"),
  status: mysqlEnum("status", ["active", "suspended"]).default("active").notNull(),
  ratingSum: int("ratingSum").default(0).notNull(),
  reviewCount: int("reviewCount").default(0).notNull(),
  completedCount: int("completedCount").default(0).notNull(),
  quotesSubmitted: int("quotesSubmitted").default(0).notNull(),
  quotesWon: int("quotesWon").default(0).notNull(),
  responseMinutesSum: bigint("responseMinutesSum", { mode: "number" }).default(0).notNull(),
  responseCount: int("responseCount").default(0).notNull(),
  onboardedAt: timestamp("onboardedAt"),
  /** Opt-in public page (/providers/:id). Off by default: the name stays private before award unless the provider chooses to publish it. */
  publicProfile: boolean("publicProfile").default(false).notNull(),
  publicProfileAt: timestamp("publicProfileAt"),
  /** An independent provider's own logo (private storage key). A company profile uses its company logo instead; never the person's photo. */
  logoKey: varchar("logoKey", { length: 500 }),
  createdAt: created(),
  updatedAt: updated(),
}, (t) => ({ userSlot: uniqueIndex("pp_user_slot").on(t.userId, t.slot) }));

export const providerCategories = mysqlTable(
  "provider_categories",
  {
    id: id(),
    providerProfileId: varchar("providerProfileId", { length: 26 }).notNull(),
    categoryId: varchar("categoryId", { length: 26 }).notNull(),
    /** Main activity (vs. an additional one): ranks first in matching and on the profile. */
    isPrimary: boolean("isPrimary").default(false).notNull(),
    /** What is offered in this specialty: any of "service" | "sale" | "rental". NULL = all (rows saved before specialties had attributes). */
    offerTypes: json("offerTypes"),
    /** Sales channel for goods: retail, wholesale or both. NULL = not stated. */
    saleMode: mysqlEnum("saleMode", ["retail", "wholesale", "both"]),
    /** Smallest order accepted (AED). Requests with a lower stated budget are not matched. */
    minOrderValue: money("minOrderValue"),
    /** Largest quantity that can be supplied in one order, in capacityUnit (soft: lowers rank only). */
    capacityQty: decimal("capacityQty", { precision: 18, scale: 4 }),
    capacityUnit: varchar("capacityUnit", { length: 40 }),
    /** Free keywords (brands, sizes, materials) matched against request text. */
    keywords: json("keywords"),
    createdAt: created(),
  },
  (t) => ({ uniq: uniqueIndex("pc_unique").on(t.providerProfileId, t.categoryId), byCategory: index("pc_category").on(t.categoryId) }),
);

export const serviceAreas = mysqlTable("service_areas", {
  id: id(),
  providerProfileId: varchar("providerProfileId", { length: 26 }).notNull(),
  emirateCode: varchar("emirateCode", { length: 8 }).notNull(),
  city: varchar("city", { length: 100 }),
}, (t) => ({ byProfile: index("sa_profile").on(t.providerProfileId), byEmirate: index("sa_emirate").on(t.emirateCode) }));

export const portfolioItems = mysqlTable("portfolio_items", {
  id: id(),
  providerProfileId: varchar("providerProfileId", { length: 26 }).notNull(),
  title: varchar("title", { length: 200 }).notNull(),
  description: text("description"),
  imageKey: varchar("imageKey", { length: 500 }),
  anonymizedSummary: varchar("anonymizedSummary", { length: 500 }),
  consentConfirmed: boolean("consentConfirmed").default(false).notNull(),
  status: mysqlEnum("status", ["pending", "approved", "rejected"]).default("pending").notNull(),
  createdAt: created(),
});

export const verificationDocuments = mysqlTable("verification_documents", {
  id: id(),
  ownerUserId: int("ownerUserId").notNull(),
  providerProfileId: varchar("providerProfileId", { length: 26 }),
  orgId: varchar("orgId", { length: 26 }),
  type: mysqlEnum("type", ["trade_license", "identity", "insurance", "certification", "other"]).notNull(),
  storageKey: varchar("storageKey", { length: 500 }).notNull(),
  /** Random display name: never derived from the user's file name. */
  displayName: varchar("displayName", { length: 120 }).notNull(),
  mime: varchar("mime", { length: 120 }).notNull(),
  size: int("size").notNull(),
  sha256: varchar("sha256", { length: 64 }),
  /** upload security check (server/services/fileScan.ts): pending = built-in checks passed, no antivirus engine */
  scanStatus: mysqlEnum("scanStatus", ["pending", "clean", "quarantined", "rejected"]).default("pending").notNull(),
  scanNote: varchar("scanNote", { length: 400 }),
  expiresAt: timestamp("expiresAt"),
  status: mysqlEnum("status", ["pending", "approved", "rejected", "expired", "quarantined"]).default("pending").notNull(),
  reviewedByUserId: int("reviewedByUserId"),
  reviewedAt: timestamp("reviewedAt"),
  reviewNote: text("reviewNote"),
  createdAt: created(),
});

/* ---------------------------------------------------------------- catalog */
export const countries = mysqlTable("countries", {
  code: varchar("code", { length: 2 }).primaryKey(),
  nameAr: varchar("nameAr", { length: 100 }).notNull(),
  nameEn: varchar("nameEn", { length: 100 }).notNull(),
  currency: varchar("currency", { length: 3 }).notNull(),
  timezone: varchar("timezone", { length: 64 }).notNull(),
  isActive: boolean("isActive").default(false).notNull(),
  settings: json("settings"),
});

export const regions = mysqlTable(
  "regions",
  {
    id: id(),
    countryCode: varchar("countryCode", { length: 2 }).notNull(),
    code: varchar("code", { length: 16 }).notNull(),
    nameAr: varchar("nameAr", { length: 100 }).notNull(),
    nameEn: varchar("nameEn", { length: 100 }).notNull(),
    parentId: varchar("parentId", { length: 26 }),
    kind: mysqlEnum("kind", ["emirate", "city", "area"]).notNull(),
    sortOrder: int("sortOrder").default(0).notNull(),
    isActive: boolean("isActive").default(true).notNull(),
  },
  (t) => ({ code: uniqueIndex("rg_code").on(t.countryCode, t.code) }),
);

export const categories = mysqlTable(
  "categories",
  {
    id: varchar("id", { length: 26 }).primaryKey(),
    parentId: varchar("parentId", { length: 26 }),
    level: int("level").notNull(),
    path: varchar("path", { length: 40 }).notNull(),
    slug: varchar("slug", { length: 160 }).notNull(),
    nameAr: varchar("nameAr", { length: 200 }).notNull(),
    nameEn: varchar("nameEn", { length: 200 }).notNull(),
    descriptionAr: text("descriptionAr"),
    descriptionEn: text("descriptionEn"),
    icon: varchar("icon", { length: 60 }),
    imageKey: varchar("imageKey", { length: 500 }),
    aliases: json("aliases"),
    /** A "link" row: the same service listed under a second parent. Requests, specialties and matching use the canonical service. */
    canonicalId: varchar("canonicalId", { length: 26 }),
    sortOrder: int("sortOrder").default(0).notNull(),
    isActive: boolean("isActive").default(true).notNull(),
    requiresLicense: boolean("requiresLicense").default(false).notNull(),
    /** Regulated: contracting disabled until the market/licensing review is complete. */
    isRegulated: boolean("isRegulated").default(false).notNull(),
    regulatedReason: varchar("regulatedReason", { length: 300 }),
    countryAvailability: json("countryAvailability"),
    /** Display group of a section (category_groups.id); level 1 only. */
    groupId: varchar("groupId", { length: 26 }),
    /** Which licence the provider needs for this category, in both languages (with requiresLicense). */
    licenceAr: varchar("licenceAr", { length: 400 }),
    licenceEn: varchar("licenceEn", { length: 400 }),
    /** Archived: kept for the records that use it (requests, contracts, history) and hidden from every new choice. */
    archivedAt: timestamp("archivedAt"),
    archivedReason: varchar("archivedReason", { length: 300 }),
    /** 1 = the first catalog, 2 = the detailed taxonomy (seed/taxonomy-v2.json); categories added by staff keep the current version. */
    taxonomyVersion: int("taxonomyVersion").default(1).notNull(),
    createdAt: created(),
    updatedAt: updated(),
  },
  (t) => ({ slug: uniqueIndex("cat_slug").on(t.slug), path: uniqueIndex("cat_path").on(t.path), parent: index("cat_parent").on(t.parentId), level: index("cat_level").on(t.level), group: index("cat_group").on(t.groupId), live: index("cat_live").on(t.archivedAt, t.isActive, t.level) }),
);

/** The 12 display groups the sections are shown in (a level above the three-level tree, for choosing only). */
export const categoryGroups = mysqlTable(
  "category_groups",
  {
    id: varchar("id", { length: 26 }).primaryKey(),
    key: varchar("key", { length: 40 }).notNull(),
    nameAr: varchar("nameAr", { length: 200 }).notNull(),
    nameEn: varchar("nameEn", { length: 200 }).notNull(),
    icon: varchar("icon", { length: 60 }),
    sortOrder: int("sortOrder").default(0).notNull(),
    isActive: boolean("isActive").default(true).notNull(),
    createdAt: created(),
    updatedAt: updated(),
  },
  (t) => ({ key: uniqueIndex("cg_key").on(t.key) }),
);

/**
 * How each category of the old catalog was carried into the detailed taxonomy: reused (the same id now carries the
 * new name and place, so every record keeps working), merged (records that can move were moved to newCategoryId; the
 * old row is archived) or archived (no safe equivalent; kept for history). One row per old category, never deleted.
 */
export const categoryMigrationMap = mysqlTable(
  "category_migration_map",
  {
    id: varchar("id", { length: 26 }).primaryKey(),
    oldCategoryId: varchar("oldCategoryId", { length: 26 }).notNull(),
    oldPath: varchar("oldPath", { length: 40 }).notNull(),
    oldSlug: varchar("oldSlug", { length: 160 }).notNull(),
    oldLevel: int("oldLevel").notNull(),
    oldNameAr: varchar("oldNameAr", { length: 200 }).notNull(),
    oldNameEn: varchar("oldNameEn", { length: 200 }).notNull(),
    newCategoryId: varchar("newCategoryId", { length: 26 }),
    method: mysqlEnum("method", ["reused", "merged", "archived"]).notNull(),
    /** what was moved: {providerSpecialties, alerts, packages, products, templates, campaigns, openRequests} */
    moved: json("moved"),
    createdAt: created(),
  },
  (t) => ({ old: uniqueIndex("cmm_old").on(t.oldCategoryId), oldSlug: index("cmm_old_slug").on(t.oldSlug), target: index("cmm_new").on(t.newCategoryId) }),
);

/** «Didn't find it?»: a person described their need, the platform suggested a category; staff review new ones here. */
export const categorySuggestions = mysqlTable(
  "category_suggestions",
  {
    id: varchar("id", { length: 26 }).primaryKey(),
    userId: int("userId"),
    text: varchar("text", { length: 1000 }).notNull(),
    /** the existing category suggested (null when nothing fitted) */
    suggestedCategoryId: varchar("suggestedCategoryId", { length: 26 }),
    /** a new specialty proposed when nothing fitted */
    proposedNameAr: varchar("proposedNameAr", { length: 200 }),
    proposedNameEn: varchar("proposedNameEn", { length: 200 }),
    proposedParentId: varchar("proposedParentId", { length: 26 }),
    source: mysqlEnum("source", ["ai", "rules"]).default("rules").notNull(),
    status: mysqlEnum("status", ["pending", "accepted", "added", "rejected"]).default("pending").notNull(),
    resolvedCategoryId: varchar("resolvedCategoryId", { length: 26 }),
    reviewedBy: int("reviewedBy"),
    reviewedAt: timestamp("reviewedAt"),
    createdAt: created(),
  },
  (t) => ({ status: index("cs_status").on(t.status, t.createdAt) }),
);

export const categoryFields = mysqlTable("category_fields", {
  id: id(),
  categoryId: varchar("categoryId", { length: 26 }).notNull(),
  key: varchar("key", { length: 60 }).notNull(),
  type: mysqlEnum("type", ["text", "number", "unit", "date", "select", "multiselect", "file", "location", "boolean"]).notNull(),
  labelAr: varchar("labelAr", { length: 200 }).notNull(),
  labelEn: varchar("labelEn", { length: 200 }).notNull(),
  required: boolean("required").default(false).notNull(),
  options: json("options"),
  validation: json("validation"),
  /** [{field, equals, value}] — field shown only when condition holds */
  conditional: json("conditional"),
  sortOrder: int("sortOrder").default(0).notNull(),
  isActive: boolean("isActive").default(true).notNull(),
});

/* --------------------------------------------------------------- requests */
export const serviceRequests = mysqlTable(
  "service_requests",
  {
    id: id(),
    requestNo: varchar("requestNo", { length: 32 }).notNull().unique(),
    buyerUserId: int("buyerUserId").notNull(),
    buyerOrgId: varchar("buyerOrgId", { length: 26 }),
    branchId: varchar("branchId", { length: 26 }),
    costCenterId: varchar("costCenterId", { length: 26 }),
    /** the company's own reference (its purchase requisition number), shown on the request, contract and reports */
    internalRef: varchar("internalRef", { length: 80 }),
    title: varchar("title", { length: 300 }).notNull(),
    description: text("description"),
    categoryId: varchar("categoryId", { length: 26 }),
    requestType: mysqlEnum("requestType", ["service", "recurring", "supply", "rental", "multiphase", "tender", "rfi", "rfq", "rfp"]).default("service").notNull(),
    /**
     * What the buyer chose, as one of the request kinds (shared/requestTypes.ts REQUEST_KINDS): purchase, supply, service,
     * recurring (periodic maintenance contract), rental, purchase_install, rental_install, project, supply_agreement.
     * requestType stays the engine type that matching, offers and contracts use (purchase_install → supply, …).
     */
    requestKind: varchar("requestKind", { length: 32 }),
    competitionMode: mysqlEnum("competitionMode", ["rfq", "auction", "sealed"]).default("rfq").notNull(),
    status: mysqlEnum("status", ["draft", "pending_approval", "published", "closed", "awarded", "partially_awarded", "no_award", "in_progress", "completed", "cancelled", "expired", "disputed"]).default("draft").notNull(),
    version: int("version").default(1).notNull(),
    currency: varchar("currency", { length: 3 }).default("AED").notNull(),
    budget: money("budget"),
    budgetVisible: boolean("budgetVisible").default(false).notNull(),
    emirateCode: varchar("emirateCode", { length: 8 }),
    city: varchar("city", { length: 120 }),
    area: varchar("area", { length: 200 }),
    /** {line1, notes} — PRIVATE, never sent to providers before a reveal. */
    privateAddress: json("privateAddress"),
    executionMode: mysqlEnum("executionMode", ["onsite", "remote", "hybrid"]).default("onsite").notNull(),
    urgency: mysqlEnum("urgency", ["low", "normal", "high"]).default("normal").notNull(),
    startDate: timestamp("startDate"),
    quotesDeadline: timestamp("quotesDeadline").notNull(),
    warrantyMonths: int("warrantyMonths"),
    paymentTerms: varchar("paymentTerms", { length: 400 }),
    /** The buyer's proposed payment schedule (shared/paymentPlan.ts), if any. Free-text paymentTerms stays as a note. */
    paymentPlan: json("paymentPlan"),
    siteVisitRequired: boolean("siteVisitRequired").default(false).notNull(),
    visitWindow: varchar("visitWindow", { length: 200 }),
    evaluationCriteria: json("evaluationCriteria"),
    allowPartialAward: boolean("allowPartialAward").default(false).notNull(),
    visibility: mysqlEnum("visibility", ["public", "invited", "approved_suppliers"]).default("public").notNull(),
    contactName: varchar("contactName", { length: 200 }),
    contactPhone: varchar("contactPhone", { length: 40 }),
    contactEmail: varchar("contactEmail", { length: 320 }),
    searchText: text("searchText"),
    createdByUserId: int("createdByUserId").notNull(),
    publishedAt: timestamp("publishedAt"),
    closedAt: timestamp("closedAt"),
    cancelledReason: varchar("cancelledReason", { length: 400 }),
    sourceTemplateId: varchar("sourceTemplateId", { length: 26 }),
    /** Set when a service provider sources materials for one of its own projects: only suppliers compete. */
    sourcingProjectId: varchar("sourcingProjectId", { length: 26 }),
    /** Set by the client for one request it is creating (smart request box): a retry or double click returns the same request. */
    clientRef: varchar("clientRef", { length: 64 }),
    /** one of the person's saved sites (buyer_sites); a company request uses branchId */
    siteId: varchar("siteId", { length: 26 }),
    /** urgent request: offers within hours, sent at once to available providers in the emirate */
    emergency: boolean("emergency").default(false).notNull(),
    /** group request: neighbours join with their own units through this code until the organizer publishes */
    groupCode: varchar("groupCode", { length: 16 }),
    /** group request: when the wait for neighbours ends and the request publishes by itself (null = the organizer publishes) */
    groupAutoPublishAt: timestamp("groupAutoPublishAt"),
    /**
     * group request listed for nearby neighbours («طلبات جماعية قريبة منك»): the organizer chose to show it.
     * Only an approximate point (rounded to ~100 m) is kept; never an address or a name.
     */
    groupListed: boolean("groupListed").default(false).notNull(),
    nearLat: decimal("nearLat", { precision: 7, scale: 3 }),
    nearLng: decimal("nearLng", { precision: 7, scale: 3 }),
    /** the building or compound name as the organizer wrote it, so neighbours there see «in your compound» */
    communityName: varchar("communityName", { length: 120 }),
    /** «حارتي» building account: a request its manager shared with the building's residents */
    buildingId: varchar("buildingId", { length: 26 }),
    /** ordered from a provider's fixed-price package (no competition) */
    packageId: varchar("packageId", { length: 26 }),
    createdAt: created(),
    updatedAt: updated(),
  },
  (t) => ({
    buyer: index("sr_buyer").on(t.buyerUserId, t.status),
    groupCode: uniqueIndex("sr_group_code").on(t.groupCode),
    nearby: index("sr_group_nearby").on(t.groupListed, t.nearLat, t.nearLng),
    byBuilding: index("sr_building").on(t.buildingId),
    site: index("sr_site").on(t.siteId),
    sourcing: index("sr_sourcing").on(t.sourcingProjectId),
    org: index("sr_org").on(t.buyerOrgId, t.status),
    statusDeadline: index("sr_status_deadline").on(t.status, t.quotesDeadline),
    category: index("sr_category").on(t.categoryId),
    clientRef: uniqueIndex("sr_buyer_client_ref").on(t.buyerUserId, t.clientRef),
  }),
);

export const requestVersions = mysqlTable(
  "request_versions",
  {
    id: id(),
    requestId: varchar("requestId", { length: 26 }).notNull(),
    version: int("version").notNull(),
    snapshot: json("snapshot").notNull(),
    changedByUserId: int("changedByUserId").notNull(),
    changeSummary: varchar("changeSummary", { length: 500 }),
    isMaterial: boolean("isMaterial").default(false).notNull(),
    createdAt: created(),
  },
  (t) => ({ uniq: uniqueIndex("rv_unique").on(t.requestId, t.version) }),
);

export const requestItems = mysqlTable("request_items", {
  id: id(),
  requestId: varchar("requestId", { length: 26 }).notNull(),
  itemNo: int("itemNo").notNull(),
  description: varchar("description", { length: 1000 }).notNull(),
  specs: text("specs"),
  quantity: decimal("quantity", { precision: 18, scale: 4 }).default("1").notNull(),
  unit: varchar("unit", { length: 40 }),
  deliveryDate: timestamp("deliveryDate"),
  alternativesAllowed: boolean("alternativesAllowed").default(false).notNull(),
  isMandatory: boolean("isMandatory").default(true).notNull(),
  awardedQuantity: decimal("awardedQuantity", { precision: 18, scale: 4 }).default("0").notNull(),
  rentalPeriodValue: int("rentalPeriodValue"),
  rentalPeriodUnit: varchar("rentalPeriodUnit", { length: 16 }),
  sortOrder: int("sortOrder").default(0).notNull(),
  // WF-N6: the buyer ended the competition on what is left of this line without awarding it. NULL = not ended.
  // The line's state is derived (awarded / ended / open), never stored as text. The audit log keeps the full record.
  closedWithoutAwardAt: timestamp("closedWithoutAwardAt"),
  closedWithoutAwardByUserId: int("closedWithoutAwardByUserId"), // users.id, logical link (no FK, like decidedByUserId)
  closedWithoutAwardReason: varchar("closedWithoutAwardReason", { length: 500 }),
}, (t) => ({ byRequest: index("ri_request").on(t.requestId, t.itemNo) }));

export const requestFieldValues = mysqlTable("request_field_values", {
  id: id(),
  requestId: varchar("requestId", { length: 26 }).notNull(),
  fieldId: varchar("fieldId", { length: 26 }).notNull(),
  value: json("value"),
});

/**
 * A buyer's favourite providers: only providers the buyer (or one of the buyer's companies) has already
 * contracted with, so identities are known and anonymity before award is never broken. Used to invite
 * them to new requests.
 */
export const favoriteProviders = mysqlTable(
  "favorite_providers",
  {
    id: id(),
    userId: int("userId").notNull(),
    providerUserId: int("providerUserId").notNull(),
    note: varchar("note", { length: 300 }),
    createdAt: created(),
  },
  (t) => ({ uniq: uniqueIndex("fav_user_provider").on(t.userId, t.providerUserId) })
);

/** A company keeps a provider away from its requests (internal reason, never shown to the provider). Removing keeps the row (removedAt). */
export const orgProviderExclusions = mysqlTable(
  "org_provider_exclusions",
  {
    id: id(),
    orgId: varchar("orgId", { length: 26 }).notNull(),
    providerProfileId: varchar("providerProfileId", { length: 26 }).notNull(),
    reason: varchar("reason", { length: 300 }),
    createdByUserId: int("createdByUserId").notNull(),
    removedAt: timestamp("removedAt"),
    removedByUserId: int("removedByUserId"),
    createdAt: created(),
  },
  (t) => ({ org: index("ope_org").on(t.orgId, t.removedAt), prov: index("ope_provider").on(t.providerProfileId, t.removedAt) }),
);

export const requestInvitations = mysqlTable("request_invitations", {
  id: id(),
  requestId: varchar("requestId", { length: 26 }).notNull(),
  providerUserId: int("providerUserId").notNull(),
  invitedByUserId: int("invitedByUserId").notNull(),
  status: mysqlEnum("status", ["sent", "accepted", "declined"]).default("sent").notNull(),
  createdAt: created(),
});

/** Public clarifications: a provider asks about a request, the buyer answers once and every bidder sees it (the asker is never named). */
export const requestQuestions = mysqlTable(
  "request_questions",
  {
    id: id(),
    requestId: varchar("requestId", { length: 26 }).notNull(),
    askedByUserId: int("askedByUserId").notNull(),
    question: varchar("question", { length: 1000 }).notNull(),
    answer: text("answer"),
    answeredByUserId: int("answeredByUserId"),
    answeredAt: timestamp("answeredAt"),
    /** open: waiting for the buyer; answered: public to everyone who can see the request; hidden: set aside by the buyer, seen only by the asker. */
    status: mysqlEnum("status", ["open", "answered", "hidden"]).default("open").notNull(),
    createdAt: created(),
  },
  (t) => ({ req: index("rq_req_status").on(t.requestId, t.status), asker: index("rq_asker").on(t.askedByUserId) }),
);

/** Which providers opened a request (first and last time). Used to remind those who looked but did not send an offer. */
export const requestViews = mysqlTable(
  "request_views",
  {
    id: id(),
    requestId: varchar("requestId", { length: 26 }).notNull(),
    providerUserId: int("providerUserId").notNull(),
    firstViewedAt: timestamp("firstViewedAt").defaultNow().notNull(),
    lastViewedAt: timestamp("lastViewedAt").defaultNow().notNull(),
  },
  (t) => ({ uniq: uniqueIndex("rv_req_provider").on(t.requestId, t.providerUserId) }),
);

export const savedSearches = mysqlTable("saved_searches", {
  id: id(),
  userId: int("userId").notNull(),
  name: varchar("name", { length: 120 }).notNull(),
  filters: json("filters").notNull(),
  createdAt: created(),
});

export const attachments = mysqlTable("attachments", {
  id: id(),
  ownerUserId: int("ownerUserId").notNull(),
  requestId: varchar("requestId", { length: 26 }),
  quotationId: varchar("quotationId", { length: 26 }),
  messageId: varchar("messageId", { length: 26 }),
  /** Conversation a draft attachment was uploaded to (messages context); set before messageId exists. */
  conversationId: varchar("conversationId", { length: 26 }),
  disputeId: varchar("disputeId", { length: 26 }),
  /** "delivery" files: the project they belong to, and the milestone or warranty claim they prove (null while still a draft). */
  projectId: varchar("projectId", { length: 26 }),
  milestoneId: varchar("milestoneId", { length: 26 }),
  warrantyClaimId: varchar("warrantyClaimId", { length: 26 }),
  context: mysqlEnum("context", ["request", "quotation", "message", "verification", "dispute", "delivery", "portfolio"]).notNull(),
  storageKey: varchar("storageKey", { length: 500 }).notNull(),
  displayName: varchar("displayName", { length: 200 }).notNull(),
  mime: varchar("mime", { length: 120 }).notNull(),
  size: int("size").notNull(),
  sha256: varchar("sha256", { length: 64 }),
  scanStatus: mysqlEnum("scanStatus", ["pending", "clean", "quarantined", "rejected"]).default("pending").notNull(),
  scanNote: varchar("scanNote", { length: 400 }),
  visibility: mysqlEnum("visibility", ["participants", "buyer_only", "owner_only", "support"]).default("participants").notNull(),
  createdAt: created(),
}, (t) => ({ byRequest: index("att_request").on(t.requestId), byQuotation: index("att_quotation").on(t.quotationId), byMessage: index("att_message").on(t.messageId), byProject: index("att_project").on(t.projectId) }));

/* --------------------------------------------------------------- auctions */
export const auctions = mysqlTable(
  "auctions",
  {
    id: id(),
    auctionNo: varchar("auctionNo", { length: 32 }).unique(),
    requestId: varchar("requestId", { length: 26 }).notNull().unique(),
    status: mysqlEnum("status", ["scheduled", "running", "closed", "cancelled"]).default("scheduled").notNull(),
    startAt: timestamp("startAt").notNull(),
    endAt: timestamp("endAt").notNull(),
    currency: varchar("currency", { length: 3 }).default("AED").notNull(),
    decrementType: mysqlEnum("decrementType", ["amount", "percent"]).default("amount").notNull(),
    decrementValue: money("decrementValue").notNull(),
    minBid: money("minBid"),
    maxBid: money("maxBid"),
    antiSnipeEnabled: boolean("antiSnipeEnabled").default(true).notNull(),
    antiSnipeWindowSec: int("antiSnipeWindowSec").default(120).notNull(),
    antiSnipeExtendSec: int("antiSnipeExtendSec").default(120).notNull(),
    maxExtensions: int("maxExtensions").default(5).notNull(),
    extensionsUsed: int("extensionsUsed").default(0).notNull(),
    showBestPrice: boolean("showBestPrice").default(true).notNull(),
    rulesText: text("rulesText"),
    version: int("version").default(1).notNull(),
    createdAt: created(),
  },
  (t) => ({ statusEnd: index("au_status_end").on(t.status, t.endAt) }),
);

export const auctionExtensions = mysqlTable("auction_extensions", {
  id: id(),
  auctionId: varchar("auctionId", { length: 26 }).notNull(),
  previousEndAt: timestamp("previousEndAt").notNull(),
  newEndAt: timestamp("newEndAt").notNull(),
  triggeredByBidId: varchar("triggeredByBidId", { length: 26 }),
  createdAt: created(),
});

export const bids = mysqlTable(
  "bids",
  {
    id: id(),
    auctionId: varchar("auctionId", { length: 26 }).notNull(),
    requestId: varchar("requestId", { length: 26 }).notNull(),
    quotationId: varchar("quotationId", { length: 26 }).notNull(),
    providerUserId: int("providerUserId").notNull(),
    amount: money("amount").notNull(),
    seq: int("seq").notNull(),
    status: mysqlEnum("status", ["active", "withdrawn", "invalid"]).default("active").notNull(),
    idempotencyKey: varchar("idempotencyKey", { length: 80 }).notNull(),
    createdAt: created(),
  },
  (t) => ({
    uniq: uniqueIndex("bid_idem").on(t.auctionId, t.idempotencyKey),
    provider: index("bid_provider").on(t.auctionId, t.providerUserId, t.status),
  }),
);

export const auctionWithdrawals = mysqlTable("auction_withdrawals", {
  id: id(),
  bidId: varchar("bidId", { length: 26 }).notNull(),
  auctionId: varchar("auctionId", { length: 26 }).notNull(),
  providerUserId: int("providerUserId").notNull(),
  reason: varchar("reason", { length: 500 }).notNull(),
  status: mysqlEnum("status", ["requested", "approved", "rejected"]).default("requested").notNull(),
  reviewedByUserId: int("reviewedByUserId"),
  /** When staff decided, and the note sent to the provider with the decision. */
  reviewedAt: timestamp("reviewedAt"),
  decisionNote: varchar("decisionNote", { length: 500 }),
  createdAt: created(),
});

/* ------------------------------------------------------------- quotations */
export const quotations = mysqlTable(
  "quotations",
  {
    id: id(),
    quoteNo: varchar("quoteNo", { length: 32 }).notNull().unique(),
    requestId: varchar("requestId", { length: 26 }).notNull(),
    providerUserId: int("providerUserId").notNull(),
    providerProfileId: varchar("providerProfileId", { length: 26 }).notNull(),
    providerOrgId: varchar("providerOrgId", { length: 26 }),
    /** Per-request anonymous alias: A, B, C ... unique per request. */
    alias: varchar("alias", { length: 4 }).notNull(),
    version: int("version").default(1).notNull(),
    status: mysqlEnum("status", ["draft", "submitted", "revised", "withdrawn", "shortlisted", "accepted", "rejected", "expired"]).default("draft").notNull(),
    currency: varchar("currency", { length: 3 }).default("AED").notNull(),
    pricingModel: mysqlEnum("pricingModel", ["fixed", "hourly", "daily", "monthly", "unit_price", "unit_rental"]).default("fixed").notNull(),
    subtotal: money("subtotal").default("0").notNull(),
    discountTotal: money("discountTotal").default("0").notNull(),
    transportFee: money("transportFee").default("0").notNull(),
    installationFee: money("installationFee").default("0").notNull(),
    taxTotal: money("taxTotal").default("0").notNull(),
    taxInclusive: boolean("taxInclusive").default(false).notNull(),
    grandTotal: money("grandTotal").default("0").notNull(),
    timelineDays: int("timelineDays"),
    warrantyMonths: int("warrantyMonths"),
    validUntil: timestamp("validUntil"),
    paymentTerms: varchar("paymentTerms", { length: 400 }),
    /** The offer's payment schedule: the buyer's plan accepted as is, or the provider's own proposal. */
    paymentPlan: json("paymentPlan"),
    inclusions: text("inclusions"),
    exclusions: text("exclusions"),
    alternatives: text("alternatives"),
    notes: text("notes"),
    taxSnapshot: json("taxSnapshot"),
    submittedAt: timestamp("submittedAt"),
    decidedAt: timestamp("decidedAt"),
    decisionReason: varchar("decisionReason", { length: 500 }),
    /** Why the buyer chose another offer: comma-joined codes from shared/lossReasons (no free text, no identities). */
    lossReasons: varchar("lossReasons", { length: 120 }),
    withdrawnReason: varchar("withdrawnReason", { length: 500 }),
    shortlisted: boolean("shortlisted").default(false).notNull(),
    needsReconfirmation: boolean("needsReconfirmation").default(false).notNull(),
    /** the buyer asked the provider to extend how long the offer stays valid (cleared when the provider extends it) */
    extensionRequestedAt: timestamp("extensionRequestedAt"),
    extensionRequestedBy: int("extensionRequestedBy"),
    /** Buyer's internal evaluation: set aside (reversible, not a rejection; the provider is not told). */
    excludedAt: timestamp("excludedAt"),
    excludedReason: varchar("excludedReason", { length: 300 }),
    excludedBy: int("excludedBy"),
    forRequestVersion: int("forRequestVersion").notNull(),
    currentVersionId: varchar("currentVersionId", { length: 26 }),
    createdAt: created(),
    updatedAt: updated(),
  },
  (t) => ({
    uniq: uniqueIndex("qt_req_provider").on(t.requestId, t.providerUserId),
    req: index("qt_req").on(t.requestId, t.status),
    provider: index("qt_provider").on(t.providerUserId, t.status),
  }),
);

export const quotationVersions = mysqlTable(
  "quotation_versions",
  {
    id: id(),
    quotationId: varchar("quotationId", { length: 26 }).notNull(),
    version: int("version").notNull(),
    snapshot: json("snapshot").notNull(),
    createdAt: created(),
  },
  (t) => ({ uniq: uniqueIndex("qv_unique").on(t.quotationId, t.version) }),
);

/**
 * Best-and-final-offer round: after offers close, the buyer invites a few offers to give one final price.
 * Invited providers stay anonymous and see nothing about the others; the final price can only go down.
 */
export const finalOfferRounds = mysqlTable(
  "final_offer_rounds",
  {
    id: id(),
    requestId: varchar("requestId", { length: 26 }).notNull(),
    roundNo: int("roundNo").notNull(),
    /** Invited quotation ids (2–5). */
    quotationIds: json("quotationIds").notNull(),
    deadline: timestamp("deadline").notNull(),
    message: varchar("message", { length: 1000 }),
    status: mysqlEnum("status", ["open", "closed", "cancelled"]).default("open").notNull(),
    createdByUserId: int("createdByUserId").notNull(),
    closedAt: timestamp("closedAt"),
    createdAt: created(),
  },
  (t) => ({ uniq: uniqueIndex("for_req_round").on(t.requestId, t.roundNo), st: index("for_status_deadline").on(t.status, t.deadline) }),
);

export const finalOfferResponses = mysqlTable(
  "final_offer_responses",
  {
    id: id(),
    roundId: varchar("roundId", { length: 26 }).notNull(),
    quotationId: varchar("quotationId", { length: 26 }).notNull(),
    previousTotal: money("previousTotal").notNull(),
    finalTotal: money("finalTotal").notNull(),
    version: int("version").notNull(),
    createdAt: created(),
  },
  (t) => ({ uniq: uniqueIndex("forr_round_quote").on(t.roundId, t.quotationId) }),
);

export const quotationItems = mysqlTable("quotation_items", {
  id: id(),
  quotationId: varchar("quotationId", { length: 26 }).notNull(),
  requestItemId: varchar("requestItemId", { length: 26 }),
  /** Catalog product this line was priced from (supplier quotes). Never shown to buyers as an identity. */
  supplierProductId: varchar("supplierProductId", { length: 26 }),
  /** The catalog's own unit price for this quantity when the line was priced (quantity breaks applied). The line's
   *  unitPrice is the price offered and agreed; it may be lower or higher. Kept for the merchant's records only. */
  catalogUnitPrice: decimal("catalogUnitPrice", { precision: 18, scale: 4 }),
  description: varchar("description", { length: 1000 }).notNull(),
  quantity: decimal("quantity", { precision: 18, scale: 4 }).notNull(),
  unit: varchar("unit", { length: 40 }),
  unitPrice: decimal("unitPrice", { precision: 18, scale: 4 }).notNull(),
  discountPct: decimal("discountPct", { precision: 6, scale: 4 }).default("0").notNull(),
  taxRatePct: decimal("taxRatePct", { precision: 6, scale: 4 }).default("0").notNull(),
  lineNet: money("lineNet").notNull(),
  taxAmount: money("taxAmount").notNull(),
  lineTotal: money("lineTotal").notNull(),
  isAlternative: boolean("isAlternative").default(false).notNull(),
  sortOrder: int("sortOrder").default(0).notNull(),
}, (t) => ({ byQuotation: index("qi_quotation").on(t.quotationId, t.sortOrder) }));

/* ------------------------------------------------------ awards & contracts */
export const awards = mysqlTable(
  "awards",
  {
    id: id(),
    awardNo: varchar("awardNo", { length: 32 }).notNull().unique(),
    requestId: varchar("requestId", { length: 26 }).notNull(),
    quotationId: varchar("quotationId", { length: 26 }).notNull(),
    providerUserId: int("providerUserId").notNull(),
    buyerUserId: int("buyerUserId").notNull(),
    buyerOrgId: varchar("buyerOrgId", { length: 26 }),
    amount: money("amount").notNull(),
    currency: varchar("currency", { length: 3 }).notNull(),
    status: mysqlEnum("status", ["active", "cancelled"]).default("active").notNull(),
    reason: varchar("reason", { length: 500 }),
    decidedByUserId: int("decidedByUserId").notNull(),
    createdAt: created(),
  },
  (t) => ({
    req: index("aw_req").on(t.requestId, t.status),
    uniq: uniqueIndex("aw_quote").on(t.quotationId),
    buyer: index("aw_buyer").on(t.buyerUserId, t.status),
    provider: index("aw_provider").on(t.providerUserId, t.status),
    buyerOrg: index("aw_buyer_org").on(t.buyerOrgId, t.status),
  }),
);

export const awardItems = mysqlTable("award_items", {
  id: id(),
  awardId: varchar("awardId", { length: 26 }).notNull(),
  requestItemId: varchar("requestItemId", { length: 26 }).notNull(),
  quotationId: varchar("quotationId", { length: 26 }).notNull(),
  quantity: decimal("quantity", { precision: 18, scale: 4 }).notNull(),
  unitPrice: money("unitPrice").notNull(),
  lineTotal: money("lineTotal").notNull(),
}, (t) => ({ award: index("awi_award").on(t.awardId) }));

export const contracts = mysqlTable("contracts", {
  id: id(),
  contractNo: varchar("contractNo", { length: 32 }).notNull().unique(),
  requestId: varchar("requestId", { length: 26 }).notNull(),
  awardId: varchar("awardId", { length: 26 }).notNull(),
  type: mysqlEnum("type", ["service_contract", "purchase_order", "lpo", "rental_agreement"]).default("service_contract").notNull(),
  buyerUserId: int("buyerUserId").notNull(),
  buyerOrgId: varchar("buyerOrgId", { length: 26 }),
  providerUserId: int("providerUserId").notNull(),
  providerOrgId: varchar("providerOrgId", { length: 26 }),
  status: mysqlEnum("status", ["draft", "issued", "signed_buyer", "signed_provider", "active", "completed", "cancelled", "disputed"]).default("issued").notNull(),
  snapshot: json("snapshot").notNull(),
  total: money("total").notNull(),
  currency: varchar("currency", { length: 3 }).notNull(),
  version: int("version").default(1).notNull(),
  issuedAt: timestamp("issuedAt").defaultNow().notNull(),
  buyerSignedAt: timestamp("buyerSignedAt"),
  buyerSignedBy: int("buyerSignedBy"),
  providerSignedAt: timestamp("providerSignedAt"),
  providerSignedBy: int("providerSignedBy"),
  identityRevealedAt: timestamp("identityRevealedAt"),
  createdAt: created(),
  updatedAt: updated(),
}, (t) => ({
  buyer: index("ct_buyer").on(t.buyerUserId, t.status),
  provider: index("ct_provider").on(t.providerUserId, t.status),
  buyerOrg: index("ct_buyer_org").on(t.buyerOrgId, t.status),
  providerOrg: index("ct_provider_org").on(t.providerOrgId, t.status),
  request: index("ct_request").on(t.requestId),
  award: index("ct_award").on(t.awardId),
}));

export const contractSignatures = mysqlTable(
  "contract_signatures",
  {
    id: id(),
    contractId: varchar("contractId", { length: 26 }).notNull(),
    side: mysqlEnum("side", ["buyer", "provider"]).notNull(),
    signerUserId: int("signerUserId").notNull(),
    typedName: varchar("typedName", { length: 200 }).notNull(),
    method: mysqlEnum("method", ["typed_electronic_acceptance"]).default("typed_electronic_acceptance").notNull(),
    documentHash: varchar("documentHash", { length: 64 }).notNull(),
    signedAt: timestamp("signedAt").defaultNow().notNull(),
    ipAddress: varchar("ipAddress", { length: 64 }),
    userAgent: varchar("userAgent", { length: 500 }),
    createdAt: created(),
  },
  (t) => ({ contract: index("cs_contract").on(t.contractId), uniqueSide: uniqueIndex("cs_contract_side").on(t.contractId, t.side) }),
);

export const projects = mysqlTable("projects", {
  id: id(),
  projectNo: varchar("projectNo", { length: 32 }).notNull().unique(),
  requestId: varchar("requestId", { length: 26 }).notNull(),
  awardId: varchar("awardId", { length: 26 }).notNull(),
  contractId: varchar("contractId", { length: 26 }).notNull(),
  buyerUserId: int("buyerUserId").notNull(),
  buyerOrgId: varchar("buyerOrgId", { length: 26 }),
  providerUserId: int("providerUserId").notNull(),
  providerOrgId: varchar("providerOrgId", { length: 26 }),
  title: varchar("title", { length: 300 }).notNull(),
  status: mysqlEnum("status", ["awaiting_confirmation", "scheduled", "in_progress", "awaiting_acceptance", "completed", "cancelled", "disputed"]).default("awaiting_confirmation").notNull(),
  scopeSnapshot: json("scopeSnapshot"),
  priceSnapshot: json("priceSnapshot"),
  startDate: timestamp("startDate"),
  endDate: timestamp("endDate"),
  rentalReturnDate: timestamp("rentalReturnDate"),
  progress: int("progress").default(0).notNull(),
  /** Agreed warranty (from the contract) and when it ends, counted from the accepted handover. */
  warrantyMonths: int("warrantyMonths"),
  warrantyEndsAt: timestamp("warrantyEndsAt"),
  /** The team member each side put in charge (company / provider company only); gets the project's notifications too. */
  buyerOwnerUserId: int("buyerOwnerUserId"),
  providerOwnerUserId: int("providerOwnerUserId"),
  createdAt: created(),
  updatedAt: updated(),
}, (t) => ({
  provider: index("pj_provider").on(t.providerUserId, t.status),
  buyer: index("pj_buyer").on(t.buyerUserId, t.status),
  buyerOrg: index("pj_buyer_org").on(t.buyerOrgId, t.status),
  providerOrg: index("pj_provider_org").on(t.providerOrgId, t.status),
  contract: index("pj_contract").on(t.contractId),
  request: index("pj_request").on(t.requestId),
  award: index("pj_award").on(t.awardId),
}));

/** A buyer reports a defect under a completed project's warranty; the provider answers, fixes it, and the buyer confirms. */
export const warrantyClaims = mysqlTable(
  "warranty_claims",
  {
    id: id(),
    claimNo: varchar("claimNo", { length: 32 }).notNull().unique(),
    projectId: varchar("projectId", { length: 26 }).notNull(),
    openedByUserId: int("openedByUserId").notNull(),
    description: text("description").notNull(),
    /** open: waiting for the provider; accepted: the provider will fix it; fixed: the provider says it is done; closed: the buyer confirmed; declined: the provider says it is not covered. */
    status: mysqlEnum("status", ["open", "accepted", "fixed", "closed", "declined"]).default("open").notNull(),
    providerNote: text("providerNote"),
    visitAt: timestamp("visitAt"),
    respondedAt: timestamp("respondedAt"),
    fixedAt: timestamp("fixedAt"),
    closedAt: timestamp("closedAt"),
    createdAt: created(),
    updatedAt: updated(),
  },
  (t) => ({ project: index("wc_project").on(t.projectId, t.status) }),
);

export const milestones = mysqlTable("milestones", {
  id: id(),
  projectId: varchar("projectId", { length: 26 }).notNull(),
  title: varchar("title", { length: 300 }).notNull(),
  dueDate: timestamp("dueDate"),
  status: mysqlEnum("status", ["pending", "in_progress", "completed", "accepted", "rejected"]).default("pending").notNull(),
  amount: money("amount"),
  completedAt: timestamp("completedAt"),
  acceptedAt: timestamp("acceptedAt"),
  notes: text("notes"),
  sortOrder: int("sortOrder").default(0).notNull(),
}, (t) => ({ project: index("ms_project").on(t.projectId) }));

export const changeOrders = mysqlTable("change_orders", {
  id: id(),
  projectId: varchar("projectId", { length: 26 }).notNull(),
  changeNo: int("changeNo").notNull(),
  description: text("description").notNull(),
  priceDelta: money("priceDelta").default("0").notNull(),
  timeDeltaDays: int("timeDeltaDays").default(0).notNull(),
  status: mysqlEnum("status", ["pending", "buyer_approved", "provider_approved", "approved", "rejected", "cancelled"]).default("pending").notNull(),
  requestedByUserId: int("requestedByUserId").notNull(),
  buyerApprovedAt: timestamp("buyerApprovedAt"),
  providerApprovedAt: timestamp("providerApprovedAt"),
  createdAt: created(),
});

export const deliveryReceipts = mysqlTable("delivery_receipts", {
  id: id(),
  receiptNo: varchar("receiptNo", { length: 32 }).notNull().unique(),
  projectId: varchar("projectId", { length: 26 }).notNull(),
  type: mysqlEnum("type", ["service_receipt", "delivery_note", "partial_delivery"]).default("service_receipt").notNull(),
  items: json("items"),
  notes: text("notes"),
  status: mysqlEnum("status", ["draft", "submitted", "accepted", "rejected"]).default("submitted").notNull(),
  submittedByUserId: int("submittedByUserId").notNull(),
  acceptedByUserId: int("acceptedByUserId"),
  acceptedAt: timestamp("acceptedAt"),
  rejectionReason: varchar("rejectionReason", { length: 400 }),
  createdAt: created(),
}, (t) => ({ project: index("dr_project").on(t.projectId) }));

export const siteVisits = mysqlTable("site_visits", {
  id: id(),
  requestId: varchar("requestId", { length: 26 }).notNull(),
  providerUserId: int("providerUserId").notNull(),
  proposedAt: timestamp("proposedAt").notNull(),
  status: mysqlEnum("status", ["requested", "approved", "declined", "completed", "cancelled"]).default("requested").notNull(),
  decidedByUserId: int("decidedByUserId"),
  note: varchar("note", { length: 400 }),
  createdAt: created(),
});

/* ------------------------------------------------------------ billing */
/** Annual maintenance contract (AMC) plan on a service project: scheduled visits, call-out SLA and periodic billing. */
export const maintenancePlans = mysqlTable("maintenance_plans", {
  id: id(),
  projectId: varchar("projectId", { length: 26 }).notNull(),
  contractId: varchar("contractId", { length: 26 }).notNull(),
  startDate: timestamp("startDate").notNull(),
  endDate: timestamp("endDate").notNull(),
  termMonths: int("termMonths").notNull(),
  visitFrequency: mysqlEnum("visitFrequency", ["monthly", "quarterly", "semiannual", "annual"]).notNull(),
  billingCycle: mysqlEnum("billingCycle", ["monthly", "quarterly", "semiannual", "annual", "upfront"]).notNull(),
  responseHours: int("responseHours").notNull(),
  includedCallouts: int("includedCallouts").default(0).notNull(),
  scopeNote: varchar("scopeNote", { length: 2000 }),
  status: mysqlEnum("status", ["proposed", "active", "declined", "ended", "cancelled"]).default("proposed").notNull(),
  decisionNote: varchar("decisionNote", { length: 500 }),
  proposedByUserId: int("proposedByUserId").notNull(),
  decidedByUserId: int("decidedByUserId"),
  activatedAt: timestamp("activatedAt"),
  createdAt: created(),
}, (t) => ({ proj: index("mp_project").on(t.projectId, t.status), st: index("mp_status_end").on(t.status, t.endDate) }));

export const maintenanceVisits = mysqlTable("maintenance_visits", {
  id: id(),
  planId: varchar("planId", { length: 26 }).notNull(),
  seq: int("seq").notNull(),
  kind: mysqlEnum("kind", ["planned", "callout"]).default("planned").notNull(),
  dueDate: timestamp("dueDate").notNull(),
  status: mysqlEnum("status", ["scheduled", "done", "confirmed", "missed", "cancelled"]).default("scheduled").notNull(),
  request: varchar("request", { length: 1000 }),
  report: text("report"),
  doneAt: timestamp("doneAt"),
  confirmedAt: timestamp("confirmedAt"),
  buyerNote: varchar("buyerNote", { length: 1000 }),
  extraCharge: boolean("extraCharge").default(false).notNull(),
  createdAt: created(),
}, (t) => ({ uniq: uniqueIndex("mv_plan_seq").on(t.planId, t.seq), due: index("mv_status_due").on(t.status, t.dueDate) }));

export const invoices = mysqlTable("invoices", {
  id: id(),
  invoiceNo: varchar("invoiceNo", { length: 32 }).notNull().unique(),
  type: mysqlEnum("type", ["invoice", "payment_claim", "receipt", "credit_note"]).default("invoice").notNull(),
  projectId: varchar("projectId", { length: 26 }),
  contractId: varchar("contractId", { length: 26 }),
  requestId: varchar("requestId", { length: 26 }),
  buyerUserId: int("buyerUserId").notNull(),
  buyerOrgId: varchar("buyerOrgId", { length: 26 }),
  providerUserId: int("providerUserId").notNull(),
  providerOrgId: varchar("providerOrgId", { length: 26 }),
  status: mysqlEnum("status", ["draft", "issued", "pending", "partially_paid", "paid", "overdue", "failed", "refunded", "cancelled"]).default("draft").notNull(),
  currency: varchar("currency", { length: 3 }).notNull(),
  subtotal: money("subtotal").notNull(),
  taxTotal: money("taxTotal").notNull(),
  total: money("total").notNull(),
  amountPaid: money("amountPaid").default("0").notNull(),
  dueDate: timestamp("dueDate"),
  issuedAt: timestamp("issuedAt"),
  notes: text("notes"),
  /** labbio issues no tax invoices itself: tax invoice is issued by the legally responsible party. */
  taxInvoiceBy: varchar("taxInvoiceBy", { length: 20 }).default("provider").notNull(),
  taxRuleSnapshot: json("taxRuleSnapshot"),
  externalRef: varchar("externalRef", { length: 120 }),
  /** Billing period of a maintenance plan this invoice covers (1-based), if any. */
  maintenancePeriod: int("maintenancePeriod"),
  /** Credit notes only: the invoice this credit reduces. The original invoice itself is never edited. */
  creditForInvoiceId: varchar("creditForInvoiceId", { length: 26 }),
  /** Credit notes only: the approved goods return it comes from (one credit note per return, enforced by a unique index). */
  sourceReturnId: varchar("sourceReturnId", { length: 26 }),
  /** The agreed payment stage this invoice claims, if the contract has a payment schedule. */
  paymentStageId: varchar("paymentStageId", { length: 26 }),
  createdAt: created(),
  updatedAt: updated(),
}, (t) => ({ byCreditFor: index("inv_credit_for").on(t.creditForInvoiceId), oneCreditPerReturn: uniqueIndex("inv_source_return").on(t.sourceReturnId), byPaymentStage: index("inv_payment_stage").on(t.paymentStageId),
  project: index("inv_project").on(t.projectId),
  contract: index("inv_contract").on(t.contractId),
  request: index("inv_request").on(t.requestId),
  buyer: index("inv_buyer").on(t.buyerUserId),
  provider: index("inv_provider").on(t.providerUserId),
  buyerOrg: index("inv_buyer_org").on(t.buyerOrgId),
  providerOrg: index("inv_provider_org").on(t.providerOrgId),
}));

/**
 * One stage of a contract's agreed payment schedule (from the accepted offer's plan). It becomes due when its moment
 * comes (signing, an item's work stage accepted, final delivery submitted, final acceptance, or a date); the provider
 * then claims it on its own invoice. Stages are never deleted; a cancelled contract cancels its stages.
 */
export const paymentStages = mysqlTable(
  "payment_stages",
  {
    id: id(),
    projectId: varchar("projectId", { length: 26 }).notNull(),
    contractId: varchar("contractId", { length: 26 }).notNull(),
    seq: int("seq").notNull(),
    label: varchar("label", { length: 120 }).notNull(),
    pct: decimal("pct", { precision: 5, scale: 2 }).notNull(),
    /** the stage's amount when the contract was made (the last stage also absorbs approved change orders when claimed) */
    amount: money("amount").notNull(),
    trigger: mysqlEnum("trigger", ["signing", "milestone", "delivery", "acceptance", "date"]).notNull(),
    /** trigger "milestone": the project milestone whose acceptance makes the stage due (null if the item was not awarded: then due on final delivery) */
    milestoneId: varchar("milestoneId", { length: 26 }),
    dueDate: timestamp("dueDate"),
    /** when the stage's moment came (set once; also marks that both sides were told) */
    dueAt: timestamp("dueAt"),
    status: mysqlEnum("status", ["active", "cancelled"]).default("active").notNull(),
    createdAt: created(),
  },
  (t) => ({ byProject: index("pay_stage_project").on(t.projectId), oneSeq: uniqueIndex("pay_stage_seq").on(t.projectId, t.seq) }),
);

export const invoiceItems = mysqlTable("invoice_items", {
  id: id(),
  invoiceId: varchar("invoiceId", { length: 26 }).notNull(),
  description: varchar("description", { length: 1000 }).notNull(),
  quantity: decimal("quantity", { precision: 18, scale: 4 }).notNull(),
  unitPrice: money("unitPrice").notNull(),
  taxRatePct: decimal("taxRatePct", { precision: 6, scale: 4 }).notNull(),
  lineTotal: money("lineTotal").notNull(),
}, (t) => ({ invoice: index("ii_invoice").on(t.invoiceId) }));

export const payments = mysqlTable(
  "payments",
  {
    id: id(),
    paymentNo: varchar("paymentNo", { length: 32 }).notNull().unique(),
    invoiceId: varchar("invoiceId", { length: 26 }).notNull(),
    amount: money("amount").notNull(),
    currency: varchar("currency", { length: 3 }).notNull(),
    method: mysqlEnum("method", ["bank_transfer", "cash", "cheque", "online_provider"]).default("bank_transfer").notNull(),
    /** `reported` = claimed by a party; `confirmed` = verified by the counterparty or provider. */
    status: mysqlEnum("status", ["reported", "pending_confirmation", "confirmed", "failed", "refunded"]).default("reported").notNull(),
    reportedByUserId: int("reportedByUserId").notNull(),
    confirmedByUserId: int("confirmedByUserId"),
    reference: varchar("reference", { length: 120 }),
    note: varchar("note", { length: 400 }),
    idempotencyKey: varchar("idempotencyKey", { length: 80 }),
    paidAt: timestamp("paidAt"),
    createdAt: created(),
  },
  (t) => ({ idem: uniqueIndex("pay_idem").on(t.idempotencyKey), invoice: index("pmt_invoice").on(t.invoiceId) }),
);

export const refunds = mysqlTable("refunds", {
  id: id(),
  paymentId: varchar("paymentId", { length: 26 }).notNull(),
  amount: money("amount").notNull(),
  reason: varchar("reason", { length: 400 }).notNull(),
  status: mysqlEnum("status", ["pending", "processed", "rejected"]).default("pending").notNull(),
  approvedByUserId: int("approvedByUserId"),
  createdAt: created(),
});

/* ---------------------------------------------------- trust & messaging */
export const reviews = mysqlTable(
  "reviews",
  {
    id: id(),
    projectId: varchar("projectId", { length: 26 }).notNull(),
    requestId: varchar("requestId", { length: 26 }).notNull(),
    authorUserId: int("authorUserId").notNull(),
    targetUserId: int("targetUserId").notNull(),
    targetType: mysqlEnum("targetType", ["provider", "buyer"]).notNull(),
    rating: int("rating").notNull(),
    qualityRating: int("qualityRating"),
    commitmentRating: int("commitmentRating"),
    priceRating: int("priceRating"),
    communicationRating: int("communicationRating"),
    comment: text("comment"),
    status: mysqlEnum("status", ["published", "hidden", "flagged", "removed"]).default("published").notNull(),
    moderationNote: varchar("moderationNote", { length: 400 }),
    replyText: text("replyText"),
    replyAt: timestamp("replyAt"),
    editCount: int("editCount").default(0).notNull(),
    createdAt: created(),
    updatedAt: updated(),
  },
  (t) => ({ uniq: uniqueIndex("rv_once").on(t.projectId, t.authorUserId), target: index("rv_target").on(t.targetUserId, t.status) }),
);

export const conversations = mysqlTable("conversations", {
  id: id(),
  requestId: varchar("requestId", { length: 26 }),
  projectId: varchar("projectId", { length: 26 }),
  quotationId: varchar("quotationId", { length: 26 }),
  type: mysqlEnum("type", ["request", "project", "support", "dispute"]).default("request").notNull(),
  /** «سوق الحارة»: a private thread between a listing's owner and one neighbour (no request, no project) */
  hoodListingId: varchar("hoodListingId", { length: 26 }),
  subject: varchar("subject", { length: 300 }),
  lastMessageAt: timestamp("lastMessageAt").defaultNow().notNull(),
  lastMessagePreview: varchar("lastMessagePreview", { length: 200 }),
  createdAt: created(),
});

export const conversationMembers = mysqlTable(
  "conversation_members",
  {
    id: id(),
    conversationId: varchar("conversationId", { length: 26 }).notNull(),
    userId: int("userId").notNull(),
    role: mysqlEnum("role", ["buyer", "provider", "support"]).notNull(),
    lastReadAt: timestamp("lastReadAt"),
    blocked: boolean("blocked").default(false).notNull(),
  },
  (t) => ({ uniq: uniqueIndex("cm_unique").on(t.conversationId, t.userId) }),
);

export const messages = mysqlTable("messages", {
  id: id(),
  conversationId: varchar("conversationId", { length: 26 }).notNull(),
  senderUserId: int("senderUserId"),
  body: text("body").notNull(),
  messageType: mysqlEnum("messageType", ["text", "attachment", "system", "clarification"]).default("text").notNull(),
  contactBlocked: boolean("contactBlocked").default(false).notNull(),
  blockReason: varchar("blockReason", { length: 200 }),
  createdAt: created(),
});

/* ------------------------------------------------------------- «اسأل لبيبد» */
/** Conversations with the «Ask LabiBid» assistant, one account at a time. Rows from the removed 2026-12-16 assistant are kept, archived (migration 0049). */
export const aiConversations = mysqlTable(
  "ai_conversations",
  {
    id: id(),
    ownerUserId: int("ownerUserId").notNull(),
    orgId: varchar("orgId", { length: 26 }),
    /** The account the conversation belongs to ("buyer", "provider", "company:<id>", "supplier:<id>"); null on the old assistant's rows. */
    account: varchar("account", { length: 40 }),
    mode: mysqlEnum("mode", ["buyer", "provider", "company", "admin"]).default("buyer").notNull(),
    title: varchar("title", { length: 200 }),
    status: mysqlEnum("status", ["active", "archived"]).default("active").notNull(),
    lastMessageAt: timestamp("lastMessageAt").defaultNow().notNull(),
    createdAt: created(),
    updatedAt: updated(),
  },
  (t) => ({ owner: index("aic_owner_status").on(t.ownerUserId, t.status, t.lastMessageAt), tenant: index("aic_org_status").on(t.orgId, t.status, t.lastMessageAt) }),
);

export const aiMessages = mysqlTable(
  "ai_messages",
  {
    id: id(),
    conversationId: varchar("conversationId", { length: 26 }).notNull(),
    role: mysqlEnum("role", ["user", "assistant"]).notNull(),
    content: text("content").notNull(),
    provider: varchar("provider", { length: 40 }),
    model: varchar("model", { length: 120 }),
    promptVersion: varchar("promptVersion", { length: 40 }).notNull(),
    promptTokens: int("promptTokens"),
    completionTokens: int("completionTokens"),
    /** What the assistant understood the question to be (requests, offers, help, …). */
    intent: varchar("intent", { length: 40 }),
    /** A question the assistant could not answer: listed for staff, who write the answer once. */
    answered: boolean("answered").default(true).notNull(),
    /** The asker's verdict on an answer. */
    feedback: mysqlEnum("feedback", ["up", "down"]),
    /** Staff dealt with it (answered an unanswered question, or reviewed a down-voted answer). */
    resolvedAt: timestamp("resolvedAt"),
    resolvedByUserId: int("resolvedByUserId"),
    /** The help answer staff wrote from it, now known to the assistant. */
    faqEntryId: varchar("faqEntryId", { length: 26 }),
    createdAt: created(),
  },
  (t) => ({ conversation: index("aim_conversation_created").on(t.conversationId, t.createdAt), review: index("aim_review").on(t.answered, t.resolvedAt, t.createdAt) }),
);

export const notifications = mysqlTable(
  "notifications",
  {
    id: id(),
    userId: int("userId").notNull(),
    type: varchar("type", { length: 60 }).notNull(),
    titleAr: varchar("titleAr", { length: 300 }).notNull(),
    titleEn: varchar("titleEn", { length: 300 }).notNull(),
    bodyAr: varchar("bodyAr", { length: 600 }),
    bodyEn: varchar("bodyEn", { length: 600 }),
    link: varchar("link", { length: 300 }),
    priority: mysqlEnum("priority", ["low", "normal", "high", "security"]).default("normal").notNull(),
    dedupeKey: varchar("dedupeKey", { length: 120 }),
    readAt: timestamp("readAt"),
    /**
     * The account the notification belongs to, so each account shows only its own: "buyer", "provider", "admin",
     * "company:<orgId>", "supplier:<orgId>", or "all" (account and security notices, shown in every account).
     * NULL on rows written before this column; they are worked out from the link the first time they are listed.
     */
    scope: varchar("scope", { length: 40 }),
    createdAt: created(),
  },
  (t) => ({ user: index("nt_user").on(t.userId, t.createdAt), dedupe: uniqueIndex("nt_dedupe").on(t.userId, t.dedupeKey), scope: index("nt_scope").on(t.userId, t.scope, t.readAt) }),
);

/* -------------------------------------------------- disputes & support */
export const disputes = mysqlTable("disputes", {
  id: id(),
  disputeNo: varchar("disputeNo", { length: 32 }).notNull().unique(),
  requestId: varchar("requestId", { length: 26 }),
  projectId: varchar("projectId", { length: 26 }),
  contractId: varchar("contractId", { length: 26 }),
  openedByUserId: int("openedByUserId").notNull(),
  againstUserId: int("againstUserId").notNull(),
  reason: mysqlEnum("reason", ["non_delivery", "quality", "scope_dispute", "late", "payment", "other"]).notNull(),
  description: text("description").notNull(),
  status: mysqlEnum("status", ["open", "under_review", "awaiting_response", "resolved_buyer", "resolved_provider", "resolved_split", "cancelled", "escalated"]).default("open").notNull(),
  resolution: text("resolution"),
  resolvedByUserId: int("resolvedByUserId"),
  resolvedAt: timestamp("resolvedAt"),
  dueAt: timestamp("dueAt"),
  createdAt: created(),
  updatedAt: updated(),
});

export const disputeEvidence = mysqlTable("dispute_evidence", {
  id: id(),
  disputeId: varchar("disputeId", { length: 26 }).notNull(),
  uploadedByUserId: int("uploadedByUserId").notNull(),
  storageKey: varchar("storageKey", { length: 500 }).notNull(),
  displayName: varchar("displayName", { length: 120 }).notNull(),
  mime: varchar("mime", { length: 120 }).notNull(),
  note: varchar("note", { length: 400 }),
  createdAt: created(),
});

export const supportTickets = mysqlTable("support_tickets", {
  id: id(),
  ticketNo: varchar("ticketNo", { length: 32 }).notNull().unique(),
  userId: int("userId").notNull(),
  subject: varchar("subject", { length: 300 }).notNull(),
  requestId: varchar("requestId", { length: 26 }),
  category: varchar("category", { length: 60 }),
  status: mysqlEnum("status", ["open", "in_progress", "pending_user", "resolved", "closed"]).default("open").notNull(),
  priority: mysqlEnum("priority", ["low", "normal", "high", "urgent"]).default("normal").notNull(),
  assignedToUserId: int("assignedToUserId"),
  slaDueAt: timestamp("slaDueAt"),
  createdAt: created(),
  updatedAt: updated(),
});

export const moderationReports = mysqlTable("moderation_reports", {
  id: id(),
  reporterUserId: int("reporterUserId").notNull(),
  targetType: mysqlEnum("targetType", ["message", "review", "quotation", "request", "attachment", "user"]).notNull(),
  targetId: varchar("targetId", { length: 26 }).notNull(),
  /** a report on «حارتي» content: targetType is "user" (its author) and these name the item itself */
  subjectType: varchar("subjectType", { length: 30 }),
  subjectId: varchar("subjectId", { length: 26 }),
  reason: varchar("reason", { length: 120 }).notNull(),
  details: text("details"),
  status: mysqlEnum("status", ["open", "investigating", "actioned", "dismissed"]).default("open").notNull(),
  handledByUserId: int("handledByUserId"),
  resolution: varchar("resolution", { length: 400 }),
  createdAt: created(),
});

/* ----------------------------------------------------- admin & platform */
export const plans = mysqlTable("plans", {
  id: id(),
  key: varchar("key", { length: 40 }).notNull().unique(),
  nameAr: varchar("nameAr", { length: 120 }).notNull(),
  nameEn: varchar("nameEn", { length: 120 }).notNull(),
  price: money("price").default("0").notNull(),
  currency: varchar("currency", { length: 3 }).default("AED").notNull(),
  interval: mysqlEnum("interval", ["monthly", "yearly", "one_time"]).default("monthly").notNull(),
  features: json("features"),
  isActive: boolean("isActive").default(false).notNull(),
});

export const subscriptions = mysqlTable("subscriptions", {
  id: id(),
  orgId: varchar("orgId", { length: 26 }),
  userId: int("userId"),
  planId: varchar("planId", { length: 26 }).notNull(),
  status: mysqlEnum("status", ["trialing", "active", "past_due", "cancelled"]).default("trialing").notNull(),
  startAt: timestamp("startAt").notNull(),
  endAt: timestamp("endAt"),
  createdAt: created(),
});

export const featureFlags = mysqlTable("feature_flags", {
  key: varchar("key", { length: 60 }).primaryKey(),
  enabled: boolean("enabled").default(false).notNull(),
  descriptionAr: varchar("descriptionAr", { length: 300 }),
  descriptionEn: varchar("descriptionEn", { length: 300 }),
  updatedByUserId: int("updatedByUserId"),
  updatedAt: updated(),
});

export const taxRules = mysqlTable("tax_rules", {
  id: id(),
  countryCode: varchar("countryCode", { length: 2 }).notNull(),
  nameAr: varchar("nameAr", { length: 120 }).notNull(),
  nameEn: varchar("nameEn", { length: 120 }).notNull(),
  rate: decimal("rate", { precision: 6, scale: 4 }).notNull(),
  isInclusive: boolean("isInclusive").default(false).notNull(),
  effectiveFrom: timestamp("effectiveFrom").notNull(),
  effectiveTo: timestamp("effectiveTo"),
  isActive: boolean("isActive").default(true).notNull(),
});

export const systemSettings = mysqlTable("system_settings", {
  key: varchar("key", { length: 60 }).primaryKey(),
  value: json("value").notNull(),
  updatedByUserId: int("updatedByUserId"),
  updatedAt: updated(),
});

export const auditLogs = mysqlTable(
  "audit_logs",
  {
    id: id(),
    actorUserId: int("actorUserId"),
    actorRole: varchar("actorRole", { length: 40 }),
    action: varchar("action", { length: 80 }).notNull(),
    entityType: varchar("entityType", { length: 40 }).notNull(),
    entityId: varchar("entityId", { length: 60 }),
    reason: varchar("reason", { length: 500 }),
    before: json("before"),
    after: json("after"),
    requestId: varchar("requestId", { length: 60 }),
    ip: varchar("ip", { length: 60 }),
    createdAt: created(),
  },
  (t) => ({ entity: index("al_entity").on(t.entityType, t.entityId), actor: index("al_actor").on(t.actorUserId, t.createdAt) }),
);

export const identityReveals = mysqlTable("identity_reveals", {
  id: id(),
  requestId: varchar("requestId", { length: 26 }).notNull(),
  awardId: varchar("awardId", { length: 26 }),
  revealedUserId: int("revealedUserId").notNull(),
  revealedToUserId: int("revealedToUserId").notNull(),
  scope: varchar("scope", { length: 80 }).notNull(),
  revealedByUserId: int("revealedByUserId"),
  createdAt: created(),
});

export const outboxEvents = mysqlTable(
  "outbox_events",
  {
    id: id(),
    type: varchar("type", { length: 80 }).notNull(),
    aggregateType: varchar("aggregateType", { length: 40 }).notNull(),
    aggregateId: varchar("aggregateId", { length: 40 }).notNull(),
    payload: json("payload").notNull(),
    status: mysqlEnum("status", ["pending", "processing", "done", "failed"]).default("pending").notNull(),
    attempts: int("attempts").default(0).notNull(),
    availableAt: timestamp("availableAt").defaultNow().notNull(),
    lockedUntil: timestamp("lockedUntil"),
    dedupeKey: varchar("dedupeKey", { length: 120 }),
    lastError: varchar("lastError", { length: 500 }),
    processedAt: timestamp("processedAt"),
    createdAt: created(),
  },
  (t) => ({ poll: index("ob_poll").on(t.status, t.availableAt), dedupe: uniqueIndex("ob_dedupe").on(t.dedupeKey) }),
);

export const integrationEvents = mysqlTable(
  "integration_events",
  {
    id: id(),
    provider: varchar("provider", { length: 40 }).notNull(),
    eventType: varchar("eventType", { length: 80 }).notNull(),
    externalId: varchar("externalId", { length: 120 }).notNull(),
    payload: json("payload"),
    signatureVerified: boolean("signatureVerified").default(false).notNull(),
    processedAt: timestamp("processedAt"),
    createdAt: created(),
  },
  (t) => ({ uniq: uniqueIndex("ie_unique").on(t.provider, t.externalId) }),
);

export const cmsPages = mysqlTable("cms_pages", {
  id: id(),
  slug: varchar("slug", { length: 120 }).notNull().unique(),
  kind: mysqlEnum("kind", ["legal", "help", "faq", "page", "policy"]).default("page").notNull(),
  titleAr: varchar("titleAr", { length: 200 }).notNull(),
  titleEn: varchar("titleEn", { length: 200 }).notNull(),
  bodyAr: text("bodyAr").notNull(),
  bodyEn: text("bodyEn").notNull(),
  isPublished: boolean("isPublished").default(true).notNull(),
  /** Legal drafts require professional review before launch. */
  needsLegalReview: boolean("needsLegalReview").default(true).notNull(),
  sortOrder: int("sortOrder").default(0).notNull(),
  /** Terms and privacy: the version people have to accept. Staff raise it when a change needs everyone's consent again. */
  acceptVersion: int("acceptVersion").default(1).notNull(),
  updatedAt: updated(),
});

export const faqEntries = mysqlTable("faq_entries", {
  id: id(),
  questionAr: varchar("questionAr", { length: 400 }).notNull(),
  questionEn: varchar("questionEn", { length: 400 }).notNull(),
  answerAr: text("answerAr").notNull(),
  answerEn: text("answerEn").notNull(),
  sortOrder: int("sortOrder").default(0).notNull(),
  isPublished: boolean("isPublished").default(true).notNull(),
});

export const documentCounters = mysqlTable("document_counters", {
  key: varchar("key", { length: 60 }).primaryKey(),
  value: int("value").default(0).notNull(),
});

/**
 * Every account number ever handed out at random (sign-in account, company, merchant, provider profile).
 * The primary key makes a number taken once, across all kinds of account, without a shared counter to lock.
 */
export const accountNumbers = mysqlTable("account_numbers", {
  no: varchar("no", { length: 16 }).primaryKey(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
});

/** An account's earlier number (00307-style, or LAB-ACC-…) after it moved to the letters-and-digits style: still found by staff look-up. */
export const accountNumberAliases = mysqlTable("account_number_aliases", {
  oldNo: varchar("oldNo", { length: 32 }).primaryKey(),
  /** users | organizations | provider_profiles */
  entity: varchar("entity", { length: 32 }).notNull(),
  entityId: varchar("entityId", { length: 26 }).notNull(),
  newNo: varchar("newNo", { length: 16 }).notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
});

/* ---------------------------------------------------------------- tenders */
/**
 * A tender is a company request (service_requests row with buyerOrgId of a buyer company) run with formal
 * procurement rules. One row per request; the request keeps its items, deadline, offers and award flow.
 * Stage is derived (see shared/tender.ts), never stored, so it cannot drift from the request.
 */
export const tenders = mysqlTable(
  "tenders",
  {
    id: id(),
    tenderNo: varchar("tenderNo", { length: 32 }).unique(),
    requestId: varchar("requestId", { length: 26 }).notNull(),
    orgId: varchar("orgId", { length: 26 }).notNull(),
    /** prequal: providers apply and the company approves them first; open: any matched verified provider who meets the requirements; invite: invited providers only. */
    participation: mysqlEnum("participation", ["prequal", "open", "invite"]).default("prequal").notNull(),
    /** Eligibility: { minExperienceYears, minAnnualTurnover, minProjectValue, emirates[], certifications[], documents[{key,labelAr,labelEn}], notes }. */
    requirements: json("requirements"),
    prequalDeadline: timestamp("prequalDeadline"),
    /** Technical envelope evaluated first; prices open only for offers that pass. */
    twoEnvelope: boolean("twoEnvelope").default(false).notNull(),
    technicalPassScore: int("technicalPassScore").default(70).notNull(),
    /** Technical criteria [{key,labelAr,labelEn,weight}] and the weight of price in the final score (0..100). */
    technicalCriteria: json("technicalCriteria"),
    priceWeight: int("priceWeight").default(40).notNull(),
    committeeEnabled: boolean("committeeEnabled").default(false).notNull(),
    coiRequired: boolean("coiRequired").default(true).notNull(),
    addendaEnabled: boolean("addendaEnabled").default(true).notNull(),
    /** Bid bond: a record of the bank guarantee only; the platform never holds or moves money. */
    bidBondRequired: boolean("bidBondRequired").default(false).notNull(),
    bidBondAmount: money("bidBondAmount"),
    bidBondValidityDays: int("bidBondValidityDays"),
    /** Result of the technical evaluation, frozen when it is closed: { [quotationId]: { score, passed } }. */
    technicalResults: json("technicalResults"),
    technicalClosedAt: timestamp("technicalClosedAt"),
    technicalClosedByUserId: int("technicalClosedByUserId"),
    cancelledAt: timestamp("cancelledAt"),
    cancelReason: varchar("cancelReason", { length: 600 }),
    /** The request this tender re-runs after a cancellation. */
    retenderOfRequestId: varchar("retenderOfRequestId", { length: 26 }),
    createdByUserId: int("createdByUserId").notNull(),
    createdAt: created(),
    updatedAt: updated(),
  },
  (t) => ({ req: uniqueIndex("tnd_request").on(t.requestId), org: index("tnd_org").on(t.orgId) }),
);

/** A provider's participation in a tender: prequalification application, or eligibility declaration in open / invite tenders. */
export const tenderApplications = mysqlTable(
  "tender_applications",
  {
    id: id(),
    tenderId: varchar("tenderId", { length: 26 }).notNull(),
    requestId: varchar("requestId", { length: 26 }).notNull(),
    providerUserId: int("providerUserId").notNull(),
    providerProfileId: varchar("providerProfileId", { length: 26 }).notNull(),
    status: mysqlEnum("status", ["submitted", "approved", "rejected", "withdrawn"]).default("submitted").notNull(),
    /** { experienceYears, annualTurnover, largestProjectValue, emirates[], certifications[], notes } */
    answers: json("answers"),
    /** [{ key, attachmentId }] */
    documents: json("documents"),
    /** The provider's conflict-of-interest declaration. */
    coiConflict: boolean("coiConflict").default(false).notNull(),
    coiNote: varchar("coiNote", { length: 1000 }),
    decidedByUserId: int("decidedByUserId"),
    decidedAt: timestamp("decidedAt"),
    decisionNote: varchar("decisionNote", { length: 1000 }),
    autoApproved: boolean("autoApproved").default(false).notNull(),
    createdAt: created(),
    updatedAt: updated(),
  },
  (t) => ({ uniq: uniqueIndex("tap_tender_provider").on(t.tenderId, t.providerUserId), req: index("tap_req_status").on(t.requestId, t.status) }),
);

/** Official clarifications / changes issued during the tender; providers acknowledge each one before they can submit. */
export const tenderAddenda = mysqlTable(
  "tender_addenda",
  {
    id: id(),
    tenderId: varchar("tenderId", { length: 26 }).notNull(),
    requestId: varchar("requestId", { length: 26 }).notNull(),
    seq: int("seq").notNull(),
    title: varchar("title", { length: 300 }).notNull(),
    body: text("body").notNull(),
    /** When the addendum moved the offers deadline: the old and new deadline. */
    previousDeadline: timestamp("previousDeadline"),
    newDeadline: timestamp("newDeadline"),
    issuedByUserId: int("issuedByUserId").notNull(),
    createdAt: created(),
  },
  (t) => ({ uniq: uniqueIndex("tad_tender_seq").on(t.tenderId, t.seq) }),
);

export const tenderAddendumAcks = mysqlTable(
  "tender_addendum_acks",
  {
    id: id(),
    addendumId: varchar("addendumId", { length: 26 }).notNull(),
    tenderId: varchar("tenderId", { length: 26 }).notNull(),
    providerUserId: int("providerUserId").notNull(),
    ackedAt: timestamp("ackedAt").defaultNow().notNull(),
  },
  (t) => ({ uniq: uniqueIndex("tak_addendum_provider").on(t.addendumId, t.providerUserId), tender: index("tak_tender_provider").on(t.tenderId, t.providerUserId) }),
);

/** Evaluation committee (and observers). Each member declares conflicts of interest before seeing offers. */
export const tenderCommittee = mysqlTable(
  "tender_committee",
  {
    id: id(),
    tenderId: varchar("tenderId", { length: 26 }).notNull(),
    userId: int("userId").notNull(),
    role: mysqlEnum("role", ["chair", "member", "observer"]).default("member").notNull(),
    coiStatus: mysqlEnum("coiStatus", ["pending", "none", "conflict"]).default("pending").notNull(),
    coiNote: varchar("coiNote", { length: 1000 }),
    coiDeclaredAt: timestamp("coiDeclaredAt"),
    addedByUserId: int("addedByUserId").notNull(),
    createdAt: created(),
  },
  (t) => ({ uniq: uniqueIndex("tcm_tender_user").on(t.tenderId, t.userId) }),
);

/** One evaluator's technical scores for one offer: { [criterionKey]: 0..100 }. */
export const tenderEvaluations = mysqlTable(
  "tender_evaluations",
  {
    id: id(),
    tenderId: varchar("tenderId", { length: 26 }).notNull(),
    quotationId: varchar("quotationId", { length: 26 }).notNull(),
    evaluatorUserId: int("evaluatorUserId").notNull(),
    scores: json("scores").notNull(),
    comment: varchar("comment", { length: 2000 }),
    createdAt: created(),
    updatedAt: updated(),
  },
  (t) => ({ uniq: uniqueIndex("tev_quote_evaluator").on(t.quotationId, t.evaluatorUserId), tender: index("tev_tender").on(t.tenderId) }),
);

/** Bid bond (bank guarantee) record: details and a scanned copy. No money is held or moved by the platform. */
export const tenderBidBonds = mysqlTable(
  "tender_bid_bonds",
  {
    id: id(),
    tenderId: varchar("tenderId", { length: 26 }).notNull(),
    providerUserId: int("providerUserId").notNull(),
    amount: money("amount").notNull(),
    currency: varchar("currency", { length: 3 }).default("AED").notNull(),
    bankName: varchar("bankName", { length: 200 }).notNull(),
    guaranteeNo: varchar("guaranteeNo", { length: 100 }).notNull(),
    expiresAt: timestamp("expiresAt").notNull(),
    attachmentId: varchar("attachmentId", { length: 26 }),
    status: mysqlEnum("status", ["submitted", "accepted", "rejected", "released"]).default("submitted").notNull(),
    reviewNote: varchar("reviewNote", { length: 600 }),
    reviewedByUserId: int("reviewedByUserId"),
    reviewedAt: timestamp("reviewedAt"),
    createdAt: created(),
    updatedAt: updated(),
  },
  (t) => ({ uniq: uniqueIndex("tbb_tender_provider").on(t.tenderId, t.providerUserId) }),
);

/**
 * Errors users ran into, grouped: one row per distinct error (fingerprint), with how often and when it happened.
 * Written by the server (unexpected failures in API calls and routes) and by the browser (page crashes,
 * script errors). Staff see them at /admin/errors and get one alert per new (or returning) error.
 * Messages are scrubbed of emails and long numbers before they are stored.
 */
export const errorEvents = mysqlTable(
  "error_events",
  {
    id: id(),
    fingerprint: varchar("fingerprint", { length: 64 }).notNull(),
    source: mysqlEnum("source", ["server", "client"]).notNull(),
    /** server: trpc, route, process · client: render, script, promise, chunk */
    kind: varchar("kind", { length: 30 }).notNull(),
    message: varchar("message", { length: 1000 }).notNull(),
    stack: text("stack"),
    /** page path (client) or route path (server) */
    path: varchar("path", { length: 300 }),
    /** tRPC procedure, when the error came from one */
    procedure: varchar("procedure", { length: 120 }),
    code: varchar("code", { length: 60 }),
    userAgent: varchar("userAgent", { length: 300 }),
    release: varchar("release", { length: 60 }),
    lastUserId: int("lastUserId"),
    count: int("count").default(1).notNull(),
    status: mysqlEnum("status", ["open", "resolved", "ignored"]).default("open").notNull(),
    resolvedBy: int("resolvedBy"),
    resolvedAt: timestamp("resolvedAt"),
    firstSeenAt: timestamp("firstSeenAt").defaultNow().notNull(),
    lastSeenAt: timestamp("lastSeenAt").defaultNow().notNull(),
  },
  (t) => ({ fingerprint: uniqueIndex("ee_fingerprint").on(t.fingerprint), status: index("ee_status").on(t.status, t.lastSeenAt) }),
);

/**
 * Signed-in devices: one row per sign-in. The session cookie carries the row id (`sid`); a revoked row
 * signs that device out on its next request. IPs are stored masked; the user agent only to name the device.
 */
export const userSessions = mysqlTable(
  "user_sessions",
  {
    id: id(),
    userId: int("userId").notNull(),
    /** email_otp · phone_otp · oauth · demo · upgraded (a cookie from before devices were tracked) */
    method: varchar("method", { length: 20 }).notNull(),
    userAgent: varchar("userAgent", { length: 300 }),
    ipMasked: varchar("ipMasked", { length: 64 }),
    createdAt: created(),
    lastSeenAt: timestamp("lastSeenAt").defaultNow().notNull(),
    expiresAt: timestamp("expiresAt").notNull(),
    revokedAt: timestamp("revokedAt"),
    /** logout · revoked · revoked_others · account_closed */
    revokedReason: varchar("revokedReason", { length: 30 }),
    /** Last time the person confirmed it is them on this device (a fresh code) before a sensitive action. */
    reauthAt: timestamp("reauthAt"),
    /** Staff two-step verification: when this device entered a valid authenticator code (null = not yet). */
    totpAt: timestamp("totpAt"),
  },
  (t) => ({ user: index("us_user").on(t.userId, t.revokedAt) }),
);

/** Who accepted which version of the terms and the privacy policy, and when. Never edited: a new version is a new row. */
export const termsAcceptances = mysqlTable(
  "terms_acceptances",
  {
    id: id(),
    userId: int("userId").notNull(),
    /** cms_pages.slug: terms · privacy */
    slug: varchar("slug", { length: 120 }).notNull(),
    version: int("version").notNull(),
    ipMasked: varchar("ipMasked", { length: 64 }),
    acceptedAt: timestamp("acceptedAt").defaultNow().notNull(),
  },
  (t) => ({ once: uniqueIndex("ta_user_slug_version").on(t.userId, t.slug, t.version) }),
);

/** A person's saved sites (home, villa, apartment…): picked when making a request, with the history of work done there. Companies use branches. */
export const buyerSites = mysqlTable(
  "buyer_sites",
  {
    id: id(),
    userId: int("userId").notNull(),
    name: varchar("name", { length: 120 }).notNull(),
    kind: varchar("kind", { length: 30 }).notNull(),
    emirateCode: varchar("emirateCode", { length: 8 }),
    city: varchar("city", { length: 120 }),
    area: varchar("area", { length: 200 }),
    /** PRIVATE: shared with a provider only after award (or a booked site visit), like a request's private address */
    addressLine: varchar("addressLine", { length: 300 }),
    /** {areaSqm, rooms, floors, acUnits, notes} */
    details: json("details"),
    isActive: boolean("isActive").default(true).notNull(),
    createdAt: created(),
    updatedAt: updated(),
  },
  (t) => ({ byUser: index("bs_user").on(t.userId, t.isActive) }),
);

/** Neighbours who joined a group request with their own units; each gets their own contract and project at award. */
export const requestGroupMembers = mysqlTable(
  "request_group_members",
  {
    id: id(),
    requestId: varchar("requestId", { length: 26 }).notNull(),
    userId: int("userId").notNull(),
    units: int("units").notNull(),
    /** PRIVATE: {line1, notes}, shown to the provider of this member's own project only */
    privateAddress: json("privateAddress"),
    note: varchar("note", { length: 300 }),
    status: mysqlEnum("status", ["joined", "left"]).default("joined").notNull(),
    projectId: varchar("projectId", { length: 26 }),
    joinedAt: timestamp("joinedAt").defaultNow().notNull(),
    leftAt: timestamp("leftAt"),
  },
  (t) => ({ once: uniqueIndex("rgm_request_user").on(t.requestId, t.userId), byUser: index("rgm_user").on(t.userId) }),
);

/** Times the client offers for a site visit before offers; one provider books one time. */
export const siteVisitSlots = mysqlTable(
  "site_visit_slots",
  {
    id: id(),
    requestId: varchar("requestId", { length: 26 }).notNull(),
    startsAt: timestamp("startsAt").notNull(),
    endsAt: timestamp("endsAt").notNull(),
    status: mysqlEnum("status", ["open", "booked", "visited", "missed", "cancelled"]).default("open").notNull(),
    providerUserId: int("providerUserId"),
    providerProfileId: varchar("providerProfileId", { length: 26 }),
    bookedAt: timestamp("bookedAt"),
    reminderSentAt: timestamp("reminderSentAt"),
    outcomeAt: timestamp("outcomeAt"),
    createdAt: created(),
  },
  (t) => ({ byRequest: index("svs_request").on(t.requestId, t.startsAt), byProvider: index("svs_provider").on(t.providerUserId, t.status) }),
);

/** A provider's fixed-price service: a client orders it directly (no competition) and it becomes a contract and project. */
export const servicePackages = mysqlTable(
  "service_packages",
  {
    id: id(),
    packageNo: varchar("packageNo", { length: 32 }).notNull().unique(),
    providerProfileId: varchar("providerProfileId", { length: 26 }).notNull(),
    providerUserId: int("providerUserId").notNull(),
    categoryId: varchar("categoryId", { length: 26 }).notNull(),
    title: varchar("title", { length: 200 }).notNull(),
    description: text("description").notNull(),
    /** what is included, one per line */
    includes: text("includes"),
    /** price before VAT, per unit */
    price: money("price").notNull(),
    currency: varchar("currency", { length: 3 }).default("AED").notNull(),
    unitLabel: varchar("unitLabel", { length: 60 }),
    maxUnits: int("maxUnits").default(1).notNull(),
    durationDays: int("durationDays"),
    warrantyMonths: int("warrantyMonths"),
    /** emirates served by this package (subset of the provider's areas); empty = all of them */
    emirates: json("emirates"),
    status: mysqlEnum("status", ["active", "paused", "archived"]).default("active").notNull(),
    ordersCount: int("ordersCount").default(0).notNull(),
    createdAt: created(),
    updatedAt: updated(),
  },
  (t) => ({ byProvider: index("sp_provider").on(t.providerProfileId, t.status), byCategory: index("sp_category").on(t.categoryId, t.status) }),
);

/**
 * «حارتي» seasonal campaigns, created by the platform team: e.g. «AC cleaning before summer» for a service, in some
 * emirates (or all), between two dates. People see it in «My neighbourhood» with the open group requests nearby in
 * that service, and start a group request with the service already chosen. No money, no discount promised.
 */
export const neighbourhoodCampaigns = mysqlTable(
  "neighbourhood_campaigns",
  {
    id: varchar("id", { length: 26 }).primaryKey(),
    titleAr: varchar("titleAr", { length: 160 }).notNull(),
    titleEn: varchar("titleEn", { length: 160 }).notNull(),
    bodyAr: text("bodyAr"),
    bodyEn: text("bodyEn"),
    /** the service people request together (categories.id); null = any service */
    categoryId: varchar("categoryId", { length: 26 }),
    /** emirate codes it shows in; null = every emirate */
    emirates: json("emirates").$type<string[]>(),
    startsAt: timestamp("startsAt").notNull(),
    endsAt: timestamp("endsAt").notNull(),
    active: boolean("active").default(true).notNull(),
    createdBy: int("createdBy").notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  (t) => ({ live: index("nc_live").on(t.active, t.endsAt) }),
);

/**
 * «حارتي» provider neighbourhood offer: a provider offers one of its fixed-price packages to one area or compound on a
 * visit day, with a discount once enough homes book. Neighbours book (no contract yet); when the minimum is reached each
 * one confirms their own order at the discounted price (an ordinary package order: contract, project, invoice).
 * Only an approximate point (~100 m) is kept, as for group requests.
 */
export const neighbourhoodOffers = mysqlTable(
  "neighbourhood_offers",
  {
    id: varchar("id", { length: 26 }).primaryKey(),
    providerProfileId: varchar("providerProfileId", { length: 26 }).notNull(),
    providerUserId: int("providerUserId").notNull(),
    packageId: varchar("packageId", { length: 26 }).notNull(),
    emirateCode: varchar("emirateCode", { length: 8 }).notNull(),
    area: varchar("area", { length: 200 }),
    communityName: varchar("communityName", { length: 120 }),
    nearLat: decimal("nearLat", { precision: 7, scale: 3 }),
    nearLng: decimal("nearLng", { precision: 7, scale: 3 }),
    /** the day the provider comes to the area */
    visitDate: timestamp("visitDate").notNull(),
    /** bookings close at this time (before the visit day) */
    bookBy: timestamp("bookBy").notNull(),
    minHomes: int("minHomes").notNull(),
    maxHomes: int("maxHomes").notNull(),
    /** off the package price once minHomes have booked */
    discountPct: decimal("discountPct", { precision: 5, scale: 2 }).notNull(),
    notes: text("notes"),
    status: mysqlEnum("status", ["open", "cancelled"]).default("open").notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  (t) => ({ live: index("no_live").on(t.status, t.emirateCode, t.bookBy), byProvider: index("no_provider").on(t.providerProfileId, t.status) }),
);

/** A neighbour's booking on a neighbourhood offer; becomes an order (requestId) when they confirm it. */
export const neighbourhoodOfferBookings = mysqlTable(
  "neighbourhood_offer_bookings",
  {
    id: varchar("id", { length: 26 }).primaryKey(),
    offerId: varchar("offerId", { length: 26 }).notNull(),
    userId: int("userId").notNull(),
    units: int("units").notNull(),
    status: mysqlEnum("status", ["booked", "cancelled", "ordered"]).default("booked").notNull(),
    requestId: varchar("requestId", { length: 26 }),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  (t) => ({ one: uniqueIndex("nob_one").on(t.offerId, t.userId), byUser: index("nob_user").on(t.userId, t.status) }),
);

/**
 * «حارتي» building account: the owners' committee or the building manager opens requests for the whole building (tanks,
 * lifts, façade) and residents follow them, join the group ones with their own units, and write notes under them.
 * Residents join with a link (code); only the manager sees who joined and their unit label.
 */
export const buildings = mysqlTable(
  "buildings",
  {
    id: varchar("id", { length: 26 }).primaryKey(),
    code: varchar("code", { length: 16 }).notNull().unique(),
    name: varchar("name", { length: 160 }).notNull(),
    emirateCode: varchar("emirateCode", { length: 8 }).notNull(),
    area: varchar("area", { length: 200 }),
    communityName: varchar("communityName", { length: 120 }),
    managerUserId: int("managerUserId").notNull(),
    status: mysqlEnum("status", ["active", "closed"]).default("active").notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  (t) => ({ byManager: index("bld_manager").on(t.managerUserId) }),
);

export const buildingMembers = mysqlTable(
  "building_members",
  {
    id: varchar("id", { length: 26 }).primaryKey(),
    buildingId: varchar("buildingId", { length: 26 }).notNull(),
    userId: int("userId").notNull(),
    role: mysqlEnum("role", ["manager", "resident"]).default("resident").notNull(),
    /** e.g. «شقة 1204» — seen by the manager only */
    unitLabel: varchar("unitLabel", { length: 60 }),
    status: mysqlEnum("status", ["active", "left", "removed"]).default("active").notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  (t) => ({ one: uniqueIndex("bm_one").on(t.buildingId, t.userId), byUser: index("bm_user").on(t.userId, t.status) }),
);

/** Notes and questions of a building's members under one of its requests. */
export const buildingRequestNotes = mysqlTable(
  "building_request_notes",
  {
    id: varchar("id", { length: 26 }).primaryKey(),
    buildingId: varchar("buildingId", { length: 26 }).notNull(),
    requestId: varchar("requestId", { length: 26 }).notNull(),
    userId: int("userId").notNull(),
    body: varchar("body", { length: 1000 }).notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  (t) => ({ byRequest: index("brn_request").on(t.buildingId, t.requestId, t.createdAt) }),
);

/**
 * Company API (Settings → «ربط الأنظمة»): read-only keys a company uses to pull its own requests, offers, contracts,
 * projects and invoices into its own systems. Only a hash of the key is stored; the key is shown once.
 * A key acts as the member who made it, inside that company only, and stops when that member leaves or loses the role.
 */
export const orgApiKeys = mysqlTable(
  "org_api_keys",
  {
    id: varchar("id", { length: 26 }).primaryKey(),
    orgId: varchar("orgId", { length: 26 }).notNull(),
    name: varchar("name", { length: 80 }).notNull(),
    /** The first characters, shown in the list ("lbk_ab12…"). */
    prefix: varchar("prefix", { length: 16 }).notNull(),
    keyHash: varchar("keyHash", { length: 64 }).notNull().unique(),
    createdByUserId: int("createdByUserId").notNull(),
    lastUsedAt: timestamp("lastUsedAt"),
    revokedAt: timestamp("revokedAt"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  (t) => ({ byOrg: index("oak_org").on(t.orgId) }),
);

/** Company webhooks: LabiBid POSTs a short signed event (no personal data) to the company's https address. */
export const orgWebhooks = mysqlTable(
  "org_webhooks",
  {
    id: varchar("id", { length: 26 }).primaryKey(),
    orgId: varchar("orgId", { length: 26 }).notNull(),
    url: varchar("url", { length: 500 }).notNull(),
    /** Signs each delivery (HMAC-SHA256); shown once when the webhook is made. */
    secret: varchar("secret", { length: 80 }).notNull(),
    events: json("events").$type<string[]>().notNull(),
    status: mysqlEnum("status", ["active", "paused"]).default("active").notNull(),
    createdByUserId: int("createdByUserId").notNull(),
    lastStatus: varchar("lastStatus", { length: 40 }),
    lastAt: timestamp("lastAt"),
    failCount: int("failCount").default(0).notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  (t) => ({ byOrg: index("owh_org").on(t.orgId) }),
);

/**
 * «رأيك في لبيبد»: the platform satisfaction question (0–10, would you recommend LabiBid) with an optional comment.
 * Asked in the dashboards after the person has used the platform, at most once every 90 days; «later» (score null)
 * hides it for 14 days. Staff see the board (NPS, by account type, by month, latest comments without names).
 */
export const platformFeedback = mysqlTable(
  "platform_feedback",
  {
    id: varchar("id", { length: 26 }).primaryKey(),
    userId: int("userId").notNull(),
    score: int("score"),
    comment: varchar("comment", { length: 1000 }),
    accountKind: varchar("accountKind", { length: 20 }).notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  (t) => ({ byUser: index("pf_user").on(t.userId, t.createdAt), byTime: index("pf_time").on(t.createdAt) }),
);

/** Staff two-step verification (authenticator app, RFC 6238). The secret is stored encrypted with the server key. */
export const staffTotp = mysqlTable("staff_totp", {
  id: id(),
  userId: int("userId").notNull(),
  secretEnc: varchar("secretEnc", { length: 200 }).notNull(),
  /** null while being set up (the code was not confirmed yet) */
  enabledAt: timestamp("enabledAt"),
  /** last accepted 30-second step: a code is never accepted twice */
  lastStep: bigint("lastStep", { mode: "number" }),
  /** sha256 of the unused one-time recovery codes */
  recoveryHashes: json("recoveryHashes").$type<string[]>(),
  createdAt: created(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, (t) => [uniqueIndex("staff_totp_user").on(t.userId)]);

/** Staff-only notes on a user, a company or a request (never shown to the user). Removal hides a note, it is kept. */
export const staffNotes = mysqlTable("staff_notes", {
  id: id(),
  /** user · organization · request */
  entityType: varchar("entityType", { length: 20 }).notNull(),
  entityId: varchar("entityId", { length: 40 }).notNull(),
  body: text("body").notNull(),
  authorUserId: int("authorUserId").notNull(),
  pinned: boolean("pinned").default(false).notNull(),
  createdAt: created(),
  removedAt: timestamp("removedAt"),
  removedByUserId: int("removedByUserId"),
}, (t) => [index("staff_notes_entity").on(t.entityType, t.entityId)]);

/** Saved support replies staff insert into a ticket answer (Arabic and English). */
export const cannedReplies = mysqlTable("canned_replies", {
  id: id(),
  titleAr: varchar("titleAr", { length: 120 }).notNull(),
  titleEn: varchar("titleEn", { length: 120 }).notNull(),
  bodyAr: text("bodyAr").notNull(),
  bodyEn: text("bodyEn").notNull(),
  /** a ticket category it suits, or null for any */
  category: varchar("category", { length: 40 }),
  isActive: boolean("isActive").default(true).notNull(),
  createdByUserId: int("createdByUserId").notNull(),
  createdAt: created(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
});

/** A broadcast written now and sent later by the scheduler (in-app notice, plus email where the person allows it). */
export const scheduledBroadcasts = mysqlTable("scheduled_broadcasts", {
  id: id(),
  payload: json("payload").$type<Record<string, unknown>>().notNull(),
  sendAt: timestamp("sendAt").notNull(),
  /** scheduled · sending · sent · cancelled · failed */
  status: varchar("status", { length: 12 }).default("scheduled").notNull(),
  createdByUserId: int("createdByUserId").notNull(),
  createdAt: created(),
  sentAt: timestamp("sentAt"),
  recipientCount: int("recipientCount"),
  note: varchar("note", { length: 300 }),
}, (t) => [index("scheduled_broadcasts_due").on(t.status, t.sendAt)]);

/** Staff wording for notification emails, per notification type ("*" = every type), Arabic and English.
 *  Placeholders: {title} {body} {brand}. Empty fields keep the built-in wording. */
export const emailTemplates = mysqlTable("email_templates", {
  id: id(),
  type: varchar("type", { length: 60 }).notNull(),
  subjectAr: varchar("subjectAr", { length: 200 }),
  subjectEn: varchar("subjectEn", { length: 200 }),
  introAr: text("introAr"),
  introEn: text("introEn"),
  buttonAr: varchar("buttonAr", { length: 60 }),
  buttonEn: varchar("buttonEn", { length: 60 }),
  footerAr: varchar("footerAr", { length: 400 }),
  footerEn: varchar("footerEn", { length: 400 }),
  isActive: boolean("isActive").default(true).notNull(),
  updatedByUserId: int("updatedByUserId").notNull(),
  createdAt: created(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, (t) => [uniqueIndex("email_templates_type").on(t.type)]);

/**
 * «حارتي» › «سوق الحارة»: neighbours sell or give away used things (furniture, an old AC, leftover tiles or paint).
 * Only an approximate point (~100 m) and the area are kept; no phone or address is shown, and contact is through the
 * site chat only. No money passes through the platform: the price is what the owner asks.
 */
export const hoodListings = mysqlTable(
  "hood_listings",
  {
    id: varchar("id", { length: 26 }).primaryKey(),
    userId: int("userId").notNull(),
    kind: mysqlEnum("kind", ["sell", "gift"]).notNull(),
    section: mysqlEnum("section", ["furniture", "appliances", "ac", "electronics", "leftovers", "kids", "other"]).notNull(),
    title: varchar("title", { length: 120 }).notNull(),
    description: text("description"),
    priceAed: decimal("priceAed", { precision: 10, scale: 2 }),
    itemCondition: mysqlEnum("itemCondition", ["new", "good", "used", "needs_repair"]).default("used").notNull(),
    /** up to 4 private storage keys (images), served only to signed-in users through the listing */
    photoKeys: json("photoKeys").$type<string[]>(),
    emirateCode: varchar("emirateCode", { length: 8 }),
    area: varchar("area", { length: 200 }),
    communityName: varchar("communityName", { length: 120 }),
    nearLat: decimal("nearLat", { precision: 7, scale: 3 }),
    nearLng: decimal("nearLng", { precision: 7, scale: 3 }),
    status: mysqlEnum("status", ["active", "reserved", "done", "removed"]).default("active").notNull(),
    removedReason: varchar("removedReason", { length: 200 }),
    expiresAt: timestamp("expiresAt").notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  (t) => ({ live: index("hl_live").on(t.status, t.emirateCode, t.expiresAt), byUser: index("hl_user").on(t.userId, t.status) }),
);

/**
 * «حارتي» › «اسأل جيرانك»: a question to nearby neighbours («who knows a good satellite technician?»). Answers show
 * no names; the asker can turn the question into a request in one step. Questions close by themselves.
 */
export const hoodQuestions = mysqlTable(
  "hood_questions",
  {
    id: varchar("id", { length: 26 }).primaryKey(),
    userId: int("userId").notNull(),
    body: varchar("body", { length: 500 }).notNull(),
    categoryId: varchar("categoryId", { length: 26 }),
    emirateCode: varchar("emirateCode", { length: 8 }),
    area: varchar("area", { length: 200 }),
    communityName: varchar("communityName", { length: 120 }),
    nearLat: decimal("nearLat", { precision: 7, scale: 3 }),
    nearLng: decimal("nearLng", { precision: 7, scale: 3 }),
    status: mysqlEnum("status", ["open", "closed", "removed"]).default("open").notNull(),
    removedReason: varchar("removedReason", { length: 200 }),
    expiresAt: timestamp("expiresAt").notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  (t) => ({ live: index("hq_live").on(t.status, t.emirateCode, t.expiresAt), byUser: index("hq_user").on(t.userId, t.status) }),
);

export const hoodAnswers = mysqlTable(
  "hood_answers",
  {
    id: varchar("id", { length: 26 }).primaryKey(),
    questionId: varchar("questionId", { length: 26 }).notNull(),
    userId: int("userId").notNull(),
    body: varchar("body", { length: 1000 }).notNull(),
    status: mysqlEnum("status", ["shown", "removed"]).default("shown").notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  (t) => ({ byQuestion: index("ha_question").on(t.questionId, t.status) }),
);

/* ------------------------------------------------------- market index (phase 1: internal, staff only) */
/**
 * Aggregated market-index cells built by server/services/marketIndex/build.ts. Derived data only: each build replaces
 * the previous rows of the same dataset in one transaction, so a failed build leaves the last good one in place.
 * `dataset` keeps demo transactions apart from real ones ("demo" is never published to users).
 * Price columns are filled only for cells that pass the publication thresholds; hidden cells keep their reason.
 */
export const marketIndexCells = mysqlTable(
  "market_index_cells",
  {
    id: id(),
    buildId: varchar("buildId", { length: 26 }).notNull(),
    dataset: mysqlEnum("dataset", ["live", "demo"]).notNull(),
    cellKey: varchar("cellKey", { length: 191 }).notNull(),
    series: mysqlEnum("series", ["offer", "award", "confirmed", "list"]).notNull(),
    categoryId: varchar("categoryId", { length: 26 }).notNull(),
    kind: mysqlEnum("kind", ["service", "supply", "rental", "maintenance"]).notNull(),
    basis: mysqlEnum("basis", ["unit", "lump", "rental_period"]).notNull(),
    unit: varchar("unit", { length: 24 }),
    emirateCode: varchar("emirateCode", { length: 8 }),
    buyerType: mysqlEnum("buyerType", ["all", "individual", "business"]).notNull(),
    periodKind: mysqlEnum("periodKind", ["month", "quarter", "year"]).notNull(),
    period: varchar("period", { length: 8 }).notNull(),
    n: int("n").notNull(),
    providers: int("providers").notNull(),
    buyers: int("buyers").notNull(),
    topShare: decimal("topShare", { precision: 5, scale: 4 }).notNull(),
    p05: decimal("p05", { precision: 14, scale: 2 }),
    p25: decimal("p25", { precision: 14, scale: 2 }),
    p50: decimal("p50", { precision: 14, scale: 2 }),
    p75: decimal("p75", { precision: 14, scale: 2 }),
    p95: decimal("p95", { precision: 14, scale: 2 }),
    trimmedMean: decimal("trimmedMean", { precision: 14, scale: 2 }),
    cv: decimal("cv", { precision: 8, scale: 3 }),
    confidence: mysqlEnum("confidence", ["high", "medium", "hidden"]).notNull(),
    suppressedReason: varchar("suppressedReason", { length: 40 }),
    builtAt: timestamp("builtAt").notNull(),
  },
  (t) => ({
    uniq: uniqueIndex("mic_cell").on(t.dataset, t.cellKey, t.periodKind, t.period),
    byCat: index("mic_cat").on(t.dataset, t.categoryId, t.series, t.periodKind, t.period),
    byConf: index("mic_conf").on(t.dataset, t.confidence),
  }),
);

/** One row per market-index build: when, how, how long, what it read and why lines were left out. */
export const marketIndexBuilds = mysqlTable(
  "market_index_builds",
  {
    id: id(),
    /** "run" while a build is running, NULL afterwards: the unique index lets only one build run at a time. */
    lockSlot: varchar("lockSlot", { length: 8 }),
    status: mysqlEnum("status", ["running", "ok", "failed"]).notNull(),
    trigger: mysqlEnum("trigger", ["schedule", "manual"]).notNull(),
    triggeredByUserId: int("triggeredByUserId"),
    startedAt: timestamp("startedAt").notNull(),
    finishedAt: timestamp("finishedAt"),
    durationMs: int("durationMs"),
    linesRead: int("linesRead").default(0).notNull(),
    linesEligible: int("linesEligible").default(0).notNull(),
    cellsBuilt: int("cellsBuilt").default(0).notNull(),
    cellsPublished: int("cellsPublished").default(0).notNull(),
    /** counts per exclusion reason and per hidden-cell reason, and the thresholds used */
    detail: json("detail"),
    error: varchar("error", { length: 500 }),
  },
  (t) => ({ lock: uniqueIndex("mib_lock").on(t.lockSlot), byStart: index("mib_started").on(t.startedAt) }),
);
