import { z } from "zod";

/**
 * Agreed payment schedule ("خطة الدفعات"): the buyer proposes it on the request, the provider accepts it or proposes
 * another in the offer (in an auction or a tender the request's plan is part of the announced terms), the accepted
 * offer's plan goes into the contract, and each stage is claimed on its own invoice once its moment has come.
 *
 * Money here is integer fils (1/100 AED) so the client and the server compute the same amounts without floats.
 */

export const PAYMENT_TRIGGERS = ["signing", "milestone", "delivery", "acceptance", "date"] as const;
export type PaymentTrigger = (typeof PAYMENT_TRIGGERS)[number];
export const MAX_PAYMENT_STAGES = 8;

const pctStr = z.string().trim().regex(/^\d{1,3}(\.\d{1,2})?$/, "Percent with up to 2 decimals");
const amountStr = z.string().trim().regex(/^\d{1,13}(\.\d{1,2})?$/, "Amount with up to 2 decimals");

export const paymentStageInput = z.object({
  label: z.string().trim().min(2, "Each payment stage needs a name of at least 2 characters").max(120),
  pct: pctStr,
  /** Offers only: a fixed amount for the stage (all stages or none). Scaled if the contract total differs from the offer. */
  amount: amountStr.optional(),
  trigger: z.enum(PAYMENT_TRIGGERS),
  /** trigger "milestone": the request item (its number) whose work stage, once accepted by the buyer, makes the payment due */
  itemNo: z.number().int().min(1).max(500).optional(),
  /** trigger "date": the day the payment becomes due (YYYY-MM-DD) */
  dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
});
export const paymentPlanInput = z.object({ stages: z.array(paymentStageInput).min(1).max(MAX_PAYMENT_STAGES) });
export type PaymentStageInput = z.infer<typeof paymentStageInput>;
export type PaymentPlan = z.infer<typeof paymentPlanInput>;

/** "30.5" → 3050 (hundredths of a percent). */
export const pctToBp = (pct: string) => Math.round(Number(pct) * 100);
/** "1234.5" → 123450 fils, and back: the shared money module (exact decimals, no float multiplication). */
import { filsToStr, toFils } from "./money";
export { filsToStr, toFils };

/** Problems with a plan, in English (the server turns them into errors; the client shows them through the Arabic map). Empty = valid. */
export function planProblems(plan: PaymentPlan, ctx: { itemNos?: number[]; total?: string | null; allowAmounts?: boolean; allowMilestones?: boolean; today?: string } = {}): string[] {
  const out: string[] = [];
  const st = plan.stages;
  const bp = st.reduce((a, x) => a + pctToBp(x.pct), 0);
  if (st.some((x) => (x.label ?? "").trim().length < 2)) out.push("Each payment stage needs a name of at least 2 characters");
  if (st.some((x) => pctToBp(x.pct) <= 0)) out.push("Each payment stage needs a share above 0%");
  const withAmount = st.filter((x) => x.amount != null && x.amount !== "");
  if (withAmount.length && !ctx.allowAmounts) out.push("Fixed amounts can be set only in an offer, where the price is known");
  else if (withAmount.length && withAmount.length !== st.length) out.push("Give an amount for every payment stage, or for none");
  else if (withAmount.length && ctx.total != null) {
    const sum = withAmount.reduce((a, x) => a + toFils(x.amount!), 0);
    if (sum !== toFils(ctx.total)) out.push("The payment stage amounts must add up to the offer total");
  }
  if (!withAmount.length && bp !== 10000) out.push("The payment stage shares must add up to 100%");
  for (const x of st) {
    if (x.trigger === "milestone") {
      if (ctx.allowMilestones === false) out.push("Here a payment cannot be tied to an item's work stage; use signing, delivery, acceptance or a date");
      else if (!x.itemNo) out.push("Choose the item whose work stage makes the payment due");
      else if (ctx.itemNos && !ctx.itemNos.includes(x.itemNo)) out.push("A payment stage refers to an item that is not in the request");
    }
    if (x.trigger === "date") {
      if (!x.dueDate) out.push("Choose the date the payment is due");
      else if (ctx.today && x.dueDate < ctx.today) out.push("A payment due date is in the past");
    }
  }
  return [...new Set(out)];
}

/** Keep only what the trigger needs (so two equal plans compare equal). */
export function normalizePlan(plan: PaymentPlan): PaymentPlan {
  return {
    stages: plan.stages.map((x) => ({
      label: x.label.trim(), pct: (pctToBp(x.pct) / 100).toFixed(2), trigger: x.trigger,
      ...(x.amount != null && x.amount !== "" ? { amount: filsToStr(toFils(x.amount)) } : {}),
      ...(x.trigger === "milestone" && x.itemNo ? { itemNo: x.itemNo } : {}),
      ...(x.trigger === "date" && x.dueDate ? { dueDate: x.dueDate } : {}),
    })),
  };
}

/** Same schedule (shares, moments, order)? Labels and fixed amounts that match the shares do not count as a difference. */
export function samePlan(a: PaymentPlan | null | undefined, b: PaymentPlan | null | undefined): boolean {
  if (!a || !b) return !a && !b;
  if (a.stages.length !== b.stages.length) return false;
  return a.stages.every((x, i) => {
    const y = b.stages[i];
    return pctToBp(x.pct) === pctToBp(y.pct) && x.trigger === y.trigger && (x.trigger !== "milestone" || x.itemNo === y.itemNo) && (x.trigger !== "date" || x.dueDate === y.dueDate);
  });
}

/**
 * Amount of each stage for a total (fils). Fixed amounts are used as given when the total is the one they were set
 * for, otherwise scaled; shares are applied to the total. The last stage takes what is left, so the stages always add
 * up to the total exactly.
 */
export function stageAmounts(plan: PaymentPlan, totalFils: number): number[] {
  const st = plan.stages;
  const fixed = st.every((x) => x.amount != null && x.amount !== "");
  const base = fixed ? st.reduce((a, x) => a + toFils(x.amount!), 0) : 0;
  const out: number[] = [];
  let used = 0;
  st.forEach((x, i) => {
    if (i === st.length - 1) { out.push(totalFils - used); return; }
    let f: number;
    if (fixed && base > 0) f = base === totalFils ? toFils(x.amount!) : Math.round((toFils(x.amount!) * totalFils) / base);
    else f = Math.round((totalFils * pctToBp(x.pct)) / 10000);
    out.push(f);
    used += f;
  });
  return out;
}

/** Derive shares from fixed amounts (offer editor: the provider types amounts, the plan also keeps the shares). */
export function sharesFromAmounts(amounts: string[]): string[] {
  const f = amounts.map((a) => toFils(a || "0"));
  const total = f.reduce((a, x) => a + x, 0);
  if (total <= 0) return amounts.map(() => "0.00");
  let used = 0;
  return f.map((x, i) => {
    if (i === f.length - 1) return ((10000 - used) / 100).toFixed(2);
    const bp = Math.round((x * 10000) / total);
    used += bp;
    return (bp / 100).toFixed(2);
  });
}

export const TRIGGER_LABEL: Record<PaymentTrigger, { ar: string; en: string }> = {
  signing: { ar: "عند توقيع العقد", en: "On contract signing" },
  milestone: { ar: "عند قبول مرحلة بند", en: "When an item's work stage is accepted" },
  delivery: { ar: "عند تقديم التسليم النهائي", en: "When the final delivery is submitted" },
  acceptance: { ar: "عند القبول النهائي للعمل", en: "On final acceptance of the work" },
  date: { ar: "في تاريخ محدد", en: "On a set date" },
};
