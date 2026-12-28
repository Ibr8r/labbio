import { SITE_KINDS, siteDetailsInput } from "./sites";
import { TRPCError } from "@trpc/server";
import { decidesAs } from "./approvalDelegation";
import { demoMailboxOn, emailSendingConfigured, sendTransactionalEmail } from "./email/send";
import { ENV } from "../_core/env";
import { assertRecentlyConfirmed } from "./auth/reauth";
import { nextAccountNo } from "../domain/docnum";
import { canonicalIds } from "./catalogLinks";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import * as s from "../../drizzle/schema";
import { parseAccount, partyFilter } from "./accountScope";
import { responseStatsFor } from "./responseTime";
import { router } from "../_core/trpc";
import { actorProcedure, audit, actorLabel, badRequest, db, forbidden, getSettings, merchantSlot, newId, notFound, notify, orgMembership, rateLimit, requireOrgCap } from "./core";
import { newToken, tokenHash } from "../domain/ids";
import type { OrgRole } from "../domain/constants";
import { DEFAULT_UNVERIFIED_ORG_OPEN_REQUESTS, OPEN_REQUEST_STATUSES, approvalActions, invalidateMatchCache } from "./requests";
import { setupChecklistProcedure } from "./setupChecklist";
import { accountAllowance, assertMayOwn, businessFrom } from "./accountLimits";
import { assertNewBusinessRequirements, assertNoDuplicateOrg, companyProfileFields, companyProfileValues, normalizeRegNo } from "./companyProfile";
import { providerDocsWhere, recentReviewHours, syncDerivedVerification, verificationSourceOf } from "./verification";
import { VERIF_LATE_HOURS, typicalReviewHours } from "../../shared/verificationWait";
import { LOSS_INSIGHT_DAYS, tallyLossReasons } from "../../shared/lossReasons";
import { storageHas } from "../storage";

const localeInput = z.enum(["ar", "en"]);
const emirate = z.string().max(8);

export const meRouter = router({
  /** How long a verification review usually takes: from real reviews of the last 30 days, else the target only. */
  verificationWait: actorProcedure.query(async () => {
    const samples = await recentReviewHours(db());
    return { targetHours: VERIF_LATE_HOURS, typicalHours: typicalReviewHours(samples), samples: samples.length };
  }),
  bootstrap: actorProcedure.query(async ({ ctx }) => {
    const a = ctx.actor;
    const d = db();
    const members = await Promise.all(a.memberships.map(async (m) => ({
      orgId: m.orgId,
      orgNo: m.org.orgNo ?? null,
      role: m.role,
      name: m.org.name,
      nameAr: m.org.nameAr,
      nameEn: m.org.nameEn,
      legalName: m.org.legalName,
      type: m.org.type,
      status: m.org.status,
      pausedAt: m.org.pausedAt,
      verificationStatus: m.org.verificationStatus,
      hasLogo: await storageHas(m.org.logoKey),
      countryCode: m.org.countryCode,
      emirateCode: m.org.emirateCode,
    })));
    const pendingInvites = await d.select({ id: s.organizationMembers.id, orgId: s.organizationMembers.orgId, orgRole: s.organizationMembers.orgRole }).from(s.organizationMembers).where(and(eq(s.organizationMembers.userId, a.user.id), eq(s.organizationMembers.status, "invited")));
    return {
      user: { id: a.user.id, accountNo: a.user.accountNo ?? null, name: a.user.name, email: a.user.email, phone: a.user.phone ?? null, role: a.user.role, status: a.user.status, hasAvatar: await storageHas(a.user.avatarKey) },
      roles: a.roles,
      staff: a.staff,
      platformAdmin: a.platformAdmin,
      buyerProfile: a.buyerProfile,
      /** The service-provider account (independent or provider company). A merchant's own profile is in merchantProfiles. */
      provider: a.serviceProvider,
      /** How many accounts the person may own and owns, and the buyer companies that can open a provider company / merchant. */
      allowance: await accountAllowance(a),
      merchantProfiles: a.providers.filter((p) => p.slot.startsWith("merchant:")).map((p) => ({ orgId: p.slot.slice(9), id: p.id, providerNo: p.providerNo, status: p.status, verificationStatus: p.verificationStatus })),
      memberships: members,
      pendingInvites,
      /** Terms / privacy versions still to accept: the app asks before going on. */
      pendingTerms: a.user.id > 0 ? await (await import("./legal")).pendingTerms(d, a.user.id) : [],
      settings: a.settings ?? { locale: "ar", theme: "light", activeWorkspace: "buyer", seenTours: null },
      capabilities: {
        canBuy: true,
        canProvide: Boolean(a.serviceProvider && a.serviceProvider.status === "active"),
        canCompany: a.memberships.some((m) => m.org.type === "buyer_company"),
        canSupply: a.memberships.some((m) => m.org.type === "supplier"),
        staff: a.staff,
      },
    };
  }),

  saveSettings: actorProcedure
    .input(z.object({ locale: localeInput.optional(), theme: z.enum(["light", "dark"]).optional(), activeWorkspace: z.enum(["buyer", "provider", "company", "supplier", "admin"]).optional(), notifPrefs: z.record(z.string(), z.boolean()).optional(), quietHours: z.object({ from: z.string().max(5), to: z.string().max(5), enabled: z.boolean() }).optional() }))
    .mutation(async ({ ctx, input }) => {
      const d = db();
      const userId = ctx.actor.user.id;
      const existing = await d.select().from(s.userSettings).where(eq(s.userSettings.userId, userId));
      if (existing[0]) {
        await d.update(s.userSettings).set({ ...(input.locale ? { locale: input.locale } : {}), ...(input.theme ? { theme: input.theme } : {}), ...(input.activeWorkspace ? { activeWorkspace: input.activeWorkspace } : {}), ...(input.notifPrefs ? { notifPrefs: input.notifPrefs } : {}), ...(input.quietHours ? { quietHours: input.quietHours } : {}) }).where(eq(s.userSettings.userId, userId));
      } else {
        await d.insert(s.userSettings).values({ userId, locale: input.locale ?? "ar", theme: input.theme ?? "light", activeWorkspace: input.activeWorkspace ?? "buyer", notifPrefs: input.notifPrefs ?? null, quietHours: input.quietHours ?? null });
      }
      return { ok: true };
    }),

  /** "Complete your account": what a provider, company or merchant workspace still needs. */
  setupChecklist: setupChecklistProcedure,

  /** The first-visit tour of an account type was finished or closed: remembered on the account (every device). */
  markTourSeen: actorProcedure.input(z.object({ workspace: z.enum(["buyer", "provider", "company", "supplier", "admin"]) })).mutation(async ({ ctx, input }) => {
    const d = db();
    const userId = ctx.actor.user.id;
    const ex = (await d.select().from(s.userSettings).where(eq(s.userSettings.userId, userId)))[0];
    const seen = Array.from(new Set([...((ex?.seenTours as string[] | null) ?? []), input.workspace]));
    if (ex) await d.update(s.userSettings).set({ seenTours: seen }).where(eq(s.userSettings.userId, userId));
    else await d.insert(s.userSettings).values({ userId, seenTours: seen });
    return { ok: true, seenTours: seen };
  }),

  /** Workspace switch: only allowed to a workspace the actor actually has. */
  switchWorkspace: actorProcedure.input(z.object({ workspace: z.enum(["buyer", "provider", "company", "supplier", "admin"]) })).mutation(async ({ ctx, input }) => {
    const a = ctx.actor;
    if (input.workspace === "provider" && !a.serviceProvider) throw forbidden("No provider profile");
    if (input.workspace === "company" && !a.memberships.some((m) => m.org.type === "buyer_company")) throw forbidden("No company membership");
    if (input.workspace === "supplier" && !a.memberships.some((m) => m.org.type === "supplier")) throw forbidden("Supplier organization membership required");
    if (input.workspace === "admin" && !a.staff) throw forbidden("Staff only");
    await meSettingsUpsert(a.user.id, { activeWorkspace: input.workspace });
    return { ok: true };
  }),
});

async function meSettingsUpsert(userId: number, set: { activeWorkspace: string; locale?: string }) {
  const d = db();
  const ex = await d.select().from(s.userSettings).where(eq(s.userSettings.userId, userId));
  if (ex[0]) await d.update(s.userSettings).set({ activeWorkspace: set.activeWorkspace }).where(eq(s.userSettings.userId, userId));
  else await d.insert(s.userSettings).values({ userId, activeWorkspace: set.activeWorkspace, locale: (set.locale as "ar" | "en") ?? "ar" });
}

