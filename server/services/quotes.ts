import { TRPCError } from "@trpc/server";
import { dayOffNow, parseSchedule, workingNow } from "../../shared/workSchedule";
import { assertOrgRunning, assertPersonalRunning } from "./accountStatus";
import { lossReasonsFor, unpackLossReasons } from "../../shared/lossReasons";
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import * as s from "../../drizzle/schema";
import { responseStatsFor } from "./responseTime";
import { router } from "../_core/trpc";
import { actorProcedure, audit, actorLabel, badRequest, db, forbidden, newId, notFound, notify, notifySides, orgMembership, pageInput, paged, rateLimit, requireOrgCap, type Actor, type DbOrTx } from "./core";
import { nextDocNo } from "../domain/docnum";
import { computeQuote, D, type QuoteLineInput } from "../domain/money";
import { assertTransition, OPEN_QUOTE_STATES, QUOTE_SM, REQUEST_SM, TransitionError, type QuoteStatus } from "../domain/statemachine";
import { moveStatus } from "./transitions";
import { matchProviders, providerView } from "./requests";
import { aliasFor } from "../domain/ids";
import { assertQuotableProducts, priceForQty } from "./supplier";
import { aliasLabel, containsIdentityLeak, filterContactInfo, sealedBidsOpen } from "../domain/privacy";
import { normalizePlan, paymentPlanInput, planProblems, samePlan, type PaymentPlan } from "../../shared/paymentPlan";
import { uaeDay } from "../../shared/dateOnly";
import { assertTenderMayQuote, assertTenderViewer, technicalResultsOf, tenderFor, tenderHidesPrice } from "./tenderCore";

const dec = z.string().regex(/^\d+(\.\d+)?$/).max(24);
const lineInput = z.object({
  requestItemId: z.string().max(26).optional(),
  description: z.string().trim().min(2).max(1000),
  quantity: dec,
  unit: z.string().max(40).optional(),
  unitPrice: dec,
  discountPct: z.string().regex(/^\d+(\.\d+)?$/).max(10).optional(),
  taxRatePct: z.string().regex(/^\d+(\.\d+)?$/).max(10).optional(),
  isAlternative: z.boolean().default(false),
  /** Optional link to the quoting supplier's catalog product (validated against the supplier's own catalog). */
  supplierProductId: z.string().max(26).optional(),
});

export const quoteDraftInput = z.object({
  requestId: z.string().max(26),
  pricingModel: z.enum(["fixed", "hourly", "daily", "monthly", "unit_price", "unit_rental"]).default("fixed"),
  taxInclusive: z.boolean().default(false),
  transportFee: dec.optional(),
  installationFee: dec.optional(),
  transportTaxRatePct: z.string().regex(/^\d+(\.\d+)?$/).max(10).optional(),
  installationTaxRatePct: z.string().regex(/^\d+(\.\d+)?$/).max(10).optional(),
  timelineDays: z.number().int().min(0).max(3650).optional(),
  warrantyMonths: z.number().int().min(0).max(120).optional(),
  validUntil: z.coerce.date().optional(),
  paymentTerms: z.string().max(400).optional(),
  /** the offer's payment schedule; omitted = the buyer's plan as proposed; null = one invoice for the whole value */
  paymentPlan: paymentPlanInput.nullable().optional(),
  inclusions: z.string().max(4000).optional(),
  exclusions: z.string().max(4000).optional(),
  alternatives: z.string().max(4000).optional(),
  notes: z.string().max(4000).optional(),
  items: z.array(lineInput).min(1).max(200),
  /** Standard rate is taken from tax_rules (data), but a provider may override per line. */
  defaultTaxRatePct: z.string().regex(/^\d+(\.\d+)?$/).max(10).optional(),
});
export type QuoteDraftInput = z.infer<typeof quoteDraftInput>;

/** Eligibility gate: verified active provider offering the category subtree and area, request open. */
/** `forBid`: an auction bid, whose timing (start, end, anti-snipe extensions) checkBid checks on the locked auction row. */
export async function assertCanQuote(tx: DbOrTx, actor: Actor, requestId: string, opts: { forBid?: boolean } = {}) {
  if (!actor.provider) throw forbidden("Create a provider profile first");
  const p = actor.provider;
  if (p.status !== "active") throw forbidden("Provider account is suspended");
  // a profile that belongs to a company or merchant offers in its name: that account has to be running
  if (p.orgId) {
    const org = (await tx.select({ status: s.organizations.status, pausedAt: s.organizations.pausedAt }).from(s.organizations).where(eq(s.organizations.id, p.orgId)).limit(1))[0];
    if (org) assertOrgRunning(org);
  }
  if (p.verificationStatus !== "verified") throw forbidden("Your account must be verified before you can quote");
  const r = (await tx.select().from(s.serviceRequests).where(eq(s.serviceRequests.id, requestId)))[0];
  if (!r) throw notFound("Request");
  if (r.status !== "published") throw badRequest(`Request is not open for offers (status: ${r.status})`);
  // An auction keeps its own clock (start, end and anti-snipe extensions are checked by checkBid on the locked auction row),
  // so its bids are not cut off by the request deadline: an extension may run past it.
  let deadline = r.quotesDeadline.getTime();
  if (r.competitionMode === "auction") {
    const au = (await tx.select({ endAt: s.auctions.endAt }).from(s.auctions).where(eq(s.auctions.requestId, r.id)).limit(1))[0];
    if (au && au.endAt.getTime() > deadline) deadline = au.endAt.getTime();
  }
  if (!opts.forBid && deadline <= Date.now()) throw badRequest("The offers deadline has passed");
  if (r.buyerUserId === actor.user.id) throw badRequest("You cannot quote on your own request");
  // conflict of interest: a member of the buying company never competes on its requests, from any of their accounts
  if (r.buyerOrgId && actor.memberships.some((m) => m.orgId === r.buyerOrgId)) throw badRequest("You cannot quote on a request from a company you belong to");
  // one offer per company or merchant: a colleague's live offer in the same business is that business's offer
  if (p.orgId) {
    const colleague = (await tx.select({ id: s.quotations.id }).from(s.quotations).where(and(eq(s.quotations.requestId, requestId), eq(s.quotations.providerOrgId, p.orgId), sql`${s.quotations.providerUserId} <> ${actor.user.id}`, sql`${s.quotations.status} <> 'withdrawn'`)).limit(1))[0];
    if (colleague) throw badRequest("Your business already has an offer on this request from a colleague. One offer per business per request.");
  }
  const matches = await matchProviders(tx, r);
  const hit = matches.find((m) => m.profileId === p.id);
  if (!hit) throw forbidden("You are not eligible for this request (category, service area, verification or invitation)");
  await assertTenderMayQuote(tx, actor, r, false);
  return r;
}

/** Standard tax rate for the request currency country at a given time (from tax_rules table). */
export async function standardTaxRate(tx: DbOrTx, countryCode = "AE", at = new Date()) {
  const rows = await tx.select().from(s.taxRules).where(and(eq(s.taxRules.countryCode, countryCode), eq(s.taxRules.isActive, true)));
  const hit = rows.filter((r) => r.effectiveFrom <= at && (!r.effectiveTo || r.effectiveTo > at)).sort((a, b) => b.effectiveFrom.getTime() - a.effectiveFrom.getTime())[0];
  return hit ? { id: hit.id, nameAr: hit.nameAr, nameEn: hit.nameEn, rate: hit.rate, isInclusive: hit.isInclusive } : { id: null, nameAr: "No tax", nameEn: "No tax", rate: "0", isInclusive: false };
}

