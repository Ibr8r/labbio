/**
 * WF-1: where a transaction stands — the one central answer the lists, «معاملاتي», the stage bar, the counters, the
 * search filters and stage notifications are to read (docs/roadmap/business-workflow-architecture-ar.md §18–19).
 *
 * Pure functions over facts already loaded from the existing tables and services (state machines, projectStage,
 * summarizeFinance, warranty, maintenance, availableActions, pending). Nothing here is stored, nothing is written,
 * no state is moved: a transaction is re-classified for display only, and the stored statuses stay the source of truth.
 *
 * A transaction is the original request (the "mother"); each award with its contract and project is one "part".
 * Parts move on their own; a mother whose visible parts sit in different stages is "multi", never one misleading stage.
 *
 * Only stages the platform really has are produced. Rental return/extension (WF-N3) and a separate installation step
 * (WF-N4) do not exist yet: they are not shown. A future stage is added as a variant label in STEP_VARIANTS (and its
 * facts in PartFacts) once the platform records it — never inferred from a date or a guess.
 */
import type { ContractStatus, ProjectStatus, RequestStatus } from "./statemachine";

/* ------------------------------------------------------------------ vocabulary */

/** The main stages, in order (§18.3). */
export const TX_STAGES = ["draft", "approval", "competition", "evaluation", "contract", "preparation", "execution", "delivery", "settlement", "closed", "aftercare"] as const;
/** Side tracks: held (the stored project state is disputed), cancelled, ended without award, not awarded to me. */
export const TX_SIDE_STAGES = ["held", "cancelled", "no_award", "not_awarded"] as const;
export type TxStage = (typeof TX_STAGES)[number] | (typeof TX_SIDE_STAGES)[number];
export type MotherStage = TxStage | "multi";

/** "unknown" = the data cannot prove it; it never counts as done. */
export type Tri = "yes" | "no" | "unknown";

export type Method = "rfq" | "sealed" | "auction" | "tender";
export type Variant = "service" | "supply" | "rental" | "recurring";
export type Viewer = "buyer" | "provider" | "member";
export type Bucket = "active" | "held" | "done";

/**
 * Type-specific names of a shared stage (the stage itself is the same; only its label differs). Rental return,
 * rental extension and installation are not recorded by the platform, so they have no entry (WF-N3, WF-N4).
 */
export const STEP_VARIANTS: Record<Variant, Partial<Record<TxStage, string>>> = {
  service: {},
  supply: { preparation: "prepare_shipment", execution: "dispatch" },
  rental: { execution: "rental_period" },
  recurring: { preparation: "plan_approval", execution: "visits" },
};

/** requestType → variant. Anything that is not supply, rental or recurring follows the service cycle. */
export function variantOf(requestType: string | null | undefined): Variant {
  if (requestType === "supply") return "supply";
  if (requestType === "rental") return "rental";
  if (requestType === "recurring") return "recurring";
  return "service";
}

/* ------------------------------------------------------------------ competition */

export type TenderFacts = {
  participation: "prequal" | "open" | "invite";
  twoEnvelope: boolean;
  committeeEnabled: boolean;
  prequalDeadline: Date | null;
  technicalClosedAt: Date | null;
  cancelledAt: Date | null;
};
export type CompetitionFacts = {
  method: Method;
  requestStatus: RequestStatus;
  auction?: { status: "scheduled" | "running" | "closed" | "cancelled" } | null;
  tender?: TenderFacts | null;
};

/** The method: a tender row makes it a tender; otherwise the request's competition mode. */
export function methodOf(competitionMode: string | null | undefined, hasTender: boolean): Method {
  if (hasTender) return "tender";
  return competitionMode === "auction" ? "auction" : competitionMode === "sealed" ? "sealed" : "rfq";
}

/**
 * The competition steps that apply, from the settings only: a tender gets prequalification only when it asks for it,
 * a technical step only with two envelopes and a committee only when enabled; an auction ends without an award.
 */
