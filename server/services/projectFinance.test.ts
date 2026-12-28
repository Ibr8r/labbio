import { describe, expect, it } from "vitest";
import { summarizeFinance, type FinanceInvoice } from "./projectFinance";
import { D } from "../domain/money";

const now = new Date("2026-12-25T12:00:00Z");
const inv = (total: string, amountPaid: string, opts: Partial<FinanceInvoice> = {}): FinanceInvoice => ({ total, amountPaid, status: "issued", dueDate: new Date("2027-01-10"), credited: D(0), ...opts });

describe("transaction financial summary", () => {
  it("adds approved changes to the original value and keeps the parts apart", () => {
    const f = summarizeFinance({ original: "12000", approvedChanges: "1200", invoices: [], awaitingConfirmation: "0", refunded: "0", now });
    expect([f.original, f.approvedChanges, f.current, f.upcoming, f.remaining, f.collectionPct]).toEqual(["12000.00", "1200.00", "13200.00", "13200.00", "13200.00", 0]);
  });

  it("counts an invoice and a payment claim once each: both draw on the same contract value", () => {
    const f = summarizeFinance({ original: "10000", approvedChanges: "0", invoices: [inv("4000", "4000", { status: "paid" }), inv("3000", "0")], awaitingConfirmation: "0", refunded: "0", now });
    expect(f.claimed).toBe("7000.00");
    expect(f.paid).toBe("4000.00");
    expect(f.due).toBe("3000.00");
    expect(f.upcoming).toBe("3000.00");
    expect(f.remaining).toBe("6000.00");
    expect(f.collectionPct).toBe(40);
  });

  it("never counts payments awaiting confirmation as paid", () => {
    const f = summarizeFinance({ original: "5000", approvedChanges: "0", invoices: [inv("5000", "0")], awaitingConfirmation: "2000", refunded: "0", now });
    expect(f.paid).toBe("0.00");
    expect(f.awaitingConfirmation).toBe("2000.00");
    expect(f.owed).toBe("5000.00");
    expect(f.remaining).toBe("5000.00");
  });

  it("splits what is owed into due and overdue without counting the late part twice", () => {
    const f = summarizeFinance({ original: "9000", approvedChanges: "0", invoices: [inv("3000", "1000", { dueDate: new Date("2026-12-01"), status: "partially_paid" }), inv("2000", "0", { status: "overdue", dueDate: null }), inv("1000", "0")], awaitingConfirmation: "0", refunded: "0", now });
    expect(f.overdue).toBe("4000.00");
    expect(f.due).toBe("1000.00");
    expect(f.owed).toBe("5000.00");
    expect(D(f.owed).plus(f.upcoming).plus(f.paid).toFixed(2)).toBe(D(f.current).minus(f.credited).toFixed(2));
  });

  it("takes credit notes off what was claimed and what is left, not off the issued document", () => {
    const f = summarizeFinance({ original: "8000", approvedChanges: "0", invoices: [inv("8000", "5000", { credited: D("1000"), status: "partially_paid" })], awaitingConfirmation: "0", refunded: "0", now });
    expect(f.claimed).toBe("8000.00");
    expect(f.credited).toBe("1000.00");
    expect(f.claimedNet).toBe("7000.00");
    expect(f.due).toBe("2000.00");
    expect(f.remaining).toBe("2000.00");
    expect(f.collectionPct).toBe(71);
  });

  it("shows money paid beyond a credited invoice as credit owed, never as a negative balance", () => {
    const f = summarizeFinance({ original: "3000", approvedChanges: "0", invoices: [inv("3000", "3000", { credited: D("500"), status: "paid" })], awaitingConfirmation: "0", refunded: "0", now });
    expect(f.owed).toBe("0.00");
    expect(f.remaining).toBe("0.00");
    expect(f.creditOwed).toBe("500.00");
    expect(f.collectionPct).toBe(100);
  });

  it("a negative change order lowers the current value", () => {
    const f = summarizeFinance({ original: "6000", approvedChanges: "-600", invoices: [], awaitingConfirmation: "0", refunded: "0", now });
    expect(f.current).toBe("5400.00");
  });
});
