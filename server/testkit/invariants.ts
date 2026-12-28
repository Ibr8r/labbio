/**
 * MWV database invariants: rules the data must keep after any scenario, success or failure. Read only (SELECT).
 * Each rule returns the ids that break it; `checkInvariants(requestIds)` limits the check to a scenario's requests,
 * `checkInvariants()` checks the whole database. The audit-trail rule replays every logged status move against the
 * state machines, so a move the machine forbids is caught even when it was written outside moveStatus.
 */
import { sql } from "drizzle-orm";
import * as M from "../domain/statemachine";
import { getDb } from "../db";

type Rule = { group: string; name: string; sql: (scope: string) => string };

/** `scope` is a SQL condition on a request id column alias, e.g. "r.id IN (…)", or "1=1". */
const RULES: Rule[] = [
  // duplicates
  { group: "duplicates", name: "two active awards on one offer", sql: (sc) => `SELECT a.quotationId id FROM awards a JOIN service_requests r ON r.id = a.requestId WHERE ${sc} AND a.status = 'active' GROUP BY a.quotationId HAVING COUNT(*) > 1` },
  // a group request's one award is signed as one contract per household (services/groupRequests.ts): not a duplicate there
  { group: "duplicates", name: "two live contracts for one award", sql: (sc) => `SELECT c.awardId id FROM contracts c JOIN service_requests r ON r.id = c.requestId WHERE ${sc} AND r.groupCode IS NULL AND c.status <> 'cancelled' GROUP BY c.awardId HAVING COUNT(*) > 1` },
  { group: "duplicates", name: "two projects for one contract", sql: (sc) => `SELECT p.contractId id FROM projects p JOIN service_requests r ON r.id = p.requestId WHERE ${sc} GROUP BY p.contractId HAVING COUNT(*) > 1` },
  { group: "duplicates", name: "two live offers from one provider profile on one request", sql: (sc) => `SELECT CONCAT(q.requestId, ':', q.providerProfileId) id FROM quotations q JOIN service_requests r ON r.id = q.requestId WHERE ${sc} AND q.status NOT IN ('withdrawn','draft') AND q.providerProfileId IS NOT NULL GROUP BY q.requestId, q.providerProfileId HAVING COUNT(*) > 1` },
  { group: "duplicates", name: "two active bids from one provider in one auction", sql: (sc) => `SELECT CONCAT(b.requestId, ':', b.providerUserId) id FROM bids b JOIN service_requests r ON r.id = b.requestId WHERE ${sc} AND b.status = 'active' GROUP BY b.requestId, b.providerUserId HAVING COUNT(*) > 1` },
  { group: "duplicates", name: "a payment key used twice", sql: () => `SELECT idempotencyKey id FROM payments WHERE idempotencyKey IS NOT NULL GROUP BY idempotencyKey HAVING COUNT(*) > 1` },
  { group: "duplicates", name: "a document number used twice", sql: () => `SELECT x.n id FROM (SELECT invoiceNo n FROM invoices UNION ALL SELECT contractNo FROM contracts UNION ALL SELECT awardNo FROM awards UNION ALL SELECT projectNo FROM projects) x WHERE x.n IS NOT NULL GROUP BY x.n HAVING COUNT(*) > 1` },
  { group: "duplicates", name: "one payment stage invoiced twice", sql: (sc) => `SELECT i.paymentStageId id FROM invoices i JOIN service_requests r ON r.id = i.requestId WHERE ${sc} AND i.paymentStageId IS NOT NULL AND i.type = 'invoice' AND i.status NOT IN ('cancelled','draft') GROUP BY i.paymentStageId HAVING COUNT(*) > 1` },
  // orphans and chain
  { group: "chain", name: "an active award without a contract", sql: (sc) => `SELECT a.id FROM awards a JOIN service_requests r ON r.id = a.requestId LEFT JOIN contracts c ON c.awardId = a.id WHERE ${sc} AND a.status = 'active' AND c.id IS NULL` },
  { group: "chain", name: "a contract without a project", sql: (sc) => `SELECT c.id FROM contracts c JOIN service_requests r ON r.id = c.requestId LEFT JOIN projects p ON p.contractId = c.id WHERE ${sc} AND p.id IS NULL` },
  { group: "chain", name: "a live contract of a cancelled award", sql: (sc) => `SELECT c.id FROM contracts c JOIN awards a ON a.id = c.awardId JOIN service_requests r ON r.id = c.requestId WHERE ${sc} AND a.status = 'cancelled' AND c.status NOT IN ('cancelled')` },
  { group: "chain", name: "an award of an offer that is not accepted", sql: (sc) => `SELECT a.id FROM awards a JOIN quotations q ON q.id = a.quotationId JOIN service_requests r ON r.id = a.requestId WHERE ${sc} AND a.status = 'active' AND q.status <> 'accepted'` },
  { group: "chain", name: "an awarded request without an active award", sql: (sc) => `SELECT r.id FROM service_requests r LEFT JOIN awards a ON a.requestId = r.id AND a.status = 'active' WHERE ${sc} AND r.status IN ('awarded','partially_awarded','in_progress') AND a.id IS NULL` },
  { group: "chain", name: "an open request that already has an active award", sql: (sc) => `SELECT r.id FROM service_requests r JOIN awards a ON a.requestId = r.id AND a.status = 'active' WHERE ${sc} AND r.status IN ('draft','pending_approval','published')` },
  { group: "chain", name: "an active contract missing a signature", sql: (sc) => `SELECT c.id FROM contracts c JOIN service_requests r ON r.id = c.requestId WHERE ${sc} AND c.status IN ('active','completed') AND (c.buyerSignedAt IS NULL OR c.providerSignedAt IS NULL)` },
  { group: "chain", name: "work started on an unsigned contract", sql: (sc) => `SELECT p.id FROM projects p JOIN contracts c ON c.id = p.contractId JOIN service_requests r ON r.id = p.requestId WHERE ${sc} AND p.status IN ('in_progress','awaiting_acceptance','completed') AND (c.buyerSignedAt IS NULL OR c.providerSignedAt IS NULL)` },
  { group: "chain", name: "a completed project without an accepted delivery", sql: (sc) => `SELECT p.id FROM projects p JOIN service_requests r ON r.id = p.requestId LEFT JOIN delivery_receipts d ON d.projectId = p.id AND d.status = 'accepted' WHERE ${sc} AND p.status = 'completed' AND d.id IS NULL` },
  // money
  { group: "money", name: "contracts of an award do not add up to it", sql: (sc) => `SELECT a.id FROM awards a JOIN service_requests r ON r.id = a.requestId JOIN contracts c ON c.awardId = a.id AND c.status <> 'cancelled' WHERE ${sc} AND a.status = 'active' GROUP BY a.id, a.amount HAVING ABS(SUM(c.total) - a.amount) > 0.009` },
  { group: "money", name: "invoice amountPaid differs from confirmed payments less processed refunds", sql: (sc) => `SELECT i.id FROM invoices i JOIN service_requests r ON r.id = i.requestId
      LEFT JOIN (SELECT invoiceId, SUM(amount) s FROM payments WHERE status IN ('confirmed','refunded') GROUP BY invoiceId) pay ON pay.invoiceId = i.id
      LEFT JOIN (SELECT p.invoiceId, SUM(f.amount) s FROM refunds f JOIN payments p ON p.id = f.paymentId WHERE f.status = 'processed' AND p.status IN ('confirmed','refunded') GROUP BY p.invoiceId) rf ON rf.invoiceId = i.id
      WHERE ${sc} AND ABS(COALESCE(i.amountPaid,0) - GREATEST(0, COALESCE(pay.s,0) - COALESCE(rf.s,0))) > 0.009` },
  { group: "money", name: "more paid than the invoice total", sql: (sc) => `SELECT i.id FROM invoices i JOIN service_requests r ON r.id = i.requestId WHERE ${sc} AND i.type = 'invoice' AND COALESCE(i.amountPaid,0) > i.total + 0.009` },
  { group: "money", name: "a paid invoice not covered by payments and credits", sql: (sc) => `SELECT i.id FROM invoices i JOIN service_requests r ON r.id = i.requestId
      LEFT JOIN (SELECT creditForInvoiceId cid, SUM(total) s FROM invoices WHERE creditForInvoiceId IS NOT NULL AND status NOT IN ('draft','cancelled') GROUP BY creditForInvoiceId) cr ON cr.cid = i.id
      WHERE ${sc} AND i.status = 'paid' AND COALESCE(i.amountPaid,0) + COALESCE(cr.s,0) + 0.009 < i.total` },
  { group: "money", name: "invoiced above the contract and its approved changes", sql: (sc) => `SELECT p.id FROM projects p JOIN contracts c ON c.id = p.contractId JOIN service_requests r ON r.id = p.requestId
      LEFT JOIN (SELECT projectId, SUM(total) s FROM invoices WHERE type = 'invoice' AND status NOT IN ('draft','cancelled') AND maintenancePeriod IS NULL GROUP BY projectId) inv ON inv.projectId = p.id
      LEFT JOIN (SELECT projectId, SUM(total) s FROM invoices WHERE type = 'credit_note' AND status NOT IN ('draft','cancelled') GROUP BY projectId) cn ON cn.projectId = p.id
      LEFT JOIN (SELECT projectId, SUM(priceDelta) s FROM change_orders WHERE status = 'approved' GROUP BY projectId) co ON co.projectId = p.id
      WHERE ${sc} AND COALESCE(inv.s,0) - COALESCE(cn.s,0) > c.total + COALESCE(co.s,0) * 1.05 + 0.02` },
  { group: "money", name: "a confirmed payment on a cancelled or draft invoice", sql: (sc) => `SELECT p.id FROM payments p JOIN invoices i ON i.id = p.invoiceId JOIN service_requests r ON r.id = i.requestId WHERE ${sc} AND p.status = 'confirmed' AND i.status IN ('draft','cancelled')` },
  // parties
  { group: "parties", name: "award provider differs from its offer", sql: (sc) => `SELECT a.id FROM awards a JOIN quotations q ON q.id = a.quotationId JOIN service_requests r ON r.id = a.requestId WHERE ${sc} AND (q.providerUserId <> a.providerUserId OR q.requestId <> a.requestId)` },
  { group: "parties", name: "project parties differ from its contract", sql: (sc) => `SELECT p.id FROM projects p JOIN contracts c ON c.id = p.contractId JOIN service_requests r ON r.id = p.requestId WHERE ${sc} AND (c.buyerUserId <> p.buyerUserId OR c.providerUserId <> p.providerUserId OR NOT (c.buyerOrgId <=> p.buyerOrgId) OR c.requestId <> p.requestId)` },
  { group: "parties", name: "invoice parties differ from its project", sql: (sc) => `SELECT i.id FROM invoices i JOIN projects p ON p.id = i.projectId JOIN service_requests r ON r.id = i.requestId WHERE ${sc} AND (i.buyerUserId <> p.buyerUserId OR i.providerUserId <> p.providerUserId OR NOT (i.buyerOrgId <=> p.buyerOrgId) OR i.requestId <> p.requestId)` },
];

