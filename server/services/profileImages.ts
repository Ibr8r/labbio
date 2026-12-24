/**
 * Account images: every account has its own, and none is copied into another.
 *  - the personal (buyer) account: the person's photo (users.avatarKey);
 *  - a company, a merchant or a provider company: the company logo (organizations.logoKey);
 *  - an independent provider: its own logo (providerProfiles.logoKey), never the person's photo.
 *
 * Offers and bids stay anonymous until award, so an image follows the same rule as the name:
 *  - the account's own people and platform staff, always;
 *  - the other party of an award (a project exists between them; it is created at award), from then on;
 *  - anyone, on a provider's or merchant's published public page, where the name is already public.
 */
import { and, eq, inArray, isNull, or, type SQL } from "drizzle-orm";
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

/** A person's photo (their personal account only): themselves, staff, or a provider awarded one of their personal requests. */
export async function canSeeUserAvatar(a: Actor, userId: number): Promise<boolean> {
  if (a.user.id === userId || a.staff) return true;
  return anyProject(and(eq(s.projects.buyerUserId, userId), isNull(s.projects.buyerOrgId), actorIsProvider(a))!);
}

/** A company's logo: its members, staff, or the other party of an award with that company. */
export async function canSeeOrgLogo(a: Actor, orgId: string): Promise<boolean> {
  if (orgMembership(a, orgId) || a.staff) return true;
  return anyProject(or(and(eq(s.projects.buyerOrgId, orgId), actorIsProvider(a)), and(eq(s.projects.providerOrgId, orgId), actorIsBuyer(a)))!);
}

type ProfileRow = { id: string; userId: number; orgId: string | null; logoKey: string | null };
async function profileRow(profileId: string): Promise<ProfileRow | undefined> {
  return (await db().select({ id: s.providerProfiles.id, userId: s.providerProfiles.userId, orgId: s.providerProfiles.orgId, logoKey: s.providerProfiles.logoKey })
    .from(s.providerProfiles).where(eq(s.providerProfiles.id, profileId)).limit(1))[0];
}

/** The image key of a provider / merchant profile: its company logo for a company profile, else its own logo. */
async function profileImageKey(p: ProfileRow): Promise<string | null> {
  if (p.orgId) {
    const o = (await db().select({ logoKey: s.organizations.logoKey }).from(s.organizations).where(eq(s.organizations.id, p.orgId)).limit(1))[0];
    return o?.logoKey ?? null;
  }
  return p.logoKey ?? null;
}

/**
 * The image of a provider / merchant profile, for whoever may see it: anyone when its public page is published;
 * otherwise its own people, staff, and a client it was awarded by. Null when not allowed or there is no image.
 */
export async function providerImageKeyFor(a: Actor | null, profileId: string): Promise<string | null> {
  const p = await profileRow(profileId);
  if (!p) return null;
  const published = (await db().select({ id: s.providerProfiles.id }).from(s.providerProfiles).where(and(eq(s.providerProfiles.id, profileId), publicWhere())).limit(1)).length > 0;
  let allowed = published;
  if (!allowed && a) {
    allowed = a.staff || p.userId === a.user.id || Boolean(p.orgId && orgMembership(a, p.orgId));
    if (!allowed) {
      const side = p.orgId ? eq(s.projects.providerOrgId, p.orgId) : and(eq(s.projects.providerUserId, p.userId), isNull(s.projects.providerOrgId))!;
      allowed = await anyProject(and(side, actorIsBuyer(a))!);
    }
  }
  return allowed ? profileImageKey(p) : null;
}

type PartyRow = { buyerUserId: number; buyerOrgId: string | null; providerUserId: number; providerOrgId: string | null };
export type PartyImages = { buyer: string | null; provider: string | null };

/**
 * Image links for both parties of awarded projects (a project exists only after award), each the image of the account
 * that took part: the company logo for a company side, the person's photo for a personal buyer, the independent
 * provider's own logo. A side without its own image has none (another account's image is never borrowed).
 */
export async function partyImagesFor(rows: PartyRow[]): Promise<PartyImages[]> {
  if (!rows.length) return [];
  const orgIds = [...new Set(rows.flatMap((r) => [r.buyerOrgId, r.providerOrgId]).filter((x): x is string => !!x))];
  const buyerIds = [...new Set(rows.filter((r) => !r.buyerOrgId).map((r) => r.buyerUserId))];
  const provIds = [...new Set(rows.filter((r) => !r.providerOrgId).map((r) => r.providerUserId))];
  const [orgs, users, profiles] = await Promise.all([
    orgIds.length ? db().select({ id: s.organizations.id, logoKey: s.organizations.logoKey }).from(s.organizations).where(inArray(s.organizations.id, orgIds)) : Promise.resolve([]),
    buyerIds.length ? db().select({ id: s.users.id, avatarKey: s.users.avatarKey }).from(s.users).where(inArray(s.users.id, buyerIds)) : Promise.resolve([]),
    provIds.length ? db().select({ id: s.providerProfiles.id, userId: s.providerProfiles.userId, logoKey: s.providerProfiles.logoKey }).from(s.providerProfiles)
      .where(and(inArray(s.providerProfiles.userId, provIds), isNull(s.providerProfiles.orgId))) : Promise.resolve([]),
  ]);
  const logo = new Set(orgs.filter((o) => o.logoKey).map((o) => o.id));
  const photo = new Set(users.filter((u) => u.avatarKey).map((u) => u.id));
  const indep = new Map(profiles.filter((p) => p.logoKey).map((p) => [p.userId, p.id]));
  const org = (id: string) => (logo.has(id) ? `/api/orgs/${id}/logo` : null);
  return rows.map((r) => ({
    buyer: r.buyerOrgId ? org(r.buyerOrgId) : photo.has(r.buyerUserId) ? `/api/users/${r.buyerUserId}/avatar` : null,
    provider: r.providerOrgId ? org(r.providerOrgId) : indep.has(r.providerUserId) ? `/api/providers/${indep.get(r.providerUserId)}/image` : null,
  }));
}
