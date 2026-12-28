/**
 * Market index build (internal, staff only). Four series, never mixed:
 * - "offer": submitted offers on requests that are closed (competition prices asked);
 * - "award": awarded lines with a signed contract (prices agreed);
 * - "confirmed": awarded lines whose whole transaction is signed, delivered and accepted, fully invoiced and fully
 *   paid with confirmed payments, with no credit note, refund or return (prices actually paid) — decided by the
 *   existing project summary (projectFinance), never by a calculation of its own;
 * - "list": published list prices of suppliers' products and providers' fixed-price packages (monthly snapshots;
 *   retail and wholesale apart).
 * Lines are normalised (normalize.ts), merged per transaction (observe.ts, P14), outliers flagged once (observe.ts),
 * grouped (category × kind × basis × unit × emirate × buyer type × period), the publication rule applied (stats.ts),
 * complementary groups suppressed (P7-b), and written in one transaction that replaces the previous rows: if anything
 * fails, the last good build stays. Past months of list prices are kept (snapshots); everything else is rebuilt.
 *
 * Only one build runs at a time (a unique "lock slot" on market_index_builds). Every build is logged with its duration,
 * the counts per dataset and series (read = eligible + excluded; eligible = used + outliers, in lines and in
 * transactions), the reasons, the demo/test inventory and the read-only monitoring data.
 *
 * Demo isolation (P11): accounts created as demo or test (demoMarker.ts) — and every transaction when the whole
 * database is marked demo-only (LABBIO_DEMO_DATABASE=yes) — go to the "demo" dataset, never to "live".
 */
import { sql } from "drizzle-orm";
import * as s from "../../../drizzle/schema";
import { newId } from "../../domain/ids";
import { normalizeUnit } from "../../../shared/units";
import type { DbOrTx } from "../core";
import { projectFinance } from "../projectFinance";
import { normalizeLine, periodKeys, type Basis, type Kind } from "./normalize";
import { cellStats, confidence, partyCounts, publishable, type HiddenReason, type Thresholds } from "./stats";
import { getMarketSettings, type MarketSettings } from "./settings";
import { demoInventorySelect, demoUserCondition } from "./demoMarker";
import { collapse, consecutiveChange, flagOutliers, groupKey, suppressAll, type BuyerType, type Dataset, type EligibleLine, type Observation, type Series } from "./observe";

export type { BuyerType, Dataset, Series } from "./observe";

export type ExcludeReason =
  | "currency" | "no_category" | "no_emirate" | "rfi" | "group_request" | "package" | "not_signed" | "cancelled" | "disputed" | "credit_note"
  | "request_open" | "auction_or_tender" | "offer_status" | "offer_excluded" | "alternative" | "suspended_account" | "same_party"
  | "manual" | "category_not_eligible" | "unit_unknown" | "rental_period_unknown" | "non_positive"
  // confirmed series
  | "not_completed" | "returns" | "financial_unverified" | "no_invoice" | "not_fully_invoiced" | "payment_unconfirmed" | "not_fully_paid"
  // list series
  | "no_price" | "unavailable" | "duplicate";

const rows = (r: unknown) => (r as [Array<Record<string, unknown>>])[0];
const num = (v: unknown) => (v === null || v === undefined ? 0 : Number(v));
const isDemoDatabase = () => process.env.LABBIO_DEMO_DATABASE === "yes";

/* ------------------------------------------------------------------ context */

export type PartyResolver = { provider(userId: number | null, orgId: string | null): string; buyer(userId: number | null, orgId: string | null): string };

/** One party per owner: an account that belongs to an establishment counts as that establishment's owner. */
export function makePartyResolver(orgs: Array<{ id: string; sourceOrgId: string | null; createdByUserId: number | null }>, owners: Array<{ orgId: string; userId: number }>): PartyResolver {
  const byId = new Map(orgs.map((o) => [o.id, o]));
  const ownerOf = new Map<string, number>();
  for (const o of owners) if (!ownerOf.has(o.orgId)) ownerOf.set(o.orgId, o.userId);
  const root = (id: string) => {
    let cur = byId.get(id); let guard = 0;
    while (cur?.sourceOrgId && byId.has(cur.sourceOrgId) && guard++ < 5) cur = byId.get(cur.sourceOrgId);
    return cur?.id ?? id;
  };
  const party = (userId: number | null, orgId: string | null) => {
    if (orgId) {
      const r = root(orgId);
      const owner = ownerOf.get(r) ?? byId.get(r)?.createdByUserId ?? ownerOf.get(orgId) ?? byId.get(orgId)?.createdByUserId ?? null;
      return owner ? `u:${owner}` : `o:${r}`;
    }
    return userId ? `u:${userId}` : "u:0";
  };
  return { provider: party, buyer: party };
}

export type BuildContext = {
  demoUsers: Set<number>; suspendedUsers: Set<number>; suspendedOrgs: Set<string>; parties: PartyResolver; excluded: Set<string>; settings: MarketSettings; demoDatabase: boolean;
};

/** Manual exclusions: the latest market.exclude / market.unexclude audit entry per transaction wins. */
export function foldExclusions(entries: Array<{ entityType: string; entityId: string | null; action: string }>): Set<string> {
  const out = new Set<string>();
  for (const e of entries) {
    if (!e.entityId) continue;
    const k = `${e.entityType}:${e.entityId}`;
    if (e.action === "market.exclude") out.add(k); else out.delete(k);
  }
  return out;
}