export const buyerRouter = router({
  completeOnboarding: actorProcedure
    .input(z.object({ fullName: z.string().trim().min(2).max(200), phone: z.string().trim().max(40).optional(), emirateCode: emirate.optional(), area: z.string().max(120).optional() }))
    .mutation(async ({ ctx, input }) => {
      const d = db();
      const userId = ctx.actor.user.id;
      const ex = await d.select().from(s.buyerProfiles).where(eq(s.buyerProfiles.userId, userId));
      const vals = { fullName: input.fullName, phone: input.phone ?? null, defaultEmirate: input.emirateCode ?? null, defaultArea: input.area ?? null };
      if (ex[0]) await d.update(s.buyerProfiles).set({ ...vals, onboardedAt: ex[0].onboardedAt ?? new Date() }).where(eq(s.buyerProfiles.userId, userId));
      else await d.insert(s.buyerProfiles).values({ userId, ...vals, onboardedAt: new Date() });
      await ensureRole(userId, "buyer_individual", null);
      return { ok: true };
    }),
});

async function ensureRole(userId: number, role: "buyer_individual" | "company_employee" | "provider_individual" | "provider_company" | "supplier", orgId: string | null) {
  const d = db();
  const ex = await d.select().from(s.userRoles).where(and(eq(s.userRoles.userId, userId), eq(s.userRoles.role, role), orgId ? eq(s.userRoles.orgId, orgId) : sql`${s.userRoles.orgId} IS NULL`));
  if (!ex.length) await d.insert(s.userRoles).values({ id: newId(), userId, role, orgId, status: "active" });
}

const providerProfileInput = z.object({
  displayName: z.string().trim().min(2).max(200),
  legalName: z.string().trim().max(300).optional(),
  businessType: z.enum(["independent", "company", "supplier"]),
  licenseNo: z.string().max(60).optional(),
  licenseAuthority: z.string().max(120).optional(),
  experienceYears: z.number().int().min(0).max(80).default(0),
  bio: z.string().max(3000).optional(),
  headline: z.string().max(300).optional(),
  capacityNote: z.string().max(300).optional(),
  businessHours: z.string().max(500).optional(),
  categoryIds: z.array(z.string().max(26)).max(60).default([]),
  emirateCodes: z.array(z.string().max(8)).max(10).default([]),
  orgId: z.string().max(26).optional(),
  /** Open the provider company from this buyer company of the person (company first, same licence), in the same step. */
  fromOrgId: z.string().max(26).optional(),
});

const specialtiesInput = z.object({
  items: z.array(z.object({
    categoryId: z.string().max(26),
    isPrimary: z.boolean().default(false),
    offerTypes: z.array(z.enum(["service", "sale", "rental", "transport", "installation"])).max(5).default([]),
    saleMode: z.enum(["retail", "wholesale", "both"]).nullable().optional(),
    minOrderValue: z.number().min(0).max(1e12).nullable().optional(),
    capacityQty: z.number().positive().max(1e12).nullable().optional(),
    capacityUnit: z.string().max(40).nullable().optional(),
    keywords: z.array(z.string().max(60)).max(30).default([]),
  })).min(1).max(60),
  emirateCodes: z.array(emirate).min(1).max(10).optional(),
});

/** The provider profile's editor: the person (independent) or the owner/manager of its company. */
function canEditProvider(a: Parameters<typeof orgMembership>[0]): boolean {
  const p = a.provider;
  if (!p) return false;
  if (!p.orgId) return p.userId === a.user.id;
  const m = orgMembership(a, p.orgId);
  return !!m && ["owner", "manager"].includes(m.role);
}

/** Make a profile's specialty rows exactly `ids`, keeping existing rows (and their attributes) untouched. */
async function syncSpecialtyIds(d: Pick<ReturnType<typeof db>, "select" | "delete" | "insert">, profileId: string, ids: string[]) {
  ids = await canonicalIds(d as never, ids); // a service listed twice (catalog link) is one specialty
  const have = await d.select({ id: s.providerCategories.id, categoryId: s.providerCategories.categoryId }).from(s.providerCategories).where(eq(s.providerCategories.providerProfileId, profileId));
  const keep = new Set(ids);
  const drop = have.filter((h) => !keep.has(h.categoryId)).map((h) => h.id);
  if (drop.length) await d.delete(s.providerCategories).where(inArray(s.providerCategories.id, drop));
  const present = new Set(have.map((h) => h.categoryId));
  for (const cid of ids) if (!present.has(cid)) await d.insert(s.providerCategories).values({ id: newId(), providerProfileId: profileId, categoryId: cid });
}

