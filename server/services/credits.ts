/**
 * Credit notes (B8). An approved goods return becomes a credit note linked to the invoice it reduces.
 * The original invoice is never edited: its amounts and lines stay as issued. What changes is what is still due:
 *   net total   = invoice total − credit notes against it
 *   balance due = net total − confirmed payments (never below zero)
 *   credit owed = confirmed payments − net total (money the client already paid beyond the net; returned once,
 *                 through the existing refund request that the client confirms)
 * One credit note per return (unique index on sourceReturnId), so a return can never be credited twice.
 * LabiBid issues no tax documents itself: like invoices, the credit note records what the seller issues.
 */
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import * as s from "../../drizzle/schema";
import { audit, isDup, newId, notify, type DbOrTx } from "./core";
import { nextDocNo } from "../domain/docnum";
import { D, round2 } from "../domain/money";
import { withOwner } from "./projectOwner";
import { INVOICE_SM } from "../domain/statemachine";
import { moveStatus } from "./transitions";

type Dec = ReturnType<typeof D>;
type Invoice = typeof s.invoices.$inferSelect;

export const BILLABLE_TYPES = ["invoice", "payment_claim"] as const;

/** Total credited against each invoice (credit notes that are not cancelled). */
export async function creditedFor(tx: DbOrTx, invoiceIds: string[]): Promise<Map<string, Dec>> {
  const out = new Map<string, Dec>();
  const ids = [...new Set(invoiceIds.filter(Boolean))];
  if (!ids.length) return out;
  const rows = await tx.select({ id: s.invoices.creditForInvoiceId, t: sql<string>`SUM(${s.invoices.total})` }).from(s.invoices)
    .where(and(eq(s.invoices.type, "credit_note"), inArray(s.invoices.creditForInvoiceId, ids), sql`${s.invoices.status} <> 'cancelled'`))
    .groupBy(s.invoices.creditForInvoiceId);
  for (const r of rows) if (r.id) out.set(r.id, D(r.t ?? 0));
  return out;
}

/** What is still due on an invoice once its credit notes are taken into account. */
export function invoiceBalance(inv: Pick<Invoice, "total" | "amountPaid">, credited: Dec = D(0)) {
  const net = D(inv.total).minus(credited);
  const netTotal = net.lt(0) ? D(0) : net;
  const due = netTotal.minus(inv.amountPaid);
  const owed = D(inv.amountPaid).minus(netTotal);
  return { credited: round2(credited), netTotal: round2(netTotal), balanceDue: round2(due.lt(0) ? D(0) : due), creditOwed: round2(owed.gt(0) ? owed : D(0)) };
}

/** Payment state of an invoice from confirmed payments and its credits (amounts on the invoice are not touched). */
export function settledStatus(inv: Pick<Invoice, "total" | "status">, paid: Dec, credited: Dec): Invoice["status"] {
  const net = D(inv.total).minus(credited);
  if (paid.gt(0) && paid.gte(net)) return "paid";
  if (paid.lte(0) && net.lte(0)) return "paid"; // fully credited, nothing to pay
  if (paid.gt(0)) return "partially_paid";
  return inv.status === "paid" || inv.status === "partially_paid" ? "issued" : inv.status;
}

/** Re-derive an invoice's payment state after a credit (its total and lines stay as issued). */
async function resettle(tx: DbOrTx, inv: Invoice) {
  if (!["issued", "pending", "partially_paid", "paid", "overdue"].includes(inv.status)) return;
  const credited = (await creditedFor(tx, [inv.id])).get(inv.id) ?? D(0);
  const st = settledStatus(inv, D(inv.amountPaid), credited);
  if (st !== inv.status) await moveStatus(tx, { sm: INVOICE_SM, table: s.invoices, entityType: "invoice", id: inv.id, from: inv.status, to: st, by: "provider", requestId: inv.requestId, reason: "credit note" });
}

/**
 * Issue a credit note for every approved return of a project that has none yet, against the project's invoice that
 * can absorb it. A return approved before any invoice exists is credited when the invoice is issued.
 */