export async function loadContext(d: DbOrTx): Promise<BuildContext> {
  const demo = demoUserCondition();
  const [users, orgs, owners, ex, settings] = await Promise.all([
    d.execute(sql`SELECT id, status, ${demo} AS demo FROM users WHERE ${demo} OR status <> 'active'`),
    d.execute(sql`SELECT id, sourceOrgId, createdByUserId, status FROM organizations`),
    d.execute(sql`SELECT orgId, userId FROM organization_members WHERE orgRole = 'owner' AND status = 'active' AND userId IS NOT NULL ORDER BY createdAt`),
    d.execute(sql`SELECT entityType, entityId, action FROM audit_logs WHERE action IN ('market.exclude','market.unexclude') ORDER BY createdAt, id`),
    getMarketSettings(d),
  ]);
  const u = rows(users);
  const o = rows(orgs);
  return {
    demoUsers: new Set(u.filter((x) => Number(x.demo)).map((x) => Number(x.id))),
    suspendedUsers: new Set(u.filter((x) => x.status === "suspended").map((x) => Number(x.id))),
    suspendedOrgs: new Set(o.filter((x) => x.status === "suspended").map((x) => String(x.id))),
    parties: makePartyResolver(o.map((x) => ({ id: String(x.id), sourceOrgId: (x.sourceOrgId as string) ?? null, createdByUserId: x.createdByUserId === null ? null : Number(x.createdByUserId) })), rows(owners).map((x) => ({ orgId: String(x.orgId), userId: Number(x.userId) }))),
    excluded: foldExclusions(rows(ex).map((e) => ({ entityType: String(e.entityType), entityId: (e.entityId as string) ?? null, action: String(e.action) }))),
    settings,
    demoDatabase: isDemoDatabase(),
  };
}

/* ------------------------------------------------------------------ competition lines (offer, award, confirmed) */

export type CandidateLine = {
  series: "offer" | "award" | "confirmed"; refType: "award" | "quotation"; refId: string; at: Date;
  currency: string; categoryId: string | null; emirateCode: string | null; requestType: string; groupCode: string | null; packageId?: string | null;
  competitionMode: string; requestStatus: string;
  providerUserId: number | null; providerOrgId: string | null; buyerUserId: number | null; buyerOrgId: string | null;
  pricingModel: string | null; taxInclusive: boolean; unitPrice: number; discountPct: number; taxRatePct: number; quantity: number;
  unit: string | null; rentalPeriodValue: number | null; rentalPeriodUnit: string | null;
  // award flags
  signed?: boolean; cancelled?: boolean; disputed?: boolean; creditNote?: boolean;
  // confirmed: why the whole transaction is not confirmed (null = confirmed)
  confirmedBlock?: ExcludeReason | null;
  // offer flags
  offerStatus?: string; offerExcluded?: boolean; alternative?: boolean;
};

export async function loadAwardLines(d: DbOrTx, since: Date): Promise<CandidateLine[]> {
  const r = rows(await d.execute(sql`
    SELECT ai.id lineId, a.id awardId, a.currency, a.createdAt at, a.providerUserId, a.buyerUserId, a.buyerOrgId,
      q.providerOrgId, q.pricingModel, q.taxInclusive,
      r.categoryId, r.emirateCode, r.requestType, r.groupCode, r.packageId, r.competitionMode, r.status requestStatus,
      ai.quantity, ai.unitPrice, ri.unit, ri.rentalPeriodValue, ri.rentalPeriodUnit,
      qi.discountPct, qi.taxRatePct,
      COALESCE(cs.signed, 0) signed, COALESCE(cs.cancelled, 0) OR COALESCE(ps.cancelled, 0) cancelled,
      COALESCE(cs.disputed, 0) OR COALESCE(ps.disputed, 0) disputed, COALESCE(cn.creditNote, 0) creditNote
    FROM award_items ai
    JOIN awards a ON a.id = ai.awardId AND a.status = 'active'
    JOIN quotations q ON q.id = a.quotationId
    JOIN service_requests r ON r.id = a.requestId
    LEFT JOIN request_items ri ON ri.id = ai.requestItemId
    -- each lookup is grouped once and joined (no per-row subquery: contracts/projects have no awardId index, and the
    -- owner deferred new indexes to the final performance phase)
    LEFT JOIN (SELECT quotationId, requestItemId, MIN(discountPct) discountPct, MIN(taxRatePct) taxRatePct
               FROM quotation_items WHERE isAlternative = 0 AND requestItemId IS NOT NULL GROUP BY quotationId, requestItemId) qi
      ON qi.quotationId = ai.quotationId AND qi.requestItemId = ai.requestItemId
    LEFT JOIN (SELECT awardId, MAX(status IN ('active','completed')) signed, MAX(status = 'cancelled') cancelled, MAX(status = 'disputed') disputed
               FROM contracts WHERE awardId IS NOT NULL GROUP BY awardId) cs ON cs.awardId = a.id
    LEFT JOIN (SELECT awardId, MAX(status = 'cancelled') cancelled, MAX(status = 'disputed') disputed
               FROM projects WHERE awardId IS NOT NULL GROUP BY awardId) ps ON ps.awardId = a.id
    LEFT JOIN (SELECT p.awardId, 1 creditNote FROM invoices i JOIN projects p ON p.id = i.projectId
               WHERE i.type = 'credit_note' AND p.awardId IS NOT NULL GROUP BY p.awardId) cn ON cn.awardId = a.id
    WHERE a.createdAt >= ${since}`));
  return r.map((x) => ({
    series: "award" as const, refType: "award" as const, refId: String(x.awardId), at: new Date(x.at as string),
    currency: String(x.currency), categoryId: (x.categoryId as string) ?? null, emirateCode: (x.emirateCode as string) ?? null,
    requestType: String(x.requestType), groupCode: (x.groupCode as string) ?? null, packageId: (x.packageId as string) ?? null,
    competitionMode: String(x.competitionMode), requestStatus: String(x.requestStatus),
    providerUserId: x.providerUserId === null ? null : Number(x.providerUserId), providerOrgId: (x.providerOrgId as string) ?? null,
    buyerUserId: x.buyerUserId === null ? null : Number(x.buyerUserId), buyerOrgId: (x.buyerOrgId as string) ?? null,
    pricingModel: (x.pricingModel as string) ?? null, taxInclusive: Boolean(Number(x.taxInclusive)),
    unitPrice: num(x.unitPrice), discountPct: num(x.discountPct), taxRatePct: num(x.taxRatePct), quantity: num(x.quantity),
    unit: (x.unit as string) ?? null, rentalPeriodValue: x.rentalPeriodValue === null || x.rentalPeriodValue === undefined ? null : num(x.rentalPeriodValue), rentalPeriodUnit: (x.rentalPeriodUnit as string) ?? null,
    signed: Boolean(Number(x.signed)), cancelled: Boolean(Number(x.cancelled)), disputed: Boolean(Number(x.disputed)), creditNote: Boolean(Number(x.creditNote)),
  }));
}

