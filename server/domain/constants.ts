/** Domain constants shared by server, UI and tests. */

export const LOCALES = ["ar", "en"] as const;
export type Locale = (typeof LOCALES)[number];

export const REQUEST_STATUSES = [
  "draft",
  "pending_approval",
  "published",
  "closed",
  "awarded",
  "partially_awarded",
  "no_award",
  "in_progress",
  "completed",
  "cancelled",
  "expired",
  "disputed",
] as const;
export type RequestStatus = (typeof REQUEST_STATUSES)[number];

export const QUOTE_STATUSES = ["draft", "submitted", "revised", "withdrawn", "shortlisted", "accepted", "rejected", "expired"] as const;
export type QuoteStatus = (typeof QUOTE_STATUSES)[number];

export const PROJECT_STATUSES = ["awaiting_confirmation", "scheduled", "in_progress", "awaiting_acceptance", "completed", "cancelled", "disputed"] as const;
export type ProjectStatus = (typeof PROJECT_STATUSES)[number];

export const CONTRACT_STATUSES = ["draft", "issued", "signed_buyer", "signed_provider", "active", "completed", "cancelled", "disputed"] as const;

export const VERIFICATION_STATUSES = ["not_submitted", "pending", "needs_information", "verified", "rejected", "suspended", "expired"] as const;
export type VerificationStatus = (typeof VERIFICATION_STATUSES)[number];

export const ORG_ROLES = ["owner", "manager", "procurement", "project_manager", "finance", "approver", "employee", "reader"] as const;
export type OrgRole = (typeof ORG_ROLES)[number];

export const APP_ROLES = ["buyer_individual", "company_employee", "provider_individual", "provider_company", "supplier", "support", "supervisor", "super_admin"] as const;
export type AppRole = (typeof APP_ROLES)[number];

export const COMPETITION_MODES = ["rfq", "auction", "sealed"] as const;
export type CompetitionMode = (typeof COMPETITION_MODES)[number];

export const REQUEST_TYPES = ["service", "recurring", "supply", "rental", "multiphase", "tender", "rfi", "rfq", "rfp"] as const;
export type RequestType = (typeof REQUEST_TYPES)[number];

/** Feature flag keys. All default OFF (billing, growth). The AI flags are opt-in and OFF by default; "ai.assistant" now turns on AI reading of smart requests and category suggestions (the chat assistant was removed). */
export const FLAGS = {
  aiAssistant: "ai.assistant",
  aiQuotationDraft: "ai.quotation_draft",
  aiPriceGuidance: "ai.price_guidance",
  /** Market index shown to users (later phases). OFF: phase 1 builds the index for staff only and shows nothing to users. */
  marketIndex: "market.index",
  /** Phase 3 parts, each OFF by default and each needing market.index too (owner decision: nothing reaches users before the final, legal and security review). */
  marketAnalytics: "market.analytics",
  marketAnalyticsSupply: "market.analytics_supply",
  marketPriceCard: "market.price_card",
  marketOfferContext: "market.offer_context",
  marketAsk: "market.ask",
  /** Reserved: following and alerts are a study only in phase 3; nothing reads this flag yet. */
  marketAlerts: "market.alerts",
  /** «اسأل لبيبد»: the assistant in every dashboard. ON from migration 0049; it answers from the account's own data and the help answers, with no AI key. */
  askAssistant: "assistant.ask",
  billingProIndividual: "billing.pro_individual",
  billingCompanyPlans: "billing.company_plans",
  billingSuccessFee: "billing.success_fee",
  billingPromotedListings: "billing.promoted_listings",
  billingAdvancedReports: "billing.advanced_reports",
  billingVerificationAddon: "billing.verification_addon",
  billingEnterpriseIntegrations: "billing.enterprise_integrations",
  paymentsOnline: "payments.online_provider",
  paymentsEscrow: "payments.escrow",
  emailProvider: "notifications.email_provider",
  pushProvider: "notifications.push_provider",
  smsWhatsapp: "notifications.sms_whatsapp",
  identity2fa: "security.two_factor",
  phoneLogin: "auth.phone_otp",
  gccExpansion: "growth.gcc_expansion",
  pwa: "growth.pwa",
} as const;

/** Feature flags and why they are disabled (surfaced in the admin console instead of fake buttons). */
/** The only flags ON from the start: free in-app helpers that need no paid service or outside key. Every growth/billing flag stays OFF. */
export const FLAGS_ON_BY_DEFAULT: readonly string[] = [FLAGS.askAssistant];

