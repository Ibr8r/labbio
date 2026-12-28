import { createDoc, docFooters, docHeader, finishDoc, type DocLocale } from "./doc";
import { drawKeyValue, drawParagraph, drawTable, hr } from "./textLayout";
import { round2, sumMoney } from "../../shared/money";

/** Bilingual labels (only what documents need; the UI has its own dictionary). */
const L = {
  ar: {
    quotation: "عرض سعر رسمي", contract: "عقد خدمات", po: "أمر شراء", rental: "عقد إيجار", invoice: "فاتورة", creditNote: "إشعار دائن", claim: "مطالبة دفع", receipt: "إيصال تسليم",
    request: "الطلب", provider: "مقدم الخدمة", buyer: "العميل", items: "البنود", description: "الوصف", qty: "الكمية", unit: "الوحدة", unitPrice: "سعر الوحدة", disc: "الخصم %", tax: "الضريبة %", lineTotal: "الإجمالي",
    subtotal: "المجموع قبل الضريبة", discount: "إجمالي الخصم", transport: "النقل", installation: "التركيب", taxTotal: "الضريبة", grand: "الإجمالي النهائي", currency: "العملة",
    timeline: "مدة التنفيذ (أيام)", warranty: "الضمان (شهور)", validUntil: "العرض ساري حتى", paymentTerms: "شروط الدفع", inclusions: "يشمل", exclusions: "لا يشمل", alternatives: "بدائل مقترحة", notes: "ملاحظات",
    confidentiality: "عرض سري. هوية مقدم الخدمة مخفية حتى الترسية. المعلومات مخصصة للمستلم فقط.",
    anonymous: "مقدم الخدمة", stats: "التقييم", reviews: "عدد التقييمات", completed: "المشاريع المكتملة", experience: "سنوات الخبرة", verified: "موثّق", partial: "ترسية جزئية",
    contractTitle: "الشروط والأحكام", terms: "اتفق الطرفان على نطاق العمل والبنود والقيمة الموضحة في هذا المستند. يلتزم كل طرف بصحة بياناته وبالحصول على التراخيص والموافقات اللازمة. لا تُعد لبيبد طرفاً في العقد ولا تصدر فواتير ضريبية ولا تحتفظ بالأموال ولا تعمل كضامن أو وكيل عن أي طرف. تُدار التغييرات والإلغاءات والنزاعات وفق ما يتفق عليه الطرفان وبما لا يخالف القوانين السارية في دولة الإمارات العربية المتحدة. هذا النموذج لا يغني عن مراجعة قانونية متخصصة للحالات المنظمة أو عالية القيمة.",
    signatures: "التوقيعات الإلكترونية", buyerSign: "العميل", providerSign: "مقدم الخدمة", signedAt: "وقّع إلكترونياً في", pending: "بانتظار التوقيع", signatureMethod: "طريقة التوقيع", signatureHash: "بصمة المستند", typedAcceptance: "إقرار إلكتروني بالاسم المكتوب وتأكيد قراءة العقد",
    issuedBy: "صادر من", dueDate: "تاريخ الاستحقاق", amountPaid: "المدفوع", balance: "المتبقي", paidTo: "يُدفع مباشرة إلى",
    invoiceNote: "لبيبد لا تُصدر فواتير ضريبية ولا تعالج المدفوعات. الفاتورة الضريبية الرسمية يصدرها الطرف المسؤول قانونياً. ادُفع للمزود مباشرة.",
    receiptNo: "رقم الإيصال", project: "المشروع", accepted: "مقبول", submitted: "مُقدَّم",
    page: "صفحة", status: "الحالة", date: "التاريخ", buyerInfo: "بيانات العميل", contact: "التواصل", address: "العنوان", license: "الرخصة", emirate: "الإمارة",
    footer: "مستند مولّد آلياً من لبيبد",
  },
  en: {
    quotation: "Official quotation", contract: "Service contract", po: "Purchase order", rental: "Rental agreement", invoice: "Invoice", creditNote: "Credit note", claim: "Payment claim", receipt: "Delivery receipt",
    request: "Request", provider: "Provider", buyer: "Client", items: "Items", description: "Description", qty: "Qty", unit: "Unit", unitPrice: "Unit price", disc: "Disc. %", tax: "Tax %", lineTotal: "Line total",
    subtotal: "Subtotal", discount: "Total discount", transport: "Transport", installation: "Installation", taxTotal: "Tax", grand: "Grand total", currency: "Currency",
    timeline: "Timeline (days)", warranty: "Warranty (months)", validUntil: "Valid until", paymentTerms: "Payment terms", inclusions: "Inclusions", exclusions: "Exclusions", alternatives: "Alternatives", notes: "Notes",
    confidentiality: "Confidential. The provider's identity is hidden until award. For the recipient only.",
    anonymous: "Provider", stats: "Rating", reviews: "Reviews", completed: "Completed projects", experience: "Years of experience", verified: "Verified", partial: "Partial award",
    contractTitle: "Terms and conditions", terms: "The parties agree to the scope, items and consideration shown in this document. Each party is responsible for the accuracy of its information and for obtaining all required licences and approvals. LabiBid is not a party to the contract, issues no tax invoices, holds no funds and acts neither as guarantor nor agent for either party. Changes, cancellations and disputes are handled as agreed by the parties and subject to the laws applicable in the United Arab Emirates. This template does not replace qualified legal review for regulated or high-value matters.",
    signatures: "Electronic signatures", buyerSign: "Client", providerSign: "Provider", signedAt: "Electronically signed at", pending: "Awaiting signature", signatureMethod: "Signature method", signatureHash: "Document hash", typedAcceptance: "Electronic acknowledgement by typed name and confirmation of reading",
    issuedBy: "Issued by", dueDate: "Due date", amountPaid: "Paid", balance: "Balance", paidTo: "Pay directly to",
    invoiceNote: "LabiBid does not issue tax invoices or process payments. The legally responsible party issues the official tax invoice. Pay the provider directly.",
    receiptNo: "Receipt no.", project: "Project", accepted: "Accepted", submitted: "Submitted",
    page: "Page", status: "Status", date: "Date", buyerInfo: "Client details", contact: "Contact", address: "Address", license: "Licence", emirate: "Emirate",
    footer: "Document generated by LabiBid",
  },
} as const;