export async function loadOfferLines(d: DbOrTx, since: Date): Promise<CandidateLine[]> {
  const r = rows(await d.execute(sql`
    SELECT qi.id lineId, q.id quoteId, q.currency, q.submittedAt at, q.providerUserId, q.providerOrgId, q.pricingModel, q.taxInclusive,
      q.status offerStatus, q.excludedAt IS NOT NULL offerExcluded, qi.isAlternative alternative,
      r.buyerUserId, r.buyerOrgId, r.categoryId, r.emirateCode, r.requestType, r.groupCode, r.packageId, r.competitionMode, r.status requestStatus,
      qi.quantity, qi.unitPrice, qi.discountPct, qi.taxRatePct, COALESCE(ri.unit, qi.unit) unit, ri.rentalPeriodValue, ri.rentalPeriodUnit
    FROM quotation_items qi
    JOIN quotations q ON q.id = qi.quotationId
    JOIN service_requests r ON r.id = q.requestId
    LEFT JOIN request_items ri ON ri.id = qi.requestItemId
    WHERE q.submittedAt IS NOT NULL AND q.submittedAt >= ${since}`));
  return r.map((x) => ({
    series: "offer" as const, refType: "quotation" as const, refId: String(x.quoteId), at: new Date(x.at as string),
    currency: String(x.currency), categoryId: (x.categoryId as string) ?? null, emirateCode: (x.emirateCode as string) ?? null,
    requestType: String(x.requestType), groupCode: (x.groupCode as string) ?? null, packageId: (x.packageId as string) ?? null,
    competitionMode: String(x.competitionMode), requestStatus: String(x.requestStatus),
    providerUserId: x.providerUserId === null ? null : Number(x.providerUserId), providerOrgId: (x.providerOrgId as string) ?? null,
    buyerUserId: x.buyerUserId === null ? null : Number(x.buyerUserId), buyerOrgId: (x.buyerOrgId as string) ?? null,
    pricingModel: (x.pricingModel as string) ?? null, taxInclusive: Boolean(Number(x.taxInclusive)),
    unitPrice: num(x.unitPrice), discountPct: num(x.discountPct), taxRatePct: num(x.taxRatePct), quantity: num(x.quantity),
    unit: (x.unit as string) ?? null, rentalPeriodValue: x.rentalPeriodValue === null || x.rentalPeriodValue === undefined ? null : num(x.rentalPeriodValue), rentalPeriodUnit: (x.rentalPeriodUnit as string) ?? null,
    offerStatus: String(x.offerStatus), offerExcluded: Boolean(Number(x.offerExcluded)), alternative: Boolean(Number(x.alternative)),
  }));
}

/** What the confirmed series needs to know about one transaction, read from the existing rows and the existing project summary. */
export type ConfirmedFacts = {
  bothSigned: boolean; contractOk: boolean; projectCompleted: boolean; returns: number; taxInclusive: boolean; amountMatches: boolean;
  /** billable documents not yet in the paid state (pre-filter; the summary decides when it is read) */
  unpaid?: number;
  finance: { invoiceCount: number; upcoming: string; remaining: string; owed: string; awaitingConfirmation: string; credited: string; refunded: string; creditOwed: string } | null;
};

/**
 * The confirmed-transaction rule (owner decision, phase 2). Returns null when the transaction counts as confirmed,
 * or the first reason it does not. Pure: the facts come from loadConfirmedFacts.
 */
export function confirmedBlock(f: ConfirmedFacts | undefined): ExcludeReason | null {
  if (!f || !f.bothSigned || !f.contractOk) return "not_signed";
  if (!f.projectCompleted) return "not_completed";
  if (f.returns > 0) return "returns";
  // accounts that cannot be verified while the deferred money defects stand: VAT-inclusive offers (P3, P17) and a
  // contract whose value differs from its award
  if (f.taxInclusive || !f.amountMatches) return "financial_unverified";
  const fin = f.finance;
  if (!fin) return f.unpaid ? "not_fully_paid" : "no_invoice";
  if (fin.invoiceCount < 1) return "no_invoice"; // a contract with no invoice is never "paid"
  const z = (v: string) => Number(v) === 0;
  if (!z(fin.upcoming)) return "not_fully_invoiced"; // the whole due value must be invoiced, not only the issued invoices paid
  if (!z(fin.awaitingConfirmation)) return "payment_unconfirmed";
  if (!z(fin.remaining) || !z(fin.owed)) return "not_fully_paid";
  if (!z(fin.credited) || !z(fin.refunded) || !z(fin.creditOwed)) return "credit_note";
  return null;
}

