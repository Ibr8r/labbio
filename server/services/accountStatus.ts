import { forbidden, type Actor } from "./core";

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
