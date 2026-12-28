import Decimal from "decimal.js";

/** All money math goes through this module: decimal.js, HALF_UP rounding to 2 dp per line, no floats. */
Decimal.set({ rounding: Decimal.ROUND_HALF_UP, precision: 40 });

export const D = (v: Decimal.Value) => new Decimal(v);
export const ZERO = D(0);
/** Round to 2 decimals (AED fils) with HALF_UP. Returns a canonical string. */
export const round2 = (v: Decimal.Value) => D(v).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2);
/** Quantities are stored with 4 decimals, HALF_UP. */
export const round4 = (v: Decimal.Value) => D(v).toDecimalPlaces(4, Decimal.ROUND_HALF_UP).toFixed(4);

/**
 * Split an amount by weights: each share is rounded to `dp` places (HALF_UP) and the last share takes what is left,
 * so the shares always add up to the amount exactly. Used for group shares, billing periods and stage splits.
 * Zero or empty weights give equal shares.
 */
export function allocate(total: Decimal.Value, weights: Array<Decimal.Value>, dp = 2): string[] {
  if (!weights.length) return [];
  const w = weights.map((x) => D(x));
  const sum = w.reduce((a, x) => a.plus(x), ZERO);
  const ratios = sum.gt(0) ? w.map((x) => x.div(sum)) : w.map(() => D(1).div(w.length));
  const t = D(total);
  let used = ZERO;
  return ratios.map((r, i) => {
    const share = i === ratios.length - 1 ? t.minus(used) : t.times(r).toDecimalPlaces(dp, Decimal.ROUND_HALF_UP);
    used = used.plus(share);
    return share.toFixed(dp);
  });
}

/** VAT on a net amount at a percent rate, rounded HALF_UP to fils (credit notes, adjustments). */
export const taxOn = (net: Decimal.Value, ratePct: Decimal.Value | null | undefined) => r2Dec(D(net).times(pctOf(ratePct)).div(100));

/** A price after a percent discount, rounded HALF_UP to fils. */
export const discounted = (price: Decimal.Value, discountPct: Decimal.Value | null | undefined) => r2Dec(D(price).times(D(100).minus(pctOf(discountPct))).div(100)).toFixed(2);

/** Integer fils (1/100 AED) from a money string, exact (no float multiplication). */
export const toFils = (v: Decimal.Value) => {
  let d: Decimal;
  try { d = D(typeof v === "string" ? v.trim() || "0" : v); } catch { return Number.NaN; } // a half-typed amount on screen stays "not a number", as before
  return d.times(100).toDecimalPlaces(0, Decimal.ROUND_HALF_UP).toNumber();
};
/** Fils back to a 2-decimal money string. */
export const filsToStr = (f: number) => D(f).div(100).toFixed(2);

const pctOf = (v: Decimal.Value | null | undefined) => (v === undefined || v === null || v === "" ? ZERO : D(v));
const r2Dec = (v: Decimal) => v.toDecimalPlaces(2, Decimal.ROUND_HALF_UP);

export type QuoteLineInput = {
  description: string;
  requestItemId?: string | null;
  quantity: string | number;
  unit?: string | null;
  unitPrice: string | number;
  discountPct?: string | number;
  /** tax rate percent, e.g. "5" for 5% */
  taxRatePct?: string | number;
  isAlternative?: boolean;
};

export type QuoteLineComputed = QuoteLineInput & {
  lineNet: string;
  taxAmount: string;
  lineTotal: string;
  grossBeforeDiscount: string;
  discountAmount: string;
};

export type QuoteTotalsInput = {
  items: QuoteLineInput[];
  transportFee?: string | number;
  installationFee?: string | number;
  taxInclusive?: boolean;
  transportTaxRatePct?: string | number;
  installationTaxRatePct?: string | number;
};

export type QuoteTotals = {
  items: QuoteLineComputed[];
  subtotal: string;
  discountTotal: string;
  transportFee: string;
  installationFee: string;
  transportFeeNet: string;
  installationFeeNet: string;
  feeTaxTotal: string;
  feeRates: { transport: string; installation: string };
  taxTotal: string;
  grandTotal: string;
};

const pct = (v: string | number | undefined | null) => (v === undefined || v === null || v === "" ? ZERO : D(v));
const num = (v: string | number | undefined | null) => (v === undefined || v === null || v === "" ? ZERO : D(v));
const r2 = (v: Decimal) => v.toDecimalPlaces(2, Decimal.ROUND_HALF_UP);

/**
 * One line's amounts — the single rule used by offers, awards, contracts and estimates on screen.
 * - tax-exclusive price: net = qty × unit × (1 − d), rounded; tax = net × r, rounded; total = net + tax
 * - tax-inclusive price: total = qty × unit × (1 − d), rounded; net = total / (1 + r), rounded; tax = total − net
 * A rate of 0 is a real zero rate (no tax); it is never replaced by a default rate.
 */