export async function nextAlias(tx: DbOrTx, requestId: string) {
  const rows = await tx.select({ alias: s.quotations.alias }).from(s.quotations).where(eq(s.quotations.requestId, requestId));
  const used = new Set(rows.map((r) => r.alias));
  for (let i = 0; i < 2000; i++) if (!used.has(aliasFor(i))) return aliasFor(i);
  throw badRequest("Too many providers");
}

async function computeAndValidate(input: QuoteDraftInput, tx: DbOrTx) {
  const tax = await standardTaxRate(tx);
  const defRate = input.defaultTaxRatePct ?? tax.rate;
  const lines: QuoteLineInput[] = input.items.map((i) => ({ ...i, taxRatePct: i.taxRatePct ?? defRate }));
  // a fee rate not sent takes the offer's default rate, like its lines: the API and the screen price the same offer alike (MWV-N1)
  try {
    const totals = computeQuote({ items: lines, transportFee: input.transportFee, installationFee: input.installationFee, taxInclusive: input.taxInclusive, transportTaxRatePct: input.transportTaxRatePct ?? defRate, installationTaxRatePct: input.installationTaxRatePct ?? defRate });
    if (D(totals.grandTotal).lte(0)) throw badRequest("Total must be greater than zero");
    return { totals, tax, defRate };
  } catch (e) {
    if (e instanceof TRPCError) throw e;
    throw badRequest((e as Error).message);
  }
}

/**
 * One offer per person on a request, whichever of their accounts makes it (service provider or a merchant):
 * an offer started from one account is continued only there.
 */
export function assertSameProfile(a: Actor, q: { providerProfileId: string } | null | undefined) {
  if (q && q.providerProfileId !== a.provider?.id) throw badRequest("You already have an offer on this request from your other account. One offer per person per request: continue it from that account.");
}

/** The quotation belongs to this person and to the account that is open. */
const LIVE_QUOTE: string[] = ["submitted", "revised", "shortlisted"];
const AWARDABLE_REQUEST: string[] = ["published", "closed", "partially_awarded"];
const MAX_EXTENSION_DAYS = 180;
/** the buyer may ask for more time within two weeks of an offer's date, or once it lapsed */
const EXTENSION_WINDOW_DAYS = 14;

/** Why the buyer cannot ask to extend this offer now (null = they can). */
export function extensionCheck(q: { status: string; validUntil: Date | null; extensionRequestedAt?: Date | null }, r: { status: string }, now = Date.now()): string | null {
  if (!AWARDABLE_REQUEST.includes(r.status)) return "The request is no longer open for awards";
  if (q.extensionRequestedAt && now - q.extensionRequestedAt.getTime() < 86400_000) return "You already asked the provider to extend this offer today";
  if (!LIVE_QUOTE.includes(q.status) && q.status !== "expired") return `Offer is ${q.status}`;
  if (!q.validUntil) return "This offer has no validity date";
  if (q.status !== "expired" && q.validUntil.getTime() > now + EXTENSION_WINDOW_DAYS * 86400_000) return "The offer is valid for more than two weeks: ask nearer its date";
  return null;
}

export const ownsQuote = (a: Actor, q: { providerUserId: number; providerProfileId: string }) => q.providerUserId === a.user.id && q.providerProfileId === a.provider?.id;

/** Returns the stored quotation row for a provider (draft or submitted) on a request. */
async function findQuote(tx: DbOrTx, requestId: string, providerUserId: number) {
  return (await tx.select().from(s.quotations).where(and(eq(s.quotations.requestId, requestId), eq(s.quotations.providerUserId, providerUserId))))[0] ?? null;
}

async function writeQuote(tx: DbOrTx, a: Actor, input: QuoteDraftInput, revision: boolean) {
  const r = await assertCanQuote(tx, a, input.requestId);
  let existing = await findQuote(tx, r.id, a.user.id);
  assertSameProfile(a, existing);
  // MWV-N5 (owner decision): after a withdrawal the provider may make a new offer while the request takes offers
  // (assertCanQuote above refused a closed request or a passed deadline). The same row becomes a draft again: its
  // versions and the withdrawal stay in the history; auction offers come back through the auction room
  if (existing && existing.status === "withdrawn" && !revision) {
    if (r.competitionMode === "auction") throw badRequest("In an auction a withdrawn offer comes back through the auction room");
    await moveStatus(tx, { sm: QUOTE_SM, table: s.quotations, entityType: "quotation", id: existing.id, from: "withdrawn", to: "draft", by: "provider", actorUserId: a.user.id, requestId: r.id, reason: "new offer after withdrawal" });
    existing = { ...existing, status: "draft" };
  }
  const editable = revision ? ["submitted", "revised", "shortlisted"] : ["draft"];
  if (existing && !editable.includes(existing.status)) {
    throw badRequest(existing.status === "draft" || !["submitted", "revised", "shortlisted"].includes(existing.status) ? `Quotation is ${existing.status} and cannot be edited` : "This offer was already submitted; send a revision instead");
  }
  if (revision && !existing) throw badRequest("There is no submitted offer to revise");
  // a line priced against a request item quotes that item's exact quantity, so the offer, compare and award stay equal (B5)
  const linked = input.items.filter((i) => i.requestItemId);
  if (linked.length) {
    const reqItems = await tx.select({ id: s.requestItems.id, quantity: s.requestItems.quantity }).from(s.requestItems).where(eq(s.requestItems.requestId, r.id));
    for (const line of linked) {
      const ri = reqItems.find((x) => x.id === line.requestItemId);
      if (!ri) throw badRequest("An offer line points to an item that is not in this request");
      if (!D(line.quantity).eq(D(ri.quantity))) throw badRequest("The quantity of a request item cannot be changed in the offer: quote the requested quantity");
    }
  }
  const { totals, tax, defRate } = await computeAndValidate(input, tx);
  await assertQuotableProducts(tx, a, input.items.map((i) => i.supplierProductId ?? ""));
  // identity leak guard on free text the buyer can see
  const prov = a.provider!;
  const texts = [input.notes, input.inclusions, input.exclusions, input.alternatives, ...input.items.map((i) => `${i.description}`)].filter(Boolean) as string[];
  for (const t of texts) if (containsIdentityLeak(t, prov)) throw badRequest("Remove your business name, email or phone from the quotation text — offers are anonymous until award");
  // payment schedule: in an auction or a tender the request's plan is part of the announced terms; elsewhere the
  // provider accepts the buyer's plan (default) or proposes its own, in shares or in fixed amounts of this offer's total
  const reqPlan = (r.paymentPlan as PaymentPlan | null) ?? null;
  let paymentPlan: PaymentPlan | null = reqPlan;
  const fixedTerms = r.competitionMode === "auction" || Boolean(await tenderFor(tx, r.id));
  if (!fixedTerms && input.paymentPlan !== undefined) {
    if (input.paymentPlan) {
      const itemNos = (await tx.select({ n: s.requestItems.itemNo }).from(s.requestItems).where(eq(s.requestItems.requestId, r.id))).map((x) => x.n);
      const problems = planProblems(input.paymentPlan, { itemNos, total: totals.grandTotal, allowAmounts: true, allowMilestones: true, today: uaeDay(new Date()) });
      if (problems.length) throw badRequest(problems[0]);
      paymentPlan = normalizePlan(input.paymentPlan);
    } else paymentPlan = null;
  }
  let id = existing?.id;
  const vals = {
    paymentPlan,
    pricingModel: input.pricingModel, taxInclusive: input.taxInclusive, subtotal: totals.subtotal, discountTotal: totals.discountTotal,
    transportFee: totals.transportFee, installationFee: totals.installationFee, taxTotal: totals.taxTotal, grandTotal: totals.grandTotal,
    timelineDays: input.timelineDays ?? null, warrantyMonths: input.warrantyMonths ?? null, validUntil: input.validUntil ?? null, paymentTerms: input.paymentTerms ?? null,
    inclusions: input.inclusions ?? null, exclusions: input.exclusions ?? null, alternatives: input.alternatives ?? null, notes: input.notes ?? null,
    taxSnapshot: { ...tax, defaultRatePct: defRate, feeRates: totals.feeRates, computedAt: new Date().toISOString(), policy: "per-line HALF_UP 2dp; tax = sum of rounded line taxes" } as object,
    forRequestVersion: r.version,
  };
  if (!id) {
    id = newId();
    const quoteNo = await nextDocNo(tx, "LAB-QTN");
    await tx.insert(s.quotations).values({ id, quoteNo, requestId: r.id, providerUserId: a.user.id, providerProfileId: prov.id, providerOrgId: prov.orgId ?? null, alias: await nextAlias(tx, r.id), status: "draft", currency: r.currency, ...vals });
  } else {
    await tx.update(s.quotations).set(vals).where(eq(s.quotations.id, id));
    await tx.delete(s.quotationItems).where(eq(s.quotationItems.quotationId, id));
  }
  // a line priced from the merchant's catalog keeps the catalog price next to the price offered (any price may be offered)
  const productIds = [...new Set(input.items.map((x) => x.supplierProductId).filter((x): x is string => !!x))];
  const products = productIds.length ? await tx.select({ id: s.supplierProducts.id, price: s.supplierProducts.price }).from(s.supplierProducts).where(inArray(s.supplierProducts.id, productIds)) : [];
  const tiers = productIds.length ? await tx.select({ productId: s.supplierPriceTiers.productId, minQty: s.supplierPriceTiers.minQty, unitPrice: s.supplierPriceTiers.unitPrice }).from(s.supplierPriceTiers).where(inArray(s.supplierPriceTiers.productId, productIds)) : [];
  const catalogPrice = (productId: string | undefined, qty: string) => {
    if (!productId) return null;
    const p = products.find((x) => x.id === productId);
    return p ? priceForQty(p.price, tiers.filter((x) => x.productId === productId), qty) : null;
  };
  for (const [i, line] of totals.items.entries()) {
    await tx.insert(s.quotationItems).values({ id: newId(), quotationId: id!, catalogUnitPrice: catalogPrice(input.items[i]?.supplierProductId, String(line.quantity)), requestItemId: line.requestItemId ?? null, description: line.description, quantity: String(line.quantity), unit: line.unit ?? null, unitPrice: String(line.unitPrice), discountPct: String(line.discountPct ?? "0"), taxRatePct: String(line.taxRatePct ?? "0"), lineNet: line.lineNet, taxAmount: line.taxAmount, lineTotal: line.lineTotal, isAlternative: Boolean(line.isAlternative), supplierProductId: input.items[i]?.supplierProductId ?? null, sortOrder: i });
  }
  return { id: id!, grandTotal: totals.grandTotal, taxTotal: totals.taxTotal, subtotal: totals.subtotal };
}

