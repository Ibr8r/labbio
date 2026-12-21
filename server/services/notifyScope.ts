import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import * as s from "../../drizzle/schema";
import type { Db, DbOrTx } from "./core";

/** Notices that belong to the person, not to one account (security, account, support): shown in every account. */
export const SCOPE_ALL = "all";

/** What a notification link says about its account, before any lookup. */
export type LinkHint =
  | { kind: "fixed"; scope: string }
  | { kind: "company" | "supplier"; orgId: string | null }
  | { kind: "provider" }
  | { kind: "buyerItem"; table: "requests" | "projects" | "contracts" | "invoices" | "disputes"; id: string }
  | { kind: "buyer" };

/** Pure: read the account from a link such as "/company/requests?org=X" or "/app/projects/ID". */
export function linkHint(link: string | null | undefined): LinkHint {
  if (!link || !link.startsWith("/")) return { kind: "fixed", scope: SCOPE_ALL };
  const [pathPart, query = ""] = link.split("?");
  const org = new URLSearchParams(query).get("org");
  const parts = pathPart.split("/").filter(Boolean);
  switch (parts[0]) {
    case "admin": return { kind: "fixed", scope: "admin" };
    case "company": return { kind: "company", orgId: org };
    case "supplier": return { kind: "supplier", orgId: org };
    case "provider": return { kind: "provider" };
    case "app": {
      const table = ({ requests: "requests", projects: "projects", contracts: "contracts", invoices: "invoices", disputes: "disputes" } as const)[parts[1] as "requests"];
      if (table && parts[2]) return { kind: "buyerItem", table, id: parts[2] };
      return { kind: "buyer" };
    }
    default: return { kind: "fixed", scope: SCOPE_ALL };
  }
}

type Person = { provider: { businessType: string; orgId: string | null } | null; orgs: Array<{ orgId: string; type: string }> };

async function person(tx: DbOrTx, userId: number): Promise<Person> {
  const p = (await tx.select({ businessType: s.providerProfiles.businessType, orgId: s.providerProfiles.orgId }).from(s.providerProfiles).where(eq(s.providerProfiles.userId, userId)).limit(1))[0] ?? null;
  const orgs = await tx.select({ orgId: s.organizationMembers.orgId, type: s.organizations.type }).from(s.organizationMembers)
    .innerJoin(s.organizations, eq(s.organizations.id, s.organizationMembers.orgId))
    .where(and(eq(s.organizationMembers.userId, userId), eq(s.organizationMembers.status, "active")));
  return { provider: p, orgs };
}

/** A merchant's competition profile is the merchant account itself, so its provider-side work goes there. */
function providerScope(me: Person): string {
  return me.provider?.businessType === "supplier" && me.provider.orgId ? `supplier:${me.provider.orgId}` : "provider";
}

/** The one company (or merchant) of this kind the person belongs to, when a link doesn't name it. */
function onlyOrg(me: Person, kind: "company" | "supplier"): string | null {
  const own = [...new Set(me.orgs.filter((o) => (kind === "supplier" ? o.type === "supplier" : o.type === "buyer_company")).map((o) => o.orgId))];
  return own.length === 1 ? own[0] : null;
}

async function buyerItem(tx: DbOrTx, table: "requests" | "projects" | "contracts" | "invoices" | "disputes", id: string) {
  const pick = async (t: typeof s.projects | typeof s.contracts | typeof s.invoices, rowId: string) =>
    (await tx.select({ buyerUserId: t.buyerUserId, buyerOrgId: t.buyerOrgId, providerUserId: t.providerUserId }).from(t).where(eq(t.id, rowId)).limit(1))[0] ?? null;
  if (table === "projects") return pick(s.projects, id);
  if (table === "contracts") return pick(s.contracts, id);
  if (table === "invoices") return pick(s.invoices, id);
  let requestId = id;
  if (table === "disputes") {
    const dsp = (await tx.select({ requestId: s.disputes.requestId, projectId: s.disputes.projectId }).from(s.disputes).where(eq(s.disputes.id, id)).limit(1))[0];
    if (!dsp) return null;
    if (dsp.projectId) return pick(s.projects, dsp.projectId);
    if (!dsp.requestId) return null;
    requestId = dsp.requestId;
  }
  const r = (await tx.select({ buyerUserId: s.serviceRequests.buyerUserId, buyerOrgId: s.serviceRequests.buyerOrgId }).from(s.serviceRequests).where(eq(s.serviceRequests.id, requestId)).limit(1))[0];
  return r ? { ...r, providerUserId: null as number | null } : null;
}

/** Work out the account of one notification for one person. Never throws: an unknown link is shown in every account. */
export async function scopeFor(tx: DbOrTx, userId: number, link: string | null | undefined, cache = new Map<number, Person>()): Promise<string> {
  try {
    const hint = linkHint(link);
    if (hint.kind === "fixed") return hint.scope;
    const me = cache.get(userId) ?? (await person(tx, userId));
    cache.set(userId, me);
    if (hint.kind === "provider") return providerScope(me);
    if (hint.kind === "company" || hint.kind === "supplier") {
      const org = hint.orgId ?? onlyOrg(me, hint.kind);
      return org ? `${hint.kind}:${org}` : SCOPE_ALL;
    }
    if (hint.kind !== "buyerItem") return "buyer";
    const row = await buyerItem(tx, hint.table, hint.id);
    if (!row) return "buyer";
    if (row.providerUserId === userId && row.buyerUserId !== userId) return providerScope(me);
    return row.buyerOrgId ? `company:${row.buyerOrgId}` : "buyer";
  } catch {
    return SCOPE_ALL;
  }
}

/** Rows written before notifications had an account: work theirs out once, the first time the person lists them. */
export async function backfillScopes(d: Db, userId: number, limit = 500) {
  const rows = await d.select({ id: s.notifications.id, link: s.notifications.link }).from(s.notifications)
    .where(and(eq(s.notifications.userId, userId), isNull(s.notifications.scope))).limit(limit);
  if (!rows.length) return 0;
  const cache = new Map<number, Person>();
  const byScope = new Map<string, string[]>();
  for (const r of rows) {
    const sc = await scopeFor(d, userId, r.link, cache);
    byScope.set(sc, [...(byScope.get(sc) ?? []), r.id]);
  }
  for (const [sc, ids] of byScope) await d.update(s.notifications).set({ scope: sc }).where(and(eq(s.notifications.userId, userId), inArray(s.notifications.id, ids), isNull(s.notifications.scope)));
  return rows.length;
}

/** SQL filter: the given accounts plus notices for every account. */
export function inScopes(scopes: string[]) {
  return scopes.length ? sql`(${s.notifications.scope} IN (${sql.join([...scopes, SCOPE_ALL].map((x) => sql`${x}`), sql`, `)}))` : sql`1=1`;
}