export function lineAmounts(x: { quantity: string | number; unitPrice: string | number; discountPct?: string | number | null; taxRatePct?: string | number | null; inclusive?: boolean }) {
  const r = pct(x.taxRatePct).div(100);
  const d = pct(x.discountPct);
  const gross = num(x.quantity).times(num(x.unitPrice));
  const afterDiscount = gross.times(D(1).minus(d.div(100)));
  let net: Decimal, tax: Decimal, total: Decimal;
  if (x.inclusive) {
    total = r2(afterDiscount);
    net = r2(total.div(D(1).plus(r)));
    tax = total.minus(net);
  } else {
    net = r2(afterDiscount);
    tax = r2(net.times(r));
    total = net.plus(tax);
  }
  // the discount shown is the rounded gross minus the rounded discounted amount, so gross − discount adds up to the fil (MWV-B3)
  const g = r2(gross);
  return { gross: g, discount: g.minus(x.inclusive ? total : net), net, tax, total };
}

/** A transport/installation fee: as entered (with or without VAT, like the offer's lines) → net, tax, total, each once. */
export function feeAmounts(fee: string | number | null | undefined, taxRatePct: string | number | null | undefined, inclusive: boolean) {
  const f = r2(num(fee));
  const r = pct(taxRatePct).div(100);
  if (inclusive) { const net = r2(f.div(D(1).plus(r))); return { net, tax: f.minus(net), total: f }; }
  const tax = r2(f.times(r));
  return { net: f, tax, total: f.plus(tax) };
}

/**
 * Compute quotation line and totals (see lineAmounts and feeAmounts).
 * Fees are stored as entered; their net, tax and total are returned apart so that
 * subtotal + transportFeeNet + installationFeeNet + taxTotal = grandTotal in both price modes (P17).
 * Line values are rounded HALF_UP to 2 dp; the tax on the quote is the sum of rounded line and fee taxes.
 */
export function computeQuote(input: QuoteTotalsInput): QuoteTotals {
  const inclusive = Boolean(input.taxInclusive);
  const items: QuoteLineComputed[] = input.items.map((it) => {
    if (num(it.quantity).lte(0)) throw new Error("quantity must be > 0");
    if (num(it.unitPrice).lt(0)) throw new Error("unitPrice must be >= 0");
    const d = pct(it.discountPct);
    if (d.lt(0) || d.gt(100)) throw new Error("discount must be between 0 and 100");
    if (pct(it.taxRatePct).lt(0)) throw new Error("tax rate invalid");
    const a = lineAmounts({ ...it, inclusive });
    return {
      ...it,
      quantity: round4(it.quantity),
      unitPrice: round2(it.unitPrice),
      discountPct: d.toFixed(4),
      taxRatePct: pct(it.taxRatePct).toFixed(4),
      lineNet: a.net.toFixed(2),
      taxAmount: a.tax.toFixed(2),
      lineTotal: a.total.toFixed(2),
      grossBeforeDiscount: a.gross.toFixed(2),
      discountAmount: a.discount.toFixed(2),
    };
  });

  const sum = (f: (i: QuoteLineComputed) => string) => items.reduce((a, i) => a.plus(D(f(i))), ZERO);
  const subtotal = sum((i) => i.lineNet);
  const discountTotal = sum((i) => i.discountAmount);
  const transport = feeAmounts(input.transportFee, input.transportTaxRatePct, inclusive);
  const installation = feeAmounts(input.installationFee, input.installationTaxRatePct, inclusive);
  const feeTax = transport.tax.plus(installation.tax);
  const taxTotal = sum((i) => i.taxAmount).plus(feeTax);
  const grandTotal = subtotal.plus(transport.net).plus(installation.net).plus(taxTotal);
  return {
    items,
    subtotal: subtotal.toFixed(2),
    discountTotal: discountTotal.toFixed(2),
    transportFee: round2(input.transportFee ?? 0),
    installationFee: round2(input.installationFee ?? 0),
    transportFeeNet: transport.net.toFixed(2),
    installationFeeNet: installation.net.toFixed(2),
    feeTaxTotal: feeTax.toFixed(2),
    feeRates: { transport: pct(input.transportTaxRatePct).toFixed(4), installation: pct(input.installationTaxRatePct).toFixed(4) },
    taxTotal: taxTotal.toFixed(2),
    grandTotal: grandTotal.toFixed(2),
  };
}

/**
 * A stored offer's fees split into net and tax, without the provider's original fee rates when they were not kept.
 * New offers keep their fee rates in taxSnapshot.feeRates (F8); older ones: fee tax = offer tax − its line taxes.
 */
