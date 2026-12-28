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

/* ------------------------------------------------------------------ what can be billed (E2E-M1) */

/**
 * E2E-M1: the value a provider has earned the right to bill, from the contract's own terms. One rule for the invoice
 * service (which refuses anything above it) and the summary (which shows it):
 * - an agreed payment schedule: the stages whose moment has come (signing advance, accepted milestone, delivery,
 *   acceptance, date), as agreed;
 * - a maintenance plan: the billing periods that have started;
 * - no schedule: the accepted work only, i.e. the accepted milestones' share of the contract, or the whole current
 *   value (approved change orders included) once the delivery is accepted. A rejected delivery earns nothing new.
 * Approved change orders join the value at acceptance, or with the last stage of a schedule. Credit notes and refunds
 * do not free value for a new invoice: they reduce what was claimed and paid, not the contract.
 * LabiBid only records these figures; it holds no money and does not move payments between the parties.
 */
export type EarnedInput = {
  contractTotal: string;
  approvedChanges: string;
  /** the approved reductions only (sum of negative change orders, zero or less): they lower what can be billed at once */
  approvedReductions?: string;
  projectStatus: string;
  milestones: Array<{ amount: string | null; status: string }>;
  /** stages of an agreed schedule: amount and whether its moment came */
  stages: Array<{ amount: string; due: boolean }>;
  /** the amounts of started maintenance periods, when a plan bills the contract */
  maintenancePeriods?: string[] | null;
};

export function earnedValue(x: EarnedInput): { earned: string; basis: "schedule" | "maintenance" | "accepted_work" | "acceptance" } {
  const current = D(x.contractTotal).plus(x.approvedChanges);
  if (x.maintenancePeriods) return { earned: round2(x.maintenancePeriods.reduce((a, v) => a.plus(v), D(0))), basis: "maintenance" };
  if (x.stages.length) {
    const allDue = x.stages.every((st) => st.due);
    // the last stage takes what is left of the current value (change orders included), as in claimFor
    const earned = allDue ? current : x.stages.filter((st) => st.due).reduce((a, st) => a.plus(st.amount), D(0));
    return { earned: round2(earned.gt(current) ? current : earned), basis: "schedule" };
  }
  if (x.projectStatus === "completed") return { earned: round2(current), basis: "acceptance" };
  // milestones without an amount (older contracts) count equally
  const priced = x.milestones.every((m) => m.amount != null && D(m.amount).gt(0));
  const w = (m: { amount: string | null }) => (priced ? D(m.amount!) : D(1));
  const all = x.milestones.reduce((a, m) => a.plus(w(m)), D(0));
  const accepted = x.milestones.filter((m) => m.status === "accepted").reduce((a, m) => a.plus(w(m)), D(0));
  // an approved increase is billed once the delivery is accepted; an approved reduction lowers the base at once
  const base = D(x.contractTotal).plus(x.approvedReductions ?? "0");
  const share = all.gt(0) ? base.times(accepted).div(all) : D(0);
  return { earned: round2(share), basis: "accepted_work" };
}

/**
 * During an open dispute the amount still owed is split: what covers value already earned under the contract is
 * undisputed; the rest is held as disputed. Issued invoices are never changed or cancelled by a dispute or a
 * rejected delivery; only how their open balance is presented.
 */
export function splitDisputed(x: { owed: string; paid: string; credited: string; earned: string; disputeOpen: boolean }) {
  const owed = D(x.owed);
  if (!x.disputeOpen) return { undisputed: round2(owed), disputed: "0.00" };
  const cover = D(x.earned).minus(x.paid).minus(x.credited);
  const undisputed = cover.lte(0) ? D(0) : cover.gt(owed) ? owed : cover;
  return { undisputed: round2(undisputed), disputed: round2(owed.minus(undisputed)) };
}

/** Load the facts earnedValue needs for one project (stages through the schedule's own "due" rule). */
export async function earnedFor(d: DbOrTx, p: typeof s.projects.$inferSelect, contract: Pick<typeof s.contracts.$inferSelect, "total">, now = new Date()) {
  const { stageView } = await import("./paymentStages");
  const { activePlan, billingSchedule, periodStarted } = await import("./maintenance");
  const [changes, ms, plan, ended] = await Promise.all([
    d.select({ delta: s.changeOrders.priceDelta }).from(s.changeOrders).where(and(eq(s.changeOrders.projectId, p.id), eq(s.changeOrders.status, "approved"))),
    d.select({ amount: s.milestones.amount, status: s.milestones.status }).from(s.milestones).where(eq(s.milestones.projectId, p.id)),
    activePlan(d, p.id),
    d.select({ id: s.maintenancePlans.id }).from(s.maintenancePlans).where(and(eq(s.maintenancePlans.projectId, p.id), eq(s.maintenancePlans.status, "ended"))).limit(1),
  ]);
  const approvedChanges = round2(changes.reduce((a, c) => a.plus(c.delta), D(0)));
  const approvedReductions = round2(changes.filter((c) => D(c.delta).lt(0)).reduce((a, c) => a.plus(c.delta), D(0)));
  // a maintenance plan that ran its whole term has earned the whole contract value (billed by periods while it ran)
  if (!plan && ended.length) return { earned: round2(D(contract.total).plus(approvedChanges)), basis: "maintenance" as const };
  const stages = plan ? [] : await stageView(d, p, round2(D(contract.total).plus(approvedChanges)), now);
  const periods = plan ? billingSchedule(plan, contract.total).filter((b) => periodStarted(b.from, now)).map((b) => b.amount) : null;
  return earnedValue({ contractTotal: contract.total, approvedChanges, approvedReductions, projectStatus: p.status, milestones: ms, stages: (stages ?? []).map((st) => ({ amount: st.amount, due: st.state !== "waiting" })), maintenancePeriods: periods });
}

/**
 * E2E-M1: the amount the provider may still bill now, the same rule createInvoice enforces. With an agreed schedule
 * or a maintenance plan the stage/period cards offer each due amount; this returns what is earned and not yet billed.
 */
export async function billableNow(d: DbOrTx, p: typeof s.projects.$inferSelect, contract: Pick<typeof s.contracts.$inferSelect, "total">, now = new Date()) {
  const { earned, basis } = await earnedFor(d, p, contract, now);
  const invs = await d.select({ total: s.invoices.total }).from(s.invoices).where(and(eq(s.invoices.projectId, p.id), inArray(s.invoices.type, [...BILLABLE_TYPES]), sql`${s.invoices.status} NOT IN ('cancelled')`));
  const left = D(earned).minus(invs.reduce((a, i) => a.plus(i.total), D(0)));
  return { billable: round2(left.lt(0) ? D(0) : left), earned, basis };
}
