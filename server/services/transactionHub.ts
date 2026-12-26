/**
 * The transaction hub's read-only views over records that already exist: the full timeline and the documents
 * center of one project (one awarded part). Nothing here writes, numbers or stores anything; every row comes from
 * the existing tables and every link opens through the existing pages and routes, which check access again.
 *
 * Privacy, as in project.get:
 * - only the parties (and company members who see the project, quote.view) reach these views;
 * - invoices, payment claims, payments and refunds need invoice.view (canViewInvoices);
 * - a company's internal approvals are shown to its own members only, never to the provider;
 * - competitors' offers and files, and a provider's sourcing, are never read here;
 * - a file is listed only when canReadAttachment (the rule /api/files applies) lets this person open it.
 */
import { and, desc, eq, inArray, or } from "drizzle-orm";
import { z } from "zod";
import * as s from "../../drizzle/schema";
import { router } from "../_core/trpc";
import { actorProcedure, db, notFound, orgMembership, type Actor } from "./core";
import { canViewInvoices, partyAccess } from "./deals";
import { canReadAttachment } from "./attachmentAccess";

type Project = typeof s.projects.$inferSelect;
type Side = "buyer" | "provider";

export type TimelineEvent = {
  id: string;
  at: Date;
  kind: string;
  /** the status the record has now (its own enum value), shown beside the event */
  status?: string | null;
  /** who did it: the side, and a name (a person on the viewer's own side; the other side by its party name) */
  actor: { side: Side | "system"; name: string | null };
  ref?: string | null;
  /** a page inside the viewer's workspace, relative to its base (e.g. "contracts/<id>") */
  href?: string | null;
  pdf?: string | null;
  amount?: string | null;
  currency?: string | null;
  detail?: string | null;
};

export type HubDocument = {
  id: string;
  category: "request" | "offer_contract" | "annex" | "billing" | "delivery" | "proof" | "messages" | "disputes";
  kind: string;
  title: string;
  ref?: string | null;
  at: Date | null;
  status?: string | null;
  href?: string | null;
  pdf?: string | null;
  fileId?: string | null;
  mime?: string | null;
  size?: number | null;
};

const idIn = z.object({ id: z.string().min(1).max(26) });

async function loadProject(id: string): Promise<Project> {
  const p = (await db().select().from(s.projects).where(eq(s.projects.id, id)).limit(1))[0];
  if (!p) throw notFound("Project");
  return p;
}
const partiesOf = (p: Project) => ({ buyerUserId: p.buyerUserId, buyerOrgId: p.buyerOrgId, providerUserId: p.providerUserId, providerOrgId: p.providerOrgId });

/** Access as project.get gives it, plus what this person may see inside. */
async function hubAccess(a: Actor, p: Project) {
  const parties = partiesOf(p);
  const side = partyAccess(a, parties, "either", "quote.view") as Side;
  const invoices = canViewInvoices(a, parties);
  // internal approvals: members of the buying company only (the provider never sees them)
  const approvals = side === "buyer" && Boolean(p.buyerOrgId && orgMembership(a, p.buyerOrgId));
  return { side, invoices, approvals, parties };
}

/** User ids of one side: the party's own user and the active members of its company. */
async function sideUserIds(userId: number, orgId: string | null): Promise<Set<number>> {
  const ids = new Set<number>([userId]);
  if (orgId) {
    const rows = await db().select({ u: s.organizationMembers.userId }).from(s.organizationMembers).where(and(eq(s.organizationMembers.orgId, orgId), eq(s.organizationMembers.status, "active")));
    for (const r of rows) if (r.u) ids.add(r.u);
  }
  return ids;
}