export function competitionSteps(f: Pick<CompetitionFacts, "method" | "tender">): string[] {
  if (f.method === "auction") return ["auction_scheduled", "auction_live", "auction_ended"];
  if (f.method === "sealed") return ["sealed_receiving", "sealed_opened"];
  if (f.method === "tender" && f.tender) {
    const t = f.tender;
    return [
      ...(t.participation === "prequal" ? ["prequal"] : t.participation === "invite" ? ["invited"] : []),
      "bidding",
      ...(t.twoEnvelope ? ["technical", "financial"] : []),
      ...(t.committeeEnabled ? ["committee"] : []),
    ];
  }
  return ["receiving"];
}

/** The competition step the request is in now, or null once the competition is over (or before it starts). */
export function competitionPhase(f: CompetitionFacts, now = new Date()): string | null {
  const st = f.requestStatus;
  if (!["published", "closed", "partially_awarded"].includes(st)) return null;
  if (f.method === "auction") {
    const a = f.auction?.status;
    if (a === "scheduled") return "auction_scheduled";
    if (a === "running") return "auction_live";
    return "auction_ended"; // closed: the buyer decides, there is no automatic award
  }
  if (f.method === "sealed") return st === "published" ? "sealed_receiving" : "sealed_opened";
  if (f.method === "tender" && f.tender) {
    const t = f.tender;
    if (st === "published") {
      if (t.participation === "prequal" && t.prequalDeadline && t.prequalDeadline.getTime() > now.getTime()) return "prequal";
      return "bidding";
    }
    if (t.twoEnvelope && !t.technicalClosedAt) return "technical";
    if (t.twoEnvelope) return "financial";
    return t.committeeEnabled ? "committee" : "bidding";
  }
  return st === "published" ? "receiving" : null;
}

/** The pre-award stage of the request, or null when the request has been awarded and its parts decide. */
export function requestStage(st: RequestStatus): TxStage | null {
  switch (st) {
    case "draft": return "draft";
    case "pending_approval": return "approval";
    case "published": return "competition";
    case "closed": case "partially_awarded": return "evaluation";
    case "no_award": case "expired": return "no_award";
    case "cancelled": return "cancelled";
    default: return null; // awarded, in_progress, completed, disputed: the request mirrors its projects, the parts decide
  }
}

/* ------------------------------------------------------------------ parts */

/** The figures of summarizeFinance a closing decision needs (projectFinance's summary has them all). */
export type FinanceFacts = {
  current: string;               // contract value + approved change orders
  owed: string;                  // claimed and not paid (due + overdue)
  upcoming: string;              // not yet claimed
  remaining: string;             // current − credits − paid (paid already net of processed refunds)
  awaitingConfirmation: string;  // reported payments the other side has not confirmed
  creditOwed: string;            // credit notes larger than what is left to pay: money owed back to the buyer
};

export type PartFacts = {
  projectStatus: ProjectStatus;
  contractStatus: ContractStatus | null;
  variant: Variant;
  /** Delivery documents of the project. */
  receipts: Array<{ type: "service_receipt" | "delivery_note" | "partial_delivery"; status: "draft" | "submitted" | "accepted" | "rejected" }>;
  /** null when the finance could not be loaded: the money can then never be proven settled. */
  finance: FinanceFacts | null;
  openChangeOrders: number;
  pendingRefunds: number;
  openReturns: number;
  openDisputes: number;
  openWarrantyClaims: number;
  warranty: { months: number | null; active: boolean };
  maintenancePlan: "proposed" | "active" | "declined" | "ended" | "cancelled" | null;
  /** Provider side only (projectStage.materialsOf); null for the client. */
  materials: "requesting" | "ordered" | "received" | null;
};

export type Closing = { executionDone: Tri; acceptanceDone: Tri; financialClosed: Tri; finalClosed: Tri };
export type ClosingReason =
  | "finance_unavailable" | "no_contract_value" | "amount_remaining" | "invoice_open" | "not_yet_claimed"
  | "awaiting_confirmation" | "credit_owed" | "change_order_pending" | "refund_pending"
  | "not_accepted" | "delivery_waiting" | "return_open" | "dispute_open";