/** Facts per award for the confirmed series; the project summary (projectFinance) is read only for completed, signed transactions. */
export async function loadConfirmedFacts(d: DbOrTx, since: Date): Promise<Map<string, ConfirmedFacts>> {
  // grouped lookups joined once (contracts/projects have no awardId index; indexes are deferred to the final
  // performance phase by the owner's decision)
  const r = rows(await d.execute(sql`
    SELECT a.id awardId, a.amount, q.taxInclusive,
      c.total, c.currency, c.snapshot, c.cstatus, c.bothSigned, p.projectId, p.pstatus, COALESCE(sr.n, 0) returnsCount,
      COALESCE(inv.billable, 0) billable, COALESCE(inv.unpaid, 0) unpaid
    FROM awards a
    JOIN quotations q ON q.id = a.quotationId
    LEFT JOIN (SELECT awardId, MAX(total) total, MAX(currency) currency, MAX(snapshot) snapshot, MAX(status) cstatus, COUNT(*) n,
                 MIN(buyerSignedAt IS NOT NULL AND providerSignedAt IS NOT NULL) bothSigned
               FROM contracts WHERE awardId IS NOT NULL GROUP BY awardId) c ON c.awardId = a.id
    LEFT JOIN (SELECT awardId, MAX(id) projectId, MAX(status) pstatus FROM projects WHERE awardId IS NOT NULL GROUP BY awardId) p ON p.awardId = a.id
    LEFT JOIN (SELECT projectId, COUNT(*) n FROM supplier_returns WHERE status <> 'rejected' GROUP BY projectId) sr ON sr.projectId = p.projectId
    -- a necessary condition only, to avoid reading the summary of projects that cannot qualify: at least one billable
    -- document, and every one of them in the paid state. The decision itself is the project summary (projectFinance).
    LEFT JOIN (SELECT projectId, COUNT(*) billable, SUM(status <> 'paid') unpaid FROM invoices
               WHERE type IN ('invoice','payment_claim') AND status NOT IN ('draft','cancelled') GROUP BY projectId) inv ON inv.projectId = p.projectId
    WHERE a.status = 'active' AND a.createdAt >= ${since}`));
  const out = new Map<string, ConfirmedFacts>();
  const toRead: Array<{ awardId: string; projectId: string; total: string; currency: string; snapshot: unknown }> = [];
  for (const x of r) {
    const f: ConfirmedFacts = {
      bothSigned: Boolean(Number(x.bothSigned)), contractOk: x.cstatus === "active" || x.cstatus === "completed",
      projectCompleted: x.pstatus === "completed", returns: num(x.returnsCount), taxInclusive: Boolean(Number(x.taxInclusive)),
      amountMatches: x.total !== null && x.total !== undefined && Number(x.total).toFixed(2) === Number(x.amount).toFixed(2), finance: null,
      unpaid: num(x.unpaid),
    };
    out.set(String(x.awardId), f);
    // no billable document: the rule says "no_invoice" without reading more; an unpaid one: "not_fully_paid" is
    // confirmed by the summary only when the cheap facts pass, so read it then
    if (f.bothSigned && f.contractOk && f.projectCompleted && !f.returns && !f.taxInclusive && f.amountMatches && x.projectId && num(x.billable) > 0 && num(x.unpaid) === 0)
      toRead.push({ awardId: String(x.awardId), projectId: String(x.projectId), total: String(x.total), currency: String(x.currency), snapshot: typeof x.snapshot === "string" ? JSON.parse(x.snapshot as string) : x.snapshot });
  }
  for (let i = 0; i < toRead.length; i += 8) {
    await Promise.all(toRead.slice(i, i + 8).map(async (t) => {
      const fin = await projectFinance(d, { id: t.projectId, awardId: t.awardId }, { total: t.total, currency: t.currency, snapshot: t.snapshot as never });
      out.get(t.awardId)!.finance = fin;
    }));
  }
  return out;
}

/* ------------------------------------------------------------------ list prices */

export type ListCandidate = {
  refType: "product" | "package"; refId: string; orgId: string | null; ownerUserId: number | null; orgStatus: string | null;
  categoryId: string | null; kind: Kind; currency: string; status: string; available: boolean;
  /** price per the listing's own unit, before VAT; null = on request */
  price: number | null; unit: string | null; minQty: number;
  /** what identifies the same listing at one supplier (sku, or name, or a package's content signature) */
  identity: string; emirateCode: string | null; at: Date;
};

/** Wholesale bands by minimum quantity in the standard unit. A listing whose minimum is below 2 units is retail. */
export const WHOLESALE_BANDS = [2, 10, 50, 200, 1000] as const;
export function bandOf(minStdQty: number): number | null {
  let b: number | null = null;
  for (const x of WHOLESALE_BANDS) if (minStdQty >= x) b = x;
  return b;
}
const normText = (v: string) => v.toLowerCase().replace(/[\s\-_.,/]+/g, " ").trim();
const hash6 = (v: string) => { let h = 2166136261; for (let i = 0; i < v.length; i++) { h ^= v.charCodeAt(i); h = Math.imul(h, 16777619); } return (h >>> 0).toString(36).padStart(6, "0").slice(-6); };

/** Supplier products (base price = retail or the band of its minimum order; quantity breaks = wholesale bands) and providers' packages. */
export async function loadListCandidates(d: DbOrTx, now: Date): Promise<ListCandidate[]> {
  const [prods, tiers, pkgs] = await Promise.all([
    d.execute(sql`
      SELECT p.id, p.orgId, o.createdByUserId ownerUserId, o.status orgStatus, o.emirateCode, p.categoryId, p.kind, p.currency, p.status,
        p.price, p.unit, p.minOrderQty, p.sku, p.name, p.updatedAt, inv.free, inv.rowsCount
      FROM supplier_products p
      JOIN organizations o ON o.id = p.orgId
      LEFT JOIN (SELECT productId, SUM(quantity - reservedQuantity) free, COUNT(*) rowsCount FROM supplier_inventory GROUP BY productId) inv ON inv.productId = p.id`),
    d.execute(sql`SELECT productId, minQty, unitPrice FROM supplier_price_tiers`),
    d.execute(sql`
      SELECT k.id, k.providerUserId, pp.orgId, o.status orgStatus, o.emirateCode, k.categoryId, k.currency, k.status, k.price, k.unitLabel, k.includes,
        k.durationDays, k.warrantyMonths, k.updatedAt, pp.publicProfile, pp.status profileStatus, pp.verificationStatus,
        (pp.verificationExpiresAt IS NULL OR pp.verificationExpiresAt > ${now}) verificationValid
      FROM service_packages k
      JOIN provider_profiles pp ON pp.id = k.providerProfileId
      LEFT JOIN organizations o ON o.id = pp.orgId`),
  ]);
  const out: ListCandidate[] = [];
  const tiersOf = new Map<string, Array<{ minQty: number; unitPrice: number }>>();
  for (const t of rows(tiers)) {
    const arr = tiersOf.get(String(t.productId)) ?? [];
    arr.push({ minQty: num(t.minQty), unitPrice: num(t.unitPrice) });
    tiersOf.set(String(t.productId), arr);
  }
  for (const p of rows(prods)) {
    const base: Omit<ListCandidate, "price" | "minQty"> = {
      refType: "product", refId: String(p.id), orgId: String(p.orgId), ownerUserId: p.ownerUserId === null ? null : Number(p.ownerUserId), orgStatus: (p.orgStatus as string) ?? null,
      categoryId: (p.categoryId as string) ?? null, kind: p.kind === "service" ? "service" : "supply", currency: String(p.currency), status: String(p.status),
      // a product with stock rows and nothing free is unavailable; one without stock rows (made to order, a service) is not
      available: !(num(p.rowsCount) > 0 && num(p.free) <= 0),
      unit: (p.unit as string) ?? null, identity: p.sku ? `sku:${normText(String(p.sku))}` : `name:${normText(String(p.name))}`,
      emirateCode: (p.emirateCode as string) ?? null, at: new Date(p.updatedAt as string),
    };
    out.push({ ...base, price: p.price === null || p.price === undefined ? null : num(p.price), minQty: Math.max(1, num(p.minOrderQty)) });
    for (const t of tiersOf.get(String(p.id)) ?? []) if (t.minQty > 1) out.push({ ...base, price: t.unitPrice, minQty: t.minQty });
  }
  for (const k of rows(pkgs)) {
    const listed = Boolean(Number(k.publicProfile)) && k.profileStatus === "active" && k.verificationStatus === "verified" && Boolean(Number(k.verificationValid));
    // packages are compared only with packages of exactly the same content, unit, duration and warranty
    const content = [normText(String(k.unitLabel ?? "unit")), ...String(k.includes ?? "").split(/\n+/).map(normText).filter(Boolean).sort(), `d${k.durationDays ?? "-"}`, `w${k.warrantyMonths ?? "-"}`].join("|");
    out.push({
      refType: "package", refId: String(k.id), orgId: (k.orgId as string) ?? null, ownerUserId: Number(k.providerUserId), orgStatus: (k.orgStatus as string) ?? null,
      categoryId: (k.categoryId as string) ?? null, kind: "service", currency: String(k.currency), status: k.status === "active" ? "active" : String(k.status),
      available: listed, price: num(k.price), unit: (k.unitLabel as string) || "unit", minQty: 1,
      identity: `pkg:${hash6(content)}`, emirateCode: (k.emirateCode as string) ?? null, at: new Date(k.updatedAt as string),
    });
  }
  return out;
}