/** audit entity type → machine whose moves it logs */
const AUDITED: Record<string, M.SM<string>[]> = {
  service_request: [M.REQUEST_SM], quotation: [M.QUOTE_SM, M.AUCTION_QUOTE_SM], contract: [M.CONTRACT_SM], project: [M.PROJECT_SM], invoice: [M.INVOICE_SM],
  payment: [M.PAYMENT_SM], change_order: [M.CHANGE_ORDER_SM], dispute: [M.DISPUTE_SM], warranty_claim: [M.WARRANTY_CLAIM_SM], milestone: [M.MILESTONE_SM],
  delivery_receipt: [M.DELIVERY_RECEIPT_SM], refund: [M.REFUND_SM], supplier_return: [M.SUPPLIER_RETURN_SM], maintenance_plan: [M.MAINTENANCE_PLAN_SM],
  maintenance_visit: [M.MAINTENANCE_VISIT_SM], payment_stage: [M.PAYMENT_STAGE_SM], bid: [M.BID_SM], auction_withdrawal: [M.AUCTION_WITHDRAWAL_SM], approval_request: [M.APPROVAL_REQUEST_SM],
};

export type Breach = { group: string; name: string; ids: string[] };
const rows = async (q: string) => ((await (await getDb())!.execute(sql.raw(q))) as unknown as [Array<Record<string, unknown>>])[0];

