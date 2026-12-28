/**
 * marketView — the user-facing market index API (phase 3). Read-only. Every procedure goes through userView.ts
 * (flags, account, dataset, series, delay, published cells only, rounding, rate limit). OFF by default: with a flag off,
 * every procedure refuses on the server (the screens hide too, but hiding is not the protection).
 * Staff keep using the separate staff-only `market` router.
 */
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import * as s from "../../../drizzle/schema";
import { router } from "../../_core/trpc";
import { accountInput, parseAccount, type AccountScope } from "../accountScope";
import { actorProcedure, badRequest, db, forbidden, notFound, rateLimit, type Actor } from "../core";
import { assertBuyerAccess } from "../quotes";
import { assertTenderViewer, tenderHidesPrice } from "../tenderCore";
import { aliasLabel, sealedBidsOpen } from "../../domain/privacy";
import { normalizeLine } from "./normalize";
import { collapse, groupKey, type EligibleLine } from "./observe";
import { audienceOf, datasetForUsers, detailOf, loadRelease, overviewOf, partsOn, pickCell, requirePart, toPublic, visibleCells } from "./userView";
import { MARKET_DELAY_DAYS, USER_SERIES } from "../../../shared/marketIndex";

const series = z.enum(USER_SERIES);
const periodKind = z.enum(["month", "quarter", "year"]);
const account = accountInput.unwrap();

function scopeOf(a: Actor, key: string): AccountScope {
  const scope = parseAccount(a, key);
  if (!scope) throw badRequest("Choose an account");
  return scope;
}
/** Gate 10: at most 600 reads an hour per person (a page view is a handful), against systematic extraction. */
function limit(a: Actor) { rateLimit(`market-view:${a.user.id}`, 600, 3_600_000); }

