import { describe, expect, it } from "vitest";
import { normalizePlan, planProblems, samePlan, sharesFromAmounts, stageAmounts, toFils, type PaymentPlan } from "../shared/paymentPlan";

const plan = (stages: PaymentPlan["stages"]): PaymentPlan => ({ stages });

describe("payment plan", () => {
  it("70,000 in fixed amounts 30,000 / 20,000 / 20,000 is claimed exactly as agreed", () => {
    const p = plan([
      { label: "Advance", pct: "42.86", amount: "30000", trigger: "signing" },
      { label: "Mid-way", pct: "28.57", amount: "20000", trigger: "milestone", itemNo: 1 },
      { label: "Handover", pct: "28.57", amount: "20000", trigger: "acceptance" },
    ]);
    expect(planProblems(p, { itemNos: [1, 2], total: "70000", allowAmounts: true })).toEqual([]);
    expect(stageAmounts(p, toFils("70000"))).toEqual([3_000_000, 2_000_000, 2_000_000]);
  });

  it("fixed amounts are scaled when the contract total differs (partial award) and still add up", () => {
    const p = plan([
      { label: "A", pct: "42.86", amount: "30000", trigger: "signing" },
      { label: "B", pct: "28.57", amount: "20000", trigger: "delivery" },
      { label: "C", pct: "28.57", amount: "20000", trigger: "acceptance" },
    ]);
    const a = stageAmounts(p, toFils("35000"));
    expect(a).toEqual([1_500_000, 1_000_000, 1_000_000]);
    const odd = stageAmounts(p, toFils("33333.33"));
    expect(odd.reduce((x, y) => x + y, 0)).toBe(toFils("33333.33"));
  });

  it("shares: the last stage takes the rounding so the stages add up to the total", () => {
    const p = plan([
      { label: "A", pct: "33.33", trigger: "signing" },
      { label: "B", pct: "33.33", trigger: "delivery" },
      { label: "C", pct: "33.34", trigger: "acceptance" },
    ]);
    const a = stageAmounts(p, toFils("1000.01"));
    expect(a.reduce((x, y) => x + y, 0)).toBe(100001);
    expect(a[0]).toBe(33330);
  });

  it("rejects shares that do not add up, amounts on a request, missing item or date, past dates, item stages in an auction", () => {
    expect(planProblems(plan([{ label: "Stage A", pct: "50", trigger: "signing" }, { label: "Stage B", pct: "40", trigger: "acceptance" }]))).toContain("The payment stage shares must add up to 100%");
    expect(planProblems(plan([{ label: "Stage A", pct: "100", amount: "10", trigger: "signing" }]), { allowAmounts: false })).toContain("Fixed amounts can be set only in an offer, where the price is known");
    expect(planProblems(plan([{ label: "Stage A", pct: "100", trigger: "milestone" }]))).toContain("Choose the item whose work stage makes the payment due");
    expect(planProblems(plan([{ label: "Stage A", pct: "100", trigger: "milestone", itemNo: 3 }]), { itemNos: [1, 2] })).toContain("A payment stage refers to an item that is not in the request");
    expect(planProblems(plan([{ label: "Stage A", pct: "100", trigger: "date" }]))).toContain("Choose the date the payment is due");
    expect(planProblems(plan([{ label: "Stage A", pct: "100", trigger: "date", dueDate: "2026-01-01" }]), { today: "2026-12-23" })).toContain("A payment due date is in the past");
    expect(planProblems(plan([{ label: "Stage A", pct: "100", trigger: "milestone", itemNo: 1 }]), { allowMilestones: false })[0]).toMatch(/cannot be tied/);
    expect(planProblems(plan([{ label: "Stage A", pct: "60", amount: "600", trigger: "signing" }, { label: "Stage B", pct: "40", trigger: "acceptance" }]), { allowAmounts: true })).toContain("Give an amount for every payment stage, or for none");
    expect(planProblems(plan([{ label: "Stage A", pct: "60", amount: "600", trigger: "signing" }, { label: "Stage B", pct: "40", amount: "300", trigger: "acceptance" }]), { allowAmounts: true, total: "1000" })).toContain("The payment stage amounts must add up to the offer total");
    // a stage without a name (or one letter) is caught here too, so the editor warns before the server refuses
    expect(planProblems(plan([{ label: " ", pct: "50", trigger: "signing" }, { label: "Stage B", pct: "50", trigger: "acceptance" }]))).toEqual(["Each payment stage needs a name of at least 2 characters"]);
  });

  it("compares schedules by shares and moments, not by labels; normalises what a trigger does not use", () => {
    const a = plan([{ label: "Advance", pct: "30", trigger: "signing", itemNo: 4 }, { label: "Rest", pct: "70", trigger: "acceptance" }]);
    const b = plan([{ label: "مقدم", pct: "30.00", trigger: "signing" }, { label: "الباقي", pct: "70", trigger: "acceptance" }]);
    expect(samePlan(a, b)).toBe(true);
    expect(samePlan(a, plan([{ label: "x", pct: "50", trigger: "signing" }, { label: "y", pct: "50", trigger: "acceptance" }]))).toBe(false);
    expect(samePlan(null, null)).toBe(true);
    expect(samePlan(a, null)).toBe(false);
    expect(normalizePlan(a).stages[0]).toEqual({ label: "Advance", pct: "30.00", trigger: "signing" });
  });

  it("derives shares from typed amounts, adding up to 100%", () => {
    const sh = sharesFromAmounts(["30000", "20000", "20000"]);
    expect(sh).toEqual(["42.86", "28.57", "28.57"]);
    expect(sh.reduce((x, y) => x + Math.round(Number(y) * 100), 0)).toBe(10000);
  });
});
