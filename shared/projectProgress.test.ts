import { describe, expect, it } from "vitest";
import { projectProgress } from "./projectProgress";

const t = (h: number) => new Date(Date.UTC(2026, 11, 20, h));
const ms = (...st: Array<[string, string]>) => st.map(([amount, status]) => ({ amount, status }));

describe("E2E-M2: four separate progress figures", () => {
  it("work in progress: execution follows the work reported, acceptance only what the buyer accepted", () => {
    const p = projectProgress({ status: "in_progress", milestones: ms(["3000", "accepted"], ["1000", "completed"], ["1000", "in_progress"]), receipts: [], collectionPct: 20 });
    expect([p.execution, p.delivery, p.acceptance, p.settlement, p.deliveryState, p.received]).toEqual([80, 0, 60, 20, "none", false]);
  });
  it("a rejected delivery: delivery 0, state rejected, never received, even with every milestone accepted", () => {
    const p = projectProgress({ status: "in_progress", milestones: ms(["1000", "accepted"]), receipts: [{ type: "service_receipt", status: "rejected", createdAt: t(1) }] });
    expect([p.delivery, p.deliveryState, p.received, p.acceptance]).toEqual([0, "rejected", false, 100]);
  });
  it("a new delivery after a rejection counts as handed over again", () => {
    const p = projectProgress({ status: "awaiting_acceptance", milestones: ms(["1000", "completed"]), receipts: [{ type: "service_receipt", status: "rejected", createdAt: t(1) }, { type: "service_receipt", status: "submitted", createdAt: t(2) }] });
    expect([p.delivery, p.deliveryState, p.received]).toEqual([100, "submitted", false]);
  });
  it("accepted delivery: everything but settlement is 100 and the project is received", () => {
    const p = projectProgress({ status: "completed", milestones: ms(["1000", "accepted"]), receipts: [{ type: "service_receipt", status: "accepted", createdAt: t(1) }], collectionPct: 50 });
    expect([p.execution, p.delivery, p.acceptance, p.settlement, p.received]).toEqual([100, 100, 100, 50, true]);
  });
  it("partial deliveries are named apart and do not count as the final delivery", () => {
    const p = projectProgress({ status: "in_progress", milestones: ms(["1000", "in_progress"]), receipts: [{ type: "partial_delivery", status: "accepted", createdAt: t(1) }] });
    expect([p.deliveryState, p.partialDeliveries, p.delivery]).toEqual(["partial", 1, 0]);
  });
  it("milestones without amounts count equally", () => {
    expect(projectProgress({ status: "in_progress", milestones: [{ amount: null, status: "completed" }, { amount: null, status: "pending" }], receipts: [] }).execution).toBe(50);
  });
});