async function partyNames(p: Project) {
  const d = db();
  const org = p.buyerOrgId ? (await d.select({ name: s.organizations.name }).from(s.organizations).where(eq(s.organizations.id, p.buyerOrgId)).limit(1))[0] : null;
  const buyer = (await d.select({ name: s.users.name }).from(s.users).where(eq(s.users.id, p.buyerUserId)).limit(1))[0];
  const prov = (await d.select({ name: s.providerProfiles.displayName }).from(s.providerProfiles).where(p.providerOrgId ? eq(s.providerProfiles.orgId, p.providerOrgId) : eq(s.providerProfiles.userId, p.providerUserId)).limit(1))[0];
  return { buyer: org?.name ?? buyer?.name ?? null, provider: prov?.name ?? null };
}

/** A function that names who did something, as this viewer may see it. */
async function actorNamer(p: Project, side: Side) {
  const [buyerIds, providerIds, names] = await Promise.all([sideUserIds(p.buyerUserId, p.buyerOrgId), sideUserIds(p.providerUserId, p.providerOrgId), partyNames(p)]);
  const people = new Map<number, string | null>();
  const mine = side === "buyer" ? buyerIds : providerIds;
  if (mine.size) for (const u of await db().select({ id: s.users.id, name: s.users.name }).from(s.users).where(inArray(s.users.id, [...mine]))) people.set(u.id, u.name);
  return (userId: number | null | undefined, fallback?: Side): TimelineEvent["actor"] => {
    const who: Side | undefined = userId == null ? fallback : buyerIds.has(userId) ? "buyer" : providerIds.has(userId) ? "provider" : fallback;
    if (!who) return { side: "system", name: null };
    // a person on my own side by name; the other side by its party name (as the contract names it)
    const name = who === side && userId != null && people.get(userId) ? people.get(userId)! : who === "buyer" ? names.buyer : names.provider;
    return { side: who, name };
  };
}

export type HubCounts = { returns: number; approvals: number | null; pendingApprovals: number; supplierOrder: boolean };

