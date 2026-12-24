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

/**
 * Request kinds: what the buyer says they want, separate from the category (scaffolding can be bought, rented, or
 * rented with installation and dismantling). Each kind runs on one of the request types above, so matching, offers
 * and contracts keep working as they do: a kind adds its wording and what the offer must include.
 */
export const REQUEST_KINDS = ["purchase", "supply", "service", "recurring", "rental", "purchase_install", "rental_install", "project", "supply_agreement"] as const;
export type RequestKind = (typeof REQUEST_KINDS)[number];

export const REQUEST_KIND_INFO: Record<RequestKind, { type: ChoosableRequestType; ar: string; en: string; hintAr: string; hintEn: string; includesAr?: string; includesEn?: string }> = {
  purchase: { type: "supply", ar: "شراء", en: "Purchase", hintAr: "شراء منتج أو جهاز لمرة واحدة.", hintEn: "Buying a product or a device once." },
  supply: { type: "supply", ar: "توريد", en: "Supply", hintAr: "توريد مواد أو منتجات بكميات محددة.", hintEn: "Supplying materials or goods in set quantities." },
  service: { type: "service", ar: "خدمة لمرة واحدة", en: "One-off service", hintAr: "عمل يُنفَّذ مرة واحدة: تصليح، تركيب، تنظيف.", hintEn: "Work done once: repair, installation, cleaning." },
  recurring: { type: "recurring", ar: "عقد صيانة دوري", en: "Periodic maintenance contract", hintAr: "زيارات وصيانة على مدة، بفواتير على فترات.", hintEn: "Visits and maintenance over a period, billed in periods." },
  rental: { type: "rental", ar: "إيجار", en: "Rental", hintAr: "استئجار معدات أو أصول لمدة محددة.", hintEn: "Hiring equipment or assets for a set period." },
  purchase_install: { type: "supply", ar: "شراء مع تركيب", en: "Purchase with installation", hintAr: "شراء المنتج وتركيبه في الموقع.", hintEn: "Buying the product and installing it on site.", includesAr: "يشمل العرض التركيب.", includesEn: "The offer includes installation." },
  rental_install: { type: "rental", ar: "إيجار مع تركيب وفك", en: "Rental with installation and dismantling", hintAr: "استئجار مع النقل والتركيب والفك في نهاية المدة.", hintEn: "Hire with delivery, installation and dismantling at the end.", includesAr: "يشمل العرض النقل والتركيب والفك.", includesEn: "The offer includes delivery, installation and dismantling." },
  project: { type: "service", ar: "مشروع متكامل", en: "Integrated project", hintAr: "مشروع بعدة أعمال ومراحل مع جهة واحدة مسؤولة.", hintEn: "A project with several works and stages under one responsible party." },
  supply_agreement: { type: "recurring", ar: "اتفاقية توريد طويلة الأجل", en: "Long-term supply agreement", hintAr: "توريد متكرر على مدة بأسعار متفق عليها.", hintEn: "Repeated supply over a period at agreed prices." },
};

/** The request type a kind runs on (an integrated project runs as a service in stages, with a payment plan). */
export function typeForKind(kind: RequestKind): ChoosableRequestType {
  return REQUEST_KIND_INFO[kind].type;
}
