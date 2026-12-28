import { isAccountNo } from "../domain/docnum";
import { queueTextAlerts } from "./textAlerts";
import { TRPCError } from "@trpc/server";
import { and, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { getDbSync } from "../db";
import * as s from "../../drizzle/schema";
import type { User } from "../../drizzle/schema";
import { protectedProcedure, publicProcedure } from "../_core/trpc";
import { createHash } from "node:crypto";
import { DEFAULT_PAGE_SIZE, FLAGS, MAX_PAGE_SIZE, type AppRole, type OrgRole } from "../domain/constants";
import { categoryOf, emailDedupeKey } from "./email/categories";
import { orgCan, staffCan, type OrgCapability, type StaffCapability } from "../domain/permissions";
import { newId } from "../domain/ids";
import type { NotificationType } from "../../shared/notificationTypes";
import { providerLinkFor, scopeFor } from "./notifyScope";

export { newId };
type GetDbResult = ReturnType<typeof getDbSync>;
export type Db = Exclude<GetDbResult, null>;
export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
export type DbOrTx = Db | Tx;

export function db(): Db {
  const d = getDbSync();
  if (!d) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });
  return d;
}

export const notFound = (what = "Resource") => new TRPCError({ code: "NOT_FOUND", message: `${what} not found` });
export const forbidden = (msg = "You do not have permission to do this") => new TRPCError({ code: "FORBIDDEN", message: msg });
export const badRequest = (msg: string) => new TRPCError({ code: "BAD_REQUEST", message: msg });

/* ------------------------------------------------------------------ actor */

export type Actor = {
  user: User;
  roles: Array<{ role: AppRole; orgId: string | null }>;
  memberships: Array<{ orgId: string; role: OrgRole; org: typeof s.organizations.$inferSelect }>;
  /**
   * The competition profile that acts on this request: the merchant's own profile in a merchant account
   * ("supplier:<orgId>"), otherwise the person's service-provider profile. Offers, bids and opportunities use it.
   */
  provider: typeof s.providerProfiles.$inferSelect | null;
  /** The person's service-provider profile (independent or provider company), whichever account is open. */
  serviceProvider: typeof s.providerProfiles.$inferSelect | null;
  /** Every competition profile the person holds: the service one and one per merchant. */
  providers: Array<typeof s.providerProfiles.$inferSelect>;
  buyerProfile: typeof s.buyerProfiles.$inferSelect | null;
  settings: typeof s.userSettings.$inferSelect | null;
  staff: boolean;
  platformAdmin: boolean;
};

/** The account a request acts for, as the client sends it ("provider", "supplier:<orgId>", …). */
export function accountHeader(req: { headers?: Record<string, unknown> } | undefined): string | undefined {
  const v = req?.headers?.["x-labbio-account"];
  const s1 = Array.isArray(v) ? v[0] : v;
  return typeof s1 === "string" && /^(buyer|provider|company:[0-9A-Z]{26}|supplier:[0-9A-Z]{26})$/.test(s1) ? s1 : undefined;
}

export const merchantSlot = (orgId: string) => `merchant:${orgId}`;

/** Which profile competes for this account: a merchant account uses only its own profile; elsewhere the service profile. */
export function pickProvider(providers: Actor["providers"], account?: string): Actor["provider"] {
  const service = providers.find((p) => p.slot === "service") ?? null;
  if (account?.startsWith("supplier:")) return providers.find((p) => p.slot === merchantSlot(account.slice(9))) ?? null;
  if (account === "provider") return service;
  // no account given (older clients, scripts): the service profile, or the person's only profile
  return service ?? (providers.length === 1 ? providers[0] : null);
}

