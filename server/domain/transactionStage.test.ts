import { describe, expect, it } from "vitest";
import {
  closingOf, competitionPhase, competitionSteps, financialClosing, methodOf, motherStage, partStage, requestStage, STEP_VARIANTS, variantOf,
  type FinanceFacts, type PartFacts, type PartState, type TenderFacts,
} from "./transactionStage";

const settled: FinanceFacts = { current: "1050.00", owed: "0.00", upcoming: "0.00", remaining: "0.00", awaitingConfirmation: "0.00", creditOwed: "0.00" };
const unpaid: FinanceFacts = { current: "1050.00", owed: "1050.00", upcoming: "0.00", remaining: "1050.00", awaitingConfirmation: "0.00", creditOwed: "0.00" };
const part = (over: Partial<PartFacts> = {}): PartFacts => ({
  projectStatus: "completed", contractStatus: "completed", variant: "service", receipts: [], finance: settled,
  openChangeOrders: 0, pendingRefunds: 0, openReturns: 0, openDisputes: 0, openWarrantyClaims: 0,
  warranty: { months: null, active: false }, maintenancePlan: null, materials: null, ...over,
});
const tender = (over: Partial<TenderFacts> = {}): TenderFacts => ({ participation: "open", twoEnvelope: false, committeeEnabled: false, prequalDeadline: null, technicalClosedAt: null, cancelledAt: null, ...over });
const stageOf = (over: Partial<PartFacts>) => partStage(part(over)).stage;
const p = (stage: PartState["stage"], flags: Partial<PartState["flags"]> = {}) => ({ stage, flags: { disputeOpen: false, changeOrderPending: false, returnOpen: false, refundPending: false, awaitingConfirmation: false, creditOwed: false, partialDeliveryWaiting: false, warrantyClaimOpen: false, ...flags } });

describe("WF-1 request and competition stages", () => {
  it("maps request statuses before award, and leaves awarded ones to their parts (no project state read off the request)", () => {
    expect(requestStage("draft")).toBe("draft");
    expect(requestStage("pending_approval")).toBe("approval");
    expect(requestStage("published")).toBe("competition");
    expect(requestStage("closed")).toBe("evaluation");
    expect(requestStage("partially_awarded")).toBe("evaluation");
    expect(requestStage("no_award")).toBe("no_award");
    expect(requestStage("expired")).toBe("no_award");
    expect(requestStage("cancelled")).toBe("cancelled");
    for (const st of ["awarded", "in_progress", "completed", "disputed"] as const) expect(requestStage(st)).toBeNull();
  });

  it("names the method and the variant from the stored fields", () => {
    expect(methodOf("rfq", false)).toBe("rfq");
    expect(methodOf("auction", false)).toBe("auction");
    expect(methodOf("sealed", false)).toBe("sealed");
    expect(methodOf("sealed", true)).toBe("tender");
    expect(variantOf("supply")).toBe("supply");
    expect(variantOf("rental")).toBe("rental");
    expect(variantOf("recurring")).toBe("recurring");
    for (const t of ["service", "multiphase", "tender", "rfq", "rfp", "rfi", null]) expect(variantOf(t)).toBe("service");
  });

  it("gives a tender only the steps its settings ask for", () => {
    expect(competitionSteps({ method: "tender", tender: tender() })).toEqual(["bidding"]);
    expect(competitionSteps({ method: "tender", tender: tender({ participation: "prequal" }) })).toEqual(["prequal", "bidding"]);
    expect(competitionSteps({ method: "tender", tender: tender({ participation: "invite", twoEnvelope: true, committeeEnabled: true }) })).toEqual(["invited", "bidding", "technical", "financial", "committee"]);
    expect(competitionSteps({ method: "rfq" })).toEqual(["receiving"]);
    expect(competitionSteps({ method: "sealed" })).toEqual(["sealed_receiving", "sealed_opened"]);
    expect(competitionSteps({ method: "auction" })).toEqual(["auction_scheduled", "auction_live", "auction_ended"]);
  });

  it("reads the current competition step; an ended auction is not an award", () => {
    const now = new Date("2026-12-27T10:00:00Z");
    const later = new Date("2026-12-30T10:00:00Z");
    expect(competitionPhase({ method: "tender", requestStatus: "published", tender: tender({ participation: "prequal", prequalDeadline: later }) }, now)).toBe("prequal");
    expect(competitionPhase({ method: "tender", requestStatus: "published", tender: tender({ participation: "prequal", prequalDeadline: now }) }, later)).toBe("bidding");
    expect(competitionPhase({ method: "tender", requestStatus: "closed", tender: tender({ twoEnvelope: true }) })).toBe("technical");
    expect(competitionPhase({ method: "tender", requestStatus: "closed", tender: tender({ twoEnvelope: true, technicalClosedAt: now }) })).toBe("financial");
    expect(competitionPhase({ method: "tender", requestStatus: "closed", tender: tender({ committeeEnabled: true }) })).toBe("committee");
    expect(competitionPhase({ method: "auction", requestStatus: "published", auction: { status: "scheduled" } })).toBe("auction_scheduled");
    expect(competitionPhase({ method: "auction", requestStatus: "published", auction: { status: "running" } })).toBe("auction_live");
    expect(competitionPhase({ method: "auction", requestStatus: "closed", auction: { status: "closed" } })).toBe("auction_ended");
    expect(competitionPhase({ method: "sealed", requestStatus: "published" })).toBe("sealed_receiving");
    expect(competitionPhase({ method: "sealed", requestStatus: "closed" })).toBe("sealed_opened");
    expect(competitionPhase({ method: "rfq", requestStatus: "published" })).toBe("receiving");
    expect(competitionPhase({ method: "rfq", requestStatus: "awarded" })).toBeNull();
    expect(competitionPhase({ method: "rfq", requestStatus: "draft" })).toBeNull();
  });
});

