/**
 * P16 (owner decision 26 Dec 2026): VAT is counted exactly once, in every kind of amount the platform computes.
 * Tests only — no money logic is changed here. Known defects are written as `it.fails` with their review-file
 * number: they document the defect, are expected to FAIL until it is fixed in the final review, and are NOT evidence
 * that the amounts are right. When the defect is fixed the `it.fails` turns red and must become a normal `it`.
 * The database paths (award, contract, invoice, change order, package) are in the integration suite «scenario VAT».
 */
import { describe, expect, it } from "vitest";
import { computeQuote, D } from "./domain/money";
import { invoiceBalance } from "./services/credits";
import { summarizeFinance } from "./services/projectFinance";
import { netUnitPrice } from "./services/marketIndex/normalize";

const n = (v: string) => Number(v);

describe("VAT once — offers (computeQuote)", () => {
  it("tax-exclusive: each line's tax is its net × rate once, and the grand total is net + fees + tax", () => {
    const q = computeQuote({ items: [
      { description: "a", quantity: "2", unitPrice: "100", discountPct: "10", taxRatePct: "5" },
      { description: "b", quantity: "1", unitPrice: "50", taxRatePct: "5" },
    ], transportFee: "20", transportTaxRatePct: "5" });
    for (const i of q.items) expect(n(i.taxAmount)).toBeCloseTo(n(i.lineNet) * 0.05, 2);
    expect(q.subtotal).toBe("230.00");
    expect(q.taxTotal).toBe("12.50"); // 230 × 5% + 20 × 5%
    expect(q.grandTotal).toBe("262.50");
  });

  it("tax-inclusive lines: the entered price is the total; net + tax = that total, never more", () => {
    const q = computeQuote({ items: [{ description: "a", quantity: "3", unitPrice: "105", taxRatePct: "5" }], taxInclusive: true });
    expect(q.items[0].lineTotal).toBe("315.00");
    expect(n(q.items[0].lineNet) + n(q.items[0].taxAmount)).toBeCloseTo(315, 2);
    expect(q.grandTotal).toBe("315.00");
  });

  it("the same net price gives the same tax whether it was entered with or without VAT", () => {
    const ex = computeQuote({ items: [{ description: "a", quantity: "4", unitPrice: "100", taxRatePct: "5" }] });
    const inc = computeQuote({ items: [{ description: "a", quantity: "4", unitPrice: "105", taxRatePct: "5" }], taxInclusive: true });
    expect(inc.taxTotal).toBe(ex.taxTotal);
    expect(inc.grandTotal).toBe(ex.grandTotal);
  });

  it("an untaxed fee adds no tax", () => {
    const q = computeQuote({ items: [{ description: "a", quantity: "1", unitPrice: "100", taxRatePct: "5" }], installationFee: "40" });
    expect(q.taxTotal).toBe("5.00");
    expect(q.grandTotal).toBe("145.00");
  });

  // P17 (fixed in R1): with VAT-inclusive prices, a taxed fee was added as entered (already gross) AND its tax again.
  it("P17: an inclusive fee's tax is counted once (105 line + 105 fee, both inclusive at 5% = 210, VAT 10)", () => {
    const q = computeQuote({ items: [{ description: "a", quantity: "1", unitPrice: "105", taxRatePct: "5" }], transportFee: "105", transportTaxRatePct: "5", taxInclusive: true });
    expect(q.taxTotal).toBe("10.00");
    expect(q.grandTotal).toBe("210.00");
    expect(q.transportFee).toBe("105.00"); // stored as entered, so the editor shows what the provider typed
    expect(q.transportFeeNet).toBe("100.00");
    expect(D(q.subtotal).plus(q.transportFeeNet).plus(q.installationFeeNet).plus(q.taxTotal).toFixed(2)).toBe(q.grandTotal);
  });

  it("exclusive fee: net as entered, its tax added once; the fee rates are returned to be kept on the offer (F8)", () => {
    const q = computeQuote({ items: [{ description: "a", quantity: "1", unitPrice: "100", taxRatePct: "5" }], transportFee: "50", transportTaxRatePct: "5", installationFee: "20", installationTaxRatePct: "0" });
    expect(q.taxTotal).toBe("7.50");
    expect(q.grandTotal).toBe("177.50");
    expect(q.feeRates).toEqual({ transport: "5.0000", installation: "0.0000" });
  });

  it("a 0% rate is a real zero rate, and mixed line rates are each applied once", () => {
    const zero = computeQuote({ items: [{ description: "a", quantity: "2", unitPrice: "100", taxRatePct: "0" }] });
    expect(zero.taxTotal).toBe("0.00");
    expect(zero.grandTotal).toBe("200.00");
    const mixed = computeQuote({ items: [{ description: "a", quantity: "1", unitPrice: "100", taxRatePct: "5" }, { description: "b", quantity: "1", unitPrice: "100", taxRatePct: "0" }] });
    expect(mixed.taxTotal).toBe("5.00");
    expect(mixed.grandTotal).toBe("205.00");
  });
});

describe("VAT once — project summary and credit notes", () => {
  it("the project's value is the contract (already with VAT) plus approved changes: no tax is added on top", () => {
    const f = summarizeFinance({ original: "1050.00", approvedChanges: "105.00", invoices: [{ total: "1155.00", amountPaid: "1155.00", status: "paid", dueDate: null, credited: D(0) }], awaitingConfirmation: "0", refunded: "0" });
    expect(f.current).toBe("1155.00");
    expect(f.claimed).toBe("1155.00");
    expect(f.paid).toBe("1155.00");
    expect(f.remaining).toBe("0.00");
  });

  it("a credit note reduces what is owed by its own total (VAT included in it), once", () => {
    const b = invoiceBalance({ total: "1050.00", amountPaid: "0" }, D("105.00"));
    expect(b.netTotal).toBe("945.00");
    expect(b.balanceDue).toBe("945.00");
  });
});

describe("VAT once — market index normalisation", () => {
  it("takes VAT out of an inclusive price once, and never out of an exclusive one", () => {
    expect(netUnitPrice({ unitPrice: 105, discountPct: 0, taxRatePct: 5, taxInclusive: true })).toBeCloseTo(100, 6);
    expect(netUnitPrice({ unitPrice: 100, discountPct: 0, taxRatePct: 5, taxInclusive: false })).toBeCloseTo(100, 6);
    expect(netUnitPrice({ unitPrice: 210, discountPct: 50, taxRatePct: 5, taxInclusive: true })).toBeCloseTo(100, 6);
  });
});