export const providerRouter = router({
  /** Create or update the provider profile (onboarding). */
  saveProfile: actorProcedure.input(providerProfileInput).mutation(async ({ ctx, input }) => {
    const a = ctx.actor;
    const d = db();
    rateLimit(`prov-save:${a.user.id}`, 30, 60_000);
    let linkedOrg: (typeof a.memberships)[number]["org"] | null = null;
    // a company provider without a provider company yet: create it here, from the same form (one step, not two)
    if (input.businessType === "company" && !input.orgId && input.fromOrgId && !a.serviceProvider?.orgId) {
      const src = (await assertMayOwn(d, a, "provider_company", { fromOrgId: input.fromOrgId }))!;
      const biz = businessFrom(src);
      assertNewBusinessRequirements(biz);
      rateLimit(`org-create:${a.user.id}`, 5, 3600_000);
      const profile = companyProfileValues(biz as never, { isCreate: true });
      const orgId = newId();
      await d.transaction(async (tx) => {
        await assertNoDuplicateOrg(tx, { type: "provider_company", licenseNo: biz.licenseNo, taxRegNo: biz.taxRegNo });
        await tx.insert(s.organizations).values({ id: orgId, orgNo: await nextAccountNo(tx), ...profile, type: "provider_company", sourceOrgId: src.id, countryCode: "AE", emirateCode: biz.emirateCode ?? null, legalName: biz.legalName ?? null, taxRegNo: biz.taxRegNo ?? null, createdByUserId: a.user.id } as never);
        await tx.insert(s.organizationMembers).values({ id: newId(), orgId, userId: a.user.id, orgRole: "owner", status: "active", acceptedAt: new Date(), invitedByUserId: a.user.id });
        await tx.insert(s.userRoles).values({ id: newId(), userId: a.user.id, role: "company_employee", orgId, status: "active" });
        await audit(tx, { actorUserId: a.user.id, actorRole: actorLabel(a), action: "org.create", entityType: "organization", entityId: orgId, after: { name: profile.name, nameEn: profile.nameEn, type: "provider_company", from: "provider.saveProfile" } });
      });
      linkedOrg = (await d.select().from(s.organizations).where(eq(s.organizations.id, orgId)))[0];
      input = { ...input, orgId };
    }
    if (input.businessType !== "independent" && !input.orgId) throw badRequest("A provider company/supplier must be linked to a company workspace (create the company first)");
    if (input.orgId && !linkedOrg) {
      const m = orgMembership(a, input.orgId);
      if (!m || !["owner", "manager"].includes(m.role)) throw forbidden("Only the company owner or manager can edit the provider profile");
      if (m.org.type === "buyer_company") throw badRequest("Not a provider organization");
      // a merchant's profile is its own; the service-provider account belongs to a provider company (or is independent)
      const merchantOrg = m.org.type === "supplier";
      if (input.businessType === "supplier" && !merchantOrg) throw badRequest("Not a merchant");
      if (input.businessType !== "supplier" && merchantOrg) throw badRequest("A merchant has its own competition profile in its merchant account; choose a provider company");
      linkedOrg = m.org;
    }
    // which profile this is: the merchant's own, or the person's service-provider profile (a person may hold both)
    const slot = input.businessType === "supplier" ? merchantSlot(input.orgId!) : "service";
    const current = a.providers.find((p) => p.slot === slot) ?? null;
    if (!current) {
      // a new provider says what it does and where, and shows its licence: the company's licence for a company,
      // the person's trade licence or freelance permit for an independent
      if (!input.categoryIds.length) throw badRequest("Choose at least one specialty");
      if (!input.emirateCodes.length) throw badRequest("Choose at least one service area");
      if (input.businessType === "independent" && (!normalizeRegNo(input.licenseNo) || !input.licenseAuthority?.trim())) throw badRequest("Enter your trade licence or freelance permit number and its issuing authority");
    }
    // an independent's licence or freelance permit belongs to one person: another person cannot register with it
    const lic = input.businessType === "independent" ? normalizeRegNo(input.licenseNo) : "";
    if (lic) {
      const taken = (await d.select({ id: s.providerProfiles.id }).from(s.providerProfiles).where(and(eq(s.providerProfiles.businessType, "independent"), sql`${s.providerProfiles.userId} <> ${a.user.id}`, sql`UPPER(REPLACE(REPLACE(REPLACE(REPLACE(${s.providerProfiles.licenseNo}, ' ', ''), '-', ''), '/', ''), '.', '')) = ${lic}`)).limit(1))[0];
      if (taken) throw badRequest("This licence or freelance permit number is already registered by another provider");
    }
    // a company provider carries its company's legal name and licence unless it gives its own
    if (linkedOrg) input = { ...input, legalName: input.legalName || linkedOrg.legalName || linkedOrg.nameEn || linkedOrg.name, licenseNo: input.licenseNo || linkedOrg.licenseNo || undefined, licenseAuthority: input.licenseAuthority || linkedOrg.licenseAuthority || undefined };
    // categories must exist and be level 3 services (or level 2 for broad specialization)
    if (input.categoryIds.length) {
      const rows = await d.select({ id: s.categories.id, level: s.categories.level }).from(s.categories).where(sql`${s.categories.id} IN (${sql.join(input.categoryIds.map((i) => sql`${i}`), sql`, `)})`);
      if (rows.length !== new Set(input.categoryIds).size) throw badRequest("Unknown category");
    }
    const vals = {
      displayName: input.displayName,
      legalName: input.legalName ?? null,
      businessType: input.businessType,
      licenseNo: input.licenseNo ?? null,
      licenseAuthority: input.licenseAuthority ?? null,
      experienceYears: input.experienceYears,
      bio: input.bio ?? null,
      headline: input.headline ?? null,
      capacityNote: input.capacityNote ?? null,
      businessHours: input.businessHours ?? null,
      orgId: input.orgId ?? null,
    };
    let profile = current;
    if (!profile) {
      const id = newId();
      await d.transaction(async (tx) => { await tx.insert(s.providerProfiles).values({ id, providerNo: await nextAccountNo(tx), userId: a.user.id, slot, ...vals, onboardedAt: new Date() }); });
      profile = (await d.select().from(s.providerProfiles).where(eq(s.providerProfiles.id, id)))[0];
      await ensureRole(a.user.id, input.businessType === "independent" ? "provider_individual" : input.businessType === "supplier" ? "supplier" : "provider_company", input.orgId ?? null);
    } else {
      await d.update(s.providerProfiles).set(vals).where(eq(s.providerProfiles.id, profile.id));
      await ensureRole(a.user.id, input.businessType === "independent" ? "provider_individual" : input.businessType === "supplier" ? "supplier" : "provider_company", input.orgId ?? null);
      // (an account opened from a company is verified through that company, whose name and licence it carries)
      if (profile.verificationStatus === "verified" && !linkedOrg?.sourceOrgId && (vals.displayName !== profile.displayName || vals.legalName !== profile.legalName || vals.licenseNo !== profile.licenseNo)) {
        // legal identity change invalidates verification until re-reviewed
        await d.update(s.providerProfiles).set({ verificationStatus: "needs_information", verificationNote: "Legal details changed — re-verification required" }).where(eq(s.providerProfiles.id, profile.id));
      }
    }
    // keep attributes of specialties that stay (primary, offer types, keywords…): remove only dropped ones, add new ones
    await syncSpecialtyIds(d, profile.id, [...new Set(input.categoryIds)]);
    await d.delete(s.serviceAreas).where(eq(s.serviceAreas.providerProfileId, profile.id));
    for (const code of [...new Set(input.emirateCodes)]) await d.insert(s.serviceAreas).values({ id: newId(), providerProfileId: profile.id, emirateCode: code });
    // verification once: a profile of an account opened from a company takes that company's verification
    if (linkedOrg?.sourceOrgId) await syncDerivedVerification(d, linkedOrg.sourceOrgId);
    invalidateMatchCache();
    await audit(d, { actorUserId: a.user.id, actorRole: actorLabel(a), action: "provider.saveProfile", entityType: "provider_profile", entityId: profile.id, after: { businessType: input.businessType, categories: input.categoryIds.length, areas: input.emirateCodes } });
    return { ok: true, id: profile.id, verificationStatus: (await d.select({ v: s.providerProfiles.verificationStatus }).from(s.providerProfiles).where(eq(s.providerProfiles.id, profile.id)))[0]?.v };
  }),

  /** Specialties with their attributes (primary/additional, offer types, sales channel, minimum order, capacity, keywords). */
  specialties: actorProcedure.query(async ({ ctx }) => {
    const a = ctx.actor;
    if (!a.provider) return { items: [], emirateCodes: [], canEdit: false };
    const d = db();
    const [rows, areas] = await Promise.all([
      d.select({ categoryId: s.providerCategories.categoryId, isPrimary: s.providerCategories.isPrimary, offerTypes: s.providerCategories.offerTypes, saleMode: s.providerCategories.saleMode, minOrderValue: s.providerCategories.minOrderValue, capacityQty: s.providerCategories.capacityQty, capacityUnit: s.providerCategories.capacityUnit, keywords: s.providerCategories.keywords, nameAr: s.categories.nameAr, nameEn: s.categories.nameEn, path: s.categories.path, level: s.categories.level })
        .from(s.providerCategories).leftJoin(s.categories, eq(s.categories.id, s.providerCategories.categoryId))
        .where(eq(s.providerCategories.providerProfileId, a.provider.id)).orderBy(asc(s.categories.path)),
      d.select({ emirateCode: s.serviceAreas.emirateCode }).from(s.serviceAreas).where(eq(s.serviceAreas.providerProfileId, a.provider.id)),
    ]);
    return {
      items: rows.map((r) => ({ ...r, offerTypes: Array.isArray(r.offerTypes) ? (r.offerTypes as string[]) : null, keywords: Array.isArray(r.keywords) ? (r.keywords as string[]) : [] })),
      emirateCodes: areas.map((x) => x.emirateCode),
      canEdit: canEditProvider(a),
    };
  }),

  saveSpecialties: actorProcedure.input(specialtiesInput).mutation(async ({ ctx, input }) => {
    const a = ctx.actor;
    if (!a.provider) throw forbidden("No provider profile");
    if (!canEditProvider(a)) throw forbidden("Only the company owner or manager can edit specialties");
    rateLimit(`prov-spec:${a.user.id}`, 30, 60_000);
    const d = db();
    const canon = new Map((await d.select({ id: s.categories.id, canonicalId: s.categories.canonicalId }).from(s.categories).where(inArray(s.categories.id, input.items.map((i) => i.categoryId)))).map((r) => [r.id, r.canonicalId ?? r.id]));
    input = { ...input, items: input.items.map((i) => ({ ...i, categoryId: canon.get(i.categoryId) ?? i.categoryId })) };
    const ids = [...new Set(input.items.map((i) => i.categoryId))];
    if (ids.length !== input.items.length) throw badRequest("Duplicate specialty");
    if (input.items.filter((i) => i.isPrimary).length > 3) throw badRequest("At most 3 main activities");
    const known = await d.select({ id: s.categories.id, isActive: s.categories.isActive }).from(s.categories).where(inArray(s.categories.id, ids));
    if (known.length !== ids.length) throw badRequest("Unknown category");
    const profileId = a.provider.id;
    await d.transaction(async (tx) => {
      await syncSpecialtyIds(tx, profileId, ids);
      for (const it of input.items) {
        const kw = [...new Set(it.keywords.map((k) => k.trim()).filter(Boolean))].slice(0, 20);
        await tx.update(s.providerCategories).set({
          isPrimary: it.isPrimary,
          offerTypes: it.offerTypes.length ? [...new Set(it.offerTypes)] : null,
          saleMode: it.offerTypes.includes("sale") ? it.saleMode ?? null : null,
          minOrderValue: it.minOrderValue != null ? String(it.minOrderValue) : null,
          capacityQty: it.capacityQty != null ? String(it.capacityQty) : null,
          capacityUnit: it.capacityQty != null ? it.capacityUnit?.trim() || null : null,
          keywords: kw.length ? kw : null,
        }).where(and(eq(s.providerCategories.providerProfileId, profileId), eq(s.providerCategories.categoryId, it.categoryId)));
      }
      if (input.emirateCodes) {
        await tx.delete(s.serviceAreas).where(eq(s.serviceAreas.providerProfileId, profileId));
        for (const code of [...new Set(input.emirateCodes)]) await tx.insert(s.serviceAreas).values({ id: newId(), providerProfileId: profileId, emirateCode: code });
      }
    });
    invalidateMatchCache();
    await audit(d, { actorUserId: a.user.id, actorRole: actorLabel(a), action: "provider.saveSpecialties", entityType: "provider_profile", entityId: profileId, after: { specialties: ids.length, primary: input.items.filter((i) => i.isPrimary).length, areas: input.emirateCodes ?? null } });
    return { ok: true, count: ids.length };
  }),

  profile: actorProcedure.query(async ({ ctx }) => {
    const a = ctx.actor;
    if (!a.provider) return null;
    const d = db();
    const cats = await d.select().from(s.providerCategories).where(eq(s.providerCategories.providerProfileId, a.provider.id));
    const areas = await d.select().from(s.serviceAreas).where(eq(s.serviceAreas.providerProfileId, a.provider.id));
    return { ...a.provider, categoryIds: cats.map((c) => c.categoryId), emirateCodes: areas.map((x) => x.emirateCode) };
  }),

  /** Turn the opt-in public page on or off. Off by default; turning it on publishes the business name. */
  setPublicProfile: actorProcedure.input(z.object({ on: z.boolean() })).mutation(async ({ ctx, input }) => {
    const a = ctx.actor;
    if (!a.provider) throw forbidden("No provider profile");
    const d = db();
    await d.update(s.providerProfiles).set({ publicProfile: input.on, publicProfileAt: input.on ? new Date() : a.provider.publicProfileAt }).where(eq(s.providerProfiles.id, a.provider.id));
    await audit(d, { actorUserId: a.user.id, actorRole: actorLabel(a), action: input.on ? "provider.publicProfile.on" : "provider.publicProfile.off", entityType: "provider_profile", entityId: a.provider.id });
    const live = input.on && a.provider.status === "active" && a.provider.verificationStatus === "verified";
    return { on: input.on, live };
  }),

  /**
   * «Busy»: no new matched opportunities until the date (at most 90 days), for the profile of the account in use
   * (the service profile, or a merchant's). Offers, projects and direct invitations carry on. null ends it now.
   */
  setBusy: actorProcedure.input(z.object({ until: z.string().datetime().nullable() })).mutation(async ({ ctx, input }) => {
    const a = ctx.actor;
    if (!a.provider) throw forbidden("No provider profile");
    const until = input.until ? new Date(input.until) : null;
    if (until && (until.getTime() <= Date.now() || until.getTime() > Date.now() + 90 * 86_400_000)) throw badRequest("Choose a date within the next 90 days");
    const d = db();
    await d.update(s.providerProfiles).set({ busyUntil: until }).where(eq(s.providerProfiles.id, a.provider.id));
    invalidateMatchCache();
    await audit(d, { actorUserId: a.user.id, actorRole: actorLabel(a), action: until ? "provider.busy.on" : "provider.busy.off", entityType: "provider_profile", entityId: a.provider.id, after: { busyUntil: until } });
    return { busyUntil: until };
  }),

  /**
   * Working days, hours and days off (UAE time). Days off mute new matched opportunities like «busy»; urgent
   * requests reach only providers working at that moment. Buyers see the hours and a current day off on offers.
   * null clears the schedule (treated as available).
   */
  setWorkSchedule: actorProcedure.input(z.object({ schedule: z.object({
    week: z.array(z.object({ day: z.number().int().min(0).max(6), open: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/), close: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/) })).max(7),
    off: z.array(z.object({ from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), note: z.string().trim().max(80).optional() })).max(30),
  }).nullable() })).mutation(async ({ ctx, input }) => {
    const a = ctx.actor;
    if (!a.provider) throw forbidden("No provider profile");
    const sc = input.schedule;
    if (sc) {
      if (new Set(sc.week.map((w) => w.day)).size !== sc.week.length) throw badRequest("Each day can appear only once");
      if (sc.off.some((o) => o.from > o.to)) throw badRequest("A day off must end on or after its start");
      const today = new Date(Date.now() + 4 * 3600_000).toISOString().slice(0, 10);
      const limit = new Date(Date.now() + 366 * 86_400_000).toISOString().slice(0, 10);
      if (sc.off.some((o) => o.to < today || o.from > limit)) throw badRequest("Days off must be between today and one year ahead");
    }
    const value = sc && (sc.week.length || sc.off.length) ? { week: [...sc.week].sort((x, y) => x.day - y.day), off: [...sc.off].sort((x, y) => x.from.localeCompare(y.from)) } : null;
    const d = db();
    await d.update(s.providerProfiles).set({ workSchedule: value }).where(eq(s.providerProfiles.id, a.provider.id));
    invalidateMatchCache();
    await audit(d, { actorUserId: a.user.id, actorRole: actorLabel(a), action: "provider.schedule.set", entityType: "provider_profile", entityId: a.provider.id, after: { workSchedule: value } });
    return { workSchedule: value };
  }),

  /** Urgent requests: hear at once of urgent requests in my emirates (on by default). Service profiles only. */
  setEmergencyAlerts: actorProcedure.input(z.object({ on: z.boolean() })).mutation(async ({ ctx, input }) => {
    const a = ctx.actor;
    if (!a.serviceProvider) throw forbidden("No provider profile");
    const d = db();
    await d.update(s.providerProfiles).set({ emergencyAlerts: input.on }).where(eq(s.providerProfiles.id, a.serviceProvider.id));
    invalidateMatchCache();
    await audit(d, { actorUserId: a.user.id, actorRole: actorLabel(a), action: input.on ? "provider.emergency.on" : "provider.emergency.off", entityType: "provider_profile", entityId: a.serviceProvider.id });
    return { on: input.on };
  }),

  docs: actorProcedure.query(async ({ ctx }) => {
    const a = ctx.actor;
    if (!a.provider) return [];
    const rows = await db().select({ id: s.verificationDocuments.id, type: s.verificationDocuments.type, displayName: s.verificationDocuments.displayName, mime: s.verificationDocuments.mime, status: s.verificationDocuments.status, reviewNote: s.verificationDocuments.reviewNote, expiresAt: s.verificationDocuments.expiresAt, createdAt: s.verificationDocuments.createdAt, mine: sql<number>`${s.verificationDocuments.ownerUserId} = ${a.user.id}` }).from(s.verificationDocuments).where(providerDocsWhere(a.provider.id, a.provider.orgId)).orderBy(asc(s.verificationDocuments.createdAt));
    return rows;
  }),

  /** Public (masked) provider stats used in buyer comparisons: rating, reviews, verification, completed jobs. */
  publicStats: actorProcedure.query(async ({ ctx }) => {
    const a = ctx.actor;
    if (!a.provider) return null;
    const p = a.provider;
    return { verificationStatus: p.verificationStatus, rating: p.reviewCount ? Math.round((p.ratingSum / p.reviewCount) * 10) / 10 : null, reviewCount: p.reviewCount, completedCount: p.completedCount, experienceYears: p.experienceYears, verificationExpiresAt: p.verificationExpiresAt };
  }),

  dashboard: actorProcedure.query(async ({ ctx }) => {
    const a = ctx.actor;
    if (!a.provider) throw forbidden("No provider profile");
    const d = db();
    const pid = a.provider.id;
    const one = async (q: ReturnType<typeof sql>) => Number(((await d.execute(q)) as unknown as [Array<{ c: number }>])[0]?.[0]?.c ?? 0);
    const provScope = partyFilter(a, parseAccount(a, "provider")!, s.projects);
    const [openOpportunities, activeQuotes, won, lost, projectsActive, completed] = await Promise.all([
      one(sql`SELECT COUNT(DISTINCT r.id) as c FROM service_requests r WHERE r.status='published' AND r.quotesDeadline > NOW()`),
      one(sql`SELECT COUNT(*) as c FROM quotations WHERE providerUserId=${a.user.id} AND status IN ('submitted','revised','shortlisted')`),
      one(sql`SELECT COUNT(*) as c FROM quotations WHERE providerUserId=${a.user.id} AND status='accepted'`),
      one(sql`SELECT COUNT(*) as c FROM quotations WHERE providerUserId=${a.user.id} AND status IN ('rejected','expired')`),
      // the same projects as the provider account's «المشاريع» list (partyFilter), so the card and the list agree:
      // «جارية» = its tabs sign + start + progress + acceptance, «مكتملة» = complete + closed
      one(sql`SELECT COUNT(*) as c FROM projects WHERE ${provScope} AND status IN ('scheduled','in_progress','awaiting_acceptance','awaiting_confirmation')`),
      one(sql`SELECT COUNT(*) as c FROM projects WHERE ${provScope} AND status='completed'`),
    ]);
    const decided = won + lost;
    const p = a.provider;
    const speed = (await responseStatsFor(d, [{ userId: a.user.id, responseMinutesSum: p.responseMinutesSum, responseCount: p.responseCount }])).get(a.user.id);
    const since = new Date(Date.now() - LOSS_INSIGHT_DAYS * 86_400_000);
    const lostRows = await d.select({ r: s.quotations.lossReasons, id: s.quotations.id, requestId: s.quotations.requestId }).from(s.quotations).where(and(eq(s.quotations.providerUserId, a.user.id), eq(s.quotations.status, "rejected"), sql`${s.quotations.decidedAt} >= ${since}`, sql`${s.quotations.decisionReason} = 'Another offer was selected'`));
    // over the same lost offers: how often the price was the highest, and the lowest (ranks from 3 offers)
    const { offerPositions } = await import("./offerPosition");
    const posOf = await offerPositions(d, lostRows.map((x) => x.requestId));
    const ranked = lostRows.map((x) => posOf(x.id)).filter((p): p is NonNullable<typeof p> => p != null);
    const pricePosition = { ranked: ranked.length, highest: ranked.filter((p) => p.priceRank === p.offers).length, lowest: ranked.filter((p) => p.priceRank === 1).length };
    return {
      openOpportunities,
      activeQuotes,
      won,
      lost,
      winRate: decided ? Math.round((won / decided) * 1000) / 10 : null,
      winRateDefinition: "won / (won + rejected + expired) quotations",
      projectsActive,
      completed,
      rating: p.reviewCount ? Math.round((p.ratingSum / p.reviewCount) * 10) / 10 : null,
      reviewCount: p.reviewCount,
      responseMinutes: p.responseCount ? Math.round(p.responseMinutesSum / p.responseCount) : null,
      responseCount: p.responseCount,
      reply: { hours: speed?.replyHours ?? null, samples: speed?.replySamples ?? 0 },
      /** Why the provider's offers lost to another offer in the last LOSS_INSIGHT_DAYS days (buyer-chosen codes, never identities). */
      lossInsights: { days: LOSS_INSIGHT_DAYS, ...tallyLossReasons(lostRows.map((x) => x.r)), pricePosition },
      verificationStatus: p.verificationStatus,
    };
  }),
});

