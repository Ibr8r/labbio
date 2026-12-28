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

type Person = { profiles: Array<{ slot: string }>; orgs: Array<{ orgId: string; type: string }> };

type Owners = { buyerUserId: number; buyerOrgId: string | null; providerUserId: number | null; providerOrgId: string | null };
/** Owners of the records many links point to, read in one query per table (key "table:id"); a missing key means "not read". */
export type LinkOwners = Map<string, Owners | null>;

/** Read at once the owners of every project, contract, invoice and request these links point to (pending lists hold dozens). */
export async function prefetchLinkOwners(tx: DbOrTx, links: string[]): Promise<LinkOwners> {
  const want: Record<"projects" | "contracts" | "invoices" | "requests", Set<string>> = { projects: new Set(), contracts: new Set(), invoices: new Set(), requests: new Set() };
  for (const link of links) {
    const [pathPart, query = ""] = link.split("#")[0].split("?");
    const parts = pathPart.split("/").filter(Boolean);
    if (parts[0] === "app" && parts[2] && parts[1] in want) want[parts[1] as keyof typeof want].add(parts[2]);
    if (parts[0] === "provider" && (parts[1] === "projects" || parts[1] === "contracts") && parts[2]) want[parts[1]].add(parts[2]);
    if (parts[0] === "provider" && parts[1] === "invoices") { const inv = parts[2] ?? new URLSearchParams(query).get("invoice"); if (inv) want.invoices.add(inv); }
  }
  const out: LinkOwners = new Map();
  const tables = [["projects", s.projects], ["contracts", s.contracts], ["invoices", s.invoices]] as const;
  await Promise.all([
    ...tables.map(async ([name, t]) => {
      const ids = [...want[name]];
      if (!ids.length) return;
      for (const id of ids) out.set(`${name}:${id}`, null);
      const rows = await tx.select({ id: t.id, buyerUserId: t.buyerUserId, buyerOrgId: t.buyerOrgId, providerUserId: t.providerUserId, providerOrgId: t.providerOrgId }).from(t).where(inArray(t.id, ids));
      for (const r of rows) out.set(`${name}:${r.id}`, { buyerUserId: r.buyerUserId, buyerOrgId: r.buyerOrgId, providerUserId: r.providerUserId, providerOrgId: r.providerOrgId });
    }),
    (async () => {
      const ids = [...want.requests];
      if (!ids.length) return;
      for (const id of ids) out.set(`requests:${id}`, null);
      const rows = await tx.select({ id: s.serviceRequests.id, buyerUserId: s.serviceRequests.buyerUserId, buyerOrgId: s.serviceRequests.buyerOrgId }).from(s.serviceRequests).where(inArray(s.serviceRequests.id, ids));
      for (const r of rows) out.set(`requests:${r.id}`, { buyerUserId: r.buyerUserId, buyerOrgId: r.buyerOrgId, providerUserId: null, providerOrgId: null });
    })(),
  ]);
  return out;
}

async function person(tx: DbOrTx, userId: number): Promise<Person> {
  const profiles = await tx.select({ slot: s.providerProfiles.slot }).from(s.providerProfiles).where(eq(s.providerProfiles.userId, userId)).orderBy(s.providerProfiles.createdAt);
  const orgs = await tx.select({ orgId: s.organizationMembers.orgId, type: s.organizations.type }).from(s.organizationMembers)
    .innerJoin(s.organizations, eq(s.organizations.id, s.organizationMembers.orgId))
    .where(and(eq(s.organizationMembers.userId, userId), eq(s.organizationMembers.status, "active")));
  return { profiles, orgs };
}

/** Provider-side work with no record to tell: the service-provider account, or the person's only (merchant) profile's account. */
function providerScope(me: Person): string {
  if (me.profiles.some((p) => p.slot === "service") || !me.profiles.length) return "provider";
  return `supplier:${me.profiles[0].slot.slice(9)}`;
}

