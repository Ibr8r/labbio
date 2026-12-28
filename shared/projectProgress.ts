/**
 * E2E-M2: four separate progress figures for one project, never one mixed number. Read from existing rows only
 * (nothing stored), shared by the server and the page:
 * - execution: the work the provider reported done (milestones completed or accepted), by their amounts;
 * - delivery: the final delivery handed over (submitted or accepted); a rejected one counts as not delivered;
 * - acceptance: what the buyer accepted (accepted milestones; 100 once the delivery is accepted);
 * - settlement: confirmed payments against the net value (from the finance engine, passed in).
 * A rejected final delivery shows «مرفوض — بانتظار التصحيح» and the project is not counted as received.
 */
export type ProgressMilestone = { amount: string | number | null; status: string };
export type ProgressReceipt = { type: string; status: string; createdAt: Date | string };
export type DeliveryState = "none" | "partial" | "submitted" | "rejected" | "accepted";

const pct = (part: number, whole: number) => (whole > 0 ? Math.min(100, Math.max(0, Math.round((part / whole) * 100))) : 0);

export function projectProgress(x: { status: string; milestones: ProgressMilestone[]; receipts: ProgressReceipt[]; collectionPct?: number | null }) {
  const priced = x.milestones.length > 0 && x.milestones.every((m) => m.amount != null && Number(m.amount) > 0);
  const w = (m: ProgressMilestone) => (priced ? Number(m.amount) : 1);
  const all = x.milestones.reduce((a, m) => a + w(m), 0);
  const sum = (ok: (s: string) => boolean) => x.milestones.filter((m) => ok(m.status)).reduce((a, m) => a + w(m), 0);
  const completed = x.status === "completed";
  // the latest final (non-partial) delivery decides the delivery state
  const finals = x.receipts.filter((r) => r.type !== "partial_delivery").sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
  const last = finals[0];
  const partials = x.receipts.filter((r) => r.type === "partial_delivery" && r.status !== "rejected").length;
  const delivery: DeliveryState = completed ? "accepted" : last?.status === "accepted" ? "accepted" : last?.status === "submitted" ? "submitted" : last?.status === "rejected" ? "rejected" : partials ? "partial" : "none";
  return {
    execution: completed ? 100 : pct(sum((s) => s === "completed" || s === "accepted"), all),
    delivery: delivery === "accepted" || delivery === "submitted" ? 100 : 0,
    deliveryState: delivery,
    partialDeliveries: partials,
    acceptance: completed ? 100 : pct(sum((s) => s === "accepted"), all),
    settlement: x.collectionPct ?? null,
    /** received only when the buyer accepted the delivery */
    received: completed,
  };
}
export type ProjectProgress = ReturnType<typeof projectProgress>;