export async function projectTimeline(a: Actor, projectId: string): Promise<{ events: TimelineEvent[]; restricted: { invoices: boolean } }> {
  const d = db();
  const p = await loadProject(projectId);
  const acc = await hubAccess(a, p);
  const who = await actorNamer(p, acc.side);
  const [req, contract, award, sigs, ms, changes, receipts, reviewRows, disputeRows, claims, plans, returnsRows] = await Promise.all([
    d.select().from(s.serviceRequests).where(eq(s.serviceRequests.id, p.requestId)).limit(1).then((r) => r[0]),
    d.select().from(s.contracts).where(eq(s.contracts.id, p.contractId)).limit(1).then((r) => r[0]),
    d.select().from(s.awards).where(eq(s.awards.id, p.awardId)).limit(1).then((r) => r[0]),
    d.select().from(s.contractSignatures).where(eq(s.contractSignatures.contractId, p.contractId)),
    d.select().from(s.milestones).where(eq(s.milestones.projectId, p.id)),
    d.select().from(s.changeOrders).where(eq(s.changeOrders.projectId, p.id)),
    d.select().from(s.deliveryReceipts).where(eq(s.deliveryReceipts.projectId, p.id)),
    d.select().from(s.reviews).where(eq(s.reviews.projectId, p.id)),
    d.select().from(s.disputes).where(eq(s.disputes.projectId, p.id)),
    d.select().from(s.warrantyClaims).where(eq(s.warrantyClaims.projectId, p.id)),
    d.select().from(s.maintenancePlans).where(eq(s.maintenancePlans.projectId, p.id)),
    d.select().from(s.supplierReturns).where(eq(s.supplierReturns.projectId, p.id)),
  ]);
  const ev: TimelineEvent[] = [];
  const push = (e: Omit<TimelineEvent, "at"> & { at: Date | null | undefined }) => { if (e.at) ev.push(e as TimelineEvent); };

  if (req?.publishedAt) push({ id: `req-${req.id}`, at: req.publishedAt, kind: "request_published", actor: who(req.buyerUserId, "buyer"), ref: req.requestNo, href: `requests/${req.id}` });
  if (award) push({ id: `awd-${award.id}`, at: award.createdAt, kind: "award", actor: who(award.decidedByUserId, "buyer"), ref: award.awardNo });
  if (contract) push({ id: `ctr-${contract.id}`, at: contract.issuedAt, kind: "contract_issued", actor: { side: "system", name: null }, ref: contract.contractNo, href: `contracts/${contract.id}`, pdf: `/api/pdf/contract/${contract.id}`, amount: contract.total, currency: contract.currency });
  for (const g of sigs) push({ id: `sig-${g.id}`, at: g.signedAt, kind: g.side === "buyer" ? "signed_buyer" : "signed_provider", actor: who(g.signerUserId, g.side as Side), ref: contract?.contractNo, href: contract ? `contracts/${contract.id}` : null });
  // V8: each report, rejection and acceptance of a milestone or a delivery receipt is its own event, read from the
  // audit log every decision writes (the date columns keep only the last one). Old records without audit rows keep
  // the dates on the row. An event never shows the record's status of today.
  const trail = ms.length || receipts.length ? await d.select({ id: s.auditLogs.id, action: s.auditLogs.action, entityId: s.auditLogs.entityId, at: s.auditLogs.createdAt, by: s.auditLogs.actorUserId }).from(s.auditLogs)
    .where(and(inArray(s.auditLogs.entityType, ["milestone", "delivery_receipt"]), inArray(s.auditLogs.entityId, [...ms.map((m) => m.id), ...receipts.map((r) => r.id), "-"]),
      inArray(s.auditLogs.action, ["milestone.complete", "milestone.accept", "milestone.reject", "delivery.accept", "delivery.reject", "delivery.accept_partial", "delivery.reject_partial"]))) : [];
  const MS_KIND: Record<string, string> = { "milestone.complete": "milestone_completed", "milestone.accept": "milestone_accepted", "milestone.reject": "milestone_rejected" };
  for (const m of ms) {
    const rows = trail.filter((t) => t.entityId === m.id);
    if (rows.length) for (const t of rows) push({ id: `ms-${t.id}`, at: t.at, kind: MS_KIND[t.action], actor: who(t.by, t.action === "milestone.complete" ? "provider" : "buyer"), detail: m.title });
    else {
      push({ id: `msc-${m.id}`, at: m.completedAt, kind: "milestone_completed", actor: who(null, "provider"), detail: m.title });
      push({ id: `msa-${m.id}`, at: m.acceptedAt, kind: "milestone_accepted", actor: who(null, "buyer"), detail: m.title });
    }
  }
  for (const c of changes) {
    push({ id: `cor-${c.id}`, at: c.createdAt, kind: "change_requested", actor: who(c.requestedByUserId), ref: `#${c.changeNo}`, amount: c.priceDelta, currency: contract?.currency ?? null });
    const done = [c.buyerApprovedAt, c.providerApprovedAt].filter((x): x is Date => Boolean(x)).sort((x, y) => y.getTime() - x.getTime())[0];
    if (c.status === "approved" && done) push({ id: `coa-${c.id}`, at: done, kind: "change_approved", actor: { side: "system", name: null }, ref: `#${c.changeNo}`, href: contract ? `contracts/${contract.id}` : null });
  }
  for (const r of receipts) {
    push({ id: `rcs-${r.id}`, at: r.createdAt, kind: "delivery_submitted", actor: who(r.submittedByUserId, "provider"), ref: r.receiptNo, pdf: `/api/pdf/receipt/${r.id}` });
    const rej = trail.filter((t) => t.entityId === r.id && t.action.startsWith("delivery.reject"));
    for (const t of rej) push({ id: `rcr-${t.id}`, at: t.at, kind: "delivery_rejected", actor: who(t.by, "buyer"), ref: r.receiptNo, detail: r.rejectionReason ?? undefined });
    push({ id: `rca-${r.id}`, at: r.acceptedAt, kind: "delivery_accepted", actor: who(r.acceptedByUserId ?? null, "buyer"), ref: r.receiptNo, pdf: `/api/pdf/receipt/${r.id}` });
  }
  if (acc.invoices) {
    const invs = await d.select().from(s.invoices).where(eq(s.invoices.projectId, p.id));
    const pays = invs.length ? await d.select().from(s.payments).where(inArray(s.payments.invoiceId, invs.map((i) => i.id))) : [];
    const refunds = pays.length ? await d.select().from(s.refunds).where(inArray(s.refunds.paymentId, pays.map((x) => x.id))) : [];
    // when a payment was confirmed or turned down: the audit record the confirmation writes (no column holds it)
    const decided = invs.length ? await d.select({ action: s.auditLogs.action, after: s.auditLogs.after, at: s.auditLogs.createdAt, by: s.auditLogs.actorUserId }).from(s.auditLogs)
      .where(and(eq(s.auditLogs.entityType, "invoice"), inArray(s.auditLogs.entityId, invs.map((i) => i.id)), inArray(s.auditLogs.action, ["payment.confirm", "payment.reject"]))) : [];
    const invById = new Map(invs.map((i) => [i.id, i]));
    for (const i of invs) {
      if (i.status === "draft") continue;
      push({ id: `inv-${i.id}`, at: i.issuedAt ?? i.createdAt, kind: i.type === "payment_claim" ? "claim_issued" : i.type === "credit_note" ? "credit_issued" : "invoice_issued", actor: who(null, "provider"), ref: i.invoiceNo, href: `invoices/${i.id}`, pdf: `/api/pdf/invoice/${i.id}`, amount: i.total, currency: i.currency });
    }
    for (const x of pays) {
      const inv = invById.get(x.invoiceId);
      push({ id: `pay-${x.id}`, at: x.paidAt ?? x.createdAt, kind: "payment_reported", actor: who(x.reportedByUserId), ref: x.paymentNo, href: inv ? `invoices/${inv.id}` : null, amount: x.amount, currency: x.currency, detail: inv?.invoiceNo ?? null });
      const dc = decided.find((q) => (q.after as { paymentId?: string } | null)?.paymentId === x.id);
      if (dc) push({ id: `pyd-${x.id}`, at: dc.at, kind: dc.action === "payment.confirm" ? "payment_confirmed" : "payment_rejected", actor: who(dc.by ?? x.confirmedByUserId), ref: x.paymentNo, href: inv ? `invoices/${inv.id}` : null, amount: x.amount, currency: x.currency });
      else if (x.status === "confirmed" && x.confirmedByUserId) push({ id: `pyd-${x.id}`, at: x.paidAt ?? x.createdAt, kind: "payment_confirmed", actor: who(x.confirmedByUserId), ref: x.paymentNo, href: inv ? `invoices/${inv.id}` : null, amount: x.amount, currency: x.currency });
    }
    for (const r of refunds) {
      const pay = pays.find((x) => x.id === r.paymentId);
      push({ id: `rfd-${r.id}`, at: r.createdAt, kind: "refund_requested", actor: who(null, "provider"), ref: pay?.paymentNo ?? null, href: pay ? `invoices/${pay.invoiceId}` : null, amount: r.amount, currency: pay?.currency ?? null });
    }
  }
  for (const r of reviewRows) if (r.status === "published") push({ id: `rev-${r.id}`, at: r.createdAt, kind: "review", actor: who(r.authorUserId), detail: `${r.rating}/5` });
  for (const x of disputeRows) {
    push({ id: `dsp-${x.id}`, at: x.createdAt, kind: "dispute_opened", actor: who(x.openedByUserId), ref: x.disputeNo, href: `disputes/${x.id}` });
    push({ id: `dsr-${x.id}`, at: x.resolvedAt, kind: "dispute_resolved", status: x.status, actor: { side: "system", name: null }, ref: x.disputeNo, href: `disputes/${x.id}` });
  }
  for (const c of claims) {
    push({ id: `wco-${c.id}`, at: c.createdAt, kind: "warranty_opened", actor: who(c.openedByUserId, "buyer"), ref: c.claimNo });
    push({ id: `wcf-${c.id}`, at: c.fixedAt, kind: "warranty_fixed", actor: who(null, "provider"), ref: c.claimNo });
    push({ id: `wcc-${c.id}`, at: c.closedAt, kind: "warranty_closed", status: c.status, actor: { side: "system", name: null }, ref: c.claimNo });
  }
  if (plans.length) {
    const visits = await d.select().from(s.maintenanceVisits).where(inArray(s.maintenanceVisits.planId, plans.map((x) => x.id)));
    for (const m of plans) {
      push({ id: `mpp-${m.id}`, at: m.createdAt, kind: "maintenance_proposed", actor: who(m.proposedByUserId) });
      push({ id: `mpa-${m.id}`, at: m.activatedAt, kind: "maintenance_active", actor: who(m.decidedByUserId, "buyer") });
    }
    for (const v of visits) {
      push({ id: `mvd-${v.id}`, at: v.doneAt, kind: "visit_done", actor: who(null, "provider"), detail: `#${v.seq}` });
      push({ id: `mvc-${v.id}`, at: v.confirmedAt, kind: "visit_confirmed", actor: who(null, "buyer"), detail: `#${v.seq}` });
    }
  }
  for (const r of returnsRows) {
    push({ id: `rtq-${r.id}`, at: r.createdAt, kind: "return_requested", actor: who(r.requestedByUserId, "buyer"), ref: r.returnNo, amount: r.amount, currency: r.currency });
    push({ id: `rtd-${r.id}`, at: r.decidedAt, kind: r.status === "rejected" ? "return_rejected" : "return_approved", actor: who(r.decidedByUserId, "provider"), ref: r.returnNo });
    push({ id: `rtr-${r.id}`, at: r.receivedAt, kind: "return_received", actor: who(null, "provider"), ref: r.returnNo });
  }
  if (acc.approvals && p.buyerOrgId) {
    const approvals = await internalApprovals(p, award?.quotationId ?? null, changes.map((c) => c.id));
    for (const x of approvals) {
      push({ id: `apr-${x.id}`, at: x.createdAt, kind: "approval_requested", actor: who(x.requestedByUserId, "buyer"), detail: x.entityType, amount: x.amount, currency: contract?.currency ?? null });
      for (const dcs of x.decisions) push({ id: `apd-${dcs.id}`, at: dcs.decidedAt, kind: dcs.decision === "approved" ? "approval_approved" : "approval_rejected", actor: who(dcs.approverUserId, "buyer"), detail: x.entityType });
    }
  }
  // newest first; events in the same second keep their real order (ids are time-ordered ULIDs)
  ev.sort((x, y) => y.at.getTime() - x.at.getTime() || y.id.localeCompare(x.id));
  return { events: ev, restricted: { invoices: !acc.invoices } };
}