export async function loadActor(user: User, account?: string): Promise<Actor> {
  const d = db();
  // every person has an account number from their first signed-in request
  if (!isAccountNo(user.accountNo) && user.id > 0) user = { ...user, accountNo: await (await import("./recordNumbers")).ensureAccountNo(user.id) };
  const [roles, mems, prov, buyer, settings] = await Promise.all([
    d.select().from(s.userRoles).where(and(eq(s.userRoles.userId, user.id), eq(s.userRoles.status, "active"))),
    d
      .select({ m: s.organizationMembers, org: s.organizations })
      .from(s.organizationMembers)
      .innerJoin(s.organizations, eq(s.organizations.id, s.organizationMembers.orgId))
      .where(and(eq(s.organizationMembers.userId, user.id), eq(s.organizationMembers.status, "active"))),
    d.select().from(s.providerProfiles).where(eq(s.providerProfiles.userId, user.id)).orderBy(s.providerProfiles.createdAt),
    d.select().from(s.buyerProfiles).where(eq(s.buyerProfiles.userId, user.id)).limit(1),
    d.select().from(s.userSettings).where(eq(s.userSettings.userId, user.id)).limit(1),
  ]);
  const roleList = roles.map((r) => ({ role: r.role as AppRole, orgId: r.orgId }));
  const staff = user.role === "admin" || roleList.some((r) => r.role === "support" || r.role === "supervisor" || r.role === "super_admin");
  return {
    user,
    roles: roleList,
    memberships: dedupeMemberships(mems).map((m) => ({ orgId: m.m.orgId, role: m.m.orgRole as OrgRole, org: m.org })),
    provider: pickProvider(prov, account),
    serviceProvider: prov.find((p) => p.slot === "service") ?? null,
    providers: prov,
    buyerProfile: buyer[0] ?? null,
    settings: settings[0] ?? null,
    staff,
    platformAdmin: user.role === "admin" || roleList.some((r) => r.role === "super_admin"),
  };
}

export function assertActive(actor: Actor) {
  if (actor.user.status !== "active") throw forbidden("Account is not active");
}

export function orgMembership(actor: Actor, orgId: string | null | undefined) {
  if (!orgId) return null;
  return actor.memberships.find((m) => m.orgId === orgId) ?? null;
}

export function requireOrgCap(actor: Actor, orgId: string | null | undefined, cap: OrgCapability) {
  const m = orgMembership(actor, orgId);
  if (!m) throw forbidden("You are not a member of this organization");
  if (!orgCan(m.role, cap)) throw forbidden(`Your role (${m.role}) cannot perform this action`);
  return m;
}


export function requireStaff(actor: Actor, cap: StaffCapability) {
  if (!actor.staff) throw forbidden("Staff permission required");
  const ok = actor.platformAdmin || staffCan(actor.roles.map((r) => r.role), cap);
  if (!ok) throw forbidden("Your staff role cannot perform this action");
}

export function isStaffFor(actor: Actor | null | undefined, cap: StaffCapability): boolean {
  if (!actor?.staff) return false;
  return actor.platformAdmin || staffCan(actor.roles.map((r) => r.role), cap);
}

/** One membership per organization (owner role wins, then the oldest row). */
export function dedupeMemberships<T extends { m: { orgId: string; orgRole: string; id: string; createdAt?: Date } }>(rows: T[]): T[] {
  const byOrg = new Map<string, T>();
  for (const r of rows) {
    const cur = byOrg.get(r.m.orgId);
    if (!cur) byOrg.set(r.m.orgId, r);
    else if (cur.m.orgRole !== "owner" && r.m.orgRole === "owner") byOrg.set(r.m.orgId, r);
  }
  return [...byOrg.values()];
}

/** tRPC protected procedure that also loads the full actor (roles, memberships, profiles). */
export const actorProcedure = protectedProcedure.use(async ({ ctx, next }) => {
  const actor = await loadActor(ctx.user, accountHeader(ctx.req as never));
  if (actor.user.status !== "active") throw forbidden("Account is suspended or closed");
  return next({ ctx: { ...ctx, actor } });
});

/** Public procedure with optional actor (null when not signed in). */
export const optionalActorProcedure = publicProcedure.use(async ({ ctx, next }) => {
  const actor = ctx.user ? await loadActor(ctx.user, accountHeader(ctx.req as never)).catch(() => null) : null;
  return next({ ctx: { ...ctx, actor: actor && actor.user.status === "active" ? actor : null } });
});

