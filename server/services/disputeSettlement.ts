/**
 * MWV-B5 (owner decision, 28 Dec 2026): a dispute decided for the buyer before any delivery was accepted ends the deal.
 * The project and its contract are cancelled (never "completed": nothing was delivered), and the refund path opens:
 *   - what is still unpaid on each issued invoice of the project is cancelled by a credit note (a new document; the
 *     invoice itself stays exactly as issued, as for returns, B8);
 *   - every confirmed payment that was not refunded yet gets a refund request, which the buyer confirms once the money
 *     is back (billing.confirmRefund), or rejects; the parties agree on the amount between them, and the provider can
 *     then ask for another amount (billing.requestRefund). LabiBid holds no funds: the money moves between the parties.
 */
import { and, eq, inArray, sql } from "drizzle-orm";
import * as s from "../../drizzle/schema";
import { audit, isDup, newId, notify, type DbOrTx } from "./core";
import { nextDocNo } from "../domain/docnum";
import { D, round2 } from "../domain/money";
import { BILLABLE_TYPES, creditedFor, settledStatus } from "./credits";
import { INVOICE_SM } from "../domain/statemachine";
import { moveStatus } from "./transitions";
import { withOwner } from "./projectOwner";

/** A project counts as delivered once the buyer accepted a delivery receipt on it. */
export async function hasAcceptedDelivery(tx: DbOrTx, projectId: string) {
  const r = await tx.select({ id: s.deliveryReceipts.id }).from(s.deliveryReceipts).where(and(eq(s.deliveryReceipts.projectId, projectId), eq(s.deliveryReceipts.status, "accepted"))).limit(1);
  return r.length > 0;
}

export async function openRefundPath(tx: DbOrTx, project: typeof s.projects.$inferSelect, o: { actorUserId: number | null; reference: string }) {
  const invoices = await tx.select().from(s.invoices)
    .where(and(eq(s.invoices.projectId, project.id), inArray(s.invoices.type, [...BILLABLE_TYPES]), sql`${s.invoices.status} NOT IN ('draft','cancelled')`));
  const credits: Array<{ invoiceNo: string; creditNoteNo: string; amount: string }> = [];
  const refunds: Array<{ paymentNo: string; amount: string }> = [];
  for (const inv of invoices) {
    // 1. the unpaid part is cancelled by a credit note; a payment reported but not confirmed yet stays open until the
    //    provider decides it (MWV-N9, settlePaymentAfterDispute): confirmed it is refunded, not received it is credited
    const credited = (await creditedFor(tx, [inv.id])).get(inv.id) ?? D(0);
    const reported = (await tx.select({ a: s.payments.amount }).from(s.payments).where(and(eq(s.payments.invoiceId, inv.id), eq(s.payments.status, "reported")))).reduce((acc, r) => acc.plus(r.a), D(0));
    const remainder = D(inv.total).minus(credited).minus(inv.amountPaid).minus(reported);
    if (remainder.gt(0)) {
      const creditNoteNo = await creditRemainder(tx, inv, remainder, credited, o);
      if (creditNoteNo) credits.push({ invoiceNo: inv.invoiceNo, creditNoteNo, amount: round2(remainder) });
    }
    // 2. what was paid goes back: one refund request per confirmed payment, for what was not refunded yet
    const pays = await tx.select().from(s.payments).where(and(eq(s.payments.invoiceId, inv.id), eq(s.payments.status, "confirmed")));
    for (const pay of pays) {
      const left = await refundPayment(tx, pay, `Dispute ${o.reference} decided for the buyer before delivery`);
      if (left) refunds.push({ paymentNo: pay.paymentNo, amount: left });
    }
  }
  const total = refunds.reduce((a, r) => a.plus(r.amount), D(0));
  if (credits.length || refunds.length) {
    const cur = invoices[0]?.currency ?? "AED";
    await notify(tx, withOwner(project, "buyer"), { type: "refund.requested", titleEn: "Refund due after the dispute decision", titleAr: "استرداد مستحق بعد قرار النزاع", bodyEn: `${o.reference}: the project was cancelled. ${refunds.length ? `${round2(total)} ${cur} is to be refunded to you; confirm here once you receive it.` : "Nothing was paid, so nothing is to be refunded."}`, bodyAr: `${o.reference}: أُلغي المشروع. ${refunds.length ? `يُرد إليك ${round2(total)} ${cur}؛ أكّد هنا عند استلامه.` : "لم يُدفع شيء، فلا استرداد."}`, link: `/app/projects/${project.id}`, priority: "high" });
    await notify(tx, withOwner(project, "provider"), { type: "refund.requested", titleEn: "Refund to the client after the dispute decision", titleAr: "استرداد للعميل بعد قرار النزاع", bodyEn: `${o.reference}: the project was cancelled. ${refunds.length ? `Refund ${round2(total)} ${cur} to the client; agree the details with them.` : "The unpaid invoice balance was cancelled by a credit note."}`, bodyAr: `${o.reference}: أُلغي المشروع. ${refunds.length ? `ردّ ${round2(total)} ${cur} للعميل، واتفقا على التفاصيل بينكما.` : "أُلغي الرصيد غير المدفوع بإشعار دائن."}`, link: `/provider/projects/${project.id}`, priority: "high" });
  }
  await audit(tx, { actorUserId: o.actorUserId, actorRole: "admin", action: "dispute.refund_path", entityType: "project", entityId: project.id, requestId: project.requestId, after: { reference: o.reference, credits, refunds } });
  return { credits, refunds };
}