/** The provider-side organization of the record a "/provider/…" link points to, for this person (null: none / not known). */
async function providerOrgOfLink(tx: DbOrTx, userId: number, link: string, pre?: LinkOwners): Promise<string | null | undefined> {
  const [pathPart, query = ""] = link.split("#")[0].split("?");
  const parts = pathPart.split("/").filter(Boolean);
  const qs = new URLSearchParams(query);
  const known = (key: string) => (pre?.has(key) ? { row: pre.get(key) } : null);
  const one = async <T>(q: Promise<T[]>) => (await q)[0];
  if (parts[1] === "opportunities" && parts[2]) return (await one(tx.select({ o: s.quotations.providerOrgId }).from(s.quotations).where(and(eq(s.quotations.requestId, parts[2]), eq(s.quotations.providerUserId, userId)))))?.o;
  if ((parts[1] === "contracts" || parts[1] === "projects") && parts[2]) { const k = known(`${parts[1]}:${parts[2]}`); if (k) return k.row?.providerOrgId; }
  if (parts[1] === "contracts" && parts[2]) return (await one(tx.select({ o: s.contracts.providerOrgId }).from(s.contracts).where(eq(s.contracts.id, parts[2]))))?.o;
  if (parts[1] === "projects" && parts[2]) return (await one(tx.select({ o: s.projects.providerOrgId }).from(s.projects).where(eq(s.projects.id, parts[2]))))?.o;
  const inv = parts[1] === "invoices" ? parts[2] ?? qs.get("invoice") : null;
  if (inv) { const k = known(`invoices:${inv}`); if (k) return k.row?.providerOrgId; }
  if (inv) return (await one(tx.select({ o: s.invoices.providerOrgId }).from(s.invoices).where(eq(s.invoices.id, inv))))?.o;
  const quote = parts[1] === "quotes" ? parts[2] ?? qs.get("quote") : null;
  if (quote) return (await one(tx.select({ o: s.quotations.providerOrgId }).from(s.quotations).where(eq(s.quotations.id, quote))))?.o;
  return undefined;
}

const toMerchant = (link: string, orgId: string) => {
  const rest = link.replace(/^\/provider/, "/supplier");
  const [beforeHash, hash] = rest.split("#");
  return `${beforeHash}${beforeHash.includes("?") ? "&" : "?"}org=${encodeURIComponent(orgId)}${hash !== undefined ? `#${hash}` : ""}`;
};

/**
 * A "/provider/…" link for one person: when the offer, project or invoice it points to is a merchant's (or the person
 * competes only as a merchant), it opens in that merchant account. Returns the link and account to store.
 */
export async function providerLinkFor(tx: DbOrTx, userId: number, link: string, cache = new Map<number, Person>(), pre?: LinkOwners): Promise<{ link: string; scope: string }> {
  const me = cache.get(userId) ?? (await person(tx, userId));
  cache.set(userId, me);
  const merchantOrgs = new Set(me.orgs.filter((o) => o.type === "supplier").map((o) => o.orgId));
  const org = await providerOrgOfLink(tx, userId, link, pre).catch(() => undefined);
  if (org && merchantOrgs.has(org)) return { link: toMerchant(link, org), scope: `supplier:${org}` };
  if (org === undefined) {
    const sc = providerScope(me);
    if (sc.startsWith("supplier:")) return { link: toMerchant(link, sc.slice(9)), scope: sc };
  }
  return { link, scope: "provider" };
}

/** The one company (or merchant) of this kind the person belongs to, when a link doesn't name it. */
function onlyOrg(me: Person, kind: "company" | "supplier"): string | null {
  const own = [...new Set(me.orgs.filter((o) => (kind === "supplier" ? o.type === "supplier" : o.type === "buyer_company")).map((o) => o.orgId))];
  return own.length === 1 ? own[0] : null;
}

async function buyerItem(tx: DbOrTx, table: "requests" | "projects" | "contracts" | "invoices" | "disputes", id: string, pre?: LinkOwners) {
  const k = `${table}:${id}`;
  if (table !== "disputes" && pre?.has(k)) { const r = pre.get(k); return r ? { buyerUserId: r.buyerUserId, buyerOrgId: r.buyerOrgId, providerUserId: r.providerUserId } : null; }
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
export async function scopeFor(tx: DbOrTx, userId: number, link: string | null | undefined, cache = new Map<number, Person>(), pre?: LinkOwners): Promise<string> {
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
    const row = await buyerItem(tx, hint.table, hint.id, pre);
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
