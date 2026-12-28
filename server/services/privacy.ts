/**
 * The person's own data: "download my data" and "delete my account".
 *
 * - Export: everything held about the person, from every record they own or wrote, as one JSON file.
 *   Secrets (code hashes, invite tokens, storage keys) are left out.
 * - Deletion is a request, not a button that erases: it opens a support ticket (category account_deletion)
 *   that staff review. While the account still has open work (live requests, contracts, projects, disputes,
 *   unpaid invoices, a company with other members) it cannot be carried out.
 *   Carrying it out closes the account, signs it out everywhere and removes the person's name, email,
 *   phone and request contact details. Contracts, invoices, offers, messages and the audit trail are kept,
 *   as the law and the other party need them; they then show a deleted account.
 */
import { assertRecentlyConfirmed } from "./auth/reauth";
import { and, eq, getTableColumns, inArray, ne, or, sql, type SQL } from "drizzle-orm";
import type { MySqlColumn, MySqlTable } from "drizzle-orm/mysql-core";
import { z } from "zod";
import * as s from "../../drizzle/schema";
import { router } from "../_core/trpc";
import { actorLabel, actorProcedure, audit, badRequest, db, notFound, rateLimit, staffProcedure, type DbOrTx } from "./core";
import { supportRouter } from "./deals";

export const DELETION_CATEGORY = "account_deletion";

/** [section, table, column holding the person's id] */
const EXPORT_SOURCES: Array<[string, keyof typeof s, string]> = [
  ["account", "users", "id"],
  ["settings", "userSettings", "userId"],
  ["roles", "userRoles", "userId"],
  ["companyMemberships", "organizationMembers", "userId"],
  ["companiesCreated", "organizations", "createdByUserId"],
  ["buyerProfile", "buyerProfiles", "userId"],
  ["providerProfiles", "providerProfiles", "userId"],
  ["requests", "serviceRequests", "buyerUserId"],
  ["questionsAsked", "requestQuestions", "askedByUserId"],
  ["favouriteProviders", "favoriteProviders", "userId"],
  ["savedSearches", "savedSearches", "userId"],
  ["offers", "quotations", "providerUserId"],
  ["bids", "bids", "providerUserId"],
  ["contracts", "contracts", "buyerUserId"],
  ["contracts", "contracts", "providerUserId"],
  ["projects", "projects", "buyerUserId"],
  ["projects", "projects", "providerUserId"],
  ["invoices", "invoices", "buyerUserId"],
  ["invoices", "invoices", "providerUserId"],
  ["reviewsWritten", "reviews", "authorUserId"],
  ["reviewsReceived", "reviews", "targetUserId"],
  ["messagesSent", "messages", "senderUserId"],
  ["notifications", "notifications", "userId"],
  ["supportTickets", "supportTickets", "userId"],
  ["disputesOpened", "disputes", "openedByUserId"],
  ["verificationDocuments", "verificationDocuments", "ownerUserId"],
  ["files", "attachments", "ownerUserId"],
  ["subscriptions", "subscriptions", "userId"],
  ["signedInDevices", "userSessions", "userId"],
  ["termsAccepted", "termsAcceptances", "userId"],
  ["reportsMade", "moderationReports", "reporterUserId"],
  ["activityLog", "auditLogs", "actorUserId"],
];
const ROW_LIMIT = 2000;
/** never exported: secrets and internal storage locations */
const SECRET = /hash|secret|token|idempotency|storagekey|storagepath|^key$|^searchtext$|^openid$/i;

const clean = (row: Record<string, unknown>) => Object.fromEntries(Object.entries(row).filter(([k]) => !SECRET.test(k)));