export const FLAG_EXTERNAL_REQUIREMENTS: Record<string, { ar: string; en: string }> = {
  "ai.assistant": { ar: "يتطلب مزود نموذج لغوي مهيأ (يعمل تلقائياً مع نموذج المنصة المدمج عند التفعيل)", en: "Uses the built-in LLM adapter once enabled" },
  "payments.online_provider": { ar: "يتطلب عقد مزود دفع مرخص ومفاتيح بيئة اختبار ثم إنتاج ومراجعة قانونية", en: "Requires a licensed payment provider agreement, sandbox then production keys and legal review" },
  "payments.escrow": { ar: "لا تحتفظ لبيبد بأموال العملاء دون مزود مرخص ومتطلبات قانونية مكتملة", en: "LabiBid does not hold customer funds without a licensed provider and completed legal requirements" },
  "notifications.email_provider": { ar: "يتطلب مزود بريد (مثل SES/SendGrid) ونطاق مرسل موثق", en: "Requires an email provider (e.g. SES/SendGrid) and a verified sending domain" },
  "notifications.push_provider": { ar: "يتطلب مفاتيح Web Push/PWA وتطبيقاً أو إذن المستخدم", en: "Requires Web Push keys and PWA opt-in" },
  "notifications.sms_whatsapp": { ar: "يتطلب مزود SMS/WhatsApp Business مصرح به في الإمارات", en: "Requires a UAE-approved SMS/WhatsApp Business provider" },
  "auth.phone_otp": { ar: "يتطلب مزود SMS (مثل Twilio) واسم مرسل مسجل لدى هيئة تنظيم الاتصالات في الإمارات", en: "Requires an SMS provider (e.g. Twilio) and a sender ID registered with the UAE TDRA" },
  "security.two_factor": { ar: "يتطلب مزود TOTP/SMS والتحقق من قناة الاسترداد", en: "Requires a TOTP/SMS provider and recovery-channel verification" },
  "billing.pro_individual": { ar: "نموذج ربح مستقبلي معطل افتراضياً — المنصة مجانية عند الإطلاق", en: "Future revenue model, disabled by default — the platform is free at launch" },
  "billing.company_plans": { ar: "خطط مدفوعة معطلة حتى قرار الربح", en: "Paid plans disabled until the revenue decision" },
  "billing.success_fee": { ar: "لا توجد عمولة إجبارية عند الإطلاق", en: "No mandatory commission at launch" },
  "billing.promoted_listings": { ar: "لا تؤثر الإعلانات المدفوعة في الترتيب", en: "Paid promotion never affects ranking" },
  "billing.advanced_reports": { ar: "معطل", en: "Disabled" },
  "billing.verification_addon": { ar: "الشارة الموثقة لا تُشترى", en: "The verified badge cannot be bought" },
  "billing.enterprise_integrations": { ar: "تكاملات ERP مؤجلة", en: "ERP integrations deferred" },
  "growth.gcc_expansion": { ar: "يتطلب مراجعة قوانين كل دولة", en: "Requires per-country legal review" },
  "growth.pwa": { ar: "معطل افتراضياً", en: "Disabled by default" },
  "ai.quotation_draft": { ar: "يتطلب نموذجاً لغوياً مهيأً", en: "Requires a configured language model" },
  "market.index": { ar: "المرحلة الأولى داخلية لموظفي الإدارة فقط؛ لا يُعرض أي مؤشر للمستخدمين قبل موافقة المالك والمراجعة القانونية", en: "Phase 1 is internal (staff only); nothing is shown to users before the owner's approval and legal review" },
  "market.analytics": { ar: "صفحة «تحليلات السوق» وتفاصيل المؤشر للمشترين (الأفراد والشركات). تحتاج market.index أيضاً، ولا تُفعَّل قبل المراجعة القانونية والأمنية", en: "Market analytics and index detail for buyers (individuals and companies). Needs market.index too; not before the legal and security review" },
  "market.analytics_supply": { ar: "الصفحة نفسها للمزوّدين والتجار: تاريخية ومجمّعة بتأخير 60 يوماً، بلا توصيات تسعير. معطلة حتى المراجعة القانونية والأمنية", en: "The same page for providers and merchants: historical, aggregated, 60-day delay, no pricing advice. Off until the legal and security review" },
  "market.price_card": { ar: "بطاقة «الأسعار المعتادة» عند إنشاء الطلب، من الإصدار المنشور للمؤشر فقط", en: "«Usual prices» card when creating a request, from the published index release only" },
  "market.offer_context": { ar: "بطاقة «سياق السوق» في مقارنة العروض للمشتري صاحب الطلب فقط، ولا تظهر في المزاد الجاري", en: "«Market context» card in the offer comparison, for the buyer who owns the request only; never during a live auction" },
  "market.ask": { ar: "إجابات «اسأل لبيبد» عن أسعار السوق من الإصدار المنشور للمؤشر فقط", en: "«Ask LabiBid» market price answers, from the published index release only" },
  "market.alerts": { ar: "محجوز: المتابعة والتنبيهات في مرحلة الدراسة، ولا شيء يقرأ هذا المفتاح بعد", en: "Reserved: following and alerts are a study only; nothing reads this flag yet" },
  "ai.price_guidance": { ar: "لا تتوفر بيانات كافية أو لا يوجد تفعيل", en: "Needs enough anonymized data and the flag" },
};

