/**
 * Annual maintenance contracts (AMC).
 *
 * A recurring service is still competed, awarded and contracted through the normal flow (request type "recurring"
 * or any service request). On the resulting project the provider proposes a maintenance plan — start date, term,
 * visit frequency, billing cycle, call-out response time and included call-outs — and the buyer accepts it. Then:
 * - planned visits are scheduled across the term; the provider records each visit with a report and the buyer
 *   confirms it or sends it back;
 * - the buyer can request an emergency call-out, due within the agreed response time (extra once the included
 *   call-outs are used);
 * - billing follows the cycle: the provider invoices one period at a time through billing.createInvoice
 *   (maintenancePeriod), each period being an equal share of the contract value;
 * - the worker marks overdue visits missed, reminds the provider of upcoming visits, reminds both sides before the
 *   term ends (renewal is a new request/contract) and ends the plan at its end date.
 */
import { and, asc, desc, eq, inArray, lte, sql } from "drizzle-orm";
import { z } from "zod";
import * as s from "../../drizzle/schema";
import { router } from "../_core/trpc";
import { actorLabel, actorProcedure, audit, badRequest, db, newId, notFound, notify, type DbOrTx } from "./core";
import { MAINTENANCE_VISIT_SM, type MaintenanceVisitStatus } from "../domain/statemachine";
import { moveStatus } from "./transitions";
import { allocate, D, round2 } from "../domain/money";
import { filterContactInfo } from "../domain/privacy";
import { partyAccess } from "./deals";

type Plan = typeof s.maintenancePlans.$inferSelect;
const MONTHS = { monthly: 1, quarterly: 3, semiannual: 6, annual: 12 } as const;
const LIVE_PLAN = ["proposed", "active"] as const;

export function addMonths(d: Date, n: number) {
  const x = new Date(d.getTime());
  const day = x.getUTCDate();
  x.setUTCDate(1);
  x.setUTCMonth(x.getUTCMonth() + n);
  const last = new Date(Date.UTC(x.getUTCFullYear(), x.getUTCMonth() + 1, 0)).getUTCDate();
  x.setUTCDate(Math.min(day, last));
  return x;
}

/** Planned visit dates: the first on the start date, then every interval while inside the term. */
export function visitDates(start: Date, termMonths: number, freq: keyof typeof MONTHS) {
  const step = MONTHS[freq];
  const out: Date[] = [];
  for (let m = 0; m < termMonths; m += step) out.push(addMonths(start, m));
  return out;
}

/** Billing periods: equal shares of the total (gross), the last one takes the rounding remainder. */
export function billingSchedule(plan: Pick<Plan, "startDate" | "termMonths" | "billingCycle">, total: string | number) {
  const step = plan.billingCycle === "upfront" ? plan.termMonths : MONTHS[plan.billingCycle];
  const n = Math.max(1, Math.ceil(plan.termMonths / step));
  const amounts = allocate(total, Array.from({ length: n }, () => 1)); // equal shares, the last takes the remainder
  const rows = [];
  for (let i = 0; i < n; i++) {
    const from = addMonths(plan.startDate, i * step);
    const to = addMonths(plan.startDate, Math.min((i + 1) * step, plan.termMonths));
    rows.push({ period: i + 1, from, to, amount: amounts[i] });
  }
  return rows;
}

/** A billing period can be invoiced from its first day (timestamps are stored to the second, so not "this instant"). */
export function periodStarted(from: Date, now = new Date()) {
  const endOfToday = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1);
  return from.getTime() < endOfToday;
}

async function loadPlan(tx: DbOrTx, id: string) {
  const p = (await tx.select().from(s.maintenancePlans).where(eq(s.maintenancePlans.id, id)).limit(1))[0];
  if (!p) throw notFound("Maintenance plan");
  const project = (await tx.select().from(s.projects).where(eq(s.projects.id, p.projectId)).limit(1))[0];
  if (!project) throw notFound("Project");
  return { plan: p, project };
}
async function loadVisit(tx: DbOrTx, id: string) {
  const v = (await tx.select().from(s.maintenanceVisits).where(eq(s.maintenanceVisits.id, id)).for("update").limit(1))[0];
  if (!v) throw notFound("Visit");
  return { visit: v, ...(await loadPlan(tx, v.planId)) };
}
const parties = (p: typeof s.projects.$inferSelect) => ({ buyerUserId: p.buyerUserId, buyerOrgId: p.buyerOrgId, providerUserId: p.providerUserId, providerOrgId: p.providerOrgId });
const projLink = (p: typeof s.projects.$inferSelect, side: "buyer" | "provider") => `${side === "buyer" ? "/app" : "/provider"}/projects/${p.id}`;