export type PartFlags = {
  disputeOpen: boolean; changeOrderPending: boolean; returnOpen: boolean; refundPending: boolean;
  awaitingConfirmation: boolean; creditOwed: boolean; partialDeliveryWaiting: boolean; warrantyClaimOpen: boolean;
};

export type PartState = { stage: TxStage; steps: TxStage[]; labels: Partial<Record<TxStage, string>>; closing: Closing; reasons: ClosingReason[]; flags: PartFlags };

const gt0 = (v: string | null | undefined) => Number(v ?? 0) > 0.004; // money is 2dp strings; anything below a fil is zero
const SIGNED: Array<ContractStatus | null> = ["active", "completed", "disputed"];

/** Whether the money of a part is proven settled — "unknown" whenever the data cannot prove it. */
export function financialClosing(f: Pick<PartFacts, "finance" | "openChangeOrders" | "pendingRefunds">): { value: Tri; reasons: ClosingReason[] } {
  if (!f.finance) return { value: "unknown", reasons: ["finance_unavailable"] };
  const x = f.finance;
  if (!gt0(x.current)) return { value: "unknown", reasons: ["no_contract_value"] };
  const reasons: ClosingReason[] = [];
  if (gt0(x.awaitingConfirmation)) reasons.push("awaiting_confirmation");
  if (gt0(x.creditOwed)) reasons.push("credit_owed");
  if (f.openChangeOrders > 0) reasons.push("change_order_pending");
  if (f.pendingRefunds > 0) reasons.push("refund_pending");
  if (gt0(x.owed)) reasons.push("invoice_open");
  if (gt0(x.upcoming)) reasons.push("not_yet_claimed");
  if (gt0(x.remaining)) reasons.push("amount_remaining");
  return { value: reasons.length ? "no" : "yes", reasons };
}

/** The four closing levels, kept apart (§18.2.3). */
export function closingOf(f: PartFacts): { closing: Closing; reasons: ClosingReason[] } {
  const st = f.projectStatus;
  const executionDone: Tri = st === "awaiting_acceptance" || st === "completed" ? "yes" : "no";
  const waitingReceipt = f.receipts.some((r) => r.status === "submitted");
  const acceptanceDone: Tri = st === "completed" && !waitingReceipt ? "yes" : "no";
  const fin = financialClosing(f);
  const reasons: ClosingReason[] = [...fin.reasons];
  if (st !== "completed") reasons.push("not_accepted");
  if (waitingReceipt) reasons.push("delivery_waiting");
  if (f.openReturns > 0) reasons.push("return_open");
  if (f.openDisputes > 0) reasons.push("dispute_open");
  const blockers = acceptanceDone !== "yes" || f.openReturns > 0 || f.openDisputes > 0;
  const finalClosed: Tri = blockers ? "no" : fin.value;
  return { closing: { executionDone, acceptanceDone, financialClosed: fin.value, finalClosed }, reasons: [...new Set(reasons)] };
}

/** One part's stage. The stored project status decides; the closing levels split the completed ones. */
export function partStage(f: PartFacts): PartState {
  const { closing, reasons } = closingOf(f);
  const st = f.projectStatus;
  let stage: TxStage;
  if (st === "cancelled" || f.contractStatus === "cancelled") stage = "cancelled";
  // today a dispute moves the project to "disputed" (WF-N2): that stored state is what is shown, nothing is inferred
  else if (st === "disputed") stage = "held";
  else if (st === "awaiting_confirmation" || st === "scheduled") stage = SIGNED.includes(f.contractStatus) ? "preparation" : "contract";
  else if (st === "in_progress") stage = "execution";
  else if (st === "awaiting_acceptance") stage = "delivery";
  else if (closing.finalClosed === "yes") {
    const after = f.warranty.active || f.maintenancePlan === "active" || f.openWarrantyClaims > 0;
    stage = after ? "aftercare" : "closed";
  } else stage = "settlement"; // completed, but the money or an open document is not proven closed

  const after = Boolean(f.warranty.months) || f.maintenancePlan !== null;
  const steps: TxStage[] = ["contract", "preparation", "execution", "delivery", "settlement", "closed", ...(after ? (["aftercare"] as TxStage[]) : [])];
  const flags: PartFlags = {
    disputeOpen: f.openDisputes > 0,
    changeOrderPending: f.openChangeOrders > 0,
    returnOpen: f.openReturns > 0,
    refundPending: f.pendingRefunds > 0,
    awaitingConfirmation: gt0(f.finance?.awaitingConfirmation),
    creditOwed: gt0(f.finance?.creditOwed),
    partialDeliveryWaiting: f.receipts.some((r) => r.type === "partial_delivery" && r.status === "submitted"),
    warrantyClaimOpen: f.openWarrantyClaims > 0,
  };
  return { stage, steps, labels: STEP_VARIANTS[f.variant], closing, reasons, flags };
}

