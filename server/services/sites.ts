/**
 * «My sites»: a person's saved places (home, villa, apartment…) with the details providers ask about, picked when
 * making a request, and the history of the work done at each one. A company keeps its sites as branches (same
 * details, same history) — no second list of company places.
 *
 * The street address of a site is private: it is copied into the request's private address, which providers see
 * only after award (or a booked site visit), exactly like an address typed by hand.
 */
import { and, asc, desc, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import * as s from "../../drizzle/schema";
import { router } from "../_core/trpc";
import { actorProcedure, audit, badRequest, db, newId, notFound, orgMembership, type Actor, type DbOrTx } from "./core";

export const SITE_KINDS = ["home", "villa", "apartment", "townhouse", "office", "shop", "warehouse", "building", "restaurant", "clinic", "school", "farm", "other"] as const;

export const siteDetailsInput = z.object({
  areaSqm: z.number().int().min(1).max(1_000_000).optional(),
  rooms: z.number().int().min(0).max(500).optional(),
  bathrooms: z.number().int().min(0).max(500).optional(),
  floors: z.number().int().min(0).max(200).optional(),
  acUnits: z.number().int().min(0).max(2000).optional(),
  notes: z.string().trim().max(500).optional(),
});
export type SiteDetails = z.infer<typeof siteDetailsInput>;

const MAX_SITES = 30;

const siteInput = z.object({
  id: z.string().max(26).optional(),
  name: z.string().trim().min(2).max(120),
  kind: z.enum(SITE_KINDS),
  emirateCode: z.string().max(8).optional(),
  city: z.string().trim().max(120).optional(),
  area: z.string().trim().max(200).optional(),
  addressLine: z.string().trim().max(300).optional(),
  details: siteDetailsInput.default({}),
});

/** One of the person's own active sites, or not found (never another person's). */
export async function ownSite(d: DbOrTx, a: Actor, siteId: string) {
  const site = (await d.select().from(s.buyerSites).where(and(eq(s.buyerSites.id, siteId), eq(s.buyerSites.userId, a.user.id))).limit(1))[0];
  if (!site) throw notFound("Site");
  return site;
}

/** The short line providers may read about a site before award (no street address). */
export function siteSummary(kind: string | null | undefined, details: unknown): string | null {
  const d = (details ?? {}) as SiteDetails;
  const parts: string[] = [];
  if (kind) parts.push(kind);
  if (d.areaSqm) parts.push(`${d.areaSqm} m²`);
  if (d.rooms != null) parts.push(`${d.rooms} rooms`);
  if (d.floors != null) parts.push(`${d.floors} floors`);
  if (d.acUnits != null) parts.push(`${d.acUnits} AC units`);
  return parts.length ? parts.join(" · ") : null;
}

/** Work done at a set of requests' place: each project, its provider, dates and warranty. */
async function historyOf(d: DbOrTx, where: ReturnType<typeof eq>) {
  const reqs = await d.select({ id: s.serviceRequests.id, requestNo: s.serviceRequests.requestNo, title: s.serviceRequests.title, status: s.serviceRequests.status, createdAt: s.serviceRequests.createdAt, categoryId: s.serviceRequests.categoryId })
    .from(s.serviceRequests).where(where).orderBy(desc(s.serviceRequests.createdAt)).limit(200);
  if (!reqs.length) return { requests: [], projects: [] };
  // loaded here, not at the top: warranty → deals → requests → sites would be a cycle at start-up
  const { warrantyOf } = await import("./warranty");
  const projects = await d.select().from(s.projects).where(inArray(s.projects.requestId, reqs.map((r) => r.id))).orderBy(desc(s.projects.createdAt));
  const provIds = [...new Set(projects.map((p) => p.providerUserId))];
  const names = provIds.length ? await d.select({ userId: s.providerProfiles.userId, orgId: s.providerProfiles.orgId, name: s.providerProfiles.displayName }).from(s.providerProfiles).where(inArray(s.providerProfiles.userId, provIds)) : [];
  const contracts = projects.length ? await d.select({ id: s.contracts.id, snapshot: s.contracts.snapshot, total: s.contracts.total, currency: s.contracts.currency }).from(s.contracts).where(inArray(s.contracts.id, projects.map((p) => p.contractId))) : [];
  const cats = reqs.some((r) => r.categoryId) ? await d.select({ id: s.categories.id, nameAr: s.categories.nameAr, nameEn: s.categories.nameEn }).from(s.categories).where(inArray(s.categories.id, [...new Set(reqs.map((r) => r.categoryId).filter((x): x is string => Boolean(x)))])) : [];
  return {
    requests: reqs.map((r) => ({ ...r, category: cats.find((c) => c.id === r.categoryId) ?? null, hasProject: projects.some((p) => p.requestId === r.id) })),
    projects: projects.map((p) => {
      const c = contracts.find((x) => x.id === p.contractId);
      const prov = names.find((n) => n.userId === p.providerUserId && (n.orgId ?? null) === (p.providerOrgId ?? null)) ?? names.find((n) => n.userId === p.providerUserId);
      const w = warrantyOf(p, c?.snapshot);
      return {
        id: p.id, projectNo: p.projectNo, title: p.title, status: p.status, requestId: p.requestId, startDate: p.startDate, endDate: p.endDate, createdAt: p.createdAt,
        provider: prov?.name ?? null, total: c?.total ?? null, currency: c?.currency ?? "AED",
        warranty: { months: w.months, endsAt: w.endsAt, active: w.active, daysLeft: w.daysLeft },
      };
    }),
  };
}

export const siteRouter = router({
  /** My saved sites (personal account), with how many requests each one has. */
  mine: actorProcedure.input(z.object({ includeArchived: z.boolean().default(false) }).default({ includeArchived: false })).query(async ({ ctx, input }) => {
    const d = db();
    const rows = await d.select().from(s.buyerSites).where(input.includeArchived ? eq(s.buyerSites.userId, ctx.actor.user.id) : and(eq(s.buyerSites.userId, ctx.actor.user.id), eq(s.buyerSites.isActive, true))).orderBy(asc(s.buyerSites.name));
    const counts = rows.length ? await d.select({ siteId: s.serviceRequests.siteId, id: s.serviceRequests.id }).from(s.serviceRequests).where(inArray(s.serviceRequests.siteId, rows.map((r) => r.id))) : [];
    return rows.map((r) => ({ ...r, details: (r.details ?? {}) as SiteDetails, requestsCount: counts.filter((c) => c.siteId === r.id).length }));
  }),

  save: actorProcedure.input(siteInput).mutation(async ({ ctx, input }) => {
    const d = db();
    const vals = { name: input.name, kind: input.kind, emirateCode: input.emirateCode || null, city: input.city || null, area: input.area || null, addressLine: input.addressLine || null, details: input.details as object };
    let id = input.id;
    if (id) {
      await ownSite(d, ctx.actor, id);
      await d.update(s.buyerSites).set(vals).where(and(eq(s.buyerSites.id, id), eq(s.buyerSites.userId, ctx.actor.user.id)));
    } else {
      const n = (await d.select({ id: s.buyerSites.id }).from(s.buyerSites).where(and(eq(s.buyerSites.userId, ctx.actor.user.id), eq(s.buyerSites.isActive, true)))).length;
      if (n >= MAX_SITES) throw badRequest(`You can keep up to ${MAX_SITES} sites`);
      id = newId();
      await d.insert(s.buyerSites).values({ id, userId: ctx.actor.user.id, ...vals });
    }
    await audit(d, { actorUserId: ctx.actor.user.id, actorRole: "buyer", action: input.id ? "site.update" : "site.create", entityType: "buyer_site", entityId: id, after: { name: input.name, kind: input.kind, emirateCode: vals.emirateCode } });
    return { id };
  }),

  /** A site no longer used leaves the list but keeps its history (its requests still point to it). */
  setActive: actorProcedure.input(z.object({ id: z.string().max(26), active: z.boolean() })).mutation(async ({ ctx, input }) => {
    const d = db();
    await ownSite(d, ctx.actor, input.id);
    await d.update(s.buyerSites).set({ isActive: input.active }).where(and(eq(s.buyerSites.id, input.id), eq(s.buyerSites.userId, ctx.actor.user.id)));
    await audit(d, { actorUserId: ctx.actor.user.id, actorRole: "buyer", action: input.active ? "site.restore" : "site.archive", entityType: "buyer_site", entityId: input.id });
    return { ok: true };
  }),

  /** One of my sites with the work done there: requests, projects, providers and warranties. */
  history: actorProcedure.input(z.object({ id: z.string().max(26) })).query(async ({ ctx, input }) => {
    const d = db();
    const site = await ownSite(d, ctx.actor, input.id);
    const h = await historyOf(d, and(eq(s.serviceRequests.siteId, site.id), eq(s.serviceRequests.buyerUserId, ctx.actor.user.id)) as ReturnType<typeof eq>);
    return { site: { ...site, details: (site.details ?? {}) as SiteDetails }, ...h };
  }),

  /** A company branch (a company's site) with the work done there; any member of the company may read it. */
  branchHistory: actorProcedure.input(z.object({ orgId: z.string().max(26), branchId: z.string().max(26) })).query(async ({ ctx, input }) => {
    if (!orgMembership(ctx.actor, input.orgId)) throw notFound("Organization");
    const d = db();
    const b = (await d.select().from(s.branches).where(and(eq(s.branches.id, input.branchId), eq(s.branches.orgId, input.orgId))).limit(1))[0];
    if (!b) throw notFound("Branch");
    const h = await historyOf(d, and(eq(s.serviceRequests.branchId, b.id), eq(s.serviceRequests.buyerOrgId, input.orgId)) as ReturnType<typeof eq>);
    return { branch: { ...b, details: (b.details ?? {}) as SiteDetails }, ...h };
  }),
});

/** What a provider may know of a request's site before award: its kind and size, never its name or address. */
export async function siteInfoFor(d: DbOrTx, r: { siteId: string | null; branchId: string | null; buyerOrgId: string | null }) {
  if (r.siteId) {
    const x = (await d.select({ kind: s.buyerSites.kind, details: s.buyerSites.details }).from(s.buyerSites).where(eq(s.buyerSites.id, r.siteId)).limit(1))[0];
    return x ? { kind: x.kind, details: (x.details ?? {}) as SiteDetails } : null;
  }
  if (r.branchId && r.buyerOrgId) {
    const x = (await d.select({ kind: s.branches.kind, details: s.branches.details }).from(s.branches).where(and(eq(s.branches.id, r.branchId), eq(s.branches.orgId, r.buyerOrgId))).limit(1))[0];
    return x && (x.kind || x.details) ? { kind: x.kind, details: (x.details ?? {}) as SiteDetails } : null;
  }
  return null;
}
