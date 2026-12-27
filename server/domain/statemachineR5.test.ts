/** R5: the remaining transaction documents go through state machines; these lists are the services' real moves. */
import { describe, expect, it } from "vitest";
import { canTransition, DELIVERY_RECEIPT_SM, MAINTENANCE_VISIT_SM, MILESTONE_SM, PAYMENT_STAGE_SM, PROJECT_SM, REFUND_SM, SUPPLIER_RETURN_SM } from "./statemachine";

describe("R5 state machines", () => {
  it("milestones: the provider completes, the buyer accepts or sends back; accepted is final", () => {
    expect(canTransition(MILESTONE_SM, "pending", "completed", "provider")).toBe(true);
    expect(canTransition(MILESTONE_SM, "in_progress", "completed", "provider")).toBe(true);
    expect(canTransition(MILESTONE_SM, "completed", "accepted", "buyer")).toBe(true);
    expect(canTransition(MILESTONE_SM, "completed", "in_progress", "buyer")).toBe(true);
    expect(canTransition(MILESTONE_SM, "completed", "accepted", "provider")).toBe(false);
    expect(canTransition(MILESTONE_SM, "accepted", "in_progress", "buyer")).toBe(false);
    expect(canTransition(MILESTONE_SM, "pending", "accepted", "system")).toBe(false);
  });
  it("delivery receipts and refunds are decided once by the buyer", () => {
    expect(canTransition(DELIVERY_RECEIPT_SM, "submitted", "accepted", "buyer")).toBe(true);
    expect(canTransition(DELIVERY_RECEIPT_SM, "submitted", "accepted", "provider")).toBe(false);
    expect(canTransition(DELIVERY_RECEIPT_SM, "rejected", "accepted", "buyer")).toBe(false);
    expect(canTransition(REFUND_SM, "pending", "processed", "buyer")).toBe(true);
    expect(canTransition(REFUND_SM, "pending", "processed", "provider")).toBe(false);
    expect(canTransition(REFUND_SM, "processed", "rejected", "buyer")).toBe(false);
  });
  it("merchant returns go requested → approved → received → closed, never back", () => {
    expect(canTransition(SUPPLIER_RETURN_SM, "requested", "approved", "provider")).toBe(true);
    expect(canTransition(SUPPLIER_RETURN_SM, "approved", "received", "provider")).toBe(true);
    expect(canTransition(SUPPLIER_RETURN_SM, "received", "closed", "provider")).toBe(true);
    expect(canTransition(SUPPLIER_RETURN_SM, "requested", "received", "provider")).toBe(false);
    expect(canTransition(SUPPLIER_RETURN_SM, "requested", "approved", "buyer")).toBe(false);
    expect(canTransition(SUPPLIER_RETURN_SM, "closed", "requested", "provider")).toBe(false);
  });
  it("maintenance visits: reported by the provider (also when missed), confirmed or sent back by the buyer", () => {
    expect(canTransition(MAINTENANCE_VISIT_SM, "missed", "done", "provider")).toBe(true);
    expect(canTransition(MAINTENANCE_VISIT_SM, "done", "scheduled", "buyer")).toBe(true);
    expect(canTransition(MAINTENANCE_VISIT_SM, "done", "confirmed", "provider")).toBe(false);
    expect(canTransition(MAINTENANCE_VISIT_SM, "confirmed", "done", "provider")).toBe(false);
  });
  it("payment stages are cancelled only by the system; projects cancelled by staff before work starts", () => {
    expect(canTransition(PAYMENT_STAGE_SM, "active", "cancelled", "buyer")).toBe(false);
    expect(canTransition(PAYMENT_STAGE_SM, "active", "cancelled", "system")).toBe(true);
    expect(canTransition(PROJECT_SM, "awaiting_confirmation", "cancelled", "admin")).toBe(true);
    expect(canTransition(PROJECT_SM, "in_progress", "cancelled", "admin")).toBe(false);
    expect(canTransition(PROJECT_SM, "awaiting_acceptance", "completed", "provider")).toBe(false);
  });
});
