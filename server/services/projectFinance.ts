/**
 * The financial summary of one transaction (project), read from the existing rows only. No figure is stored here:
 * every number comes from the contract, its approved change orders, the project's invoices and payment claims,
 * their credit notes, and the payments the parties reported and confirmed (LabiBid holds no money).
 *
 * Counting rules (each amount is counted once):
 * - invoices and payment claims draw on the same contract value (issuing one is capped at what is left of the
 *   contract, under a lock), so summing them never counts the same obligation twice; receipts and credit notes are
 *   not claims; drafts and cancelled documents do not count.
 * - credit notes reduce what was claimed (invoiceBalance), never the issued document itself.
 * - paid = confirmed payments less processed refunds (the invoice's amountPaid, kept by the existing logic).
 * - payments still waiting for the counterparty's confirmation are shown apart and are never counted as paid.
 * - what is owed now is split into "due" (not late) and "overdue": the two parts add up, they never overlap.
 * - remaining = current value − credits − paid = owed now + not yet claimed.
 */
import { and, eq, inArray, sql } from "drizzle-orm";
import * as s from "../../drizzle/schema";
import type { DbOrTx } from "./core";
import { BILLABLE_TYPES, creditedFor, invoiceBalance } from "./credits";
import { D, offerBreakdown, round2 } from "../domain/money";
import { groupBy, rowsOf } from "../../shared/collections";

type Dec = ReturnType<typeof D>;

export type FinanceInvoice = { total: string; amountPaid: string; status: string; dueDate: Date | null; credited: Dec };

export type FinanceInput = {
  original: string;
  approvedChanges: string;
  invoices: FinanceInvoice[];
  awaitingConfirmation: string;
  refunded: string;
  now?: Date;
};

const isLate = (i: Pick<FinanceInvoice, "status" | "dueDate">, now: Date) => i.status === "overdue" || (i.dueDate != null && i.dueDate.getTime() < now.getTime());
const pct = (part: Dec, whole: Dec) => (whole.gt(0) ? Math.min(100, Math.max(0, Math.round(part.div(whole).times(100).toNumber()))) : 0);

/** The summary from plain amounts (no database), so the counting rules can be tested on their own. */
export function summarizeFinance(x: FinanceInput) {
  const now = x.now ?? new Date();
  const current = D(x.original).plus(x.approvedChanges);
  let claimed = D(0), credited = D(0), paid = D(0), due = D(0), overdue = D(0), creditOwed = D(0);
  for (const i of x.invoices) {
    const b = invoiceBalance(i, i.credited);
    claimed = claimed.plus(i.total);
    credited = credited.plus(b.credited);
    paid = paid.plus(i.amountPaid);
    creditOwed = creditOwed.plus(b.creditOwed);
    if (isLate(i, now)) overdue = overdue.plus(b.balanceDue);
    else due = due.plus(b.balanceDue);
  }
  const notClaimed = current.minus(claimed);
  const netValue = current.minus(credited);
  const left = netValue.minus(paid);
  return {
    original: round2(D(x.original)),
    approvedChanges: round2(D(x.approvedChanges)),
    current: round2(current),
    claimed: round2(claimed),
    credited: round2(credited),
    claimedNet: round2(claimed.minus(credited)),
    paid: round2(paid),
    awaitingConfirmation: round2(D(x.awaitingConfirmation)),
    refunded: round2(D(x.refunded)),
    due: round2(due),
    overdue: round2(overdue),
    owed: round2(due.plus(overdue)),
    upcoming: round2(notClaimed.lt(0) ? D(0) : notClaimed),
    remaining: round2(left.lt(0) ? D(0) : left),
    creditOwed: round2(creditOwed),
    collectionPct: pct(paid, netValue),
  };
}

export type FinanceSummary = ReturnType<typeof summarizeFinance>;