export async function checkInvariants(requestIds?: string[]): Promise<Breach[]> {
  const safe = (requestIds ?? []).map((x) => x.replace(/[^0-9A-Z]/g, "")).filter(Boolean);
  const scope = requestIds ? (safe.length ? `r.id IN (${safe.map((x) => `'${x}'`).join(",")})` : "1=0") : "1=1";
  const out: Breach[] = [];
  for (const r of RULES) {
    const found = await rows(r.sql(scope));
    if (found.length) out.push({ group: r.group, name: r.name, ids: found.slice(0, 10).map((x) => String(x.id)) });
  }
  // the audit trail: every logged move must be one its machine allows (any side)
  const auditScope = requestIds ? (safe.length ? `requestId IN (${safe.map((x) => `'${x}'`).join(",")})` : "1=0") : "1=1";
  const moves = await rows(`SELECT id, entityType, entityId, JSON_UNQUOTE(JSON_EXTRACT(\`before\`, '$.status')) f, JSON_UNQUOTE(JSON_EXTRACT(\`after\`, '$.status')) t FROM audit_logs WHERE action LIKE '%.status' AND ${auditScope}`);
  const bad: string[] = [];
  for (const m of moves) {
    const sms = AUDITED[String(m.entityType)];
    if (!sms || !m.f || !m.t || m.f === m.t) continue;
    if (!sms.some((sm) => sm[String(m.f)]?.to.includes(String(m.t)))) bad.push(`${m.entityType}:${m.entityId} ${m.f}→${m.t}`);
  }
  if (bad.length) out.push({ group: "states", name: "a logged status move its state machine forbids", ids: bad.slice(0, 10) });
  const unlisted = await rows(`SELECT entityId id FROM audit_logs WHERE action = 'service_request.status_unlisted' AND ${auditScope} LIMIT 10`);
  if (unlisted.length) out.push({ group: "states", name: "a request moved outside its state machine (status_unlisted)", ids: unlisted.map((x) => String(x.id)) });
  return out;
}

export const RULE_COUNT = RULES.length + 2;
