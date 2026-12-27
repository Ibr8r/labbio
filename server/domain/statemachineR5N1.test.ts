import { describe, expect, it } from "vitest";
import { APPROVAL_REQUEST_SM, AUCTION_QUOTE_SM, AUCTION_WITHDRAWAL_SM, BID_SM, QUOTE_SM, canTransition } from "./statemachine";

describe("R5-N1: the last status columns have their own state machines", () => {
  it("a bid stops counting once, and never comes back", () => {
    expect(canTransition(BID_SM, "active", "invalid", "provider")).toBe(true);
    expect(canTransition(BID_SM, "active", "withdrawn", "admin")).toBe(true);
    expect(canTransition(BID_SM, "active", "withdrawn", "buyer")).toBe(false);
    for (const to of ["active", "invalid", "withdrawn"] as const) {
      expect(canTransition(BID_SM, "withdrawn", to, "admin")).toBe(false);
      expect(canTransition(BID_SM, "invalid", to, "provider")).toBe(false);
    }
  });
  it("a withdrawal request is decided once, by staff", () => {
    expect(canTransition(AUCTION_WITHDRAWAL_SM, "requested", "approved", "admin")).toBe(true);
    expect(canTransition(AUCTION_WITHDRAWAL_SM, "requested", "rejected", "provider")).toBe(false);
    expect(canTransition(AUCTION_WITHDRAWAL_SM, "approved", "rejected", "admin")).toBe(false);
  });
  it("an internal approval is decided once by the company side", () => {
    expect(canTransition(APPROVAL_REQUEST_SM, "pending", "approved", "buyer")).toBe(true);
    expect(canTransition(APPROVAL_REQUEST_SM, "pending", "approved", "provider")).toBe(false);
    expect(canTransition(APPROVAL_REQUEST_SM, "rejected", "approved", "buyer")).toBe(false);
  });
  it("only an auction offer comes back after its withdrawal, and only by a new bid of its provider", () => {
    expect(canTransition(AUCTION_QUOTE_SM, "withdrawn", "revised", "provider")).toBe(true);
    expect(canTransition(AUCTION_QUOTE_SM, "withdrawn", "accepted", "provider")).toBe(false);
    expect(canTransition(AUCTION_QUOTE_SM, "withdrawn", "revised", "buyer")).toBe(false);
    expect(canTransition(QUOTE_SM, "withdrawn", "revised", "provider")).toBe(false);
  });
});