export const staffProcedure = (cap: StaffCapability) =>
  actorProcedure.use(async ({ ctx, next }) => {
    requireStaff(ctx.actor, cap);
    // staff two-step verification (authenticator app), when on or made compulsory: server/services/auth/totp.ts
    const { assertStaffSecondStep } = await import("./auth/totp");
    await assertStaffSecondStep(ctx as never);
    return next({ ctx });
  });

/* ------------------------------------------------------- settings & flags */
export type AnnouncementBanner = {
  enabled: boolean;
  tone: "info" | "warn" | "teal";
  messageAr: string;
  messageEn: string;
  link?: string | null;
  linkLabelAr?: string | null;
  linkLabelEn?: string | null;
  expiresAt?: string | null;
  updatedAt?: string;
};
type SettingsCache = { at: number; brand: Record<string, unknown>; platform: Record<string, unknown>; announcement: AnnouncementBanner | null };
let settingsCache: SettingsCache | null = null;

export async function getSettings(): Promise<SettingsCache> {
  if (settingsCache && Date.now() - settingsCache.at < 30_000) return settingsCache;
  const rows = await db().select().from(s.systemSettings);
  const get = (k: string) => (rows.find((r) => r.key === k)?.value ?? {}) as Record<string, unknown>;
  const rawVal = rows.find((r) => r.key === "announcement")?.value;
  let ann: AnnouncementBanner | null = null;
  if (typeof rawVal === "string") {
    try {
      ann = JSON.parse(rawVal) as AnnouncementBanner;
    } catch {
      ann = null;
    }
  } else if (rawVal && typeof rawVal === "object") {
    ann = rawVal as AnnouncementBanner;
  }
  settingsCache = { at: Date.now(), brand: get("brand"), platform: get("platform"), announcement: ann };
  return settingsCache;
}
export function invalidateSettings() {
  settingsCache = null;
}

let flagCache: { at: number; map: Map<string, boolean> } | null = null;
export async function flags(): Promise<Map<string, boolean>> {
  if (flagCache && Date.now() - flagCache.at < 15_000) return flagCache.map;
  const rows = await db().select({ key: s.featureFlags.key, enabled: s.featureFlags.enabled }).from(s.featureFlags);
  flagCache = { at: Date.now(), map: new Map(rows.map((r) => [r.key, r.enabled])) };
  return flagCache.map;
}
export async function flagEnabled(key: string): Promise<boolean> {
  return (await flags()).get(key) ?? false;
}
export function invalidateFlags() {
  flagCache = null;
}

/* --------------------------------------------------------- notifications */
export type NotifyInput = {
  /** R5 (A6): one of shared/notificationTypes.ts */
  type: NotificationType;
  titleAr: string;
  titleEn: string;
  bodyAr?: string;
  bodyEn?: string;
  link?: string;
  priority?: "low" | "normal" | "high" | "security";
  dedupeKey?: string;
  /** The account it belongs to; worked out from the link (and the person's accounts) when left out. */
  scope?: string;
};

/**
 * Insert a notification; `dedupeKey` makes repeats (same user+key) idempotent.
 * When the email flag is on, each new notification also queues an "email.notification" outbox event in the same
 * transaction; recipient preferences, language and address are checked by the worker at send time.
 */
