import type { QuoteStatus, RequestStatus, ProjectStatus } from "./constants";
export type { QuoteStatus, RequestStatus, ProjectStatus };

/**
 * Explicit state machines. Every transition goes through `assertTransition` on the server;
 * API handlers never write status columns directly without it.
 */
export type Actor = "buyer" | "provider" | "admin" | "system";

/**
 * `by` lists who may leave a state; `only` narrows that for some targets (MWV-B4: e.g. only staff decide a dispute).
 * The system (workers, follow-on moves) may make any listed move.
 */
export type SM<S extends string> = Record<S, { to: S[]; by: Actor[]; only?: Partial<Record<S, Actor[]>> }>;

/**
 * States kept in the database enums for older rows that no service enters any more (MWV-B4). They are declared here
 * so "every state is reachable" checks know them; none is written by new code (no schema change: the values stay).
 */
export const NOT_ENTERED: Readonly<Record<string, readonly string[]>> = { INVOICE_SM: ["pending", "failed"], PAYMENT_SM: ["pending_confirmation"] };

/** Who may make the move from → to (the system aside); empty when the move is not listed. */
export function actorsFor<S extends string>(sm: SM<S>, from: S, to: S): Actor[] {
  const rule = sm[from];
  if (!rule || !rule.to.includes(to)) return [];
  return rule.only?.[to] ?? rule.by;
}

export const REQUEST_SM: SM<RequestStatus> = {
  draft: { to: ["pending_approval", "published", "cancelled"], by: ["buyer"] },
  pending_approval: { to: ["published", "draft", "cancelled"], by: ["buyer", "system"] },
  published: { to: ["closed", "awarded", "partially_awarded", "no_award", "cancelled", "expired", "disputed"], by: ["buyer", "system", "admin"] },
  closed: { to: ["awarded", "partially_awarded", "no_award", "cancelled", "expired", "published"], by: ["buyer", "system"] },
  // an award undone before work starts puts the decision back to the buyer (closed)
  awarded: { to: ["in_progress", "completed", "cancelled", "disputed", "partially_awarded", "closed"], by: ["buyer", "system"] },
  partially_awarded: { to: ["awarded", "partially_awarded", "in_progress", "completed", "cancelled", "disputed", "closed"], by: ["buyer", "system"] },
  no_award: { to: ["published", "closed", "cancelled"], by: ["buyer"] },
  // WF-N6: a part's start or dispute no longer closes the competition on open lines; a request moved there before the
  // fix, or whose other award is undone, goes back to partially_awarded (settleRequestStatus only, never published)
  in_progress: { to: ["completed", "disputed", "cancelled", "partially_awarded"], by: ["buyer", "system"] },
  completed: { to: ["disputed"], by: ["buyer", "provider", "system"] },
  cancelled: { to: [], by: [] },
  expired: { to: ["published", "no_award", "cancelled"], by: ["buyer", "system"] },
  disputed: { to: ["in_progress", "completed", "cancelled", "partially_awarded", "awarded"], by: ["admin", "system"] },
};

export const QUOTE_SM: SM<QuoteStatus> = {
  // a cancelled request closes the provider's unsent draft too (system)
  draft: { to: ["submitted", "withdrawn", "rejected"], by: ["provider"] },
  submitted: { to: ["revised", "withdrawn", "shortlisted", "accepted", "rejected", "expired"], by: ["provider", "buyer", "system"] },
  revised: { to: ["revised", "withdrawn", "shortlisted", "accepted", "rejected", "expired"], by: ["provider", "buyer", "system"] },
  shortlisted: { to: ["withdrawn", "accepted", "rejected", "expired", "revised"], by: ["provider", "buyer", "system"] },
  // MWV-N5 (owner decision, 28 Dec 2026): while the request takes offers, the provider may start a new offer after
  // withdrawing; it comes back only as its own draft (the deadline is checked by the service), never straight to the buyer
  withdrawn: { to: ["draft"], by: ["provider"] },
  // RQ-2: an award undone before signing returns its offer to «not selected» (award.cancel), unless the same offer still
  // holds another live award on other lines; it comes back only by the buyer's choice, like any offer that was not chosen
  accepted: { to: ["rejected"], by: ["buyer", "admin", "system"] },
  // E2E-F1: an offer that lost to an award later cancelled before signing comes back only by the buyer's choice
  // (awardRecovery.restoreOffers / reopen): to the comparison, or as expired when its validity lapsed meanwhile
  rejected: { to: ["submitted", "revised", "shortlisted", "expired"], by: ["buyer"] },
  // an expired offer comes back only when its provider extends it at the buyer's request (quote.extendValidity)
  expired: { to: ["submitted", "revised", "shortlisted"], by: ["provider"] },
};

