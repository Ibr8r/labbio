import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import * as s from "../../drizzle/schema";
import { filsToStr, stageAmounts, toFils, type PaymentPlan, type PaymentTrigger } from "../../shared/paymentPlan";
import { dayToStored, uaeDay } from "../../shared/dateOnly";
import { audit, newId, notify, type DbOrTx } from "./core";
import { PAYMENT_STAGE_SM } from "../domain/statemachine";
import { moveAll } from "./transitions";
import { withOwner } from "./projectOwner";

/**
 * The agreed payment schedule of a contract, stage by stage (see shared/paymentPlan.ts). LabiBid holds no money: a stage
 * only says when the provider may claim which part of the contract value; each claim is its own invoice, paid directly.
 */

type Project = typeof s.projects.$inferSelect;
type Stage = typeof s.paymentStages.$inferSelect;
const LIVE_INVOICE = sql`${s.invoices.status} NOT IN ('cancelled')`;

/** Create the stages when the contract is made. `milestoneByItem`: request item id → the milestone made from it. */
export async function createStages(tx: DbOrTx, args: { projectId: string; contractId: string; plan: PaymentPlan | null; total: string; itemIdByNo: Map<number, string>; milestoneByItem: Map<string, string> }) {
  const plan = args.plan;
  if (!plan?.stages?.length) return 0;
  const amounts = stageAmounts(plan, toFils(args.total));
  for (const [i, st] of plan.stages.entries()) {
    const itemId = st.trigger === "milestone" && st.itemNo ? args.itemIdByNo.get(st.itemNo) : undefined;
    const milestoneId = itemId ? args.milestoneByItem.get(itemId) ?? null : null;
    await tx.insert(s.paymentStages).values({
      id: newId(), projectId: args.projectId, contractId: args.contractId, seq: i + 1, label: st.label.slice(0, 120), pct: st.pct, amount: filsToStr(amounts[i]),
      trigger: st.trigger, milestoneId, dueDate: st.trigger === "date" && st.dueDate ? dayToStored(st.dueDate) : null,
    });
  }
  return plan.stages.length;
}

export async function stagesOf(d: DbOrTx, projectId: string) {
  return d.select().from(s.paymentStages).where(and(eq(s.paymentStages.projectId, projectId), eq(s.paymentStages.status, "active"))).orderBy(asc(s.paymentStages.seq));
}

type Facts = { contractStatus: string; projectStatus: string; acceptedMilestones: Set<string>; deliverySubmitted: boolean; today: string };

async function factsFor(d: DbOrTx, p: Project, now: Date): Promise<Facts> {
  const [c] = await d.select({ status: s.contracts.status }).from(s.contracts).where(eq(s.contracts.id, p.contractId));
  const ms = await d.select({ id: s.milestones.id, status: s.milestones.status }).from(s.milestones).where(eq(s.milestones.projectId, p.id));
  const finals = await d.select({ id: s.deliveryReceipts.id }).from(s.deliveryReceipts).where(and(eq(s.deliveryReceipts.projectId, p.id), sql`${s.deliveryReceipts.type} <> 'partial_delivery'`, inArray(s.deliveryReceipts.status, ["submitted", "accepted"]))).limit(1);
  return { contractStatus: c?.status ?? "cancelled", projectStatus: p.status, acceptedMilestones: new Set(ms.filter((m) => m.status === "accepted").map((m) => m.id)), deliverySubmitted: finals.length > 0 || ["awaiting_acceptance", "completed"].includes(p.status), today: uaeDay(now) };
}

/** Has the stage's moment come? (A stage tied to an item that was not awarded falls due with the final delivery.) */
function dueNow(st: Pick<Stage, "trigger" | "milestoneId" | "dueDate">, f: Facts): boolean {
  if (["cancelled", "draft", "issued", "signed_buyer", "signed_provider"].includes(f.contractStatus) || f.projectStatus === "cancelled") return false;
  const completed = f.projectStatus === "completed";
  switch (st.trigger as PaymentTrigger) {
    case "signing": return true; // the contract is active (both signed) or later
    case "milestone": return completed || (st.milestoneId ? f.acceptedMilestones.has(st.milestoneId) : f.deliverySubmitted);
    case "delivery": return f.deliverySubmitted;
    case "acceptance": return completed;
    case "date": return completed || Boolean(st.dueDate && uaeDay(st.dueDate) <= f.today);
  }
  return false;
}

/** Stages with what they stand at now: waiting for their moment, due (claimable), claimed (invoice issued), paid. */
export async function stageView(d: DbOrTx, p: Project, contractTotal: string, now = new Date()) {
  const stages = await stagesOf(d, p.id);
  if (!stages.length) return null;
  const f = await factsFor(d, p, now);
  const invs = await d.select({ id: s.invoices.id, invoiceNo: s.invoices.invoiceNo, status: s.invoices.status, total: s.invoices.total, amountPaid: s.invoices.amountPaid, stageId: s.invoices.paymentStageId, dueDate: s.invoices.dueDate })
    .from(s.invoices).where(and(eq(s.invoices.projectId, p.id), inArray(s.invoices.paymentStageId, stages.map((x) => x.id)), LIVE_INVOICE));
  const invByStage = new Map(invs.map((i) => [i.stageId!, i]));
  const unclaimed = stages.filter((x) => !invByStage.has(x.id));
  // the last unclaimed stage also carries approved change orders (it takes what is left of the contract value)
  const claimed = invs.reduce((a, i) => a + toFils(i.total), 0);
  const leftFils = toFils(contractTotal) - claimed;
  return stages.map((st) => {
    const inv = invByStage.get(st.id) ?? null;
    const isDue = Boolean(st.dueAt) || dueNow(st, f); // once its moment came (recorded), it stays due
    const amount = inv ? inv.total : unclaimed.length === 1 ? filsToStr(Math.max(0, leftFils)) : st.amount;
    const state = inv ? (inv.status === "paid" ? "paid" : "claimed") : isDue ? "due" : "waiting";
    return { id: st.id, seq: st.seq, label: st.label, pct: st.pct, trigger: st.trigger, milestoneId: st.milestoneId, dueDate: st.dueDate, dueAt: st.dueAt, amount, state, invoice: inv ? { id: inv.id, invoiceNo: inv.invoiceNo, status: inv.status, total: inv.total, amountPaid: inv.amountPaid, dueDate: inv.dueDate } : null };
  });
}