export const marketViewRouter = router({
  /** Which parts are on for the account (the screens show or hide by this; each procedure still checks on its own). */
  status: actorProcedure.input(z.object({ account })).query(async ({ ctx, input }) => {
    const audience = audienceOf(scopeOf(ctx.actor, input.account));
    const parts = await partsOn(audience);
    return { audience, ...parts, delayDays: MARKET_DELAY_DAYS[audience], demo: datasetForUsers() === "demo" };
  }),

  overview: actorProcedure.input(z.object({ account, series: series.default("award"), periodKind: periodKind.default("quarter"), period: z.string().max(8).optional(), emirateCode: z.string().max(8).nullable().default(null) })).query(async ({ ctx, input }) => {
    const audience = audienceOf(scopeOf(ctx.actor, input.account));
    await requirePart("analytics", audience);
    limit(ctx.actor);
    const rel = await loadRelease(db(), datasetForUsers());
    return { audience, demo: datasetForUsers() === "demo", mine: await myCategories(ctx.actor, scopeOf(ctx.actor, input.account)), ...overviewOf(rel, audience, new Date(), input) };
  }),

  detail: actorProcedure.input(z.object({
    account, series, categoryId: z.string().max(26), kind: z.enum(["service", "supply", "rental", "maintenance"]), basis: z.enum(["unit", "lump", "rental_period"]),
    unit: z.string().max(24).nullable(), periodKind: periodKind.default("quarter"), period: z.string().max(8).optional(), emirateCode: z.string().max(8).nullable().default(null),
  })).query(async ({ ctx, input }) => {
    const audience = audienceOf(scopeOf(ctx.actor, input.account));
    await requirePart("analytics", audience);
    limit(ctx.actor);
    const rel = await loadRelease(db(), datasetForUsers());
    return { audience, demo: datasetForUsers() === "demo", ...detailOf(rel, audience, new Date(), input) };
  }),

  /** «الأسعار المعتادة» when creating a request (buyers only): awards, and retail list prices for supply. Never fills the budget. */
  priceCard: actorProcedure.input(z.object({ account, categoryId: z.string().max(26), emirateCode: z.string().max(8).nullable().default(null), kind: z.enum(["service", "supply", "rental", "maintenance"]).nullable().default(null) })).query(async ({ ctx, input }) => {
    const audience = audienceOf(scopeOf(ctx.actor, input.account));
    await requirePart("price_card", audience);
    limit(ctx.actor);
    return priceCardFor(audience, input);
  }),

  /**
   * «سياق السوق» in the offer comparison: the market range for the request's group with the BUYER'S OWN offers on it.
   * Only for whoever may already see these offers (the same checks as the comparison); never during a live auction or
   * while sealed or two-envelope prices are closed; only like-for-like (category, kind, basis, unit).
   */
  offerContext: actorProcedure.input(z.object({ account, requestId: z.string().max(26) })).query(async ({ ctx, input }) => {
    const a = ctx.actor;
    const scope = scopeOf(a, input.account);
    const audience = audienceOf(scope);
    await requirePart("offer_context", audience);
    limit(a);
    const d = db();
    const r = (await d.select().from(s.serviceRequests).where(eq(s.serviceRequests.id, input.requestId)).limit(1))[0];
    if (!r) throw notFound("Request");
    assertBuyerAccess(a, r, "quote.view");
    // the request must belong to the account the person is in (personal requests in the personal account, company ones in that company)
    if (scope.kind === "buyer" ? r.buyerOrgId !== null || r.buyerUserId !== a.user.id : scope.kind !== "company" || r.buyerOrgId !== scope.orgId) throw forbidden();
    const tnd = await assertTenderViewer(d, a, r);
    if (r.competitionMode === "auction" && r.status === "published") return { state: "live_auction" as const };
    if (!sealedBidsOpen(r) || (tnd?.twoEnvelope && !tnd.technicalClosedAt)) return { state: "sealed" as const };
    if (r.groupCode || r.packageId || r.requestType === "rfi" || !r.categoryId) return { state: "no_comparable" as const };
    const quotes = (await d.select().from(s.quotations).where(and(eq(s.quotations.requestId, r.id), sql`${s.quotations.status} IN ('submitted','revised','shortlisted','accepted')`)).orderBy(asc(s.quotations.alias)))
      .filter((q) => q.currency === "AED" && !tenderHidesPrice(tnd, q.id));
    if (!quotes.length) return { state: "no_offers" as const };
    const [items, lines] = await Promise.all([
      d.select().from(s.requestItems).where(eq(s.requestItems.requestId, r.id)),
      d.select().from(s.quotationItems).where(and(inArray(s.quotationItems.quotationId, quotes.map((q) => q.id)), eq(s.quotationItems.isAlternative, false))),
    ]);
    const itemOf = new Map(items.map((i) => [i.id, i]));
    // the offers normalised exactly as the engine does (net of VAT, after discount, no fees, per standard unit), one value per offer and group
    const eligible: EligibleLine[] = [];
    for (const l of lines) {
      const q = quotes.find((x) => x.id === l.quotationId)!;
      const it = l.requestItemId ? itemOf.get(l.requestItemId) : undefined;
      const n = normalizeLine({ requestType: r.requestType, pricingModel: q.pricingModel, taxInclusive: q.taxInclusive, unitPrice: Number(l.unitPrice), discountPct: Number(l.discountPct), taxRatePct: Number(l.taxRatePct), quantity: Number(l.quantity), unit: it?.unit ?? null, rentalPeriodValue: it?.rentalPeriodValue === null || it?.rentalPeriodValue === undefined ? null : Number(it.rentalPeriodValue), rentalPeriodUnit: it?.rentalPeriodUnit ?? null });
      if ("skip" in n) continue;
      eligible.push({ dataset: "live", series: "award", refType: "quotation", refId: q.id, categoryId: r.categoryId, kind: n.kind, basis: n.basis, unit: n.unit, emirateCode: r.emirateCode, buyerType: null, at: new Date(), value: n.value, weight: n.basis === "lump" ? 1 : Number(l.quantity) > 0 ? Number(l.quantity) : 1, providerParty: "-", buyerParty: "-" });
    }
    const obs = collapse(eligible);
    // the group most of the offers share is the one compared; an offer priced on another basis is listed as not comparable
    const counts = new Map<string, number>();
    for (const o of obs) counts.set(groupKey(o), (counts.get(groupKey(o)) ?? 0) + 1);
    const top = [...counts.entries()].sort((x, y) => y[1] - x[1])[0];
    if (!top) return { state: "no_comparable" as const };
    const sample = obs.find((o) => groupKey(o) === top[0])!;
    const rel = await loadRelease(d, datasetForUsers());
    const picked = pickCell(visibleCells(rel, audience, new Date()), { series: "award", categoryId: r.categoryId, emirateCode: r.emirateCode, kind: sample.kind, basis: sample.basis, unit: sample.unit });
    if (!picked) return { state: "not_enough" as const, demo: datasetForUsers() === "demo" };
    return {
      state: "ok" as const, demo: datasetForUsers() === "demo", cell: toPublic(picked.cell), fellBack: picked.fellBack,
      release: rel ? { version: rel.version, builtAt: rel.builtAt } : null,
      offers: quotes.map((q) => {
        const o = obs.find((x) => x.refId === q.id && groupKey(x) === top[0]);
        return { id: q.id, label: aliasLabel(q.alias, "en"), alias: q.alias, value: o ? Math.round(o.value * 100) / 100 : null };
      }),
    };
  }),
});

