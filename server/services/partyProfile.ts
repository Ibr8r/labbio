import { sql } from "drizzle-orm";
import * as s from "../../drizzle/schema";

/**
 * The competition profile that acts for the provider side of a deal: the merchant's own profile when the record
 * belongs to one of the person's merchants, otherwise their service-provider profile (or their only profile).
 * Written as a condition on provider_profiles.id so it works in selects and in updates.
 */
export function partyProfileIs(userId: number, providerOrgId: string | null | undefined) {
  const want = providerOrgId ? `merchant:${providerOrgId}` : "";
  return sql`${s.providerProfiles.id} = (SELECT id FROM (SELECT pp.id FROM provider_profiles pp WHERE pp.userId = ${userId} ORDER BY (pp.slot = ${want}) DESC, (pp.slot = 'service') DESC, pp.createdAt LIMIT 1) AS party_profile)`;
}