async function submitQuote(tx: DbOrTx, a: Actor, quotationId: string) {
  const q = (await tx.select().from(s.quotations).where(eq(s.quotations.id, quotationId)))[0];
  if (!q || !ownsQuote(a, q)) throw notFound("Quotation");
  const r = (await tx.select().from(s.serviceRequests).where(eq(s.serviceRequests.id, q.requestId)))[0];
  if (!r) throw notFound("Request");
  if (!["draft", "submitted", "revised", "shortlisted"].includes(q.status)) throw badRequest(`Quotation is ${q.status}`);
  if (r.status !== "published" || r.quotesDeadline.getTime() <= Date.now()) throw badRequest("The request is closed for new offers");
  await assertCanQuote(tx, a, r.id);
  await assertTenderMayQuote(tx, a, r, true);
  const isRevision = q.status !== "draft";
  // a new offer after a withdrawal (MWV-N5): a draft that was submitted before keeps counting its versions
  const reoffer = q.status === "draft" && Boolean(q.submittedAt);
  // a request with visit times: the first offer comes after a booked (or done) site visit
  if (!isRevision) await (await import("./siteVisits")).assertVisitBeforeOffer(tx, r, a.user.id);
  const newStatus = isRevision ? "revised" : "submitted";
  if (isRevision) assertTransition(QUOTE_SM, q.status as never, newStatus, "provider");
  const now = new Date();
  const version = q.status === "draft" && !reoffer ? 1 : q.version + 1;
  const items = await tx.select().from(s.quotationItems).where(eq(s.quotationItems.quotationId, q.id)).orderBy(asc(s.quotationItems.sortOrder));
  const snapshot = { quotation: { ...q, status: newStatus, version, submittedAt: now, validUntil: q.validUntil }, items };
  await tx.insert(s.quotationVersions).values({ id: newId(), quotationId: q.id, version, snapshot: snapshot as object });
  await moveStatus(tx, { sm: QUOTE_SM, table: s.quotations, entityType: "quotation", id: q.id, from: q.status as QuoteStatus, to: newStatus, by: "provider", actorUserId: a.user.id, requestId: r.id, set: { version, submittedAt: now, needsReconfirmation: false, forRequestVersion: r.version, validUntil: q.validUntil ?? new Date(now.getTime() + 30 * 86400_000), currentVersionId: null } });
  // provider response-time metric: first submission only, so revisions do not inflate the count
  if (!isRevision && !reoffer) {
    const minutes = Math.max(0, Math.round((now.getTime() - r.publishedAt!.getTime()) / 60_000));
    await tx.update(s.providerProfiles).set({ quotesSubmitted: sql`${s.providerProfiles.quotesSubmitted} + 1`, responseMinutesSum: sql`${s.providerProfiles.responseMinutesSum} + ${minutes}`, responseCount: sql`${s.providerProfiles.responseCount} + 1` }).where(eq(s.providerProfiles.id, a.provider!.id));
  }
  if (r.competitionMode !== "auction") {
    await notify(tx, [r.buyerUserId], { type: isRevision ? "quote.revised" : "quote.new", titleAr: isRevision ? "تعديل على عرض" : "عرض جديد", titleEn: isRevision ? "Revised offer" : "New offer", bodyEn: isRevision ? `Offer ${q.alias} on ${r.requestNo} was revised (version ${version}).` : `A new offer arrived for ${r.requestNo}.`, bodyAr: isRevision ? `عدّل المزود ${q.alias} عرضه على الطلب ${r.requestNo} (الإصدار ${version}).` : `وصل عرض جديد على الطلب ${r.requestNo}.`, link: `/app/requests/${r.id}`, dedupeKey: `quote:${q.id}:${version}` });
  }
  await audit(tx, { actorUserId: a.user.id, actorRole: "provider", action: isRevision ? "quote.revise" : "quote.submit", entityType: "quotation", entityId: q.id, after: { version, total: q.grandTotal } });
  return { id: q.id, status: newStatus, version };
}