/* ---------------------------------------------------------- organizations */

export const orgRouter = router({
  create: actorProcedure
    .input(z.object({ name: z.string().trim().min(2).max(200).optional(), legalName: z.string().trim().max(300).optional(), type: z.enum(["buyer_company", "provider_company", "supplier"]), countryCode: z.enum(["AE"]).default("AE"), emirateCode: emirate.optional(), taxRegNo: z.string().trim().max(40).optional(), email: z.string().email().max(320).optional(), phone: z.string().max(40).optional(), website: z.string().max(300).optional(), ...companyProfileFields, fromOrgId: z.string().max(26).optional() }))
    .mutation(async ({ ctx, input }) => {
      const a = ctx.actor;
      const d = db();
      // account limits, and a provider company / merchant comes from one of the person's buyer companies (same licence)
      const src = await assertMayOwn(d, a, input.type, { fromOrgId: input.fromOrgId, licenseNo: input.licenseNo });
      if (src) input = { ...input, ...businessFrom(src) };
      assertNewBusinessRequirements(input);
      rateLimit(`org-create:${a.user.id}`, 5, 3600_000);
      const profile = companyProfileValues(input, { isCreate: true });
      const orgId = newId();
      await d.transaction(async (tx) => {
        await assertNoDuplicateOrg(tx, { type: input.type, licenseNo: input.licenseNo, taxRegNo: input.taxRegNo });
        await tx.insert(s.organizations).values({ id: orgId, orgNo: await nextAccountNo(tx), ...profile, type: input.type, sourceOrgId: src?.id ?? null, countryCode: input.countryCode, emirateCode: input.emirateCode ?? null, legalName: input.legalName ?? null, taxRegNo: input.taxRegNo || null, email: input.email ?? null, phone: input.phone ?? null, website: input.website || null, createdByUserId: a.user.id });
        await tx.insert(s.organizationMembers).values({ id: newId(), orgId, userId: a.user.id, orgRole: "owner", status: "active", acceptedAt: new Date(), invitedByUserId: a.user.id });
        await tx.insert(s.userRoles).values({ id: newId(), userId: a.user.id, role: input.type === "supplier" ? "supplier" : "company_employee", orgId, status: "active" });
        await audit(tx, { actorUserId: a.user.id, actorRole: actorLabel(a), action: "org.create", entityType: "organization", entityId: orgId, after: { name: profile.name, nameEn: profile.nameEn, type: input.type } });
      });
      // verification once: a provider company opened from a company takes that company's verification
      if (src) await syncDerivedVerification(d, src.id);
      return { id: orgId };
    }),

  get: actorProcedure.input(z.object({ orgId: z.string().max(26) })).query(async ({ ctx, input }) => {
    const m = orgMembership(ctx.actor, input.orgId);
    if (!m) throw notFound("Organization");
    // publishing limits for a company that is not verified (see assertOrgMayPublish)
    let publishing: { openRequests: number; openLimit: number | null; blocked: boolean } = { openRequests: 0, openLimit: null, blocked: false };
    if (m.org.type === "buyer_company") {
      const open = await db().select({ n: sql<number>`COUNT(*)` }).from(s.serviceRequests).where(and(eq(s.serviceRequests.buyerOrgId, m.org.id), inArray(s.serviceRequests.status, [...OPEN_REQUEST_STATUSES])));
      const raw = Number((await getSettings()).platform.unverifiedOrgOpenRequests);
      const limit = Number.isFinite(raw) && raw >= 0 ? Math.floor(raw) : DEFAULT_UNVERIFIED_ORG_OPEN_REQUESTS;
      const v = m.org.verificationStatus;
      publishing = { openRequests: Number(open[0]?.n ?? 0), openLimit: v === "verified" ? null : limit, blocked: m.org.status === "suspended" || ["rejected", "expired", "suspended"].includes(v) };
    }
    // verification once: the company this account was opened from, whose verification it follows
    const verificationSource = await verificationSourceOf(db(), m.org.id);
    return { ...m.org, myRole: m.role, publishing, verificationSource };
  }),

  /**
   * The owner pauses their company or merchant for a while (a break, holiday, stock count): no new requests, offers or
   * awards in its name until resumed. Open work, records and the person's other accounts are untouched. A pause never
   * lifts a staff suspension.
   */
  setPaused: actorProcedure.input(z.object({ orgId: z.string().max(26), paused: z.boolean() })).mutation(async ({ ctx, input }) => {
    const a = ctx.actor;
    const m = orgMembership(a, input.orgId);
    if (!m) throw notFound("Organization");
    if (m.role !== "owner") throw forbidden("Only the owner can pause or resume this account");
    const d = db();
    await d.transaction(async (tx) => {
      await tx.update(s.organizations).set(input.paused ? { pausedAt: new Date(), pausedByUserId: a.user.id } : { pausedAt: null, pausedByUserId: null }).where(eq(s.organizations.id, input.orgId));
      const others = await tx.select({ userId: s.organizationMembers.userId }).from(s.organizationMembers).where(and(eq(s.organizationMembers.orgId, input.orgId), eq(s.organizationMembers.status, "active")));
      const ids = others.map((o) => o.userId).filter((x): x is number => typeof x === "number" && x !== a.user.id);
      const nm = m.org.nameAr || m.org.name, nmEn = m.org.nameEn || m.org.name;
      if (ids.length) await notify(tx, ids, { type: "account.status", titleAr: input.paused ? `أوقف المالك ${nm} مؤقتاً` : `استُؤنف نشاط ${nm}`, titleEn: input.paused ? `${nmEn} was paused by its owner` : `${nmEn} is running again`, bodyAr: input.paused ? "لا طلبات أو عروض أو ترسيات جديدة باسمه حتى الاستئناف. العمل القائم مستمر." : "يمكن إنشاء الطلبات والعروض من جديد.", bodyEn: input.paused ? "No new requests, offers or awards in its name until it is resumed. Open work continues." : "New requests and offers can be made again.", link: m.org.type === "supplier" ? `/supplier?org=${input.orgId}` : `/company?org=${input.orgId}` });
      await audit(tx, { actorUserId: a.user.id, actorRole: actorLabel(a), action: input.paused ? "org.pause" : "org.resume", entityType: "organization", entityId: input.orgId });
    });
    invalidateMatchCache();
    return { ok: true };
  }),

  update: actorProcedure
    .input(z.object({ orgId: z.string().max(26), name: z.string().trim().min(2).max(200).optional(), legalName: z.string().max(300).optional(), emirateCode: emirate.optional(), taxRegNo: z.string().trim().max(40).optional(), email: z.string().email().max(320).optional(), phone: z.string().max(40).optional(), website: z.string().max(300).optional(), ...companyProfileFields }))
    .mutation(async ({ ctx, input }) => {
      requireOrgCap(ctx.actor, input.orgId, "org.manage");
      const d = db();
      const before = (await d.select().from(s.organizations).where(eq(s.organizations.id, input.orgId)))[0];
      if (!before) throw notFound("Organization");
      // fields a caller leaves out keep their stored value (older clients send only name and contact fields)
      const merged = {
        name: input.name ?? before.name,
        nameAr: input.nameAr ?? before.nameAr ?? undefined, nameEn: input.nameEn ?? before.nameEn ?? undefined,
        aboutAr: input.aboutAr ?? before.aboutAr ?? undefined, aboutEn: input.aboutEn ?? before.aboutEn ?? undefined,
        licenseNo: input.licenseNo ?? before.licenseNo ?? undefined, licenseAuthority: input.licenseAuthority ?? before.licenseAuthority ?? undefined,
        // once verified, the licence date is set by LabiBid staff when they approve the renewed licence
        licenseExpiresAt: before.verificationStatus === "verified" || before.sourceOrgId ? before.licenseExpiresAt ?? undefined : input.licenseExpiresAt ?? before.licenseExpiresAt ?? undefined,
        contactPersonName: input.contactPersonName ?? before.contactPersonName ?? undefined, contactPersonTitle: input.contactPersonTitle ?? before.contactPersonTitle ?? undefined,
        city: input.city ?? before.city ?? undefined, addressLine: input.addressLine ?? before.addressLine ?? undefined,
        website: input.website,
      };
      const profile = companyProfileValues(merged, { isCreate: false });
      // an older client that sends only `name` renames the legacy name; stored bilingual names are kept
      if (input.name && input.nameAr === undefined && input.nameEn === undefined) profile.name = input.name;
      await assertNoDuplicateOrg(d, { type: before.type, licenseNo: profile.licenseNo, taxRegNo: input.taxRegNo, excludeOrgId: before.id });
      const regChanged = normalizeRegNo(profile.licenseNo) !== normalizeRegNo(before.licenseNo) || normalizeRegNo(input.taxRegNo) !== normalizeRegNo(before.taxRegNo);
      const nameChanged = (before.nameAr !== null && profile.nameAr !== before.nameAr) || (before.nameEn !== null && profile.nameEn !== before.nameEn);
      // an account opened from a company carries that company's name and licence: they change in the company
      if (before.sourceOrgId && (regChanged || nameChanged)) throw badRequest("The name and licence come from your company account. Change them there");
      const identityChanged = before.verificationStatus === "verified" && (regChanged || nameChanged);
      await d.update(s.organizations).set({
        ...profile, legalName: input.legalName ?? null, emirateCode: input.emirateCode ?? null, taxRegNo: input.taxRegNo || null, email: input.email ?? null, phone: input.phone ?? null, website: input.website || null,
        // changing the legal identity of a verified company sends it back for review
        ...(identityChanged ? { verificationStatus: "needs_information" as const, verificationNote: "Legal details changed — re-verification required" } : {}),
      }).where(eq(s.organizations.id, input.orgId));
      // the provider company / merchant opened from this company follow its name, licence and verification
      await syncDerivedVerification(d, input.orgId);
      await audit(d, { actorUserId: ctx.actor.user.id, actorRole: actorLabel(ctx.actor), action: "org.update", entityType: "organization", entityId: input.orgId, before, after: { ...input, reverification: identityChanged } });
      return { ok: true, reverificationRequired: identityChanged };
    }),

  /** The company's verification documents (members see the list; files open for the uploader and platform staff). */
  documents: actorProcedure.input(z.object({ orgId: z.string().max(26) })).query(async ({ ctx, input }) => {
    if (!orgMembership(ctx.actor, input.orgId)) throw notFound("Organization");
    return db().select({ id: s.verificationDocuments.id, type: s.verificationDocuments.type, displayName: s.verificationDocuments.displayName, mime: s.verificationDocuments.mime, size: s.verificationDocuments.size, status: s.verificationDocuments.status, reviewNote: s.verificationDocuments.reviewNote, expiresAt: s.verificationDocuments.expiresAt, createdAt: s.verificationDocuments.createdAt, mine: sql<number>`${s.verificationDocuments.ownerUserId} = ${ctx.actor.user.id}` })
      .from(s.verificationDocuments).where(eq(s.verificationDocuments.orgId, input.orgId)).orderBy(asc(s.verificationDocuments.createdAt));
  }),

  members: actorProcedure.input(z.object({ orgId: z.string().max(26) })).query(async ({ ctx, input }) => {
    if (!orgMembership(ctx.actor, input.orgId)) throw notFound("Organization");
    const d = db();
    const rows = await d.select({ id: s.organizationMembers.id, userId: s.organizationMembers.userId, email: s.organizationMembers.email, role: s.organizationMembers.orgRole, status: s.organizationMembers.status, acceptedAt: s.organizationMembers.acceptedAt, name: s.users.name, userEmail: s.users.email }).from(s.organizationMembers).leftJoin(s.users, eq(s.users.id, s.organizationMembers.userId)).where(and(eq(s.organizationMembers.orgId, input.orgId), sql`${s.organizationMembers.status} <> 'removed'`));
    return rows;
  }),

  invite: actorProcedure.input(z.object({ orgId: z.string().max(26), email: z.string().email().max(320), orgRole: z.enum(["manager", "procurement", "project_manager", "finance", "approver", "employee", "reader"]) })).mutation(async ({ ctx, input }) => {
    requireOrgCap(ctx.actor, input.orgId, "org.members.invite");
    const d = db();
    rateLimit(`invite:${ctx.actor.user.id}`, 20, 3600_000);
    const ex = await d.select().from(s.organizationMembers).where(and(eq(s.organizationMembers.orgId, input.orgId), eq(s.organizationMembers.email, input.email.toLowerCase())));
    if (ex[0] && ex[0].status !== "removed") throw badRequest("This email is already a member or invited");
    const token = newToken();
    const id = ex[0]?.id ?? newId();
    const expires = new Date(Date.now() + 7 * 86400_000);
    if (ex[0]) await d.update(s.organizationMembers).set({ orgRole: input.orgRole, status: "invited", inviteTokenHash: tokenHash(token), inviteExpiresAt: expires, email: input.email.toLowerCase(), userId: null }).where(eq(s.organizationMembers.id, id));
    else await d.insert(s.organizationMembers).values({ id, orgId: input.orgId, email: input.email.toLowerCase(), orgRole: input.orgRole, status: "invited", invitedByUserId: ctx.actor.user.id, inviteTokenHash: tokenHash(token), inviteExpiresAt: expires });
    await audit(d, { actorUserId: ctx.actor.user.id, actorRole: actorLabel(ctx.actor), action: "org.invite", entityType: "organization_member", entityId: id, reason: `role=${input.orgRole}` });
    // The invitation goes by email where sending is set up (the demo keeps it in its test mailbox; a real mail service
    // is connected at launch). Either way the link is returned once to the inviter, who can share it too.
    const inviteUrl = `/invite/${token}`;
    let emailDelivery: "sent" | "demo_mailbox" | "failed" | "disabled_no_email_provider" = "disabled_no_email_provider";
    if (emailSendingConfigured()) {
      const org = (await d.select({ name: s.organizations.name, nameAr: s.organizations.nameAr, nameEn: s.organizations.nameEn }).from(s.organizations).where(eq(s.organizations.id, input.orgId)).limit(1))[0];
      try {
        await sendTransactionalEmail({ to: input.email.toLowerCase(), ...inviteEmail(org?.nameAr || org?.name || "", org?.nameEn || org?.name || "", new URL(inviteUrl, ENV.appBaseUrl).href, input.orgRole, expires) });
        emailDelivery = demoMailboxOn() ? "demo_mailbox" : "sent";
      } catch (e) {
        console.warn("[org.invite] email not sent", e instanceof Error ? e.message : e);
        emailDelivery = "failed";
      }
    }
    return { id, inviteUrl, expiresAt: expires, emailDelivery };
  }),

  revokeInvite: actorProcedure.input(z.object({ orgId: z.string().max(26), memberId: z.string().max(26) })).mutation(async ({ ctx, input }) => {
    await assertRecentlyConfirmed(ctx);
    requireOrgCap(ctx.actor, input.orgId, "org.members.remove");
    const d = db();
    const r = await d.update(s.organizationMembers).set({ status: "removed" }).where(and(eq(s.organizationMembers.id, input.memberId), eq(s.organizationMembers.orgId, input.orgId)));
    await audit(d, { actorUserId: ctx.actor.user.id, actorRole: actorLabel(ctx.actor), action: "org.member.remove", entityType: "organization_member", entityId: input.memberId, before: r });
    return { ok: true };
  }),

  updateRole: actorProcedure.input(z.object({ orgId: z.string().max(26), memberId: z.string().max(26), orgRole: z.enum(["manager", "procurement", "project_manager", "finance", "approver", "employee", "reader"]) })).mutation(async ({ ctx, input }) => {
    await assertRecentlyConfirmed(ctx);
    requireOrgCap(ctx.actor, input.orgId, "org.members.invite");
    const d = db();
    const target = (await d.select().from(s.organizationMembers).where(and(eq(s.organizationMembers.id, input.memberId), eq(s.organizationMembers.orgId, input.orgId))))[0];
    if (!target) throw notFound("Member");
    if (target.orgRole === "owner") throw forbidden("Owner role cannot be changed here");
    await d.update(s.organizationMembers).set({ orgRole: input.orgRole }).where(and(eq(s.organizationMembers.id, input.memberId), eq(s.organizationMembers.orgId, input.orgId)));
    await audit(d, { actorUserId: ctx.actor.user.id, actorRole: actorLabel(ctx.actor), action: "org.member.updateRole", entityType: "organization_member", entityId: input.memberId, before: { role: target.orgRole }, after: { role: input.orgRole } });
    return { ok: true };
  }),

  inviteInfo: actorProcedure.input(z.object({ token: z.string().min(10).max(200) })).query(async ({ input }) => {
    const d = db();
    const rows = await d.select({ m: s.organizationMembers, org: s.organizations }).from(s.organizationMembers).innerJoin(s.organizations, eq(s.organizations.id, s.organizationMembers.orgId)).where(eq(s.organizationMembers.inviteTokenHash, tokenHash(input.token)));
    const r = rows[0];
    if (!r || r.m.status !== "invited") return null;
    if (!r.m.inviteExpiresAt || r.m.inviteExpiresAt < new Date()) return null;
    return { orgName: r.org.name, orgType: r.org.type, role: r.m.orgRole, email: r.m.email, expiresAt: r.m.inviteExpiresAt };
  }),

  acceptInvite: actorProcedure.input(z.object({ token: z.string().min(10).max(200) })).mutation(async ({ ctx, input }) => {
    const d = db();
    const rows = await d.select().from(s.organizationMembers).where(eq(s.organizationMembers.inviteTokenHash, tokenHash(input.token)));
    const m = rows[0];
    if (!m || m.status !== "invited" || !m.inviteExpiresAt || m.inviteExpiresAt < new Date()) throw badRequest("Invitation is invalid or expired");
    if (m.email && ctx.actor.user.email && m.email.toLowerCase() !== ctx.actor.user.email.toLowerCase()) throw forbidden("This invitation was issued to a different email address");
    await d.transaction(async (tx) => {
      await tx.update(s.organizationMembers).set({ userId: ctx.actor.user.id, status: "active", acceptedAt: new Date(), inviteTokenHash: null }).where(eq(s.organizationMembers.id, m.id));
      const org = (await tx.select({ type: s.organizations.type }).from(s.organizations).where(eq(s.organizations.id, m.orgId)).limit(1))[0];
      const role = org?.type === "supplier" ? "supplier" as const : "company_employee" as const;
      const has = await tx.select({ id: s.userRoles.id }).from(s.userRoles).where(and(eq(s.userRoles.userId, ctx.actor.user.id), eq(s.userRoles.role, role), eq(s.userRoles.orgId, m.orgId))).limit(1);
      if (!has.length) await tx.insert(s.userRoles).values({ id: newId(), userId: ctx.actor.user.id, role, orgId: m.orgId, status: "active" });
      await audit(tx, { actorUserId: ctx.actor.user.id, actorRole: actorLabel(ctx.actor), action: "org.member.acceptInvite", entityType: "organization_member", entityId: m.id, after: { orgRole: m.orgRole } });
    });
    return { ok: true, orgId: m.orgId };
  }),

  branches: actorProcedure.input(z.object({ orgId: z.string().max(26) })).query(async ({ ctx, input }) => {
    if (!orgMembership(ctx.actor, input.orgId)) throw notFound("Organization");
    return db().select().from(s.branches).where(eq(s.branches.orgId, input.orgId)).orderBy(asc(s.branches.name));
  }),

  /** The company's cost centers, with what was awarded against each this year (AED, active awards). */
  costCenters: actorProcedure.input(z.object({ orgId: z.string().max(26) })).query(async ({ ctx, input }) => {
    if (!orgMembership(ctx.actor, input.orgId)) throw notFound("Organization");
    const d = db();
    const rows = await d.select().from(s.costCenters).where(eq(s.costCenters.orgId, input.orgId)).orderBy(asc(s.costCenters.code));
    const spent = rows.length ? await costCenterSpend(d, input.orgId) : new Map<string, { total: number; n: number }>();
    return rows.map((c) => {
      const sp = spent.get(c.id);
      return { ...c, spentThisYear: String((sp?.total ?? 0).toFixed(2)), awardsThisYear: sp?.n ?? 0 };
    });
  }),

  saveCostCenter: actorProcedure.input(z.object({
    orgId: z.string().max(26), id: z.string().max(26).optional(),
    code: z.string().trim().min(1).max(40), name: z.string().trim().min(2).max(200),
    branchId: z.string().max(26).nullable().optional(), budgetAmount: z.string().regex(/^\d{1,14}(\.\d{1,2})?$/).nullable().optional(), isActive: z.boolean().default(true),
  })).mutation(async ({ ctx, input }) => {
    requireOrgCap(ctx.actor, input.orgId, "org.branches.manage");
    const d = db();
    if (input.branchId && !(await d.select({ id: s.branches.id }).from(s.branches).where(and(eq(s.branches.id, input.branchId), eq(s.branches.orgId, input.orgId))).limit(1)).length) throw badRequest("Choose one of your company's branches");
    const clash = (await d.select({ id: s.costCenters.id }).from(s.costCenters).where(and(eq(s.costCenters.orgId, input.orgId), eq(s.costCenters.code, input.code))).limit(1))[0];
    if (clash && clash.id !== input.id) throw badRequest("Another cost center already uses this code");
    const vals = { code: input.code, name: input.name, branchId: input.branchId ?? null, budgetAmount: input.budgetAmount ?? null, isActive: input.isActive };
    let id = input.id;
    let before: unknown = null;
    if (id) {
      const cur = (await d.select().from(s.costCenters).where(and(eq(s.costCenters.id, id), eq(s.costCenters.orgId, input.orgId))).limit(1))[0];
      if (!cur) throw notFound("Cost center");
      before = { code: cur.code, name: cur.name, budgetAmount: cur.budgetAmount, isActive: cur.isActive };
      await d.update(s.costCenters).set(vals).where(eq(s.costCenters.id, id));
    } else {
      id = newId();
      await d.insert(s.costCenters).values({ id, orgId: input.orgId, ...vals });
    }
    await audit(d, { actorUserId: ctx.actor.user.id, actorRole: actorLabel(ctx.actor), action: "org.cost_center.save", entityType: "cost_center", entityId: id, before, after: vals });
    return { ok: true, id };
  }),

  saveBranch: actorProcedure.input(z.object({ orgId: z.string().max(26), id: z.string().max(26).optional(), name: z.string().trim().min(2).max(200), emirateCode: emirate.optional(), city: z.string().max(100).optional(), address: z.string().max(500).optional(), phone: z.string().max(40).optional(), kind: z.enum(SITE_KINDS).nullable().optional(), area: z.string().trim().max(200).nullable().optional(), details: siteDetailsInput.nullable().optional(), isActive: z.boolean().default(true) })).mutation(async ({ ctx, input }) => {
    requireOrgCap(ctx.actor, input.orgId, "org.branches.manage");
    const d = db();
    const vals = {
      name: input.name, emirateCode: input.emirateCode ?? null, city: input.city ?? null, address: input.address ?? null, phone: input.phone ?? null, isActive: input.isActive,
      // site details (kind, area, size…) are kept when an older form does not send them
      ...(input.kind !== undefined ? { kind: input.kind } : {}), ...(input.area !== undefined ? { area: input.area || null } : {}), ...(input.details !== undefined ? { details: (input.details ?? null) as object | null } : {}),
    };
    if (input.id) {
      await d.update(s.branches).set(vals).where(and(eq(s.branches.id, input.id), eq(s.branches.orgId, input.orgId)));
      const hit = (await d.select({ id: s.branches.id }).from(s.branches).where(and(eq(s.branches.id, input.id), eq(s.branches.orgId, input.orgId))).limit(1))[0];
      if (!hit) throw notFound("Branch");
    } else await d.insert(s.branches).values({ id: newId(), orgId: input.orgId, ...vals });
    await audit(d, { actorUserId: ctx.actor.user.id, actorRole: actorLabel(ctx.actor), action: "org.branch.save", entityType: "branch", entityId: input.id ?? null, after: { name: input.name } });
    return { ok: true };
  }),

  approvalPolicies: actorProcedure.input(z.object({ orgId: z.string().max(26) })).query(async ({ ctx, input }) => {
    if (!orgMembership(ctx.actor, input.orgId)) throw notFound("Organization");
    return db().select().from(s.approvalPolicies).where(eq(s.approvalPolicies.orgId, input.orgId));
  }),

  saveApprovalPolicy: actorProcedure
    .input(z.object({ orgId: z.string().max(26), id: z.string().max(26).optional(), name: z.string().min(2).max(200), entityType: z.enum(["service_request", "purchase_order", "change_order", "award"]), minAmount: z.string().regex(/^\d+(\.\d+)?$/).optional(), maxAmount: z.string().regex(/^\d+(\.\d+)?$/).optional(), steps: z.array(z.object({ step: z.number().int().min(1).max(10), orgRole: z.enum(["manager", "procurement", "finance", "approver", "owner"]), userId: z.number().int().optional(), slaHours: z.number().int().min(1).max(720).optional() })).min(1).max(10), preventSelfApproval: z.boolean().default(true), isActive: z.boolean().default(true) }))
    .mutation(async ({ ctx, input }) => {
      requireOrgCap(ctx.actor, input.orgId, "org.approvalPolicies.manage");
      const d = db();
      const vals = { name: input.name, entityType: input.entityType, minAmount: input.minAmount ?? null, maxAmount: input.maxAmount ?? null, steps: input.steps, preventSelfApproval: input.preventSelfApproval, isActive: input.isActive };
      if (input.id) {
        await d.update(s.approvalPolicies).set(vals).where(and(eq(s.approvalPolicies.id, input.id), eq(s.approvalPolicies.orgId, input.orgId)));
        const hit = (await d.select({ id: s.approvalPolicies.id }).from(s.approvalPolicies).where(and(eq(s.approvalPolicies.id, input.id), eq(s.approvalPolicies.orgId, input.orgId))).limit(1))[0];
        if (!hit) throw notFound("Approval policy");
      }
      else await d.insert(s.approvalPolicies).values({ id: newId(), orgId: input.orgId, ...vals });
      await audit(d, { actorUserId: ctx.actor.user.id, actorRole: actorLabel(ctx.actor), action: "org.approvalPolicy.save", entityType: "approval_policy", entityId: input.id ?? null, after: vals });
      return { ok: true };
    }),

  /** Approvals inbox for the signed-in approver. */
  myApprovals: actorProcedure.input(z.object({ orgId: z.string().max(26) }).optional()).query(async ({ ctx, input }) => {
    const d = db();
    // only companies the person belongs to (another company's approvals, amounts and budgets stay hidden)
    const orgIds = input?.orgId ? (orgMembership(ctx.actor, input.orgId) ? [input.orgId] : []) : ctx.actor.memberships.map((m) => m.orgId);
    if (!orgIds.length) return [];
    const rows = await d.select().from(s.approvalRequests).where(sql`${s.approvalRequests.orgId} IN (${sql.join(orgIds.map((o) => sql`${o}`), sql`, `)}) AND ${s.approvalRequests.status}='pending'`).orderBy(asc(s.approvalRequests.createdAt));
    // the server says who decides: this member themselves, or as the stand-in of an away approver (named)
    const policies = new Map<string, unknown>();
    const out = [];
    for (const r of rows) {
      const m = ctx.actor.memberships.find((x) => x.orgId === r.orgId);
      if (r.policyId && !policies.has(r.policyId)) policies.set(r.policyId, (await d.select({ steps: s.approvalPolicies.steps }).from(s.approvalPolicies).where(eq(s.approvalPolicies.id, r.policyId)).limit(1))[0]?.steps);
      const as = m ? await decidesAs(d, { orgId: r.orgId, steps: r.policyId ? policies.get(r.policyId) : undefined, currentStep: r.currentStep, userId: ctx.actor.user.id, role: m.role }) : false;
      const onBehalfOfName = typeof as === "number" ? (await d.select({ name: s.users.name }).from(s.users).where(eq(s.users.id, as)).limit(1))[0]?.name ?? "—" : null;
      // an award or a change order: what it is and where it opens (its stored note is internal data, not shown)
      const action = r.entityType === "service_request" ? null : approvalActions.get(r.entityType);
      const subject = action ? await action.describe(d, r) : null;
      out.push({ ...r, note: action ? null : r.note, subject, onBehalfOfUserId: typeof as === "number" ? as : null, onBehalfOfName, budget: r.entityType === "service_request" ? await approvalBudget(d, r) : null });
    }
    return out;
  }),
});