describe("WF-1 part stages follow the stored project and contract states", () => {
  it("contract → preparation → execution → delivery → settlement → closed", () => {
    expect(stageOf({ projectStatus: "awaiting_confirmation", contractStatus: "issued", finance: unpaid })).toBe("contract");
    expect(stageOf({ projectStatus: "scheduled", contractStatus: "signed_buyer", finance: unpaid })).toBe("contract");
    expect(stageOf({ projectStatus: "scheduled", contractStatus: "active", finance: unpaid })).toBe("preparation");
    expect(stageOf({ projectStatus: "in_progress", contractStatus: "active", finance: unpaid })).toBe("execution");
    expect(stageOf({ projectStatus: "awaiting_acceptance", contractStatus: "active", finance: unpaid })).toBe("delivery");
    expect(stageOf({ projectStatus: "completed", finance: unpaid })).toBe("settlement");
    expect(stageOf({})).toBe("closed");
  });

  it("side tracks: cancelled, and held only when the stored project state is disputed", () => {
    expect(stageOf({ projectStatus: "cancelled" })).toBe("cancelled");
    expect(stageOf({ projectStatus: "scheduled", contractStatus: "cancelled" })).toBe("cancelled");
    expect(stageOf({ projectStatus: "disputed", contractStatus: "disputed" })).toBe("held");
    // a dispute on a completed project that did not move it is a flag, not a hold
    const s = partStage(part({ openDisputes: 1 }));
    expect(s.stage).toBe("settlement");
    expect(s.flags.disputeOpen).toBe(true);
    expect(s.reasons).toContain("dispute_open");
  });

  it("aftercare after the final close does not reopen the project; without a warranty it is closed", () => {
    expect(stageOf({ warranty: { months: 12, active: true } })).toBe("aftercare");
    expect(stageOf({ warranty: { months: 12, active: false } })).toBe("closed");
    expect(stageOf({ maintenancePlan: "active" })).toBe("aftercare");
    expect(stageOf({ maintenancePlan: "ended" })).toBe("closed");
    expect(stageOf({ openWarrantyClaims: 1, warranty: { months: 12, active: false } })).toBe("aftercare");
    expect(partStage(part({ warranty: { months: 12, active: true } })).steps).toEqual(["contract", "preparation", "execution", "delivery", "settlement", "closed", "aftercare"]);
    expect(partStage(part()).steps).toEqual(["contract", "preparation", "execution", "delivery", "settlement", "closed"]);
  });

  it("labels the shared stages per type and invents no rental return, extension or installation step", () => {
    expect(partStage(part({ variant: "supply" })).labels).toEqual({ preparation: "prepare_shipment", execution: "dispatch" });
    expect(partStage(part({ variant: "recurring" })).labels).toEqual({ preparation: "plan_approval", execution: "visits" });
    expect(partStage(part({ variant: "rental" })).labels).toEqual({ execution: "rental_period" });
    const all = JSON.stringify(STEP_VARIANTS);
    for (const word of ["return", "extension", "install"]) expect(all).not.toContain(word);
    for (const v of ["service", "supply", "rental", "recurring"] as const) expect(partStage(part({ variant: v })).steps).not.toContain("installation" as never);
  });

  it("a partial delivery waiting for confirmation is a flag; execution continues", () => {
    const s = partStage(part({ projectStatus: "in_progress", contractStatus: "active", variant: "supply", finance: unpaid, receipts: [{ type: "partial_delivery", status: "submitted" }] }));
    expect(s.stage).toBe("execution");
    expect(s.flags.partialDeliveryWaiting).toBe(true);
  });
});