/** The active plan of a project, if any (used by billing). */
export async function activePlan(tx: DbOrTx, projectId: string) {
  return (await tx.select().from(s.maintenancePlans).where(and(eq(s.maintenancePlans.projectId, projectId), eq(s.maintenancePlans.status, "active"))).limit(1))[0] ?? null;
}

/** Worker: missed visits, upcoming-visit and renewal reminders, plan end. */
export async function sweepMaintenance(now = new Date()) {
  const d = db();
  const out = { visitsMissed: 0, plansEnded: 0 };
  // planned visits get a 7-day grace; call-outs are missed once their response time is over
  const overdue = await d.select().from(s.maintenanceVisits).where(and(eq(s.maintenanceVisits.status, "scheduled"), lte(s.maintenanceVisits.dueDate, now)));
  for (const v of overdue) {
    if (v.kind === "planned" && v.dueDate.getTime() + 7 * 86400_000 > now.getTime()) continue;
    const [res] = await d.execute(sql`UPDATE maintenance_visits SET status='missed' WHERE id=${v.id} AND status='scheduled'`);
    if (Number((res as { affectedRows?: number }).affectedRows ?? 0) === 0) continue;
    out.visitsMissed++;
    const { project } = await loadPlan(d, v.planId);
    await notify(d, [project.buyerUserId, project.providerUserId], { type: "maintenance.visit_missed", titleAr: v.kind === "callout" ? "فات موعد الاستجابة لطلب الطوارئ" : "فاتت زيارة صيانة مجدولة", titleEn: v.kind === "callout" ? "Call-out response time missed" : "Scheduled maintenance visit missed", bodyAr: `المشروع ${project.projectNo}، الزيارة رقم ${v.seq}.`, bodyEn: `Project ${project.projectNo}, visit #${v.seq}.`, link: projLink(project, "buyer"), priority: "high", dedupeKey: `amc-missed:${v.id}` });
  }
  // upcoming planned visits within 3 days → provider
  const soon = await d.select().from(s.maintenanceVisits).where(and(eq(s.maintenanceVisits.status, "scheduled"), eq(s.maintenanceVisits.kind, "planned"), lte(s.maintenanceVisits.dueDate, new Date(now.getTime() + 3 * 86400_000))));
  for (const v of soon) {
    if (v.dueDate.getTime() < now.getTime()) continue;
    const { project } = await loadPlan(d, v.planId);
    await notify(d, [project.providerUserId], { type: "maintenance.visit_due", titleAr: "زيارة صيانة قريبة", titleEn: "Maintenance visit coming up", bodyAr: `الزيارة رقم ${v.seq} للمشروع ${project.projectNo} خلال 3 أيام.`, bodyEn: `Visit #${v.seq} for ${project.projectNo} is due within 3 days.`, link: projLink(project, "provider"), dedupeKey: `amc-due:${v.id}` });
  }
  const plans = await d.select().from(s.maintenancePlans).where(and(eq(s.maintenancePlans.status, "active"), lte(s.maintenancePlans.endDate, new Date(now.getTime() + 30 * 86400_000))));
  for (const p of plans) {
    const project = (await d.select().from(s.projects).where(eq(s.projects.id, p.projectId)).limit(1))[0];
    if (!project) continue;
    if (p.endDate.getTime() <= now.getTime()) {
      const [res] = await d.execute(sql`UPDATE maintenance_plans SET status='ended' WHERE id=${p.id} AND status='active'`);
      if (Number((res as { affectedRows?: number }).affectedRows ?? 0) === 0) continue;
      await d.execute(sql`UPDATE maintenance_visits SET status='cancelled' WHERE planId=${p.id} AND status='scheduled'`);
      out.plansEnded++;
      await notify(d, [project.buyerUserId, project.providerUserId], { type: "maintenance.ended", titleAr: "انتهت مدة عقد الصيانة", titleEn: "Maintenance contract term ended", bodyAr: `انتهت خطة الصيانة للمشروع ${project.projectNo}. للتجديد أنشئ طلباً جديداً.`, bodyEn: `The maintenance plan for ${project.projectNo} ended. To renew, create a new request.`, link: projLink(project, "buyer"), dedupeKey: `amc-ended:${p.id}` });
    } else {
      await notify(d, [project.buyerUserId, project.providerUserId], { type: "maintenance.renewal", titleAr: "عقد الصيانة ينتهي قريباً", titleEn: "Maintenance contract ends soon", bodyAr: `تنتهي خطة الصيانة للمشروع ${project.projectNo} خلال 30 يوماً. يمكن للعميل طرح طلب تجديد تنافسي.`, bodyEn: `The maintenance plan for ${project.projectNo} ends within 30 days. The client can run a competitive renewal request.`, link: projLink(project, "buyer"), priority: "high", dedupeKey: `amc-renew:${p.id}` });
    }
  }
  return out;
}

