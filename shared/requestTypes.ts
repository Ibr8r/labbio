/**
 * Request types a buyer can choose. Each one changes how the platform behaves:
 * - service: matched to service providers, service contract on award;
 * - recurring: a service delivered over time; after award the provider proposes an annual maintenance plan
 *   (visits, call-outs, period billing);
 * - supply: matched to sellers, asks for quantities, purchase order on award;
 * - rental: matched to rental providers, asks for the hire period, rental agreement on award.
 * The older labels (multiphase, tender, rfi, rfq, rfp) had no behaviour of their own: they stay readable on requests
 * that already carry them, but new requests cannot choose them. How offers are received (detailed quotations,
 * sealed offers, reverse auction) is a separate choice: the competition mode.
 */
export const CHOOSABLE_REQUEST_TYPES = ["service", "recurring", "supply", "rental"] as const;
export type ChoosableRequestType = (typeof CHOOSABLE_REQUEST_TYPES)[number];
export const LEGACY_REQUEST_TYPES = ["multiphase", "tender", "rfi", "rfq", "rfp"] as const;

export function isChoosableRequestType(t: string | null | undefined): t is ChoosableRequestType {
  return !!t && (CHOOSABLE_REQUEST_TYPES as readonly string[]).includes(t);
}

/** A new request must use a choosable type; an existing one may keep the type it already has. */
export function requestTypeAllowed(next: string, current?: string | null): boolean {
  return isChoosableRequestType(next) || (!!current && next === current);
}

export const REQUEST_TYPE_INFO: Record<ChoosableRequestType, { ar: string; en: string; hintAr: string; hintEn: string; contractAr: string; contractEn: string }> = {
  service: { ar: "خدمة", en: "Service", hintAr: "عمل يُنفَّذ مرة واحدة: تركيب، تصليح، تنظيف، تشطيب.", hintEn: "One-off work: installation, repair, cleaning, fit-out.", contractAr: "عقد خدمة", contractEn: "Service contract" },
  recurring: { ar: "خدمة دورية", en: "Recurring service", hintAr: "خدمة تتكرر على مدة: صيانة شهرية أو عقد صيانة سنوي بزيارات وفواتير على فترات.", hintEn: "A service repeated over time: monthly maintenance or an annual contract with visits and period billing.", contractAr: "عقد خدمة + خطة صيانة", contractEn: "Service contract + maintenance plan" },
  supply: { ar: "توريد", en: "Supply", hintAr: "شراء مواد أو أجهزة بكميات محددة.", hintEn: "Buying materials or equipment in set quantities.", contractAr: "أمر شراء", contractEn: "Purchase order" },
  rental: { ar: "إيجار", en: "Rental", hintAr: "استئجار معدات أو أجهزة لمدة محددة.", hintEn: "Hiring equipment for a set period.", contractAr: "عقد إيجار", contractEn: "Rental agreement" },
};