export async function issueReturnCredits(tx: DbOrTx, projectId: string, actorUserId: number | null): Promise<Array<{ id: string; invoiceNo: string; total: string; forInvoiceNo: string }>> {
  const returns = await tx.select().from(s.supplierReturns)
    .where(and(eq(s.supplierReturns.projectId, projectId), inArray(s.supplierReturns.status, ["approved", "received", "closed"]), sql`${s.supplierReturns.amount} > 0`));
  if (!returns.length) return [];
  const done = new Set((await tx.select({ r: s.invoices.sourceReturnId }).from(s.invoices).where(inArray(s.invoices.sourceReturnId, returns.map((r) => r.id)))).map((x) => x.r));
  const todo = returns.filter((r) => !done.has(r.id));
  if (!todo.length) return [];
  const invoices = await tx.select().from(s.invoices)
    .where(and(eq(s.invoices.projectId, projectId), inArray(s.invoices.type, [...BILLABLE_TYPES]), sql`${s.invoices.status} NOT IN ('draft','cancelled')`))
    .orderBy(desc(s.invoices.issuedAt));
  if (!invoices.length) return [];
  const project = (await tx.select().from(s.projects).where(eq(s.projects.id, projectId)).limit(1))[0];
  const award = project ? (await tx.select({ q: s.awards.quotationId }).from(s.awards).where(eq(s.awards.id, project.awardId)).limit(1))[0] : undefined;
  const qLines = award ? await tx.select({ productId: s.quotationItems.supplierProductId, rate: s.quotationItems.taxRatePct }).from(s.quotationItems).where(eq(s.quotationItems.quotationId, award.q)) : [];
  const out: Array<{ id: string; invoiceNo: string; total: string; forInvoiceNo: string }> = [];
  for (const r of todo) {
    const credited = await creditedFor(tx, invoices.map((i) => i.id));
    const fallbackRate = (inv: Invoice) => D(((inv.taxRuleSnapshot ?? {}) as { rate?: string }).rate ?? "0");
    // the return amount is the value of the goods before tax (quantity × agreed unit price, or what the seller set);
    // each returned line keeps the tax rate it was sold at
    const items = (r.items as Array<{ productId?: string | null; description: string; quantity: string; unitPrice: string | null }>);
    const suggested = items.reduce((a, i) => a.plus(D(i.quantity).times(i.unitPrice ?? 0)), D(0));
    const scale = suggested.gt(0) ? D(r.amount).div(suggested) : D(0);
    const target = invoices.find((inv) => D(inv.total).minus(credited.get(inv.id) ?? D(0)).gt(0)) ?? invoices[0];
    const lines = suggested.gt(0)
      ? items.map((i) => {
        const net = D(round2(D(i.quantity).times(i.unitPrice ?? 0).times(scale)));
        const rate = D(qLines.find((q) => q.productId && q.productId === i.productId)?.rate ?? fallbackRate(target));
        return { description: `${r.returnNo}: ${i.description}`, quantity: i.quantity, net, rate, tax: D(round2(net.times(rate).div(100))) };
      })
      : [{ description: `${r.returnNo}`, quantity: "1", net: D(round2(r.amount)), rate: fallbackRate(target), tax: D(round2(D(r.amount).times(fallbackRate(target)).div(100))) }];
    const subtotal = lines.reduce((a, l) => a.plus(l.net), D(0));
    const taxTotal = lines.reduce((a, l) => a.plus(l.tax), D(0));
    const total = subtotal.plus(taxTotal);
    // a credit never exceeds what is left of the invoice it reduces
    const room = D(target.total).minus(credited.get(target.id) ?? D(0));
    if (total.gt(room)) continue;
    const id = newId();
    const invoiceNo = await nextDocNo(tx, "LAB-CRN");
    try {
      await tx.insert(s.invoices).values({
        id, invoiceNo, type: "credit_note", projectId: target.projectId, contractId: target.contractId, requestId: target.requestId,
        buyerUserId: target.buyerUserId, buyerOrgId: target.buyerOrgId, providerUserId: target.providerUserId, providerOrgId: target.providerOrgId,
        status: "issued", currency: target.currency, subtotal: round2(subtotal), taxTotal: round2(taxTotal), total: round2(total), amountPaid: "0",
        dueDate: null, issuedAt: new Date(), notes: `Credit for return ${r.returnNo} against ${target.invoiceNo}`, taxInvoiceBy: target.taxInvoiceBy,
        taxRuleSnapshot: target.taxRuleSnapshot as object, creditForInvoiceId: target.id, sourceReturnId: r.id,
      });
    } catch (e) {
      if (isDup(e)) continue; // credited at the same moment by another request
      throw e;
    }
    for (const l of lines) await tx.insert(s.invoiceItems).values({ id: newId(), invoiceId: id, description: l.description.slice(0, 1000), quantity: l.quantity, unitPrice: round2(D(l.quantity).gt(0) ? l.net.div(l.quantity) : l.net), taxRatePct: l.rate.toFixed(2), lineTotal: round2(l.net.plus(l.tax)) });
    await resettle(tx, target);
    const bal = invoiceBalance((await tx.select().from(s.invoices).where(eq(s.invoices.id, target.id)).limit(1))[0], (credited.get(target.id) ?? D(0)).plus(total));
    const parties = project ? [...withOwner(project, "buyer"), ...withOwner(project, "provider")] : [target.buyerUserId, target.providerUserId];
    await notify(tx, parties, {
      type: "invoice.credit_note", titleEn: "Credit note issued", titleAr: "صدر إشعار دائن",
      bodyEn: `${invoiceNo} (${target.currency} ${round2(total)}) reduces ${target.invoiceNo} for return ${r.returnNo}. Balance due ${bal.balanceDue}${D(bal.creditOwed).gt(0) ? `; ${bal.creditOwed} to be refunded to the client` : ""}.`,
      bodyAr: `الإشعار ${invoiceNo} بقيمة ${round2(total)} ${target.currency} يخفض ${target.invoiceNo} عن المرتجع ${r.returnNo}. المستحق ${bal.balanceDue}${D(bal.creditOwed).gt(0) ? `، ويُرد ${bal.creditOwed} للعميل` : ""}.`,
      link: `/app/invoices/${target.id}`,
    });
    await audit(tx, { actorUserId, actorRole: actorUserId ? "supplier" : "system", action: "invoice.credit_note", entityType: "invoice", entityId: target.id, after: { creditNoteId: id, creditNoteNo: invoiceNo, returnId: r.id, subtotal: round2(subtotal), tax: round2(taxTotal), total: round2(total), ...bal } });
    out.push({ id, invoiceNo, total: round2(total), forInvoiceNo: target.invoiceNo });
  }
  return out;
}
