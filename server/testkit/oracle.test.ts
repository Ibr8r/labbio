/**
 * MWV FIN-ORACLE: the independent calculator (server/testkit/oracle.ts, BigInt, no decimal.js) is checked against
 * amounts worked by hand, then the platform's money engine (shared/money.ts) is checked against it on seeded random
 * offers. The expected value never comes from the platform. Runs with the unit tests (no database).
 */
import { describe, expect, it } from "vitest";
import { computeQuote, lineAmounts } from "../../shared/money";
import { aed, fils, line, lineInclusive, quote, shares, vatInside } from "./oracle";

describe("FIN-ORACLE the independent calculator matches hand-worked examples, and the platform matches it on 400 random offers", () => {
  it("FIN-ORACLE hand-worked anchors", () => {
    // 3 × 33.33 = 99.99; 7.5% off = 7.49925 → net 92.49075 → 92.49; VAT 5% = 4.6245 → 4.62; total 97.11
    expect(line({ qty: "3", unit: "33.33", discountPct: "7.5" })).toMatchObject({ gross: 9999n, net: 9249n, tax: 462n, total: 9711n });
    // half-up at exactly half a fil: 0.5 × 0.01 → 0.005 → 0.01
    expect(line({ qty: "0.5", unit: "0.01", taxPct: "0" }).net).toBe(1n);
    // 12.5 m × 18.99 = 237.375 → 237.38; VAT 11.869 → 11.87
    expect(line({ qty: "12.5", unit: "18.99" })).toMatchObject({ net: 23738n, tax: 1187n });
    // fee 10.25 at 5% → 0.5125 → 0.51
    expect(quote([], { transport: "10.25" })).toMatchObject({ tax: "0.51", total: "10.76" });
    // a zero rate is a real zero
    expect(line({ qty: "2", unit: "100", taxPct: "0" })).toMatchObject({ tax: 0n, total: 20000n });
    // VAT included: 105.00 → net 100.00, tax 5.00; 99.99 → 95.228... → 95.23, tax 4.76
    expect(lineInclusive({ qty: "1", unit: "105" })).toMatchObject({ net: 10000n, tax: 500n });
    expect(lineInclusive({ qty: "1", unit: "99.99" })).toMatchObject({ net: 9523n, tax: 476n });
    expect(vatInside("1565.00")).toEqual({ net: "1490.48", tax: "74.52" });
    // stages: 30/70 of 1000.01 → 300.00 + 700.01 (last takes the rest)
    expect(shares("1000.01", ["30", "70"])).toEqual(["300.00", "700.01"]);
    expect(shares("100", ["33.3333", "33.3333", "33.3334"])).toEqual(["33.33", "33.33", "33.34"]);
    expect(aed(fils("-12.30"))).toBe("-12.30");
  });

  let displayed: string[] = [];
  // a small deterministic generator: the same 400 cases on every run and every machine
  let seed = 20261228;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
  const pick = <T,>(xs: T[]) => xs[Math.floor(rnd() * xs.length)];
  const dec = (max: number, dp: number) => (rnd() * max).toFixed(dp);

  it("FIN-ORACLE platform = oracle on 400 random offers (lines, discounts, rates, fees, both price modes)", () => {
    const mismatches: string[] = [];
    const display: string[] = [];
    for (let n = 0; n < 400; n++) {
      const inclusive = rnd() < 0.3;
      const items = Array.from({ length: 1 + Math.floor(rnd() * 5) }, () => ({
        description: "x",
        quantity: pick(["1", "2", "3", "0.5", "12.5", dec(40, 2), dec(9, 4) === "0.0000" ? "1" : dec(9, 4)]),
        unitPrice: pick(["0.01", "33.33", "99.99", "2333.33", dec(5000, 2)]),
        discountPct: pick(["0", "0", "5", "7.5", "12.3456", dec(60, 2)]),
        taxRatePct: pick(["5", "5", "5", "0"]),
      })).map((x) => (Number(x.quantity) > 0 ? x : { ...x, quantity: "1" }));
      const transport = pick(["0", "10.25", "120.40", dec(400, 2)]);
      const installation = pick(["0", "350.00", dec(900, 2)]);
      const feeRate = pick(["5", "0"]);
      const p = computeQuote({ items, taxInclusive: inclusive, transportFee: transport, installationFee: installation, transportTaxRatePct: feeRate, installationTaxRatePct: feeRate });
      const exp = items.map((i) => (inclusive ? lineInclusive : line)({ qty: i.quantity, unit: i.unitPrice, discountPct: i.discountPct, taxPct: i.taxRatePct }));
      p.items.forEach((pi, k) => {
        const e = exp[k];
        const got = { net: pi.lineNet, tax: pi.taxAmount, total: pi.lineTotal };
        const want = { net: aed(e.net), tax: aed(e.tax), total: aed(e.total) };
        if (JSON.stringify(got) !== JSON.stringify(want)) mismatches.push(`#${n}.${k} ${JSON.stringify(items[k])} incl=${inclusive}: got ${JSON.stringify(got)} want ${JSON.stringify(want)}`);
        // what the screen shows must add up: gross − discount = the discounted amount
        const shown = fils(pi.grossBeforeDiscount) - fils(pi.discountAmount);
        if (shown !== (inclusive ? e.total : e.net)) display.push(`#${n}.${k} gross ${pi.grossBeforeDiscount} − discount ${pi.discountAmount} ≠ ${aed(inclusive ? e.total : e.net)}`);
      });
      // fees: exclusive → tax = fee × r; inclusive → the fee holds its VAT
      const fee = (f: string) => {
        if (inclusive) { const v = vatInside(f, feeRate); return { net: fils(v.net), tax: fils(v.tax), total: fils(f) }; }
        const t = line({ qty: "1", unit: f, taxPct: feeRate });
        return { net: t.net, tax: t.tax, total: t.total };
      };
      const ft = fee(transport), fi = fee(installation);
      const subtotal = exp.reduce((a, e) => a + e.net, 0n);
      const tax = exp.reduce((a, e) => a + e.tax, 0n) + ft.tax + fi.tax;
      const total = subtotal + ft.net + fi.net + tax;
      const want = { subtotal: aed(subtotal), tax: aed(tax), total: aed(total) };
      const got = { subtotal: p.subtotal, tax: p.taxTotal, total: p.grandTotal };
      if (JSON.stringify(got) !== JSON.stringify(want)) mismatches.push(`#${n} totals incl=${inclusive} fees ${transport}/${installation}@${feeRate}: got ${JSON.stringify(got)} want ${JSON.stringify(want)}`);
    }
    expect(mismatches.slice(0, 10)).toEqual([]);
    displayed = display;
  });

  // MWV-B3: the discount is rounded on its own (gross − afterDiscount), so "gross − discount" on the offer, contract and
  // PDF can differ from the line's net by one fil. The amounts themselves are right (above); what is shown must add up.
  it.fails("FIN-DISPLAY shown gross − shown discount = the line's net on every random offer — KNOWN BUG MWV-B3", () => {
    expect(displayed.length).toBe(0);
  });

  it("FIN-ORACLE the screen estimate (lineAmounts) uses the same rule as the stored offer", () => {
    for (const x of [{ quantity: "3", unitPrice: "33.33", discountPct: "7.5", taxRatePct: "5" }, { quantity: "12.5", unitPrice: "18.99", taxRatePct: "5" }]) {
      const e = line({ qty: x.quantity, unit: x.unitPrice, discountPct: x.discountPct, taxPct: x.taxRatePct });
      const a = lineAmounts(x);
      expect([a.net.toFixed(2), a.tax.toFixed(2), a.total.toFixed(2)]).toEqual([aed(e.net), aed(e.tax), aed(e.total)]);
    }
  });
});
