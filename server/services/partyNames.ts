import { inArray, sql } from "drizzle-orm";
import * as s from "../../drizzle/schema";
import type { DbOrTx } from "./core";

type PartyRow = { buyerUserId: number; buyerOrgId: string | null; providerUserId: number; providerOrgId: string | null };
export type PartyName = string | { ar: string; en: string } | null;

/**
 * The other party of each awarded deal, named as on the project page (identities are shown to both sides once
 * awarded): the buyer sees the provider's display name; the provider sees the buyer company, or the buyer's name.
 * Only for records the caller may already open.
 */
export async function counterpartiesFor(d: DbOrTx, rows: PartyRow[], isBuyer: (i: number) => boolean): Promise<PartyName[]> {
  if (!rows.length) return [];
  const provProfiles = await d.select({ userId: s.providerProfiles.userId, orgId: s.providerProfiles.orgId, displayName: s.providerProfiles.displayName }).from(s.providerProfiles)
    .where(sql`${s.providerProfiles.userId} IN (${sql.join([...new Set(rows.map((p) => p.providerUserId))].map((x) => sql`${x}`), sql`, `)})`);
  const buyerOrgIds = [...new Set(rows.map((p) => p.buyerOrgId).filter(Boolean))] as string[];
  const orgRows = buyerOrgIds.length ? await d.select({ id: s.organizations.id, name: s.organizations.name, nameAr: s.organizations.nameAr, nameEn: s.organizations.nameEn }).from(s.organizations).where(inArray(s.organizations.id, buyerOrgIds)) : [];
  const buyerUsers = await d.select({ id: s.users.id, name: s.users.name }).from(s.users).where(inArray(s.users.id, [...new Set(rows.map((p) => p.buyerUserId))]));
  return rows.map((p, i) => {
    if (isBuyer(i)) {
      const prov = provProfiles.find((x) => (p.providerOrgId ? x.orgId === p.providerOrgId : x.userId === p.providerUserId && !x.orgId)) ?? provProfiles.find((x) => x.userId === p.providerUserId);
      return prov?.displayName ?? null;
    }
    const org = orgRows.find((o) => o.id === p.buyerOrgId);
    return org ? { ar: org.nameAr ?? org.name, en: org.nameEn ?? org.name } : (buyerUsers.find((u) => u.id === p.buyerUserId)?.name ?? null);
  });
}
