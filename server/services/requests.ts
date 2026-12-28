import { LEGACY_REQUEST_TAB, REQUEST_TABS, type RequestTab } from "../../shared/dealGroups";
import { assertInviteesAllowed, excludedProfileIds, orgsExcluding } from "./exclusions";
import { dayOffNow, parseSchedule, workingNow } from "../../shared/workSchedule";
import { TRPCError } from "@trpc/server";
import { alertsFor, recordHits } from "./opportunityAlerts";
import { decidesAs, withStandIns } from "./approvalDelegation";
import { assertOrgRunning, assertPersonalRunning } from "./accountStatus";
import { accountInput, buyerSideFilter, parseAccount } from "./accountScope";
import { isChoosableRequestType, requestTypeAllowed, REQUEST_KINDS, typeForKind } from "../../shared/requestTypes";
import { canonicalId } from "./catalogLinks";
import { and, asc, desc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { z } from "zod";
import { BOQ_MAX_ROWS, BoqParseError, readBoqFile } from "./boqParse";
import * as s from "../../drizzle/schema";
import { router } from "../_core/trpc";
import { actorProcedure, audit, actorLabel, badRequest, countOf, db, forbidden, getSettings, newId, notFound, notify, optionalActorProcedure, orgMembership, pageInput, paged, rateLimit, requireOrgCap, type Actor, type DbOrTx, textMatch } from "./core";
import { fieldsForCategory } from "./categoryFields";
import { nextDocNo, tempDocNo } from "../domain/docnum";
import { APPROVAL_REQUEST_SM, assertTransition, OPEN_QUOTE_STATES, QUOTE_SM, REQUEST_SM, TransitionError, type Actor as SMActor, type RequestStatus } from "../domain/statemachine";
import { followRequest, moveAll, moveStatus } from "./transitions";
import { ownSite, siteInfoFor } from "./sites";
import { groupItemsAtPublish } from "./groupRequests";
import { assertEmergencyRequest } from "./emergency";
import { rankProviders, type MatchProvider, type MatchRules, type OfferType } from "../domain/matching";
import { REQUEST_TYPES, COMPETITION_MODES } from "../domain/constants";
import { filterContactInfo, sealedBidsOpen } from "../domain/privacy";
import { contractPartnerIds } from "./favorites";
import { assertTenderPublishable, tenderFor, tenderQualifiedProviders } from "./tenderCore";
import { tenderStage } from "../../shared/tender";
import { normalizePlan, paymentPlanInput, planProblems, samePlan, type PaymentPlan } from "../../shared/paymentPlan";
import { uaeDay } from "../../shared/dateOnly";

const dec = z.string().regex(/^-?\d+(\.\d+)?$/, "Invalid number").max(24);
const posDec = z.string().regex(/^\d+(\.\d+)?$/, "Invalid number").max(24);

/** Whether this member decides the approval's current step (the policy's step role or user; owner, or manager for "approver" steps; owner/manager without a policy). */
export function isStepApproverFor(policySteps: unknown, currentStep: number, userId: number, role: string): boolean {
  const steps = ((policySteps as Array<{ step: number; orgRole: string; userId?: number }> | undefined) ?? []).slice().sort((x, y) => x.step - y.step);
  const cur = steps[currentStep - 1];
  return cur ? (cur.userId ? cur.userId === userId : cur.orgRole === role || role === "owner" || (cur.orgRole === "approver" && ["manager", "owner"].includes(role))) : role === "owner" || role === "manager";
}

export const requestItemInput = z.object({
  id: z.string().max(26).optional(),
  description: z.string().trim().min(2).max(1000),
  specs: z.string().max(4000).optional(),
  quantity: posDec,
  unit: z.string().max(40).optional(),
  deliveryDate: z.coerce.date().optional(),
  alternativesAllowed: z.boolean().default(false),
  isMandatory: z.boolean().default(true),
  rentalPeriodValue: z.number().int().min(0).max(10000).optional(),
  rentalPeriodUnit: z.enum(["day", "week", "month", "year"]).optional(),
  sortOrder: z.number().int().min(0).default(0),
});

export const auctionRulesInput = z.object({
  startAt: z.coerce.date(),
  endAt: z.coerce.date(),
  decrementType: z.enum(["amount", "percent"]).default("amount"),
  decrementValue: posDec,
  minBid: posDec.optional(),
  maxBid: posDec.optional(),
  antiSnipeEnabled: z.boolean().default(true),
  antiSnipeWindowSec: z.number().int().min(30).max(3600).default(120),
  antiSnipeExtendSec: z.number().int().min(30).max(3600).default(120),
  maxExtensions: z.number().int().min(0).max(20).default(5),
  showBestPrice: z.boolean().default(true),
  rulesText: z.string().max(3000).optional(),
});

const saveInput = z.object({
  id: z.string().max(26).optional(),
  title: z.string().trim().min(5).max(300),
  description: z.string().trim().min(20).max(8000),
  categoryId: z.string().max(26),
  requestType: z.enum(REQUEST_TYPES).default("service"),
  /** the request kind the buyer chose (purchase, rental with installation…); sets requestType */
  requestKind: z.enum(REQUEST_KINDS).optional(),
  competitionMode: z.enum(COMPETITION_MODES).default("rfq"),
  currency: z.string().length(3).default("AED"),
  budget: posDec.optional(),
  budgetVisible: z.boolean().default(false),
  emirateCode: z.string().max(8).optional(),
  city: z.string().max(120).optional(),
  area: z.string().max(200).optional(),
  privateAddress: z.object({ line1: z.string().max(300), notes: z.string().max(500).optional() }).optional(),
  executionMode: z.enum(["onsite", "remote", "hybrid"]).default("onsite"),
  urgency: z.enum(["low", "normal", "high"]).default("normal"),
  startDate: z.coerce.date().optional(),
  quotesDeadline: z.coerce.date(),
  warrantyMonths: z.number().int().min(0).max(120).optional(),
  paymentTerms: z.string().max(400).optional(),
  /** proposed payment schedule tied to signing, item work stages, delivery, acceptance or dates; null clears it */
  paymentPlan: paymentPlanInput.nullable().optional(),
  siteVisitRequired: z.boolean().default(false),
  visitWindow: z.string().max(200).optional(),
  allowPartialAward: z.boolean().default(false),
  visibility: z.enum(["public", "invited", "approved_suppliers"]).default("public"),
  evaluationCriteria: z.array(z.object({ key: z.enum(["price", "timeline", "warranty", "rating", "verification"]), weight: z.number().min(0).max(100) })).max(10).optional(),
  buyerOrgId: z.string().max(26).optional(),
  branchId: z.string().max(26).optional(),
  costCenterId: z.string().max(26).optional(),
  /** the company's own reference, e.g. its purchase requisition number */
  internalRef: z.string().trim().max(80).optional(),
  items: z.array(requestItemInput).min(1).max(200),
  fieldValues: z.array(z.object({ fieldId: z.string().max(26), value: z.any() })).max(80).default([]),
  invitedUserIds: z.array(z.number().int()).max(200).default([]),
  auction: auctionRulesInput.optional(),
  attachmentIds: z.array(z.string().max(26)).max(30).default([]),
  contact: z.object({ name: z.string().max(200).optional(), phone: z.string().max(40).optional(), email: z.string().email().max(320).optional() }).optional(),
  sourceTemplateId: z.string().max(26).optional(),
  /** Provider sourcing materials for one of its projects (suppliers only). Fixed at creation. */
  sourcingProjectId: z.string().max(26).optional(),
  /** One id per request the client is creating (smart request box): retries and double clicks return the same request. */
  clientRef: z.string().regex(/^[A-Za-z0-9_-]{8,64}$/).optional(),
  /** one of the person's saved sites (personal requests only; a company request uses branchId) */
  siteId: z.string().max(26).nullable().optional(),
  /** urgent request: offers within 2–6 hours, sent at once to available providers in the emirate */
  emergency: z.boolean().optional(),
});
export type SaveRequestInput = z.infer<typeof saveInput>;

export const DEFAULT_EVALUATION = [
  { key: "price" as const, weight: 40 },
  { key: "timeline" as const, weight: 20 },
  { key: "rating" as const, weight: 20 },
  { key: "verification" as const, weight: 10 },
  { key: "warranty" as const, weight: 10 },
];

const MATERIAL_FIELDS = ["title", "description", "categoryId", "requestType", "competitionMode", "currency", "budget", "budgetVisible", "quotesDeadline", "executionMode", "emirateCode", "allowPartialAward", "visibility"] as const;

export async function loadCategoryChain(tx: DbOrTx, categoryId: string) {
  const cat = (await tx.select().from(s.categories).where(eq(s.categories.id, categoryId)))[0];
  if (!cat) throw badRequest("Unknown category");
  if (cat.level !== 3 && cat.level !== 2) throw badRequest("Pick a service (level 3) or subcategory (level 2)");
  if (!cat.isActive) throw badRequest("This category is archived and cannot be used");
  // regulated categories are disabled for contracting until reviewed
  const all = await tx.select({ id: s.categories.id, parentId: s.categories.parentId, level: s.categories.level, isRegulated: s.categories.isRegulated, isActive: s.categories.isActive }).from(s.categories);
  const byId = new Map(all.map((c) => [c.id, c]));
  const chain: string[] = [];
  let cur: (typeof all)[number] | undefined = cat;
  while (cur) {
    if (cur.isRegulated) throw badRequest("This category is regulated and contracting is disabled pending licensing/market review");
    chain.unshift(cur.id);
    cur = cur.parentId ? byId.get(cur.parentId) : undefined;
  }
  return { cat, chain };
}

async function validateFieldValues(tx: DbOrTx, categoryId: string, values: Array<{ fieldId: string; value: unknown }>) {
  const fields = await fieldsForCategory(tx, categoryId, { activeOnly: false });
  const byId = new Map(fields.map((f) => [f.id, f]));
  for (const v of values) {
    const f = byId.get(v.fieldId);
    if (!f) throw badRequest("Unknown field for this category");
    const val = v.value;
    const empty = val === undefined || val === null || val === "" || (Array.isArray(val) && val.length === 0);
    if (f.required && empty) throw badRequest(`Field "${f.labelEn}" is required`);
    if (empty) continue;
    const rules = (f.validation ?? {}) as { min?: number; max?: number; integer?: boolean; maxLength?: number };
    if (f.type === "number") {
      const n = Number(val);
      if (!Number.isFinite(n)) throw badRequest(`"${f.labelEn}" must be a number`);
      if (rules.integer && !Number.isInteger(n)) throw badRequest(`"${f.labelEn}" must be an integer`);
      if (rules.min !== undefined && n < rules.min) throw badRequest(`"${f.labelEn}" must be ≥ ${rules.min}`);
      if (rules.max !== undefined && n > rules.max) throw badRequest(`"${f.labelEn}" must be ≤ ${rules.max}`);
    }
    if (f.type === "date" && Number.isNaN(new Date(String(val)).getTime())) throw badRequest(`"${f.labelEn}" must be a date`);
    if (f.type === "select") {
      const norm = (x: unknown) => String(x ?? "").trim().toLowerCase();
      const match = ((f.options ?? []) as Array<{ ar: string; en: string }>).find((o) => norm(o.en) === norm(val) || norm(o.ar) === norm(val));
      if (!match) throw badRequest(`Choose one of the listed options for "${f.labelEn}" / اختر أحد الخيارات المعروضة لـ «${f.labelAr}»`);
      v.value = match.en;
    }
    if (f.type === "text" && typeof val === "string" && val.length > 500) throw badRequest(`"${f.labelEn}" is too long`);
  }
}

function buildSearchText(x: { title: string; description: string; cat?: { nameAr: string; nameEn: string } | null }) {
  return `${x.title} ${x.description} ${x.cat?.nameAr ?? ""} ${x.cat?.nameEn ?? ""}`.slice(0, 6000);
}

/** A provider may source materials only for its own live project (as the provider, or a member of the provider company). */
export async function assertSourcingProject(tx: DbOrTx, actor: Actor, projectId: string) {
  const p = (await tx.select().from(s.projects).where(eq(s.projects.id, projectId)).limit(1))[0];
  const mine = p && (p.providerUserId === actor.user.id || (p.providerOrgId && actor.memberships.some((m) => m.orgId === p.providerOrgId)));
  if (!p || !mine) throw notFound("Project");
  if (["completed", "cancelled"].includes(p.status)) throw badRequest(`Project is ${p.status}`);
  return p;
}

/** Eligible & ranked providers for a request (used at publish and for the opportunity feed). */
export type MatchData = { allCats: Array<{ id: string; parentId: string | null; path: string }>; providers: Array<{ id: string; userId: number; slot: string; businessType: string; verificationStatus: string; status: string; ratingSum: number; reviewCount: number; completedCount: number; responseCount: number; responseMinutesSum: number; capacityNote: string | null; busyUntil: Date | null; workSchedule?: unknown; emergencyAlerts?: boolean }>; cats: Array<{ providerProfileId: string; categoryId: string; isPrimary: boolean; offerTypes: unknown; minOrderValue: string | null; capacityQty: string | null; capacityUnit: string | null; keywords: unknown }>; areas: Array<{ providerProfileId: string; emirateCode: string }>; rules?: Partial<MatchRules> };
let matchCache: { at: number; data: MatchData } | null = null;

export async function loadMatchData(tx: DbOrTx): Promise<MatchData> {
  if (matchCache && Date.now() - matchCache.at < 10_000) return matchCache.data;
  const [allCats, providers] = await Promise.all([
    tx.select({ id: s.categories.id, parentId: s.categories.parentId, path: s.categories.path }).from(s.categories),
    tx.select({ id: s.providerProfiles.id, userId: s.providerProfiles.userId, slot: s.providerProfiles.slot, businessType: s.providerProfiles.businessType, verificationStatus: s.providerProfiles.verificationStatus, status: s.providerProfiles.status, ratingSum: s.providerProfiles.ratingSum, reviewCount: s.providerProfiles.reviewCount, completedCount: s.providerProfiles.completedCount, responseCount: s.providerProfiles.responseCount, responseMinutesSum: s.providerProfiles.responseMinutesSum, capacityNote: s.providerProfiles.capacityNote, busyUntil: s.providerProfiles.busyUntil, workSchedule: s.providerProfiles.workSchedule, emergencyAlerts: s.providerProfiles.emergencyAlerts }).from(s.providerProfiles).where(and(eq(s.providerProfiles.status, "active"), sql`(${s.providerProfiles.orgId} IS NULL OR ${s.providerProfiles.orgId} NOT IN (SELECT id FROM organizations WHERE status = 'suspended' OR pausedAt IS NOT NULL))`)),
  ]);
  const rules = await loadMatchRules(tx);
  if (!providers.length) { const empty = { allCats, providers, cats: [], areas: [], rules }; matchCache = { at: Date.now(), data: empty }; return empty; }
  const pids = providers.map((p) => p.id);
  const [cats, areas] = await Promise.all([
    tx.select({ providerProfileId: s.providerCategories.providerProfileId, categoryId: s.providerCategories.categoryId, isPrimary: s.providerCategories.isPrimary, offerTypes: s.providerCategories.offerTypes, minOrderValue: s.providerCategories.minOrderValue, capacityQty: s.providerCategories.capacityQty, capacityUnit: s.providerCategories.capacityUnit, keywords: s.providerCategories.keywords }).from(s.providerCategories).where(inArray(s.providerCategories.providerProfileId, pids)),
    tx.select({ providerProfileId: s.serviceAreas.providerProfileId, emirateCode: s.serviceAreas.emirateCode }).from(s.serviceAreas).where(inArray(s.serviceAreas.providerProfileId, pids)),
  ]);
  const data = { allCats, providers, cats, areas, rules };
  matchCache = { at: Date.now(), data };
  return data;
}
export function invalidateMatchCache() { matchCache = null; }

/** «Busy» is on while its date is still ahead. */
export const isBusy = (until: Date | string | null | undefined, now = Date.now()) => Boolean(until && new Date(until).getTime() > now);

/** Where a competition profile works: a merchant's profile in its merchant account, otherwise the provider pages. */
export const profileBase = (slot: string | null | undefined) => (slot?.startsWith("merchant:") ? { base: "/supplier", org: slot.slice(9) } : { base: "/provider", org: null });

/**
 * Tell matched profiles about an opportunity, each in the account it belongs to (a person matched both as a service
 * provider and as a merchant hears it once in each account).
 */
export async function notifyMatched(tx: DbOrTx, matches: Array<{ userId: number; profileId?: string }>, requestId: string, n: Omit<Parameters<typeof notify>[2], "link">) {
  const data = await loadMatchData(tx);
  const groups = new Map<string, number[]>();
  // a profile marked «busy» hears of no new matched opportunity until its date; a request it was invited to still reaches it
  const now = Date.now();
  const invited = (await tx.select({ v: s.serviceRequests.visibility }).from(s.serviceRequests).where(eq(s.serviceRequests.id, requestId)).limit(1))[0]?.v === "invited";
  // saved alerts: a new or reminded opportunity that fits one is highlighted; «only my alerts» mutes the others
  const alertTypes = n.type === "request.matched" || n.type === "request.matched_reminder";
  const { hits, onlyAlerts } = alertTypes ? await alertsFor(tx, requestId, matches.map((m) => m.profileId).filter((x): x is string => Boolean(x)), data.allCats) : { hits: new Map(), onlyAlerts: new Set<string>() };
  const fired: string[] = [];
  for (const m of matches) {
    const prof = data.providers.find((p) => p.id === m.profileId);
    // a day off counts as «busy» for that day
    if (!invited && (isBusy(prof?.busyUntil, now) || dayOffNow(parseSchedule(prof?.workSchedule), now))) continue;
    const { base, org } = profileBase(data.providers.find((p) => p.id === m.profileId)?.slot);
    const link = `${base}/opportunities/${requestId}${org ? `?org=${org}` : ""}`;
    const hit = m.profileId ? hits.get(m.profileId) : undefined;
    if (hit && n.type === "request.matched") {
      fired.push(hit.id);
      await notify(tx, [m.userId], {
        ...n, type: "request.alert", priority: "high", link,
        titleAr: `يطابق تنبيهك «${hit.name}»`, titleEn: `Matches your alert “${hit.name}”`,
        dedupeKey: n.dedupeKey ? `${n.dedupeKey}${link.startsWith("/supplier") ? `:m${link.split("org=")[1]}` : ""}` : undefined,
      });
      continue;
    }
    if (!hit && m.profileId && onlyAlerts.has(m.profileId)) continue;
    groups.set(link, [...(groups.get(link) ?? []), m.userId]);
  }
  await recordHits(tx, fired);
  for (const [link, ids] of groups) await notify(tx, ids, { ...n, link, dedupeKey: n.dedupeKey ? `${n.dedupeKey}${link.startsWith("/supplier") ? `:m${link.split("org=")[1]}` : ""}` : undefined });
}

type MatchableRequest = { categoryId: string | null; emirateCode: string | null; executionMode: string; invitedUserIds?: number[] | null; sourcingProjectId?: string | null; buyerUserId?: number | null; emergency?: boolean | null; requestType?: string | null; requestKind?: string | null; budget?: string | number | null; title?: string | null; description?: string | null; searchText?: string | null; quantities?: Array<{ qty: number; unit: string | null }> };

const asStrings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
const numOrNull = (v: string | number | null | undefined) => (v === null || v === undefined || v === "" ? null : Number(v));

export function evaluateMatches(data: MatchData, req: MatchableRequest) {
  if (!req.categoryId) return [];
  // a provider's request for its own project: materials → only merchants & suppliers compete;
  // a part of the work (subcontracting) → only other service providers, never the provider itself
  if (req.sourcingProjectId) {
    const materials = req.requestType === "supply" || req.requestType === "rental";
    data = { ...data, providers: data.providers.filter((p) => (materials ? p.businessType === "supplier" : p.businessType !== "supplier") && p.userId !== req.buyerUserId) };
  }
  // urgent request: only providers available now (not «busy») who keep urgent alerts on
  if (req.emergency) {
    const now = Date.now();
    // …and working at this moment by their stated hours (no stated hours → available)
    data = { ...data, providers: data.providers.filter((p) => p.businessType !== "supplier" && p.emergencyAlerts !== false && !isBusy(p.busyUntil, now) && workingNow(parseSchedule(p.workSchedule), now)) };
  }
  const cat = data.allCats.find((c) => c.id === req.categoryId);
  if (!cat) return [];
  const ancestors = data.allCats
    .filter((c) => c.id === cat.id || cat.path.startsWith(c.path + ".") || c.path.startsWith(cat.path + ".") || cat.path.startsWith(c.path + "/") || c.path.startsWith(cat.path + "/"))
    .map((c) => c.id);
  const list: MatchProvider[] = data.providers.map((p) => {
    const mine = data.cats.filter((c) => c.providerProfileId === p.id);
    return {
      userId: p.userId, profileId: p.id, verificationStatus: p.verificationStatus, status: p.status,
      categoryIds: mine.map((c) => c.categoryId),
      specialties: mine.map((c) => ({ categoryId: c.categoryId, isPrimary: !!c.isPrimary, offerTypes: Array.isArray(c.offerTypes) ? (asStrings(c.offerTypes) as OfferType[]) : null, minOrderValue: numOrNull(c.minOrderValue), capacityQty: numOrNull(c.capacityQty), capacityUnit: c.capacityUnit ?? null, keywords: asStrings(c.keywords) })),
      emirates: data.areas.filter((a) => a.providerProfileId === p.id).map((a) => a.emirateCode),
      rating: p.reviewCount ? p.ratingSum / p.reviewCount : null, reviewCount: p.reviewCount, completedCount: p.completedCount,
      responseMinutes: p.responseCount ? p.responseMinutesSum / p.responseCount : null, capacityNote: p.capacityNote,
    };
  });
  const text = req.searchText ?? [req.title, req.description].filter(Boolean).join(" ");
  return rankProviders({ categoryId: req.categoryId, categoryAncestors: ancestors, emirateCode: req.emirateCode, executionMode: req.executionMode as "onsite" | "remote" | "hybrid", invitedUserIds: req.invitedUserIds ?? null, extras: req.requestKind === "purchase_install" ? ["installation"] : req.requestKind === "rental_install" ? ["installation", "transport"] : undefined, requestType: req.requestType ?? null, budget: numOrNull(req.budget), text: text || null, quantities: req.quantities, rules: data.rules }, list);
}

export const DEFAULT_UNVERIFIED_ORG_OPEN_REQUESTS = 5;
export const OPEN_REQUEST_STATUSES = ["pending_approval", "published", "closed"] as const;

/**
 * Limits for companies that are not verified. Drafts are never limited.
 * - rejected / expired / suspended verification: no new requests in the company's name until it is renewed;
 * - not verified yet (not submitted, pending, needs information): at most N open requests at a time
 *   (platform setting "unverifiedOrgOpenRequests", default 5). Verified companies have no limit.
 */
export async function assertOrgMayPublish(tx: DbOrTx, orgId: string, requestId?: string) {
  const org = (await tx.select({ status: s.organizations.status, pausedAt: s.organizations.pausedAt, verificationStatus: s.organizations.verificationStatus }).from(s.organizations).where(eq(s.organizations.id, orgId)).limit(1))[0];
  if (!org) throw notFound("Organization");
  assertOrgRunning(org);
  if (org.status === "suspended" || org.verificationStatus === "suspended") throw forbidden("This company is suspended. Contact support.");
  if (org.verificationStatus === "verified") return;
  if (org.verificationStatus === "rejected" || org.verificationStatus === "expired") throw forbidden(`The company's verification is ${org.verificationStatus}. Renew it on the Verification page before publishing in the company's name.`);
  const raw = Number((await getSettings()).platform.unverifiedOrgOpenRequests);
  const limit = Number.isFinite(raw) && raw >= 0 ? Math.floor(raw) : DEFAULT_UNVERIFIED_ORG_OPEN_REQUESTS;
  const open = await tx.select({ id: s.serviceRequests.id }).from(s.serviceRequests).where(and(eq(s.serviceRequests.buyerOrgId, orgId), inArray(s.serviceRequests.status, [...OPEN_REQUEST_STATUSES])));
  const others = open.filter((r) => r.id !== requestId).length;
  if (others >= limit) throw forbidden(`Unverified companies can have up to ${limit} open requests at a time. Verify the company to remove this limit.`);
}

/** Admin-tunable matching rules from system_settings ("matching.rules"); defaults when unset or malformed. */
export async function loadMatchRules(tx: DbOrTx): Promise<Partial<MatchRules>> {
  const row = (await tx.select({ v: s.systemSettings.value }).from(s.systemSettings).where(eq(s.systemSettings.key, "matching.rules")).limit(1))[0];
  const v = (row?.v ?? null) as Record<string, unknown> | null;
  if (!v || typeof v !== "object") return {};
  const out: Partial<MatchRules> = {};
  if (typeof v.requireVerified === "boolean") out.requireVerified = v.requireVerified;
  for (const k of ["keywordWeight", "primaryWeight", "capacityPenalty"] as const) if (typeof v[k] === "number" && v[k] >= 0 && v[k] <= 50) out[k] = v[k];
  return out;
}

export async function matchProviders(tx: DbOrTx, req: Omit<MatchableRequest, "invitedUserIds" | "quantities"> & { visibility: string; id: string; buyerOrgId?: string | null }): Promise<Array<{ userId: number; profileId?: string; score: number; reasons: string[] }>> {
  const data = await loadMatchData(tx);
  let invited: number[] | null = null;
  if (req.visibility === "invited") {
    invited = req.id ? (await tx.select({ u: s.requestInvitations.providerUserId }).from(s.requestInvitations).where(eq(s.requestInvitations.requestId, req.id))).map((r) => r.u) : [];
  }
  // line quantities feed the soft capacity check (one indexed read for one request)
  const quantities = req.id ? (await tx.select({ q: s.requestItems.quantity, u: s.requestItems.unit }).from(s.requestItems).where(eq(s.requestItems.requestId, req.id))).map((r) => ({ qty: Number(r.q), unit: r.u })) : undefined;
  const out = evaluateMatches(data, { ...req, invitedUserIds: invited, quantities });
  // a company's excluded providers never match its requests
  const excluded = await excludedProfileIds(tx, req.buyerOrgId);
  return excluded.size ? out.filter((m) => !m.profileId || !excluded.has(m.profileId)) : out;
}

export type ApprovalEntity = "service_request" | "award" | "change_order";

/** The company's active approval policy for this kind of record and amount (the first that matches), or null. */
export async function findApprovalPolicy(tx: DbOrTx, orgId: string, amount: string | null, entityType: ApprovalEntity = "service_request") {
  const policies = await tx.select().from(s.approvalPolicies).where(and(eq(s.approvalPolicies.orgId, orgId), eq(s.approvalPolicies.entityType, entityType), eq(s.approvalPolicies.isActive, true)));
  const n = amount ? Number(amount) : 0;
  return policies.find((p) => (!p.minAmount || n >= Number(p.minAmount)) && (!p.maxAmount || n <= Number(p.maxAmount))) ?? null;
}

async function approverUserIds(tx: DbOrTx, orgId: string, orgRole: string) {
  const rows = await tx.select({ u: s.organizationMembers.userId }).from(s.organizationMembers).where(and(eq(s.organizationMembers.orgId, orgId), eq(s.organizationMembers.orgRole, orgRole as never), eq(s.organizationMembers.status, "active")));
  return rows.map((r) => r.u).filter((x): x is number => x !== null);
}

/**
 * Records other than purchase requests that wait for a company approval (an award, a change order). Each kind
 * registers what it is called and what happens once approved or rejected; decideApproval runs the same steps,
 * stand-ins and self-approval rule for all of them. Registered by the module that owns the record (deals.ts).
 */
export type ApprovalAction = {
  describe: (tx: DbOrTx, ar: typeof s.approvalRequests.$inferSelect) => Promise<{ title: string; ref: string | null; link: string }>;
  approved: (tx: DbOrTx, ar: typeof s.approvalRequests.$inferSelect) => Promise<void>;
  rejected: (tx: DbOrTx, ar: typeof s.approvalRequests.$inferSelect, comment?: string) => Promise<void>;
};
export const approvalActions = new Map<string, ApprovalAction>();

/** Open an approval on a record: step one's approvers (and their stand-ins) are told. */
export async function openApproval(tx: DbOrTx, a: Actor, o: { orgId: string; entityType: ApprovalEntity; entityId: string; policy: typeof s.approvalPolicies.$inferSelect; amount: string | null; note: string; titleAr: string; titleEn: string; body: string }) {
  const steps = (o.policy.steps as Array<{ step: number; orgRole: string; userId?: number; slaHours?: number }>).sort((x, y) => x.step - y.step);
  const arId = newId();
  await tx.insert(s.approvalRequests).values({ id: arId, orgId: o.orgId, entityType: o.entityType, entityId: o.entityId, policyId: o.policy.id, status: "pending", requestedByUserId: a.user.id, currentStep: 1, amount: o.amount, note: o.note });
  const approvers = (await stepNotifyIds(tx, o.orgId, steps[0])).filter((u) => !(o.policy.preventSelfApproval && u === a.user.id));
  await notify(tx, approvers, { type: "approval.needed", titleAr: o.titleAr, titleEn: o.titleEn, bodyAr: o.body, bodyEn: o.body, link: `/company/approvals?org=${encodeURIComponent(o.orgId)}`, scope: `company:${o.orgId}`, priority: "high", dedupeKey: `approval:${arId}` });
  await audit(tx, { actorUserId: a.user.id, actorRole: actorLabel(a), action: `${o.entityType}.submitApproval`, entityType: o.entityType, entityId: o.entityId, after: { policy: o.policy.id, approvalRequestId: arId, amount: o.amount } });
  return arId;
}

/** Who hears of an approval step: its assigned user or role members, plus the stand-ins of those away. */
async function stepNotifyIds(tx: DbOrTx, orgId: string, step: { userId?: number; orgRole?: string } | undefined) {
  return withStandIns(tx, orgId, step?.userId ? [step.userId] : await approverUserIds(tx, orgId, step?.orgRole ?? "approver"));
}

function sanitizeRequest(r: typeof s.serviceRequests.$inferSelect) {
  const { searchText, ...rest } = r;
  return rest;
}

/** Buyer-facing view of a request (full detail; own or same organization). */
export function buyerView(r: typeof s.serviceRequests.$inferSelect) {
  return sanitizeRequest(r);
}

/** Provider-facing view: NO buyer identity, contact details, private address or hidden budget. */
export type ProviderRequestView = Omit<
  typeof s.serviceRequests.$inferSelect,
  "searchText" | "budget" | "contactName" | "contactPhone" | "contactEmail" | "privateAddress" | "buyerUserId" | "buyerOrgId" | "createdByUserId" | "costCenterId" | "branchId" | "internalRef"
> & {
  budget: (typeof s.serviceRequests.$inferSelect)["budget"] | null;
  contactName: (typeof s.serviceRequests.$inferSelect)["contactName"] | null;
  contactPhone: (typeof s.serviceRequests.$inferSelect)["contactPhone"] | null;
  contactEmail: (typeof s.serviceRequests.$inferSelect)["contactEmail"] | null;
  privateAddress: (typeof s.serviceRequests.$inferSelect)["privateAddress"] | null;
  buyerUserId: null;
  buyerOrgId: (typeof s.serviceRequests.$inferSelect)["buyerOrgId"];
  createdByUserId: number;
  costCenterId: null;
  branchId: null;
  internalRef: null;
};

/** What a provider may see of a request: matched, invited or already quoted. Unverified providers matched on a public request get a preview only. */
export async function providerRequestAccess(d: DbOrTx, a: Actor, r: typeof s.serviceRequests.$inferSelect) {
  const invited = !!a.provider && (await d.select({ id: s.requestInvitations.id }).from(s.requestInvitations).where(and(eq(s.requestInvitations.requestId, r.id), eq(s.requestInvitations.providerUserId, a.user.id)))).length > 0;
  const matches = a.provider && r.status === "published" ? await matchProviders(d, r) : [];
  const pid = a.provider?.id;
  let hit = matches.find((m) => m.profileId === pid);
  let previewOnly = false;
  if (a.provider && !hit && r.status === "published" && r.visibility === "public" && a.provider.status === "active" && a.provider.verificationStatus !== "verified") {
    const md = await loadMatchData(d);
    const pmd: MatchData = { ...md, providers: md.providers.map((p) => p.id === pid ? { ...p, verificationStatus: "verified" } : p) };
    hit = evaluateMatches(pmd, r).find((m) => m.profileId === pid);
    if (hit) previewOnly = true;
  }
  // excluded by the buying company: the request no longer reaches this provider (an offer already sent stays theirs)
  if (pid && r.buyerOrgId && (await excludedProfileIds(d, r.buyerOrgId)).has(pid)) { hit = undefined; previewOnly = false; }
  const anyMine = (await d.select().from(s.quotations).where(and(eq(s.quotations.requestId, r.id), eq(s.quotations.providerUserId, a.user.id))))[0];
  // one offer per person: an offer made from the person's other account (service / merchant) stays there
  const mine = anyMine && anyMine.providerProfileId === pid ? anyMine : undefined;
  const otherAccountOffer = Boolean(anyMine && !mine);
  const excludedHere = Boolean(pid && r.buyerOrgId && !hit && !anyMine && (await excludedProfileIds(d, r.buyerOrgId)).has(pid));
  const canSee = !!a.provider && (Boolean(hit) || Boolean(anyMine) || (invited && !excludedHere));
  return { invited: invited && !excludedHere, previewOnly, hit, mine, canSee, otherAccountOffer };
}

export async function recordRequestView(d: DbOrTx, requestId: string, providerUserId: number) {
  await d.execute(sql`INSERT INTO request_views (id, requestId, providerUserId, firstViewedAt, lastViewedAt) VALUES (${newId()}, ${requestId}, ${providerUserId}, NOW(), NOW()) ON DUPLICATE KEY UPDATE lastViewedAt = NOW()`);
}

export function providerView(r: typeof s.serviceRequests.$inferSelect, revealed = false): ProviderRequestView {
  const { searchText: _st, buyerUserId: _bu, createdByUserId: _cu, costCenterId: _cc, ...rest } = r;
  return {
    ...rest,
    budget: r.budgetVisible || revealed ? r.budget : null,
    contactName: revealed ? r.contactName : null,
    contactPhone: revealed ? r.contactPhone : null,
    contactEmail: revealed ? r.contactEmail : null,
    privateAddress: revealed ? r.privateAddress : null,
    buyerUserId: null,
    buyerOrgId: revealed ? r.buyerOrgId : null,
    createdByUserId: 0,
    costCenterId: null,
    // the company's internal organisation stays inside the company
    branchId: null,
    internalRef: null,
    // which project the materials are for is the provider's business, not the supplier's
    sourcingProjectId: null,
    // which of the client's saved sites stays with the client; of a group request providers know only that it is one
    // (priced per unit), never its join code
    siteId: null,
    groupCode: r.groupCode ? "group" : null,
  };
}

/**
 * MWV-B1 (owner decision, 28 Dec 2026): an account cannot publish the same request again while its identical request
 * is still running (until it is completed, cancelled, expired or closed without award). "The same" = same account
 * (the company, or the person's own requests), same service, same title and the same items and quantities.
 * clientRef stays the silent answer to double clicks of one publish; this is the rule for a second, separate publish.
 */
const RUNNING_REQUEST: RequestStatus[] = ["pending_approval", "published", "closed", "partially_awarded", "awarded", "in_progress", "disputed"];
const norm = (x: string | null | undefined) => (x ?? "").trim().toLowerCase().replace(/\s+/g, " ");
const itemKey = (rows: Array<{ description: string; quantity: string | number }>) => rows.map((r) => `${norm(r.description)}|${Number(r.quantity)}`).sort().join("\n");

/** Serializes publishes of one account (the company row, or the person's own row) until the transaction ends. */
async function lockPublisher(tx: DbOrTx, actor: Actor, buyerOrgId: string | null | undefined) {
  if (buyerOrgId) await tx.execute(sql`SELECT ${s.organizations.id} FROM ${s.organizations} WHERE ${s.organizations.id} = ${buyerOrgId} FOR UPDATE`);
  else await tx.execute(sql`SELECT ${s.users.id} FROM ${s.users} WHERE ${s.users.id} = ${actor.user.id} FOR UPDATE`);
}

/** Refuses the publish when the same account already has the identical request running. */
async function assertNoRunningTwin(tx: DbOrTx, rid: string) {
  const r = (await tx.select().from(s.serviceRequests).where(eq(s.serviceRequests.id, rid)))[0];
  const owner = r.buyerOrgId ? eq(s.serviceRequests.buyerOrgId, r.buyerOrgId) : and(eq(s.serviceRequests.buyerUserId, r.buyerUserId), isNull(s.serviceRequests.buyerOrgId));
  const candidates = (await tx.select({ id: s.serviceRequests.id, requestNo: s.serviceRequests.requestNo, title: s.serviceRequests.title }).from(s.serviceRequests)
    .where(and(owner, r.categoryId ? eq(s.serviceRequests.categoryId, r.categoryId) : isNull(s.serviceRequests.categoryId), inArray(s.serviceRequests.status, RUNNING_REQUEST), sql`${s.serviceRequests.id} <> ${rid}`)))
    .filter((c) => norm(c.title) === norm(r.title));
  if (!candidates.length) return;
  const items = await tx.select({ requestId: s.requestItems.requestId, description: s.requestItems.description, quantity: s.requestItems.quantity }).from(s.requestItems).where(inArray(s.requestItems.requestId, [rid, ...candidates.map((c) => c.id)]));
  const mine = itemKey(items.filter((i) => i.requestId === rid));
  const twin = candidates.find((c) => itemKey(items.filter((i) => i.requestId === c.id)) === mine);
  if (twin) throw new TRPCError({ code: "CONFLICT", message: `You already have this same request running (${twin.requestNo}). Follow it, or change the request; the same request can be published again once that one is completed, cancelled or closed.` });
}

/** The request this buyer already created under the same clientRef (smart request box), if any. */
async function byClientRef(actor: Actor, input: { id?: string; clientRef?: string }) {
  if (!input.clientRef || input.id) return null;
  return (await db().select({ id: s.serviceRequests.id, status: s.serviceRequests.status }).from(s.serviceRequests)
    .where(and(eq(s.serviceRequests.buyerUserId, actor.user.id), eq(s.serviceRequests.clientRef, input.clientRef))).limit(1))[0] ?? null;
}
/** Inside a transaction: the request created under this clientRef has meanwhile left draft (the other click won). */
async function clientRefSettled(tx: DbOrTx, id: string | undefined, clientRef: string | undefined) {
  if (!id || !clientRef) return null;
  const row = (await tx.select({ id: s.serviceRequests.id, status: s.serviceRequests.status, clientRef: s.serviceRequests.clientRef }).from(s.serviceRequests).where(eq(s.serviceRequests.id, id)).for("update"))[0];
  return row && row.clientRef === clientRef && row.status !== "draft" ? row : null;
}
function isDuplicateKey(e: unknown): boolean {
  for (let x: unknown = e, i = 0; x && i < 4; x = (x as { cause?: unknown }).cause, i++) if ((x as { code?: string; errno?: number }).code === "ER_DUP_ENTRY" || (x as { errno?: number }).errno === 1062) return true;
  return false;
}

/**
 * The details of a request as a new draft's input: «request again» and company templates both start from this.
 * Auction/sealed requests come back as an RFQ, a past start date is dropped and offers close in 7 days.
 */
export async function requestCopyInput(d: DbOrTx, r: typeof s.serviceRequests.$inferSelect): Promise<SaveRequestInput> {
  const pastStart = r.startDate && new Date(r.startDate).getTime() < Date.now();
  const items = await d.select().from(s.requestItems).where(eq(s.requestItems.requestId, r.id)).orderBy(asc(s.requestItems.sortOrder));
  const fv = await d.select().from(s.requestFieldValues).where(eq(s.requestFieldValues.requestId, r.id));
  return {
    title: r.title.slice(0, 300), description: r.description ?? "", categoryId: r.categoryId ?? "", requestType: (isChoosableRequestType(r.requestType) ? r.requestType : "service") as never, competitionMode: "rfq",
    currency: r.currency, budget: r.budget ?? undefined, budgetVisible: r.budgetVisible, emirateCode: r.emirateCode ?? undefined, city: r.city ?? undefined, area: r.area ?? undefined,
    privateAddress: (r.privateAddress as { line1: string; notes?: string } | null) ?? undefined, executionMode: r.executionMode as never, urgency: r.urgency as never, startDate: pastStart ? undefined : r.startDate ?? undefined,
    quotesDeadline: new Date(Date.now() + 7 * 86400_000), warrantyMonths: r.warrantyMonths ?? undefined, paymentTerms: r.paymentTerms ?? undefined, paymentPlan: (r.paymentPlan as never) ?? undefined, siteVisitRequired: r.siteVisitRequired,
    visitWindow: r.visitWindow ?? undefined, allowPartialAward: r.allowPartialAward, visibility: r.visibility as never, buyerOrgId: r.buyerOrgId ?? undefined, branchId: r.branchId ?? undefined, costCenterId: r.costCenterId ?? undefined, internalRef: r.internalRef ?? undefined,
    items: items.map((it) => ({ description: it.description, specs: it.specs ?? undefined, quantity: it.quantity, unit: it.unit ?? undefined, alternativesAllowed: it.alternativesAllowed, isMandatory: it.isMandatory, rentalPeriodValue: it.rentalPeriodValue ?? undefined, rentalPeriodUnit: (it.rentalPeriodUnit as never) ?? undefined, sortOrder: it.sortOrder })),
    fieldValues: fv.map((v) => ({ fieldId: v.fieldId, value: v.value })), invitedUserIds: [], attachmentIds: [], sourceTemplateId: r.id,
    // the same saved site; never urgent again (its hours are long gone)
    siteId: r.siteId ?? undefined, emergency: false,
  };
}

/** Temporary request number held until `assignRequestNo` runs at the end of the same transaction; never seen outside it. */
const tempRequestNo = tempDocNo;

/**
 * Gives a request created with `deferNo` its real, gap-free LAB-REQ number, and puts it in the snapshot taken meanwhile.
 * Call it as the LAST step of the transaction: the counter row is shared by every account, and its lock is held until
 * commit, so taking the number last keeps that wait to the commit itself (PERF-LOAD: publishes from different accounts
 * queued behind one another's matching and notifications, up to the 50 s lock timeout).
 */
export async function assignRequestNo(tx: DbOrTx, requestId: string): Promise<string> {
  const requestNo = await nextDocNo(tx, "LAB-REQ");
  await tx.update(s.serviceRequests).set({ requestNo }).where(and(eq(s.serviceRequests.id, requestId), eq(s.serviceRequests.requestNo, tempRequestNo(requestId))));
  await tx.execute(sql`UPDATE request_versions SET snapshot = JSON_SET(snapshot, '$.request.requestNo', ${requestNo}) WHERE requestId = ${requestId} AND JSON_UNQUOTE(JSON_EXTRACT(snapshot, '$.request.requestNo')) = ${tempRequestNo(requestId)}`);
  return requestNo;
}

export async function saveInto(tx: DbOrTx, actor: Actor, input: SaveRequestInput, status: "draft" | "pending_approval" | "published" | "closed", mode: "create" | "update", opts: { deferNo?: boolean } = {}): Promise<{ id: string; status: string }> {
  // the kind decides the engine type (purchase with installation runs as a supply, an integrated project as a service…)
  if (input.requestKind) input = { ...input, requestType: typeForKind(input.requestKind) };
  // a service listed under two parents (catalog link) is stored on its canonical service, so matching and reports see one service
  input = { ...input, categoryId: await canonicalId(tx, input.categoryId) };
  const { cat } = await loadCategoryChain(tx, input.categoryId);
  await validateFieldValues(tx, input.categoryId, input.fieldValues);
  // a tender fixes its own competition (sealed), visibility (from its participation method) and company
  const tender = input.id ? await tenderFor(tx, input.id) : null;
  if (tender) {
    input = { ...input, competitionMode: "sealed", visibility: tender.participation === "invite" ? "invited" : "public", buyerOrgId: tender.orgId, auction: undefined };
    if (status !== "draft") await assertTenderPublishable(tx, tender, input);
  }
  if (input.quotesDeadline <= new Date() && status !== "draft") throw badRequest("The offers deadline must be in the future");
  // a saved site fills the place of the request (the street address stays private, like one typed by hand)
  if (input.siteId) {
    if (input.buyerOrgId) throw badRequest("A company request uses one of the company's branches as its site");
    const site = await ownSite(tx, actor, input.siteId);
    input = {
      ...input,
      emirateCode: input.emirateCode || site.emirateCode || undefined, city: input.city || site.city || undefined, area: input.area || site.area || undefined,
      privateAddress: input.privateAddress ?? (site.addressLine ? { line1: site.addressLine } : undefined),
    };
  }
  if (input.emergency) input = { ...input, urgency: "high" };
  if (input.emergency && status !== "draft") assertEmergencyRequest(input);
  // payment schedule: shares only (the price is not known yet); an auction has one work stage, so no item stages
  let paymentPlan: PaymentPlan | null = null;
  if (input.paymentPlan) {
    const problems = planProblems(input.paymentPlan, { itemNos: input.items.map((_, i) => i + 1), allowAmounts: false, allowMilestones: input.competitionMode !== "auction", today: status === "draft" ? undefined : uaeDay(new Date()) });
    if (problems.length) throw badRequest(problems[0]);
    paymentPlan = normalizePlan(input.paymentPlan);
  }
  if (input.visibility === "invited" && input.invitedUserIds.length === 0 && status !== "draft") throw badRequest("Add at least one invited provider");
  if (input.buyerOrgId) requireOrgCap(actor, input.buyerOrgId, status === "published" ? "request.publish" : "request.create");
  if (input.buyerOrgId && status !== "draft") await assertOrgMayPublish(tx, input.buyerOrgId, input.id);
  const placement = await companyPlacement(tx, input);
  if (!input.buyerOrgId && status !== "draft") assertPersonalRunning(actor);
  if (input.invitedUserIds.length) {
    // Invitations go only to providers the buyer (or their company) has actually contracted with: no cold-calling arbitrary accounts.
    const partners = await contractPartnerIds(tx, actor);
    // a company may also invite providers it prequalified in its earlier tenders
    if (tender) for (const u of await tenderQualifiedProviders(tx, tender.orgId)) partners.add(u);
    if (input.invitedUserIds.some((u) => u !== actor.user.id && !partners.has(u))) throw badRequest("You can only invite providers you have worked with");
  }
  if (input.competitionMode === "auction") {
    if (!input.auction) throw badRequest("Auction rules are required for reverse auctions");
    if (status !== "draft") {
      const a = input.auction;
      if (a.endAt <= a.startAt) throw badRequest("Auction end must be after start");
      if (a.startAt < new Date(Date.now() - 60_000) && a.startAt > input.quotesDeadline) throw badRequest("Auction start is invalid");
      if (a.decrementValue === "0") throw badRequest("Minimum decrement must be > 0");
      if (a.maxBid && a.minBid && Number(a.maxBid) < Number(a.minBid)) throw badRequest("max bid must be ≥ min bid");
    }
  }
  const titleHit = filterContactInfo(input.title);
  const descHit = filterContactInfo(input.description);
  const criteria = input.evaluationCriteria?.length ? input.evaluationCriteria : DEFAULT_EVALUATION;
  const wSum = criteria.reduce((a, c) => a + c.weight, 0);
  if (wSum <= 0) throw badRequest("Evaluation weights must be > 0");
  const searchText = buildSearchText({ title: titleHit.clean, description: descHit.clean, cat });

  if (input.sourcingProjectId) {
    if (mode === "create") {
      const p = await assertSourcingProject(tx, actor, input.sourcingProjectId);
      // suppliers must not learn which project (and so which client) the materials are for
      const text = `${input.title} ${input.description} ${input.items.map((i) => i.description).join(" ")}`.toLowerCase();
      if (text.includes(p.projectNo.toLowerCase()) || text.includes(p.title.toLowerCase())) throw badRequest("Remove the project number or name: suppliers must not know which project the materials are for");
    }
    if (input.buyerOrgId) throw badRequest("A materials request for your project is made in your own name, not a company workspace");
    // materials (supply / rental) go to merchants; a part of the work (service) goes to other providers — subcontracting
    if (!["supply", "rental", "service"].includes(input.requestType)) throw badRequest("A request for your project is for materials (supply or rental) or a part of the work (service)");
    if (input.competitionMode === "auction" && input.requestType === "service") throw badRequest("Subcontracting takes ordinary offers");
  }
  let id = input.id ?? null;
  if (mode === "create") {
    if (id) throw badRequest("Unknown request id");
    if (!requestTypeAllowed(input.requestType)) throw badRequest("Choose a request type: service, recurring service, supply or rental");
    id = newId();
    // deferNo: the caller takes the real number with assignRequestNo as its last step
    const requestNo = opts.deferNo ? tempRequestNo(id) : await nextDocNo(tx, "LAB-REQ");
    await tx.insert(s.serviceRequests).values({
      id, requestNo, buyerUserId: actor.user.id, buyerOrgId: input.buyerOrgId ?? null, ...placement,
      title: titleHit.clean, description: descHit.clean, categoryId: input.categoryId, requestType: input.requestType, requestKind: input.requestKind ?? null, competitionMode: input.competitionMode,
      status, version: 1, currency: input.currency, budget: input.budget ?? null, budgetVisible: input.budgetVisible,
      emirateCode: input.emirateCode ?? null, city: input.city ?? null, area: input.area ?? null, privateAddress: input.privateAddress ?? null,
      executionMode: input.executionMode, urgency: input.urgency, startDate: input.startDate ?? null, quotesDeadline: input.quotesDeadline,
      warrantyMonths: input.warrantyMonths ?? null, paymentTerms: input.paymentTerms ?? null, paymentPlan, siteVisitRequired: input.siteVisitRequired, visitWindow: input.visitWindow ?? null,
      evaluationCriteria: { criteria }, allowPartialAward: input.allowPartialAward, visibility: input.visibility,
      contactName: input.contact?.name ?? actor.buyerProfile?.fullName ?? actor.user.name ?? null, contactPhone: input.contact?.phone ?? actor.buyerProfile?.phone ?? null, contactEmail: input.contact?.email ?? actor.user.email ?? null,
      searchText, createdByUserId: actor.user.id, publishedAt: null, sourceTemplateId: input.sourceTemplateId ?? null,
      sourcingProjectId: input.sourcingProjectId ?? null, clientRef: input.clientRef ?? null,
      siteId: input.siteId ?? null, emergency: input.emergency ?? false,
    });
  } else {
    // row lock: two saves of the same request (double click, retry) run one after the other, never interleaved
    const existing = (await tx.select().from(s.serviceRequests).where(eq(s.serviceRequests.id, input.id!)).for("update"))[0];
    if (!existing) throw notFound("Request");
    assertOwnerOrOrg(actor, existing, "request.publish");
    // a group request: at publish its one line counts everyone's units, and the organizer's own address is the request's
    if (existing.groupCode && status !== "draft") {
      if (input.buyerOrgId) throw badRequest("A group request is made from a personal account");
      if (input.competitionMode !== "rfq" || input.emergency) throw badRequest("A group request takes ordinary offers");
      // the line counts everyone who joined so far (the organizer alone is fine); joining stays open until offers close
      input = { ...input, items: await groupItemsAtPublish(tx, existing, input.items, input.allowPartialAward) };
      await tx.update(s.requestGroupMembers).set({ privateAddress: (input.privateAddress ?? null) as object | null }).where(and(eq(s.requestGroupMembers.requestId, existing.id), eq(s.requestGroupMembers.userId, existing.buyerUserId)));
      await tx.update(s.serviceRequests).set({ groupAutoPublishAt: null }).where(eq(s.serviceRequests.id, existing.id));
    }
    if (tender && existing.status === "published") throw badRequest("A published tender is changed through official addenda, not by editing it");
    // an older request may keep the label it was created with; switching to one of those labels is not offered any more
    if (!requestTypeAllowed(input.requestType, existing.requestType)) throw badRequest("Choose a request type: service, recurring service, supply or rental");
    if (existing.status !== "draft" && existing.status !== "pending_approval" && existing.status !== "published" && existing.status !== "closed" && existing.status !== "no_award" && existing.status !== "expired") {
      throw badRequest(`Cannot edit a request in status "${existing.status}"`);
    }
    // published → published is an in-place edit, not a transition (asserting it made every edit of a live request fail with a 500)
    if (existing.status !== "draft" && existing.status !== status && status === "published") {
      try {
        assertTransition(REQUEST_SM, existing.status as never, "published", actorType(actor));
      } catch (e) {
        if (e instanceof TransitionError) throw badRequest(e.message);
        throw e;
      }
    }
    const wasPublished = existing.status !== "draft" && existing.status !== "pending_approval";
    // Providers priced against the announced competition mode; switching it (e.g. sealed → rfq) would also bypass sealed masking.
    if (wasPublished && input.competitionMode !== existing.competitionMode) throw badRequest("The competition mode cannot be changed after publishing. Create a new request instead.");
    // Once sealed bids are open the buyer has seen every price: re-opening the same request would be an unfair second round.
    // (an edit of a closed request re-opens it: updatePublished passes "closed" and moves it to published after the save)
    if (wasPublished && existing.competitionMode === "sealed" && sealedBidsOpen(existing)) throw badRequest("Sealed bids are already open; this request cannot be re-opened. Create a new request instead.");
    await tx.update(s.serviceRequests).set({
      title: titleHit.clean, description: descHit.clean, categoryId: input.categoryId, requestType: input.requestType, ...(input.requestKind !== undefined ? { requestKind: input.requestKind } : {}), competitionMode: input.competitionMode,
      currency: input.currency, budget: input.budget ?? null, budgetVisible: input.budgetVisible, emirateCode: input.emirateCode ?? null, city: input.city ?? null, area: input.area ?? null,
      privateAddress: input.privateAddress ?? null, executionMode: input.executionMode, urgency: input.urgency, startDate: input.startDate ?? null, quotesDeadline: input.quotesDeadline,
      warrantyMonths: input.warrantyMonths ?? null, paymentTerms: input.paymentTerms ?? null, paymentPlan: input.paymentPlan === undefined ? existing.paymentPlan : paymentPlan, siteVisitRequired: input.siteVisitRequired, visitWindow: input.visitWindow ?? null,
      evaluationCriteria: { criteria }, allowPartialAward: input.allowPartialAward, visibility: input.visibility, contactName: input.contact?.name ?? existing.contactName, contactPhone: input.contact?.phone ?? existing.contactPhone, contactEmail: input.contact?.email ?? existing.contactEmail,
      searchText, ...placement, status,
      siteId: input.siteId === undefined ? existing.siteId : input.siteId, emergency: input.emergency ?? existing.emergency,
    }).where(eq(s.serviceRequests.id, existing.id));
    await tx.delete(s.requestItems).where(eq(s.requestItems.requestId, existing.id));
    await tx.delete(s.requestFieldValues).where(eq(s.requestFieldValues.requestId, existing.id));
    await tx.delete(s.requestInvitations).where(eq(s.requestInvitations.requestId, existing.id));
  }
  const rid = id!;
  for (const [i, it] of input.items.entries()) {
    await tx.insert(s.requestItems).values({ id: newId(), requestId: rid, itemNo: i + 1, description: it.description, specs: it.specs ?? null, quantity: it.quantity, unit: it.unit ?? null, deliveryDate: it.deliveryDate ?? null, alternativesAllowed: it.alternativesAllowed, isMandatory: it.isMandatory, rentalPeriodValue: it.rentalPeriodValue ?? null, rentalPeriodUnit: it.rentalPeriodUnit ?? null, sortOrder: it.sortOrder || i });
  }
  for (const v of input.fieldValues) await tx.insert(s.requestFieldValues).values({ id: newId(), requestId: rid, fieldId: v.fieldId, value: v.value as object });
  await assertInviteesAllowed(tx, input.buyerOrgId, input.invitedUserIds.filter((u) => u !== actor.user.id));
  for (const u of [...new Set(input.invitedUserIds)]) {
    if (u === actor.user.id) continue;
    await tx.insert(s.requestInvitations).values({ id: newId(), requestId: rid, providerUserId: u, invitedByUserId: actor.user.id });
  }
  if (input.attachmentIds.length) {
    const att = await tx.select().from(s.attachments).where(inArray(s.attachments.id, input.attachmentIds));
    for (const a of att) {
      if (a.ownerUserId !== actor.user.id) throw forbidden("Attachment does not belong to you");
      if (a.requestId && a.requestId !== rid) throw badRequest("Attachment already linked to another request");
      await tx.update(s.attachments).set({ requestId: rid }).where(eq(s.attachments.id, a.id));
    }
  }
  if (input.auction) {
    const a = input.auction;
    const ex = await tx.select().from(s.auctions).where(eq(s.auctions.requestId, rid));
    const vals = { status: "scheduled" as const, startAt: a.startAt, endAt: a.endAt, currency: input.currency, decrementType: a.decrementType, decrementValue: a.decrementValue, minBid: a.minBid ?? null, maxBid: a.maxBid ?? null, antiSnipeEnabled: a.antiSnipeEnabled, antiSnipeWindowSec: a.antiSnipeWindowSec, antiSnipeExtendSec: a.antiSnipeExtendSec, maxExtensions: a.maxExtensions, showBestPrice: a.showBestPrice, rulesText: a.rulesText ?? null };
    if (ex[0]) {
      const active = ex[0].status === "running";
      if (active) throw badRequest("Auction rules cannot be changed while it is running");
      await tx.update(s.auctions).set({ ...vals, version: ex[0].version + 1 }).where(eq(s.auctions.id, ex[0].id));
    } else await tx.insert(s.auctions).values({ id: newId(), auctionNo: await nextDocNo(tx, "LAB-AUC"), requestId: rid, ...vals });
  }
  return { id: rid, status };
}

function actorType(a: Actor): SMActor {
  return "buyer";
}

/**
 * Where a company request belongs inside the company: its branch, cost center and the company's own reference.
 * Each must be the company's own; a branch or cost center taken out of use is refused for a new choice but stays on a
 * request that already had it. A personal request has none of them.
 */
async function companyPlacement(tx: DbOrTx, given: { id?: string; buyerOrgId?: string; branchId?: string; costCenterId?: string; internalRef?: string }) {
  if (!given.buyerOrgId) return { branchId: null, costCenterId: null, internalRef: null };
  const orgId: string = given.buyerOrgId;
  let input = given;
  const prev = input.id ? (await tx.select({ branchId: s.serviceRequests.branchId, costCenterId: s.serviceRequests.costCenterId, internalRef: s.serviceRequests.internalRef, buyerOrgId: s.serviceRequests.buyerOrgId }).from(s.serviceRequests).where(eq(s.serviceRequests.id, input.id)).limit(1))[0] : undefined;
  // a field left out keeps what the request had (a form that does not show it must not wipe it); an empty value clears it
  const sameOrg = prev?.buyerOrgId === input.buyerOrgId;
  input = {
    ...input,
    branchId: input.branchId === undefined && sameOrg ? prev?.branchId ?? undefined : input.branchId,
    costCenterId: input.costCenterId === undefined && sameOrg ? prev?.costCenterId ?? undefined : input.costCenterId,
    internalRef: input.internalRef === undefined && sameOrg ? prev?.internalRef ?? undefined : input.internalRef,
  };
  let branchId: string | null = null;
  if (input.branchId) {
    const b = (await tx.select().from(s.branches).where(and(eq(s.branches.id, input.branchId), eq(s.branches.orgId, orgId))).limit(1))[0];
    if (!b) throw badRequest("Choose one of your company's branches");
    if (!b.isActive && prev?.branchId !== b.id) throw badRequest("This branch is no longer in use");
    branchId = b.id;
  }
  let costCenterId: string | null = null;
  if (input.costCenterId) {
    const c = (await tx.select().from(s.costCenters).where(and(eq(s.costCenters.id, input.costCenterId), eq(s.costCenters.orgId, orgId))).limit(1))[0];
    if (!c) throw badRequest("Choose one of your company's cost centers");
    if (!c.isActive && prev?.costCenterId !== c.id) throw badRequest("This cost center is no longer in use");
    if (c.branchId && branchId && c.branchId !== branchId) throw badRequest("This cost center belongs to another branch");
    costCenterId = c.id;
    if (!branchId && c.branchId) branchId = c.branchId;
  }
  const ref = input.internalRef?.trim();
  return { branchId, costCenterId, internalRef: ref ? ref : null };
}

function assertOwnerOrOrg(actor: Actor, r: typeof s.serviceRequests.$inferSelect, cap: "request.publish" | "request.cancel" | "request.create") {
  if (r.buyerUserId === actor.user.id) return;
  if (r.buyerOrgId) {
    const m = orgMembership(actor, r.buyerOrgId);
    if (m) {
      requireOrgCap(actor, r.buyerOrgId, cap);
      return;
    }
  }
  throw notFound("Request");
}

/** The tabs of «طلباتي» as SQL over service_requests (shared/dealGroups REQUEST_TABS); the five tabs do not overlap. */
function myRequestGroups() {
  const hasOffers = sql`EXISTS (SELECT 1 FROM quotations q WHERE q.requestId = ${s.serviceRequests.id} AND q.status IN ('submitted','revised','shortlisted'))`;
  const st = s.serviceRequests.status;
  return {
    drafts: sql`${st} IN ('draft','pending_approval')`,
    // published and still without an offer in play
    published: sql`(${st} = 'published' AND NOT ${hasOffers})`,
    // published and receiving offers
    receiving: sql`(${st} = 'published' AND ${hasOffers})`,
    // offers closed and waiting for the decision, or part of the request still to award (partial award)
    evaluating: sql`${st} IN ('closed','partially_awarded')`,
    // the requests cycle is over: awarded (followed in «المشاريع»), cancelled, expired or closed without award
    ended: sql`${st} IN ('awarded','in_progress','completed','disputed','cancelled','expired','no_award')`,
  };
}

export const requestRouter = router({
  saveDraft: actorProcedure.input(saveInput.omit({ id: true }).extend({ id: z.string().max(26).optional() })).mutation(async ({ ctx, input }) => {
    rateLimit(`req-save:${ctx.actor.user.id}`, 120, 60_000);
    const prior = await byClientRef(ctx.actor, input);
    if (prior && prior.status !== "draft") return { id: prior.id, status: prior.status }; // already sent on: never reverted to a draft
    const withId = prior ? { ...input, id: prior.id } : input;
    try {
      return await db().transaction(async (tx) => {
        const settled = prior ? await clientRefSettled(tx, prior.id, input.clientRef) : null;
        if (settled) return { id: settled.id, status: settled.status };
        return saveInto(tx, ctx.actor, withId, "draft", withId.id ? "update" : "create");
      });
    } catch (e) {
      const raced = isDuplicateKey(e) ? await byClientRef(ctx.actor, { clientRef: input.clientRef }) : null;
      if (raced) return { id: raced.id, status: raced.status };
      throw e;
    }
  }),

  publish: actorProcedure.input(saveInput.omit({ id: true }).extend({ id: z.string().max(26).optional() })).mutation(async ({ ctx, input }) => {
    const a = ctx.actor;
    rateLimit(`req-publish:${a.user.id}`, 20, 3600_000);
    if (a.user.status !== "active") throw forbidden("Account is not active");
    const prior = await byClientRef(a, input);
    // a second click or a retry after the first publish went through: the same request, nothing published twice
    if (prior && prior.status !== "draft") return { id: prior.id, status: prior.status, needsApproval: prior.status === "pending_approval", duplicate: true };
    const ref = { clientRef: input.clientRef };
    if (prior) input = { ...input, id: prior.id };
    const d = db();
    const result = await d.transaction(async (tx) => {
      // first statement of the transaction: publishes of one account run one after another (MWV-B1)
      await lockPublisher(tx, a, input.buyerOrgId);
      const settled = prior ? await clientRefSettled(tx, prior.id, ref.clientRef) : null;
      if (settled) return { id: settled.id, status: settled.status, needsApproval: settled.status === "pending_approval", duplicate: true };
      // decide approval requirement first (draft is saved as pending_approval if needed)
      const needsApproval = input.buyerOrgId ? await findApprovalPolicy(tx, input.buyerOrgId, input.budget ?? null) : null;
      const targetStatus = needsApproval ? "pending_approval" : "published";
      const creating = !input.id;
      const saved = await saveInto(tx, a, input, targetStatus, creating ? "create" : "update", { deferNo: creating });
      const rid = saved.id;
      await assertNoRunningTwin(tx, rid);
      const existing = (await tx.select().from(s.serviceRequests).where(eq(s.serviceRequests.id, rid)))[0];
      // snapshot version
      const full = await snapshotRequest(tx, rid);
      await tx.insert(s.requestVersions).values({ id: newId(), requestId: rid, version: existing.version, snapshot: full, changedByUserId: a.user.id, changeSummary: "Initial version", isMaterial: true });
          if (needsApproval) {
        const steps = (needsApproval.steps as Array<{ step: number; orgRole: string; userId?: number; slaHours?: number }>).sort((x, y) => x.step - y.step);
        const arId = newId();
        await tx.insert(s.approvalRequests).values({ id: arId, orgId: input.buyerOrgId!, entityType: "service_request", entityId: rid, policyId: needsApproval.id, status: "pending", requestedByUserId: a.user.id, currentStep: 1, amount: input.budget ?? null, note: "Request awaiting internal approval" });
        const approvers = await stepNotifyIds(tx, input.buyerOrgId!, steps[0]);
        await notify(tx, approvers, { type: "approval.needed", titleAr: "طلب بانتظار موافقتك", titleEn: "Request awaiting your approval", bodyAr: input.title, bodyEn: input.title, link: `/app/requests/${rid}`, priority: "high", dedupeKey: `approval:${arId}` });
        await audit(tx, { actorUserId: a.user.id, actorRole: actorLabel(a), action: "request.submitApproval", entityType: "service_request", entityId: rid, after: { policy: needsApproval.id } });
      } else {
        await finalizePublish(tx, a, rid, existing.visibility === "public" ? "public" : existing.visibility);
      }
      // last step: the shared number counter is locked only from here to the commit
      if (creating) await assignRequestNo(tx, rid);
      return { id: rid, status: targetStatus, needsApproval: Boolean(needsApproval) };
    }).catch(async (e) => {
      const raced = isDuplicateKey(e) ? await byClientRef(a, ref) : null; // two clicks raced: the other one created it
      if (raced) return { id: raced.id, status: raced.status, needsApproval: raced.status === "pending_approval", duplicate: true };
      throw e;
    });
    return result;
  }),

  /** Save changes to a published request (creates a new version; material changes require reconfirmation). */
  updatePublished: actorProcedure.input(saveInput.extend({ id: z.string().max(26), changeSummary: z.string().min(3).max(500) })).mutation(async ({ ctx, input }) => {
    const a = ctx.actor;
    const d = db();
    const out = await d.transaction(async (tx) => {
      const existing = (await tx.select().from(s.serviceRequests).where(eq(s.serviceRequests.id, input.id)))[0];
      if (!existing) throw notFound("Request");
      assertOwnerOrOrg(a, existing, "request.publish");
      if (!["published", "closed"].includes(existing.status)) throw badRequest("Only published or closed requests can be edited");
      const materialChanged = MATERIAL_FIELDS.some((f) => {
        const before = (existing as Record<string, unknown>)[f];
        const after = (input as Record<string, unknown>)[f];
        if (f === "quotesDeadline") return new Date(String(before)).getTime() !== new Date(String(after ?? before)).getTime();
        if (f === "budget") return (before ?? null) !== (after ?? null);
        return (before ?? null) !== (after ?? null);
      }) || (input.paymentPlan !== undefined && !samePlan(existing.paymentPlan as PaymentPlan | null, input.paymentPlan ? normalizePlan(input.paymentPlan) : null));
      const prev = existing.version;
      // the save keeps the status; reopening a closed request is the state machine's move below (R5-N1)
      const saved = await saveInto(tx, a, input, existing.status as "published" | "draft" | "closed", "update");
      const newVersion = prev + 1;
      // a request closed for evaluation goes back to receiving offers when edited (REQUEST_SM closed → published)
      if (existing.status === "closed") await moveStatus(tx, { sm: REQUEST_SM, table: s.serviceRequests, entityType: "service_request", id: input.id, from: "closed", to: "published", by: "buyer", actorUserId: a.user.id, requestId: input.id, set: { version: newVersion, closedAt: null } });
      else await tx.update(s.serviceRequests).set({ version: newVersion }).where(eq(s.serviceRequests.id, input.id));
      const snap = await snapshotRequest(tx, input.id);
      await tx.insert(s.requestVersions).values({ id: newId(), requestId: input.id, version: newVersion, snapshot: snap, changedByUserId: a.user.id, changeSummary: input.changeSummary, isMaterial: materialChanged });
      if (materialChanged) {
        const qs = await tx.select({ u: s.quotations.providerUserId }).from(s.quotations).where(and(eq(s.quotations.requestId, input.id), sql`${s.quotations.status} IN ('submitted','revised','shortlisted')`));
        await tx.update(s.quotations).set({ needsReconfirmation: true }).where(and(eq(s.quotations.requestId, input.id), sql`${s.quotations.status} IN ('submitted','revised','shortlisted')`));
        await notify(tx, qs.map((q) => q.u), { type: "request.changed", titleAr: "تعديل جوهري على الطلب", titleEn: "Material change to a request", bodyAr: `طلب ${existing.requestNo} تغيّر — يلزم إعادة تأكيد عرضك.`, bodyEn: `Request ${existing.requestNo} changed — please re-confirm your offer.`, link: `/provider/opportunities/${input.id}`, priority: "high", dedupeKey: `reqchg:${input.id}:${newVersion}` });
        await audit(tx, { actorUserId: a.user.id, actorRole: actorLabel(a), action: "request.materialChange", entityType: "service_request", entityId: input.id, reason: input.changeSummary, before: { version: prev }, after: { version: newVersion } });
      } else {
        await audit(tx, { actorUserId: a.user.id, actorRole: actorLabel(a), action: "request.update", entityType: "service_request", entityId: input.id, reason: input.changeSummary, before: { version: prev }, after: { version: newVersion } });
      }
      return { ok: true, version: newVersion, materialChanged, status: existing.status === "closed" ? "published" : saved.status };
    });
    return out;
  }),

  /**
   * One click: move the offers deadline later by 3, 7 or 14 days. A request that closed with no offer re-opens and its
   * matching providers hear about it again. Not for auctions and tenders (their own timing rules apply). Existing
   * offers stay valid: a later deadline asks nothing new of them.
   */
  /** What publishing this company request will do, by the same rule publish uses: go out now, or wait for these approvers. */
  approvalPreview: actorProcedure.input(z.object({ orgId: z.string().max(26), budget: z.string().regex(/^\d{1,14}(\.\d{1,4})?$/).nullable().optional() })).query(async ({ ctx, input }) => {
    if (!orgMembership(ctx.actor, input.orgId)) throw notFound("Organization");
    const d = db();
    const policy = await findApprovalPolicy(d, input.orgId, input.budget ?? null);
    if (!policy) return { needed: false as const, policyName: null, steps: [] as Array<{ step: number; orgRole: string; approvers: string[] }> };
    const raw = (policy.steps as Array<{ step: number; orgRole: string; userId?: number }>).slice().sort((x, y) => x.step - y.step);
    const steps = await Promise.all(raw.map(async (st) => {
      const ids = st.userId ? [st.userId] : await approverUserIds(d, input.orgId, st.orgRole);
      const names = ids.length ? (await d.select({ name: s.users.name }).from(s.users).where(inArray(s.users.id, ids.slice(0, 5)))).map((u) => u.name || "—") : [];
      return { step: st.step, orgRole: st.orgRole, approvers: names };
    }));
    return { needed: true as const, policyName: policy.name, steps };
  }),

  extendDeadline: actorProcedure.input(z.object({ id: z.string().max(26), days: z.union([z.literal(3), z.literal(7), z.literal(14)]) })).mutation(async ({ ctx, input }) => {
    const a = ctx.actor;
    return db().transaction(async (tx) => {
      const r = (await tx.select().from(s.serviceRequests).where(eq(s.serviceRequests.id, input.id)).limit(1).for("update"))[0];
      if (!r) throw notFound("Request");
      assertOwnerOrOrg(a, r, "request.publish");
      if (r.competitionMode === "auction") throw badRequest("Auctions keep their own timing: edit the auction instead");
      if ((await tx.select({ id: s.tenders.id }).from(s.tenders).where(eq(s.tenders.requestId, r.id)).limit(1)).length) throw badRequest("Tenders keep their own timing: use an addendum instead");
      const offers = Number(((await tx.execute(sql`SELECT COUNT(*) c FROM quotations WHERE requestId = ${r.id} AND status NOT IN ('draft','withdrawn')`)) as unknown as [Array<{ c: number }>])[0][0]?.c ?? 0);
      const reopen = r.status === "closed";
      // E2E-F1: a request whose award was cancelled before signing can also be re-opened with a new deadline
      // loaded here: awardRecovery reaches deals, which registers on this module (no import cycle at load time)
      const { recoveryState, restoreOffersTx } = await import("./awardRecovery");
      const recovery = reopen && offers > 0 ? await recoveryState(tx, r.id) : null;
      const afterCancel = !!recovery?.deciding && recovery.canReopen;
      if (!(r.status === "published" || (reopen && (offers === 0 || afterCancel)))) throw badRequest("Only an open request, one that closed with no offer, or one whose award was cancelled can be extended");
      // the providers whose offers lost to the cancelled award are the eligible participants: their offers come back
      // so they can revise or withdraw, and each hears only about their own offer (withdrawn/excluded ones stay out)
      if (afterCancel && recovery!.restorable.length) await restoreOffersTx(tx, a, r.id, recovery!.restorable.map((o) => o.id), "Request re-opened with a new deadline after the award was cancelled");
      const from = Math.max(Date.now(), new Date(r.quotesDeadline).getTime());
      const deadline = new Date(from + input.days * 86400_000);
      const version = r.version + 1;
      if (reopen) await moveStatus(tx, { sm: REQUEST_SM, table: s.serviceRequests, entityType: "service_request", id: r.id, from: "closed", to: "published", by: "buyer", actorUserId: a.user.id, requestId: r.id, set: { quotesDeadline: deadline, version, closedAt: null } });
      else await tx.update(s.serviceRequests).set({ quotesDeadline: deadline, version }).where(eq(s.serviceRequests.id, r.id));
      await tx.insert(s.requestVersions).values({ id: newId(), requestId: r.id, version, snapshot: await snapshotRequest(tx, r.id), changedByUserId: a.user.id, changeSummary: `Offers deadline extended by ${input.days} days`, isMaterial: false });
      await audit(tx, { actorUserId: a.user.id, actorRole: actorLabel(a), action: "request.extend", entityType: "service_request", entityId: r.id, requestId: r.id, before: { quotesDeadline: r.quotesDeadline, status: r.status }, after: { quotesDeadline: deadline, status: reopen ? "published" : r.status } });
      if (reopen || offers === 0) {
        const matched = await matchProviders(tx, { ...r, status: "published" } as never);
        await notifyMatched(tx, matched, r.id, {
          type: "request.extended",
          titleAr: reopen ? "أُعيد فتح فرصة مطابقة لك" : "مُدّد موعد فرصة مطابقة لك", titleEn: reopen ? "A matching opportunity re-opened" : "A matching opportunity was extended",
          bodyAr: `${r.title.slice(0, 100)} · تستقبل العروض حتى ${deadline.toISOString().slice(0, 10)}`, bodyEn: `${r.title.slice(0, 100)} · offers until ${deadline.toISOString().slice(0, 10)}`,
          dedupeKey: `extend:${r.id}:${version}`,
        });
      }
      return { ok: true, quotesDeadline: deadline, reopened: reopen };
    });
  }),

  cancel: actorProcedure.input(z.object({ id: z.string().max(26), reason: z.string().min(3).max(400) })).mutation(async ({ ctx, input }) => {
    const a = ctx.actor;
    const d = db();
    await d.transaction((tx) => cancelRequestTx(tx, a, input.id, input.reason));
    return { ok: true };
  }),

  /** List requests the actor owns (or the org owns). */
  mine: actorProcedure.input(pageInput.extend({ status: z.string().max(30).optional(), orgId: z.string().max(26).optional(), categoryId: z.string().max(26).optional(), mode: z.enum(["rfq", "auction", "sealed"]).optional(), q: z.string().max(120).optional(), account: accountInput, createdByMe: z.boolean().optional(),
    /** a tab of "my requests": what needs the buyer's decision, open, in progress, drafts, ended */
    group: z.enum([...REQUEST_TABS, ...(Object.keys(LEGACY_REQUEST_TAB) as ["decide", "open", "progress"])]).optional(),
    requestType: z.enum(REQUEST_TYPES as unknown as [string, ...string[]]).optional(),
    emirateCode: z.string().max(10).optional(),
    branchId: z.string().max(26).optional(),
    costCenterId: z.string().max(26).optional(),
  })).query(async ({ ctx, input }) => {
    const a = ctx.actor;
    const d = db();
    const orgIds = a.memberships.map((m) => m.orgId);
    const conds = [orgIds.length ? or(eq(s.serviceRequests.buyerUserId, a.user.id), inArray(s.serviceRequests.buyerOrgId, orgIds)) : eq(s.serviceRequests.buyerUserId, a.user.id)];
    if (input.orgId) {
      if (!orgMembership(a, input.orgId)) throw notFound("Organization");
      conds.length = 0;
      conds.push(eq(s.serviceRequests.buyerOrgId, input.orgId));
    } else {
      const scope = parseAccount(a, input.account);
      if (scope) {
        conds.length = 0;
        conds.push(buyerSideFilter(a, scope, s.serviceRequests) ?? sql`1=0`);
      }
    }
    // a company member who only raises requests sees the ones they raised
    if (input.createdByMe) conds.push(or(eq(s.serviceRequests.createdByUserId, a.user.id), and(isNull(s.serviceRequests.createdByUserId), eq(s.serviceRequests.buyerUserId, a.user.id)))!);
    if (input.status) conds.push(eq(s.serviceRequests.status, input.status as never));
    if (input.categoryId) conds.push(eq(s.serviceRequests.categoryId, input.categoryId));
    if (input.mode) conds.push(eq(s.serviceRequests.competitionMode, input.mode));
    if (input.q) conds.push(textMatch(input.q, s.serviceRequests.searchText, s.serviceRequests.requestNo));
    if (input.requestType) conds.push(eq(s.serviceRequests.requestType, input.requestType as never));
    if (input.emirateCode) conds.push(eq(s.serviceRequests.emirateCode, input.emirateCode));
    if (input.branchId) conds.push(eq(s.serviceRequests.branchId, input.branchId));
    if (input.costCenterId) conds.push(eq(s.serviceRequests.costCenterId, input.costCenterId));
    // the tab counts follow the search and filters, but not the tab or status picked
    const base = and(...conds);
    const groupSql = myRequestGroups();
    if (input.group) conds.push(groupSql[(LEGACY_REQUEST_TAB[input.group] ?? input.group) as RequestTab]);
    const where = and(...conds);
    const gc = (await d.select({
      all: sql<number>`COUNT(*)`,
      ...Object.fromEntries(REQUEST_TABS.map((k) => [k, sql<number>`SUM(CASE WHEN ${groupSql[k]} THEN 1 ELSE 0 END)`])),
    } as Record<string, ReturnType<typeof sql<number>>>).from(s.serviceRequests).where(base))[0] as Record<string, unknown> | undefined;
    const groups = { all: Number(gc?.all ?? 0), ...Object.fromEntries(REQUEST_TABS.map((k) => [k, Number(gc?.[k] ?? 0)])) } as Record<"all" | RequestTab, number>;
    // without a tab the list is `base` itself, whose count is already in hand (a second COUNT read the whole account again)
    const total = input.group ? await countOf(d, sql`SELECT COUNT(*) as c FROM service_requests WHERE ${where}`) : groups.all;
    const rows = await d.select().from(s.serviceRequests).where(where).orderBy(desc(s.serviceRequests.updatedAt)).limit(input.pageSize).offset((input.page - 1) * input.pageSize);
    const ids = rows.map((r) => r.id);
    // quotesCount: offers still in play (drives "compare offers" and "no offers" hints);
    // offersReceived: every offer the request got, so awarded and completed requests keep their real number
    const counts = ids.length ? await d.select({
      requestId: s.quotations.requestId,
      open: sql<number>`SUM(${s.quotations.status} IN ('submitted','revised','shortlisted'))`,
      all: sql<number>`SUM(${s.quotations.status} NOT IN ('draft','withdrawn'))`,
      lowest: sql<string | null>`MIN(CASE WHEN ${s.quotations.status} IN ('submitted','revised','shortlisted') THEN ${s.quotations.grandTotal} END)`,
    }).from(s.quotations).where(inArray(s.quotations.requestId, ids)).groupBy(s.quotations.requestId) : [];
    const cMap = new Map(counts.map((c) => [c.requestId, { open: Number(c.open ?? 0), all: Number(c.all ?? 0), lowest: c.lowest }]));
    // the lowest price only where the buyer may already compare prices: not sealed before closing, not a tender, not a live auction (bids move)
    const tenderIds = new Set(ids.length ? (await d.select({ id: s.tenders.requestId }).from(s.tenders).where(inArray(s.tenders.requestId, ids))).map((x) => x.id) : []);
    const lowestFor = (r: typeof rows[number]) => { const v = cMap.get(r.id)?.lowest; return v != null && !tenderIds.has(r.id) && r.competitionMode !== "auction" && sealedBidsOpen(r) ? String(v) : null; };
    return { ...paged(rows.map((r) => ({ ...buyerView(r), quotesCount: cMap.get(r.id)?.open ?? 0, offersReceived: cMap.get(r.id)?.all ?? 0, lowestOffer: lowestFor(r) })), total, input), groups };
  }),

  /** Buyer detail view. */
  get: actorProcedure.input(z.object({ id: z.string().max(26) })).query(async ({ ctx, input }) => {
    const a = ctx.actor;
    const d = db();
    const r = (await d.select().from(s.serviceRequests).where(eq(s.serviceRequests.id, input.id)))[0];
    if (!r) throw notFound("Request");
    const isOwner = r.buyerUserId === a.user.id || (r.buyerOrgId ? Boolean(orgMembership(a, r.buyerOrgId)) : false);
    if (!isOwner) return null;
    const [items, fv, invites, atts, versions, auction] = await Promise.all([
      d.select().from(s.requestItems).where(eq(s.requestItems.requestId, r.id)).orderBy(asc(s.requestItems.sortOrder)),
      d.select().from(s.requestFieldValues).where(eq(s.requestFieldValues.requestId, r.id)),
      d.select({ providerUserId: s.requestInvitations.providerUserId, status: s.requestInvitations.status }).from(s.requestInvitations).where(eq(s.requestInvitations.requestId, r.id)),
      // only the buyer's own request files: offer, dispute and other files that share the requestId belong to other views
      d.select({ id: s.attachments.id, displayName: s.attachments.displayName, mime: s.attachments.mime, size: s.attachments.size, scanStatus: s.attachments.scanStatus }).from(s.attachments).where(and(eq(s.attachments.requestId, r.id), eq(s.attachments.context, "request"), eq(s.attachments.visibility, "participants"))),
      d.select({ version: s.requestVersions.version, changeSummary: s.requestVersions.changeSummary, isMaterial: s.requestVersions.isMaterial, createdAt: s.requestVersions.createdAt, changedByUserId: s.requestVersions.changedByUserId }).from(s.requestVersions).where(eq(s.requestVersions.requestId, r.id)).orderBy(desc(s.requestVersions.version)),
      d.select().from(s.auctions).where(eq(s.auctions.requestId, r.id)),
    ]);
    const tnd = await tenderFor(d, r.id);
    // inside the company: the branch and cost center by name
    const placement = r.buyerOrgId && (r.branchId || r.costCenterId) ? {
      branch: r.branchId ? (await d.select({ id: s.branches.id, name: s.branches.name }).from(s.branches).where(eq(s.branches.id, r.branchId)).limit(1))[0] ?? null : null,
      costCenter: r.costCenterId ? (await d.select({ id: s.costCenters.id, code: s.costCenters.code, name: s.costCenters.name }).from(s.costCenters).where(eq(s.costCenters.id, r.costCenterId)).limit(1))[0] ?? null : null,
    } : { branch: null, costCenter: null };
    const site = r.siteId ? (await d.select({ id: s.buyerSites.id, name: s.buyerSites.name, kind: s.buyerSites.kind }).from(s.buyerSites).where(eq(s.buyerSites.id, r.siteId)).limit(1))[0] ?? null : null;
    return { ...buyerView(r), placement, site, siteInfo: await siteInfoFor(d, r), items, fieldValues: fv, invitedUserIds: invites.map((i) => i.providerUserId), attachments: atts, versions, auction: auction[0] ?? null, tender: tnd ? { participation: tnd.participation, stage: tenderStage(tnd, r), cancelled: Boolean(tnd.cancelledAt) } : null };
  }),

  /** Public-safe preview of a published request (no PII). Used by category pages / guest. */
  publicPreview: optionalActorProcedure.input(z.object({ id: z.string().max(26) })).query(async ({ ctx, input }) => {
    const d = db();
    const r = (await d.select().from(s.serviceRequests).where(eq(s.serviceRequests.id, input.id)))[0];
    if (!r || r.status !== "published" || r.visibility !== "public") return null;
    const a = ctx.actor;
    const isOwner = a ? r.buyerUserId === a.user.id || (r.buyerOrgId ? Boolean(orgMembership(a, r.buyerOrgId)) : false) : false;
    const items = await d.select({ id: s.requestItems.id, itemNo: s.requestItems.itemNo, description: s.requestItems.description, specs: s.requestItems.specs, quantity: s.requestItems.quantity, unit: s.requestItems.unit }).from(s.requestItems).where(eq(s.requestItems.requestId, r.id)).orderBy(asc(s.requestItems.sortOrder));
    if (isOwner) return { id: r.id, requestNo: r.requestNo, title: r.title, description: r.description, status: r.status, quotesDeadline: r.quotesDeadline, items, categoryId: r.categoryId, competitionMode: r.competitionMode, emirateCode: r.emirateCode, city: r.city, area: r.area, visibility: r.visibility };
    const v = providerView(r);
    const { description, ...rest } = v;
    return { ...rest, description: String(description ?? "").slice(0, 600), items: items.map((i) => ({ ...i, specs: null })) };
  }),

  /** Opportunity feed for the signed-in provider: only eligible matched requests; buyer identity masked. */
  opportunities: actorProcedure.input(pageInput.extend({ mode: z.enum(["rfq", "auction", "sealed"]).optional(), categoryId: z.string().max(26).optional(), emirateCode: z.string().max(8).optional(), requestType: z.string().max(20).optional(), minBudget: z.string().max(20).optional(), maxBudget: z.string().max(20).optional(), savedSearchId: z.string().max(26).optional() })).query(async ({ ctx, input }) => {
    const a = ctx.actor;
    if (!a.provider) throw forbidden("Create a provider profile first");
    const d = db();
    const where = and(eq(s.serviceRequests.status, "published"), sql`${s.serviceRequests.quotesDeadline} > NOW()`);
    const rows = await d.select().from(s.serviceRequests).where(where).orderBy(desc(s.serviceRequests.publishedAt)).limit(400);
    const ids = rows.map((r) => r.id);
    const [myQuotes, invited] = await Promise.all([
      ids.length ? d.select({ requestId: s.quotations.requestId, status: s.quotations.status, pid: s.quotations.providerProfileId }).from(s.quotations).where(and(eq(s.quotations.providerUserId, a.user.id), inArray(s.quotations.requestId, ids))) : Promise.resolve([]),
      ids.length ? d.select({ requestId: s.requestInvitations.requestId }).from(s.requestInvitations).where(and(eq(s.requestInvitations.providerUserId, a.user.id), inArray(s.requestInvitations.requestId, ids))) : Promise.resolve([]),
    ]);
    const qMap = new Map(myQuotes.filter((q) => q.pid === a.provider!.id).map((q) => [q.requestId, q.status]));
    const otherSet = new Set(myQuotes.filter((q) => q.pid !== a.provider!.id).map((q) => q.requestId));
    const invSet = new Set(invited.map((i) => i.requestId));
    const excludedBy = await orgsExcluding(d, a.provider.id);
    const matchData = await loadMatchData(d);
    const isVerifiedProvider = a.provider.verificationStatus === "verified";
    const previewData: MatchData | null = !isVerifiedProvider && a.provider.status === "active"
      ? { ...matchData, providers: matchData.providers.map((p) => p.id === a.provider!.id ? { ...p, verificationStatus: "verified" } : p) }
      : null;
    type OppRow = ProviderRequestView & { myQuoteStatus: string | null; otherAccountOffer: boolean; invited: boolean; matchScore: number; matchReasons: string[]; requiresVerification: boolean };
    const out: OppRow[] = [];
    for (const r of rows) {
      if (input.categoryId && r.categoryId !== input.categoryId) continue;
      if (input.mode && r.competitionMode !== input.mode) continue;
      if (input.emirateCode && r.emirateCode !== input.emirateCode) continue;
      if (input.requestType && r.requestType !== input.requestType) continue;
      if (input.minBudget && (!r.budgetVisible || Number(r.budget ?? 0) < Number(input.minBudget))) continue;
      if (input.maxBudget && (!r.budgetVisible || Number(r.budget ?? 0) > Number(input.maxBudget))) continue;
      if (r.visibility === "invited" && !invSet.has(r.id)) continue;
      if (r.buyerOrgId && excludedBy.has(r.buyerOrgId) && !qMap.has(r.id)) continue;
      const matches = evaluateMatches(matchData, r);
      let hit = matches.find((m) => m.profileId === a.provider!.id);
      let requiresVerification = false;
      if (!hit && previewData && r.visibility === "public") {
        hit = evaluateMatches(previewData, r).find((m) => m.profileId === a.provider!.id);
        if (hit) requiresVerification = true;
      }
      if (!hit) continue;
      out.push({ ...providerView(r), myQuoteStatus: qMap.get(r.id) ?? null, otherAccountOffer: otherSet.has(r.id), invited: invSet.has(r.id), matchScore: hit.score, matchReasons: requiresVerification ? [...hit.reasons, "not_verified"] : hit.reasons, requiresVerification });
    }
    const total = out.length;
    const start = (input.page - 1) * input.pageSize;
    const page = out.slice(start, start + input.pageSize);
    const tset = page.length ? new Set((await d.select({ id: s.tenders.requestId }).from(s.tenders).where(inArray(s.tenders.requestId, page.map((x) => x.id)))).map((x) => x.id)) : new Set<string>();
    return paged(page.map((x) => ({ ...x, isTender: tset.has(x.id) })), total, input);
  }),

  /** Matching preview for the buyer (counts and anonymous info, no identities). */
  matchingCount: actorProcedure.input(z.object({ categoryId: z.string().max(26), emirateCode: z.string().max(8).optional(), executionMode: z.enum(["onsite", "remote", "hybrid"]).default("onsite"), visibility: z.enum(["public", "invited", "approved_suppliers"]).default("public"), id: z.string().max(26).optional(), requestType: z.enum(["service", "recurring", "supply", "rental", "multiphase", "tender", "rfi", "rfq", "rfp"]).optional(), budget: z.string().regex(/^\d{1,14}(\.\d{1,4})?$/).optional(), text: z.string().max(3000).optional() })).query(async ({ ctx, input }) => {
    // a saved request of the caller's own counts with its stored type, budget, text and lines (others read as a normal count)
    const own = input.id ? (await db().select({ sp: s.serviceRequests.sourcingProjectId, b: s.serviceRequests.buyerUserId, requestType: s.serviceRequests.requestType, budget: s.serviceRequests.budget, searchText: s.serviceRequests.searchText }).from(s.serviceRequests).where(eq(s.serviceRequests.id, input.id)).limit(1))[0] : undefined;
    const mine = own && own.b === ctx.actor.user.id ? own : undefined;
    const list = await matchProviders(db(), {
      categoryId: input.categoryId, emirateCode: input.emirateCode ?? null, executionMode: input.executionMode, visibility: input.visibility, id: mine ? input.id! : "",
      sourcingProjectId: mine?.sp ?? null,
      requestType: input.requestType ?? mine?.requestType ?? null,
      budget: input.budget ?? mine?.budget ?? null,
      searchText: input.text ?? mine?.searchText ?? null,
    });
    return { count: list.length };
  }),

  /** Buyer side: matched providers are NOT listed to buyers (anonymity). Admin only counts. */

  /** Provider's view of a request they can quote on (masked). */
  providerView: actorProcedure.input(z.object({ id: z.string().max(26) })).query(async ({ ctx, input }) => {
    const a = ctx.actor;
    if (!a.provider) throw forbidden("No provider profile");
    const d = db();
    const r = (await d.select().from(s.serviceRequests).where(eq(s.serviceRequests.id, input.id)))[0];
    if (!r) throw notFound("Request");
    const { invited, previewOnly, mine, canSee, otherAccountOffer } = await providerRequestAccess(d, a, r);
    if (!canSee) return null;
    // remember that this provider looked (used to remind those who did not send an offer before the deadline)
    if (!previewOnly && r.status === "published") await recordRequestView(d, r.id, a.user.id);
    const [items, fv, atts, auction] = await Promise.all([
      d.select().from(s.requestItems).where(eq(s.requestItems.requestId, r.id)).orderBy(asc(s.requestItems.sortOrder)),
      d.select().from(s.requestFieldValues).where(eq(s.requestFieldValues.requestId, r.id)),
      d.select({ id: s.attachments.id, displayName: s.attachments.displayName, mime: s.attachments.mime, size: s.attachments.size, scanStatus: s.attachments.scanStatus }).from(s.attachments).where(and(eq(s.attachments.requestId, r.id), eq(s.attachments.context, "request"), eq(s.attachments.visibility, "participants"))).orderBy(asc(s.attachments.createdAt)),
      d.select().from(s.auctions).where(eq(s.auctions.requestId, r.id)),
    ]);
    const revealed = Boolean(mine?.status === "accepted");
    const visibleAtts = previewOnly
      ? []
      : atts
      .filter((att) => att.scanStatus !== "rejected" && att.scanStatus !== "quarantined")
      .map((att) => ({
        id: att.id,
        displayName: !revealed && filterContactInfo(att.displayName).blocked ? `request-file-${att.id.slice(-6)}` : att.displayName,
        mime: att.mime,
        size: att.size,
      }));
    const tnd = await tenderFor(d, r.id);
    const siteInfo = previewOnly ? null : await siteInfoFor(d, r);
    return { ...providerView(r, revealed), siteInfo, items, fieldValues: fv, attachmentCount: visibleAtts.length, attachments: visibleAtts, invited, myQuoteId: mine?.id ?? null, myQuoteStatus: mine?.status ?? null, otherAccountOffer, auction: auction[0] ?? null, revealed, isTender: Boolean(tnd) };
  }),

  /** BOQ import preview: parse rows and report per-row errors before saving. */
  parseBoq: actorProcedure.input(z.object({ filename: z.string().max(200), base64: z.string().max(8_000_000) })).mutation(async ({ ctx, input }) => {
    rateLimit(`boq:${ctx.actor.user.id}`, 30, 600_000);
    const buf = Buffer.from(input.base64, "base64");
    if (buf.length > 4 * 1024 * 1024) throw badRequest("File too large (max 4 MB)");
    let rows: Array<Record<string, unknown>> = [];
    let truncated = false;
    try {
      ({ rows, truncated } = await readBoqFile(buf, input.filename));
    } catch (e) {
      throw badRequest(e instanceof BoqParseError ? e.message : "Could not parse the file");
    }
    if (!rows.length) return { items: [], errors: [{ row: 0, message: "No rows found" }] };
    const errors: Array<{ row: number; message: string }> = [];
    const items: Array<{ description: string; specs?: string; quantity: string; unit?: string; isMandatory: boolean; alternativesAllowed: boolean }> = [];
    const pick = (r: Record<string, unknown>, keys: string[]) => {
      for (const k of keys) for (const rk of Object.keys(r)) if (rk.trim().toLowerCase() === k) return r[rk];
      return undefined;
    };
    rows.forEach((r, i) => {
      const row = i + 2;
      const desc = String(pick(r, ["description", "item", "الوصف", "البند", "البيان"]) ?? "").trim();
      const qtyRaw = pick(r, ["quantity", "qty", "الكمية"]);
      const qty = Number(String(qtyRaw ?? "").replace(/,/g, ""));
      const unit = String(pick(r, ["unit", "uom", "الوحدة", "وحدة القياس"]) ?? "").trim();
      const specs = String(pick(r, ["specs", "specification", "المواصفات", "المواصفة"]) ?? "").trim();
      if (!desc) errors.push({ row, message: "Description is required" });
      else if (!Number.isFinite(qty) || qty <= 0) errors.push({ row, message: "Quantity must be a positive number" });
      else items.push({ description: desc.slice(0, 1000), specs: specs || undefined, quantity: String(qty), unit: unit || undefined, isMandatory: true, alternativesAllowed: false });
    });
    if (truncated) errors.push({ row: 0, message: `Only the first ${BOQ_MAX_ROWS} rows were read` });
    return { items, errors, headers: Object.keys(rows[0] ?? {}).slice(0, 40) };
  }),

  /** Clone a previous request into a new draft. */
  duplicate: actorProcedure.input(z.object({ id: z.string().max(26), inviteAwarded: z.boolean().optional() })).mutation(async ({ ctx, input }) => {
    const a = ctx.actor;
    const d = db();
    const r = (await d.select().from(s.serviceRequests).where(eq(s.serviceRequests.id, input.id)))[0];
    if (!r) throw notFound("Request");
    assertOwnerOrOrg(a, r, "request.create");
    // «Request again»: optionally invite the provider(s) who did this job before, but only those the buyer has a contract with (same rule as save).
    let invite: number[] = [];
    if (input.inviteAwarded) {
      const awarded = await d.selectDistinct({ u: s.awards.providerUserId }).from(s.awards).where(and(eq(s.awards.requestId, r.id), eq(s.awards.status, "active")));
      const partners = await contractPartnerIds(d, a);
      invite = awarded.map((x) => x.u).filter((u) => partners.has(u));
    }
    const input2: SaveRequestInput = { ...(await requestCopyInput(d, r)), invitedUserIds: invite };
    const saved = await d.transaction((tx) => saveInto(tx, a, input2, "draft", "create"));
    return { ...saved, invited: invite.length };
  }),

  /** Company approval decision (approve/reject) on a pending request. */
  decideApproval: actorProcedure.input(z.object({ approvalRequestId: z.string().max(26), decision: z.enum(["approved", "rejected"]), comment: z.string().max(500).optional() })).mutation(async ({ ctx, input }) => {
    const a = ctx.actor;
    const d = db();
    return d.transaction(async (tx) => {
      const ar = (await tx.select().from(s.approvalRequests).where(eq(s.approvalRequests.id, input.approvalRequestId)))[0];
      // S2: who may decide is checked before anything about the approval's state is said
      if (!ar) throw notFound("Approval");
      const mem = requireOrgCap(a, ar.orgId, "request.approve");
      if (ar.status !== "pending") throw badRequest("Approval is not pending");
      const policy = ar.policyId ? (await tx.select().from(s.approvalPolicies).where(eq(s.approvalPolicies.id, ar.policyId)))[0] : null;
      if (policy?.preventSelfApproval && ar.requestedByUserId === a.user.id) throw forbidden("You cannot approve your own request");
      const steps = (policy?.steps as Array<{ step: number; orgRole: string; userId?: number; slaHours?: number }> | undefined)?.sort((x, y) => x.step - y.step) ?? [];
      // the step's approver, or their stand-in while they are away (recorded on the decision)
      const onBehalfOf = await decidesAs(tx, { orgId: ar.orgId, steps: policy?.steps, currentStep: ar.currentStep, userId: a.user.id, role: mem.role });
      if (onBehalfOf === false) throw forbidden("This step is assigned to another approver role");
      await tx.insert(s.approvalDecisions).values({ id: newId(), approvalRequestId: ar.id, step: ar.currentStep, approverUserId: a.user.id, decision: input.decision, comment: input.comment ?? null, onBehalfOfUserId: onBehalfOf });
      const action = ar.entityType === "service_request" ? null : approvalActions.get(ar.entityType);
      if (ar.entityType !== "service_request" && !action) throw badRequest("This kind of approval is not supported");
      if (action) {
        if (input.decision === "rejected") {
          await moveStatus(tx, { sm: APPROVAL_REQUEST_SM, table: s.approvalRequests, entityType: "approval_request", id: ar.id, from: "pending", to: "rejected", by: "buyer", actorUserId: a.user.id, auditRole: actorLabel(a), set: { decidedAt: new Date() } });
          await action.rejected(tx, ar, input.comment);
          await audit(tx, { actorUserId: a.user.id, actorRole: actorLabel(a), action: "approval.reject", entityType: ar.entityType, entityId: ar.entityId, reason: input.comment, after: onBehalfOf ? { onBehalfOfUserId: onBehalfOf } : undefined });
          return { status: "rejected" as const };
        }
        const nextStep = ar.currentStep + 1;
        if (nextStep > Math.max(steps.length, 1)) {
          await moveStatus(tx, { sm: APPROVAL_REQUEST_SM, table: s.approvalRequests, entityType: "approval_request", id: ar.id, from: "pending", to: "approved", by: "buyer", actorUserId: a.user.id, auditRole: actorLabel(a), set: { decidedAt: new Date() } });
          // the record goes ahead now, in the name of the person who asked; if it can no longer go ahead (the offer
          // expired, the request was awarded meanwhile) the whole decision is undone and the reason is shown
          await action.approved(tx, ar);
          await audit(tx, { actorUserId: a.user.id, actorRole: actorLabel(a), action: "approval.approve", entityType: ar.entityType, entityId: ar.entityId, after: onBehalfOf ? { onBehalfOfUserId: onBehalfOf } : undefined });
          return { status: "approved" as const };
        }
        await moveStatus(tx, { sm: APPROVAL_REQUEST_SM, table: s.approvalRequests, entityType: "approval_request", id: ar.id, from: "pending", to: "pending", by: "buyer", set: { currentStep: nextStep } });
        const what = await action.describe(tx, ar);
        await notify(tx, await stepNotifyIds(tx, ar.orgId, steps[nextStep - 1]), { type: "approval.needed", titleAr: "بانتظار موافقتك", titleEn: "Awaiting your approval", bodyEn: what.title, bodyAr: what.title, link: `/company/approvals?org=${encodeURIComponent(ar.orgId)}`, scope: `company:${ar.orgId}`, priority: "high", dedupeKey: `approval:${ar.id}:${nextStep}` });
        return { status: "pending" as const, nextStep };
      }
      const req = (await tx.select().from(s.serviceRequests).where(eq(s.serviceRequests.id, ar.entityId)))[0];
      if (input.decision === "rejected") {
        await moveStatus(tx, { sm: APPROVAL_REQUEST_SM, table: s.approvalRequests, entityType: "approval_request", id: ar.id, from: "pending", to: "rejected", by: "buyer", actorUserId: a.user.id, auditRole: actorLabel(a), set: { decidedAt: new Date() } });
        if (req) {
          await followRequest(tx, req, "draft", ctx.user.id);
          await notify(tx, [req.buyerUserId], { type: "approval.rejected", titleAr: "رُفض طلبك", titleEn: "Your request was rejected", bodyEn: `Request ${req.requestNo} was rejected internally.${input.comment ? ` Reason: ${input.comment}` : ""}`, bodyAr: `رُفض الطلب ${req.requestNo} داخلياً.${input.comment ? ` السبب: ${input.comment}` : ""}`, link: `/app/requests/${req.id}`, priority: "high" });
        }
        await audit(tx, { actorUserId: a.user.id, actorRole: actorLabel(a), action: "approval.reject", entityType: "service_request", entityId: ar.entityId, reason: input.comment, after: onBehalfOf ? { onBehalfOfUserId: onBehalfOf } : undefined });
        return { status: "rejected" as const };
      }
      const next = ar.currentStep + 1;
      if (next > Math.max(steps.length, 1)) {
        await moveStatus(tx, { sm: APPROVAL_REQUEST_SM, table: s.approvalRequests, entityType: "approval_request", id: ar.id, from: "pending", to: "approved", by: "buyer", actorUserId: a.user.id, auditRole: actorLabel(a), set: { decidedAt: new Date() } });
        if (req) await finalizePublish(tx, { user: { id: req.createdByUserId, name: null } as never, roles: [], memberships: [], provider: null, serviceProvider: null, providers: [], buyerProfile: null, settings: null, staff: false, platformAdmin: false } as Actor, req.id, req.visibility);
        await audit(tx, { actorUserId: a.user.id, actorRole: actorLabel(a), action: "approval.approve", entityType: "service_request", entityId: ar.entityId, after: onBehalfOf ? { onBehalfOfUserId: onBehalfOf } : undefined });
        return { status: "approved" as const };
      }
      await moveStatus(tx, { sm: APPROVAL_REQUEST_SM, table: s.approvalRequests, entityType: "approval_request", id: ar.id, from: "pending", to: "pending", by: "buyer", set: { currentStep: next } });
      const stepNext = steps[next - 1];
      const ids = await stepNotifyIds(tx, ar.orgId, stepNext);
      await notify(tx, ids, { type: "approval.needed", titleAr: "طلب بانتظار موافقتك", titleEn: "Request awaiting your approval", bodyEn: req ? req.title : "", bodyAr: req ? req.title : "", link: `/company/requests?org=${encodeURIComponent(ar.orgId)}`, priority: "high" });
      return { status: "pending" as const, nextStep: next };
    });
  }),
});

/** Cancel a request: offers are closed and the providers told. Shared by request.cancel and tender.cancel. */
export async function cancelRequestTx(tx: DbOrTx, a: Actor, id: string, reason: string) {
  const r = (await tx.select().from(s.serviceRequests).where(eq(s.serviceRequests.id, id)))[0];
  if (!r) throw notFound("Request");
  assertOwnerOrOrg(a, r, "request.cancel");
  // E2E-F1: cancelling the request must never take down a part that is already awarded to someone else
  if (["partially_awarded", "awarded", "in_progress"].includes(r.status)) {
    const live = await tx.select({ id: s.awards.id }).from(s.awards).where(and(eq(s.awards.requestId, id), eq(s.awards.status, "active"))).limit(1);
    if (live.length) throw badRequest("Other parts of this request are awarded: end the open items without award instead of cancelling the request");
  }
  try {
    assertTransition(REQUEST_SM, r.status as never, "cancelled", "buyer");
  } catch (e) {
    if (e instanceof TransitionError) throw badRequest(e.message);
    throw e;
  }
  await moveStatus(tx, { sm: REQUEST_SM, table: s.serviceRequests, entityType: "service_request", id, from: r.status as RequestStatus, to: "cancelled", by: "buyer", actorUserId: a.user.id, requestId: id, reason, set: { cancelledReason: reason } });
  const qs = await tx.select({ u: s.quotations.providerUserId }).from(s.quotations).where(and(eq(s.quotations.requestId, id), sql`${s.quotations.status} IN ('submitted','revised','shortlisted','draft')`));
  for (const from of [...OPEN_QUOTE_STATES, "draft" as const]) await moveAll(tx, { sm: QUOTE_SM, table: s.quotations, where: eq(s.quotations.requestId, id), from, to: "rejected", by: "system", set: { decisionReason: "Request cancelled by buyer" } });
  await notify(tx, qs.map((q) => q.u), { type: "request.cancelled", titleAr: "أُلغي الطلب", titleEn: "Request cancelled", bodyEn: `Request ${r.requestNo} was cancelled by the buyer.`, bodyAr: `ألغى المشتري الطلب ${r.requestNo}.`, link: "/provider/opportunities" });
  await audit(tx, { actorUserId: a.user.id, actorRole: actorLabel(a), action: "request.cancel", entityType: "service_request", entityId: id, reason: reason, before: { status: r.status } });
  return { ok: true, request: r };
}

export async function snapshotRequest(tx: DbOrTx, requestId: string) {
  const r = (await tx.select().from(s.serviceRequests).where(eq(s.serviceRequests.id, requestId)))[0];
  if (!r) return null;
  const items = await tx.select().from(s.requestItems).where(eq(s.requestItems.requestId, requestId)).orderBy(asc(s.requestItems.sortOrder));
  const fv = await tx.select().from(s.requestFieldValues).where(eq(s.requestFieldValues.requestId, requestId));
  return { request: sanitizeRequest(r), items, fieldValues: fv } as unknown as Record<string, unknown>;
}

/** Publish-side effects: auction creation, matching, notifications. Must run inside the caller's transaction. */
export async function finalizePublish(tx: DbOrTx, actor: Actor, requestId: string, visibility: string) {
  const r = (await tx.select().from(s.serviceRequests).where(eq(s.serviceRequests.id, requestId)))[0];
  if (!r) throw notFound("Request");
  if (r.status === "published" && r.publishedAt) return; // already published (idempotent)
  await followRequest(tx, r, "published", actor.user.id, { publishedAt: new Date() });
  const matches = await matchProviders(tx, r);
  if (r.emergency) {
    await notifyMatched(tx, matches, r.id, { type: "request.emergency", priority: "high", titleAr: "طلب عاجل في منطقتك", titleEn: "Urgent request in your area", bodyEn: `${r.title.slice(0, 100)} · offers close in a few hours`, bodyAr: `${r.title.slice(0, 100)} · تُغلق العروض خلال ساعات`, dedupeKey: `match:${r.id}` });
    await audit(tx, { actorUserId: actor.user.id, actorRole: "buyer", action: "request.publish", entityType: "service_request", entityId: r.id, after: { visibility, matches: matches.length, emergency: true } });
    return;
  }
  // the category in each reader's language (the title is the buyer's own words)
  const cat = r.categoryId ? (await tx.select({ nameAr: s.categories.nameAr, nameEn: s.categories.nameEn }).from(s.categories).where(eq(s.categories.id, r.categoryId)).limit(1))[0] : undefined;
  await notifyMatched(tx, matches, r.id, { type: "request.matched", titleAr: cat ? `فرصة مطابقة جديدة: ${cat.nameAr}` : "فرصة مطابقة جديدة", titleEn: cat ? `New matched opportunity: ${cat.nameEn}` : "New matched opportunity", bodyEn: r.title.slice(0, 120), bodyAr: r.title.slice(0, 120), dedupeKey: `match:${r.id}` });
  await audit(tx, { actorUserId: actor.user.id, actorRole: "buyer", action: "request.publish", entityType: "service_request", entityId: r.id, after: { visibility, matches: matches.length } });
}