export async function exportUserData(d: DbOrTx, userId: number) {
  const out: Record<string, unknown[]> = {};
  for (const [section, tableKey, col] of EXPORT_SOURCES) {
    const table = s[tableKey] as unknown as MySqlTable;
    const column = (getTableColumns(table) as Record<string, MySqlColumn>)[col];
    if (!column) throw new Error(`export source ${String(tableKey)}.${col} does not exist`);
    const rows = (await d.select().from(table).where(eq(column, userId)).limit(ROW_LIMIT)) as Array<Record<string, unknown>>;
    const list = (out[section] ??= []) as Array<Record<string, unknown>>;
    const seen = new Set(list.map((r) => r.id));
    for (const r of rows) if (!seen.has(r.id)) list.push(clean(r));
  }
  return out;
}

export type DeletionBlocker = { kind: "requests" | "contracts" | "projects" | "disputes" | "invoices" | "companies"; count: number };

/** Open work that has to finish (or be handed over) before the account can be deleted. */
export async function deletionBlockers(d: DbOrTx, userId: number): Promise<DeletionBlocker[]> {
  const count = async (table: MySqlTable, where: SQL | undefined) => Number(((await d.select({ c: sql<number>`COUNT(*)` }).from(table).where(where)) as Array<{ c: number }>)[0]?.c ?? 0);
  const requests = await count(s.serviceRequests, and(eq(s.serviceRequests.buyerUserId, userId), inArray(s.serviceRequests.status, ["pending_approval", "published", "awarded", "partially_awarded", "in_progress", "disputed"])));
  const contracts = await count(s.contracts, and(or(eq(s.contracts.buyerUserId, userId), eq(s.contracts.providerUserId, userId)), inArray(s.contracts.status, ["issued", "signed_buyer", "signed_provider", "active", "disputed"])));
  const projects = await count(s.projects, and(or(eq(s.projects.buyerUserId, userId), eq(s.projects.providerUserId, userId)), inArray(s.projects.status, ["awaiting_confirmation", "scheduled", "in_progress", "awaiting_acceptance", "disputed"])));
  const disputes = await count(s.disputes, and(or(eq(s.disputes.openedByUserId, userId), eq(s.disputes.againstUserId, userId)), inArray(s.disputes.status, ["open", "under_review", "awaiting_response", "escalated"])));
  const invoices = await count(s.invoices, and(or(eq(s.invoices.buyerUserId, userId), eq(s.invoices.providerUserId, userId)), inArray(s.invoices.status, ["issued", "pending", "partially_paid", "overdue"])));
  // a company the person owns where others still work: ownership is handed over first
  const owned = await d.select({ orgId: s.organizationMembers.orgId }).from(s.organizationMembers)
    .where(and(eq(s.organizationMembers.userId, userId), eq(s.organizationMembers.orgRole, "owner"), eq(s.organizationMembers.status, "active")));
  let companies = 0;
  for (const o of owned) {
    const others = await count(s.organizationMembers, and(eq(s.organizationMembers.orgId, o.orgId), ne(s.organizationMembers.userId, userId), eq(s.organizationMembers.status, "active")));
    const otherOwners = await count(s.organizationMembers, and(eq(s.organizationMembers.orgId, o.orgId), ne(s.organizationMembers.userId, userId), eq(s.organizationMembers.orgRole, "owner"), eq(s.organizationMembers.status, "active")));
    if (others > 0 && otherOwners === 0) companies++;
  }
  const all: DeletionBlocker[] = [
    { kind: "requests", count: requests }, { kind: "contracts", count: contracts }, { kind: "projects", count: projects },
    { kind: "disputes", count: disputes }, { kind: "invoices", count: invoices }, { kind: "companies", count: companies },
  ];
  return all.filter((b) => b.count > 0);
}

const openDeletionRequest = async (d: DbOrTx, userId: number) =>
  (await d.select().from(s.supportTickets).where(and(eq(s.supportTickets.userId, userId), eq(s.supportTickets.category, DELETION_CATEGORY), inArray(s.supportTickets.status, ["open", "in_progress", "pending_user"]))).limit(1))[0] ?? null;

