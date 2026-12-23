import type { QuoteStatus, RequestStatus, ProjectStatus } from "./constants";

/**
 * Explicit state machines. Every transition goes through `assertTransition` on the server;
 * API handlers never write status columns directly without it.
 */
export type Actor = "buyer" | "provider" | "admin" | "system";

type SM<S extends string> = Record<S, { to: S[]; by: Actor[] }>;

export const REQUEST_SM: SM<RequestStatus> = {
  draft: { to: ["pending_approval", "published", "cancelled"], by: ["buyer"] },
  pending_approval: { to: ["published", "draft", "cancelled"], by: ["buyer", "system"] },
  published: { to: ["closed", "awarded", "partially_awarded", "no_award", "cancelled", "expired", "disputed"], by: ["buyer", "system", "admin"] },
  closed: { to: ["awarded", "partially_awarded", "no_award", "cancelled", "expired", "published"], by: ["buyer", "system"] },
  awarded: { to: ["in_progress", "completed", "cancelled", "disputed", "partially_awarded"], by: ["buyer", "system"] },
  partially_awarded: { to: ["awarded", "partially_awarded", "in_progress", "completed", "cancelled", "disputed"], by: ["buyer", "system"] },
  no_award: { to: ["published", "closed", "cancelled"], by: ["buyer"] },
  in_progress: { to: ["completed", "disputed", "cancelled"], by: ["buyer", "system"] },
  completed: { to: ["disputed"], by: ["buyer", "provider"] },
  cancelled: { to: [], by: [] },
  expired: { to: ["published", "no_award", "cancelled"], by: ["buyer", "system"] },
  disputed: { to: ["in_progress", "completed", "cancelled"], by: ["admin", "system"] },
};

export const QUOTE_SM: SM<QuoteStatus> = {
  draft: { to: ["submitted", "withdrawn"], by: ["provider"] },
  submitted: { to: ["revised", "withdrawn", "shortlisted", "accepted", "rejected", "expired"], by: ["provider", "buyer", "system"] },
  revised: { to: ["revised", "withdrawn", "shortlisted", "accepted", "rejected", "expired"], by: ["provider", "buyer", "system"] },
  shortlisted: { to: ["withdrawn", "accepted", "rejected", "expired", "revised"], by: ["provider", "buyer", "system"] },
  withdrawn: { to: [], by: [] },
  accepted: { to: [], by: [] },
  rejected: { to: [], by: [] },
  // an expired offer comes back only when its provider extends it at the buyer's request (quote.extendValidity)
  expired: { to: ["submitted", "revised", "shortlisted"], by: ["provider"] },
};

export const PROJECT_SM: SM<ProjectStatus> = {
  awaiting_confirmation: { to: ["scheduled", "cancelled"], by: ["provider", "buyer"] },
  scheduled: { to: ["in_progress", "cancelled"], by: ["provider", "buyer"] },
  in_progress: { to: ["awaiting_acceptance", "disputed", "cancelled"], by: ["provider", "buyer"] },
  awaiting_acceptance: { to: ["completed", "in_progress", "disputed"], by: ["buyer"] },
  completed: { to: ["disputed"], by: ["buyer", "provider"] },
  cancelled: { to: [], by: [] },
  disputed: { to: ["in_progress", "completed", "cancelled"], by: ["admin", "system"] },
};

export class TransitionError extends Error {
  code = "INVALID_TRANSITION" as const;
}

export function canTransition<S extends string>(sm: SM<S>, from: S, to: S, by: Actor): boolean {
  const rule = sm[from];
  if (!rule) return false;
  return rule.to.includes(to) && (rule.by.includes(by) || by === "system");
}

export function assertTransition<S extends string>(sm: SM<S>, from: S, to: S, by: Actor): void {
  if (!canTransition(sm, from, to, by)) {
    throw new TransitionError(`Cannot move from "${from}" to "${to}" as ${by}`);
  }
}

/** Statuses in which a request can still receive quotations. */
export const OPEN_REQUEST_STATUSES: RequestStatus[] = ["published"];