/** What a company awarded this calendar year per cost center (AED, active awards). */
async function costCenterSpend(d: ReturnType<typeof db>, orgId: string, ccId?: string) {
  const yearStart = new Date(Date.UTC(new Date().getUTCFullYear(), 0, 1));
  const rows = await d.select({ cc: s.serviceRequests.costCenterId, total: sql<string>`COALESCE(SUM(${s.awards.amount}),0)`, n: sql<number>`COUNT(*)` })
    .from(s.awards).innerJoin(s.serviceRequests, eq(s.serviceRequests.id, s.awards.requestId))
    .where(and(eq(s.awards.buyerOrgId, orgId), eq(s.awards.status, "active"), eq(s.awards.currency, "AED"), sql`${s.awards.createdAt} >= ${yearStart}`,
      ccId ? eq(s.serviceRequests.costCenterId, ccId) : sql`${s.serviceRequests.costCenterId} IS NOT NULL`))
    .groupBy(s.serviceRequests.costCenterId);
  return new Map(rows.filter((x) => x.cc).map((x) => [x.cc as string, { total: Number(x.total), n: Number(x.n) }]));
}

/**
 * The cost center a pending request is charged to, as the approver needs it before deciding: its yearly budget,
 * what was awarded against it this year, what other requests waiting for approval would add, and what is left
 * after this one. Only AED amounts are counted, like the cost centers page.
 */
