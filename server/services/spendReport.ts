/**
 * Monthly spend report for a buyer company: what was awarded, invoiced and paid in a calendar month
 * (UAE time), where it went (service, branch, provider, requester) and what competition saved.
 * Read-only, from the existing tables. Amounts are AED; other currencies are counted apart, never mixed in.
 */
import { z } from "zod";
import { creditedFor } from "./credits";
import { and, eq, gte, inArray, isNotNull, lt, or, sql } from "drizzle-orm";
import * as s from "../../drizzle/schema";
import { router } from "../_core/trpc";
import { actorProcedure, db, requireOrgCap } from "./core";
import { allCategories } from "./catalog";
import { computeSavings } from "./favorites";
import { changePct, isMonthKey, monthOf, monthRange, monthsEnding } from "../../shared/spendMonth";
import { round2 } from "../../shared/money";

const r2 = (n: number) => Math.round(n * 100) / 100;
/** Money summed in whole fils (exact integers), never in fractional floats (F4). */
const fils = (v: string | number | { toString(): string } | null | undefined) => Math.round(Number(round2(String(v ?? 0))) * 100);
const aed = (f: number) => f / 100;
const TREND_MONTHS = 12;
const OPEN_INVOICE = ["issued", "pending", "partially_paid", "overdue"] as const;
const BILLABLE = ["invoice", "payment_claim"] as const;

type Bucket = { key: string; nameAr: string; nameEn: string; amount: number; count: number };
function addTo(map: Map<string, Bucket>, key: string, nameAr: string, nameEn: string, amount: number) {
  const b = map.get(key) ?? { key, nameAr, nameEn, amount: 0, count: 0 };
  b.amount = (Math.round(b.amount * 100) + Math.round(amount * 100)) / 100;
  b.count += 1;
  map.set(key, b);
}
const ranked = (map: Map<string, Bucket>, total: number) =>
  [...map.values()].sort((a, b) => b.amount - a.amount).map((b) => ({ ...b, amount: r2(b.amount), share: total ? Math.round((b.amount / total) * 1000) / 10 : 0 }));

