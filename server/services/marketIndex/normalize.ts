/**
 * Market index line normalisation (pure). Every price is compared on one basis: net of VAT, after the line discount,
 * without transport and installation fees, per standard unit (or per rental period, or per lump-sum line).
 * Nothing here changes any stored amount or the platform's money logic; it only reads a line for comparison.
 */
import { normalizePeriod, normalizeUnit } from "../../../shared/units";

export type Kind = "service" | "supply" | "rental" | "maintenance";
export type Basis = "unit" | "lump" | "rental_period";

export type RawLine = {
  requestType: string;
  pricingModel: string | null;
  taxInclusive: boolean;
  unitPrice: number;
  discountPct: number;
  taxRatePct: number;
  quantity: number;
  unit: string | null;
  rentalPeriodValue: number | null;
  rentalPeriodUnit: string | null;
};

export type NormalizedLine = { kind: Kind; basis: Basis; unit: string | null; value: number };
export type LineSkip = "unit_unknown" | "rental_period_unknown" | "non_positive";

export function kindOf(requestType: string): Kind {
  if (requestType === "supply") return "supply";
  if (requestType === "rental") return "rental";
  if (requestType === "recurring") return "maintenance";
  return "service";
}

/** Net unit price: after the line discount and, when the offer was entered VAT-inclusive, with the VAT taken out. */
export function netUnitPrice(l: Pick<RawLine, "unitPrice" | "discountPct" | "taxRatePct" | "taxInclusive">): number {
  const afterDiscount = l.unitPrice * (1 - Math.min(100, Math.max(0, l.discountPct)) / 100);
  return l.taxInclusive ? afterDiscount / (1 + Math.max(0, l.taxRatePct) / 100) : afterDiscount;
}

/** Turns one line into a comparable value, or says why it cannot be compared. */
export function normalizeLine(l: RawLine): NormalizedLine | { skip: LineSkip } {
  const kind = kindOf(l.requestType);
  const net = netUnitPrice(l);
  if (!(net > 0) || !(l.quantity > 0)) return { skip: "non_positive" };
  // rental priced per unit for the whole rental period: per unit per one standard period
  if (l.pricingModel === "unit_rental" || (kind === "rental" && l.rentalPeriodValue)) {
    const period = normalizePeriod(l.rentalPeriodUnit);
    if (!period || !(Number(l.rentalPeriodValue) > 0)) return { skip: "rental_period_unknown" };
    const u = normalizeUnit(l.unit);
    if (!u) return { skip: "unit_unknown" };
    return { kind, basis: "rental_period", unit: `${u.unit}/${period}`, value: net / u.factor / Number(l.rentalPeriodValue) };
  }
  // a fixed (lump-sum) offer: the line's net value, compared only with lump-sum lines
  if (l.pricingModel === "fixed" || l.pricingModel === null) {
    return { kind, basis: "lump", unit: null, value: net * l.quantity };
  }
  // hourly / daily / monthly offers are per that time unit; unit-price offers use the line's unit
  const timeUnit = l.pricingModel === "hourly" ? "hour" : l.pricingModel === "daily" ? "day" : l.pricingModel === "monthly" ? "month" : null;
  const u = timeUnit ? { unit: timeUnit, factor: 1 } : normalizeUnit(l.unit);
  if (!u) return { skip: "unit_unknown" };
  return { kind, basis: "unit", unit: u.unit, value: net / u.factor };
}

/** Period keys in UAE time (UTC+4, no daylight saving). */
export function periodKeys(at: Date): { month: string; quarter: string; year: string } {
  const uae = new Date(at.getTime() + 4 * 3_600_000);
  const y = uae.getUTCFullYear(), m = uae.getUTCMonth() + 1;
  return { month: `${y}-${String(m).padStart(2, "0")}`, quarter: `${y}-Q${Math.ceil(m / 3)}`, year: String(y) };
}

/** The UAE calendar day (YYYY-MM-DD) and hour of a moment. */
export function uaeClock(at: Date): { day: string; hour: number } {
  const uae = new Date(at.getTime() + 4 * 3_600_000);
  return { day: uae.toISOString().slice(0, 10), hour: uae.getUTCHours() };
}