export const REQUEST_NO_PREFIX = "LAB-REQ";
export const QUOTE_NO_PREFIX = "LAB-QTN";
export const AWARD_NO_PREFIX = "LAB-AWD";
export const CONTRACT_NO_PREFIX = "LAB-CTR";
export const PO_NO_PREFIX = "LAB-PO";
export const PROJECT_NO_PREFIX = "LAB-PRJ";
export const INVOICE_NO_PREFIX = "LAB-INV";
export const PAYMENT_NO_PREFIX = "LAB-PAY";
export const DISPUTE_NO_PREFIX = "LAB-DSP";
export const TICKET_NO_PREFIX = "LAB-TKT";
export const RECEIPT_NO_PREFIX = "LAB-RCP";

export const UAE_EMIRATES = [
  { code: "AUH", ar: "أبوظبي", en: "Abu Dhabi" },
  { code: "DXB", ar: "دبي", en: "Dubai" },
  { code: "SHJ", ar: "الشارقة", en: "Sharjah" },
  { code: "AJM", ar: "عجمان", en: "Ajman" },
  { code: "UAQ", ar: "أم القيوين", en: "Umm Al Quwain" },
  { code: "RAK", ar: "رأس الخيمة", en: "Ras Al Khaimah" },
  { code: "FUJ", ar: "الفجيرة", en: "Fujairah" },
] as const;

export const UAE_CITIES: Record<string, { ar: string; en: string }[]> = {
  AUH: [
    { ar: "أبوظبي", en: "Abu Dhabi" },
    { ar: "العين", en: "Al Ain" },
    { ar: "الظفرة", en: "Al Dhafra" },
    { ar: "مدينة خليفة", en: "Khalifa City" },
    { ar: "مصفح", en: "Musaffah" },
    { ar: "جزيرة الريم", en: "Al Reem Island" },
  ],
  DXB: [
    { ar: "دبي", en: "Dubai" },
    { ar: "ديرة", en: "Deira" },
    { ar: "بر دبي", en: "Bur Dubai" },
    { ar: "مارينا دبي", en: "Dubai Marina" },
    { ar: "وسط مدينة دبي", en: "Downtown Dubai" },
    { ar: "الخليج التجاري", en: "Business Bay" },
    { ar: "جبل علي", en: "Jebel Ali" },
    { ar: "دبي الجنوب", en: "Dubai South" },
    { ar: "حتا", en: "Hatta" },
  ],
  SHJ: [
    { ar: "الشارقة", en: "Sharjah" },
    { ar: "خورفكان", en: "Khor Fakkan" },
    { ar: "كلباء", en: "Kalba" },
    { ar: "المنطقة الصناعية بالشارقة", en: "Sharjah Industrial Area" },
  ],
  AJM: [
    { ar: "عجمان", en: "Ajman" },
    { ar: "المنامة", en: "Al Manama" },
  ],
  UAQ: [{ ar: "أم القيوين", en: "Umm Al Quwain" }],
  RAK: [
    { ar: "رأس الخيمة", en: "Ras Al Khaimah" },
    { ar: "الحمراء", en: "Al Hamra" },
  ],
  FUJ: [
    { ar: "الفجيرة", en: "Fujairah" },
    { ar: "دبا الفجيرة", en: "Dibba Al Fujairah" },
  ],
};

export const GCC_COUNTRIES = [
  { code: "AE", ar: "الإمارات العربية المتحدة", en: "United Arab Emirates", currency: "AED", tz: "Asia/Dubai", active: true },
  { code: "SA", ar: "المملكة العربية السعودية", en: "Saudi Arabia", currency: "SAR", tz: "Asia/Riyadh", active: false },
  { code: "KW", ar: "الكويت", en: "Kuwait", currency: "KWD", tz: "Asia/Kuwait", active: false },
  { code: "QA", ar: "قطر", en: "Qatar", currency: "QAR", tz: "Asia/Qatar", active: false },
  { code: "BH", ar: "البحرين", en: "Bahrain", currency: "BHD", tz: "Asia/Bahrain", active: false },
  { code: "OM", ar: "عُمان", en: "Oman", currency: "OMR", tz: "Asia/Muscat", active: false },
] as const;

export const DEFAULT_PAGE_SIZE = 20;
export const MAX_PAGE_SIZE = 100;

export function brandDefaults() {
  return {
    brandName: "LabiBid",
    arabicMarketingName: "لبيبد",
    taglineAr: "اطلب ما تحتاجه، ودع المحترفين يتنافسون لخدمتك",
    taglineEn: "Tell us what you need. Let professionals compete for your business.",
    supportEmail: "",
    defaultCurrency: "AED",
    defaultCountry: "AE",
    defaultLocale: "ar",
  };
}