export const privacyRouter = router({
  /** What the privacy page shows: the open deletion request and what still blocks it. */
  status: actorProcedure.query(async ({ ctx }) => {
    const d = db();
    const userId = ctx.actor.user.id;
    const ticket = await openDeletionRequest(d, userId);
    const lastExport = (await d.select({ at: s.auditLogs.createdAt }).from(s.auditLogs)
      .where(and(eq(s.auditLogs.actorUserId, userId), eq(s.auditLogs.action, "account.data_export"))).orderBy(sql`${s.auditLogs.createdAt} DESC`).limit(1))[0]?.at ?? null;
    return {
      lastExportAt: lastExport,
      deletionRequest: ticket ? { id: ticket.id, ticketNo: ticket.ticketNo, createdAt: ticket.createdAt, status: ticket.status } : null,
      blockers: await deletionBlockers(d, userId),
    };
  }),

  /** All the person's data as one JSON document. */
  exportData: actorProcedure.mutation(async ({ ctx }) => {
    await assertRecentlyConfirmed(ctx);
    const userId = ctx.actor.user.id;
    rateLimit(`export:${userId}`, 3, 3600_000);
    const d = db();
    const data = await exportUserData(d, userId);
    await audit(d, { actorUserId: userId, actorRole: actorLabel(ctx.actor), action: "account.data_export", entityType: "user", entityId: String(userId), after: { sections: Object.keys(data).length, rows: Object.values(data).reduce((n, v) => n + v.length, 0) } });
    return { exportedAt: new Date().toISOString(), platform: "LabiBid", accountNo: ctx.actor.user.accountNo ?? null, data };
  }),

  /** Asks LabiBid to delete the account. Staff review it; it can be cancelled until then. */
  requestDeletion: actorProcedure.input(z.object({ reason: z.string().trim().max(1000).optional(), confirm: z.literal(true) })).mutation(async ({ ctx, input }) => {
    await assertRecentlyConfirmed(ctx);
    const d = db();
    const userId = ctx.actor.user.id;
    if (await openDeletionRequest(d, userId)) throw badRequest("You already asked to delete this account");
    const blockers = await deletionBlockers(d, userId);
    const message = [
      "أطلب حذف حسابي وبياناتي الشخصية. · I ask to delete my account and personal data.",
      input.reason ? `السبب · Reason: ${input.reason}` : null,
      blockers.length ? `أعمال مفتوحة عند الطلب · Open work when asked: ${blockers.map((b) => `${b.kind} ${b.count}`).join(", ")}` : null,
    ].filter(Boolean).join("\n");
    const ticket = await supportRouter.createCaller(ctx).create({ subject: "طلب حذف الحساب · Account deletion request", category: DELETION_CATEGORY, message, priority: "high" });
    await audit(d, { actorUserId: userId, actorRole: actorLabel(ctx.actor), action: "account.deletion_requested", entityType: "support_ticket", entityId: ticket.id, after: { blockers } });
    return { ...ticket, blockers };
  }),

  /** Withdraws the deletion request. */
  cancelDeletion: actorProcedure.mutation(async ({ ctx }) => {
    const d = db();
    const userId = ctx.actor.user.id;
    const ticket = await openDeletionRequest(d, userId);
    if (!ticket) throw notFound("Deletion request");
    await d.update(s.supportTickets).set({ status: "closed" }).where(eq(s.supportTickets.id, ticket.id));
    await audit(d, { actorUserId: userId, actorRole: actorLabel(ctx.actor), action: "account.deletion_cancelled", entityType: "support_ticket", entityId: ticket.id });
    return { ok: true as const };
  }),
});