describe("WF-1 closing levels are kept apart and never assumed", () => {
  it("execution done ≠ acceptance done ≠ financial close ≠ final close", () => {
    expect(closingOf(part({ projectStatus: "in_progress", finance: unpaid })).closing).toEqual({ executionDone: "no", acceptanceDone: "no", financialClosed: "no", finalClosed: "no" });
    expect(closingOf(part({ projectStatus: "awaiting_acceptance", finance: unpaid })).closing).toEqual({ executionDone: "yes", acceptanceDone: "no", financialClosed: "no", finalClosed: "no" });
    expect(closingOf(part({ finance: unpaid })).closing).toEqual({ executionDone: "yes", acceptanceDone: "yes", financialClosed: "no", finalClosed: "no" });
    expect(closingOf(part()).closing).toEqual({ executionDone: "yes", acceptanceDone: "yes", financialClosed: "yes", finalClosed: "yes" });
    // paid in advance, work still running: money closed, the transaction is not
    expect(closingOf(part({ projectStatus: "in_progress" })).closing).toEqual({ executionDone: "no", acceptanceDone: "no", financialClosed: "yes", finalClosed: "no" });
  });

  it("missing figures or a zero value are 'unknown', never closed", () => {
    expect(financialClosing({ finance: null, openChangeOrders: 0, pendingRefunds: 0 })).toEqual({ value: "unknown", reasons: ["finance_unavailable"] });
    expect(financialClosing({ finance: { ...settled, current: "0.00" }, openChangeOrders: 0, pendingRefunds: 0 }).value).toBe("unknown");
    const s = partStage(part({ finance: null }));
    expect(s.closing.finalClosed).toBe("unknown");
    expect(s.stage).toBe("settlement");
  });

  it("an unconfirmed payment, a pending change order, a pending refund or a credit owed blocks the close", () => {
    const blocked = (over: Partial<PartFacts>) => financialClosing({ ...part(over) });
    expect(blocked({ finance: { ...settled, awaitingConfirmation: "200.00" } })).toEqual({ value: "no", reasons: ["awaiting_confirmation"] });
    expect(blocked({ openChangeOrders: 1 })).toEqual({ value: "no", reasons: ["change_order_pending"] });
    expect(blocked({ pendingRefunds: 1 })).toEqual({ value: "no", reasons: ["refund_pending"] });
    expect(blocked({ finance: { ...settled, creditOwed: "50.00" } })).toEqual({ value: "no", reasons: ["credit_owed"] });
    // an approved change order raised the value: it is the current value that must be paid, not the original
    expect(blocked({ finance: { ...settled, current: "1300.00", upcoming: "250.00", remaining: "250.00" } }).reasons).toEqual(["not_yet_claimed", "amount_remaining"]);
    // amounts below one fil are rounding, not money
    expect(blocked({ finance: { ...settled, remaining: "0.001" } }).value).toBe("yes");
  });

  it("an open return or a delivery waiting for a decision blocks the final close, not the money", () => {
    const r = closingOf(part({ openReturns: 1 }));
    expect(r.closing).toMatchObject({ financialClosed: "yes", finalClosed: "no" });
    expect(r.reasons).toContain("return_open");
    const w = closingOf(part({ receipts: [{ type: "partial_delivery", status: "submitted" }] }));
    expect(w.closing).toMatchObject({ acceptanceDone: "no", finalClosed: "no" });
    expect(w.reasons).toContain("delivery_waiting");
  });
});