async function approvalBudget(d: ReturnType<typeof db>, a: typeof s.approvalRequests.$inferSelect) {
  if (a.entityType !== "service_request") return null;
  const [r] = await d.select({ costCenterId: s.serviceRequests.costCenterId, currency: s.serviceRequests.currency }).from(s.serviceRequests)
    .where(and(eq(s.serviceRequests.id, a.entityId), eq(s.serviceRequests.buyerOrgId, a.orgId))).limit(1);
  if (!r?.costCenterId) return null;
  const [cc] = await d.select().from(s.costCenters).where(and(eq(s.costCenters.id, r.costCenterId), eq(s.costCenters.orgId, a.orgId))).limit(1);
  if (!cc) return null;
  const spent = (await costCenterSpend(d, a.orgId, cc.id)).get(cc.id)?.total ?? 0;
  const [pend] = await d.select({ total: sql<string>`COALESCE(SUM(${s.approvalRequests.amount}),0)`, n: sql<number>`COUNT(*)` })
    .from(s.approvalRequests).innerJoin(s.serviceRequests, eq(s.serviceRequests.id, s.approvalRequests.entityId))
    .where(and(eq(s.approvalRequests.orgId, a.orgId), eq(s.approvalRequests.status, "pending"), eq(s.approvalRequests.entityType, "service_request"),
      sql`${s.approvalRequests.id} <> ${a.id}`, eq(s.serviceRequests.costCenterId, cc.id), eq(s.serviceRequests.currency, "AED")));
  const budget = cc.budgetAmount == null ? null : Number(cc.budgetAmount);
  const counted = r.currency === "AED";
  const amount = counted && a.amount != null ? Number(a.amount) : 0;
  const otherPending = Number(pend?.total ?? 0);
  const after = budget == null ? null : budget - spent - otherPending - amount;
  const state = budget == null || budget <= 0 ? "no_budget" : after! < 0 ? "over" : (spent + otherPending + amount) / budget >= 0.8 ? "near" : "within";
  const f = (n: number | null) => (n == null ? null : n.toFixed(2));
  return {
    costCenterCode: cc.code, costCenterName: cc.name, budget: f(budget), spentThisYear: f(spent),
    otherPending: f(otherPending), otherPendingCount: Number(pend?.n ?? 0), remainingAfter: f(after),
    state: state as "no_budget" | "within" | "near" | "over",
    /** this request is in another currency or has no amount, so it is not added */
    amountCounted: counted && a.amount != null,
  };
}

