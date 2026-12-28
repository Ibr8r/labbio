/**
 * Invoice due-date reminders. LabiBid holds no funds: these only remind the parties of what they agreed.
 * Before the due date the buyer hears once; when it passes the invoice turns overdue and both sides hear;
 * then the buyer is reminded again at a few fixed points (each at most once).
 */
export const DUE_SOON_DAYS = 3;
export const LATE_REMINDER_DAYS = [7, 14, 30] as const;
const DAY = 86_400_000;

/** Statuses that still wait for money (an overdue invoice keeps waiting). */
export const INVOICE_OPEN = ["issued", "pending", "partially_paid", "overdue"] as const;

export type DueStage = { kind: "soon"; daysLeft: number } | { kind: "overdue" } | { kind: "late"; days: number } | null;

/** What, if anything, is due about an invoice now. `late` names the last reminder point reached. */
export function dueStage(dueDate: Date | null, now: Date): DueStage {
  if (!dueDate) return null;
  const diff = dueDate.getTime() - now.getTime();
  if (diff > 0) return diff <= DUE_SOON_DAYS * DAY ? { kind: "soon", daysLeft: Math.max(1, Math.ceil(diff / DAY)) } : null;
  const daysLate = Math.floor(-diff / DAY);
  const reached = [...LATE_REMINDER_DAYS].reverse().find((d) => daysLate >= d);
  return reached ? { kind: "late", days: reached } : { kind: "overdue" };
}