describe("WF-1 the mother transaction and mixed states", () => {
  it("before award the request decides; one part decides alone", () => {
    expect(motherStage({ requestStatus: "published", viewer: "buyer", parts: [], unawardedItems: 0 })).toMatchObject({ stage: "competition", bucket: "active" });
    expect(motherStage({ requestStatus: "no_award", viewer: "buyer", parts: [], unawardedItems: 0 })).toMatchObject({ stage: "no_award", bucket: "done" });
    expect(motherStage({ requestStatus: "awarded", viewer: "buyer", parts: [p("execution")], unawardedItems: 0 })).toMatchObject({ stage: "execution", bucket: "active", summary: { execution: 1 } });
    // the request says "completed" (it mirrors projects) but the money is open: the part decides, not the request
    expect(motherStage({ requestStatus: "completed", viewer: "buyer", parts: [p("settlement")], unawardedItems: 0 })).toMatchObject({ stage: "settlement", bucket: "active" });
  });

  it("parts in different stages make 'multi' with a count per stage, never one misleading stage", () => {
    const m = motherStage({ requestStatus: "awarded", viewer: "buyer", parts: [p("execution"), p("execution"), p("contract"), p("closed")], unawardedItems: 0 });
    expect(m).toMatchObject({ stage: "multi", bucket: "active", summary: { execution: 2, contract: 1, closed: 1 } });
  });

  it("partial award: the remaining lines stay in evaluation for the buyer only", () => {
    const b = motherStage({ requestStatus: "partially_awarded", viewer: "buyer", parts: [p("contract")], unawardedItems: 3 });
    expect(b).toMatchObject({ stage: "multi", remaining: "evaluation", bucket: "active" });
    const prov = motherStage({ requestStatus: "partially_awarded", viewer: "provider", parts: [p("contract")], unawardedItems: 3 });
    expect(prov).toMatchObject({ stage: "contract", remaining: null });
    // all lines awarded at the same stage
    expect(motherStage({ requestStatus: "partially_awarded", viewer: "buyer", parts: [p("contract")], unawardedItems: 0 }).stage).toBe("contract");
  });

  it("a cancelled part is counted but does not decide; all cancelled is cancelled", () => {
    expect(motherStage({ requestStatus: "awarded", viewer: "buyer", parts: [p("cancelled"), p("execution")], unawardedItems: 0 })).toMatchObject({ stage: "execution", bucket: "active", summary: { cancelled: 1, execution: 1 } });
    expect(motherStage({ requestStatus: "awarded", viewer: "buyer", parts: [p("cancelled")], unawardedItems: 0 })).toMatchObject({ stage: "cancelled", bucket: "done" });
  });

  it("held only when every live part is held; a dispute on one part is a flag on the mother", () => {
    expect(motherStage({ requestStatus: "disputed", viewer: "buyer", parts: [p("held", { disputeOpen: true })], unawardedItems: 0 })).toMatchObject({ stage: "held", bucket: "held" });
    const mix = motherStage({ requestStatus: "disputed", viewer: "buyer", parts: [p("held", { disputeOpen: true }), p("execution")], unawardedItems: 0 });
    expect(mix).toMatchObject({ stage: "multi", bucket: "active", flags: { disputeOnPart: 1 } });
  });

  it("done when every live part is closed or in aftercare", () => {
    expect(motherStage({ requestStatus: "completed", viewer: "buyer", parts: [p("closed"), p("aftercare")], unawardedItems: 0 })).toMatchObject({ stage: "multi", bucket: "done" });
    expect(motherStage({ requestStatus: "completed", viewer: "buyer", parts: [p("aftercare")], unawardedItems: 0 })).toMatchObject({ stage: "aftercare", bucket: "done" });
  });

  it("a provider whose offer lost sees 'not awarded'; a member before award sees the request's stage", () => {
    expect(motherStage({ requestStatus: "awarded", viewer: "provider", parts: [], unawardedItems: 0, hasOffer: true })).toMatchObject({ stage: "not_awarded", bucket: "done" });
    expect(motherStage({ requestStatus: "published", viewer: "member", parts: [], unawardedItems: 0 })).toMatchObject({ stage: "competition", bucket: "active" });
  });

  it("the mother's flags count the parts carrying them", () => {
    const m = motherStage({ requestStatus: "awarded", viewer: "buyer", parts: [p("settlement", { awaitingConfirmation: true, creditOwed: true }), p("execution", { changeOrderPending: true, returnOpen: true })], unawardedItems: 0 });
    expect(m.flags).toEqual({ disputeOnPart: 0, changeOrderPending: 1, returnOpen: 1, awaitingConfirmation: 1, creditOwed: 1 });
  });
});