/**
 * The account's own categories, so the page lists them first (content per account): a buyer's requested categories, a
 * company's, the provider's specialties, the merchant's catalogue. Only the account's own data; no one else's.
 */
async function myCategories(a: Actor, scope: AccountScope): Promise<string[]> {
  const d = db();
  const ids = (r: unknown) => ((r as [Array<{ c: string | null }>])[0]).map((x) => x.c).filter((x): x is string => !!x);
  if (scope.kind === "buyer") return ids(await d.execute(sql`SELECT DISTINCT categoryId c FROM service_requests WHERE buyerUserId = ${a.user.id} AND buyerOrgId IS NULL AND categoryId IS NOT NULL LIMIT 200`));
  if (scope.kind === "company") return ids(await d.execute(sql`SELECT DISTINCT categoryId c FROM service_requests WHERE buyerOrgId = ${scope.orgId} AND categoryId IS NOT NULL LIMIT 200`));
  if (scope.kind === "supplier") return ids(await d.execute(sql`SELECT DISTINCT categoryId c FROM supplier_products WHERE orgId = ${scope.orgId} AND categoryId IS NOT NULL LIMIT 200`));
  const pid = a.serviceProvider?.id;
  return pid ? ids(await d.execute(sql`SELECT DISTINCT categoryId c FROM provider_categories WHERE providerProfileId = ${pid} LIMIT 200`)) : [];
}

/** Shared by the request card, the old price-guidance procedure (P24) and the assistant: one source, one rule. */
export async function priceCardFor(audience: "buyer" | "supply", input: { categoryId: string; emirateCode: string | null; kind?: string | null }) {
  const rel = await loadRelease(db(), datasetForUsers());
  const cells = visibleCells(rel, audience, new Date());
  const award = pickCell(cells, { series: "award", categoryId: input.categoryId, emirateCode: input.emirateCode, kind: input.kind ?? null });
  const list = input.kind === "supply" || input.kind === null || input.kind === undefined ? pickCell(cells, { series: "list", categoryId: input.categoryId, emirateCode: input.emirateCode, kind: input.kind ?? null }) : null;
  return {
    demo: datasetForUsers() === "demo", delayDays: MARKET_DELAY_DAYS[audience],
    release: rel ? { version: rel.version, builtAt: rel.builtAt } : null,
    // each series apart, never mixed (owner decision)
    award: award ? { ...toPublic(award.cell), fellBack: award.fellBack } : null,
    list: list ? { ...toPublic(list.cell), fellBack: list.fellBack } : null,
  };
}

