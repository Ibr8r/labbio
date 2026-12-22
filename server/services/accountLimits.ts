/**
 * How many accounts one person may own, and the company-first rule.
 *
 *  - personal (individual buyer) account: always one
 *  - buyer companies: platform setting "maxBuyerCompanies" (default 2)
 *  - service-provider account: one (independent, or a provider company)
 *  - merchants: platform setting "maxMerchants" (default 1)
 *  Staff can raise or lower both numbers for one person (users.accountLimits).
 *
 * A provider company or a merchant is opened from a buyer company the person owns, on the same trade licence: the
 * company comes first. An independent provider (freelance permit, no company) is exempt.
 * Only businesses the person owns count; companies they work in as staff do not. Accounts opened before a limit
 * existed are kept; the limit stops new ones only.
 */
import { and, eq } from "drizzle-orm";
import * as s from "../../drizzle/schema";
import { badRequest, getSettings, type Actor, type DbOrTx } from "./core";
import { normalizeRegNo } from "./companyProfile";

export const DEFAULT_MAX_BUYER_COMPANIES = 2;
export const DEFAULT_MAX_MERCHANTS = 1;
export const MAX_PROVIDER_ACCOUNTS = 1;

export type AccountLimits = { buyerCompanies: number; providers: number; merchants: number };
export type AccountUsage = AccountLimits;

const num = (v: unknown, dflt: number) => {
  const n = Number(v);
  return v !== undefined && v !== null && v !== "" && Number.isInteger(n) && n >= 0 && n <= 50 ? n : dflt;
};

/** The limits that apply to this person: their staff override, else the platform defaults. */
export async function limitsFor(user: { accountLimits?: unknown }): Promise<AccountLimits> {
  const p = (await getSettings()).platform;
  const own = (user.accountLimits ?? {}) as Record<string, unknown>;
  return {
    buyerCompanies: num(own.buyerCompanies, num(p.maxBuyerCompanies, DEFAULT_MAX_BUYER_COMPANIES)),
    providers: MAX_PROVIDER_ACCOUNTS,
    merchants: num(own.merchants, num(p.maxMerchants, DEFAULT_MAX_MERCHANTS)),
  };
}

/** What the person owns now (as owner, still active or paused; a closed membership does not count). */
export function usageOf(a: Actor): AccountUsage {
  const owned = (type: string) => new Set(a.memberships.filter((m) => m.role === "owner" && m.org.type === type).map((m) => m.orgId)).size;
  return { buyerCompanies: owned("buyer_company"), providers: a.serviceProvider ? 1 : 0, merchants: owned("supplier") };
}

/** Limits, use and which buyer companies can open a provider company / merchant (the company-first rule). */
export async function accountAllowance(a: Actor) {
  const limits = await limitsFor(a.user as never);
  const used = usageOf(a);
  const lic = (o: { licenseNo: string | null }) => normalizeRegNo(o.licenseNo);
  const ownedOf = (type: string) => a.memberships.filter((m) => m.role === "owner" && m.org.type === type).map((m) => m.org);
  const providerLic = new Set(ownedOf("provider_company").map(lic).filter(Boolean));
  const merchantLic = new Set(ownedOf("supplier").map(lic).filter(Boolean));
  // a buyer company's licence backs at most one provider company and one merchant
  const sources = ownedOf("buyer_company").filter((o) => lic(o)).map((o) => ({
    orgId: o.id, name: o.name, nameAr: o.nameAr, nameEn: o.nameEn, orgNo: o.orgNo,
    canProvider: !providerLic.has(lic(o)), canMerchant: !merchantLic.has(lic(o)),
  }));
  return { limits, used, sources };
}

export type AccountKind = "buyer_company" | "provider_company" | "supplier";

/**
 * Refuse a new owned business past the person's limit, or a provider company / merchant not opened from one of
 * their own buyer companies (same licence). Returns that buyer company, whose details the new business copies.
 */
export async function assertMayOwn(tx: DbOrTx, a: Actor, kind: AccountKind, opts: { fromOrgId?: string | null; licenseNo?: string | null } = {}) {
  const limits = await limitsFor(a.user as never);
  const used = usageOf(a);
  if (kind === "buyer_company") {
    if (used.buyerCompanies >= limits.buyerCompanies) throw badRequest("You have reached the number of companies allowed for your account. Contact support for more");
    return null;
  }
  if (kind === "supplier" && used.merchants >= limits.merchants) throw badRequest("You have reached the number of merchant accounts allowed for your account. Contact support for more");
  if (kind === "provider_company" && a.memberships.some((m) => m.role === "owner" && m.org.type === "provider_company")) throw badRequest("You already have a service-provider account");
  // company first: the source is a buyer company this person owns, on the same licence
  const src = opts.fromOrgId ? a.memberships.find((m) => m.orgId === opts.fromOrgId && m.role === "owner" && m.org.type === "buyer_company")?.org : undefined;
  if (!src) throw badRequest("Create your company account first, then open the service-provider or merchant account from it");
  const row = (await tx.select().from(s.organizations).where(and(eq(s.organizations.id, src.id), eq(s.organizations.type, "buyer_company"))).limit(1))[0];
  if (!row || !normalizeRegNo(row.licenseNo)) throw badRequest("Add the trade licence to your company first");
  if (opts.licenseNo && normalizeRegNo(opts.licenseNo) !== normalizeRegNo(row.licenseNo)) throw badRequest("Use the same trade licence as your company");
  return row;
}

/** The business details a provider company or merchant takes from the buyer company it is opened from. */
export function businessFrom(src: typeof s.organizations.$inferSelect) {
  return {
    name: src.name,
    nameAr: src.nameAr ?? undefined,
    nameEn: src.nameEn ?? undefined,
    legalName: src.legalName ?? undefined,
    emirateCode: src.emirateCode ?? undefined,
    licenseNo: src.licenseNo ?? undefined,
    licenseAuthority: src.licenseAuthority ?? undefined,
    licenseExpiresAt: src.licenseExpiresAt ?? undefined,
    taxRegNo: src.taxRegNo ?? undefined,
  };
}