export { ensureRole };

/** The invitation email, in both languages (the invitee's language is not known yet). Nothing in it but the company name and the link. */
function inviteEmail(orgAr: string, orgEn: string, url: string, role: string, expires: Date) {
  const day = expires.toISOString().slice(0, 10);
  const roles: Record<string, [string, string]> = { manager: ["مدير", "Manager"], procurement: ["مسؤول مشتريات", "Procurement officer"], project_manager: ["مدير مشاريع", "Project manager"], finance: ["المالية", "Finance"], approver: ["معتمد", "Approver"], employee: ["موظف", "Employee"], reader: ["مطّلع", "Viewer"] };
  const [roleAr, roleEn] = roles[role] ?? [role, role];
  const esc = (v: string) => v.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
  const subject = `دعوة للانضمام إلى ${orgAr} على لبيبد · Invitation to join ${orgEn} on لبيبد`;
  const ar = [`دعتك ${orgAr} للانضمام إلى فريقها على لبيبد (الدور: ${roleAr}).`, `افتح الرابط لقبول الدعوة: ${url}`, `الدعوة صالحة حتى ${day}. إذا لم تتوقعها فتجاهل هذه الرسالة.`];
  const en = [`${orgEn} invited you to join its team on LabiBid (role: ${roleEn}).`, `Open the link to accept: ${url}`, `The invitation is valid until ${day}. If you did not expect it, ignore this email.`];
  const html = `<div dir="rtl" style="font-family:Arial,sans-serif;font-size:15px;line-height:1.7;color:#0f172a">${ar.map((l) => `<p>${esc(l)}</p>`).join("")}</div><hr><div dir="ltr" style="font-family:Arial,sans-serif;font-size:15px;line-height:1.7;color:#0f172a">${en.map((l) => `<p>${esc(l)}</p>`).join("")}</div><p><a href="${esc(url)}">${esc(url)}</a></p>`;
  return { subject, text: [...ar, "", ...en].join("\n\n"), html };
}
