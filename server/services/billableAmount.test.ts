import { describe, expect, it } from "vitest";
import { earnedValue, splitDisputed } from "./projectFinance";

const base = { contractTotal: "10000", approvedChanges: "0", projectStatus: "in_progress", milestones: [], stages: [] };

describe("E2E-M1: what a provider may bill", () => {
  it("no schedule, no accepted work: nothing is billable", () => {
    expect(earnedValue({ ...base, milestones: [{ amount: "4000", status: "completed" }, { amount: "6000", status: "in_progress" }] }).earned).toBe("0.00");
  });
  it("no schedule: only the accepted milestones' share of the contract", () => {
    const r = earnedValue({ ...base, milestones: [{ amount: "4000", status: "accepted" }, { amount: "6000", status: "completed" }] });
    expect(r).toEqual({ earned: "4000.00", basis: "accepted_work" });
  });
  it("an approved reduction lowers the billable base at once; an increase waits for acceptance", () => {
    const ms = [{ amount: "5000", status: "accepted" }, { amount: "5000", status: "accepted" }];
    expect(earnedValue({ ...base, approvedChanges: "-1000", approvedReductions: "-1000", milestones: ms }).earned).toBe("9000.00");
    expect(earnedValue({ ...base, approvedChanges: "800", approvedReductions: "0", milestones: ms }).earned).toBe("10000.00");
  });
  it("milestones without amounts count equally", () => {
    expect(earnedValue({ ...base, milestones: [{ amount: null, status: "accepted" }, { amount: null, status: "pending" }] }).earned).toBe("5000.00");
  });
  it("accepted delivery: the whole current value, approved change orders included", () => {
    expect(earnedValue({ ...base, approvedChanges: "1500", projectStatus: "completed" })).toEqual({ earned: "11500.00", basis: "acceptance" });
  });
  it("a rejected delivery (back to in_progress) earns nothing new", () => {
    expect(earnedValue({ ...base, projectStatus: "in_progress", milestones: [{ amount: "10000", status: "in_progress" }] }).earned).toBe("0.00");
  });
  it("agreed schedule: the stages whose moment came (advance on signing)", () => {
    const r = earnedValue({ ...base, stages: [{ amount: "3000", due: true }, { amount: "7000", due: false }] });
    expect(r).toEqual({ earned: "3000.00", basis: "schedule" });
  });
  it("agreed schedule fully due: the current value, change orders with the last stage", () => {
    expect(earnedValue({ ...base, approvedChanges: "500", stages: [{ amount: "3000", due: true }, { amount: "7000", due: true }] }).earned).toBe("10500.00");
  });
  it("maintenance plan: the started periods", () => {
    expect(earnedValue({ ...base, maintenancePeriods: ["2500.00", "2500.00"] })).toEqual({ earned: "5000.00", basis: "maintenance" });
  });
});

describe("E2E-M1: disputed and undisputed owed amounts", () => {
  it("no dispute: everything owed is undisputed", () => {
    expect(splitDisputed({ owed: "4000", paid: "0", credited: "0", earned: "4000", disputeOpen: false })).toEqual({ undisputed: "4000.00", disputed: "0.00" });
  });
  it("open dispute: the part covered by earned value is undisputed, the rest is held", () => {
    expect(splitDisputed({ owed: "10000", paid: "0", credited: "0", earned: "4000", disputeOpen: true })).toEqual({ undisputed: "4000.00", disputed: "6000.00" });
  });
  it("open dispute: payments and credits already cover earned value", () => {
    expect(splitDisputed({ owed: "6000", paid: "3000", credited: "1000", earned: "4000", disputeOpen: true })).toEqual({ undisputed: "0.00", disputed: "6000.00" });
  });
});
