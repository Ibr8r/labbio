/**
 * Company (organization) profile shared by buyer companies, provider companies and suppliers:
 * bilingual trade name, licence, TRN, responsible person, address, about text.
 * One place for validation, duplicate-establishment checks and locale-aware display names.
 */
import { and, eq, ne, sql } from "drizzle-orm";
import { dayToStored } from "../../shared/dateOnly";
import { z } from "zod";
import * as s from "../../drizzle/schema";
import { badRequest, db } from "./core";

const ARABIC = /[\u0600-\u06FF]/;
const LATIN = /[A-Za-z]/;

/** Optional on the API (older clients send only `name`); the sign-up and settings forms require both names. */
export const companyProfileFields = {
  nameAr: z.string().trim().min(2).max(200).refine((v) => ARABIC.test(v), "Arabic name must contain Arabic letters").optional(),
  nameEn: z.string().trim().min(2).max(200).refine((v) => LATIN.test(v) && !ARABIC.test(v), "English name must use Latin letters").optional(),
  aboutAr: z.string().trim().max(2000).optional(),
  aboutEn: z.string().trim().max(2000).optional(),
  licenseNo: z.string().trim().max(60).optional(),
  licenseAuthority: z.string().trim().max(120).optional(),
  licenseExpiresAt: z.coerce.date().transform((d) => dayToStored(d)).optional(),
  contactPersonName: z.string().trim().max(200).optional(),
  contactPersonTitle: z.string().trim().max(120).optional(),
  city: z.string().trim().max(120).optional(),
  addressLine: z.string().trim().max(400).optional(),
};
const profileShape = z.object(companyProfileFields);
export type CompanyProfileInput = z.infer<typeof profileShape> & { name?: string; taxRegNo?: string; website?: string };

const blankToNull = (v: string | undefined) => (v && v.trim() ? v.trim() : null);

/** Registration numbers compared without spaces, dashes, slashes or dots, case-insensitively. */
export function normalizeRegNo(v: string | null | undefined): string | null {
  const n = (v ?? "").toUpperCase().replace(/[\s\-/.]/g, "");
  return n.length >= 3 ? n : null;
}

/**
 * Columns to write for a profile. `name` (the legacy single name every older screen reads) follows the
 * Arabic name, then the English one, then the name given; it is never emptied.
 */
export function companyProfileValues(input: CompanyProfileInput, opts: { isCreate: boolean }) {
  if (input.licenseExpiresAt && opts.isCreate && input.licenseExpiresAt.getTime() < Date.now()) throw badRequest("The trade licence has expired: renew it before registering");
  if (input.website && !/^https?:\/\/[^\s]+\.[^\s]+$/i.test(input.website.trim())) throw badRequest("Website must start with http:// or https://");
  const name = blankToNull(input.nameAr) ?? blankToNull(input.nameEn) ?? blankToNull(input.name);
  if (!name) throw badRequest("Company name is required");
  return {
    name,
    nameAr: blankToNull(input.nameAr),
    nameEn: blankToNull(input.nameEn),
    aboutAr: blankToNull(input.aboutAr),
    aboutEn: blankToNull(input.aboutEn),
    licenseNo: blankToNull(input.licenseNo),
    licenseAuthority: blankToNull(input.licenseAuthority),
    licenseExpiresAt: input.licenseExpiresAt ?? null,
    contactPersonName: blankToNull(input.contactPersonName),
    contactPersonTitle: blankToNull(input.contactPersonTitle),
    city: blankToNull(input.city),
    addressLine: blankToNull(input.addressLine),
  };
}

/**
 * Prevents the same establishment from being registered twice for the same activity: another organization
 * of the same type with the same trade licence number or TRN is refused (the owner can invite you instead).
 * The same company may still hold a different activity (e.g. a buyer company and a supplier).
 */
export async function assertNoDuplicateOrg(
  d: Pick<ReturnType<typeof db>, "select">,
  input: { type: "buyer_company" | "provider_company" | "supplier"; licenseNo?: string | null; taxRegNo?: string | null; excludeOrgId?: string },
) {
  const checks: Array<{ col: "licenseNo" | "taxRegNo"; value: string; msg: string }> = [];
  const lic = normalizeRegNo(input.licenseNo);
  const trn = normalizeRegNo(input.taxRegNo);
  if (lic) checks.push({ col: "licenseNo", value: lic, msg: "A company with this trade licence number is already registered for this activity. Ask its owner to invite you." });
  if (trn) checks.push({ col: "taxRegNo", value: trn, msg: "A company with this tax registration number (TRN) is already registered for this activity. Ask its owner to invite you." });
  for (const c of checks) {
    const col = s.organizations[c.col];
    const conds = [eq(s.organizations.type, input.type), sql`UPPER(REPLACE(REPLACE(REPLACE(REPLACE(${col}, ' ', ''), '-', ''), '/', ''), '.', '')) = ${c.value}`];
    if (input.excludeOrgId) conds.push(ne(s.organizations.id, input.excludeOrgId));
    const hit = await d.select({ id: s.organizations.id }).from(s.organizations).where(and(...conds)).limit(1);
    if (hit.length) throw badRequest(c.msg);
  }
}

/** Display name for a UI language, falling back to the other language and then the legacy name. */
export function orgDisplayName(o: { name: string; nameAr?: string | null; nameEn?: string | null }, locale: "ar" | "en"): string {
  return (locale === "ar" ? o.nameAr || o.nameEn : o.nameEn || o.nameAr) || o.name;
}

/**
 * What every new business account (buyer company, provider company, merchant) must give when it is created:
 * the trade name in Arabic and English, the emirate, and the trade licence (number, issuing authority, expiry).
 * The sign-up forms ask for the same fields; this keeps an API call from skipping them.
 */
export function assertNewBusinessRequirements(input: { nameAr?: string; nameEn?: string; emirateCode?: string | null; licenseNo?: string; licenseAuthority?: string; licenseExpiresAt?: Date }) {
  if (!input.nameAr?.trim() || !input.nameEn?.trim()) throw badRequest("Enter the business name in Arabic and in English");
  if (!input.emirateCode) throw badRequest("Choose the emirate of the business");
  if (!normalizeRegNo(input.licenseNo)) throw badRequest("Enter the trade licence number");
  if (!input.licenseAuthority?.trim()) throw badRequest("Enter the trade licence issuing authority");
  if (!input.licenseExpiresAt) throw badRequest("Enter the trade licence expiry date");
}