export const PROJECT_SM: SM<ProjectStatus> = {
  // staff can cancel an award before work starts (award.cancel); "scheduled" follows the second signature (system)
  awaiting_confirmation: { to: ["scheduled", "cancelled"], by: ["provider", "buyer", "admin", "system"] },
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
  // MWV-B2 (owner decision): no dispute before both signatures. The buyer (or staff) cancels the award while nobody
  // signed, or after the signing deadline when only one side signed (award.cancel); MWV-N8: at the deadline the
  // signing sweep (system) ends an award not signed by both
  issued: { to: ["signed_buyer", "signed_provider", "cancelled"], by: ["buyer", "provider", "admin", "system"] },
  signed_buyer: { to: ["active", "cancelled"], by: ["buyer", "provider", "admin", "system"] },
  signed_provider: { to: ["active", "cancelled"], by: ["buyer", "provider", "admin", "system"] },
  active: { to: ["completed", "disputed"], by: ["buyer", "provider", "admin"] },
  completed: { to: ["disputed"], by: ["buyer", "provider"] },
  disputed: { to: ["active", "completed", "cancelled"], by: ["admin"] },
  cancelled: { to: [], by: [] },
};

export type InvoiceStatus = "draft" | "issued" | "pending" | "partially_paid" | "paid" | "overdue" | "failed" | "refunded" | "cancelled";
/** An invoice's payment state is derived from confirmed payments, refunds and credits (credits.settledStatus). */
export const INVOICE_SM: SM<InvoiceStatus> = {
  // "system": the due-date worker marks an open invoice overdue (MWV-N3)
  draft: { to: ["issued", "cancelled"], by: ["provider"] },
  issued: { to: ["partially_paid", "paid", "overdue", "refunded", "cancelled"], by: ["buyer", "provider", "system"] },
  pending: { to: ["issued", "partially_paid", "paid", "overdue", "refunded", "cancelled"], by: ["buyer", "provider", "system"] },
  partially_paid: { to: ["issued", "paid", "overdue", "refunded"], by: ["buyer", "provider", "system"] },
  overdue: { to: ["issued", "partially_paid", "paid", "refunded"], by: ["buyer", "provider"] },
  // a paid invoice owes nothing, so it is never overdue; a payment undone or a credit re-derives issued/partly paid (MWV-B4)
  paid: { to: ["issued", "partially_paid", "refunded"], by: ["buyer", "provider"] },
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
// a party moves its dispute along (e.g. under review); only staff decide it or close it (MWV-B4)
const STAFF_DECIDE: Partial<Record<DisputeStatus, Actor[]>> = Object.fromEntries(DISPUTE_OUTCOMES.map((o) => [o, ["admin"]]));
export const DISPUTE_SM: SM<DisputeStatus> = {
  open: { to: ["under_review", "awaiting_response", "escalated", ...DISPUTE_OUTCOMES], by: ["buyer", "provider", "admin"], only: STAFF_DECIDE },
  under_review: { to: ["awaiting_response", "escalated", ...DISPUTE_OUTCOMES], by: ["buyer", "provider", "admin"], only: STAFF_DECIDE },
  awaiting_response: { to: ["under_review", "escalated", ...DISPUTE_OUTCOMES], by: ["buyer", "provider", "admin"], only: STAFF_DECIDE },
  escalated: { to: ["under_review", ...DISPUTE_OUTCOMES], by: ["buyer", "provider", "admin"], only: STAFF_DECIDE },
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

/*
 * R5: the remaining documents of the transaction cycle. As in R2 the lists describe what the services already do;
 * moves caused by another document (a delivery accepted, a contract cancelled, a dispute opened) go as "system".
 */
export type MilestoneStatus = "pending" | "in_progress" | "completed" | "accepted" | "rejected";
export const MILESTONE_SM: SM<MilestoneStatus> = {
  // work starts on the project (system), or the provider marks a milestone done straight away
  pending: { to: ["in_progress", "completed"], by: ["provider"] },
  in_progress: { to: ["completed"], by: ["provider"] },
  // the buyer accepts it, or sends it back with a comment
  completed: { to: ["accepted", "in_progress"], by: ["buyer"] },
  // an accepted milestone or delivery is undone only by staff (a dispute), never by the buyer alone (MWV-B4)
  accepted: { to: ["rejected"], by: ["admin"] },
  rejected: { to: [], by: [] },
};

export type DeliveryReceiptStatus = "draft" | "submitted" | "accepted" | "rejected";
export const DELIVERY_RECEIPT_SM: SM<DeliveryReceiptStatus> = {
  draft: { to: ["submitted"], by: ["provider"] },
  submitted: { to: ["accepted", "rejected"], by: ["buyer"] },
  // an accepted milestone or delivery is undone only by staff (a dispute), never by the buyer alone (MWV-B4)
  accepted: { to: ["rejected"], by: ["admin"] },
  rejected: { to: [], by: [] },
};

export type RefundStatus = "pending" | "processed" | "rejected";
export const REFUND_SM: SM<RefundStatus> = {
  // the provider asks for it; the buyer confirms the money came back, or says it did not
  pending: { to: ["processed", "rejected"], by: ["buyer"] },
  processed: { to: [], by: [] },
  rejected: { to: [], by: [] },
};

export type SupplierReturnStatus = "requested" | "approved" | "rejected" | "received" | "closed";
export const SUPPLIER_RETURN_SM: SM<SupplierReturnStatus> = {
  // the merchant (provider side) decides, receives the goods and closes the return
  requested: { to: ["approved", "rejected"], by: ["provider"] },
  approved: { to: ["received"], by: ["provider"] },
  received: { to: ["closed"], by: ["provider"] },
  rejected: { to: [], by: [] },
  closed: { to: [], by: [] },
};

export type MaintenancePlanStatus = "proposed" | "active" | "declined" | "ended" | "cancelled";
export const MAINTENANCE_PLAN_SM: SM<MaintenancePlanStatus> = {
  proposed: { to: ["active", "declined"], by: ["buyer"] },
  // the worker ends a plan at its end date
  active: { to: ["ended", "cancelled"], by: ["system"] },
  declined: { to: [], by: [] },
  ended: { to: [], by: [] },
  cancelled: { to: [], by: [] },
};

export type MaintenanceVisitStatus = "scheduled" | "done" | "confirmed" | "missed" | "cancelled";
export const MAINTENANCE_VISIT_SM: SM<MaintenanceVisitStatus> = {
  // the provider reports a visit (also a missed one); the worker marks overdue visits missed and cancels them at plan end
  scheduled: { to: ["done", "missed", "cancelled"], by: ["provider"] },
  missed: { to: ["done"], by: ["provider"] },
  // the buyer confirms it, or sends it back (scheduled again)
  done: { to: ["confirmed", "scheduled"], by: ["buyer"] },
  confirmed: { to: [], by: [] },
  cancelled: { to: [], by: [] },
};

export type PaymentStageStatus = "active" | "cancelled";
export const PAYMENT_STAGE_SM: SM<PaymentStageStatus> = {
  // stages end with their contract (award cancelled)
  active: { to: ["cancelled"], by: ["system"] },
  cancelled: { to: [], by: [] },
};

/** An auction offer: a provider whose withdrawal was approved may bid again while the auction runs, on the same offer. */
export const AUCTION_QUOTE_SM: SM<QuoteStatus> = { ...QUOTE_SM, withdrawn: { to: ["revised"], by: ["provider"] } };

export type BidStatus = "active" | "withdrawn" | "invalid";
/** A bid stops counting when the same provider bids again (invalid) or staff approve its withdrawal (withdrawn). */
export const BID_SM: SM<BidStatus> = {
  active: { to: ["invalid", "withdrawn"], by: ["provider", "admin"] },
  withdrawn: { to: [], by: [] },
  invalid: { to: [], by: [] },
};

export type AuctionWithdrawalStatus = "requested" | "approved" | "rejected";
/** A provider's request to withdraw a bid: decided once, by staff. */
export const AUCTION_WITHDRAWAL_SM: SM<AuctionWithdrawalStatus> = {
  requested: { to: ["approved", "rejected"], by: ["admin"] },
  approved: { to: [], by: [] },
  rejected: { to: [], by: [] },
};

export type ApprovalRequestStatus = "pending" | "approved" | "rejected" | "cancelled";
/** A company's internal approval: decided once by its approvers (the buyer side), steps move inside "pending". */
export const APPROVAL_REQUEST_SM: SM<ApprovalRequestStatus> = {
  pending: { to: ["approved", "rejected", "cancelled"], by: ["buyer"] },
  approved: { to: [], by: [] },
  rejected: { to: [], by: [] },
  cancelled: { to: [], by: [] },
};

/** Offers still in the competition: they are closed (rejected) when the request is fully awarded or cancelled. */
export const OPEN_QUOTE_STATES = ["submitted", "revised", "shortlisted"] as const satisfies readonly QuoteStatus[];

export class TransitionError extends Error {
  code = "INVALID_TRANSITION" as const;
}

/** MWV: set only in test runs (server/_core/testObserver.ts) to count which moves the tests exercised. */
export const smObserver: { fn: null | ((sm: SM<string>, from: string, to: string, by: Actor, ok: boolean) => void) } = { fn: null };

export function canTransition<S extends string>(sm: SM<S>, from: S, to: S, by: Actor): boolean {
  const rule = sm[from];
  const ok = !!rule && rule.to.includes(to) && (actorsFor(sm, from, to).includes(by) || by === "system");
  if (smObserver.fn) smObserver.fn(sm as SM<string>, from, to, by, ok);
  return ok;
}

export function assertTransition<S extends string>(sm: SM<S>, from: S, to: S, by: Actor): void {
  if (!canTransition(sm, from, to, by)) {
    throw new TransitionError(`Cannot move from "${from}" to "${to}" as ${by}`);
  }
}

/** Statuses in which a request can still receive quotations. */
export const OPEN_REQUEST_STATUSES: RequestStatus[] = ["published"];
