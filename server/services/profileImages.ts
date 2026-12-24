/**
 * Who may see a personal photo or a company logo.
 *
 * Offers and bids stay anonymous until award, so an image (which can identify a person or a business)
 * follows the same rule as the name:
 *  - the person / the company's own members, and platform staff, always;
 *  - the other party of an award (a project exists between them; it is created at award), from then on;
 *  - anyone, on a provider's or merchant's published public page, where the name is already public.
 */
import { and, eq, inArray, or, type SQL } from "drizzle-orm";
import * as s from "../../drizzle/schema";
import { db, orgMembership, type Actor } from "./core";
import { publicWhere } from "./providerPages";

const orgIdsOf = (a: Actor) => a.memberships.map((m) => m.orgId);

/** The actor is the buyer side of a project row (as the person or a member of its company). */
function actorIsBuyer(a: Actor): SQL {
  const ids = orgIdsOf(a);
  return ids.length ? or(eq(s.projects.buyerUserId, a.user.id), inArray(s.projects.buyerOrgId, ids))! : eq(s.projects.buyerUserId, a.user.id);
}
function actorIsProvider(a: Actor): SQL {
  const ids = orgIdsOf(a);
  return ids.length ? or(eq(s.projects.providerUserId, a.user.id), inArray(s.projects.providerOrgId, ids))! : eq(s.projects.providerUserId, a.user.id);
}

async function anyProject(where: SQL) {
  return (await db().select({ id: s.projects.id }).from(s.projects).where(where).limit(1)).length > 0;
}

/** A person's photo: themselves, staff, the other party of an award, or a published provider page of theirs without a company. */
export async function canSeeUserAvatar(a: Actor, userId: number): Promise<boolean> {
  if (a.user.id === userId || a.staff) return true;
  return anyProject(or(and(eq(s.projects.buyerUserId, userId), actorIsProvider(a)), and(eq(s.projects.providerUserId, userId), actorIsBuyer(a)))!);
}

/** A company's logo: its members, staff, or the other party of an award with that company. */
export async function canSeeOrgLogo(a: Actor, orgId: string): Promise<boolean> {
  if (orgMembership(a, orgId) || a.staff) return true;
  return anyProject(or(and(eq(s.projects.buyerOrgId, orgId), actorIsProvider(a)), and(eq(s.projects.providerOrgId, orgId), actorIsBuyer(a)))!);
}

/**
 * The image of a published provider / merchant page: the company logo when the profile belongs to a company
 * that has one, else the owner's personal photo. Null when the page is not published or there is no image.
 */
export async function publicProfileImageKey(profileId: string): Promise<string | null> {
  const p = (await db().select({ userId: s.providerProfiles.userId, orgId: s.providerProfiles.orgId }).from(s.providerProfiles).where(and(eq(s.providerProfiles.id, profileId), publicWhere())).limit(1))[0];
  if (!p) return null;
  if (p.orgId) {
    const o = (await db().select({ logoKey: s.organizations.logoKey }).from(s.organizations).where(eq(s.organizations.id, p.orgId)).limit(1))[0];
    if (o?.logoKey) return o.logoKey;
  }
  const u = (await db().select({ avatarKey: s.users.avatarKey }).from(s.users).where(eq(s.users.id, p.userId)).limit(1))[0];
  return u?.avatarKey ?? null;
}

type PartyRow = { buyerUserId: number; buyerOrgId: string | null; providerUserId: number; providerOrgId: string | null };
export type PartyImages = { buyer: string | null; provider: string | null };

/**
 * Image links for both parties of awarded projects (a project exists only after award): the company logo when the
 * side is a company that has one, else the person's photo, else null. The links are served by the access rules above.
 */
export async function partyImagesFor(rows: PartyRow[]): Promise<PartyImages[]> {
  if (!rows.length) return [];
  const orgIds = [...new Set(rows.flatMap((r) => [r.buyerOrgId, r.providerOrgId]).filter((x): x is string => !!x))];
  const userIds = [...new Set(rows.flatMap((r) => [r.buyerUserId, r.providerUserId]))];
  const [orgs, users] = await Promise.all([
    orgIds.length ? db().select({ id: s.organizations.id, logoKey: s.organizations.logoKey }).from(s.organizations).where(inArray(s.organizations.id, orgIds)) : Promise.resolve([]),
    db().select({ id: s.users.id, avatarKey: s.users.avatarKey }).from(s.users).where(inArray(s.users.id, userIds)),
  ]);
  const logo = new Set(orgs.filter((o) => o.logoKey).map((o) => o.id));
  const photo = new Set(users.filter((u) => u.avatarKey).map((u) => u.id));
  const pick = (orgId: string | null, userId: number) =>
    orgId && logo.has(orgId) ? `/api/orgs/${orgId}/logo` : photo.has(userId) ? `/api/users/${userId}/avatar` : null;
  return rows.map((r) => ({ buyer: pick(r.buyerOrgId, r.buyerUserId), provider: pick(r.providerOrgId, r.providerUserId) }));
}
