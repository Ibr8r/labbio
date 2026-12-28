/**
 * R2 (A3/V13): one server answer to "what may this person do now in this transaction".
 * Each action repeats the procedure's own checks — the side and company capability (partyAccess) and the state the
 * procedure requires — so a button shown from this list is a button the server accepts, and «بانتظارك», the hub and
 * the lists can read the same answer instead of each screen computing its own rule.
 * It only reads; it changes no state and grants nothing the procedures do not already allow.
 */
import { TRPCError } from "@trpc/server";
import { and, eq, inArray, sql } from "drizzle-orm";
import * as s from "../../drizzle/schema";
import type { OrgCapability } from "../domain/permissions";
import type { Actor, DbOrTx } from "./core";
import { DISPUTABLE_PROJECT, first, partyAccess, type DealParties } from "./deals";
import { MAX_OPEN_CLAIMS, warrantyOf } from "./warranty";
import { billableNow } from "./projectFinance";

/** Claims that still count against the per-project limit (warranty.open). */
const LIVE_CLAIMS = ["open", "accepted", "fixed"];

export type ActionKey =
  | "contract.sign" | "project.start" | "milestone.complete" | "milestone.accept" | "delivery.submit" | "delivery.accept"
  | "invoice.create" | "change.propose" | "change.decide" | "payment.confirm" | "dispute.open" | "review.leave"
  // R5: the rest of the hub (billing.reportPayment / requestRefund / confirmRefund, warranty.*)
  | "payment.report" | "refund.request" | "refund.confirm"
  | "warranty.open" | "warranty.respond" | "warranty.fix" | "warranty.confirm";

export type AvailableAction = { key: ActionKey; targetId?: string };

type Side = "buyer" | "provider";

/** The side the actor acts for with this capability, or null when the procedure would refuse (FORBIDDEN/NOT_FOUND). */
export function sideWith(a: Actor, parties: DealParties, side: Side | "either", cap?: OrgCapability): Side | null {
  try { return partyAccess(a, parties, side, cap); } catch (e) {
    if (e instanceof TRPCError && (e.code === "FORBIDDEN" || e.code === "NOT_FOUND")) return null;
    throw e;
  }
}

async function sideOfUser(d: DbOrTx, p: DealParties, userId: number): Promise<Side | null> {
  if (userId === p.buyerUserId) return "buyer";
  if (userId === p.providerUserId) return "provider";
  const orgs = await d.select({ orgId: s.organizationMembers.orgId }).from(s.organizationMembers).where(eq(s.organizationMembers.userId, userId));
  if (p.buyerOrgId && orgs.some((o) => o.orgId === p.buyerOrgId)) return "buyer";
  if (p.providerOrgId && orgs.some((o) => o.orgId === p.providerOrgId)) return "provider";
  return null;
}

/** Whether the actor may sign this contract now (contract.sign). */
export function canSignContract(a: Actor, c: typeof s.contracts.$inferSelect): boolean {
  const side = sideWith(a, { buyerUserId: c.buyerUserId, buyerOrgId: c.buyerOrgId, providerUserId: c.providerUserId, providerOrgId: c.providerOrgId }, "either", "contract.sign");
  if (!side || !["issued", "signed_buyer", "signed_provider"].includes(c.status)) return false;
  return side === "buyer" ? !c.buyerSignedAt : !c.providerSignedAt;
}