export function storedFeeSplit(q: { transportFee: string; installationFee: string; taxTotal: string; taxInclusive?: boolean | null; taxSnapshot?: unknown }, lineTaxSum: Decimal.Value) {
  const inclusive = Boolean(q.taxInclusive);
  const rates = (q.taxSnapshot as { feeRates?: { transport?: string; installation?: string } } | null | undefined)?.feeRates;
  if (rates) {
    const t = feeAmounts(q.transportFee, rates.transport, inclusive), i = feeAmounts(q.installationFee, rates.installation, inclusive);
    return { net: t.net.plus(i.net), tax: t.tax.plus(i.tax) };
  }
  const fees = num(q.transportFee).plus(num(q.installationFee));
  const left = num(q.taxTotal).minus(D(lineTaxSum));
  const tax = fees.gt(0) && left.gt(0) ? left : ZERO;
  return { net: inclusive ? fees.minus(tax) : fees, tax };
}

/**
 * How a contract's value divides into net and VAT, kept in contract.snapshot.money at award (F1/F2):
 * - "lines": from the awarded lines and fees, each at the provider's own rate (0% is a real zero rate)
 * - "undetermined": the price was given before VAT and no rate is known (reverse-auction bids): no VAT is assumed
 */
export type ContractMoney = { net: string; tax: string; total: string; taxBasis: "lines" | "undetermined" };

/**
 * The tax share to use when a claim or invoice bills part of a contract's value (its approved changes follow the same
 * composition). Returns null when the contract carries no breakdown (legacy rows): the caller decides what to do.
 */
export function contractTaxBasis(snapshot: unknown): { ratio: Decimal; undetermined: boolean; source: "money" | "items" } | null {
  const snap = (snapshot ?? {}) as { money?: ContractMoney; items?: Array<{ taxAmount?: string; lineTotal?: string }> };
  if (snap.money) {
    const total = num(snap.money.total);
    return { ratio: total.gt(0) ? num(snap.money.tax).div(total) : ZERO, undetermined: snap.money.taxBasis === "undetermined", source: "money" };
  }
  const items = Array.isArray(snap.items) ? snap.items : [];
  const total = items.reduce((a, i) => a.plus(num(i.lineTotal)), ZERO);
  if (!items.length || total.lte(0)) return null;
  return { ratio: items.reduce((a, i) => a.plus(num(i.taxAmount)), ZERO).div(total), undetermined: false, source: "items" };
}

/** Split an amount that includes VAT by a contract's tax share: tax = gross × share (rounded), net = gross − tax. */
export function splitByTaxShare(gross: Decimal.Value, ratio: Decimal.Value) {
  const g = r2(D(gross));
  const tax = r2(g.times(D(ratio)));
  const net = g.minus(tax);
  return { net, tax, total: g, effectiveRatePct: net.gt(0) ? tax.div(net).times(100).toDecimalPlaces(2, Decimal.ROUND_HALF_UP) : ZERO };
}

export function sumMoney(values: Array<string | number>): string {
  return values.reduce<Decimal>((a, v) => a.plus(D(v)), ZERO).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2);
}

/** Format for display (not for storage). `locale` is "ar-AE" or "en-AE". */
export function formatMoney(value: string | number, currency: string, locale = "en-AE"): string {
  try {
    return new Intl.NumberFormat(locale, { style: "currency", currency, currencyDisplay: "code", minimumFractionDigits: 2 }).format(Number(value));
  } catch {
    return `${D(value).toFixed(2)} ${currency}`;
  }
}

/**
 * An offer's breakdown whose rows add up (V9): items after their discounts, fees before VAT, VAT, total.
 * The discount is information (already inside the items), never subtracted a second time.
 * `matchesStored` is false only for offers saved before the P17 fix (inclusive fee VAT counted twice).
 */
export function offerBreakdown(q: { subtotal: string; discountTotal: string; transportFee: string; installationFee: string; taxTotal: string; grandTotal: string; taxInclusive?: boolean | null; taxSnapshot?: unknown }, lineTaxSum: Decimal.Value) {
  const inclusive = Boolean(q.taxInclusive);
  const rates = (q.taxSnapshot as { feeRates?: { transport?: string; installation?: string } } | null | undefined)?.feeRates;
  const fees = storedFeeSplit(q, lineTaxSum);
  // each fee before VAT when its rate is known; otherwise one combined fees row
  const t = rates ? feeAmounts(q.transportFee, rates.transport, inclusive).net : null;
  const i = rates ? feeAmounts(q.installationFee, rates.installation, inclusive).net : null;
  const itemsNet = num(q.subtotal);
  const tax = itemsNet.plus(fees.net).plus(num(q.taxTotal)).minus(itemsNet).minus(fees.net); // = taxTotal
  const total = itemsNet.plus(fees.net).plus(tax);
  return {
    itemsNet: itemsNet.toFixed(2),
    discount: num(q.discountTotal).toFixed(2),
    transportNet: t ? t.toFixed(2) : null,
    installationNet: i ? i.toFixed(2) : null,
    feesNet: fees.net.toFixed(2),
    tax: tax.toFixed(2),
    total: total.toFixed(2),
    matchesStored: total.toFixed(2) === num(q.grandTotal).toFixed(2),
  };
}