/** One list price as an eligible line, or why it cannot be compared. */
export function eligibleList(c: ListCandidate, ctx: BuildContext, at: Date): (EligibleLine & { identity: string; minQty: number }) | { reason: ExcludeReason; dataset: Dataset } {
  const providerParty = ctx.parties.provider(c.ownerUserId, c.orgId);
  const dataset: Dataset = ctx.demoDatabase || (c.ownerUserId !== null && ctx.demoUsers.has(c.ownerUserId)) || (providerParty.startsWith("u:") && ctx.demoUsers.has(Number(providerParty.slice(2)))) ? "demo" : "live";
  const no = (reason: ExcludeReason) => ({ reason, dataset });
  if (c.status !== "active") return no("unavailable"); // drafts, archived, paused: not offered now
  if (!c.available) return no("unavailable");
  if (c.price === null) return no("no_price");
  if (c.currency !== "AED") return no("currency");
  if (!c.categoryId) return no("no_category");
  if (ctx.settings.categories !== "all" && !ctx.settings.categories.includes(c.categoryId)) return no("category_not_eligible");
  if ((c.orgId && ctx.suspendedOrgs.has(c.orgId)) || c.orgStatus === "suspended" || (c.ownerUserId !== null && ctx.suspendedUsers.has(c.ownerUserId))) return no("suspended_account");
  if (ctx.excluded.has(`${c.refType}:${c.refId}`)) return no("manual");
  if (!(c.price > 0)) return no("non_positive");
  const u = normalizeUnit(c.unit);
  if (!u) return no("unit_unknown"); // a box, pack or carton of unknown content is never compared with anything
  const band = bandOf(c.minQty * u.factor);
  // the pricing basis in the group's unit: retail per standard unit, or wholesale from a minimum quantity (band)
  const unit = `${u.unit}${band ? `|w${band}` : ""}${c.refType === "package" ? `|${c.identity.slice(4)}` : ""}`;
  return {
    dataset, series: "list", refType: c.refType, refId: c.refId, categoryId: c.categoryId, kind: c.kind, basis: "unit", unit,
    emirateCode: c.emirateCode, buyerType: null, at, value: c.price / u.factor, weight: 1, providerParty, buyerParty: "-",
    identity: c.identity, minQty: c.minQty,
  };
}

/** One observation per listing: the same product listed twice by one supplier (or by two establishments of one owner) counts once. */
export function dedupeList(lines: Array<EligibleLine & { identity: string; minQty: number }>): { kept: EligibleLine[]; duplicates: Array<EligibleLine & { identity: string }> } {
  const best = new Map<string, EligibleLine & { identity: string; minQty: number }>();
  const duplicates: Array<EligibleLine & { identity: string }> = [];
  for (const l of lines) {
    const k = `${l.dataset}#${groupKey(l)}#${l.providerParty}#${l.identity}`;
    const prev = best.get(k);
    if (!prev) { best.set(k, l); continue; }
    // keep the entry price of the band (smallest minimum), then the lower price; the other is a duplicate
    const better = l.minQty < prev.minQty || (l.minQty === prev.minQty && (l.value < prev.value || (l.value === prev.value && l.refId < prev.refId)));
    duplicates.push(better ? prev : l);
    if (better) best.set(k, l);
  }
  return { kept: [...best.values()].map(({ identity: _i, minQty: _m, ...rest }) => rest), duplicates };
}

/* ------------------------------------------------------------------ eligibility (pure) */

const OFFER_CLOSED_REQUEST = new Set(["closed", "awarded", "partially_awarded", "no_award", "in_progress", "completed", "expired"]);
const OFFER_STATUSES = new Set(["submitted", "revised", "shortlisted", "accepted", "rejected", "expired"]);

/** The dataset of a competition line: demo when either side is a demo/test account (or the whole database is demo). */
export function datasetOf(l: Pick<CandidateLine, "providerUserId" | "buyerUserId">, ctx: Pick<BuildContext, "demoDatabase" | "demoUsers">): Dataset {
  return ctx.demoDatabase || (l.providerUserId !== null && ctx.demoUsers.has(l.providerUserId)) || (l.buyerUserId !== null && ctx.demoUsers.has(l.buyerUserId)) ? "demo" : "live";
}