export async function notify(tx: DbOrTx, userIds: Array<number | null | undefined>, n: NotifyInput) {
  const ids = [...new Set(userIds.filter((x): x is number => typeof x === "number" && x > 0))];
  if (!ids.length) return;
  const people = new Map();
  const scopes = new Map<number, string>();
  const links = new Map<number, string>();
  for (const userId of ids) {
    // provider-side links open in the account that owns the record (a merchant's offers in that merchant account)
    if (!n.scope && n.link?.startsWith("/provider")) {
      const r = await providerLinkFor(tx as never, userId, n.link, people);
      scopes.set(userId, r.scope);
      links.set(userId, r.link);
      continue;
    }
    scopes.set(userId, n.scope ?? (await scopeFor(tx as never, userId, n.link, people)));
  }
  const rows = ids.map((userId) => ({
    id: newId(),
    scope: scopes.get(userId) ?? null,
    userId,
    type: n.type,
    titleAr: n.titleAr.slice(0, 300),
    titleEn: n.titleEn.slice(0, 300),
    bodyAr: n.bodyAr?.slice(0, 600) ?? null,
    bodyEn: n.bodyEn?.slice(0, 600) ?? null,
    link: links.get(userId) ?? n.link ?? null,
    priority: n.priority ?? ("normal" as const),
    dedupeKey: n.dedupeKey ? `${n.dedupeKey}:${userId}` : null,
  }));
  const created: typeof rows = [];
  for (const r of rows) {
    try {
      await tx.insert(s.notifications).values(r);
      created.push(r);
    } catch (e) {
      if (!isDup(e)) throw e;
    }
  }
  if (!created.length) return;
  // important events also go by SMS/WhatsApp to those who chose it (services/textAlerts)
  await queueTextAlerts(tx, created, enqueue);
  // company events also go to the company's webhooks (services/companyApi)
  // (loaded lazily: companyApi builds tRPC procedures from this module)
  await (await import("./companyApi")).queueWebhooks(tx, created, enqueue);
  if (!(await flagEnabled(FLAGS.emailProvider))) return;
  for (const r of created) {
    if (!categoryOf(r.type, r.priority)) continue;
    const dedupeKey = emailDedupeKey({ userId: r.userId, type: r.type, link: r.link, notificationId: r.id }, (v) => createHash("sha1").update(v).digest("hex"));
    await enqueue(tx, "email.notification", "notification", r.id, { notificationId: r.id, userId: r.userId }, dedupeKey);
  }
}

/**
 * Same notification to both sides of a request, each with the link that exists in their own workspace
 * (buyer pages live under /app, provider pages under /provider).
 */
/** Active staff holding any of these roles, plus legacy admins (who hold every capability). */
export async function staffUserIds(tx: DbOrTx, roles: Array<"support" | "supervisor" | "super_admin">): Promise<number[]> {
  const [admins, held] = await Promise.all([
    tx.select({ id: s.users.id }).from(s.users).where(and(eq(s.users.role, "admin"), eq(s.users.status, "active"))),
    tx.select({ id: s.userRoles.userId }).from(s.userRoles).where(and(inArray(s.userRoles.role, roles), eq(s.userRoles.status, "active"))),
  ]);
  return [...new Set([...admins, ...held].map((x) => x.id))];
}

export async function notifySides(tx: DbOrTx, sides: { buyers: Array<number | null | undefined>; providers: Array<number | null | undefined> }, n: Omit<NotifyInput, "link">, links: { buyer: string; provider: string }) {
  const providers = new Set(sides.providers.filter((x): x is number => typeof x === "number"));
  await notify(tx, sides.buyers.filter((x) => typeof x === "number" && !providers.has(x)), { ...n, link: links.buyer });
  await notify(tx, [...providers], { ...n, link: links.provider });
}

export function isDup(e: unknown): boolean {
  let c: unknown = e;
  for (let i = 0; i < 4 && c; i++) {
    const o = c as { code?: unknown; errno?: unknown; cause?: unknown };
    if (o.code === "ER_DUP_ENTRY" || o.errno === 1062) return true;
    c = o.cause;
  }
  return false;
}

/* -------------------------------------------------------------- outbox */
export type OutboxPayload = Record<string, unknown>;
export async function enqueue(tx: DbOrTx, type: string, aggregateType: string, aggregateId: string, payload: OutboxPayload, dedupeKey?: string) {
  try {
    await tx.insert(s.outboxEvents).values({ id: newId(), type, aggregateType, aggregateId, payload, dedupeKey: dedupeKey ?? null });
  } catch (e) {
    if (!isDup(e)) throw e;
  }
}

/* audit, rate limiting, paging and search: R5 (A4) moved them to their own files; kept importable from here */
export * from "./auditLog";
export * from "./paging";

export { inArray, eq, and, sql };