const planInput = z.object({
  projectId: z.string().max(26),
  startDate: z.coerce.date(),
  termMonths: z.number().int().min(1).max(36).default(12),
  visitFrequency: z.enum(["monthly", "quarterly", "semiannual", "annual"]),
  billingCycle: z.enum(["monthly", "quarterly", "semiannual", "annual", "upfront"]),
  responseHours: z.number().int().min(1).max(168),
  includedCallouts: z.number().int().min(0).max(100).default(0),
  scopeNote: z.string().trim().max(2000).optional(),
});

export const maintenanceRouter = router({
  /** Either party: the plan of a project with its visits and billing schedule. */
  forProject: actorProcedure.input(z.object({ projectId: z.string().max(26) })).query(async ({ ctx, input }) => {
    const d = db();
    const project = (await d.select().from(s.projects).where(eq(s.projects.id, input.projectId)).limit(1))[0];
    if (!project) throw notFound("Project");
    const side = partyAccess(ctx.actor, parties(project), "either");
    const contract = (await d.select().from(s.contracts).where(eq(s.contracts.id, project.contractId)).limit(1))[0];
    const plans = await d.select().from(s.maintenancePlans).where(eq(s.maintenancePlans.projectId, project.id)).orderBy(desc(s.maintenancePlans.createdAt));
    const plan = plans.find((p) => (LIVE_PLAN as readonly string[]).includes(p.status)) ?? plans[0] ?? null;
    const canPropose = side === "provider" && !plans.some((p) => (LIVE_PLAN as readonly string[]).includes(p.status)) && !["completed", "cancelled"].includes(project.status) && !!contract && !["cancelled", "draft"].includes(contract.status);
    if (!plan) return { side, plan: null, visits: [], billing: [], canPropose, currency: contract?.currency ?? "AED", calloutsUsed: 0 };
    const visits = await d.select().from(s.maintenanceVisits).where(eq(s.maintenanceVisits.planId, plan.id)).orderBy(asc(s.maintenanceVisits.dueDate), asc(s.maintenanceVisits.seq));
    const invoices = await d.select({ id: s.invoices.id, invoiceNo: s.invoices.invoiceNo, status: s.invoices.status, period: s.invoices.maintenancePeriod, total: s.invoices.total }).from(s.invoices).where(and(eq(s.invoices.projectId, project.id), sql`${s.invoices.maintenancePeriod} IS NOT NULL`, sql`${s.invoices.status} <> 'cancelled'`));
    const billing = contract ? billingSchedule(plan, contract.total).map((b) => ({ ...b, invoice: invoices.find((i) => i.period === b.period) ?? null, due: periodStarted(b.from) })) : [];
    return { side, plan, visits, billing, canPropose, currency: contract?.currency ?? "AED", calloutsUsed: visits.filter((v) => v.kind === "callout").length };
  }),

  /** Provider proposes the plan; the buyer accepts it. */
  propose: actorProcedure.input(planInput).mutation(async ({ ctx, input }) => {
    const a = ctx.actor;
    const d = db();
    return d.transaction(async (tx) => {
      const project = (await tx.select().from(s.projects).where(eq(s.projects.id, input.projectId)).for("update").limit(1))[0];
      if (!project) throw notFound("Project");
      partyAccess(a, parties(project), "provider", "project.update");
      if (["completed", "cancelled"].includes(project.status)) throw badRequest(`Project is ${project.status}`);
      const contract = (await tx.select().from(s.contracts).where(eq(s.contracts.id, project.contractId)).limit(1))[0];
      if (!contract || ["cancelled", "draft"].includes(contract.status)) throw badRequest("The project needs a contract");
      const live = await tx.select({ id: s.maintenancePlans.id }).from(s.maintenancePlans).where(and(eq(s.maintenancePlans.projectId, project.id), inArray(s.maintenancePlans.status, [...LIVE_PLAN])));
      if (live.length) throw badRequest("This project already has a proposed or active maintenance plan");
      // the contract's agreed payment schedule already says how it is billed; a maintenance plan would bill it twice
      const agreed = await tx.select({ id: s.paymentStages.id }).from(s.paymentStages).where(and(eq(s.paymentStages.projectId, project.id), eq(s.paymentStages.status, "active"))).limit(1);
      if (agreed.length) throw badRequest("This contract has an agreed payment schedule; a maintenance plan cannot bill it again");
      if (input.startDate.getTime() < Date.now() - 30 * 86400_000) throw badRequest("The start date cannot be more than 30 days in the past");
      if (MONTHS[input.visitFrequency] > input.termMonths) throw badRequest("The visit interval is longer than the term");
      if (input.billingCycle !== "upfront" && MONTHS[input.billingCycle] > input.termMonths) throw badRequest("The billing cycle is longer than the term");
      if (input.scopeNote && filterContactInfo(input.scopeNote).blocked) throw badRequest("Remove contact details from the scope note");
      const id = newId();
      await tx.insert(s.maintenancePlans).values({ id, projectId: project.id, contractId: contract.id, startDate: input.startDate, endDate: addMonths(input.startDate, input.termMonths), termMonths: input.termMonths, visitFrequency: input.visitFrequency, billingCycle: input.billingCycle, responseHours: input.responseHours, includedCallouts: input.includedCallouts, scopeNote: input.scopeNote || null, proposedByUserId: a.user.id });
      await notify(tx, [project.buyerUserId], { type: "maintenance.proposed", titleAr: "خطة صيانة بانتظار موافقتك", titleEn: "Maintenance plan awaiting your approval", bodyAr: `اقترح المزود خطة صيانة للمشروع ${project.projectNo}: ${visitDates(input.startDate, input.termMonths, input.visitFrequency).length} زيارات خلال ${input.termMonths} شهراً.`, bodyEn: `The provider proposed a maintenance plan for ${project.projectNo}: ${visitDates(input.startDate, input.termMonths, input.visitFrequency).length} visits over ${input.termMonths} months.`, link: projLink(project, "buyer"), priority: "high", dedupeKey: `amc-prop:${id}` });
      await audit(tx, { actorUserId: a.user.id, actorRole: actorLabel(a), action: "maintenance.propose", entityType: "project", entityId: project.id, after: { planId: id, termMonths: input.termMonths, visitFrequency: input.visitFrequency, billingCycle: input.billingCycle } });
      return { id };
    });
  }),

  /** Buyer accepts (visits are scheduled) or declines (the provider may propose again). */
  respond: actorProcedure.input(z.object({ planId: z.string().max(26), accept: z.boolean(), note: z.string().trim().max(500).optional() })).mutation(async ({ ctx, input }) => {
    const a = ctx.actor;
    const d = db();
    return d.transaction(async (tx) => {
      const { plan, project } = await loadPlan(tx, input.planId);
      partyAccess(a, parties(project), "buyer", "project.accept");
      if (plan.status !== "proposed") throw badRequest(`Plan is ${plan.status}`);
      if (!input.accept && (!input.note || input.note.length < 3)) throw badRequest("Say why you decline, so the provider can adjust the plan");
      const [res] = await tx.execute(sql`UPDATE maintenance_plans SET status=${input.accept ? "active" : "declined"}, decidedByUserId=${a.user.id}, decisionNote=${input.note ?? null}, activatedAt=${input.accept ? new Date() : null} WHERE id=${plan.id} AND status='proposed'`);
      if (Number((res as { affectedRows?: number }).affectedRows ?? 0) === 0) throw badRequest("Plan was already decided");
      if (input.accept) {
        const dates = visitDates(plan.startDate, plan.termMonths, plan.visitFrequency);
        await tx.insert(s.maintenanceVisits).values(dates.map((dueDate, i) => ({ id: newId(), planId: plan.id, seq: i + 1, kind: "planned" as const, dueDate })));
      }
      await notify(tx, [project.providerUserId], { type: input.accept ? "maintenance.accepted" : "maintenance.declined", titleAr: input.accept ? "اعتمد العميل خطة الصيانة" : "رفض العميل خطة الصيانة", titleEn: input.accept ? "The client accepted the maintenance plan" : "The client declined the maintenance plan", bodyAr: input.accept ? `جُدولت الزيارات للمشروع ${project.projectNo}.` : `السبب: ${input.note}`, bodyEn: input.accept ? `Visits for ${project.projectNo} are scheduled.` : `Reason: ${input.note}`, link: projLink(project, "provider"), dedupeKey: `amc-resp:${plan.id}` });
      await audit(tx, { actorUserId: a.user.id, actorRole: actorLabel(a), action: input.accept ? "maintenance.accept" : "maintenance.decline", entityType: "project", entityId: project.id, reason: input.note, after: { planId: plan.id } });
      return { ok: true };
    });
  }),

  /** Provider records a visit with its report. */
  completeVisit: actorProcedure.input(z.object({ visitId: z.string().max(26), report: z.string().trim().min(10).max(4000) })).mutation(async ({ ctx, input }) => {
    const a = ctx.actor;
    const d = db();
    return d.transaction(async (tx) => {
      const { visit, plan, project } = await loadVisit(tx, input.visitId);
      partyAccess(a, parties(project), "provider", "project.update");
      if (plan.status !== "active") throw badRequest(`Plan is ${plan.status}`);
      if (!["scheduled", "missed"].includes(visit.status)) throw badRequest(`Visit is ${visit.status}`);
      if (visit.kind === "planned" && visit.dueDate.getTime() > Date.now() + 14 * 86400_000) throw badRequest("This visit is not due yet");
      if (filterContactInfo(input.report).blocked) throw badRequest("Remove contact details from the report");
      await moveStatus(tx, { sm: MAINTENANCE_VISIT_SM, table: s.maintenanceVisits, entityType: "maintenance_visit", id: visit.id, from: visit.status as MaintenanceVisitStatus, to: "done", by: "provider", actorUserId: a.user.id, requestId: project.requestId, set: { report: input.report, doneAt: new Date(), buyerNote: null } });
      await notify(tx, [project.buyerUserId], { type: "maintenance.visit_done", titleAr: "تمت زيارة صيانة — أكّدها", titleEn: "Maintenance visit done — please confirm", bodyAr: `الزيارة رقم ${visit.seq} للمشروع ${project.projectNo}.`, bodyEn: `Visit #${visit.seq} for ${project.projectNo}.`, link: projLink(project, "buyer"), dedupeKey: `amc-done:${visit.id}:${Date.now()}` });
      await audit(tx, { actorUserId: a.user.id, actorRole: actorLabel(a), action: "maintenance.visit.complete", entityType: "project", entityId: project.id, after: { visitId: visit.id, seq: visit.seq, late: visit.status === "missed" } });
      return { ok: true };
    });
  }),

  /** Buyer confirms a done visit, or sends it back with a note. */
  confirmVisit: actorProcedure.input(z.object({ visitId: z.string().max(26), ok: z.boolean(), note: z.string().trim().max(1000).optional() })).mutation(async ({ ctx, input }) => {
    const a = ctx.actor;
    const d = db();
    return d.transaction(async (tx) => {
      const { visit, project } = await loadVisit(tx, input.visitId);
      partyAccess(a, parties(project), "buyer", "project.accept");
      if (visit.status !== "done") throw badRequest(`Visit is ${visit.status}`);
      if (!input.ok && (!input.note || input.note.length < 3)) throw badRequest("Say what is missing");
      await moveStatus(tx, { sm: MAINTENANCE_VISIT_SM, table: s.maintenanceVisits, entityType: "maintenance_visit", id: visit.id, from: "done", to: input.ok ? "confirmed" : "scheduled", by: "buyer", actorUserId: a.user.id, requestId: project.requestId, reason: input.note || null, set: input.ok ? { confirmedAt: new Date(), buyerNote: input.note || null } : { buyerNote: input.note!, dueDate: new Date(Date.now() + 3 * 86400_000) } });
      if (!input.ok) await notify(tx, [project.providerUserId], { type: "maintenance.visit_returned", titleAr: "أعاد العميل زيارة الصيانة", titleEn: "The client sent a visit back", bodyAr: `الزيارة رقم ${visit.seq}: ${input.note}`, bodyEn: `Visit #${visit.seq}: ${input.note}`, link: projLink(project, "provider"), priority: "high", dedupeKey: `amc-ret:${visit.id}:${Date.now()}` });
      await audit(tx, { actorUserId: a.user.id, actorRole: actorLabel(a), action: input.ok ? "maintenance.visit.confirm" : "maintenance.visit.return", entityType: "project", entityId: project.id, reason: input.note, after: { visitId: visit.id } });
      return { ok: true };
    });
  }),

  /** Buyer requests an emergency call-out, due within the plan's response time. */
  requestCallout: actorProcedure.input(z.object({ planId: z.string().max(26), description: z.string().trim().min(10).max(1000) })).mutation(async ({ ctx, input }) => {
    const a = ctx.actor;
    const d = db();
    return d.transaction(async (tx) => {
      const plan0 = (await tx.select().from(s.maintenancePlans).where(eq(s.maintenancePlans.id, input.planId)).for("update").limit(1))[0];
      if (!plan0) throw notFound("Maintenance plan");
      const { plan, project } = await loadPlan(tx, plan0.id);
      partyAccess(a, parties(project), "buyer", "project.update");
      if (plan.status !== "active") throw badRequest(`Plan is ${plan.status}`);
      if (filterContactInfo(input.description).blocked) throw badRequest("Remove contact details — use the project messages");
      const existing = await tx.select({ seq: s.maintenanceVisits.seq, kind: s.maintenanceVisits.kind, status: s.maintenanceVisits.status }).from(s.maintenanceVisits).where(eq(s.maintenanceVisits.planId, plan.id));
      if (existing.filter((v) => v.kind === "callout" && v.status === "scheduled").length >= 3) throw badRequest("Three call-outs are already open; wait for the provider to attend");
      const used = existing.filter((v) => v.kind === "callout").length;
      const extra = used >= plan.includedCallouts;
      const id = newId();
      const due = new Date(Date.now() + plan.responseHours * 3600_000);
      await tx.insert(s.maintenanceVisits).values({ id, planId: plan.id, seq: Math.max(0, ...existing.map((v) => v.seq)) + 1, kind: "callout", dueDate: due, request: input.description, extraCharge: extra });
      await notify(tx, [project.providerUserId], { type: "maintenance.callout", titleAr: "طلب صيانة طارئ", titleEn: "Emergency call-out", bodyAr: `المشروع ${project.projectNo} — الاستجابة خلال ${plan.responseHours} ساعة${extra ? " (خارج العدد المشمول)" : ""}.`, bodyEn: `Project ${project.projectNo} — respond within ${plan.responseHours} hours${extra ? " (beyond the included call-outs)" : ""}.`, link: projLink(project, "provider"), priority: "high", dedupeKey: `amc-call:${id}` });
      await audit(tx, { actorUserId: a.user.id, actorRole: actorLabel(a), action: "maintenance.callout", entityType: "project", entityId: project.id, after: { visitId: id, extra } });
      return { id, dueDate: due, extraCharge: extra };
    });
  }),
});