/** The study's eligibility rules (docs/roadmap/market-intelligence-ar.md §5, §17). Returns the line or why it was left out. */
export function eligible(l: CandidateLine, ctx: BuildContext): EligibleLine | { reason: ExcludeReason } {
  if (l.currency !== "AED") return { reason: "currency" };
  if (!l.categoryId) return { reason: "no_category" };
  if (!l.emirateCode) return { reason: "no_emirate" };
  if (l.requestType === "rfi") return { reason: "rfi" };
  if (l.groupCode) return { reason: "group_request" };
  // P15: a fixed-price package order is a list price, not a competition price
  if (l.packageId) return { reason: "package" };
  if (ctx.settings.categories !== "all" && !ctx.settings.categories.includes(l.categoryId)) return { reason: "category_not_eligible" };
  if (l.series === "award" || l.series === "confirmed") {
    if (l.cancelled) return { reason: "cancelled" };
    if (l.disputed) return { reason: "disputed" };
    if (!l.signed) return { reason: "not_signed" };
    if (l.creditNote) return { reason: "credit_note" };
    if (l.series === "confirmed" && l.confirmedBlock) return { reason: l.confirmedBlock };
  } else {
    if (!OFFER_CLOSED_REQUEST.has(l.requestStatus)) return { reason: "request_open" };
    if (l.competitionMode === "auction" || l.requestType === "tender") return { reason: "auction_or_tender" };
    if (!OFFER_STATUSES.has(l.offerStatus ?? "")) return { reason: "offer_status" };
    if (l.offerExcluded) return { reason: "offer_excluded" };
    if (l.alternative) return { reason: "alternative" };
  }
  if ((l.providerUserId && ctx.suspendedUsers.has(l.providerUserId)) || (l.buyerUserId && ctx.suspendedUsers.has(l.buyerUserId))) return { reason: "suspended_account" };
  if (ctx.excluded.has(`${l.refType}:${l.refId}`)) return { reason: "manual" };
  const providerParty = ctx.parties.provider(l.providerUserId, l.providerOrgId);
  const buyerParty = ctx.parties.buyer(l.buyerUserId, l.buyerOrgId);
  if (providerParty === buyerParty) return { reason: "same_party" };
  const n = normalizeLine(l);
  if ("skip" in n) return { reason: n.skip };
  return {
    dataset: datasetOf(l, ctx), series: l.series, refType: l.refType, refId: l.refId,
    categoryId: l.categoryId, kind: n.kind, basis: n.basis, unit: n.unit, emirateCode: l.emirateCode,
    buyerType: l.buyerOrgId ? "business" : "individual", at: l.at, value: n.value,
    // P14: the line's weight in its transaction's observation is its quantity (a lump-sum line already carries it)
    weight: n.basis === "lump" ? 1 : l.quantity > 0 ? l.quantity : 1,
    providerParty, buyerParty,
  };
}

/* ------------------------------------------------------------------ aggregation (pure) */

export type CellOut = {
  dataset: Dataset; cellKey: string; series: Series; categoryId: string; kind: Kind; basis: Basis; unit: string | null;
  emirateCode: string | null; buyerType: "all" | BuyerType; periodKind: "month" | "quarter" | "year"; period: string;
  n: number; providers: number; buyers: number; topShare: number; topParty: string | null; lines: number;
  stats: ReturnType<typeof cellStats> | null; confidence: "high" | "medium" | "hidden"; hidden: HiddenReason | null;
};

/** Thresholds of a series: list prices have no buyers (30 listings, 10 independent suppliers, 20% share). */
export const thresholdsFor = (series: Series, t: Thresholds): Thresholds => (series === "list" ? { ...t, minBuyers: 0 } : t);

export function aggregate(obs: Observation[], ctx: Pick<BuildContext, "settings">): { cells: CellOut[] } {
  type G = { meta: Pick<CellOut, "dataset" | "cellKey" | "series" | "categoryId" | "kind" | "basis" | "unit" | "emirateCode" | "buyerType" | "periodKind" | "period">; obs: Observation[] };
  const groups = new Map<string, G>();
  for (const o of obs) {
    const p = periodKeys(o.at);
    const emirates = o.emirateCode ? [o.emirateCode, null] : [null];
    const buyers = o.buyerType ? [o.buyerType, "all"] as const : ["all"] as const;
    const kinds = o.series === "list" ? (["month"] as const) : (["month", "quarter", "year"] as const);
    for (const emirateCode of emirates) for (const buyerType of buyers) for (const periodKind of kinds) {
      const cellKey = `${groupKey(o)}|${emirateCode ?? "ALL"}|${buyerType}`;
      const k = `${o.dataset}#${cellKey}#${periodKind}#${p[periodKind]}`;
      let g = groups.get(k);
      if (!g) groups.set(k, g = { meta: { dataset: o.dataset, cellKey, series: o.series, categoryId: o.categoryId, kind: o.kind, basis: o.basis, unit: o.unit, emirateCode, buyerType, periodKind, period: p[periodKind] }, obs: [] });
      g.obs.push(o);
    }
  }
  const cells: Array<CellOut & { _obs: Observation[] }> = [];
  for (const g of groups.values()) {
    const t = thresholdsFor(g.meta.series, ctx.settings.thresholds);
    const c = partyCounts(g.obs);
    cells.push({ ...g.meta, ...c, lines: g.obs.reduce((a, o) => a + o.lines, 0), stats: null, confidence: "hidden", hidden: publishable(c, t), _obs: g.obs });
  }
  suppressAll(cells);
  for (const c of cells) {
    if (c.hidden) { c.confidence = "hidden"; continue; }
    const st = cellStats(c._obs.map((o) => o.value));
    // P21 (phase 3): stored as calculated (to the fils); display rounding happens only when a value is shown
    const fils = (v: number) => Math.round(v * 100) / 100;
    c.stats = { p05: fils(st.p05), p25: fils(st.p25), p50: fils(st.p50), p75: fils(st.p75), p95: fils(st.p95), trimmedMean: fils(st.trimmedMean), cv: Math.round(st.cv * 1000) / 1000 };
    c.confidence = confidence({ ...c, cv: st.cv }, thresholdsFor(c.series, ctx.settings.thresholds));
  }
  return { cells: cells.map(({ _obs, ...c }) => c) };
}

/* ------------------------------------------------------------------ counts and monitoring (pure) */

export type SeriesCounts = { read: number; excluded: number; eligible: number; outliers: number; used: number; eligibleTx: number; outlierTx: number; usedTx: number };
const emptyCounts = (): SeriesCounts => ({ read: 0, excluded: 0, eligible: 0, outliers: 0, used: 0, eligibleTx: 0, outlierTx: 0, usedTx: 0 });

