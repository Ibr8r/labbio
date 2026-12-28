/**
 * WF-N1: whether a project's money is settled, from the one engine rule (domain/transactionStage.financialClosing) over
 * the approved finance summary (projectFinance.financeForProjects): nothing remaining, no open claim, nothing awaiting
 * confirmation, no credit owed, no change order or refund pending. «معاملاتي», the stage bar and the projects list's
 * «مغلقة مالياً» tab all read it from here, never from a second SQL rule over the contract's original total.
 */
import { and, eq, inArray } from "drizzle-orm";
import * as s from "../../drizzle/schema";
import type { DbOrTx } from "./core";
import { financeForProjects } from "./projectFinance";
import { financialClosing, type ClosingReason, type Tri } from "../domain/transactionStage";
import { chunks, groupBy, rowsOf } from "../../shared/collections";

/** Change orders that still wait for a side (they may change the contract value). */
export const OPEN_CO = ["pending", "buyer_approved", "provider_approved"] as const;

export async function financialClosingFor(d: DbOrTx, projects: Array<{ id: string; contractId: string }>, now = new Date()): Promise<Map<string, { value: Tri; reasons: ClosingReason[] }>> {
  const out = new Map<string, { value: Tri; reasons: ClosingReason[] }>();
  for (const part of chunks(projects, 2_000)) {
    const ids = part.map((p) => p.id);
    const [contracts, changes, refunds] = await Promise.all([
      d.select({ id: s.contracts.id, total: s.contracts.total, currency: s.contracts.currency }).from(s.contracts).where(inArray(s.contracts.id, [...new Set(part.map((p) => p.contractId))])),
      d.select({ projectId: s.changeOrders.projectId }).from(s.changeOrders).where(and(inArray(s.changeOrders.projectId, ids), inArray(s.changeOrders.status, [...OPEN_CO]))),
      d.select({ projectId: s.invoices.projectId }).from(s.refunds).innerJoin(s.payments, eq(s.payments.id, s.refunds.paymentId)).innerJoin(s.invoices, eq(s.invoices.id, s.payments.invoiceId))
        .where(and(inArray(s.invoices.projectId, ids), eq(s.refunds.status, "pending"))),
    ]);
    const contractOf = new Map(contracts.map((c) => [c.id, c]));
    const finance = await financeForProjects(d, part.filter((p) => contractOf.has(p.contractId)).map((p) => ({ id: p.id, contract: contractOf.get(p.contractId)! })), now);
    const changesOf = groupBy(changes, (x) => x.projectId), refundsOf = groupBy(refunds, (x) => x.projectId);
    for (const p of part) {
      const f = finance.get(p.id) ?? null;
      out.set(p.id, financialClosing({
        finance: f ? { current: f.current, owed: f.owed, upcoming: f.upcoming, remaining: f.remaining, awaitingConfirmation: f.awaitingConfirmation, creditOwed: f.creditOwed } : null,
        openChangeOrders: rowsOf(changesOf, p.id).length,
        pendingRefunds: rowsOf(refundsOf, p.id).length,
      }));
    }
  }
  return out;
}