/** The buying company's approvals that belong to this transaction: its request, the award of this part, its change orders. */
async function internalApprovals(p: Project, quotationId: string | null, changeIds: string[]) {
  const d = db();
  const ids = [p.requestId, ...(quotationId ? [quotationId] : []), ...changeIds, p.contractId];
  const rows = await d.select().from(s.approvalRequests).where(and(eq(s.approvalRequests.orgId, p.buyerOrgId!), inArray(s.approvalRequests.entityId, ids))).orderBy(desc(s.approvalRequests.createdAt));
  const decisions = rows.length ? await d.select().from(s.approvalDecisions).where(inArray(s.approvalDecisions.approvalRequestId, rows.map((r) => r.id))) : [];
  return rows.map((r) => ({ ...r, decisions: decisions.filter((x) => x.approvalRequestId === r.id) }));
}

/** Counts for the hub's cards whose records project.get does not carry (returns, internal approvals). */
async function hubCounts(p: Project, acc: Awaited<ReturnType<typeof hubAccess>>, quotationId: string | null): Promise<HubCounts> {
  const d = db();
  // a goods order from a merchant: returns apply (the buyer asks, the merchant decides)
  const supplierOrder = Boolean(p.providerOrgId && (await d.select({ t: s.organizations.type }).from(s.organizations).where(eq(s.organizations.id, p.providerOrgId)).limit(1))[0]?.t === "supplier");
  const returns = supplierOrder ? (await d.select({ id: s.supplierReturns.id }).from(s.supplierReturns).where(eq(s.supplierReturns.projectId, p.id))).length : 0;
  let approvals: number | null = null;
  let pendingApprovals = 0;
  if (acc.approvals && p.buyerOrgId) {
    const changeIds = (await d.select({ id: s.changeOrders.id }).from(s.changeOrders).where(eq(s.changeOrders.projectId, p.id))).map((c) => c.id);
    const rows = await internalApprovals(p, quotationId, changeIds);
    approvals = rows.length;
    pendingApprovals = rows.filter((r) => r.status === "pending").length;
  }
  return { returns, approvals, pendingApprovals, supplierOrder };
}