/**
 * Read-only monitoring for staff (no automatic action of any kind): providers close to the share cap, self-dealing
 * that was refused, providers whose prices are repeatedly outliers, and sharp median jumps between consecutive months.
 */
export function monitoring(cells: CellOut[], outliers: Observation[], selfDealing: Array<{ dataset: Dataset; series: string; refType: string; refId: string }>, t: Thresholds) {
  const out: Record<Dataset, { nearCap: unknown[]; selfDealing: { count: number; refs: unknown[] }; outlierProviders: unknown[]; medianJumps: unknown[] }> = {
    live: { nearCap: [], selfDealing: { count: 0, refs: [] }, outlierProviders: [], medianJumps: [] },
    demo: { nearCap: [], selfDealing: { count: 0, refs: [] }, outlierProviders: [], medianJumps: [] },
  };
  const head = cells.filter((c) => c.emirateCode === null && c.buyerType === "all" && c.periodKind === "month");
  for (const ds of ["live", "demo"] as const) {
    const mine = head.filter((c) => c.dataset === ds);
    out[ds].nearCap = mine.filter((c) => c.n >= thresholdsFor(c.series, t).minN && c.topShare >= t.maxShare * 0.75 && c.topParty)
      .sort((a, b) => b.topShare - a.topShare).slice(0, 30)
      .map((c) => ({ series: c.series, categoryId: c.categoryId, kind: c.kind, basis: c.basis, unit: c.unit, period: c.period, n: c.n, topShare: Math.round(c.topShare * 1000) / 1000, party: c.topParty, overCap: c.topShare > t.maxShare + 1e-9 }));
    const sd = selfDealing.filter((x) => x.dataset === ds);
    out[ds].selfDealing = { count: sd.length, refs: sd.slice(0, 50).map(({ series, refType, refId }) => ({ series, refType, refId })) };
    const byProv = new Map<string, { party: string; count: number; series: Record<string, number> }>();
    for (const o of outliers.filter((x) => x.dataset === ds)) {
      const e = byProv.get(o.providerParty) ?? { party: o.providerParty, count: 0, series: {} };
      e.count++; e.series[o.series] = (e.series[o.series] ?? 0) + 1;
      byProv.set(o.providerParty, e);
    }
    out[ds].outlierProviders = [...byProv.values()].filter((x) => x.count >= 2).sort((a, b) => b.count - a.count).slice(0, 30);
    const series = new Map<string, CellOut[]>();
    for (const c of mine) { const a = series.get(c.cellKey) ?? []; a.push(c); series.set(c.cellKey, a); }
    const jumps: Array<{ series: string; categoryId: string; kind: string; basis: string; unit: string | null; from: string; to: string; pct: number }> = [];
    for (const arr of series.values()) {
      const pts = arr.map((c) => ({ period: c.period, p50: c.stats?.p50 ?? null, hidden: Boolean(c.hidden) })).sort((a, b) => a.period.localeCompare(b.period));
      for (let i = 1; i < pts.length; i++) {
        const ch = consecutiveChange([pts[i - 1], pts[i]]);
        if (ch && Math.abs(ch.pct) >= 25) jumps.push({ series: arr[0].series, categoryId: arr[0].categoryId, kind: arr[0].kind, basis: arr[0].basis, unit: arr[0].unit, ...ch });
      }
    }
    out[ds].medianJumps = jumps.sort((a, b) => Math.abs(b.pct) - Math.abs(a.pct)).slice(0, 30);
  }
  return out;
}

/* ------------------------------------------------------------------ run */

let inProcess = false;
const STALE_MS = 2 * 3_600_000;

export type BuildResult = { status: "ok" | "failed" | "skipped"; buildId?: string; reason?: string; durationMs?: number; cellsBuilt?: number; cellsPublished?: number };