/**
 * The amount to claim for one stage, inside the invoicing transaction (the project row is locked by the caller):
 * its agreed amount, or everything left when it is the last stage not yet claimed.
 */
export async function claimFor(tx: DbOrTx, p: Project, stageId: string, remaining: string, now = new Date()) {
  const [st] = await tx.select().from(s.paymentStages).where(and(eq(s.paymentStages.id, stageId), eq(s.paymentStages.projectId, p.id), eq(s.paymentStages.status, "active"))).for("update");
  if (!st) return { error: "Unknown payment stage" as const };
  const live = await tx.select({ id: s.invoices.id, stageId: s.invoices.paymentStageId }).from(s.invoices).where(and(eq(s.invoices.projectId, p.id), sql`${s.invoices.paymentStageId} IS NOT NULL`, LIVE_INVOICE));
  if (live.some((i) => i.stageId === st.id)) return { error: "This payment stage was already claimed" as const };
  if (!st.dueAt && !dueNow(st, await factsFor(tx, p, now))) return { error: "This payment stage is not due yet" as const };
  const all = await stagesOf(tx, p.id);
  const claimedIds = new Set(live.map((i) => i.stageId));
  const lastUnclaimed = all.filter((x) => !claimedIds.has(x.id)).length === 1;
  const rem = toFils(remaining);
  const gross = lastUnclaimed ? rem : Math.min(toFils(st.amount), rem);
  if (gross <= 0) return { error: "The full contract value has already been invoiced" as const };
  return { stage: st, gross: filsToStr(gross), count: all.length };
}

/**
 * Mark stages whose moment has come and tell both sides once (the provider claims, the buyer prepares the payment).
 * Called after signing, milestone and delivery decisions, and by the sweep for dated stages.
 */
export async function syncStages(tx: DbOrTx, projectId: string, now = new Date()) {
  const [p] = await tx.select().from(s.projects).where(eq(s.projects.id, projectId));
  if (!p) return 0;
  const pending = await tx.select().from(s.paymentStages).where(and(eq(s.paymentStages.projectId, p.id), eq(s.paymentStages.status, "active"), isNull(s.paymentStages.dueAt)));
  if (!pending.length) return 0;
  const f = await factsFor(tx, p, now);
  let n = 0;
  for (const st of pending) {
    if (!dueNow(st, f)) continue;
    const [res] = (await tx.execute(sql`UPDATE payment_stages SET dueAt = ${now} WHERE id = ${st.id} AND dueAt IS NULL`)) as unknown as [{ affectedRows?: number }];
    if (!Number(res?.affectedRows ?? 0)) continue;
    n++;
    await notify(tx, withOwner(p, "provider"), { type: "payment_stage.due", titleAr: "دفعة مستحقة: أصدر مطالبتها", titleEn: "A payment stage is due: claim it", bodyAr: `الدفعة ${st.seq} «${st.label}» على ${p.projectNo} صارت مستحقة حسب خطة الدفعات المتفق عليها.`, bodyEn: `Payment stage ${st.seq} "${st.label}" on ${p.projectNo} is now due under the agreed payment schedule.`, link: `/provider/projects/${p.id}` });
    await notify(tx, withOwner(p, "buyer"), { type: "payment_stage.due", titleAr: "حان موعد دفعة متفق عليها", titleEn: "An agreed payment is now due", bodyAr: `الدفعة ${st.seq} «${st.label}» على ${p.projectNo} صارت مستحقة. ستصلك مطالبتها من مقدم الخدمة.`, bodyEn: `Payment stage ${st.seq} "${st.label}" on ${p.projectNo} is now due. The provider will send its claim.`, link: `/app/projects/${p.id}` });
    await audit(tx, { actorUserId: null, actorRole: "system", action: "payment_stage.due", entityType: "project", entityId: p.id, after: { stageId: st.id, seq: st.seq, trigger: st.trigger } });
  }
  return n;
}

/** Sweep: dated stages (and any stage whose moment came without a hook, e.g. after a restart). */
export async function sweepPaymentStages(d: DbOrTx, now = new Date()) {
  const rows = await d.select({ projectId: s.paymentStages.projectId }).from(s.paymentStages).where(and(eq(s.paymentStages.status, "active"), isNull(s.paymentStages.dueAt))).groupBy(s.paymentStages.projectId).limit(500);
  let n = 0;
  for (const r of rows) n += await syncStages(d, r.projectId, now);
  return n;
}

/** A cancelled contract cancels its stages (kept on record). */
export async function cancelStages(tx: DbOrTx, contractId: string) {
  await moveAll(tx, { sm: PAYMENT_STAGE_SM, table: s.paymentStages, where: eq(s.paymentStages.contractId, contractId), from: "active", to: "cancelled", by: "system" });
}