/** Load one project's figures and summarize them (the caller has already checked access). */
export async function projectFinance(d: DbOrTx, p: Pick<typeof s.projects.$inferSelect, "id" | "awardId">, contract: Pick<typeof s.contracts.$inferSelect, "total" | "currency" | "snapshot">, now = new Date()) {
  const [changes, invs] = await Promise.all([
    d.select({ delta: s.changeOrders.priceDelta }).from(s.changeOrders).where(and(eq(s.changeOrders.projectId, p.id), eq(s.changeOrders.status, "approved"))),
    d.select().from(s.invoices).where(and(eq(s.invoices.projectId, p.id), inArray(s.invoices.type, [...BILLABLE_TYPES]), sql`${s.invoices.status} NOT IN ('draft','cancelled')`)),
  ]);
  const credits = await creditedFor(d, invs.map((i) => i.id));
  const ids = invs.map((i) => i.id);
  const pays = ids.length ? await d.select({ id: s.payments.id, amount: s.payments.amount, status: s.payments.status }).from(s.payments).where(inArray(s.payments.invoiceId, ids)) : [];
  const confirmedIds = pays.filter((x) => x.status === "confirmed" || x.status === "refunded").map((x) => x.id);
  const refunds = confirmedIds.length ? await d.select({ amount: s.refunds.amount }).from(s.refunds).where(and(inArray(s.refunds.paymentId, confirmedIds), eq(s.refunds.status, "processed"))) : [];
  const sum = (rows: Array<{ amount: string }>) => rows.reduce((acc, r) => acc.plus(r.amount), D(0));
  const summary = summarizeFinance({
    original: contract.total,
    approvedChanges: round2(changes.reduce((acc, c) => acc.plus(c.delta), D(0))),
    invoices: invs.map((i) => ({ total: i.total, amountPaid: i.amountPaid, status: i.status, dueDate: i.dueDate, credited: credits.get(i.id) ?? D(0) })),
    awaitingConfirmation: round2(sum(pays.filter((x) => x.status === "reported"))),
    refunded: round2(sum(refunds)),
    now,
  });
  // the accepted offer's own breakdown (discount, transport, installation), as the provider wrote it; shown only when
  // this contract carries the whole offer (a partial award or a neighbours' group splits the offer between contracts)
  const snap = (contract.snapshot ?? {}) as { partial?: boolean; group?: unknown; money?: { net: string; tax: string; total: string; taxBasis: string } };
  const offerRow = snap.partial || snap.group ? null : (await d.select({ id: s.quotations.id, quoteNo: s.quotations.quoteNo, subtotal: s.quotations.subtotal, discountTotal: s.quotations.discountTotal, transportFee: s.quotations.transportFee, installationFee: s.quotations.installationFee, taxTotal: s.quotations.taxTotal, grandTotal: s.quotations.grandTotal, taxInclusive: s.quotations.taxInclusive, taxSnapshot: s.quotations.taxSnapshot })
      .from(s.awards).innerJoin(s.quotations, eq(s.quotations.id, s.awards.quotationId)).where(eq(s.awards.id, p.awardId)).limit(1))[0] ?? null;
  // V9: rows that add up (items after discount + fees before VAT + VAT = total), from shared/money
  let offer = null as null | ({ quoteNo: string; subtotal: string; discountTotal: string; transportFee: string; installationFee: string; taxTotal: string; grandTotal: string } & { breakdown: ReturnType<typeof offerBreakdown> });
  if (offerRow) {
    const lineTax = (await d.select({ t: sql<string>`COALESCE(SUM(${s.quotationItems.taxAmount}), 0)` }).from(s.quotationItems).where(eq(s.quotationItems.quotationId, offerRow.id)))[0]?.t ?? "0";
    const { id: _id, taxInclusive: _ti, taxSnapshot: _ts, ...rest } = offerRow;
    offer = { ...rest, breakdown: offerBreakdown(offerRow, lineTax) };
  }
  // the contract's own net/VAT split (contracts awarded since R1); an auction's VAT is "undetermined" (F2)
  const money = snap.money ? { net: snap.money.net, tax: snap.money.tax, total: snap.money.total, taxBasis: snap.money.taxBasis } : null;
  return { ...summary, currency: contract.currency, offer, contractMoney: money, invoiceCount: invs.length };
}

/**
 * The same summary for many projects at once (lists): the same rows and the same counting rules as projectFinance,
 * read in a fixed number of queries whatever the number of projects. The offer breakdown is left out (one project's page).
 */
export async function financeForProjects(d: DbOrTx, parts: Array<{ id: string; contract: Pick<typeof s.contracts.$inferSelect, "total" | "currency"> }>, now = new Date()) {
  const out = new Map<string, FinanceSummary & { currency: string; invoiceCount: number }>();
  if (!parts.length) return out;
  const ids = parts.map((p) => p.id);
  const [changes, invs] = await Promise.all([
    d.select({ projectId: s.changeOrders.projectId, delta: s.changeOrders.priceDelta }).from(s.changeOrders).where(and(inArray(s.changeOrders.projectId, ids), eq(s.changeOrders.status, "approved"))),
    d.select().from(s.invoices).where(and(inArray(s.invoices.projectId, ids), inArray(s.invoices.type, [...BILLABLE_TYPES]), sql`${s.invoices.status} NOT IN ('draft','cancelled')`)),
  ]);
  const invIds = invs.map((i) => i.id);
  const [credits, pays] = await Promise.all([
    creditedFor(d, invIds),
    invIds.length ? d.select({ id: s.payments.id, invoiceId: s.payments.invoiceId, amount: s.payments.amount, status: s.payments.status }).from(s.payments).where(inArray(s.payments.invoiceId, invIds)) : Promise.resolve([] as Array<{ id: string; invoiceId: string; amount: string; status: string }>),
  ]);
  const confirmedIds = pays.filter((x) => x.status === "confirmed" || x.status === "refunded").map((x) => x.id);
  const refunds = confirmedIds.length ? await d.select({ paymentId: s.refunds.paymentId, amount: s.refunds.amount }).from(s.refunds).where(and(inArray(s.refunds.paymentId, confirmedIds), eq(s.refunds.status, "processed"))) : [];
  const sum = (rows: Array<{ amount: string }>) => rows.reduce((acc, r) => acc.plus(r.amount), D(0));
  // grouped once (WF-N7): each project reads its own rows instead of scanning all of them
  const invsOf = groupBy(invs, (i) => i.projectId);
  const paysOf = groupBy(pays, (x) => x.invoiceId);
  const refundsOf = groupBy(refunds, (r) => r.paymentId);
  const changesOf = groupBy(changes, (c) => c.projectId);
  for (const p of parts) {
    const mine = rowsOf(invsOf, p.id);
    const myPays = mine.flatMap((i) => rowsOf(paysOf, i.id));
    const summary = summarizeFinance({
      original: p.contract.total,
      approvedChanges: round2(rowsOf(changesOf, p.id).reduce((acc, c) => acc.plus(c.delta), D(0))),
      invoices: mine.map((i) => ({ total: i.total, amountPaid: i.amountPaid, status: i.status, dueDate: i.dueDate, credited: credits.get(i.id) ?? D(0) })),
      awaitingConfirmation: round2(sum(myPays.filter((x) => x.status === "reported"))),
      refunded: round2(sum(myPays.flatMap((x) => rowsOf(refundsOf, x.id)))),
      now,
    });
    out.set(p.id, { ...summary, currency: p.contract.currency, invoiceCount: mine.length });
  }
  return out;
}
