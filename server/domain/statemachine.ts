import type { QuoteStatus, RequestStatus, ProjectStatus } from "./constants";

/**
 * Explicit state machines. Every transition goes through `assertTransition` on the server;
 * API handlers never write status columns directly without it.
 */
export type Actor = "buyer" | "provider" | "admin" | "system";

export type SM<S extends string> = Record<S, { to: S[]; by: Actor[] }>;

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

/*
 * R2: the states of the documents that follow an award. Each transition the services perform is listed here and goes
 * through `moveStatus` (services/transitions.ts): the row is changed only from the state it was read in (a concurrent or
 * repeated request fails instead of overwriting), and every change is written to the audit log.
 * The lists describe the behaviour the services already had; they do not add new paths.
 */
export type ContractStatus = "draft" | "issued" | "signed_buyer" | "signed_provider" | "active" | "completed" | "cancelled" | "disputed";
export const CONTRACT_SM: SM<ContractStatus> = {
  draft: { to: ["issued", "cancelled"], by: ["system"] },
  // cancelled only while nobody signed (award.cancel); a dispute can be opened at any live stage
  issued: { to: ["signed_buyer", "signed_provider", "cancelled", "disputed"], by: ["buyer", "provider", "admin"] },
  signed_buyer: { to: ["active", "disputed"], by: ["buyer", "provider", "admin"] },
  signed_provider: { to: ["active", "disputed"], by: ["buyer", "provider", "admin"] },
  active: { to: ["completed", "disputed"], by: ["buyer", "provider", "admin"] },
  completed: { to: ["disputed"], by: ["buyer", "provider"] },
  disputed: { to: ["active", "completed", "cancelled"], by: ["admin"] },
  cancelled: { to: [], by: [] },
};

export type InvoiceStatus = "draft" | "issued" | "pending" | "partially_paid" | "paid" | "overdue" | "failed" | "refunded" | "cancelled";
/** An invoice's payment state is derived from confirmed payments, refunds and credits (credits.settledStatus). */
export const INVOICE_SM: SM<InvoiceStatus> = {
  draft: { to: ["issued", "cancelled"], by: ["provider"] },
  issued: { to: ["partially_paid", "paid", "overdue", "refunded", "cancelled"], by: ["buyer", "provider"] },
  pending: { to: ["issued", "partially_paid", "paid", "overdue", "refunded", "cancelled"], by: ["buyer", "provider"] },
  partially_paid: { to: ["issued", "paid", "overdue", "refunded"], by: ["buyer", "provider"] },
  overdue: { to: ["issued", "partially_paid", "paid", "refunded"], by: ["buyer", "provider"] },
  paid: { to: ["issued", "partially_paid", "overdue", "refunded"], by: ["buyer", "provider"] },
  refunded: { to: ["issued", "partially_paid", "paid"], by: ["buyer", "provider"] },
  failed: { to: [], by: [] },
  cancelled: { to: [], by: [] },
};

export type PaymentStatus = "reported" | "pending_confirmation" | "confirmed" | "failed" | "refunded";
export const PAYMENT_SM: SM<PaymentStatus> = {
  reported: { to: ["confirmed", "failed"], by: ["buyer", "provider"] },
  pending_confirmation: { to: ["confirmed", "failed"], by: ["buyer", "provider"] },
  confirmed: { to: ["refunded"], by: ["buyer"] },
  failed: { to: [], by: [] },
  refunded: { to: [], by: [] },
};

export type ChangeOrderStatus = "pending" | "buyer_approved" | "provider_approved" | "approved" | "rejected" | "cancelled";
export const CHANGE_ORDER_SM: SM<ChangeOrderStatus> = {
  pending: { to: ["buyer_approved", "provider_approved", "approved", "rejected", "cancelled"], by: ["buyer", "provider"] },
  buyer_approved: { to: ["approved", "rejected", "cancelled"], by: ["buyer", "provider"] },
  provider_approved: { to: ["approved", "rejected", "cancelled"], by: ["buyer", "provider"] },
  approved: { to: [], by: [] },
  rejected: { to: [], by: [] },
  cancelled: { to: [], by: [] },
};

export type DisputeStatus = "open" | "under_review" | "awaiting_response" | "resolved_buyer" | "resolved_provider" | "resolved_split" | "cancelled" | "escalated";
const DISPUTE_OUTCOMES: DisputeStatus[] = ["resolved_buyer", "resolved_provider", "resolved_split", "cancelled"];
export const DISPUTE_SM: SM<DisputeStatus> = {
  open: { to: ["under_review", "awaiting_response", "escalated", ...DISPUTE_OUTCOMES], by: ["buyer", "provider", "admin"] },
  under_review: { to: ["awaiting_response", "escalated", ...DISPUTE_OUTCOMES], by: ["buyer", "provider", "admin"] },
  awaiting_response: { to: ["under_review", "escalated", ...DISPUTE_OUTCOMES], by: ["buyer", "provider", "admin"] },
  escalated: { to: ["under_review", ...DISPUTE_OUTCOMES], by: ["buyer", "provider", "admin"] },
  resolved_buyer: { to: [], by: [] },
  resolved_provider: { to: [], by: [] },
  resolved_split: { to: [], by: [] },
  cancelled: { to: [], by: [] },
};

export type WarrantyClaimStatus = "open" | "accepted" | "fixed" | "closed" | "declined";
export const WARRANTY_CLAIM_SM: SM<WarrantyClaimStatus> = {
  open: { to: ["accepted", "declined", "fixed"], by: ["provider"] },
  accepted: { to: ["fixed"], by: ["provider"] },
  // the buyer confirms the fix (closed) or sends it back to the provider (accepted)
  fixed: { to: ["closed", "accepted"], by: ["buyer"] },
  declined: { to: [], by: [] },
  closed: { to: [], by: [] },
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