/** A credit note for `amount` of an invoice's unpaid part (a new document: the invoice itself stays as issued). */
async function creditRemainder(tx: DbOrTx, inv: typeof s.invoices.$inferSelect, remainder: ReturnType<typeof D>, credited: ReturnType<typeof D>, o: { actorUserId: number | null; reference: string }) {
  const share = D(inv.total).gt(0) ? D(inv.taxTotal).div(inv.total) : D(0);
  const tax = D(round2(remainder.times(share)));
  const net = remainder.minus(tax);
  const rate = D(((inv.taxRuleSnapshot ?? {}) as { rate?: string }).rate ?? "0");
  const id = newId();
  const creditNoteNo = await nextDocNo(tx, "LAB-CRN");
  try {
    await tx.insert(s.invoices).values({
      id, invoiceNo: creditNoteNo, type: "credit_note", projectId: inv.projectId, contractId: inv.contractId, requestId: inv.requestId,
      buyerUserId: inv.buyerUserId, buyerOrgId: inv.buyerOrgId, providerUserId: inv.providerUserId, providerOrgId: inv.providerOrgId,
      status: "issued", currency: inv.currency, subtotal: round2(net), taxTotal: round2(tax), total: round2(remainder), amountPaid: "0",
      dueDate: null, issuedAt: new Date(), notes: `Cancelled by dispute ${o.reference} against ${inv.invoiceNo}`, taxInvoiceBy: inv.taxInvoiceBy,
      taxRuleSnapshot: inv.taxRuleSnapshot as object, creditForInvoiceId: inv.id,
    });
  } catch (e) {
    if (isDup(e)) return null;
    throw e;
  }
  await tx.insert(s.invoiceItems).values({ id: newId(), invoiceId: id, description: `${o.reference}: ${inv.invoiceNo}`.slice(0, 1000), quantity: "1", unitPrice: round2(net), taxRatePct: rate.toFixed(2), lineTotal: round2(remainder) });
  const st = settledStatus(inv, D(inv.amountPaid), credited.plus(remainder));
  if (st !== inv.status) await moveStatus(tx, { sm: INVOICE_SM, table: s.invoices, entityType: "invoice", id: inv.id, from: inv.status, to: st, by: "provider", auditRole: o.actorUserId ? "admin" : "system", actorUserId: o.actorUserId, requestId: inv.requestId, reason: `dispute ${o.reference}` });
  return creditNoteNo;
}

/** A pending refund for what was not refunded yet of a confirmed payment; null when nothing is left or one is pending. */
async function refundPayment(tx: DbOrTx, pay: typeof s.payments.$inferSelect, reason: string) {
  const rows = await tx.select({ amount: s.refunds.amount, status: s.refunds.status }).from(s.refunds).where(eq(s.refunds.paymentId, pay.id));
  if (rows.some((r) => r.status === "pending")) return null;
  const back = rows.filter((r) => r.status === "processed").reduce((a, r) => a.plus(r.amount), D(0));
  const left = D(pay.amount).minus(back);
  if (left.lte(0)) return null;
  await tx.insert(s.refunds).values({ id: newId(), paymentId: pay.id, amount: round2(left), reason: reason.slice(0, 400), status: "pending" });
  return round2(left);
}

