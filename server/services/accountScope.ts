import { sql, type SQL } from "drizzle-orm";
import type { MySqlColumn } from "drizzle-orm/mysql-core";
import { z } from "zod";
import { forbidden, type Actor } from "./core";

/**
 * One account at a time. A person can hold several accounts (personal buyer, buyer companies,
 * the provider profile, merchants); each workspace lists only that account's records.
 * Keys match the client switcher and notification scopes: "buyer", "provider", "company:<orgId>", "supplier:<orgId>".
 * No key keeps the old combined view (existing callers and admin tools).
 */
export const accountInput = z
  .string()
  .max(40)
  .regex(/^(buyer|provider|company:[0-9A-Z]{26}|supplier:[0-9A-Z]{26})$/)
  .optional();

export type AccountScope =
  | { kind: "buyer" }
  | { kind: "provider"; providerOrgIds: string[]; merchantOrgIds: string[] }
  | { kind: "company"; orgId: string }
  | { kind: "supplier"; orgId: string };

/** Resolve a key for this person; an organization they do not belong to (or of the wrong type) is refused. */
export function parseAccount(a: Actor, key: string | undefined): AccountScope | null {
  if (!key) return null;
  if (key === "buyer") return { kind: "buyer" };
  const merchantOrgIds = a.memberships.filter((m) => m.org.type === "supplier").map((m) => m.orgId);
  if (key === "provider") return { kind: "provider", providerOrgIds: a.memberships.filter((m) => m.org.type === "provider_company").map((m) => m.orgId), merchantOrgIds };
  const [kind, orgId] = key.split(":");
  const want = kind === "company" ? "buyer_company" : "supplier";
  const m = a.memberships.find((x) => x.orgId === orgId && x.org.type === want);
  if (!m) throw forbidden("Not a member of this organization");
  return kind === "company" ? { kind: "company", orgId } : { kind: "supplier", orgId };
}

type PartyCols = { buyerUserId: MySqlColumn; buyerOrgId: MySqlColumn; providerUserId: MySqlColumn; providerOrgId: MySqlColumn };

const notIn = (col: MySqlColumn, ids: string[]) => (ids.length ? sql`(${col} IS NULL OR ${col} NOT IN (${sql.join(ids.map((x) => sql`${x}`), sql`, `)}))` : sql`1=1`);

/** Buyer side of an account: personal = mine with no company; company = that company's records. */
export function buyerSideFilter(a: Actor, scope: AccountScope, cols: Pick<PartyCols, "buyerUserId" | "buyerOrgId">): SQL | null {
  if (scope.kind === "buyer") return sql`(${cols.buyerUserId} = ${a.user.id} AND ${cols.buyerOrgId} IS NULL)`;
  if (scope.kind === "company") return sql`${cols.buyerOrgId} = ${scope.orgId}`;
  return null;
}

/** Provider side of an account: the provider profile (own or its provider company), never a merchant's; a merchant = that merchant's records. */
export function providerSideFilter(a: Actor, scope: AccountScope, cols: Pick<PartyCols, "providerUserId" | "providerOrgId">): SQL | null {
  if (scope.kind === "supplier") return sql`${cols.providerOrgId} = ${scope.orgId}`;
  if (scope.kind === "provider") {
    const own = scope.providerOrgIds.length
      ? sql`(${cols.providerUserId} = ${a.user.id} OR ${cols.providerOrgId} IN (${sql.join(scope.providerOrgIds.map((x) => sql`${x}`), sql`, `)}))`
      : sql`${cols.providerUserId} = ${a.user.id}`;
    return sql`(${own} AND ${notIn(cols.providerOrgId, scope.merchantOrgIds)})`;
  }
  return null;
}

/** The records of one account, whichever side it sits on. Matches nothing for a side the account does not have. */
export function partyFilter(a: Actor, scope: AccountScope, cols: PartyCols): SQL {
  return buyerSideFilter(a, scope, cols) ?? providerSideFilter(a, scope, cols) ?? sql`1=0`;
}

/** Which side an account plays. */
export const accountSide = (scope: AccountScope): "buyer" | "provider" => (scope.kind === "buyer" || scope.kind === "company" ? "buyer" : "provider");