const money = (currency: string, v: string | number | null | undefined) => (v === null || v === undefined || v === "" ? "—" : `${currency} ${Number(v).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
const dateFmt = (d: Date | string | null | undefined, locale: DocLocale) => (d ? new Date(d).toLocaleDateString(locale === "ar" ? "ar-AE" : "en-AE", { year: "numeric", month: "short", day: "numeric", timeZone: "Asia/Dubai" }) : "—");

export type QuotationDocInput = {
  locale: DocLocale;
  request: { requestNo: string; title: string; description?: string | null; emirateCode?: string | null; city?: string | null; executionMode: string; startDate?: Date | null; quotesDeadline: Date };
  quotation: {
    quoteNo: string; alias: string; status: string; version: number; currency: string; pricingModel: string; timelineDays?: number | null; warrantyMonths?: number | null; validUntil?: Date | null;
    paymentTerms?: string | null; inclusions?: string | null; exclusions?: string | null; alternatives?: string | null; notes?: string | null; submittedAt?: Date | null;
    subtotal: string; discountTotal: string; transportFee: string; installationFee: string; taxTotal: string; grandTotal: string;
  };
  items: Array<{ description: string; quantity: string; unit?: string | null; unitPrice: string; discountPct: string; taxRatePct: string; lineTotal: string; isAlternative: boolean }>;
  providerStats?: { rating: number | null; reviews: number; completed: number; experience: number; verified: boolean } | null;
  /** Post-award only. */
  revealedProvider?: { displayName: string; legalName?: string | null; licenseNo?: string | null } | null;
  buyerLabel?: string | null;
};

export async function buildQuotationPdf(input: QuotationDocInput, brand = "LabiBid") {
  const { locale } = input;
  const t = L[locale];
  const ctx = createDoc({ locale, brandName: brand, meta: { title: `${t.quotation} ${input.quotation.quoteNo}`, subject: input.request.title, keywords: "quotation,LabiBid" } });
  const { doc, font, rtl, width, left } = ctx;
  const title = input.revealedProvider ? t.quotation : `${t.quotation} — ${t.anonymous} ${input.quotation.alias}`;
  let y = docHeader(ctx, {
    title,
    number: input.quotation.quoteNo,
    subtitle: `${t.request}: ${input.request.requestNo} — ${input.request.title}`,
    meta: [`${t.status}: ${input.quotation.status.toUpperCase()}  ·  v${input.quotation.version}  ·  ${dateFmt(input.quotation.submittedAt ?? new Date(), locale)}`],
    confidentiality: input.revealedProvider ? undefined : t.confidentiality,
  });
  const kv = (items: { label: string; value: string }[]) => {
    y = drawKeyValue(doc, left, y, width, items, { font, rtl });
    y += 4;
  };
  kv([
    { label: t.buyer, value: input.buyerLabel ?? (rtl ? "عميل على لبيبد" : "LabiBid client") },
    { label: t.emirate, value: input.request.emirateCode ?? "—" },
    { label: t.currency, value: input.quotation.currency },
    { label: t.timeline, value: input.quotation.timelineDays == null ? "—" : String(input.quotation.timelineDays) },
    { label: t.warranty, value: input.quotation.warrantyMonths == null ? "—" : String(input.quotation.warrantyMonths) },
    { label: t.validUntil, value: dateFmt(input.quotation.validUntil, locale) },
  ]);
  if (input.revealedProvider) {
    kv([
      { label: t.provider, value: input.revealedProvider.displayName },
      { label: t.license, value: input.revealedProvider.licenseNo ?? "—" },
    ]);
  } else if (input.providerStats) {
    const s = input.providerStats;
    kv([
      { label: t.stats, value: s.rating == null ? (rtl ? "لا تقييمات بعد" : "No reviews yet") : `${s.rating} / 5` },
      { label: t.reviews, value: String(s.reviews) },
      { label: t.completed, value: String(s.completed) },
      { label: t.experience, value: String(s.experience) },
    ]);
  }
  if (input.request.description) {
    y = drawParagraph(doc, input.request.description, left, y, width, { font, size: 9, color: "#18283B", align: rtl ? "right" : "left", rtl }).height + y;
    y += 4;
  }
  const cols = [
    { key: "description", label: t.description, width: 0.38 },
    { key: "qty", label: t.qty, width: 0.1, align: "end" as const },
    { key: "unit", label: t.unit, width: 0.1 },
    { key: "unitPrice", label: t.unitPrice, width: 0.12, align: "end" as const },
    { key: "disc", label: t.disc, width: 0.08, align: "end" as const },
    { key: "tax", label: t.tax, width: 0.08, align: "end" as const },
    { key: "lineTotal", label: t.lineTotal, width: 0.14, align: "end" as const },
  ];
  y = drawTable(
    doc, left, y, width, cols,
    input.items.map((i) => [i.isAlternative ? `${i.description} (${rtl ? "بديل" : "alt."})` : i.description, i.quantity, i.unit ?? "", Number(i.unitPrice).toFixed(2), Number(i.discountPct || 0).toFixed(2), Number(i.taxRatePct || 0).toFixed(2), Number(i.lineTotal).toFixed(2)]),
    { font, rtl, zebra: true, size: 8.5 },
  );
  y += 10;
  const rows: Array<[string, string]> = [
    [t.subtotal, money(input.quotation.currency, input.quotation.subtotal)],
    [t.discount, money(input.quotation.currency, input.quotation.discountTotal)],
    [t.transport, money(input.quotation.currency, input.quotation.transportFee)],
    [t.installation, money(input.quotation.currency, input.quotation.installationFee)],
    [t.taxTotal, money(input.quotation.currency, input.quotation.taxTotal)],
    [t.grand, money(input.quotation.currency, input.quotation.grandTotal)],
  ];
  const boxW = width * 0.5;
  const boxX = rtl ? left : left + width - boxW;
  for (const [i, [k, v]] of rows.entries()) {
    const last = i === rows.length - 1;
    const h = drawKeyValue(doc, boxX, y, boxW, [{ label: k, value: v }], { font, rtl, cols: 1, size: last ? 11 : 9.5 });
    y = h;
    if (last) hr(doc, boxX, y - 3, boxW, "#0D9488");
  }
  y += 12;
  const block = (label: string, text?: string | null) => {
    if (!text) return;
    y = drawParagraph(doc, label, left, y, width, { font, size: 9, bold: true, color: "#10243D", align: rtl ? "right" : "left", rtl }).height + y;
    y = drawParagraph(doc, text, left, y, width, { font, size: 9, color: "#18283B", align: rtl ? "right" : "left", rtl }).height + y + 4;
  };
  block(t.inclusions, input.quotation.inclusions);
  block(t.exclusions, input.quotation.exclusions);
  block(t.alternatives, input.quotation.alternatives);
  block(t.notes, input.quotation.notes);
  block(t.paymentTerms, input.quotation.paymentTerms);
  docFooters(ctx, t.footer);
  return finishDoc(doc);
}

export type ContractDocInput = {
  locale: DocLocale;
  contract: { contractNo: string; type: "service_contract" | "purchase_order" | "lpo" | "rental_agreement"; status: string; total: string; currency: string; issuedAt: Date; buyerSignedAt?: Date | null; providerSignedAt?: Date | null };
  request: { requestNo: string; title: string; description?: string | null; emirateCode?: string | null; city?: string | null; paymentTerms?: string | null; warrantyMonths?: number | null; timelineDays?: number | null; startDate?: Date | null };
  items: Array<{ description: string; quantity: string; unit?: string | null; unitPrice: string; taxRatePct: string; lineTotal: string }>;
  buyer: { name?: string | null; email?: string | null; orgName?: string | null; address?: string | null };
  provider: { displayName: string; legalName?: string | null; licenseNo?: string | null; licenseAuthority?: string | null };
  changeOrders?: Array<{ changeNo: number; description: string; priceDelta: string }>;
  signatures?: { buyer?: { typedName: string; signedAt: Date; documentHash: string } | null; provider?: { typedName: string; signedAt: Date; documentHash: string } | null };
  partial?: boolean;
  /** the agreed payment schedule (one claim per stage), already worded in the document's language */
  paymentStages?: Array<{ seq: number; label: string; pct: string; amount: string; when: string }>;
};

export async function buildContractPdf(input: ContractDocInput, brand = "LabiBid") {
  const { locale } = input;
  const t = L[locale];
  const kind = input.contract.type === "purchase_order" ? t.po : input.contract.type === "rental_agreement" ? t.rental : t.contract;
  const ctx = createDoc({ locale, brandName: brand, meta: { title: `${kind} ${input.contract.contractNo}`, subject: input.request.title } });
  const { doc, font, rtl, width, left } = ctx;
  let y = docHeader(ctx, { title: kind, number: input.contract.contractNo, subtitle: `${t.request}: ${input.request.requestNo} — ${input.request.title}${input.partial ? ` (${t.partial})` : ""}`, meta: [`${t.date}: ${dateFmt(input.contract.issuedAt, locale)}  ·  ${t.status}: ${input.contract.status}`] });
  y = drawKeyValue(doc, left, y, width, [
    { label: `${t.buyer} — ${t.buyerSign}`, value: [input.buyer.orgName, input.buyer.name].filter(Boolean).join(" · ") || "—" },
    { label: `${t.provider} — ${t.providerSign}`, value: [input.provider.legalName, input.provider.displayName].filter(Boolean).join(" · ") || "—" },
    { label: t.contact, value: [input.buyer.email, input.provider.licenseNo ? `${t.license}: ${input.provider.licenseNo}` : null].filter(Boolean).join(" · ") || "—" },
    { label: t.emirate, value: `${input.request.emirateCode ?? "—"}${input.request.city ? " · " + input.request.city : ""}` },
  ], { font, rtl });
  y += 4;
  if (input.request.description) y = drawParagraph(doc, input.request.description, left, y, width, { font, size: 9, rtl, align: rtl ? "right" : "left" }).height + y + 4;
  if (input.buyer.address) y = drawParagraph(doc, `${t.address}: ${input.buyer.address}`, left, y, width, { font, size: 9, rtl, align: rtl ? "right" : "left" }).height + y + 4;
  const cols = [
    { key: "d", label: t.description, width: 0.5 },
    { key: "q", label: t.qty, width: 0.12, align: "end" as const },
    { key: "u", label: t.unitPrice, width: 0.16, align: "end" as const },
    { key: "t", label: t.tax, width: 0.08, align: "end" as const },
    { key: "l", label: t.lineTotal, width: 0.14, align: "end" as const },
  ];
  y = drawTable(doc, left, y, width, cols, input.items.map((i) => [i.description, i.quantity, Number(i.unitPrice).toFixed(2), Number(i.taxRatePct).toFixed(2), Number(i.lineTotal).toFixed(2)]), { font, rtl, zebra: true, size: 8.5 });
  if (input.changeOrders?.length) {
    y += 8;
    y = drawTable(doc, left, y, width, [{ key: "c", label: "#", width: 0.08 }, { key: "d", label: t.description, width: 0.64 }, { key: "p", label: t.grand, width: 0.28, align: "end" as const }], input.changeOrders.map((c) => [String(c.changeNo), c.description, Number(c.priceDelta).toFixed(2)]), { font, rtl, size: 8.5 });
  }
  y += 10;
  // the signed contract value plus approved changes, in decimals (F5): never re-added from rounded lines in floats
  const total = input.changeOrders?.length ? sumMoney([input.contract.total, ...input.changeOrders.map((c) => c.priceDelta)]) : round2(input.contract.total);
  y = drawKeyValue(doc, rtl ? left : left + width / 2, y, width / 2, [{ label: t.grand, value: money(input.contract.currency, total) }], { font, rtl, cols: 1, size: 11 });
  if (input.paymentStages?.length) {
    y += 10;
    y = drawParagraph(doc, locale === "ar" ? "خطة الدفعات المتفق عليها (مطالبة مستقلة لكل دفعة عند استحقاقها)" : "Agreed payment schedule (one claim per stage when it falls due)", left, y, width, { font, size: 10, bold: true, rtl, align: rtl ? "right" : "left" }).height + y + 4;
    y = drawTable(doc, left, y, width, [
      { key: "n", label: "#", width: 0.06 },
      { key: "l", label: locale === "ar" ? "الدفعة" : "Stage", width: 0.3 },
      { key: "w", label: locale === "ar" ? "تستحق" : "Due", width: 0.34 },
      { key: "p", label: "%", width: 0.1, align: "end" as const },
      { key: "a", label: t.grand, width: 0.2, align: "end" as const },
    ], input.paymentStages.map((x) => [String(x.seq), x.label, x.when, Number(x.pct).toFixed(2), Number(x.amount).toFixed(2)]), { font, rtl, zebra: true });
  }
  y += 10;
  y = drawParagraph(doc, t.contractTitle, left, y, width, { font, size: 10, bold: true, rtl, align: rtl ? "right" : "left" }).height + y;
  y = drawParagraph(doc, t.terms, left, y, width, { font, size: 8.5, color: "#64748B", rtl, align: rtl ? "right" : "left" }).height + y + 14;
  const half = (width - 16) / 2;
  const sigX = (i: number) => (rtl ? left + width - half - i * (half + 16) : left + i * (half + 16));
  for (let i = 0; i < 2; i++) {
    const isBuyer = (i === 0) === !rtl ? true : i === 0;
    const name = isBuyer ? input.buyer.name ?? input.buyer.orgName ?? t.buyerSign : input.provider.legalName ?? input.provider.displayName;
    const at = isBuyer ? input.contract.buyerSignedAt : input.contract.providerSignedAt;
    const x = sigX(i);
    const evidence = isBuyer ? input.signatures?.buyer : input.signatures?.provider;
    drawParagraph(doc, isBuyer ? t.buyerSign : t.providerSign, x, y, half, { font, size: 9, bold: true, rtl, align: rtl ? "right" : "left" });
    drawParagraph(doc, at ? `${evidence?.typedName ?? name} — ${t.signedAt} ${dateFmt(at, locale)}` : t.pending, x, y + 16, half, { font, size: 8.5, color: at ? "#0F766E" : "#94A3B8", rtl, align: rtl ? "right" : "left" });
    if (evidence) {
      drawParagraph(doc, `${t.signatureMethod}: ${t.typedAcceptance}`, x, y + 31, half, { font, size: 7.2, color: "#64748B", rtl, align: rtl ? "right" : "left" });
      drawParagraph(doc, `${t.signatureHash}: ${evidence.documentHash.slice(0, 24)}…`, x, y + 44, half, { font, size: 7.2, color: "#64748B", rtl, align: rtl ? "right" : "left" });
    }
    hr(doc, x, y + 12, half, "#94A3B8");
  }
  docFooters(ctx, t.footer);
  return finishDoc(doc);
}

export type InvoiceDocInput = {
  locale: DocLocale;
  invoice: { invoiceNo: string; type: "invoice" | "payment_claim" | "receipt" | "credit_note"; status: string; currency: string; subtotal: string; taxTotal: string; total: string; amountPaid: string; issuedAt?: Date | null; dueDate?: Date | null; notes?: string | null };
  items: Array<{ description: string; quantity: string; unitPrice: string; taxRatePct: string; lineTotal: string }>;
  projectNo?: string | null; requestNo?: string | null;
  buyer: { name?: string | null; orgName?: string | null };
  provider: { displayName: string; legalName?: string | null; licenseNo?: string | null };
  taxRule?: { nameEn?: string; nameAr?: string; rate?: string } | null;
};

export async function buildInvoicePdf(input: InvoiceDocInput, brand = "LabiBid") {
  const { locale } = input;
  const t = L[locale];
  const kind = input.invoice.type === "payment_claim" ? t.claim : input.invoice.type === "receipt" ? t.receipt : input.invoice.type === "credit_note" ? t.creditNote : t.invoice;
  const ctx = createDoc({ locale, brandName: brand, meta: { title: `${kind} ${input.invoice.invoiceNo}`, subject: input.projectNo ?? "" } });
  const { doc, font, rtl, width, left } = ctx;
  let y = docHeader(ctx, { title: kind, number: input.invoice.invoiceNo, subtitle: [input.projectNo && `${t.project}: ${input.projectNo}`, input.requestNo && `${t.request}: ${input.requestNo}`].filter(Boolean).join(" · "), meta: [`${t.date}: ${dateFmt(input.invoice.issuedAt ?? new Date(), locale)}  ·  ${t.status}: ${input.invoice.status}`] });
  y = drawKeyValue(doc, left, y, width, [
    { label: t.issuedBy, value: [input.provider.legalName, input.provider.displayName].filter(Boolean).join(" · ") || "—" },
    { label: `${t.buyer} (${t.paidTo})`, value: [input.buyer.orgName, input.buyer.name].filter(Boolean).join(" · ") || "—" },
    { label: t.dueDate, value: dateFmt(input.invoice.dueDate, locale) },
    { label: input.taxRule ? (locale === "ar" ? input.taxRule.nameAr ?? "ضريبة" : input.taxRule.nameEn ?? "Tax") : t.taxTotal, value: input.taxRule?.rate ? `${Number(input.taxRule.rate).toFixed(2)}%` : "—" },
  ], { font, rtl });
  y += 4;
  y = drawTable(doc, left, y, width, [{ key: "d", label: t.description, width: 0.5 }, { key: "q", label: t.qty, width: 0.1, align: "end" as const }, { key: "p", label: t.unitPrice, width: 0.14, align: "end" as const }, { key: "t", label: t.tax, width: 0.08, align: "end" as const }, { key: "l", label: t.lineTotal, width: 0.18, align: "end" as const }], input.items.map((i) => [i.description, i.quantity, Number(i.unitPrice).toFixed(2), Number(i.taxRatePct).toFixed(2), Number(i.lineTotal).toFixed(2)]), { font, rtl, zebra: true, size: 8.5 });
  y += 10;
  const rows: Array<[string, string]> = [[t.subtotal, money(input.invoice.currency, input.invoice.subtotal)], [t.taxTotal, money(input.invoice.currency, input.invoice.taxTotal)], [t.grand, money(input.invoice.currency, input.invoice.total)], [t.amountPaid, money(input.invoice.currency, input.invoice.amountPaid)], [t.balance, money(input.invoice.currency, (Number(input.invoice.total) - Number(input.invoice.amountPaid)).toFixed(2))]];
  const boxW = width * 0.5;
  const boxX = rtl ? left : left + width - boxW;
  for (const [k, v] of rows) y = drawKeyValue(doc, boxX, y, boxW, [{ label: k, value: v }], { font, rtl, cols: 1 });
  y += 8;
  y = drawParagraph(doc, t.invoiceNote, left, y, width, { font, size: 8.5, color: "#0F766E", rtl, align: rtl ? "right" : "left" }).height + y;
  if (input.invoice.notes) drawParagraph(doc, `${t.notes}: ${input.invoice.notes}`, left, y + 4, width, { font, size: 8.5, color: "#64748B", rtl, align: rtl ? "right" : "left" });
  docFooters(ctx, t.footer);
  return finishDoc(doc);
}

export type ReceiptDocInput = {
  locale: DocLocale;
  receipt: { receiptNo: string; type: string; status: string; createdAt: Date; notes?: string | null };
  project: { projectNo: string; title: string };
  requestNo: string;
  items: Array<{ title: string; status: string; amount?: string | null }>;
  buyer: { name?: string | null; orgName?: string | null };
  provider: { displayName: string; legalName?: string | null };
};

export async function buildReceiptPdf(input: ReceiptDocInput, brand = "LabiBid") {
  const { locale } = input;
  const t = L[locale];
  const ctx = createDoc({ locale, brandName: brand, meta: { title: `${t.receipt} ${input.receipt.receiptNo}` } });
  const { doc, font, rtl, width, left } = ctx;
  let y = docHeader(ctx, { title: t.receipt, number: input.receipt.receiptNo, subtitle: `${t.project}: ${input.project.projectNo} — ${input.project.title}`, meta: [`${t.request}: ${input.requestNo}  ·  ${t.date}: ${dateFmt(input.receipt.createdAt, locale)}  ·  ${input.receipt.status === "accepted" ? t.accepted : t.submitted}`] });
  y = drawKeyValue(doc, left, y, width, [
    { label: t.buyer, value: [input.buyer.orgName, input.buyer.name].filter(Boolean).join(" · ") || "—" },
    { label: t.provider, value: [input.provider.legalName, input.provider.displayName].filter(Boolean).join(" · ") || "—" },
  ], { font, rtl });
  y += 4;
  y = drawTable(doc, left, y, width, [{ key: "t", label: t.description, width: 0.64 }, { key: "s", label: t.status, width: 0.2 }, { key: "a", label: t.lineTotal, width: 0.16, align: "end" as const }], input.items.map((i) => [i.title, i.status, i.amount ? Number(i.amount).toFixed(2) : ""]), { font, rtl, zebra: true, size: 8.5 });
  if (input.receipt.notes) drawParagraph(doc, `${t.notes}: ${input.receipt.notes}`, left, y + 10, width, { font, size: 9, rtl, align: rtl ? "right" : "left" });
  docFooters(ctx, t.footer);
  return finishDoc(doc);
}
