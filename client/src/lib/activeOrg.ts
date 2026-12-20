/**
 * The company (or merchant business) a user is working in, remembered on this device so moving
 * between pages never falls back to another company. Keyed by user id, so two people who sign in
 * on the same device never see each other's choice. Only a hint: every page still checks that the
 * user is a member, and the server enforces access.
 */
export type OrgArea = "company" | "supplier";

const key = (userId: number | string, area: OrgArea) => `labbio-active-org:${userId}:${area}`;

export function getActiveOrg(userId: number | string | undefined, area: OrgArea): string | null {
  if (userId === undefined || typeof window === "undefined") return null;
  try {
    return window.localStorage.getItem(key(userId, area));
  } catch {
    return null;
  }
}

export function setActiveOrg(userId: number | string | undefined, area: OrgArea, orgId: string): void {
  if (userId === undefined || typeof window === "undefined") return;
  try {
    window.localStorage.setItem(key(userId, area), orgId);
  } catch {
    /* storage unavailable: the choice lasts for this page only */
  }
}

/** Pick the org to show: the one in the link, else the remembered one, else the first; only among the user's own. */
export function pickOrg<T extends { orgId: string }>(orgs: readonly T[], fromLink: string | null, remembered: string | null): T | undefined {
  return orgs.find((o) => o.orgId === fromLink) ?? orgs.find((o) => o.orgId === remembered) ?? orgs[0];
}