/** The actions open to the actor on one project, with the row each one applies to. */
export async function projectActions(d: DbOrTx, a: Actor, p: typeof s.projects.$inferSelect): Promise<AvailableAction[]> {
  const parties: DealParties = { buyerUserId: p.buyerUserId, buyerOrgId: p.buyerOrgId, providerUserId: p.providerUserId, providerOrgId: p.providerOrgId };
  const out: AvailableAction[] = [];
  const c = await first(d.select().from(s.contracts).where(eq(s.contracts.id, p.contractId)));
  if (!c) return out;
  if (canSignContract(a, c)) out.push({ key: "contract.sign", targetId: c.id });

  const provUpdate = sideWith(a, parties, "provider", "project.update");
  const buyerAccept = sideWith(a, parties, "buyer", "project.accept");
  if (provUpdate && c.status === "active" && p.status === "scheduled") out.push({ key: "project.start", targetId: p.id });

  const [ms, receipts, changes, invoices, reviews, disputes] = await Promise.all([
    d.select({ id: s.milestones.id, status: s.milestones.status }).from(s.milestones).where(eq(s.milestones.projectId, p.id)),
    d.select({ id: s.deliveryReceipts.id, status: s.deliveryReceipts.status }).from(s.deliveryReceipts).where(eq(s.deliveryReceipts.projectId, p.id)),
    d.select().from(s.changeOrders).where(and(eq(s.changeOrders.projectId, p.id), inArray(s.changeOrders.status, ["pending", "buyer_approved", "provider_approved"]))),
    d.select({ id: s.invoices.id, status: s.invoices.status, total: s.invoices.total, amountPaid: s.invoices.amountPaid }).from(s.invoices).where(eq(s.invoices.projectId, p.id)),
    d.select({ authorUserId: s.reviews.authorUserId, targetType: s.reviews.targetType }).from(s.reviews).where(eq(s.reviews.projectId, p.id)),
    d.select({ status: s.disputes.status }).from(s.disputes).where(eq(s.disputes.projectId, p.id)),
  ]);

  if (provUpdate && p.status === "in_progress") for (const m of ms) if (m.status === "pending" || m.status === "in_progress") out.push({ key: "milestone.complete", targetId: m.id });
  if (buyerAccept && p.status === "in_progress") for (const m of ms) if (m.status === "completed") out.push({ key: "milestone.accept", targetId: m.id });
  const waitingReceipt = receipts.find((r) => r.status === "submitted");
  if (provUpdate && ["scheduled", "in_progress"].includes(p.status) && !waitingReceipt) out.push({ key: "delivery.submit", targetId: p.id });
  if (buyerAccept && waitingReceipt) out.push({ key: "delivery.accept", targetId: waitingReceipt.id });

  // invoicing: the contract is signed and the work has started (agreed stages may fall due earlier: the stage card offers those)
  // E2E-M1: and only while something is billable (accepted work, a due stage or a started period), as the server enforces
  if (sideWith(a, parties, "provider", "invoice.create") && ["active", "signed_buyer", "signed_provider", "completed", "disputed"].includes(c.status) && ["in_progress", "awaiting_acceptance", "completed"].includes(p.status)) {
    if (Number((await billableNow(d, p, c)).billable) > 0) out.push({ key: "invoice.create", targetId: p.id });
  }

  const updater = sideWith(a, parties, "either", "project.update");
  if (updater && ["scheduled", "in_progress", "awaiting_acceptance"].includes(p.status)) out.push({ key: "change.propose", targetId: p.id });
  // a change order: the side that did not propose it decides; after one side agreed, the other side's yes is missing
  if (updater) for (const co of changes) {
    if (co.requestedByUserId === a.user.id) continue;
    const proposer = await sideOfUser(d, parties, co.requestedByUserId);
    const mine = co.status === "pending" ? proposer !== updater : co.status === (updater === "buyer" ? "provider_approved" : "buyer_approved");
    if (mine) out.push({ key: "change.decide", targetId: co.id });
  }

  // payments reported by the other side: the counterparty confirms them
  const payer = sideWith(a, parties, "either", "payment.confirm");
  if (payer && invoices.length) {
    const reported = await d.select({ id: s.payments.id, by: s.payments.reportedByUserId }).from(s.payments).where(and(inArray(s.payments.invoiceId, invoices.map((i) => i.id)), eq(s.payments.status, "reported")));
    for (const r of reported) if (r.by !== a.user.id && (await sideOfUser(d, parties, r.by)) !== payer) out.push({ key: "payment.confirm", targetId: r.id });
  }

  // billing.reportPayment: either side (payment.confirm) on an invoice still to be paid
  // (RC-1: not while payments already reported cover all that is left)
  if (payer) {
    const open = invoices.filter((inv) => !["cancelled", "paid", "refunded"].includes(inv.status));
    const waiting = open.length ? await d.select({ inv: s.payments.invoiceId, a: sql<string>`SUM(${s.payments.amount})` }).from(s.payments).where(and(inArray(s.payments.invoiceId, open.map((i) => i.id)), eq(s.payments.status, "reported"))).groupBy(s.payments.invoiceId) : [];
    for (const inv of open) {
      const w = Number(waiting.find((x) => x.inv === inv.id)?.a ?? 0);
      if (w === 0 || Number(inv.total) - Number(inv.amountPaid) - w > 0.004) out.push({ key: "payment.report", targetId: inv.id });
    }
  }
  // billing.requestRefund (provider, a confirmed payment without a pending refund) and confirmRefund (buyer)
  if (payer && invoices.length) {
    const pays = await d.select({ id: s.payments.id, status: s.payments.status }).from(s.payments).where(inArray(s.payments.invoiceId, invoices.map((i) => i.id)));
    const confirmed = pays.filter((x) => x.status === "confirmed");
    const refunds = pays.length ? await d.select({ id: s.refunds.id, paymentId: s.refunds.paymentId, status: s.refunds.status }).from(s.refunds).where(inArray(s.refunds.paymentId, pays.map((x) => x.id))) : [];
    const pending = refunds.filter((x) => x.status === "pending");
    if (payer === "provider") for (const x of confirmed) if (!pending.some((rf) => rf.paymentId === x.id)) out.push({ key: "refund.request", targetId: x.id });
    if (payer === "buyer") for (const rf of pending) out.push({ key: "refund.confirm", targetId: rf.id });
  }

  // warranty: the buyer opens a claim while the warranty runs; the provider answers and fixes; the buyer confirms
  if (p.status === "completed") {
    const claims = await d.select({ id: s.warrantyClaims.id, status: s.warrantyClaims.status }).from(s.warrantyClaims).where(eq(s.warrantyClaims.projectId, p.id));
    const w = warrantyOf(p, c.snapshot);
    if (buyerAccept && w.months && w.active && claims.filter((x) => LIVE_CLAIMS.includes(x.status)).length < MAX_OPEN_CLAIMS) out.push({ key: "warranty.open", targetId: p.id });
    for (const cl of claims) {
      if (provUpdate && cl.status === "open") out.push({ key: "warranty.respond", targetId: cl.id });
      if (provUpdate && (cl.status === "open" || cl.status === "accepted")) out.push({ key: "warranty.fix", targetId: cl.id });
      if (buyerAccept && cl.status === "fixed") out.push({ key: "warranty.confirm", targetId: cl.id });
    }
  }

  const either = sideWith(a, parties, "either");
  const openDispute = disputes.some((x) => !["resolved_buyer", "resolved_provider", "resolved_split", "cancelled"].includes(x.status));
  if (either && !openDispute && DISPUTABLE_PROJECT.includes(p.status)) out.push({ key: "dispute.open", targetId: p.id });

  // one review per side of a completed project (H1)
  const reviewer = sideWith(a, parties, "either", "quote.view");
  if (reviewer && p.status === "completed" && !reviews.some((r) => r.targetType === (reviewer === "buyer" ? "provider" : "buyer"))) out.push({ key: "review.leave", targetId: p.id });
  return out;
}
