/**
 * R1 finance engine: the shared money rules (shared/money.ts) used by offers, awards, contracts, invoices and screens.
 * P3 (award ignores the inclusive mode), F1 (invoice splits at the platform rate), F2 (auction VAT assumed), F8 (fee rates lost).
 */
import { describe, expect, it } from "vitest";
import { contractTaxBasis, feeAmounts, lineAmounts, splitByTaxShare, storedFeeSplit } from "../shared/money";

describe("lineAmounts: one line rule in both price modes", () => {
  it("exclusive: net then tax", () => {
    const a = lineAmounts({ quantity: "2", unitPrice: "100", discountPct: "10", taxRatePct: "5" });
    expect([a.net.toFixed(2), a.tax.toFixed(2), a.total.toFixed(2), a.discount.toFixed(2)]).toEqual(["180.00", "9.00", "189.00", "20.00"]);
  });
  it("inclusive (P3): 2 × 105 at 5% is 210 with VAT 10, not 220.50", () => {
    const a = lineAmounts({ quantity: "2", unitPrice: "105", taxRatePct: "5", inclusive: true });
    expect([a.net.toFixed(2), a.tax.toFixed(2), a.total.toFixed(2)]).toEqual(["200.00", "10.00", "210.00"]);
  });
  it("a 0% rate stays zero; an empty rate is zero too (never the platform rate)", () => {
    expect(lineAmounts({ quantity: "1", unitPrice: "100", taxRatePct: "0" }).tax.toFixed(2)).toBe("0.00");
    expect(lineAmounts({ quantity: "1", unitPrice: "100", taxRatePct: null }).tax.toFixed(2)).toBe("0.00");
  });
  it("rounds each line HALF_UP to fils", () => {
    const a = lineAmounts({ quantity: "3", unitPrice: "0.335", taxRatePct: "5" });
    expect(a.net.toFixed(2)).toBe("1.01");
    expect(a.tax.toFixed(2)).toBe("0.05");
  });
});

describe("fees", () => {
  it("inclusive fee is split, exclusive fee gets its tax once", () => {
    expect(Object.values(feeAmounts("105", "5", true)).map((x) => x.toFixed(2))).toEqual(["100.00", "5.00", "105.00"]);
    expect(Object.values(feeAmounts("100", "5", false)).map((x) => x.toFixed(2))).toEqual(["100.00", "5.00", "105.00"]);
  });
  it("storedFeeSplit uses kept fee rates (F8), else the offer's tax left after its lines", () => {
    const kept = storedFeeSplit({ transportFee: "105.00", installationFee: "0.00", taxTotal: "10.00", taxInclusive: true, taxSnapshot: { feeRates: { transport: "5", installation: "0" } } }, "5.00");
    expect([kept.net.toFixed(2), kept.tax.toFixed(2)]).toEqual(["100.00", "5.00"]);
    const legacyExcl = storedFeeSplit({ transportFee: "30.00", installationFee: "0.00", taxTotal: "16.50", taxInclusive: false }, "15.00");
    expect([legacyExcl.net.toFixed(2), legacyExcl.tax.toFixed(2)]).toEqual(["30.00", "1.50"]);
    const legacyIncl = storedFeeSplit({ transportFee: "105.00", installationFee: "0.00", taxTotal: "10.00", taxInclusive: true }, "5.00");
    expect([legacyIncl.net.toFixed(2), legacyIncl.tax.toFixed(2)]).toEqual(["100.00", "5.00"]);
    const noFees = storedFeeSplit({ transportFee: "0.00", installationFee: "0.00", taxTotal: "5.00" }, "5.00");
    expect([noFees.net.toFixed(2), noFees.tax.toFixed(2)]).toEqual(["0.00", "0.00"]);
  });
});

