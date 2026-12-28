import { eq } from "drizzle-orm";
import * as s from "../../drizzle/schema";
import { forbidden, type Actor, type DbOrTx } from "./core";

/**
 * Each account stops on its own. Staff can suspend one account (the personal buyer account, the provider profile,
 * one company or merchant) without stopping the person's other accounts; suspending the person (users.status) still
 * stops everything. An owner can also pause their own company or merchant for a while; staff suspension wins over a pause.
 */
export type AccountState = "active" | "paused" | "suspended";

export function orgState(org: { status: string; pausedAt?: Date | string | null }): AccountState {
  if (org.status === "suspended") return "suspended";
  return org.pausedAt ? "paused" : "active";
}

export const buyerState = (a: Actor): AccountState => (a.buyerProfile?.status === "suspended" ? "suspended" : "active");

/** New commitments (publish, award, offer) need the account they are made in to be running. Reading never does. */
export function assertOrgRunning(org: { status: string; pausedAt?: Date | string | null }) {
  const st = orgState(org);
  if (st === "suspended") throw forbidden("This company is suspended. Contact support.");
  if (st === "paused") throw forbidden("This account is paused by its owner. Resume it from its settings to continue.");
}

export function assertPersonalRunning(a: Actor) {
  if (buyerState(a) === "suspended") throw forbidden("Your personal account is suspended. Your other accounts are not affected. Contact support.");
}

/**
 * The provider side of a new commitment (an award, a signature): the person, the provider profile and the company or
 * merchant it offers in must all be running. A suspension that came after the offer stops the deal from starting; it
 * does not touch contracts already active (P3-EX1).
 */
export async function assertProviderRunning(tx: DbOrTx, providerProfileId: string, providerUserId: number) {
  const p = (await tx.select({ status: s.providerProfiles.status, orgId: s.providerProfiles.orgId }).from(s.providerProfiles).where(eq(s.providerProfiles.id, providerProfileId)).limit(1))[0];
  const u = (await tx.select({ status: s.users.status }).from(s.users).where(eq(s.users.id, providerUserId)).limit(1))[0];
  if (!p || p.status !== "active" || !u || u.status !== "active") throw forbidden("The provider's account is suspended, so a new contract with it cannot start. Contact support.");
  if (p.orgId) {
    const org = (await tx.select({ status: s.organizations.status, pausedAt: s.organizations.pausedAt }).from(s.organizations).where(eq(s.organizations.id, p.orgId)).limit(1))[0];
    if (org && orgState(org) !== "active") throw forbidden("The provider's company is suspended or paused, so a new contract with it cannot start.");
  }
}

