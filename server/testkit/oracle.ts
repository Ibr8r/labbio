/**
 * MWV finance oracle: the expected amounts, computed independently of the platform (no decimal.js, no shared/money.ts).
 * Integers only: amounts in fils (1/100 AED) as BigInt, percents and quantities as scaled integers, HALF_UP rounding as
 * the published rule says (per line, to the fil). A test compares the platform's figures with these, never with its own.
 */
type Num = string | number;

/** a decimal string as an integer scaled by 10^dp (exact: no floats) */
function scaled(v: Num, dp: number): bigint {
  const s = String(v).trim();
  const neg = s.startsWith("-");
  const [i, f = ""] = (neg ? s.slice(1) : s).split(".");
  if (f.length > dp) throw new Error(`oracle: ${s} has more than ${dp} decimals`);
  const n = BigInt(i || "0") * 10n ** BigInt(dp) + BigInt((f + "0".repeat(dp)).slice(0, dp) || "0");
  return neg ? -n : n;
}
/** a / b rounded HALF_UP (both positive in this use) */
function divRound(a: bigint, b: bigint): bigint {
  const q = a / b, r = a % b;
  return r * 2n >= b ? q + 1n : q;
}
export const fils = (aed: Num) => scaled(aed, 2);
export const aed = (f: bigint) => { const neg = f < 0n; const a = neg ? -f : f; return `${neg ? "-" : ""}${a / 100n}.${String(a % 100n).padStart(2, "0")}`; };

export type Line = { qty: Num; unit: Num; discountPct?: Num; taxPct?: Num };

/** One line, tax-exclusive: net = qty × unit × (1 − d) to the fil; tax = net × r to the fil. */
export function line(l: Line) {
  const q = scaled(l.qty, 4), u = scaled(l.unit, 2), d = scaled(l.discountPct ?? 0, 4), r = scaled(l.taxPct ?? 5, 4);
  // q·u has scale 10^6 (fils·10^4); × (100·10^4 − d) / (100·10^4) keeps it; ÷ 10^4 → fils
  const net = divRound(q * u * (1_000_000n - d), 10n ** 4n * 1_000_000n);
  const gross = divRound(q * u, 10n ** 4n);
  const tax = divRound(net * r, 1_000_000n);
  return { gross, discount: gross - net, net, tax, total: net + tax };
}

/** One line priced with VAT included: total = qty × unit × (1 − d) to the fil; net = total / (1 + r) to the fil; tax = total − net. */
export function lineInclusive(l: Line) {
  const q = scaled(l.qty, 4), u = scaled(l.unit, 2), d = scaled(l.discountPct ?? 0, 4), r = scaled(l.taxPct ?? 5, 4);
  const total = divRound(q * u * (1_000_000n - d), 10n ** 4n * 1_000_000n);
  const gross = divRound(q * u, 10n ** 4n);
  const net = divRound(total * 1_000_000n, 1_000_000n + r);
  return { gross, discount: gross - total, net, tax: total - net, total };
}

/** VAT inside a gross amount at one rate (an invoice of a single-rate contract): tax = gross × r / (100 + r) to the fil. */
export function vatInside(gross: Num, taxPct: Num = 5) {
  const g = fils(gross), r = scaled(taxPct, 4);
  const tax = divRound(g * r, 1_000_000n + r);
  return { net: aed(g - tax), tax: aed(tax) };
}

/** A quote: lines plus transport and installation fees (taxed at their own rate, default 5%). */
export function quote(lines: Line[], fees: { transport?: Num; installation?: Num; feeTaxPct?: Num } = {}) {
  const ls = lines.map(line);
  const tr = fils(fees.transport ?? 0), ins = fils(fees.installation ?? 0), fr = scaled(fees.feeTaxPct ?? 5, 4);
  const feeTax = divRound(tr * fr, 1_000_000n) + divRound(ins * fr, 1_000_000n);
  const subtotal = ls.reduce((n, x) => n + x.net, 0n);
  const tax = ls.reduce((n, x) => n + x.tax, 0n) + feeTax;
  const total = subtotal + tr + ins + tax;
  return { lines: ls, subtotal: aed(subtotal), discount: aed(ls.reduce((n, x) => n + x.discount, 0n)), tax: aed(tax), total: aed(total), totalFils: total };
}

/** Shares of an amount by percents (payment stages): each share rounded, the last takes the rest. */
export function shares(total: Num, pcts: Num[]) {
  const t = fils(total);
  const out: bigint[] = [];
  let used = 0n;
  pcts.forEach((p, i) => {
    const v = i === pcts.length - 1 ? t - used : divRound(t * scaled(p, 4), 1_000_000n);
    out.push(v); used += v;
  });
  return out.map(aed);
}