describe("contract tax basis for claims and invoices (F1, F2)", () => {
  it("a contract's own money split decides the invoice VAT", () => {
    const b = contractTaxBasis({ money: { net: "200.00", tax: "10.00", total: "210.00", taxBasis: "lines" } })!;
    const sp = splitByTaxShare("105.00", b.ratio);
    expect([sp.net.toFixed(2), sp.tax.toFixed(2), sp.effectiveRatePct.toFixed(2)]).toEqual(["100.00", "5.00", "5.00"]);
  });
  it("a 0% contract bills no VAT (F1: no fallback to 5%)", () => {
    const b = contractTaxBasis({ money: { net: "500.00", tax: "0.00", total: "500.00", taxBasis: "lines" } })!;
    expect(splitByTaxShare("500.00", b.ratio).tax.toFixed(2)).toBe("0.00");
  });
  it("mixed rates: the invoice follows the contract's blended share", () => {
    const b = contractTaxBasis({ items: [{ taxAmount: "5.00", lineTotal: "105.00" }, { taxAmount: "0.00", lineTotal: "100.00" }] })!;
    expect(b.source).toBe("items");
    const sp = splitByTaxShare("205.00", b.ratio);
    expect([sp.net.toFixed(2), sp.tax.toFixed(2)]).toEqual(["200.00", "5.00"]);
  });
  it("an auction contract's VAT is undetermined: nothing is assumed (F2)", () => {
    const b = contractTaxBasis({ money: { net: "900.00", tax: "0.00", total: "900.00", taxBasis: "undetermined" } })!;
    expect(b.undetermined).toBe(true);
    expect(splitByTaxShare("900.00", b.ratio).tax.toFixed(2)).toBe("0.00");
  });
  it("a legacy contract with no breakdown returns null (the caller keeps its old rule, flagged as assumed)", () => {
    expect(contractTaxBasis({ quotation: {} })).toBeNull();
    expect(contractTaxBasis(null)).toBeNull();
  });
  it("net + tax always equals the billed amount", () => {
    for (const g of ["0.01", "33.33", "1000.00", "7.77"]) {
      const sp = splitByTaxShare(g, "0.047619047619");
      expect(sp.net.plus(sp.tax).toFixed(2)).toBe(g);
    }
  });
});

describe("R5: one rule for splits, tax on a net, discounts and fils", async () => {
  const { allocate, taxOn, discounted, toFils, filsToStr, D } = await import("../shared/money");
  it("allocate: shares add up exactly, the last takes the remainder", () => {
    expect(allocate("100", [1, 1, 1])).toEqual(["33.33", "33.33", "33.34"]);
    expect(allocate("10.01", [1, 2])).toEqual(["3.34", "6.67"]);
    expect(allocate("1", [1, 2], 4)).toEqual(["0.3333", "0.6667"]);
    for (const [t, w] of [["999.99", [3, 5, 7, 11]], ["0.05", [1, 1, 1, 1, 1, 1]], ["1234.56", [1]]] as const) {
      expect(allocate(t, [...w]).reduce((a, x) => a.plus(x), D(0)).toFixed(2)).toBe(D(t).toFixed(2));
    }
  });
  it("allocate: zero weights split equally; no weights give nothing", () => {
    expect(allocate("9", [0, 0, 0])).toEqual(["3.00", "3.00", "3.00"]);
    expect(allocate("9", [])).toEqual([]);
  });
  it("taxOn and discounted round HALF_UP to fils", () => {
    expect(taxOn("10.10", "5").toFixed(2)).toBe("0.51");
    expect(taxOn("100", null).toFixed(2)).toBe("0.00");
    expect(discounted("99.99", "15")).toBe("84.99");
    expect(discounted("100", "")).toBe("100.00");
  });
  it("toFils is exact where float multiplication is not", () => {
    expect(toFils("1.005")).toBe(101); // Math.round(1.005 * 100) gives 100
    expect(toFils("9999999999999.99")).toBe(999999999999999);
    expect(toFils("")).toBe(0);
    expect(Number.isNaN(toFils("abc"))).toBe(true);
    expect(filsToStr(123450)).toBe("1234.50");
  });
});