export async function projectDocuments(a: Actor, projectId: string): Promise<{ documents: HubDocument[]; restricted: { invoices: boolean }; counts: HubCounts }> {
  const d = db();
  const p = await loadProject(projectId);
  const acc = await hubAccess(a, p);
  const [req, contract, award, changes, receipts, disputeRows, convos] = await Promise.all([
    d.select().from(s.serviceRequests).where(eq(s.serviceRequests.id, p.requestId)).limit(1).then((r) => r[0]),
    d.select().from(s.contracts).where(eq(s.contracts.id, p.contractId)).limit(1).then((r) => r[0]),
    d.select().from(s.awards).where(eq(s.awards.id, p.awardId)).limit(1).then((r) => r[0]),
    d.select().from(s.changeOrders).where(and(eq(s.changeOrders.projectId, p.id), eq(s.changeOrders.status, "approved"))),
    d.select().from(s.deliveryReceipts).where(eq(s.deliveryReceipts.projectId, p.id)),
    d.select().from(s.disputes).where(eq(s.disputes.projectId, p.id)),
    d.select({ id: s.conversations.id }).from(s.conversations).where(eq(s.conversations.projectId, p.id)),
  ]);
  const docs: HubDocument[] = [];
  if (req) docs.push({ id: `req-${req.id}`, category: "request", kind: "request", title: req.title, ref: req.requestNo, at: req.publishedAt ?? req.createdAt, status: req.status, href: `requests/${req.id}` });
  if (contract) {
    docs.push({ id: `ctr-${contract.id}`, category: "offer_contract", kind: contract.type === "purchase_order" || contract.type === "lpo" ? "purchase_order" : "contract", title: req?.title ?? contract.contractNo, ref: contract.contractNo, at: contract.issuedAt, status: contract.status, href: `contracts/${contract.id}`, pdf: `/api/pdf/contract/${contract.id}` });
  }
  // the accepted offer (this part's own offer, never another provider's): its PDF opens for its provider and the client
  const quote = award ? (await d.select({ id: s.quotations.id, no: s.quotations.quoteNo, at: s.quotations.submittedAt, created: s.quotations.createdAt, providerUserId: s.quotations.providerUserId }).from(s.quotations).where(eq(s.quotations.id, award.quotationId)).limit(1))[0] : undefined;
  if (quote && (acc.side === "buyer" || quote.providerUserId === a.user.id)) docs.push({ id: `qtn-${quote.id}`, category: "offer_contract", kind: "offer", title: req?.title ?? quote.no, ref: quote.no, at: quote.at ?? quote.created, href: contract ? `contracts/${contract.id}` : null, pdf: `/api/pdf/quotation/${quote.id}` });
  for (const c of changes) docs.push({ id: `cor-${c.id}`, category: "annex", kind: "change_order", title: c.description.slice(0, 140), ref: `#${c.changeNo}`, at: [c.buyerApprovedAt, c.providerApprovedAt].filter((x): x is Date => Boolean(x)).sort((x, y) => y.getTime() - x.getTime())[0] ?? c.createdAt, status: c.status, href: contract ? `contracts/${contract.id}` : null, pdf: contract ? `/api/pdf/contract/${contract.id}` : null });
  if (acc.invoices) {
    for (const i of await d.select().from(s.invoices).where(eq(s.invoices.projectId, p.id)).orderBy(desc(s.invoices.createdAt))) {
      if (i.status === "draft") continue;
      docs.push({ id: `inv-${i.id}`, category: "billing", kind: i.type, title: i.invoiceNo, ref: i.invoiceNo, at: i.issuedAt ?? i.createdAt, status: i.status, href: `invoices/${i.id}`, pdf: `/api/pdf/invoice/${i.id}` });
    }
  }
  for (const r of receipts) docs.push({ id: `rcp-${r.id}`, category: "delivery", kind: r.type, title: r.receiptNo, ref: r.receiptNo, at: r.createdAt, status: r.status, pdf: `/api/pdf/receipt/${r.id}` });
  for (const x of disputeRows) docs.push({ id: `dsp-${x.id}`, category: "disputes", kind: "dispute", title: x.disputeNo, ref: x.disputeNo, at: x.createdAt, status: x.status, href: `disputes/${x.id}` });

  // uploaded files of this transaction, each one only if this person may open it (the /api/files rule)
  const msgIds = convos.length ? (await d.select({ id: s.messages.id }).from(s.messages).where(inArray(s.messages.conversationId, convos.map((c) => c.id)))).map((m) => m.id) : [];
  const fileConds = [
    and(eq(s.attachments.context, "delivery"), eq(s.attachments.projectId, p.id)),
    and(eq(s.attachments.context, "request"), eq(s.attachments.requestId, p.requestId), eq(s.attachments.visibility, "participants")),
    ...(quote ? [and(eq(s.attachments.context, "quotation"), eq(s.attachments.quotationId, quote.id))] : []),
    ...(msgIds.length ? [and(eq(s.attachments.context, "message"), inArray(s.attachments.messageId, msgIds))] : []),
    ...(disputeRows.length ? [and(eq(s.attachments.context, "dispute"), inArray(s.attachments.disputeId, disputeRows.map((x) => x.id)))] : []),
  ];
  const files = await d.select().from(s.attachments).where(or(...fileConds));
  // a request's files are the client's own uploads: a provider's tender papers on the same request (buyer_only) are excluded above
  const buyerIds = await sideUserIds(p.buyerUserId, p.buyerOrgId);
  for (const f of files) {
    if (f.scanStatus === "quarantined" || f.scanStatus === "rejected") continue;
    if (f.context === "request" && !buyerIds.has(f.ownerUserId)) continue;
    if ((await canReadAttachment(a, f)) === "denied") continue;
    const category: HubDocument["category"] = f.context === "request" ? "request" : f.context === "quotation" ? "offer_contract" : f.context === "message" ? "messages" : f.context === "dispute" ? "disputes" : f.milestoneId || f.warrantyClaimId ? "proof" : "delivery";
    // a provider's draft proof (not yet attached to a milestone or claim) stays out of the shared list
    if (f.context === "delivery" && !f.milestoneId && !f.warrantyClaimId) continue;
    docs.push({ id: `att-${f.id}`, category, kind: "file", title: f.displayName, at: f.createdAt, fileId: f.id, mime: f.mime, size: f.size });
  }
  docs.sort((x, y) => (y.at?.getTime() ?? 0) - (x.at?.getTime() ?? 0));
  return { documents: docs, restricted: { invoices: !acc.invoices }, counts: await hubCounts(p, acc, award?.quotationId ?? null) };
}

export const hubRouter = router({
  /** Everything that happened in this transaction, newest first, as this person may see it. */
  timeline: actorProcedure.input(idIn).query(({ ctx, input }) => projectTimeline(ctx.actor, input.id)),
  /** Every document and file of this transaction, each opening where it already lives (no copies). */
  documents: actorProcedure.input(idIn).query(({ ctx, input }) => projectDocuments(ctx.actor, input.id)),
});