/** Runs one build. Refuses (status "skipped") while another build is running, in this process or another one. */
export async function runBuild(d: DbOrTx, opts: { trigger: "schedule" | "manual"; userId?: number | null; now?: Date }): Promise<BuildResult> {
  if (inProcess) return { status: "skipped", reason: "running" };
  inProcess = true;
  const now = opts.now ?? new Date();
  const buildId = newId();
  try {
    // a build that died without finishing (process killed) frees the slot after two hours
    await d.update(s.marketIndexBuilds).set({ status: "failed", lockSlot: null, finishedAt: now, error: "stale: did not finish" })
      .where(sql`${s.marketIndexBuilds.lockSlot} = 'run' AND ${s.marketIndexBuilds.startedAt} < ${new Date(now.getTime() - STALE_MS)}`);
    try {
      await d.insert(s.marketIndexBuilds).values({ id: buildId, lockSlot: "run", status: "running", trigger: opts.trigger, triggeredByUserId: opts.userId ?? null, startedAt: now });
    } catch (e) {
      if (/Duplicate entry/i.test(String((e as Error).message) + String((e as { cause?: Error }).cause?.message ?? ""))) return { status: "skipped", reason: "running" };
      throw e;
    }
    const t0 = Date.now();
    try {
      const ctx = await loadContext(d);
      const since = new Date(now.getTime() - ctx.settings.lookbackMonths * 31 * 86_400_000);
      const [awardLines, offerLines, facts, listCands, inventory] = await Promise.all([
        loadAwardLines(d, since), loadOfferLines(d, since), loadConfirmedFacts(d, since), loadListCandidates(d, now), d.execute(demoInventorySelect()),
      ]);
      const confirmedLines: CandidateLine[] = awardLines.map((l) => ({ ...l, series: "confirmed", confirmedBlock: confirmedBlock(facts.get(l.refId)) }));
      const lines = [...awardLines, ...confirmedLines, ...offerLines];

      const counts: Record<Dataset, Record<string, SeriesCounts>> = { live: {}, demo: {} };
      const cnt = (ds: Dataset, series: string) => (counts[ds][series] ??= emptyCounts());
      const reasons: Record<string, number> = {};
      const reasonsByDataset: Record<Dataset, Record<string, Record<string, number>>> = { live: {}, demo: {} };
      const addReason = (ds: Dataset, series: string, reason: string) => {
        reasons[reason] = (reasons[reason] ?? 0) + 1;
        const r = (reasonsByDataset[ds][series] ??= {});
        r[reason] = (r[reason] ?? 0) + 1;
        cnt(ds, series).excluded++;
      };
      const selfDealing: Array<{ dataset: Dataset; series: string; refType: string; refId: string }> = [];
      const ok: EligibleLine[] = [];
      for (const l of lines) {
        const ds = datasetOf(l, ctx);
        cnt(ds, l.series).read++;
        const e = eligible(l, ctx);
        if ("reason" in e) {
          addReason(ds, l.series, e.reason);
          if (e.reason === "same_party") selfDealing.push({ dataset: ds, series: l.series, refType: l.refType, refId: l.refId });
        } else ok.push(e);
      }
      // list prices: one snapshot of what is published now, under the current month
      const listOk: Array<EligibleLine & { identity: string; minQty: number }> = [];
      for (const c of listCands) {
        const e = eligibleList(c, ctx, now);
        const ds = "reason" in e ? e.dataset : e.dataset;
        cnt(ds, "list").read++;
        if ("reason" in e) addReason(ds, "list", e.reason); else listOk.push(e);
      }
      const { kept: listKept, duplicates } = dedupeList(listOk);
      for (const x of duplicates) addReason(x.dataset, "list", "duplicate");
      const allOk = [...ok, ...listKept];

      // P14 then outliers, once per observation
      const observations = collapse(allOk);
      const { kept, outliers } = flagOutliers(observations);
      const txSets = new Map<string, { eligible: Set<string>; outlier: Set<string> }>();
      const txOf = (ds: Dataset, series: string) => { const k = `${ds}#${series}`; let v = txSets.get(k); if (!v) txSets.set(k, v = { eligible: new Set(), outlier: new Set() }); return v; };
      for (const o of observations) { cnt(o.dataset, o.series).eligible += o.lines; txOf(o.dataset, o.series).eligible.add(o.txKey); }
      for (const o of outliers) { cnt(o.dataset, o.series).outliers += o.lines; txOf(o.dataset, o.series).outlier.add(o.txKey); }
      for (const ds of ["live", "demo"] as const) for (const [series, c] of Object.entries(counts[ds])) {
        const tx = txOf(ds, series);
        c.used = c.eligible - c.outliers;
        c.eligibleTx = tx.eligible.size; c.outlierTx = tx.outlier.size;
        // a transaction is used when at least one of its observations is not an outlier
        const usedTx = new Set(kept.filter((o) => o.dataset === ds && o.series === series).map((o) => o.txKey));
        c.usedTx = usedTx.size;
      }

      const { cells } = aggregate(kept, ctx);
      const hiddenReasons: Record<string, number> = {};
      for (const c of cells) if (c.hidden) hiddenReasons[c.hidden] = (hiddenReasons[c.hidden] ?? 0) + 1;
      const monitor = monitoring(cells, outliers, selfDealing, ctx.settings.thresholds);
      const inv = rows(inventory)[0] ?? {};
      const demoInventory = Object.fromEntries(Object.entries(inv).map(([k, v]) => [k, num(v)]));
      const builtAt = new Date();
      const values = cells.map((c) => ({
        id: newId(), buildId, dataset: c.dataset, cellKey: c.cellKey.slice(0, 191), series: c.series, categoryId: c.categoryId, kind: c.kind, basis: c.basis,
        unit: c.unit, emirateCode: c.emirateCode, buyerType: c.buyerType, periodKind: c.periodKind, period: c.period,
        n: c.n, providers: c.providers, buyers: c.buyers, topShare: c.topShare.toFixed(4),
        p05: c.stats ? c.stats.p05.toFixed(2) : null, p25: c.stats ? c.stats.p25.toFixed(2) : null, p50: c.stats ? c.stats.p50.toFixed(2) : null,
        p75: c.stats ? c.stats.p75.toFixed(2) : null, p95: c.stats ? c.stats.p95.toFixed(2) : null, trimmedMean: c.stats ? c.stats.trimmedMean.toFixed(2) : null,
        cv: c.stats ? c.stats.cv.toFixed(3) : null, confidence: c.confidence, suppressedReason: c.hidden, builtAt,
      }));
      const month = periodKeys(now).month;
      // replace this index's own derived rows in one transaction (keeps the last good build if anything fails); past
      // months of list prices are snapshots and stay
      await d.transaction(async (tx) => {
        await tx.delete(s.marketIndexCells).where(sql`NOT (${s.marketIndexCells.series} = 'list' AND ${s.marketIndexCells.periodKind} = 'month' AND ${s.marketIndexCells.period} < ${month})`);
        for (let i = 0; i < values.length; i += 500) await tx.insert(s.marketIndexCells).values(values.slice(i, i + 500));
      });
      const durationMs = Date.now() - t0;
      const cellsPublished = cells.filter((c) => !c.hidden).length;
      const byDataset = { live: allOk.filter((r) => r.dataset === "live").length, demo: allOk.filter((r) => r.dataset === "demo").length };
      const linesRead = lines.length + listCands.length;
      await d.update(s.marketIndexBuilds).set({
        status: "ok", lockSlot: null, finishedAt: new Date(), durationMs, linesRead, linesEligible: allOk.length, cellsBuilt: cells.length, cellsPublished,
        detail: {
          excluded: reasons, excludedByDataset: reasonsByDataset, counts, hidden: hiddenReasons, thresholds: ctx.settings.thresholds, lookbackMonths: ctx.settings.lookbackMonths,
          eligibleByDataset: byDataset, demoDatabase: ctx.demoDatabase, demoInventory, monitor, listSnapshot: month,
        },
      }).where(sql`${s.marketIndexBuilds.id} = ${buildId}`);
      return { status: "ok", buildId, durationMs, cellsBuilt: cells.length, cellsPublished };
    } catch (e) {
      const msg = String((e as Error).message ?? e).slice(0, 480);
      await d.update(s.marketIndexBuilds).set({ status: "failed", lockSlot: null, finishedAt: new Date(), durationMs: Date.now() - t0, error: msg }).where(sql`${s.marketIndexBuilds.id} = ${buildId}`).catch(() => undefined);
      console.error("[market-index] build failed", msg);
      return { status: "failed", buildId, reason: msg };
    }
  } finally {
    inProcess = false;
  }
}