/** The dispute that cancelled this project for the buyer before delivery (the refund path is open), if any. */
export async function refundPathOf(tx: DbOrTx, projectId: string | null) {
  if (!projectId) return null;
  const p = (await tx.select().from(s.projects).where(eq(s.projects.id, projectId)))[0];
  if (!p || p.status !== "cancelled") return null;
  const dsp = (await tx.select({ no: s.disputes.disputeNo }).from(s.disputes).where(and(eq(s.disputes.projectId, projectId), eq(s.disputes.status, "resolved_buyer"))).limit(1))[0];
  return dsp ? { project: p, reference: dsp.no } : null;
}

/**
 * MWV-N9 (owner decision, 28 Dec 2026): a payment reported before the dispute cancelled the project and decided by the
 * provider after it. Received (confirmed): its refund request opens at once, like the ones the decision opened.
 * Not received: the amount it held open on the invoice is cancelled by a credit note, so nothing stays due.
 * Runs inside billing.confirmPayment, after the payment and the invoice were updated.
 */
export async function settlePaymentAfterDispute(tx: DbOrTx, invoiceId: string, paymentId: string, accepted: boolean, actorUserId: number) {
  const inv = (await tx.select().from(s.invoices).where(eq(s.invoices.id, invoiceId)))[0];
  if (!inv) return null;
  const path = await refundPathOf(tx, inv.projectId);
  if (!path) return null;
  const o = { actorUserId, reference: path.reference };
  if (accepted) {
    const pay = (await tx.select().from(s.payments).where(eq(s.payments.id, paymentId)))[0];
    const amount = pay ? await refundPayment(tx, pay, `Dispute ${path.reference}: payment confirmed after the project was cancelled`) : null;
    if (!pay || !amount) return null;
    await notify(tx, withOwner(path.project, "buyer"), { type: "refund.requested", titleEn: "Refund due after the dispute decision", titleAr: "استرداد مستحق بعد قرار النزاع", bodyEn: `${path.reference}: payment ${pay.paymentNo} was confirmed after the project was cancelled; ${amount} ${inv.currency} is to be refunded to you. Confirm here once you receive it.`, bodyAr: `${path.reference}: أُكّدت الدفعة ${pay.paymentNo} بعد إلغاء المشروع؛ يُرد إليك ${amount} ${inv.currency}. أكّد هنا عند استلامه.`, link: `/app/projects/${path.project.id}`, priority: "high" });
    await notify(tx, withOwner(path.project, "provider"), { type: "refund.requested", titleEn: "Refund to the client after the dispute decision", titleAr: "استرداد للعميل بعد قرار النزاع", bodyEn: `${path.reference}: the project is cancelled, so payment ${pay.paymentNo} (${amount} ${inv.currency}) is to be refunded to the client.`, bodyAr: `${path.reference}: المشروع ملغى، فتُرد الدفعة ${pay.paymentNo} (${amount} ${inv.currency}) للعميل.`, link: `/provider/projects/${path.project.id}`, priority: "high" });
    await audit(tx, { actorUserId, actorRole: "system", action: "dispute.refund_path", entityType: "project", entityId: path.project.id, requestId: path.project.requestId, after: { reference: path.reference, refunds: [{ paymentNo: pay.paymentNo, amount }] } });
    return { refund: amount };
  }
  const credited = (await creditedFor(tx, [inv.id])).get(inv.id) ?? D(0);
  const reported = (await tx.select({ a: s.payments.amount }).from(s.payments).where(and(eq(s.payments.invoiceId, inv.id), eq(s.payments.status, "reported")))).reduce((acc, r) => acc.plus(r.a), D(0));
  const remainder = D(inv.total).minus(credited).minus(inv.amountPaid).minus(reported);
  if (remainder.lte(0)) return null;
  const creditNoteNo = await creditRemainder(tx, inv, remainder, credited, o);
  if (creditNoteNo) await audit(tx, { actorUserId, actorRole: "system", action: "dispute.refund_path", entityType: "project", entityId: path.project.id, requestId: path.project.requestId, after: { reference: path.reference, credits: [{ invoiceNo: inv.invoiceNo, creditNoteNo, amount: round2(remainder) }] } });
  return { creditNoteNo };
}