export const quoteRouter = router({
  /** Provider: save or replace the draft quotation (recomputes everything server-side). */
  saveDraft: actorProcedure.input(quoteDraftInput).mutation(async ({ ctx, input }) => {
    const a = ctx.actor;
    rateLimit(`quote-save:${a.user.id}`, 90, 60_000);
    return db().transaction((tx) => writeQuote(tx, a, input, false));
  }),

  /** Provider: submit (or re-submit a revision of) the quotation. Snapshots the version. */
  submit: actorProcedure.input(z.object({ quotationId: z.string().max(26), confirmAccuracy: z.literal(true) })).mutation(async ({ ctx, input }) => {
    const a = ctx.actor;
    return db().transaction((tx) => submitQuote(tx, a, input.quotationId));
  }),

  /**
   * Provider: change prices/terms of an offer that is already with the buyer and resubmit it as a new version, atomically —
   * the buyer never sees half-edited figures. Only while the request is open; auctions revise through bids.
   */
  submitRevision: actorProcedure.input(quoteDraftInput.extend({ confirmAccuracy: z.literal(true) })).mutation(async ({ ctx, input }) => {
    const a = ctx.actor;
    rateLimit(`quote-save:${a.user.id}`, 90, 60_000);
    const { confirmAccuracy: _c, ...draft } = input;
    return db().transaction(async (tx) => {
      const existing = await findQuote(tx, input.requestId, a.user.id);
      assertSameProfile(a, existing);
      if (!existing || !["submitted", "revised", "shortlisted"].includes(existing.status)) throw badRequest("There is no submitted offer to revise");
      // an offer the buyer set aside can still be revised: the exclusion is private to the buyer, and the revision may change their mind
      const r = (await tx.select({ mode: s.serviceRequests.competitionMode }).from(s.serviceRequests).where(eq(s.serviceRequests.id, input.requestId)))[0];
      if (r?.mode === "auction") throw badRequest("Auction offers are revised by bidding in the auction room");
      await writeQuote(tx, a, draft, true);
      return submitQuote(tx, a, existing.id);
    });
  }),

  /** Provider: withdraw a submitted quotation (RFQ/sealed). Auction withdrawals require the documented request. */
  withdraw: actorProcedure.input(z.object({ quotationId: z.string().max(26), reason: z.string().min(5).max(400) })).mutation(async ({ ctx, input }) => {
    const a = ctx.actor;
    const d = db();
    return d.transaction(async (tx) => {
      const q = (await tx.select().from(s.quotations).where(eq(s.quotations.id, input.quotationId)))[0];
      if (!q || !ownsQuote(a, q)) throw notFound("Quotation");
      const r = (await tx.select().from(s.serviceRequests).where(eq(s.serviceRequests.id, q.requestId)))[0];
      if (r.competitionMode === "auction") throw badRequest("In an auction use the bid withdrawal request; a confirmed bid cannot be raised or silently removed");
      try { assertTransition(QUOTE_SM, q.status as never, "withdrawn", "provider"); } catch (e) { if (e instanceof TransitionError) throw badRequest(e.message); throw e; }
      await moveStatus(tx, { sm: QUOTE_SM, table: s.quotations, entityType: "quotation", id: q.id, from: q.status as QuoteStatus, to: "withdrawn", by: "provider", actorUserId: a.user.id, requestId: r.id, reason: input.reason, set: { withdrawnReason: input.reason } });
      await notify(tx, [r.buyerUserId], { type: "quote.withdrawn", titleEn: "An offer was withdrawn", titleAr: "سُحب عرض", bodyEn: `An offer on ${r.requestNo} was withdrawn by its provider.`, bodyAr: `سحب أحد المزودين عرضه على ${r.requestNo}.`, link: `/app/requests/${r.id}` });
      await audit(tx, { actorUserId: a.user.id, actorRole: "provider", action: "quote.withdraw", entityType: "quotation", entityId: q.id, reason: input.reason });
      return { ok: true };
    });
  }),

  /** Provider: list my quotations. */
  mine: actorProcedure.input(pageInput.extend({ status: z.string().max(20).optional() })).query(async ({ ctx, input }) => {
    const a = ctx.actor;
    const d = db();
    // the open account's offers only (a merchant's offers stay in the merchant account)
    const conds = [eq(s.quotations.providerUserId, a.user.id), a.provider ? eq(s.quotations.providerProfileId, a.provider.id) : sql`1=0`];
    if (input.status) conds.push(eq(s.quotations.status, input.status as never));
    const where = and(...conds);
    const total = Number(((await d.execute(sql`SELECT COUNT(*) as c FROM quotations WHERE ${where}`)) as unknown as [Array<{ c: number }>])[0][0]?.c ?? 0);
    const rows = await d.select({ q: s.quotations, requestNo: s.serviceRequests.requestNo, requestTitle: s.serviceRequests.title, requestStatus: s.serviceRequests.status, buyerAlias: sql<string>`'Client'` }).from(s.quotations).innerJoin(s.serviceRequests, eq(s.serviceRequests.id, s.quotations.requestId)).where(where).orderBy(desc(s.quotations.updatedAt)).limit(input.pageSize).offset((input.page - 1) * input.pageSize);
    // after a decision the provider learns where its offer stood (ranks only, from 3 offers)
    const decided = rows.filter((x) => x.q.status === "rejected" || x.q.status === "expired");
    const { offerPositions } = await import("./offerPosition");
    const posOf = await offerPositions(d, decided.map((x) => x.q.requestId));
    // the buyer's private evaluation (exclusion and its reason) never reaches the provider
    return paged(rows.map(({ q: { excludedAt: _ea, excludedReason: _er, excludedBy: _eb, lossReasons, ...q }, ...r }) => ({ ...q, position: q.status === "rejected" || q.status === "expired" ? posOf(q.id) : null,
      // RC-14: the buyer names one reason for all the losing offers; "price" is not shown on the one that was the cheapest
      lossReasons: q.status === "rejected" ? lossReasonsFor(unpackLossReasons(lossReasons), posOf(q.id)) : [], requestNo: r.requestNo, requestTitle: r.requestTitle, requestStatus: r.requestStatus })), total, input);
  }),

  /** Buyer: list offers on a request. Sealed-bid prices are withheld until the official close. */
  forBuyer: actorProcedure.input(z.object({ requestId: z.string().max(26) })).query(async ({ ctx, input }) => {
    const a = ctx.actor;
    const d = db();
    const r = (await d.select().from(s.serviceRequests).where(eq(s.serviceRequests.id, input.requestId)))[0];
    if (!r) throw notFound("Request");
    assertBuyerAccess(a, r, "quote.view");
    const tnd = await assertTenderViewer(d, a, r);
    const rows = await d.select().from(s.quotations).where(and(eq(s.quotations.requestId, r.id), sql`${s.quotations.status} IN ('submitted','revised','shortlisted','accepted','rejected','withdrawn','expired')`)).orderBy(asc(s.quotations.alias));
    const sealedOpen = sealedBidsOpen(r);
    const activeBids = r.competitionMode === "auction" ? await d.select().from(s.bids).where(and(eq(s.bids.requestId, r.id), eq(s.bids.status, "active"))).orderBy(asc(s.bids.amount)) : [];
    const profiles = rows.length ? await d.select().from(s.providerProfiles).where(inArray(s.providerProfiles.id, rows.map((q) => q.providerProfileId))) : [];
    const pMap = new Map(profiles.map((p) => [p.id, p]));
    const bidByQuote = new Map(activeBids.map((b) => [b.quotationId, b]));
    return rows.map((q) => {
      const p = pMap.get(q.providerProfileId);
      // two-envelope tender: the price stays closed until the offer passed the technical evaluation
      const hide = !sealedOpen || tenderHidesPrice(tnd, q.id);
      const bid = bidByQuote.get(q.id);
      return {
        id: q.id, alias: q.alias, label: aliasLabel(q.alias, "en"), status: q.status, submittedAt: q.submittedAt, shortlisted: q.shortlisted, version: q.version,
        grandTotal: hide ? null : bid ? bid.amount : q.grandTotal, subtotal: hide ? null : q.subtotal, taxTotal: hide ? null : q.taxTotal,
        timelineDays: q.timelineDays, warrantyMonths: q.warrantyMonths, validUntil: q.validUntil, needsReconfirmation: q.needsReconfirmation, pricingModel: q.pricingModel, currency: q.currency,
        provider: p ? { verification: p.verificationStatus, rating: p.reviewCount ? Math.round((p.ratingSum / p.reviewCount) * 10) / 10 : null, reviewCount: p.reviewCount, completedCount: p.completedCount, experienceYears: p.experienceYears } : null,
        isAuctionBid: Boolean(bid),
      };
    });
  }),

  /** Buyer: detailed offer (masked provider identity, no contact info). */
  detail: actorProcedure.input(z.object({ quotationId: z.string().max(26) })).query(async ({ ctx, input }) => {
    const a = ctx.actor;
    const d = db();
    const q = (await d.select().from(s.quotations).where(eq(s.quotations.id, input.quotationId)))[0];
    if (!q) throw notFound("Quotation");
    const r = (await d.select().from(s.serviceRequests).where(eq(s.serviceRequests.id, q.requestId)))[0];
    if (!r) throw notFound("Request");
    const isProvider = q.providerUserId === a.user.id;
    if (!isProvider) assertBuyerAccess(a, r, "quote.view");
    const tnd = isProvider ? null : await assertTenderViewer(d, a, r);
    // an unsubmitted draft belongs to the provider alone
    if (!isProvider && q.status === "draft") throw notFound("Quotation");
    const sealedOpen = sealedBidsOpen(r);
    const hide = !sealedOpen && !isProvider;
    // two-envelope tender: technical content is open, the financial envelope is not
    const hidePrice = hide || (!isProvider && tenderHidesPrice(tnd, q.id));
    const [items, p, versions, bids, atts] = await Promise.all([
      d.select().from(s.quotationItems).where(eq(s.quotationItems.quotationId, q.id)).orderBy(asc(s.quotationItems.sortOrder)),
      d.select().from(s.providerProfiles).where(eq(s.providerProfiles.id, q.providerProfileId)),
      d.select({ version: s.quotationVersions.version, createdAt: s.quotationVersions.createdAt }).from(s.quotationVersions).where(eq(s.quotationVersions.quotationId, q.id)).orderBy(desc(s.quotationVersions.version)),
      d.select({ amount: s.bids.amount, status: s.bids.status, seq: s.bids.seq, createdAt: s.bids.createdAt }).from(s.bids).where(eq(s.bids.quotationId, q.id)).orderBy(asc(s.bids.seq)),
      d.select({ id: s.attachments.id, displayName: s.attachments.displayName, mime: s.attachments.mime, size: s.attachments.size, scanStatus: s.attachments.scanStatus }).from(s.attachments).where(and(eq(s.attachments.quotationId, q.id), eq(s.attachments.context, "quotation"))).orderBy(asc(s.attachments.createdAt)),
    ]);
    const prof = p[0];
    const latestBid = bids.filter((b) => b.status === "active").at(-1);
    const revealed = q.status === "accepted";
    const visibleAtts = hide
      ? []
      : atts
          .filter((att) => att.scanStatus !== "rejected" && att.scanStatus !== "quarantined")
          .map((att) => {
            const leaked = !revealed && !isProvider && (
              filterContactInfo(att.displayName).blocked ||
              (prof ? containsIdentityLeak(att.displayName, { displayName: prof.displayName, legalName: prof.legalName }) : false)
            );
            return { id: att.id, displayName: leaked ? `offer-file-${att.id.slice(-6)}` : att.displayName, mime: att.mime, size: att.size };
          });
    const base = {
      id: q.id, quoteNo: q.quoteNo, alias: q.alias, status: q.status, version: q.version, pricingModel: q.pricingModel, timelineDays: q.timelineDays, warrantyMonths: q.warrantyMonths, validUntil: q.validUntil,
      paymentTerms: hidePrice ? null : q.paymentTerms, paymentPlan: hidePrice ? null : ((q.paymentPlan as PaymentPlan | null) ?? null), inclusions: hide ? null : q.inclusions, exclusions: hide ? null : q.exclusions, alternatives: hide ? null : q.alternatives, notes: hide ? null : q.notes,
      grandTotal: hidePrice ? null : latestBid?.amount ?? q.grandTotal, subtotal: hidePrice ? null : q.subtotal, taxTotal: hidePrice ? null : q.taxTotal, discountTotal: hidePrice ? null : q.discountTotal,
      transportFee: hidePrice ? null : q.transportFee, installationFee: hidePrice ? null : q.installationFee, taxSnapshot: hidePrice ? null : q.taxSnapshot, currency: q.currency, extensionRequestedAt: isProvider ? q.extensionRequestedAt : null, needsReconfirmation: q.needsReconfirmation, submittedAt: q.submittedAt,
      items: hide ? [] : isProvider ? items : items.map(({ supplierProductId: _catalogRef, catalogUnitPrice: _catalogPrice, ...rest }) => (hidePrice ? { ...rest, unitPrice: null, discountPct: null, lineNet: null, taxAmount: null, lineTotal: null } : rest)), attachments: visibleAtts, versions, bidCount: bids.length, bids: isProvider || a.staff ? bids : undefined,
      provider: prof ? { verification: prof.verificationStatus, rating: prof.reviewCount ? Math.round((prof.ratingSum / prof.reviewCount) * 10) / 10 : null, reviewCount: prof.reviewCount, completedCount: prof.completedCount, experienceYears: prof.experienceYears, headline: prof.headline, bio: prof.bio?.slice(0, 600) ?? null } : null,
      revealedIdentity: revealed ? { displayName: prof?.displayName, legalName: prof?.legalName, licenseNo: prof?.licenseNo, userId: q.providerUserId } : null,
    };
    if (hide && !isProvider) return { ...base, sealed: true as const, message: "Sealed bidding: prices and offer details are revealed only after the official close" };
    return { ...base, sealed: false as const, priceSealed: hidePrice };
  }),

  /** Buyer: side-by-side comparison. Never exposes provider identity or competitor data to providers. */
  compare: actorProcedure.input(z.object({ requestId: z.string().max(26) })).query(async ({ ctx, input }) => {
    const a = ctx.actor;
    const d = db();
    const r = (await d.select().from(s.serviceRequests).where(eq(s.serviceRequests.id, input.requestId)))[0];
    if (!r) throw notFound("Request");
    assertBuyerAccess(a, r, "quote.view");
    const tnd = await assertTenderViewer(d, a, r);
    // two-envelope tender: no price comparison before the technical evaluation is closed, then only offers that passed it
    const sealedOpen = sealedBidsOpen(r) && !(tnd?.twoEnvelope && !tnd.technicalClosedAt);
    const rows = (await d.select().from(s.quotations).where(and(eq(s.quotations.requestId, r.id), sql`${s.quotations.status} IN ('submitted','revised','shortlisted')`)).orderBy(asc(s.quotations.alias))).filter((q) => !sealedOpen || !tenderHidesPrice(tnd, q.id));
    const profiles = rows.length ? await d.select().from(s.providerProfiles).where(inArray(s.providerProfiles.id, rows.map((q) => q.providerProfileId))) : [];
    const pMap = new Map(profiles.map((p) => [p.id, p]));
    const bids = r.competitionMode === "auction" ? await d.select().from(s.bids).where(and(eq(s.bids.requestId, r.id), eq(s.bids.status, "active"))) : [];
    const bidByQuote = new Map(bids.map((b) => [b.quotationId, b]));
    if (!sealedOpen) return { sealed: true as const, request: providerView(r), offers: rows.map((q) => ({ id: q.id, alias: q.alias, label: aliasLabel(q.alias, "en") })), count: rows.length };
    const criteria = ((r.evaluationCriteria as { criteria: Array<{ key: string; weight: number }> } | null)?.criteria) ?? [];
    const w = (k: string) => criteria.find((c) => c.key === k)?.weight ?? 0;
    const ids = rows.map((q) => q.id);
    const [reqItems, lines, attCounts] = await Promise.all([
      d.select().from(s.requestItems).where(eq(s.requestItems.requestId, r.id)).orderBy(asc(s.requestItems.itemNo)),
      ids.length ? d.select().from(s.quotationItems).where(inArray(s.quotationItems.quotationId, ids)).orderBy(asc(s.quotationItems.sortOrder)) : Promise.resolve([] as Array<typeof s.quotationItems.$inferSelect>),
      ids.length ? d.select({ q: s.attachments.quotationId, n: sql<number>`COUNT(*)` }).from(s.attachments).where(and(inArray(s.attachments.quotationId, ids), eq(s.attachments.context, "quotation"))).groupBy(s.attachments.quotationId) : Promise.resolve([] as Array<{ q: string | null; n: number }>),
    ]);
    /**
     * Specification coverage, shown with its formula: each mandatory request item counts 1 when a
     * main (non-alternative) line covers its full quantity, 0.5 when only an alternative or a smaller
     * quantity is offered, 0 when it is missing. Optional items are listed but do not lower the score.
     */
    const coverageOf = (qid: string) => {
      const mine = lines.filter((l) => l.quotationId === qid);
      const mandatory = reqItems.filter((i) => i.isMandatory);
      let points = 0;
      const missing: string[] = [];
      const partial: string[] = [];
      for (const it of reqItems) {
        const main = mine.filter((l) => l.requestItemId === it.id && !l.isAlternative);
        const alt = mine.filter((l) => l.requestItemId === it.id && l.isAlternative);
        const qty = main.reduce((sum, l) => sum + Number(l.quantity), 0);
        const full = main.length > 0 && qty + 1e-9 >= Number(it.quantity);
        const some = main.length > 0 || alt.length > 0;
        if (it.isMandatory) points += full ? 1 : some ? 0.5 : 0;
        if (!some) missing.push(it.id); else if (!full) partial.push(it.id);
      }
      const unlinked = reqItems.length ? mine.filter((l) => !l.requestItemId).length : 0;
      return { pct: mandatory.length ? Math.round((points / mandatory.length) * 100) : 100, missingItemIds: missing, partialItemIds: partial, alternatives: mine.filter((l) => l.isAlternative).length, unlinkedLines: unlinked, complete: missing.length === 0 && partial.length === 0 };
    };
    const totals = rows.map((q) => Number(bidByQuote.get(q.id)?.amount ?? q.grandTotal));
    // price facts compare like with like: only offers that cover every item compete on price
    const coverage = rows.map((q) => coverageOf(q.id));
    const comparable = totals.filter((_, i) => coverage[i].complete && !rows[i].excludedAt);
    const priced = comparable.length ? comparable : totals.filter((_, i) => !rows[i].excludedAt);
    const minT = priced.length ? Math.min(...priced) : null;
    const maxT = priced.length ? Math.max(...priced) : null;
    const avgT = priced.length ? priced.reduce((a2, b2) => a2 + b2, 0) / priced.length : null;
    const active = rows.map((q) => !q.excludedAt);
    const tls = rows.filter((q, i) => active[i]).map((q) => q.timelineDays ?? Infinity);
    const minTl = tls.length ? Math.min(...tls) : Infinity;
    const wars = rows.filter((q, i) => active[i] && q.warrantyMonths != null).map((q) => q.warrantyMonths!);
    const maxWar = wars.length ? Math.max(...wars) : null;
    const wSum = criteria.reduce((s2, c) => s2 + c.weight, 0) || 1;
    const { providerTracksFor, trackKey } = await import("./providerTrack");
    const tracks = await providerTracksFor(d, rows.map((q) => ({ userId: q.providerUserId, orgId: q.providerOrgId ?? null })));
    const speed = await responseStatsFor(d, rows.map((q) => { const p = pMap.get(q.providerProfileId)!; return { userId: q.providerUserId, responseMinutesSum: p.responseMinutesSum, responseCount: p.responseCount }; }));
    const offers = rows.map((q, i) => {
      const p = pMap.get(q.providerProfileId)!;
      const sp = speed.get(q.providerUserId);
      const rating = p.reviewCount ? p.ratingSum / p.reviewCount : null;
      const total = totals[i];
      const cov = coverage[i];
      // price score uses the like-for-like minimum; an incomplete offer is scored on what it covers, never above 100
      const score = (w("price") * (minT ? Math.min(100, (minT / total) * 100) : 0) + w("timeline") * (q.timelineDays ? (minTl / q.timelineDays) * 100 : 0) + w("rating") * ((rating ?? 0) * 20) + w("verification") * (p.verificationStatus === "verified" ? 100 : 0) + w("warranty") * Math.min(100, ((q.warrantyMonths ?? 0) / 24) * 100)) / wSum;
      const expired = Boolean(q.validUntil && q.validUntil.getTime() < Date.now());
      return {
        id: q.id, alias: q.alias, label: aliasLabel(q.alias, "en"), status: q.status, total, currency: q.currency, subtotal: q.subtotal, taxTotal: q.taxTotal, taxInclusive: q.taxInclusive, transportFee: q.transportFee, installationFee: q.installationFee, discountTotal: q.discountTotal,
        timelineDays: q.timelineDays, warrantyMonths: q.warrantyMonths, paymentTerms: q.paymentTerms, paymentPlan: (q.paymentPlan as PaymentPlan | null) ?? null, paymentPlanDiffers: !samePlan(q.paymentPlan as PaymentPlan | null, r.paymentPlan as PaymentPlan | null), inclusions: q.inclusions, exclusions: q.exclusions, alternatives: q.alternatives, validUntil: q.validUntil, shortlisted: q.shortlisted, needsReconfirmation: q.needsReconfirmation,
        verification: p.verificationStatus, rating: rating === null ? null : Math.round(rating * 10) / 10, reviewCount: p.reviewCount, completedCount: p.completedCount, experienceYears: p.experienceYears,
        response: { replyHours: sp?.replyHours ?? null, offerHours: sp?.offerHours ?? null },
        /** stated working days and hours, and a day off running now (no identity in either) */
        availability: (() => { const sc = parseSchedule(p.workSchedule); const off = dayOffNow(sc); return sc ? { week: sc.week, offUntil: off?.to ?? null, workingNow: workingNow(sc) } : null; })(),
        /** finished projects: completion, on-time delivery, disputes lost (rates only from 3 projects; identity stays hidden) */
        track: tracks.get(trackKey({ userId: q.providerUserId, orgId: q.providerOrgId ?? null }))!,
        pricingModel: q.pricingModel, isAuctionBid: Boolean(bidByQuote.get(q.id)),
        submittedAt: q.submittedAt, updatedAt: q.updatedAt, version: q.version, revised: q.status === "revised" || q.version > 1,
        attachmentsCount: Number(attCounts.find((x) => x.q === q.id)?.n ?? 0),
        excluded: q.excludedAt ? { at: q.excludedAt, reason: q.excludedReason } : null, expired, extensionRequestedAt: q.extensionRequestedAt, canAskExtension: !extensionCheck(q, r),
        coverage: cov,
        lines: lines.filter((l) => l.quotationId === q.id).map((l) => ({ requestItemId: l.requestItemId, description: l.description, quantity: l.quantity, unit: l.unit, unitPrice: l.unitPrice, lineTotal: l.lineTotal, taxRatePct: l.taxRatePct, isAlternative: l.isAlternative })),
        valueScore: Math.round(score * 10) / 10,
        flags: {
          cheapest: active[i] && (cov.complete || !comparable.length) && total === minT, fastest: active[i] && q.timelineDays !== null && q.timelineDays === minTl,
          longestWarranty: active[i] && maxWar !== null && maxWar > 0 && q.warrantyMonths === maxWar,
          topRated: false as boolean, mostComplete: false as boolean, bestValue: false as boolean,
          needsClarification: q.needsReconfirmation, incomplete: !cov.complete || q.timelineDays === null || q.warrantyMonths === null, updated: q.status === "revised" || q.version > 1,
        },
        dataCompleteness: { hasRating: p.reviewCount > 0, hasTimeline: q.timelineDays !== null, hasWarranty: q.warrantyMonths !== null },
      };
    });
    const live = offers.filter((o) => !o.excluded);
    const topRating = Math.max(0, ...live.filter((o) => o.reviewCount > 0).map((o) => o.rating ?? 0));
    const topCov = Math.max(0, ...live.map((o) => o.coverage.pct));
    const best = live.length ? live.reduce((m, o) => (o.valueScore > m.valueScore ? o : m), live[0]) : null;
    for (const o of live) {
      o.flags.topRated = topRating > 0 && o.reviewCount > 0 && o.rating === topRating;
      o.flags.mostComplete = live.length > 1 && o.coverage.pct === topCov && live.some((x) => x.coverage.pct < topCov);
      o.flags.bestValue = live.length > 1 && o.id === best?.id;
    }
    const summary = {
      count: offers.length, active: live.length, excluded: offers.length - live.length,
      min: minT, avg: avgT === null ? null : Math.round(avgT * 100) / 100, max: maxT, pricedOn: comparable.length ? "complete" as const : "all" as const,
      complete: live.filter((o) => o.coverage.complete).length, budget: r.budget, currency: r.currency, deadline: r.quotesDeadline, startDate: r.startDate,
    };
    const items = reqItems.map((i) => ({ id: i.id, itemNo: i.itemNo, description: i.description, quantity: i.quantity, unit: i.unit, isMandatory: i.isMandatory, alternativesAllowed: i.alternativesAllowed }));
    // offers that lapsed while the buyer was deciding: kept out of the comparison, but the buyer can ask for them back
    const lapsed = await d.select({ id: s.quotations.id, alias: s.quotations.alias, grandTotal: s.quotations.grandTotal, currency: s.quotations.currency, validUntil: s.quotations.validUntil, extensionRequestedAt: s.quotations.extensionRequestedAt })
      .from(s.quotations).where(and(eq(s.quotations.requestId, r.id), eq(s.quotations.status, "expired"))).orderBy(asc(s.quotations.alias));
    const expiredOffers = lapsed.map((x) => ({ ...x, label: aliasLabel(x.alias, "en"), canAskExtension: !extensionCheck({ status: "expired", validUntil: x.validUntil, extensionRequestedAt: x.extensionRequestedAt }, r) }));
    return { sealed: false as const, request: providerView(r), offers, expiredOffers, summary, items, bestValueId: offers.length > 1 ? best?.id ?? null : null, weights: criteria, cheapestNote: "The cheapest offer is shown as a fact, not as a recommendation." };
  }),

  shortlist: actorProcedure.input(z.object({ quotationId: z.string().max(26), shortlisted: z.boolean() })).mutation(async ({ ctx, input }) => {
    const a = ctx.actor;
    const d = db();
    return d.transaction(async (tx) => {
      const q = (await tx.select().from(s.quotations).where(eq(s.quotations.id, input.quotationId)))[0];
      if (!q) throw notFound("Quotation");
      const r = (await tx.select().from(s.serviceRequests).where(eq(s.serviceRequests.id, q.requestId)))[0];
      assertBuyerAccess(a, r, "quote.decide");
      if (!["submitted", "revised", "shortlisted"].includes(q.status)) throw badRequest("Only submitted offers can be shortlisted");
      if (input.shortlisted && q.excludedAt) throw badRequest("Reconsider the offer before shortlisting it");
      const status = input.shortlisted ? (q.status === "shortlisted" ? "shortlisted" : "shortlisted") : "submitted";
      await tx.update(s.quotations).set({ shortlisted: input.shortlisted, status }).where(eq(s.quotations.id, q.id));
      return { ok: true };
    });
  }),

  /** Buyer's internal evaluation: set an offer aside (or bring it back). Not a rejection: the provider is not told and nothing is final. */
  exclude: actorProcedure.input(z.object({ quotationId: z.string().max(26), excluded: z.boolean(), reason: z.string().trim().max(300).optional() })).mutation(async ({ ctx, input }) => {
    const a = ctx.actor;
    const d = db();
    const q = (await d.select().from(s.quotations).where(eq(s.quotations.id, input.quotationId)))[0];
    if (!q) throw notFound("Quotation");
    const r = (await d.select().from(s.serviceRequests).where(eq(s.serviceRequests.id, q.requestId)))[0];
    assertBuyerAccess(a, r, "quote.decide");
    if (!["submitted", "revised", "shortlisted"].includes(q.status)) throw badRequest(`Offer is ${q.status}`);
    if (input.excluded && (!input.reason || input.reason.length < 3)) throw badRequest("Give a short reason for excluding the offer");
    if (!input.excluded) {
      const tnd = await tenderFor(d, r!.id);
      if (tnd?.technicalClosedAt && tnd.twoEnvelope && !technicalResultsOf(tnd)[q.id]?.passed) throw badRequest("This offer did not pass the technical evaluation of the tender");
    }
    await d.update(s.quotations).set(input.excluded ? { excludedAt: new Date(), excludedReason: input.reason ?? null, excludedBy: a.user.id, shortlisted: false, status: q.status === "shortlisted" ? "submitted" : q.status } : { excludedAt: null, excludedReason: null, excludedBy: null }).where(eq(s.quotations.id, q.id));
    await audit(d, { actorUserId: a.user.id, actorRole: actorLabel(a), action: input.excluded ? "quote.exclude" : "quote.reconsider", entityType: "quotation", entityId: q.id, reason: input.reason?.slice(0, 300) });
    return { ok: true };
  }),

  requestRevision: actorProcedure.input(z.object({ quotationId: z.string().max(26), message: z.string().min(5).max(2000) })).mutation(async ({ ctx, input }) => {
    const a = ctx.actor;
    const d = db();
    const q = (await d.select().from(s.quotations).where(eq(s.quotations.id, input.quotationId)))[0];
    if (!q) throw notFound("Quotation");
    const r = (await d.select().from(s.serviceRequests).where(eq(s.serviceRequests.id, q.requestId)))[0];
    assertBuyerAccess(a, r, "quote.decide");
    if (!["submitted", "revised", "shortlisted"].includes(q.status)) throw badRequest("Offer cannot be revised in its current status");
    await d.update(s.quotations).set({ needsReconfirmation: true }).where(eq(s.quotations.id, q.id));
    await notify(d, [q.providerUserId], { type: "quote.revision_requested", titleEn: "Buyer requested a revision", titleAr: "طلب المشتري تعديل العرض", bodyEn: input.message.slice(0, 200), bodyAr: input.message.slice(0, 200), link: `/provider/quotes?quote=${q.id}`, priority: "high", dedupeKey: `rev:${q.id}:${Date.now()}` });
    await audit(d, { actorUserId: a.user.id, actorRole: actorLabel(a), action: "quote.requestRevision", entityType: "quotation", entityId: q.id, reason: input.message.slice(0, 400) });
    return { ok: true };
  }),

  /**
   * Buyer: ask the provider to keep an offer valid for longer — before it lapses (within two weeks of its date) or
   * after it expired while the buyer was still deciding. Once a day at most; the provider decides the new date.
   */
  requestExtension: actorProcedure.input(z.object({ quotationId: z.string().max(26) })).mutation(async ({ ctx, input }) => {
    const a = ctx.actor;
    const d = db();
    const q = (await d.select().from(s.quotations).where(eq(s.quotations.id, input.quotationId)))[0];
    if (!q) throw notFound("Quotation");
    const r = (await d.select().from(s.serviceRequests).where(eq(s.serviceRequests.id, q.requestId)))[0];
    assertBuyerAccess(a, r, "quote.decide");
    const now = Date.now();
    const chk = extensionCheck(q, r!, now);
    if (chk) throw badRequest(chk);
    await d.update(s.quotations).set({ extensionRequestedAt: new Date(now), extensionRequestedBy: a.user.id }).where(eq(s.quotations.id, q.id));
    await notify(d, [q.providerUserId], { type: "quote.extension_requested", titleAr: "طلب المشتري تمديد صلاحية عرضك", titleEn: "The buyer asked you to extend your offer", bodyAr: `على الطلب ${r!.requestNo}. اختر تاريخاً جديداً لصلاحية العرض إن كنت ما زلت ملتزماً بأسعاره.`, bodyEn: `On ${r!.requestNo}. Choose a new validity date if you still stand by its prices.`, link: `/provider/quotes?quote=${q.id}` });
    await audit(d, { actorUserId: a.user.id, actorRole: actorLabel(a), action: "quote.requestExtension", entityType: "quotation", entityId: q.id });
    return { ok: true };
  }),

  /**
   * Provider: keep my offer valid until a later date (same prices and terms). An offer that already expired comes back
   * only when the buyer asked for it and the request can still be awarded.
   */
  extendValidity: actorProcedure.input(z.object({ quotationId: z.string().max(26), validUntil: z.coerce.date() })).mutation(async ({ ctx, input }) => {
    const a = ctx.actor;
    const d = db();
    return d.transaction(async (tx) => {
      const q = (await tx.select().from(s.quotations).where(eq(s.quotations.id, input.quotationId)).for("update"))[0];
      if (!q || !ownsQuote(a, q)) throw notFound("Quotation");
      const r = (await tx.select().from(s.serviceRequests).where(eq(s.serviceRequests.id, q.requestId)))[0];
      if (!r) throw notFound("Request");
      if (!AWARDABLE_REQUEST.includes(r.status)) throw badRequest("The request is no longer open for awards");
      const now = Date.now();
      const until = input.validUntil.getTime();
      if (until < now + 86400_000) throw badRequest("Choose a date at least one day from now");
      if (until > now + MAX_EXTENSION_DAYS * 86400_000) throw badRequest(`Choose a date within ${MAX_EXTENSION_DAYS} days`);
      if (q.validUntil && until <= q.validUntil.getTime()) throw badRequest("The new date must be later than the current one");
      let status = q.status;
      if (q.status === "expired") {
        if (!q.extensionRequestedAt) throw badRequest("An expired offer can be extended only at the buyer's request");
        status = q.shortlisted ? "shortlisted" : q.version > 1 ? "revised" : "submitted";
        try { assertTransition(QUOTE_SM, "expired", status as never, "provider"); } catch (e) { if (e instanceof TransitionError) throw badRequest(e.message); throw e; }
      } else if (!LIVE_QUOTE.includes(q.status)) throw badRequest(`Offer is ${q.status}`);
      await tx.update(s.quotations).set({ validUntil: input.validUntil, status, extensionRequestedAt: null, extensionRequestedBy: null }).where(eq(s.quotations.id, q.id));
      const day = input.validUntil.toISOString().slice(0, 10);
      await notify(tx, [r.buyerUserId], { type: "quote.extended", titleAr: "مُدّدت صلاحية عرض", titleEn: "An offer was extended", bodyAr: `مدّد أحد المزودين صلاحية عرضه على ${r.requestNo} حتى ${day} بنفس الأسعار.`, bodyEn: `A provider extended their offer on ${r.requestNo} until ${day} at the same prices.`, link: `/app/requests/${r.id}` });
      await audit(tx, { actorUserId: a.user.id, actorRole: "provider", action: "quote.extendValidity", entityType: "quotation", entityId: q.id, before: { validUntil: q.validUntil, status: q.status }, after: { validUntil: input.validUntil, status } });
      return { ok: true, status };
    });
  }),

  /** Buyer: close the request early (auction or sealed must be at/after the deadline; RFQ can close at any time). */
  close: actorProcedure.input(z.object({ requestId: z.string().max(26) })).mutation(async ({ ctx, input }) => {
    const a = ctx.actor;
    const d = db();
    return d.transaction(async (tx) => {
      const r = (await tx.select().from(s.serviceRequests).where(eq(s.serviceRequests.id, input.requestId)))[0];
      if (!r) throw notFound("Request");
      assertBuyerAccess(a, r, "quote.decide");
      if (r.status !== "published") throw badRequest(`Request is ${r.status}`);
      if (r.competitionMode === "auction" && r.quotesDeadline.getTime() > Date.now()) throw badRequest("An auction can only be closed at or after its end time");
      if (r.competitionMode === "sealed" && !sealedBidsOpen(r)) throw badRequest("Sealed bidding can only be closed at or after the official offers deadline");
      assertTransition(QUOTE_SM, "submitted", "rejected", "system"); // no-op sanity for state machine import usage
      const bids = r.competitionMode === "auction" ? await tx.select({ u: s.bids.providerUserId }).from(s.bids).where(eq(s.bids.requestId, r.id)) : [];
      // RQ-1: providers whose offers are still live are told too (an RFQ has no bids); their offers stay for the buyer to decide
      const quoters = await tx.select({ u: s.quotations.providerUserId }).from(s.quotations).where(and(eq(s.quotations.requestId, r.id), inArray(s.quotations.status, [...OPEN_QUOTE_STATES])));
      const providers = [...new Set([...bids.map((b) => b.u), ...quoters.map((q) => q.u)])];
      await moveStatus(tx, { sm: REQUEST_SM, table: s.serviceRequests, entityType: "service_request", id: r.id, from: "published", to: "closed", by: "buyer", actorUserId: a.user.id, requestId: r.id, set: { closedAt: new Date() } });
      await tx.update(s.auctions).set({ status: "closed" }).where(and(eq(s.auctions.requestId, r.id), sql`${s.auctions.status} IN ('scheduled','running')`));
      await notifySides(tx, { buyers: [r.buyerUserId], providers }, { type: "request.closed", titleEn: "Request closed for offers", titleAr: "أُغلق الطلب", bodyEn: `Offers are closed on ${r.requestNo}. The buyer will choose within the offers' validity.`, bodyAr: `أُغلقت العروض على ${r.requestNo}. سيختار المشتري خلال صلاحية العروض.` }, { buyer: `/app/requests/${r.id}`, provider: `/provider/opportunities/${r.id}` });
      await audit(tx, { actorUserId: a.user.id, actorRole: actorLabel(a), action: "request.close", entityType: "service_request", entityId: r.id });
      return { ok: true };
    });
  }),
});

export function assertBuyerAccess(a: Actor, r: typeof s.serviceRequests.$inferSelect | undefined, cap: "quote.view" | "quote.decide" | "request.publish" | "request.cancel") {
  if (!r) throw notFound("Request");
  // deciding or publishing commits the account the request belongs to: it has to be running (viewing never needs it)
  const commits = cap === "quote.decide" || cap === "request.publish";
  if (r.buyerUserId === a.user.id) {
    if (commits) {
      const own = r.buyerOrgId ? orgMembership(a, r.buyerOrgId) : null;
      if (own) assertOrgRunning(own.org);
      else if (!r.buyerOrgId) assertPersonalRunning(a);
    }
    return;
  }
  if (r.buyerOrgId) {
    const m = orgMembership(a, r.buyerOrgId);
    if (m) {
      requireOrgCap(a, r.buyerOrgId, cap);
      if (commits) assertOrgRunning(m.org);
      return;
    }
  }
  if (a.staff && false) return; // staff never get implicit access to a request's commercial content
  throw notFound("Request");
}

export { providerView, orgMembership };
