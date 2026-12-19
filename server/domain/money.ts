import Decimal from "decimal.js";

/** All money math goes through this module: decimal.js, HALF_UP rounding to 2 dp per line, no floats. */
Decimal.set({ rounding: Decimal.ROUND_HALF_UP, precision: 40 });

export const D = (v: Decimal.Value) => new Decimal(v);
export const ZERO = D(0);
/** Round to 2 decimals (AED fils) with HALF_UP. Returns a canonical string. */
export const round2 = (v: Decimal.Value) => D(v).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2);
/** Quantities are stored with 4 decimals, HALF_UP. */
export const round4 = (v: Decimal.Value) => D(v).toDecimalPlaces(4, Decimal.ROUND_HALF_UP).toFixed(4);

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
  taxTotal: string;
  grandTotal: string;
};

const pct = (v: string | number | undefined) => (v === undefined || v === null || v === "" ? ZERO : D(v));
const num = (v: string | number | undefined) => (v === undefined || v === null || v === "" ? ZERO : D(v));

/**
 * Compute quotation line and totals.
 * - tax-exclusive: net = qty*unit*(1-d); tax = net*r; total = net+tax
 * - tax-inclusive: total = qty*unit*(1-d) (as displayed); net = total/(1+r); tax = total-net
 * Fees (transport/installation) are taxed with their own rate (default 0 unless passed).
 * Line values are rounded HALF_UP to 2 dp; the tax on the invoice/quote is the sum of rounded line taxes.
 */
export function computeQuote(input: QuoteTotalsInput): QuoteTotals {
  const inclusive = Boolean(input.taxInclusive);
  const items: QuoteLineComputed[] = input.items.map((it) => {
    if (num(it.quantity).lte(0)) throw new Error("quantity must be > 0");
    if (num(it.unitPrice).lt(0)) throw new Error("unitPrice must be >= 0");
    const r = pct(it.taxRatePct).div(100);
    const d = pct(it.discountPct);
    if (d.lt(0) || d.gt(100)) throw new Error("discount must be between 0 and 100");
    if (r.lt(0)) throw new Error("tax rate invalid");
    const gross = num(it.quantity).times(num(it.unitPrice));
    const afterDiscount = gross.times(D(1).minus(d.div(100)));
    let lineNet: Decimal, taxAmount: Decimal, lineTotal: Decimal;
    if (inclusive) {
      lineTotal = afterDiscount.toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
      lineNet = D(1).plus(r).eq(0) ? lineTotal : lineTotal.div(D(1).plus(r)).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
      taxAmount = lineTotal.minus(lineNet);
    } else {
      lineNet = afterDiscount.toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
      taxAmount = lineNet.times(r).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
      lineTotal = lineNet.plus(taxAmount);
    }
    return {
      ...it,
      quantity: round4(it.quantity),
      unitPrice: round2(it.unitPrice),
      discountPct: d.toFixed(4),
      taxRatePct: pct(it.taxRatePct).toFixed(4),
      lineNet: lineNet.toFixed(2),
      taxAmount: taxAmount.toFixed(2),
      lineTotal: lineTotal.toFixed(2),
      grossBeforeDiscount: gross.toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2),
      discountAmount: gross.minus(afterDiscount).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2),
    };
  });

  const sum = (f: (i: QuoteLineComputed) => string) => items.reduce((a, i) => a.plus(D(f(i))), ZERO);
  const subtotal = sum((i) => i.lineNet);
  const discountTotal = sum((i) => i.discountAmount);
  const transportFee = D(round2(input.transportFee ?? 0));
  const installationFee = D(round2(input.installationFee ?? 0));
  const feeTax = (fee: Decimal, rate: string | number | undefined) => {
    const r = pct(rate).div(100);
    if (inclusive) return fee.minus(fee.div(D(1).plus(r))).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
    return fee.times(r).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
  };
  const taxTotal = sum((i) => i.taxAmount).plus(feeTax(transportFee, input.transportTaxRatePct)).plus(feeTax(installationFee, input.installationTaxRatePct));
  // tax-inclusive: net subtotal excludes tax; grand total = net + fees-net + tax
  const grandTotal = subtotal.plus(transportFee).plus(installationFee).plus(taxTotal);
  return {
    items,
    subtotal: subtotal.toFixed(2),
    discountTotal: discountTotal.toFixed(2),
    transportFee: transportFee.toFixed(2),
    installationFee: installationFee.toFixed(2),
    taxTotal: taxTotal.toFixed(2),
    grandTotal: grandTotal.toFixed(2),
  };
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