/** Staff side, on the deletion ticket. */
export const privacyAdminProcedures = {
  deletionCheck: staffProcedure("users.manage").input(z.object({ ticketId: z.string().max(26) })).query(async ({ input }) => {
    const d = db();
    const ticket = (await d.select().from(s.supportTickets).where(eq(s.supportTickets.id, input.ticketId)).limit(1))[0];
    if (!ticket || ticket.category !== DELETION_CATEGORY) throw notFound("Deletion request");
    const user = (await d.select({ id: s.users.id, accountNo: s.users.accountNo, name: s.users.name, status: s.users.status, loginMethod: s.users.loginMethod }).from(s.users).where(eq(s.users.id, ticket.userId)).limit(1))[0];
    if (!user) throw notFound("User");
    const done = user.loginMethod === "deleted";
    return { ticketStatus: ticket.status, user: { id: user.id, accountNo: user.accountNo, name: user.name, status: user.status }, deleted: done, blockers: done ? [] : await deletionBlockers(d, user.id) };
  }),

  executeDeletion: staffProcedure("users.manage").input(z.object({ ticketId: z.string().max(26), reason: z.string().trim().min(3).max(400) })).mutation(async ({ ctx, input }) => {
    await assertRecentlyConfirmed(ctx);
    const d = db();
    const ticket = (await d.select().from(s.supportTickets).where(eq(s.supportTickets.id, input.ticketId)).limit(1))[0];
    if (!ticket || ticket.category !== DELETION_CATEGORY) throw notFound("Deletion request");
    if (!["open", "in_progress", "pending_user"].includes(ticket.status)) throw badRequest("This deletion request is no longer open");
    const userId = ticket.userId;
    if (userId === ctx.actor.user.id) throw badRequest("You cannot delete your own account here");
    const user = (await d.select().from(s.users).where(eq(s.users.id, userId)).limit(1))[0];
    if (!user) throw notFound("User");
    if (user.role === "admin") throw badRequest("Remove the admin role before deleting this account");
    const blockers = await deletionBlockers(d, userId);
    if (blockers.length) throw badRequest("The account still has open work: finish or hand it over first");
    const changed = await d.transaction(async (tx) => {
      await tx.update(s.users).set({ name: "حساب محذوف", email: null, phone: null, phoneVerifiedAt: null, openId: `deleted:${userId}:${Date.now()}`, loginMethod: "deleted", status: "closed" }).where(eq(s.users.id, userId));
      // companies the person was alone in stop; their own memberships end
      const owned = await tx.select({ orgId: s.organizationMembers.orgId }).from(s.organizationMembers)
        .where(and(eq(s.organizationMembers.userId, userId), eq(s.organizationMembers.orgRole, "owner"), eq(s.organizationMembers.status, "active")));
      const alone: string[] = [];
      for (const o of owned) {
        const others = await tx.select({ id: s.organizationMembers.id }).from(s.organizationMembers).where(and(eq(s.organizationMembers.orgId, o.orgId), ne(s.organizationMembers.userId, userId), eq(s.organizationMembers.status, "active"))).limit(1);
        if (!others.length) alone.push(o.orgId);
      }
      if (alone.length) await tx.update(s.organizations).set({ status: "suspended" }).where(inArray(s.organizations.id, alone));
      await tx.update(s.organizationMembers).set({ email: null, status: "removed" }).where(eq(s.organizationMembers.userId, userId));
      await tx.update(s.providerProfiles).set({ status: "suspended" }).where(eq(s.providerProfiles.userId, userId));
      // contact details typed on the person's requests
      await tx.update(s.serviceRequests).set({ contactName: null, contactPhone: null, contactEmail: null }).where(eq(s.serviceRequests.buyerUserId, userId));
      await tx.update(s.supportTickets).set({ status: "resolved" }).where(eq(s.supportTickets.id, ticket.id));
      await audit(tx, { actorUserId: ctx.actor.user.id, actorRole: actorLabel(ctx.actor), action: "account.deleted", entityType: "user", entityId: String(userId), reason: input.reason, before: { status: user.status, accountNo: user.accountNo }, after: { status: "closed", companiesStopped: alone.length, ticket: ticket.ticketNo } });
      return { companiesStopped: alone.length };
    });
    await (await import("./auth/sessions")).endAllSessions(userId, "account_deleted");
    return { ok: true as const, ...changed };
  }),
};