export async function spendReport(orgId: string, month: string, now = new Date()) {
  const d = db();
  const { start, end } = monthRange(month);
  const trendKeys = monthsEnding(month, TREND_MONTHS);
  const trendStart = monthRange(trendKeys[0]).start;

  const [awardRows, invoiceRows, paymentRows, openRows, posted] = await Promise.all([
    d.select({
      id: s.awards.id, awardNo: s.awards.awardNo, requestId: s.awards.requestId, amount: s.awards.amount, currency: s.awards.currency, createdAt: s.awards.createdAt, providerUserId: s.awards.providerUserId, providerProfileId: s.quotations.providerProfileId,
      budget: s.serviceRequests.budget, categoryId: s.serviceRequests.categoryId, branchId: s.serviceRequests.branchId, costCenterId: s.serviceRequests.costCenterId, internalRef: s.serviceRequests.internalRef, createdByUserId: s.serviceRequests.createdByUserId, requestNo: s.serviceRequests.requestNo, title: s.serviceRequests.title,
    }).from(s.awards).innerJoin(s.serviceRequests, eq(s.serviceRequests.id, s.awards.requestId)).leftJoin(s.quotations, eq(s.quotations.id, s.awards.quotationId))
      .where(and(eq(s.awards.buyerOrgId, orgId), eq(s.awards.status, "active"), gte(s.awards.createdAt, trendStart), lt(s.awards.createdAt, end))),
    d.select({ total: s.invoices.total, currency: s.invoices.currency, issuedAt: s.invoices.issuedAt }).from(s.invoices)
      .where(and(eq(s.invoices.buyerOrgId, orgId), inArray(s.invoices.type, [...BILLABLE]), sql`${s.invoices.status} NOT IN ('draft','cancelled')`, isNotNull(s.invoices.issuedAt), gte(s.invoices.issuedAt, trendStart), lt(s.invoices.issuedAt, end))),
    d.select({ amount: s.payments.amount, currency: s.payments.currency, paidAt: s.payments.paidAt, createdAt: s.payments.createdAt }).from(s.payments).innerJoin(s.invoices, eq(s.invoices.id, s.payments.invoiceId))
      .where(and(eq(s.invoices.buyerOrgId, orgId), eq(s.payments.status, "confirmed"), or(and(isNotNull(s.payments.paidAt), gte(s.payments.paidAt, trendStart), lt(s.payments.paidAt, end)), and(sql`${s.payments.paidAt} IS NULL`, gte(s.payments.createdAt, trendStart), lt(s.payments.createdAt, end))))),
    d.select({ id: s.invoices.id, total: s.invoices.total, paid: s.invoices.amountPaid, currency: s.invoices.currency, status: s.invoices.status }).from(s.invoices)
      .where(and(eq(s.invoices.buyerOrgId, orgId), inArray(s.invoices.type, [...BILLABLE]), inArray(s.invoices.status, [...OPEN_INVOICE]))),
    d.select({ n: sql<number>`COUNT(*)` }).from(s.serviceRequests).where(and(eq(s.serviceRequests.buyerOrgId, orgId), isNotNull(s.serviceRequests.publishedAt), gte(s.serviceRequests.publishedAt, start), lt(s.serviceRequests.publishedAt, end))),
  ]);

  // 12-month trend (AED)
  const trend = new Map(trendKeys.map((k) => [k, { month: k, awarded: 0, invoiced: 0, paid: 0 }]));
  let otherCurrency = 0;
  for (const a of awardRows) { if (a.currency !== "AED") { if (monthOf(a.createdAt) === month) otherCurrency++; continue; } const t = trend.get(monthOf(a.createdAt)); if (t) t.awarded += fils(a.amount); }
  for (const i of invoiceRows) { if (i.currency !== "AED" || !i.issuedAt) continue; const t = trend.get(monthOf(i.issuedAt)); if (t) t.invoiced += fils(i.total); }
  for (const p of paymentRows) { if (p.currency !== "AED") continue; const t = trend.get(monthOf(p.paidAt ?? p.createdAt)); if (t) t.paid += fils(p.amount); }
  const trendOut = [...trend.values()].map((t) => ({ month: t.month, awarded: aed(t.awarded), invoiced: aed(t.invoiced), paid: aed(t.paid) }));
  const curF = trend.get(month)!;
  const cur = { awarded: aed(curF.awarded), invoiced: aed(curF.invoiced), paid: aed(curF.paid) };
  const prev = trendOut[trendOut.length - 2];

  // this month's awards, broken down
  const monthAwards = awardRows.filter((a) => a.currency === "AED" && monthOf(a.createdAt) === month);
  const total = aed(monthAwards.reduce((n, a) => n + fils(a.amount), 0));
  const ccIds = [...new Set(monthAwards.map((a) => a.costCenterId).filter((x): x is string => !!x))];
  const ccRows = ccIds.length ? await d.select({ id: s.costCenters.id, code: s.costCenters.code, name: s.costCenters.name, budgetAmount: s.costCenters.budgetAmount }).from(s.costCenters).where(and(inArray(s.costCenters.id, ccIds), eq(s.costCenters.orgId, orgId))) : [];
  const [cats, branchRows, provRows, userRows, savings] = await Promise.all([
    allCategories(),
    (() => { const ids = [...new Set(monthAwards.map((a) => a.branchId).filter((x): x is string => !!x))]; return ids.length ? d.select({ id: s.branches.id, name: s.branches.name }).from(s.branches).where(and(inArray(s.branches.id, ids), eq(s.branches.orgId, orgId))) : Promise.resolve([]); })(),
    (() => { const ids = [...new Set(monthAwards.map((a) => a.providerUserId))]; return ids.length ? d.select({ id: s.providerProfiles.id, userId: s.providerProfiles.userId, displayName: s.providerProfiles.displayName, orgName: s.organizations.name, nameAr: s.organizations.nameAr, nameEn: s.organizations.nameEn })
      .from(s.providerProfiles).leftJoin(s.organizations, eq(s.organizations.id, s.providerProfiles.orgId)).where(inArray(s.providerProfiles.userId, ids)) : Promise.resolve([]); })(),
    (() => { const ids = [...new Set(monthAwards.map((a) => a.createdByUserId))]; return ids.length ? d.select({ id: s.users.id, name: s.users.name }).from(s.users).where(inArray(s.users.id, ids)) : Promise.resolve([]); })(),
    computeSavings(d, monthAwards),
  ]);
  const byCostCenter = new Map<string, Bucket>();
  const byCategory = new Map<string, Bucket>(), byBranch = new Map<string, Bucket>(), byProvider = new Map<string, Bucket>(), byRequester = new Map<string, Bucket>();
  const rows = monthAwards.map((a) => {
    const amt = aed(fils(a.amount));
    const cat = cats.find((c) => c.id === a.categoryId);
    addTo(byCategory, a.categoryId ?? "-", cat?.nameAr ?? "غير مصنّف", cat?.nameEn ?? "Uncategorised", amt);
    const br = branchRows.find((b) => b.id === a.branchId);
    addTo(byBranch, br?.id ?? "-", br?.name ?? "بدون فرع", br?.name ?? "No branch", amt);
    const cc = ccRows.find((c) => c.id === a.costCenterId);
    addTo(byCostCenter, cc?.id ?? "-", cc ? `${cc.code} · ${cc.name}` : "بدون مركز تكلفة", cc ? `${cc.code} · ${cc.name}` : "No cost center", amt);
    // awarded providers are revealed to the buyer: their name is the buyer's to see here
    // the profile that won (a person's merchant and service profiles are different businesses)
    const pv = provRows.find((p) => p.id === a.providerProfileId) ?? provRows.find((p) => p.userId === a.providerUserId);
    const pAr = pv?.nameAr || pv?.orgName || pv?.displayName || "—";
    const pEn = pv?.nameEn || pv?.orgName || pv?.displayName || "—";
    addTo(byProvider, a.providerProfileId ?? String(a.providerUserId), pAr, pEn, amt);
    const u = userRows.find((x) => x.id === a.createdByUserId);
    addTo(byRequester, String(a.createdByUserId), u?.name || "عضو", u?.name || "Member", amt);
    return { awardNo: a.awardNo, requestId: a.requestId, requestNo: a.requestNo, title: a.title, date: a.createdAt, amount: r2(amt), categoryAr: cat?.nameAr ?? null, categoryEn: cat?.nameEn ?? null, branch: br?.name ?? null, costCenter: cc ? `${cc.code} · ${cc.name}` : null, internalRef: a.internalRef ?? null, providerAr: pAr, providerEn: pEn };
  }).sort((a, b) => b.amount - a.amount);

  // credit notes (B8) reduce what is still owed on an invoice
  const openCredited = await creditedFor(d, openRows.map((i) => i.id));
  const outstanding = aed(openRows.filter((i) => i.currency === "AED").reduce((n, i) => n + Math.max(0, fils(i.total) - fils(i.paid) - fils(openCredited.get(i.id) ?? 0)), 0));
  return {
    month, currency: "AED", generatedAt: now,
    totals: {
      awarded: r2(cur.awarded), awards: monthAwards.length, invoiced: r2(cur.invoiced), paid: r2(cur.paid),
      requestsPosted: Number(posted[0]?.n ?? 0),
      outstanding: r2(outstanding), overdueInvoices: openRows.filter((i) => i.status === "overdue").length,
      awardedChangePct: changePct(cur.awarded, prev?.awarded ?? 0), previousAwarded: prev?.awarded ?? 0,
    },
    savings: { savedVsBudget: savings.savedVsBudget, withBudget: savings.withBudget, savedVsAverage: savings.savedVsAverage, withCompetition: savings.withCompetition, offersPerRequest: savings.offersPerRequest },
    otherCurrencyAwards: otherCurrency,
    trend: trendOut,
    byCategory: ranked(byCategory, total), byBranch: ranked(byBranch, total), byCostCenter: ranked(byCostCenter, total), byProvider: ranked(byProvider, total), byRequester: ranked(byRequester, total),
    awards: rows,
  };
}

export const spendRouter = router({
  monthly: actorProcedure.input(z.object({ orgId: z.string().max(26), month: z.string().refine(isMonthKey, "Month must be YYYY-MM").optional() })).query(async ({ ctx, input }) => {
    requireOrgCap(ctx.actor, input.orgId, "reports.view");
    const now = new Date();
    const current = monthOf(now);
    const month = input.month && input.month <= current ? input.month : current;
    return spendReport(input.orgId, month, now);
  }),
});
