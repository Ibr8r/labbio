import { settlePaymentAfterDispute } from "./disputeSettlement";
/** R5 (A4): invoices, payments and refunds of a project (moved from deals.ts; the router name is unchanged). */
import { groupShares } from "./groupRequests";
import { ownerNames, ownerView, withOwner } from "./projectOwner";
import { partyImagesFor } from "./profileImages";
import { cancelStages, claimFor, createStages, stagesOf, stageView, syncStages } from "./paymentStages";
import type { PaymentPlan } from "../../shared/paymentPlan";
import { createHash } from "node:crypto";
import { partyProfileIs } from "./partyProfile";
import { accountInput, accountSide, buyerSideFilter, parseAccount, partyFilter, providerSideFilter } from "./accountScope";
import { LOSS_REASONS, LOSS_REASONS_MAX, lossReasonText, packLossReasons, unpackLossReasons } from "../../shared/lossReasons";
import { TRPCError } from "@trpc/server";
import { assertNoLiveRound } from "./finalOffer";
import { activePlan, billingSchedule, periodStarted } from "./maintenance";
import { and, asc, desc, eq, inArray, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import * as s from "../../drizzle/schema";
import { router } from "../_core/trpc";
import {
  actorProcedure,
  audit,
  actorLabel,
  badRequest,
  db,
  forbidden,
  isDup,
  newId,
  notFound,
  notify,
  notifySides,
  orgMembership,
  pageInput,
  paged,
  likeTerm,
  rateLimit,
  requireOrgCap,
  staffProcedure,
  type Actor,
  type DbOrTx,
} from "./core";
import { loadActor } from "./core";
import { isStaffFor, staffUserIds } from "./core";
import { orgCan } from "../domain/permissions";
import { CONTRACT_GROUPS, DEAL_PERIODS, INVOICE_GROUPS, groupCounts, PROJECT_TABS, type ProjectTab, type ContractGroup, type InvoiceGroup } from "../../shared/dealGroups";
import type { OrgRole } from "../domain/constants";
import { nextDocNo } from "../domain/docnum";
import { BILLABLE_TYPES, creditedFor, invoiceBalance, issueReturnCredits, settledStatus } from "./credits";
import { D, round2, round4, computeQuote, lineAmounts, storedFeeSplit, contractTaxBasis, splitByTaxShare, type ContractMoney } from "../domain/money";
import { assertTransition, canTransition, OPEN_QUOTE_STATES, QUOTE_SM, type QuoteStatus, type RequestStatus, CHANGE_ORDER_SM, CONTRACT_SM, DELIVERY_RECEIPT_SM, DISPUTE_SM, INVOICE_SM, MILESTONE_SM, PAYMENT_SM, PROJECT_SM, REFUND_SM, REQUEST_SM, TransitionError, type ChangeOrderStatus, type MilestoneStatus } from "../domain/statemachine";
import { followRequest, moveAll, moveStatus } from "./transitions";
import { filterContactInfo, sealedBidsOpen } from "../domain/privacy";
import { assertTenderAwardable } from "./tenderCore";
import { stagesFor } from "./projectStage";
import { earnedFor, projectFinance } from "./projectFinance";
import { approvalActions, findApprovalPolicy, openApproval } from "./requests";
import { assertBuyerAccess, standardTaxRate } from "./quotes";
import { addMonths, agreedWarrantyMonths, claimsOf, linkProofFiles, MAX_PROOF_FILES, proofFilesOf, warrantyOf } from "./warranty";
import type { OrgCapability } from "../domain/permissions";
import { dec, idIn, must, first, selectForUpdate, lock, canViewInvoices, restrictStages, type DealParties, partyAccess, loadRequest, loadProject, loadContract, partyIds, orgUserIds, DISPUTABLE_PROJECT, PROJECT_SIDE_CAP, projectParties, partySideOf, netPaid, invoiceTaxSplit } from "./dealsCore";

/** What is reported on an invoice and still waits for the other side's confirmation (the invoice row is locked by the caller). */
async function reportedOn(tx: DbOrTx, invoiceId: string) {
  const rows = await tx.select({ a: s.payments.amount }).from(s.payments).where(and(eq(s.payments.invoiceId, invoiceId), eq(s.payments.status, "reported")));
  return rows.reduce((acc, x) => acc.plus(x.a), D(0));
}

export const billingRouter = router({
  /** Provider (or finance role of a provider org) issues an invoice/claim for a project. Tax comes from tax_rules (data). */
  createInvoice: actorProcedure.input(z.object({ projectId: z.string().max(26), type: z.enum(["invoice", "payment_claim"]).default("invoice"), notes: z.string().max(2000).optional(), dueInDays: z.number().int().min(0).max(365).default(14), maintenancePeriod: z.number().int().min(1).max(36).optional(), paymentStageId: z.string().max(26).optional() })).mutation(async ({ ctx, input }) => {
    const a = ctx.actor;
    const d = db();
    return d.transaction(async (tx) => {
      // the project row is locked: two claims of the same project are made one after the other (no double billing)
      const p = must(await first(tx.select().from(s.projects).where(eq(s.projects.id, input.projectId)).for("update")), "Project");
      partyAccess(a, await projectParties(p), "provider", "invoice.create");
      const c = await loadContract(tx, p.contractId);
      const stages = await stagesOf(tx, p.id);
      if (!["active", "signed_buyer", "signed_provider", "completed", "disputed"].includes(c.status)) throw badRequest("Contract must be signed before invoicing");
      // an agreed stage may fall due before work starts (e.g. on signing); other invoices wait for the work
      const okStatus = input.paymentStageId || stages.length ? ["scheduled", "in_progress", "awaiting_acceptance", "completed", "disputed"] : ["in_progress", "awaiting_acceptance", "completed"];
      if (!okStatus.includes(p.status)) throw badRequest(`Project is ${p.status}`);
      // credit notes reduce an invoice; they are not invoices of the contract value
      const existing = await tx.select().from(s.invoices).where(and(eq(s.invoices.projectId, p.id), inArray(s.invoices.type, [...BILLABLE_TYPES]), sql`${s.invoices.status} NOT IN ('cancelled')`));
      const changes = await tx.select().from(s.changeOrders).where(and(eq(s.changeOrders.projectId, p.id), eq(s.changeOrders.status, "approved")));
      const contractTotal = D(c.total).plus(changes.reduce((acc, x) => acc.plus(x.priceDelta), D(0)));
      const invoiced = existing.reduce((acc, x) => acc.plus(x.total), D(0));
      const remaining = contractTotal.minus(invoiced);
      if (remaining.lte(0)) throw badRequest("The full contract value has already been invoiced");
      // maintenance contracts are billed one period at a time (equal shares of the contract value)
      let gross = remaining;
      let lineDesc = `${input.type === "payment_claim" ? "Payment claim" : "Invoice"} for ${p.projectNo}`;
      const plan = await activePlan(tx, p.id);
      if (plan && !input.maintenancePeriod) throw badRequest("This project has a maintenance plan: invoice one billing period at a time");
      // an agreed payment schedule: one due stage per invoice, for that stage's amount (the last one takes what is left)
      let stageRef: { id: string; seq: number; label: string } | null = null;
      if (!plan && stages.length && !input.paymentStageId) throw badRequest("This contract has an agreed payment schedule: claim one due payment stage at a time");
      // E2E-M1: with no agreed schedule, an invoice follows accepted work only (accepted milestones, or the accepted
      // delivery for the whole value); a rejected delivery or work not yet accepted earns nothing new to bill
      if (!plan && !stages.length) {
        const { earned } = await earnedFor(tx, p, c);
        const billable = D(earned).minus(invoiced);
        if (billable.lte(0)) throw badRequest("Nothing is billable yet: without an agreed payment schedule an invoice follows accepted work (an accepted milestone or the accepted delivery)");
        if (billable.lt(gross)) {
          gross = billable;
          lineDesc = `${input.type === "payment_claim" ? "Payment claim" : "Invoice"} for accepted work on ${p.projectNo}`;
        }
      }
      if (input.paymentStageId) {
        if (plan || !stages.length) throw badRequest("This project has no agreed payment schedule");
        const cl = await claimFor(tx, p, input.paymentStageId, round2(remaining));
        if ("error" in cl) throw badRequest(cl.error!);
        gross = D(cl.gross);
        stageRef = { id: cl.stage.id, seq: cl.stage.seq, label: cl.stage.label };
        lineDesc = `Payment stage ${cl.stage.seq} of ${cl.count}: ${cl.stage.label} (${p.projectNo})`;
      }
      if (input.maintenancePeriod) {
        if (!plan) throw badRequest("This project has no active maintenance plan");
        const row = billingSchedule(plan, c.total).find((b) => b.period === input.maintenancePeriod);
        if (!row) throw badRequest("Unknown billing period");
        if (!periodStarted(row.from)) throw badRequest("This billing period has not started yet");
        if (existing.some((x) => x.maintenancePeriod === input.maintenancePeriod)) throw badRequest("This billing period is already invoiced");
        gross = D(row.amount).lt(remaining) ? D(row.amount) : remaining;
        lineDesc = `Maintenance period ${row.period} (${row.from.toISOString().slice(0, 10)} – ${row.to.toISOString().slice(0, 10)}) for ${p.projectNo}`;
      }
      // split gross into net + VAT by the contract's own composition (its lines' rates, 0% included): F1.
      // A contract priced before VAT with no known rate (auction) bills no VAT; nothing assumes the standard rate.
      const { net, taxAmt, r, taxBasis } = await invoiceTaxSplit(tx, c, p.requestId, gross);
      const id = newId();
      const invoiceNo = await nextDocNo(tx, input.type === "payment_claim" ? "LAB-PAY" : "LAB-INV");
      const now = new Date();
      const due = new Date(now.getTime() + input.dueInDays * 86400_000);
      await tx.insert(s.invoices).values({ id, invoiceNo, type: input.type, maintenancePeriod: input.maintenancePeriod ?? null, paymentStageId: stageRef?.id ?? null, projectId: p.id, contractId: c.id, requestId: p.requestId, buyerUserId: p.buyerUserId, buyerOrgId: p.buyerOrgId ?? null, providerUserId: p.providerUserId, providerOrgId: p.providerOrgId ?? null, status: "issued", currency: c.currency, subtotal: round2(net), taxTotal: round2(taxAmt), total: round2(gross), amountPaid: "0", dueDate: due, issuedAt: now, notes: input.notes ?? null, taxInvoiceBy: "provider", taxRuleSnapshot: { rate: r.toFixed(2), basis: taxBasis } as object });
      await tx.insert(s.invoiceItems).values({ id: newId(), invoiceId: id, description: lineDesc.slice(0, 1000), quantity: "1", unitPrice: round2(net), taxRatePct: r.toFixed(2), lineTotal: round2(gross) });
      await notify(tx, withOwner(p, "buyer"), { type: "invoice.issued", titleEn: input.type === "payment_claim" ? "New payment claim" : "New invoice", titleAr: input.type === "payment_claim" ? "مطالبة دفع جديدة" : "فاتورة جديدة", bodyEn: `${invoiceNo} (${c.currency} ${round2(gross)}) for ${p.projectNo}. LabiBid does not process or hold funds; pay the provider directly.`, bodyAr: `${invoiceNo} لـ ${p.projectNo}. لبيبد لا تحتفظ بالأموال؛ ادفع للمزود مباشرة.`, link: `/app/invoices/${id}`, priority: "high" });
      await audit(tx, { actorUserId: a.user.id, actorRole: "provider", action: "invoice.create", entityType: "invoice", entityId: id, after: { total: round2(gross), tax: round2(taxAmt), projectId: p.id, paymentStage: stageRef?.seq ?? null } });
      // goods returns approved before this invoice existed are credited against it now (B8)
      const credits = await issueReturnCredits(tx, p.id, a.user.id);
      return { id, invoiceNo, total: round2(gross), creditNotes: credits };
    });
  }),

  list: actorProcedure.input(pageInput.extend({ status: z.string().max(20).optional(), side: z.enum(["buyer", "provider"]).optional(), account: accountInput,
    group: z.enum(Object.keys(INVOICE_GROUPS) as [InvoiceGroup, ...InvoiceGroup[]]).optional(), q: z.string().trim().max(120).optional(), period: z.enum(DEAL_PERIODS).optional(),
    type: z.enum(["invoice", "payment_claim", "receipt", "credit_note"]).optional() })).query(async ({ ctx, input }) => {
    const a = ctx.actor;
    const d = db();
    const scope = parseAccount(a, input.account);
    // organization members see invoices only when their role grants invoice.view (finance, procurement, manager, owner)
    const orgIds = a.memberships.map((m) => m.orgId);
    const viewOrgIds = a.memberships.filter((m) => orgCan(m.role as OrgRole, "invoice.view")).map((m) => m.orgId);
    const b = viewOrgIds.length ? [eq(s.invoices.buyerUserId, a.user.id), inArray(s.invoices.buyerOrgId, viewOrgIds)] : [eq(s.invoices.buyerUserId, a.user.id)];
    const p = viewOrgIds.length ? [eq(s.invoices.providerUserId, a.user.id), inArray(s.invoices.providerOrgId, viewOrgIds)] : [eq(s.invoices.providerUserId, a.user.id)];
    const conds = [input.side === "buyer" ? sql`(${sql.join(b, sql` OR `)})` : input.side === "provider" ? sql`(${sql.join(p, sql` OR `)})` : sql`((${sql.join(b, sql` OR `)}) OR (${sql.join(p, sql` OR `)}))`];
    if (scope) {
      // one account only, still within what the person may see (a company's invoices need invoice.view)
      if (scope.kind === "company" && !viewOrgIds.includes(scope.orgId)) return { ...paged([], 0, input), groups: groupCounts(INVOICE_GROUPS, []) };
      conds.push(partyFilter(a, scope, s.invoices));
    }
    // one search box: the document number, the project number, the request's title or number
    const like = likeTerm(input.q);
    if (like) conds.push(sql`(${s.invoices.invoiceNo} LIKE ${like} OR ${s.invoices.projectId} IN (SELECT id FROM projects WHERE projectNo LIKE ${like}) OR ${s.invoices.requestId} IN (SELECT id FROM service_requests WHERE title LIKE ${like} OR requestNo LIKE ${like}))`);
    if (input.type) conds.push(eq(s.invoices.type, input.type));
    if (input.period) conds.push(sql`COALESCE(${s.invoices.issuedAt}, ${s.invoices.createdAt}) >= ${new Date(Date.now() - Number(input.period) * 86_400_000)}`);
    // tab counts follow the search and filters, not the tab itself
    const byStatus = await d.select({ status: s.invoices.status, c: sql<number>`COUNT(*)` }).from(s.invoices).where(and(...conds)).groupBy(s.invoices.status);
    const groups = groupCounts(INVOICE_GROUPS, byStatus);
    if (input.group) conds.push(inArray(s.invoices.status, [...INVOICE_GROUPS[input.group]]));
    if (input.status) conds.push(eq(s.invoices.status, input.status as never));
    const where = and(...conds);
    const total = Number(((await d.execute(sql`SELECT COUNT(*) as c FROM invoices WHERE ${where}`)) as unknown as [Array<{ c: number }>])[0][0]?.c ?? 0);
    const rows = await d.select().from(s.invoices).where(where).orderBy(desc(s.invoices.createdAt)).limit(input.pageSize).offset((input.page - 1) * input.pageSize);
    const projIds = [...new Set(rows.map((r) => r.projectId).filter(Boolean))] as string[];
    const projs = projIds.length ? await d.select({ id: s.projects.id, projectNo: s.projects.projectNo }).from(s.projects).where(inArray(s.projects.id, projIds)) : [];
    return { ...paged(rows.map((x) => ({ ...x, projectNo: projs.find((q) => q.id === x.projectId)?.projectNo ?? null, side: x.providerUserId === a.user.id || orgIds.includes(x.providerOrgId ?? "") ? "provider" : "buyer" })), total, input), groups };
  }),

  get: actorProcedure.input(idIn).query(async ({ ctx, input }) => {
    const a = ctx.actor;
    const d = db();
    const inv = must(await first(d.select().from(s.invoices).where(eq(s.invoices.id, input.id))), "Invoice");
    const side = partyAccess(a, { buyerUserId: inv.buyerUserId, buyerOrgId: inv.buyerOrgId, providerUserId: inv.providerUserId, providerOrgId: inv.providerOrgId }, "either", "invoice.view");
    const [items, pays, p] = await Promise.all([
      d.select().from(s.invoiceItems).where(eq(s.invoiceItems.invoiceId, inv.id)),
      d.select().from(s.payments).where(eq(s.payments.invoiceId, inv.id)).orderBy(desc(s.payments.createdAt)),
      inv.projectId ? loadProject(d, inv.projectId) : null,
    ]);
    const prov = await first(d.select({ id: s.providerProfiles.userId, displayName: s.providerProfiles.displayName, legalName: s.providerProfiles.legalName }).from(s.providerProfiles).where(partyProfileIs(inv.providerUserId, inv.providerOrgId)));
    const refunds = pays.length ? await d.select().from(s.refunds).where(inArray(s.refunds.paymentId, pays.map((p) => p.id))).orderBy(desc(s.refunds.createdAt)) : [];
    // credit notes (B8): an invoice lists the credits against it; a credit note names the invoice it reduces
    const creditNotes = inv.type === "credit_note" ? [] : await d.select({ id: s.invoices.id, invoiceNo: s.invoices.invoiceNo, status: s.invoices.status, subtotal: s.invoices.subtotal, taxTotal: s.invoices.taxTotal, total: s.invoices.total, issuedAt: s.invoices.issuedAt, notes: s.invoices.notes }).from(s.invoices).where(and(eq(s.invoices.type, "credit_note"), eq(s.invoices.creditForInvoiceId, inv.id))).orderBy(desc(s.invoices.issuedAt));
    const creditFor = inv.creditForInvoiceId ? await first(d.select({ id: s.invoices.id, invoiceNo: s.invoices.invoiceNo, total: s.invoices.total }).from(s.invoices).where(eq(s.invoices.id, inv.creditForInvoiceId))) : null;
    const balance = inv.type === "credit_note" ? null : invoiceBalance(inv, creditNotes.filter((c) => c.status !== "cancelled").reduce((acc, c) => acc.plus(c.total), D(0)));
    return { ...inv, side, items, payments: pays, refunds, creditNotes, creditFor: creditFor ?? null, balance, project: p ? { id: p.id, projectNo: p.projectNo } : null, providerName: prov?.displayName ?? null, taxInvoiceBy: "provider", disclaimer: "LabiBid does not issue tax invoices, does not process or hold payments and does not act as an escrow agent." };
  }),

  /** Either party records a payment made/received directly between them; the counterparty confirms it. LabiBid holds no funds. */
  reportPayment: actorProcedure.input(z.object({ invoiceId: z.string().max(26), amount: dec, method: z.enum(["bank_transfer", "cash", "cheque", "online_provider"]).default("bank_transfer"), reference: z.string().max(120).optional(), note: z.string().max(400).optional(), idempotencyKey: z.string().min(8).max(80) })).mutation(async ({ ctx, input }) => {
    const a = ctx.actor;
    const d = db();
    // a replay returns the first payment; the same key with another invoice, amount or reporter is a different request, refused (MWV-N2)
    const sameAsFirst = (p: { invoiceId: string; amount: string; reportedByUserId: number | null }) => p.invoiceId === input.invoiceId && D(p.amount).eq(D(round2(input.amount))) && p.reportedByUserId === a.user.id;
    const keyReused = () => new TRPCError({ code: "CONFLICT", message: "This payment key was already used for a different payment; reload the invoice and report the payment again" });
    const dupOf = async (q: Pick<typeof d, "select">) => first(q.select({ id: s.payments.id, invoiceId: s.payments.invoiceId, amount: s.payments.amount, reportedByUserId: s.payments.reportedByUserId }).from(s.payments).where(eq(s.payments.idempotencyKey, input.idempotencyKey)));
    const dup = await dupOf(d);
    if (dup) {
      if (!sameAsFirst(dup)) throw keyReused();
      return { id: dup.id, duplicate: true };
    }
    return d.transaction(async (tx) => {
      const invoice = must((await selectForUpdate<typeof s.invoices.$inferSelect>(tx, sql`SELECT * FROM invoices WHERE id = ${input.invoiceId} FOR UPDATE`))[0], "Invoice");
      const side = partyAccess(a, { buyerUserId: invoice.buyerUserId, buyerOrgId: invoice.buyerOrgId, providerUserId: invoice.providerUserId }, "either", "payment.confirm");
      if (["cancelled", "paid", "refunded"].includes(invoice.status)) throw badRequest(`Invoice is ${invoice.status}`);
      if (invoice.type === "credit_note") throw badRequest("A credit note is not paid; it reduces the invoice it belongs to");
      const amount = D(round2(input.amount));
      // what is due takes the invoice's credit notes into account (B8)
      const outstanding = D(invoiceBalance(invoice, (await creditedFor(tx, [invoice.id])).get(invoice.id)).balanceDue);
      if (amount.lte(0)) throw badRequest("Amount must be positive");
      if (amount.gt(outstanding)) throw badRequest("Amount exceeds the outstanding balance");
      // RC-1: a payment reported and not decided yet already covers part of the balance, so the same money is not reported twice
      if (amount.gt(outstanding.minus(await reportedOn(tx, invoice.id)))) throw badRequest("A payment already reported on this invoice is awaiting confirmation; only what it does not cover can be reported");
      const id = newId();
      const paymentNo = await nextDocNo(tx, "LAB-PAY");
      try {
        await tx.insert(s.payments).values({ id, paymentNo, invoiceId: invoice.id, amount: round2(amount), currency: invoice.currency, method: input.method, status: "reported", reportedByUserId: a.user.id, reference: input.reference ?? null, note: input.note ?? null, idempotencyKey: input.idempotencyKey, paidAt: new Date() });
      } catch (e) {
        if (isDup(e)) {
          const won = await dupOf(db());
          if (won && !sameAsFirst(won)) throw keyReused();
          return { id: won?.id ?? "", duplicate: true };
        }
        throw e;
      }
      await notify(tx, [side === "buyer" ? invoice.providerUserId : invoice.buyerUserId], { type: "payment.reported", titleEn: "Payment reported — please confirm", titleAr: "أُبلغ عن دفعة — يُرجى التأكيد", bodyEn: `${side === "buyer" ? "The buyer" : "The provider"} reported ${invoice.currency} ${round2(amount)} on ${invoice.invoiceNo}.`, bodyAr: `أُبلغ عن دفعة على ${invoice.invoiceNo}.`, link: side === "buyer" ? `/provider/invoices?invoice=${invoice.id}` : `/app/invoices/${invoice.id}` });
      await audit(tx, { actorUserId: a.user.id, actorRole: side, action: "payment.report", entityType: "invoice", entityId: invoice.id, after: { paymentId: id, amount: round2(amount) } });
      return { id, duplicate: false };
    });
  }),

  confirmPayment: actorProcedure.input(z.object({ paymentId: z.string().max(26), accept: z.boolean(), note: z.string().max(400).optional() })).mutation(async ({ ctx, input }) => {
    const a = ctx.actor;
    const d = db();
    return d.transaction(async (tx) => {
      // the invoice is locked first: two payments of one invoice confirmed together must both count (R2)
      // locking reads only before the sums (payment, then invoice): a plain read, or FOR UPDATE OF (which reads the other table plainly), would fix the snapshot before the lock wait
      const invId = lock(await selectForUpdate<{ id: string }>(tx, sql`SELECT i.id FROM invoices i JOIN payments p ON p.invoiceId = i.id WHERE p.id = ${input.paymentId} FOR UPDATE`), "Payment").id;
      const inv = must(await first(tx.select().from(s.invoices).where(eq(s.invoices.id, invId)).for("update")), "Invoice");
      const pay = must(await first(tx.select().from(s.payments).where(eq(s.payments.id, input.paymentId)).for("update")), "Payment");
      const side = partyAccess(a, { buyerUserId: inv.buyerUserId, buyerOrgId: inv.buyerOrgId, providerUserId: inv.providerUserId }, "either", "payment.confirm");
      if (pay.status !== "reported") throw badRequest(`Payment is ${pay.status}`);
      if (pay.reportedByUserId === a.user.id) throw forbidden("The party that reported a payment cannot confirm it; the counterparty must confirm");
      // a colleague of the person who reported it is the same party: the other side confirms (R2)
      if (inv.projectId && (await partySideOf(tx, await loadProject(tx, inv.projectId), pay.reportedByUserId)) === side) throw forbidden("The party that reported a payment cannot confirm it; the counterparty must confirm");
      if (!input.accept) {
        await moveStatus(tx, { sm: PAYMENT_SM, table: s.payments, entityType: "payment", id: pay.id, from: pay.status, to: "failed", by: side, actorUserId: a.user.id, requestId: inv.requestId, set: { note: input.note ?? pay.note } });
      } else {
        // RC-1: rows reported before the check in reportPayment (or since covered by a credit note) cannot overpay the invoice
        const due = invoiceBalance({ ...inv, amountPaid: round2(await netPaid(tx, inv.id)) }, (await creditedFor(tx, [inv.id])).get(inv.id)).balanceDue;
        if (D(pay.amount).gt(due)) throw badRequest("Confirming this payment would exceed what is due on the invoice; mark it as not received if it was reported twice");
        await moveStatus(tx, { sm: PAYMENT_SM, table: s.payments, entityType: "payment", id: pay.id, from: pay.status, to: "confirmed", by: side, actorUserId: a.user.id, requestId: inv.requestId, set: { confirmedByUserId: a.user.id } });
        const paid = await netPaid(tx, inv.id);
        const st = settledStatus(inv, paid, (await creditedFor(tx, [inv.id])).get(inv.id) ?? D(0));
        await moveStatus(tx, { sm: INVOICE_SM, table: s.invoices, entityType: "invoice", id: inv.id, from: inv.status, to: st, by: side, actorUserId: a.user.id, requestId: inv.requestId, set: { amountPaid: round2(paid) } });
      }
      // MWV-N9: on a project a dispute cancelled for the buyer, a confirmed payment is refunded and a refused one credited
      await settlePaymentAfterDispute(tx, inv.id, pay.id, input.accept, a.user.id);
      await notify(tx, [pay.reportedByUserId], { type: input.accept ? "payment.confirmed" : "payment.failed", titleEn: input.accept ? "Payment confirmed" : "Payment not confirmed", titleAr: input.accept ? "تم تأكيد الدفعة" : "لم تُؤكد الدفعة", bodyEn: `${pay.paymentNo} on ${inv.invoiceNo}.`, bodyAr: `الدفعة ${pay.paymentNo} على ${inv.invoiceNo}.`, link: side === "buyer" ? `/provider/invoices/${inv.id}` : `/app/invoices/${inv.id}` });
      await audit(tx, { actorUserId: a.user.id, actorRole: side, action: input.accept ? "payment.confirm" : "payment.reject", entityType: "invoice", entityId: inv.id, after: { paymentId: pay.id } });
      return { ok: true };
    });
  }),

  /** Provider requests a refund of a confirmed payment (the actual refund happens outside LabiBid, between the parties). */
  requestRefund: actorProcedure.input(z.object({ paymentId: z.string().max(26), amount: dec, reason: z.string().min(5).max(400) })).mutation(async ({ ctx, input }) => {
    const a = ctx.actor;
    const d = db();
    return d.transaction(async (tx) => {
      // the payment row is locked so two refund requests cannot both pass the checks below
      const pay = must((await selectForUpdate<typeof s.payments.$inferSelect>(tx, sql`SELECT * FROM payments WHERE id = ${input.paymentId} FOR UPDATE`))[0], "Payment");
      const inv = must(await first(tx.select().from(s.invoices).where(eq(s.invoices.id, pay.invoiceId))), "Invoice");
      const side = partyAccess(a, { buyerUserId: inv.buyerUserId, buyerOrgId: inv.buyerOrgId, providerUserId: inv.providerUserId }, "either", "payment.confirm");
      if (side !== "provider") throw forbidden("Only the provider can request a refund");
      if (pay.status !== "confirmed") throw badRequest("Only confirmed payments can be refunded");
      const amt = D(round2(input.amount));
      const openReq = await first(tx.select({ id: s.refunds.id }).from(s.refunds).where(and(eq(s.refunds.paymentId, pay.id), eq(s.refunds.status, "pending"))));
      if (openReq) throw badRequest("A refund request for this payment is already pending");
      // what was already returned on this payment cannot be refunded again
      const done = (await tx.select({ a: s.refunds.amount }).from(s.refunds).where(and(eq(s.refunds.paymentId, pay.id), eq(s.refunds.status, "processed")))).reduce((acc, x) => acc.plus(x.a), D(0));
      if (amt.lte(0) || amt.gt(D(pay.amount).minus(done))) throw badRequest("Invalid refund amount");
      const refundId = newId();
      // The refund itself happens outside LabiBid between the parties. Payment/invoice stay confirmed until the
      // buyer confirms the money was received back (billing.confirmRefund); LabiBid never holds funds.
      await tx.insert(s.refunds).values({ id: refundId, paymentId: pay.id, amount: round2(amt), reason: input.reason, status: "pending" });
      await notify(tx, [inv.buyerUserId], { type: "refund.requested", titleEn: "Refund requested", titleAr: "طُلب استرداد مبلغ", bodyEn: `${pay.paymentNo}: ${round2(amt)} ${inv.currency}. Process it directly with the provider; record the reference here.`, bodyAr: `طُلب استرداد ${round2(amt)} ${inv.currency}. نفّذه مع المزود مباشرة.`, link: `/app/invoices/${inv.id}` });
      await audit(tx, { actorUserId: a.user.id, actorRole: "provider", action: "refund.request", entityType: "invoice", entityId: inv.id, after: { paymentId: pay.id, amount: round2(amt) } });
      return { ok: true, id: refundId };
    });
  }),
  /** The buyer (the party that receives money back) confirms or rejects a provider's refund request. */
  confirmRefund: actorProcedure.input(z.object({ refundId: z.string().max(26), accept: z.boolean(), note: z.string().max(400).optional() })).mutation(async ({ ctx, input }) => {
    const a = ctx.actor;
    const d = db();
    return d.transaction(async (tx) => {
      const rf = must((await selectForUpdate<typeof s.refunds.$inferSelect>(tx, sql`SELECT * FROM refunds WHERE id = ${input.refundId} FOR UPDATE`))[0], "Refund");
      const invId = lock(await selectForUpdate<{ id: string }>(tx, sql`SELECT i.id FROM invoices i JOIN payments p ON p.invoiceId = i.id WHERE p.id = ${rf.paymentId} FOR UPDATE`), "Payment").id;
      const inv = must(await first(tx.select().from(s.invoices).where(eq(s.invoices.id, invId)).for("update")), "Invoice");
      const pay = must(await first(tx.select().from(s.payments).where(eq(s.payments.id, rf.paymentId)).for("update")), "Payment");
      const side = partyAccess(a, { buyerUserId: inv.buyerUserId, buyerOrgId: inv.buyerOrgId, providerUserId: inv.providerUserId }, "either", "payment.confirm");
      if (side !== "buyer") throw forbidden("The buyer confirms that a refund was received; the provider requested it");
      if (rf.status !== "pending") throw badRequest(`Refund is ${rf.status}`);
      if (pay.status !== "confirmed") throw badRequest(`Payment is ${pay.status}`);
      if (!input.accept) {
        await moveStatus(tx, { sm: REFUND_SM, table: s.refunds, entityType: "refund", id: rf.id, from: "pending", to: "rejected", by: "buyer", actorUserId: a.user.id, requestId: inv.requestId, set: { approvedByUserId: a.user.id } });
      } else {
        await moveStatus(tx, { sm: REFUND_SM, table: s.refunds, entityType: "refund", id: rf.id, from: "pending", to: "processed", by: "buyer", actorUserId: a.user.id, requestId: inv.requestId, set: { approvedByUserId: a.user.id } });
        // a payment counts as refunded only once its refunds cover all of it; a partial refund leaves it confirmed
        const back = (await tx.select({ a: s.refunds.amount }).from(s.refunds).where(and(eq(s.refunds.paymentId, pay.id), eq(s.refunds.status, "processed")))).reduce((acc, x) => acc.plus(x.a), D(0));
        if (back.gte(pay.amount)) await moveStatus(tx, { sm: PAYMENT_SM, table: s.payments, entityType: "payment", id: pay.id, from: pay.status, to: "refunded", by: "buyer", actorUserId: a.user.id, requestId: inv.requestId, set: { note: input.note ?? pay.note } });
        else if (input.note) await tx.update(s.payments).set({ note: input.note }).where(eq(s.payments.id, pay.id));
        const paid = await netPaid(tx, inv.id);
        const credited = (await creditedFor(tx, [inv.id])).get(inv.id) ?? D(0);
        const st = paid.lte(0) && D(inv.total).minus(credited).gt(0) ? "refunded" : settledStatus(inv, paid, credited);
        await moveStatus(tx, { sm: INVOICE_SM, table: s.invoices, entityType: "invoice", id: inv.id, from: inv.status, to: st, by: "buyer", actorUserId: a.user.id, requestId: inv.requestId, set: { amountPaid: round2(paid) } });
      }
      await notify(tx, [inv.providerUserId], { type: input.accept ? "refund.confirmed" : "refund.rejected", titleEn: input.accept ? "Refund confirmed" : "Refund not confirmed", titleAr: input.accept ? "تم تأكيد الاسترداد" : "لم يُؤكَّد الاسترداد", bodyEn: input.accept ? "The buyer confirmed receiving the refund." : "The buyer has not confirmed the refund.", bodyAr: input.accept ? "أكد المشتري استلام المبلغ المسترد." : "لم يؤكد المشتري استلام المبلغ المسترد.", link: `/provider/invoices/${inv.id}`, dedupeKey: `refund:${input.accept ? "ok" : "no"}:${rf.id}` });
      await audit(tx, { actorUserId: a.user.id, actorRole: side, action: input.accept ? "refund.confirm" : "refund.reject", entityType: "invoice", entityId: inv.id, after: { refundId: rf.id, paymentId: pay.id } });
      return { ok: true };
    });
  }),
});