/* ------------------------------------------------------------------ the mother */

export type MotherFacts = {
  requestStatus: RequestStatus;
  viewer: Viewer;
  /** The parts this viewer may see, already filtered by access. */
  parts: Array<Pick<PartState, "stage" | "flags">>;
  /** Buyer only: request lines not yet fully awarded (request_items.awardedQuantity < quantity). */
  unawardedItems: number;
  /** Provider only: whether the provider has a live offer (or bid) on the request. */
  hasOffer?: boolean;
};

export type MotherState = {
  stage: MotherStage;
  summary: Partial<Record<TxStage, number>>;
  bucket: Bucket;
  /** Stages of the remaining (unawarded) lines, for the buyer's "+ n lines still in competition". */
  remaining: TxStage | null;
  flags: { disputeOnPart: number; changeOrderPending: number; returnOpen: number; awaitingConfirmation: number; creditOwed: number };
};

const DONE: TxStage[] = ["closed", "aftercare", "cancelled", "no_award", "not_awarded"];

/** The mother: one stage when all visible parts agree, "multi" with a count per stage when they do not. */
export function motherStage(f: MotherFacts): MotherState {
  const pre = requestStage(f.requestStatus);
  const live = f.parts.filter((p) => p.stage !== "cancelled");
  const summary: Partial<Record<TxStage, number>> = {};
  for (const p of f.parts) summary[p.stage] = (summary[p.stage] ?? 0) + 1;
  const flags = {
    disputeOnPart: f.parts.filter((p) => p.flags.disputeOpen).length,
    changeOrderPending: f.parts.filter((p) => p.flags.changeOrderPending).length,
    returnOpen: f.parts.filter((p) => p.flags.returnOpen).length,
    awaitingConfirmation: f.parts.filter((p) => p.flags.awaitingConfirmation).length,
    creditOwed: f.parts.filter((p) => p.flags.creditOwed).length,
  };

  // the lines still competed: only the buyer sees them, and only while the request is still open for them
  const remaining: TxStage | null = f.viewer === "buyer" && f.requestStatus === "partially_awarded" && f.unawardedItems > 0 ? "evaluation" : null;

  let stage: MotherStage;
  if (!f.parts.length) {
    if (pre) stage = pre;
    // awarded and this viewer holds no part: a provider whose offer lost; anyone else sees nothing to follow
    else stage = f.viewer === "provider" ? "not_awarded" : "cancelled";
  } else {
    const stages = new Set<TxStage>(live.map((p) => p.stage));
    if (remaining) stages.add(remaining);
    // every part cancelled: while the request is back with the buyer (an award undone before signing, E2E-F1) the buyer
    // sees the evaluation again; otherwise, or for the provider whose award was undone, the part is cancelled
    if (!stages.size) stage = pre && pre !== "cancelled" && f.viewer === "buyer" ? pre : "cancelled";
    else stage = stages.size === 1 ? [...stages][0] : "multi";
  }

  let bucket: Bucket;
  const liveStages = [...live.map((p) => p.stage), ...(remaining ? [remaining] : [])];
  if (stage !== "multi" && DONE.includes(stage)) bucket = "done";
  else if (liveStages.length && liveStages.every((s) => DONE.includes(s))) bucket = "done";
  else if (liveStages.length && liveStages.every((s) => s === "held")) bucket = "held";
  else bucket = "active";
  return { stage, summary, bucket, remaining, flags };
}
