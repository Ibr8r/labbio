import { useEffect, useRef, useState } from "react";
import { computeQuote, storedFeeSplit, sumMoney } from "@shared/money";
import { PaymentPlanEditor, PaymentPlanView } from "@/components/app/PaymentPlan";
import { samePlan, type PaymentPlan } from "@shared/paymentPlan";
import { useActingProvider } from "@/components/app/HeaderMenus";
import { Link, useLocation, useParams } from "wouter";
import { ArrowRight, Download, FileText, Paperclip, Save, Send, ShieldCheck } from "lucide-react";
import { toast } from "sonner";
import { useI18n } from "@/i18n";
import { useMe, providerBase } from "@/lib/me";
import { trpc } from "@/lib/trpc";
import { errMsg, fmtDateTime, fmtNum, toLocalInput } from "@/lib/format";
import { fileUrl } from "@/lib/upload";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { DataTable, type Column } from "@/components/app/DataTable";
import { ConfirmDialog, EmptyState, ErrorState, Field, FileUploader, KV, Money, Note, Num, PageHeader, PageSkeleton, PrivacyNote, Section, SimpleSelect, Spinner, StatusBadge, Tag } from "@/components/app/ui";
import { AuctionRulesNote, DeadlineCountdown, ModeBadge, UnavailableRequest, useProviderCatalog, PRICING_MODELS, type PricingModel, type ProviderRequest, type QuoteDraftInput, type QuoteDetail, type QuoteRow } from "./_shared";

type FormLine = { requestItemId: string; supplierProductId: string; description: string; quantity: string; unit: string; unitPrice: string; discountPct: string; taxRatePct: string };
type FormState = {
  pricingModel: PricingModel; taxInclusive: boolean; defaultTaxRatePct: string;
  transportFee: string; installationFee: string; transportTaxRatePct: string; installationTaxRatePct: string;
  timelineDays: string; warrantyMonths: string; validUntil: string; paymentTerms: string; paymentPlan: PaymentPlan | null; inclusions: string; exclusions: string; alternatives: string; notes: string;
  lines: FormLine[];
};
const blankForm = (): FormState => ({ pricingModel: "fixed", taxInclusive: false, defaultTaxRatePct: "0", transportFee: "0", installationFee: "0", transportTaxRatePct: "0", installationTaxRatePct: "0", timelineDays: "", warrantyMonths: "", validUntil: "", paymentTerms: "", paymentPlan: null, inclusions: "", exclusions: "", alternatives: "", notes: "", lines: [] });
const decimalInput = (value: string) => value.replace(/[٠-٩]/g, (n) => String("٠١٢٣٤٥٦٧٨٩".indexOf(n))).replace(/[۰-۹]/g, (n) => String("۰۱۲۳۴۵۶۷۸۹".indexOf(n))).replace(/[٫،]/g, ".").replace(/[,\s]/g, "");
const isDecimal = (value: string, max = 24) => value.length > 0 && value.length <= max && /^\d+(\.\d+)?$/.test(value) && Number.isFinite(Number(value));
const optionalInt = (value: string, max: number) => value === "" ? { valid: true, value: undefined } : { valid: /^\d+$/.test(value) && Number(value) <= max, value: Number(value) };
/** The editor's estimate uses the same money rules as the server (shared/money: decimals, per-line rates, inclusive or not): F6. */
function estimateEntered(form: FormState): { net: string; tax: string; total: string } | null {
  const fields = [form.transportFee || "0", form.installationFee || "0"];
  if (fields.some((f) => !isDecimal(f)) || !isDecimal(form.transportTaxRatePct || "0", 10) || !isDecimal(form.installationTaxRatePct || "0", 10)) return null;
  for (const line of form.lines) {
    if (!isDecimal(line.unitPrice) || !isDecimal(line.quantity) || Number(line.quantity) <= 0 || !isDecimal(line.discountPct || "0", 10) || Number(line.discountPct || 0) > 100 || !isDecimal(line.taxRatePct || "0", 10)) return null;
  }
  if (!form.lines.length) return null;
  try {
    const q = computeQuote({ items: form.lines.map((l) => ({ description: l.description || "-", quantity: l.quantity, unitPrice: l.unitPrice, discountPct: l.discountPct || "0", taxRatePct: l.taxRatePct || "0" })), transportFee: form.transportFee || "0", installationFee: form.installationFee || "0", transportTaxRatePct: form.transportTaxRatePct || "0", installationTaxRatePct: form.installationTaxRatePct || "0", taxInclusive: form.taxInclusive });
    return { net: sumMoney([q.subtotal, q.transportFeeNet, q.installationFeeNet]), tax: q.taxTotal, total: q.grandTotal };
  } catch { return null; }
}

/** A saved offer's fee rates: kept since F8; an older offer's single fee rate is read back from its fee tax. */
function savedFeeRates(saved: { transportFee?: string | null; installationFee?: string | null; taxTotal?: string | null; taxInclusive?: boolean | null; taxSnapshot?: unknown; items?: Array<{ taxAmount?: string | null }> } | null | undefined) {
  if (!saved) return { transport: "0", installation: "0" };
  const kept = (saved.taxSnapshot as { feeRates?: { transport?: string; installation?: string } } | null)?.feeRates;
  const trim = (v: string) => String(Number(v));
  if (kept) return { transport: trim(kept.transport ?? "0"), installation: trim(kept.installation ?? "0") };
  const split = storedFeeSplit({ transportFee: saved.transportFee ?? "0", installationFee: saved.installationFee ?? "0", taxTotal: saved.taxTotal ?? "0", taxInclusive: saved.taxInclusive }, sumMoney((saved.items ?? []).map((i) => i.taxAmount ?? "0")));
  if (split.tax.lte(0) || split.net.lte(0)) return { transport: "0", installation: "0" };
  const rate = split.tax.div(split.net).times(100).toDecimalPlaces(2).toString();
  return { transport: Number(saved.transportFee ?? 0) > 0 ? rate : "0", installation: Number(saved.installationFee ?? 0) > 0 ? rate : "0" };
}

export default function QuoteEditor() {
  const params = useParams<{ requestId: string }>();
  const requestId = params.requestId ?? "";
  const { t, L, locale } = useI18n();
  const [, nav] = useLocation();
  const me = useMe();
  const provider = useActingProvider();
  const catalog = useProviderCatalog();
  const requestQ = trpc.request.providerView.useQuery({ id: requestId }, { enabled: Boolean(requestId) && Boolean(provider), retry: false });
  const request = requestQ.data;
  const quoteId = request?.myQuoteId ?? "";
  const quoteQ = trpc.quote.detail.useQuery({ quotationId: quoteId }, { enabled: Boolean(quoteId), retry: false });
  const detail = quoteQ.data;
  const taxRules = trpc.catalog.taxRules.useQuery(undefined, { staleTime: 60_000 });
  const selectedTax = taxRules.data?.find((rule) => rule.countryCode === "AE");
  const snapshot = (detail?.taxSnapshot ?? null) as { defaultRatePct?: string; rate?: string; nameAr?: string; nameEn?: string; note?: string } | null;
  const defaultTaxRate = snapshot?.defaultRatePct ?? selectedTax?.rate ?? "0";
  const [form, setForm] = useState<FormState>(blankForm);
  const [attempted, setAttempted] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [savedTotals, setSavedTotals] = useState<{ grandTotal: string; taxTotal: string; subtotal: string } | null>(null);
  const [withdrawOpen, setWithdrawOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [reasonTouched, setReasonTouched] = useState(false);
  const initialized = useRef("");
  const utils = trpc.useUtils();
  const verified = provider?.verificationStatus === "verified";
  const open = request?.status === "published" && new Date(request.quotesDeadline).getTime() > Date.now();
  const [revising, setRevising] = useState(() => new URLSearchParams(window.location.search).get("revise") === "1");
  const revisable = Boolean(detail && request?.competitionMode !== "auction" && ["submitted", "revised", "shortlisted"].includes(detail.status));
  // MWV-N5: after a withdrawal a new offer may be made while the request takes offers (not in an auction)
  const reoffer = Boolean(detail && detail.status === "withdrawn" && request?.competitionMode !== "auction");
  const editable = (!quoteId || detail?.status === "draft" || reoffer || (revising && revisable));
  const canEdit = Boolean(editable && open && verified && provider?.status === "active" && !quoteQ.error);
  const pendingTax = !detail && taxRules.isLoading;
  const taxReady = Boolean(selectedTax || snapshot?.defaultRatePct || snapshot?.rate);
  const blockedReason = !editable ? L("العرض مُقدَّم للقراءة فقط في هذه الواجهة", "This offer is read-only in this view") : !open ? L("الطلب مغلق أو انتهى موعده", "The request is closed or its deadline has passed") : !verified ? t("pv.verifiedOnly") : provider?.status !== "active" ? L("حساب المزود موقوف", "Provider account is suspended") : quoteQ.error ? L("تعذر تحميل العرض المحفوظ", "The saved offer could not be loaded") : !taxReady && !taxRules.isLoading ? L("تعذر تحميل قواعد الضريبة", "Tax rules could not be loaded") : undefined;
  const auction = request?.competitionMode === "auction";
  const pricingLabel: Record<PricingModel, string> = {
    fixed: L("مبلغ مقطوع", "Fixed price"), hourly: L("بالساعة", "Hourly"), daily: L("باليوم", "Daily"), monthly: L("بالشهر", "Monthly"), unit_price: L("سعر الوحدة", "Unit price"), unit_rental: L("سعر التأجير", "Rental price"),
  };

  const save = trpc.quote.saveDraft.useMutation({
    onSuccess: async (result) => {
      setSavedTotals(result);
      toast.success(L("حُفظت المسودة وأعادت المنصة حساب المبالغ.", "Draft saved; the platform recalculated the totals."));
      await Promise.all([utils.request.providerView.invalidate(), utils.quote.detail.invalidate(), utils.quote.mine.invalidate(), utils.provider.dashboard.invalidate()]);
    },
    onError: (error) => toast.error(errMsg(error, t)),
  });
  const submit = trpc.quote.submit.useMutation({
    onError: (error) => toast.error(errMsg(error, t)),
    onSuccess: async () => {
      await Promise.all([utils.request.providerView.invalidate(), utils.quote.detail.invalidate(), utils.quote.mine.invalidate(), utils.provider.dashboard.invalidate()]);
    },
  });
  const withdraw = trpc.quote.withdraw.useMutation({
    onError: (error) => toast.error(errMsg(error, t)),
    onSuccess: async () => {
      toast.success(L("تم سحب العرض.", "Offer withdrawn."));
      setWithdrawOpen(false);
      await Promise.all([utils.request.providerView.invalidate(), utils.quote.detail.invalidate(), utils.quote.mine.invalidate(), utils.provider.dashboard.invalidate()]);
      nav(`${providerBase()}/quotes`);
    },
  });
  const revise = trpc.quote.submitRevision.useMutation({
    onError: (error) => toast.error(errMsg(error, t)),
    onSuccess: async () => {
      await Promise.all([utils.request.providerView.invalidate(), utils.quote.detail.invalidate(), utils.quote.mine.invalidate(), utils.provider.dashboard.invalidate()]);
    },
  });
  const busy = save.isPending || submit.isPending || withdraw.isPending || revise.isPending;

  useEffect(() => {
    if (!request || quoteQ.isLoading || quoteQ.error || taxRules.isLoading) return;
    const saved = quoteQ.data;
    // a withdrawn offer (MWV-N5) starts the new offer from its own prices and terms
    if (saved && saved.status !== "draft" && saved.status !== "withdrawn" && !revising) return;
    const key = `${saved?.id ?? request.id}:${revising}`;
    if (initialized.current === key) return;
    initialized.current = key;
    const tax = snapshot?.defaultRatePct ?? selectedTax?.rate ?? "0";
    setForm({
      ...blankForm(), pricingModel: saved?.pricingModel ?? (request.requestType === "rental" ? "unit_rental" : request.requestType === "supply" ? "unit_price" : "fixed"),
      taxInclusive: (saved as { taxInclusive?: boolean } | null | undefined)?.taxInclusive ?? false, defaultTaxRatePct: tax,
      transportFee: saved?.transportFee ?? "0", installationFee: saved?.installationFee ?? "0",
      // a fee not priced yet starts at the offer's own tax rate, like its lines (RC-6)
      transportTaxRatePct: Number(saved?.transportFee ?? 0) > 0 ? savedFeeRates(saved as never).transport : tax, installationTaxRatePct: Number(saved?.installationFee ?? 0) > 0 ? savedFeeRates(saved as never).installation : tax,
      timelineDays: saved?.timelineDays == null ? "" : String(saved.timelineDays), warrantyMonths: saved?.warrantyMonths == null ? "" : String(saved.warrantyMonths),
      validUntil: toLocalInput(saved?.validUntil), paymentTerms: saved?.paymentTerms ?? request.paymentTerms ?? "", paymentPlan: saved ? ((saved as { paymentPlan?: PaymentPlan | null }).paymentPlan ?? null) : ((request.paymentPlan as PaymentPlan | null) ?? null), inclusions: saved?.inclusions ?? "", exclusions: saved?.exclusions ?? "", alternatives: saved?.alternatives ?? "", notes: saved?.notes ?? "",
      lines: request.items.map((item, index) => {
        const line = saved?.items.find((candidate) => candidate.requestItemId === item.id) ?? saved?.items[index];
        return { requestItemId: item.id, supplierProductId: (line as { supplierProductId?: string | null } | undefined)?.supplierProductId ?? "", description: item.description, quantity: item.quantity, unit: item.unit ?? "", unitPrice: line?.unitPrice ?? "", discountPct: line?.discountPct ?? "0", taxRatePct: line?.taxRatePct ?? tax };
      }),
    });
    setAttempted(false);
  }, [request?.id, quoteId, quoteQ.isLoading, quoteQ.error, quoteQ.data, taxRules.isLoading, selectedTax?.rate, revising]);

  // Merchants can link each priced line to one of their catalog products: price and tax come from the catalog (quantity breaks included).
  const myProducts = trpc.supplier.catalogForQuote.useQuery(undefined, { enabled: Boolean(me.data?.capabilities?.canSupply), retry: false });
  const pickProduct = (index: number, productId: string) => {
    const product = myProducts.data?.find((p) => p.id === productId);
    setForm((current) => ({ ...current, lines: current.lines.map((line, i) => {
      if (i !== index) return line;
      if (!product) return { ...line, supplierProductId: "" };
      const q = Number(line.quantity) || 0;
      const tier = [...product.tiers].filter((x) => Number(x.minQty) <= q).sort((a, b) => Number(b.minQty) - Number(a.minQty))[0];
      const price = tier?.unitPrice ?? product.price;
      return { ...line, supplierProductId: product.id, unitPrice: price ? String(Number(price)) : line.unitPrice, taxRatePct: product.taxRatePct ? String(Number(product.taxRatePct)) : line.taxRatePct };
    }) }));
  };
  /** The catalog's own price for a linked line at its quantity (quantity breaks applied), or null. */
  const catalogPriceOf = (line: FormLine) => {
    const product = line.supplierProductId ? myProducts.data?.find((p) => p.id === line.supplierProductId) : undefined;
    if (!product) return null;
    const q = Number(line.quantity) || 0;
    const tier = [...product.tiers].filter((x) => Number(x.minQty) <= q).sort((a, b) => Number(b.minQty) - Number(a.minQty))[0];
    const price = tier?.unitPrice ?? product.price;
    return price == null ? null : Number(price);
  };
  const setLine = (index: number, patch: Partial<FormLine>) => setForm((current) => ({ ...current, lines: current.lines.map((line, i) => i === index ? { ...line, ...patch } : line) }));
  const update = <K extends Exclude<keyof FormState, "lines">>(key: K, value: FormState[K]) => setForm((current) => ({ ...current, [key]: value }));
  const timeline = optionalInt(form.timelineDays, 3650);
  const warranty = optionalInt(form.warrantyMonths, 120);
  const validDate = form.validUntil ? new Date(form.validUntil) : undefined;
  const validUntilInvalid = Boolean(form.validUntil && (!validDate || !Number.isFinite(validDate.getTime())));
  const estimate = estimateEntered(form);
  // the agreed payment schedule: fixed in auctions and tenders, otherwise the provider keeps the buyer's or proposes another
  const buyerPlan = (request?.paymentPlan as PaymentPlan | null | undefined) ?? null;
  const planFixed = request?.competitionMode === "auction" || Boolean((request as { isTender?: boolean } | undefined)?.isTender);
  const planItems = (request?.items ?? []).map((it) => ({ itemNo: (it as { itemNo: number }).itemNo, description: it.description }));
  const planTotal = savedTotals?.grandTotal ?? detail?.grandTotal ?? null;

  function lineError(line: FormLine, field: "unitPrice" | "discountPct" | "taxRatePct"): string | null {
    const value = line[field];
    if (field === "unitPrice" && !value) return attempted ? L("أدخل سعر الوحدة. يُقبل الصفر لبند مجاني ما دام إجمالي العرض أكبر من صفر.", "Enter a unit price. Zero is allowed for a free line as long as the offer total is above zero.") : null;
    if (value === "" && field === "taxRatePct") return null;
    if (!isDecimal(value || "0", field === "unitPrice" ? 24 : 10)) return L("استخدم رقماً غير سالب بالنقطة العشرية، بدون رموز أو مسافات.", "Use a non-negative number with a decimal point, without symbols or spaces.");
    if (field === "discountPct" && Number(value || 0) > 100) return L("الخصم يجب أن يكون بين 0 و100.", "Discount must be between 0 and 100.");
    return null;
  }
  function validateForm(): boolean {
    const invalid = form.lines.some((line) => !line.unitPrice || !isDecimal(line.quantity) || Number(line.quantity) <= 0 || lineError(line, "unitPrice") || lineError(line, "discountPct") || lineError(line, "taxRatePct"))
      || !isDecimal(form.defaultTaxRatePct || "0", 10) || !isDecimal(form.transportFee || "0") || !isDecimal(form.installationFee || "0")
      || !isDecimal(form.transportTaxRatePct || "0", 10) || !isDecimal(form.installationTaxRatePct || "0", 10)
      || !timeline.valid || !warranty.valid || validUntilInvalid || form.paymentTerms.length > 400
      || form.inclusions.length > 4000 || form.exclusions.length > 4000 || form.alternatives.length > 4000 || form.notes.length > 4000;
    if (invalid) { toast.error(L("راجع الحقول والأسعار قبل المتابعة. استخدم أرقاماً صحيحة وأزِل أي نص من حقول الأسعار.", "Review fields and prices before continuing. Use valid numbers and remove text from numeric fields.")); return false; }
    return true;
  }
  function payload(): QuoteDraftInput {
    return {
      requestId, pricingModel: form.pricingModel, taxInclusive: form.taxInclusive, defaultTaxRatePct: form.defaultTaxRatePct || "0",
      transportFee: form.transportFee || "0", installationFee: form.installationFee || "0",
      transportTaxRatePct: form.transportTaxRatePct || undefined, installationTaxRatePct: form.installationTaxRatePct || undefined,
      timelineDays: timeline.value, warrantyMonths: warranty.value, validUntil: validDate, paymentTerms: form.paymentTerms.trim() || undefined,
      ...(planFixed ? {} : { paymentPlan: form.paymentPlan }),
      inclusions: form.inclusions.trim() || undefined, exclusions: form.exclusions.trim() || undefined, alternatives: form.alternatives.trim() || undefined, notes: form.notes.trim() || undefined,
      items: form.lines.map((line) => ({ requestItemId: line.requestItemId, supplierProductId: line.supplierProductId || undefined, description: line.description, quantity: line.quantity, unit: line.unit || undefined, unitPrice: line.unitPrice, discountPct: line.discountPct || "0", taxRatePct: line.taxRatePct || form.defaultTaxRatePct || "0" })),
    };
  }
  async function saveOnly() {
    setAttempted(true);
    if (!canEdit || !taxReady || !validateForm()) return;
    try { await save.mutateAsync(payload()); } catch { /* Mutation error is surfaced by its onError toast. */ }
  }
  async function submitOffer() {
    setAttempted(true);
    if (!canEdit || !taxReady || !validateForm()) { setConfirmOpen(false); return; }
    try {
      if (revising) {
        const result = await revise.mutateAsync({ ...payload(), confirmAccuracy: true });
        setConfirmOpen(false);
        setRevising(false);
        toast.success(L(`أُرسل التعديل للعميل كإصدار رقم ${result.version}.`, `Your revision was sent to the buyer as version ${result.version}.`));
        return;
      }
      const saved = await save.mutateAsync(payload());
      await submit.mutateAsync({ quotationId: saved.id, confirmAccuracy: true });
      setConfirmOpen(false);
      toast.success(auction ? L("حُفظ عرضك الأولي. يمكنك الآن الدخول إلى غرفة المزاد.", "Your initial offer is saved. You can now enter the auction room.") : L("تم إرسال عرضك بنجاح.", "Your offer was submitted successfully."));
      nav(auction ? `${providerBase()}/auctions?request=${requestId}` : `${providerBase()}/quotes`);
    } catch { setConfirmOpen(false); }
  }
  const moneyValid = (field: "defaultTaxRatePct" | "transportFee" | "installationFee" | "transportTaxRatePct" | "installationTaxRatePct") => isDecimal(form[field] || "0", field === "defaultTaxRatePct" || field.endsWith("TaxRatePct") ? 10 : 24);
  const feeTaxUnknown = detail?.status === "draft" && (Number(detail.transportFee) > 0 || Number(detail.installationFee) > 0);
  const readOnlyColumns: Column<NonNullable<QuoteDetail>["items"][number]>[] = [
    { key: "description", header: L("البند", "Item"), searchValue: (line) => line.description, cell: (line) => <div><p>{line.description}</p><p className="mt-1 text-xs text-muted-foreground"><Num>{line.quantity}</Num> {line.unit}</p></div> },
    { key: "unitPrice", header: L("سعر الوحدة", "Unit price"), cell: (line) => <Money value={line.unitPrice} currency={detail?.currency} /> },
    { key: "tax", header: t("m.tax"), cell: (line) => <><Num>{line.taxRatePct}</Num>%</> },
    { key: "total", header: t("m.total"), cell: (line) => <Money value={line.lineTotal} currency={detail?.currency} /> },
  ];

  if (requestQ.isLoading || !me.data) return <><PageHeader title={L("إعداد العرض", "Prepare offer")} /><PageSkeleton /></>;
  if (requestQ.error) return <><PageHeader title={L("إعداد العرض", "Prepare offer")} /><ErrorState error={requestQ.error} onRetry={() => void requestQ.refetch()} /></>;
  if (!request) return <UnavailableRequest />;
  if (quoteQ.isLoading || pendingTax) return <><PageHeader title={request.title} /><PageSkeleton /></>;
  if (quoteQ.error) return <><PageHeader title={request.title} /><ErrorState error={quoteQ.error} onRetry={() => void quoteQ.refetch()} /></>;

  return (
    <div className="space-y-6">
      <PageHeader back={<Button variant="ghost" size="sm" asChild><Link href={`${providerBase()}/opportunities/${requestId}`}>{t("a.back")}</Link></Button>} title={revising ? L("تعديل عرضك المُقدَّم", "Revise your submitted offer") : reoffer ? L("قدّم عرضاً جديداً بعد السحب", "Make a new offer after withdrawing") : detail?.status === "draft" ? L("متابعة المسودة", "Continue draft") : auction && !quoteId ? L("عرضك الأولي للمزاد", "Your initial auction offer") : L("قدّم عرضك", "Submit your offer")} subtitle={<div className="flex flex-wrap items-center gap-2"><span>{request.title}</span><ModeBadge mode={request.competitionMode} />{detail && <StatusBadge kind="quote" status={detail.status} />}</div>} />
      <Section title={L("نطاق الطلب", "Request scope")}><KV items={[
        { k: L("رقم الطلب", "Request no."), v: <Num>{request.requestNo}</Num> },
        { k: L("آخر موعد للعروض", "Offer deadline"), v: <DeadlineCountdown to={request.quotesDeadline} active={request.status === "published"} /> },
        { k: L("التصنيف", "Category"), v: catalog.categoryName(request.categoryId) },
        { k: L("المنطقة", "Location"), v: [catalog.regionName(request.emirateCode), request.city, request.area].filter(Boolean).join(" · ") },
      ]} /></Section>
      <PrivacyNote>{L("لا تدرج اسم نشاطك أو بريدك أو هاتفك في وصف العرض أو الملاحظات قبل الترسية. ترفض المنصة النصوص التي تكشف هويتك.", "Do not include your business name, email or phone in offer text before award. The platform rejects text that exposes your identity.")}</PrivacyNote>
      {auction && <><AuctionRulesNote auction={request.auction} /><Note tone="info">{L("العرض الأولي اختياري: يمكنك الدخول إلى غرفة المزاد والمزايدة مباشرة. تُحدَّث قيمة العرض عند اعتماد مزايدتك. المزايدة مقدار إجمالي بالعملة المعلنة، وضريبتها تُحسم وفق قواعد الترسية.", "An initial offer is optional: you can enter the auction room and bid directly. Your offer amount is updated when a bid is confirmed. Bids are total amounts in the announced currency, with tax treatment pending the award rules.")}</Note></>}
      {!verified && <Note tone="warn" title={t("pv.verifiedOnly")}><Button asChild variant="outline" size="sm"><Link href={`${providerBase()}/verification`}><ShieldCheck className="size-4" aria-hidden />{t("nav.verification")}</Link></Button></Note>}
      {taxRules.error && <ErrorState error={taxRules.error} onRetry={() => void taxRules.refetch()} />}
      {catalog.error && <ErrorState error={catalog.error} onRetry={catalog.retry} />}

      {reoffer && open && <Note>{L("سحبت عرضك السابق. يمكنك تقديم عرض جديد حتى موعد إغلاق العروض، ويبقى السحب في سجل العرض.", "You withdrew your previous offer. You can make a new one until the offers deadline; the withdrawal stays in the offer's history.")}</Note>}
      {!canEdit ? <>
        {blockedReason && <Note tone="warn">{blockedReason}</Note>}
        {detail ? <Section title={L("العرض المحفوظ", "Saved offer")} description={L("هذه الواجهة لا تعدّل عرضاً مُقدَّماً مباشرة. تُعرض الأسعار والشروط التي سجّلتها المنصة.", "This view does not directly edit a submitted offer. Prices and terms recorded by the platform are shown here.")}>
          <KV items={[
            { k: L("رقم العرض", "Quote no."), v: <Num>{detail.quoteNo}</Num> }, { k: L("الاسم المستعار", "Alias"), v: <Tag tone="teal">{L("مقدم الخدمة", "Provider")} <Num>{detail.alias}</Num></Tag> },
            { k: L("تاريخ التقديم", "Submitted"), v: fmtDateTime(detail.submittedAt, locale) }, { k: L("صالح حتى", "Valid until"), v: detail.validUntil ? fmtDateTime(detail.validUntil, locale) : "—" },
            { k: t("m.subtotal"), v: <Money value={detail.subtotal} currency={detail.currency} /> }, { k: t("m.tax"), v: <Money value={detail.taxTotal} currency={detail.currency} /> }, { k: t("m.total"), v: <Money value={detail.grandTotal} currency={detail.currency} className="font-semibold" /> },
          ]} />
          <DataTable className="mt-4" data={detail.items} columns={readOnlyColumns} rowKey={(line) => line.id} initialPageSize={25} />
          {detail.attachments && detail.attachments.length > 0 && (
            <div className="mt-5 space-y-2">
              <p className="text-sm font-semibold">{L("مرفقات العرض الخاصة", "Private offer attachments")}</p>
              <div className="divide-y divide-border rounded-xl border border-border">
                {detail.attachments.map((att) => (
                  <div key={att.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 text-sm">
                    <div className="flex min-w-0 items-center gap-2">
                      <Paperclip className="size-4 shrink-0 text-teal" aria-hidden />
                      <span className="truncate font-medium">{att.displayName}</span>
                      <span className="num text-xs text-muted-foreground">{fmtNum(Math.max(1, Math.round(att.size / 1024)))} KB</span>
                    </div>
                    <Button asChild variant="outline" size="sm">
                      <a href={fileUrl(att.id)} target="_blank" rel="noopener noreferrer"><Download className="size-4" aria-hidden />{L("تنزيل", "Download")}</a>
                    </Button>
                  </div>
                ))}
              </div>
            </div>
          )}
        </Section> : <EmptyState title={L("إعداد العرض غير متاح حالياً", "Offer preparation is not currently available")} hint={blockedReason} action={<Button asChild variant="outline"><Link href={`${providerBase()}/opportunities`}>{t("nav.opportunities")}</Link></Button>} />}
        {detail?.needsReconfirmation && <Note tone="warn">{L("تغيّر الطلب بعد تقديم عرضك؛ يلزم إعادة تأكيد الشروط قبل الاعتماد.", "The request changed after your submission; re-confirm the terms before acceptance.")}</Note>}
        <div className="flex flex-wrap gap-2"><Button asChild variant="outline"><Link href={detail ? `${providerBase()}/quotes?quote=${detail.id}` : `${providerBase()}/quotes`}>{t("nav.quotes")}</Link></Button>{auction && <Button asChild><Link href={`${providerBase()}/auctions?request=${requestId}`}>{L("غرفة المزاد", "Auction room")}<ArrowRight className="size-4 rtl:rotate-180" /></Link></Button>}{revisable && open && verified && <Button onClick={() => setRevising(true)} disabled={busy} data-testid="revise-offer"><Save className="size-4" aria-hidden />{L("تعديل العرض وإعادة إرساله", "Revise and resend offer")}</Button>}{detail && !auction && ["submitted", "revised", "shortlisted"].includes(detail.status) && <Button variant="outline" className="text-destructive" onClick={() => { setReason(""); setReasonTouched(false); setWithdrawOpen(true); }} disabled={busy}>{L("سحب العرض", "Withdraw offer")}</Button>}</div>
      </> : <form onSubmit={(event) => { event.preventDefault(); void saveOnly(); }} className="space-y-5">
        <Section title={L("نموذج العرض ومعاملة الضريبة", "Offer model and tax treatment")} description={L("الضريبة والخصومات تُحسب على مستوى كل بند؛ لا يوجد خصم إجمالي منفصل في المنصة حالياً.", "Taxes and discounts are calculated per line; there is no separate global discount field.")}>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={L("نموذج التسعير", "Pricing model")} htmlFor="quote-pricing-model" required><SimpleSelect id="quote-pricing-model" value={form.pricingModel} onChange={(v) => update("pricingModel", v as PricingModel)} options={PRICING_MODELS.map((model) => ({ value: model, label: pricingLabel[model] }))} ariaLabel={L("نموذج التسعير", "Pricing model")} /></Field>
            <Field label={L("معاملة الضريبة", "Tax treatment")} htmlFor="quote-tax-treatment" hint={L("يُطبّق هذا الاختيار على جميع البنود؛ نسبة الضريبة قابلة للتعديل لكل بند.", "This choice applies to all lines; the tax percentage can be changed per line.")} required><SimpleSelect id="quote-tax-treatment" value={form.taxInclusive ? "inclusive" : "exclusive"} onChange={(v) => update("taxInclusive", v === "inclusive")} options={[{ value: "exclusive", label: t("m.taxExcl") }, { value: "inclusive", label: t("m.taxIncl") }]} ariaLabel={L("معاملة الضريبة لكل البنود", "Tax treatment for all lines")} /></Field>
            <Field label={L("نسبة الضريبة الافتراضية (%)", "Default tax rate (%)")} htmlFor="quote-default-tax" required hint={snapshot ? L("تُحفظ قواعد الضريبة وقت حساب العرض.", "Tax rules are snapshotted by the platform when calculating the offer.") : t("m.taxNote")} error={moneyValid("defaultTaxRatePct") ? null : L("أدخل نسبة غير سالبة، مثل 5 أو 0.", "Enter a non-negative rate, such as 5 or 0.")}><Input id="quote-default-tax" className="num text-start" dir="ltr" inputMode="decimal" value={form.defaultTaxRatePct} onChange={(e) => update("defaultTaxRatePct", decimalInput(e.target.value))} maxLength={10} required /></Field>
            <div className="self-center rounded-lg border border-border bg-muted/40 p-3"><p className="text-sm font-medium">{selectedTax ? (locale === "ar" ? selectedTax.nameAr : selectedTax.nameEn) : snapshot ? (locale === "ar" ? snapshot.nameAr : snapshot.nameEn) ?? L("قواعد ضريبة محفوظة في العرض", "Tax rules saved with the offer") : L("قواعد الضريبة غير متاحة", "Tax rules unavailable")}</p><p className="mt-1 text-xs text-muted-foreground">{L("الضريبة تأتي من قواعد الضريبة المهيأة وليست نسبة ثابتة في الواجهة.", "Tax comes from configured tax rules, not a hard-coded rate in the interface.")}</p></div>
          </div>
        </Section>
        <Section title={L("بنود التسعير", "Priced items")} description={L("أدخل سعر الوحدة بالأرقام. لا يمكن تغيير الكميات أو مواصفات الطلب من العرض.", "Enter unit prices as numbers. Request quantities and specifications cannot be changed by the offer.")}>
          <div className="space-y-4">{form.lines.map((line, index) => <div key={line.requestItemId} className="rounded-xl border border-border bg-muted/20 p-4">
            <div className="mb-4 flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between"><div><p className="text-sm font-semibold"><Num>{index + 1}.</Num> {line.description}</p><p className="mt-1 text-xs text-muted-foreground">{L("الكمية:", "Quantity:")} <Num>{line.quantity}</Num> {line.unit}</p></div><Tag>{L("بند الطلب", "Request item")}</Tag></div>
            {Boolean(myProducts.data?.length) && <Field className="mb-4" label={L("ربط بمنتج من الكتالوج", "Link a catalog product")} htmlFor={`quote-product-${line.requestItemId}`} hint={L("يُملأ السعر والضريبة من الكتالوج (مع شرائح الكمية). المنتج لا يظهر للمشتري ولا يكشف هويتك.", "Price and tax are filled from your catalog (with quantity breaks). The buyer does not see the product link and it does not reveal your identity.")}><SimpleSelect id={`quote-product-${line.requestItemId}`} value={line.supplierProductId} onChange={(v) => pickProduct(index, v)} disabled={busy} options={[{ value: "", label: L("— بدون ربط —", "— Not linked —") }, ...(myProducts.data ?? []).map((p) => ({ value: p.id, label: `${p.sku ? `${p.sku} · ` : ""}${p.name}${p.price ? ` · ${Number(p.price)}` : ""} (${L("متاح", "avail.")} ${Number(p.available)})` }))]} /></Field>}
            <div className="grid gap-4 sm:grid-cols-3">
              <Field label={L("سعر الوحدة", "Unit price")} htmlFor={`quote-unit-${line.requestItemId}`} required error={lineError(line, "unitPrice")} hint={(() => { const cp = catalogPriceOf(line); const up = Number(line.unitPrice); if (cp == null || !line.unitPrice || Number.isNaN(up)) return undefined; const diff = cp > 0 ? Math.round(((cp - up) / cp) * 1000) / 10 : 0; return <span data-testid="catalog-price-hint">{L("سعر الكتالوج", "Catalog price")}: <span className="num">{cp.toLocaleString("en-US")}</span>{diff > 0 ? L(` · سعرك أقل بـ ${diff}%`, ` · your price is ${diff}% lower`) : diff < 0 ? L(` · سعرك أعلى بـ ${-diff}%`, ` · your price is ${-diff}% higher`) : ""}. {L("يُحفظ السعران: سعر الكتالوج والسعر المعروض.", "Both are kept: the catalog price and the price offered.")}</span>; })()}><Input id={`quote-unit-${line.requestItemId}`} className="num text-start" dir="ltr" inputMode="decimal" value={line.unitPrice} maxLength={24} required onChange={(e) => setLine(index, { unitPrice: decimalInput(e.target.value) })} disabled={busy} /></Field>
              <Field label={L("خصم البند (%)", "Item discount (%)")} htmlFor={`quote-discount-${line.requestItemId}`} error={lineError(line, "discountPct")} hint={L("من 0 إلى 100.", "Between 0 and 100.")}><Input id={`quote-discount-${line.requestItemId}`} className="num text-start" dir="ltr" inputMode="decimal" value={line.discountPct} maxLength={10} onChange={(e) => setLine(index, { discountPct: decimalInput(e.target.value) })} disabled={busy} /></Field>
              <Field label={L("نسبة ضريبة البند (%)", "Item tax rate (%)")} htmlFor={`quote-line-tax-${line.requestItemId}`} error={lineError(line, "taxRatePct")} hint={L("تخص نسبة الضريبة لهذا البند فقط.", "Overrides the tax percentage for this line only.")}><Input id={`quote-line-tax-${line.requestItemId}`} className="num text-start" dir="ltr" inputMode="decimal" value={line.taxRatePct} maxLength={10} onChange={(e) => setLine(index, { taxRatePct: decimalInput(e.target.value) })} disabled={busy} /></Field>
            </div>
          </div>)}</div>
        </Section>
        <Section title={L("الرسوم والتسليم والصلاحية", "Fees, delivery and validity")}>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            <Field label={t("m.transport")} htmlFor="quote-transport" error={moneyValid("transportFee") ? null : L("أدخل مبلغاً غير سالب.", "Enter a non-negative amount.")}><Input id="quote-transport" className="num text-start" dir="ltr" inputMode="decimal" value={form.transportFee} maxLength={24} onChange={(e) => update("transportFee", decimalInput(e.target.value))} disabled={busy} /></Field>
            <Field label={L("ضريبة النقل (%)", "Transport tax rate (%)")} htmlFor="quote-transport-tax" hint={L("فارغ يعني 0% للرسوم.", "Empty means a 0% rate for the fee.")} error={moneyValid("transportTaxRatePct") ? null : L("أدخل نسبة صحيحة.", "Enter a valid rate.")}><Input id="quote-transport-tax" className="num text-start" dir="ltr" inputMode="decimal" value={form.transportTaxRatePct} maxLength={10} onChange={(e) => update("transportTaxRatePct", decimalInput(e.target.value))} disabled={busy} /></Field>
            <Field label={t("m.installation")} htmlFor="quote-installation" error={moneyValid("installationFee") ? null : L("أدخل مبلغاً غير سالب.", "Enter a non-negative amount.")}><Input id="quote-installation" className="num text-start" dir="ltr" inputMode="decimal" value={form.installationFee} maxLength={24} onChange={(e) => update("installationFee", decimalInput(e.target.value))} disabled={busy} /></Field>
            <Field label={L("ضريبة التركيب (%)", "Installation tax rate (%)")} htmlFor="quote-installation-tax" hint={L("فارغ يعني 0% للرسوم.", "Empty means a 0% rate for the fee.")} error={moneyValid("installationTaxRatePct") ? null : L("أدخل نسبة صحيحة.", "Enter a valid rate.")}><Input id="quote-installation-tax" className="num text-start" dir="ltr" inputMode="decimal" value={form.installationTaxRatePct} maxLength={10} onChange={(e) => update("installationTaxRatePct", decimalInput(e.target.value))} disabled={busy} /></Field>
            <Field label={L("مدة التنفيذ (أيام)", "Delivery timeline (days)")} htmlFor="quote-timeline" error={!timeline.valid ? L("أدخل عدداً صحيحاً من 0 إلى 3650.", "Enter an integer from 0 to 3650.") : null}><Input id="quote-timeline" type="text" className="num text-start" dir="ltr" inputMode="numeric" value={form.timelineDays} maxLength={4} onChange={(e) => update("timelineDays", decimalInput(e.target.value))} disabled={busy} /></Field>
            <Field label={L("الضمان (أشهر)", "Warranty (months)")} htmlFor="quote-warranty" error={!warranty.valid ? L("أدخل عدداً صحيحاً من 0 إلى 120.", "Enter an integer from 0 to 120.") : null}><Input id="quote-warranty" type="text" className="num text-start" dir="ltr" inputMode="numeric" value={form.warrantyMonths} maxLength={3} onChange={(e) => update("warrantyMonths", decimalInput(e.target.value))} disabled={busy} /></Field>
            <Field label={L("العرض صالح حتى", "Offer valid until")} htmlFor="quote-valid-until" error={validUntilInvalid ? L("أدخل تاريخاً ووقتاً صحيحين.", "Enter a valid date and time.") : null} hint={L("إذا تركت الحقل فارغاً، تضع المنصة صلاحية عند الإرسال.", "If left empty, the platform sets a validity period on submission.")}><Input id="quote-valid-until" type="datetime-local" className="num text-start" dir="ltr" value={form.validUntil} onChange={(e) => update("validUntil", e.target.value)} disabled={busy} /></Field>
          </div>
          {feeTaxUnknown && <Note tone="warn" className="mt-4">{L("تفاصيل العرض لا تعيد نسب ضريبة النقل والتركيب السابقة. أُعيد ضبط نسب الرسوم إلى 0%؛ راجعها قبل الحفظ إذا كان للرسوم ضريبة.", "Offer details do not return the previous transport or installation tax overrides. Fee rates have been reset to 0%; review them before saving if those fees were taxed.")}</Note>}
        </Section>
        <Section title={L("شروط العرض والملاحظات", "Offer terms and notes")}>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={L("شروط الدفع", "Payment terms")} htmlFor="quote-payment-terms" className="sm:col-span-2"><Textarea id="quote-payment-terms" value={form.paymentTerms} maxLength={400} rows={2} onChange={(e) => update("paymentTerms", e.target.value)} disabled={busy} /></Field>
            <Field label={L("خطة الدفعات", "Payment schedule")} className="sm:col-span-2" hint={planFixed ? undefined : samePlan(form.paymentPlan, buyerPlan) ? L("مطابقة لخطة المشتري.", "Same as the buyer's plan.") : L("تختلف عن خطة المشتري؛ سيرى المشتري الفرق عند المقارنة.", "Differs from the buyer's plan; the buyer sees the difference when comparing.")}>
              {planFixed ? <div className="space-y-2" data-testid="quote-plan-fixed"><Note tone="info">{L("خطة الدفعات جزء من شروط هذا الطلب المعلنة، والتنافس على السعر فقط.", "The payment schedule is part of this request's announced terms; you compete on price only.")}</Note><PaymentPlanView plan={buyerPlan} items={planItems} total={planTotal} currency={request.currency} /></div>
                : <><div className="mb-2 flex flex-wrap items-center gap-2 text-sm"><span className="text-muted-foreground">{L("خطة المشتري:", "Buyer's plan:")}</span>{buyerPlan ? <Button type="button" size="sm" variant="ghost" className="h-7" disabled={busy} onClick={() => update("paymentPlan", buyerPlan)} data-testid="quote-plan-accept">{L("اعتماد خطة المشتري", "Use the buyer's plan")}</Button> : <span>{L("دفعة واحدة", "Single payment")}</span>}</div>
                <PaymentPlanEditor idPrefix="quote-plan" mode="offer" value={form.paymentPlan} onChange={(v) => update("paymentPlan", v)} items={planItems} total={planTotal} currency={request.currency} />
                {!planTotal && <p className="mt-1 text-xs text-muted-foreground">{L("احفظ المسودة أولاً لتظهر مبالغ الدفعات ويمكنك إدخالها بالمبالغ.", "Save the draft first to see stage amounts and to enter them as amounts.")}</p>}</>}
            </Field>
            <Field label={L("ما يشمله العرض", "Inclusions")} htmlFor="quote-inclusions"><Textarea id="quote-inclusions" value={form.inclusions} maxLength={4000} rows={4} onChange={(e) => update("inclusions", e.target.value)} disabled={busy} /></Field>
            <Field label={L("المستثنى من العرض", "Exclusions")} htmlFor="quote-exclusions"><Textarea id="quote-exclusions" value={form.exclusions} maxLength={4000} rows={4} onChange={(e) => update("exclusions", e.target.value)} disabled={busy} /></Field>
            <Field label={L("البدائل المقترحة", "Proposed alternatives")} htmlFor="quote-alternatives" hint={L("اذكر البدائل بوضوح وبأسمائها الفنية، دون بيانات تواصل.", "Describe alternatives clearly using technical names, without contact details.")}><Textarea id="quote-alternatives" value={form.alternatives} maxLength={4000} rows={3} onChange={(e) => update("alternatives", e.target.value)} disabled={busy} /></Field>
            <Field label={L("ملاحظات إضافية", "Additional notes")} htmlFor="quote-notes"><Textarea id="quote-notes" value={form.notes} maxLength={4000} rows={3} onChange={(e) => update("notes", e.target.value)} disabled={busy} /></Field>
          </div>
        </Section>
        <Section title={L("المبالغ المحسوبة", "Calculated totals")} description={L("تظهر المبالغ الرسمية بعد الحفظ، وليست حساباً في المتصفح.", "Official amounts appear after saving; they are not calculated by the browser.")}>
          <div className="rounded-xl border border-dashed border-border bg-muted/30 p-4">
            <p className="text-sm font-semibold">{L("تقدير أولي — تعيد المنصة الحساب", "Estimate — the platform recomputes")}</p><p className="mt-1 text-xs text-muted-foreground">{L("مجموع الأسعار والرسوم كما أُدخلت، بعد خصومات البنود وقبل تطبيق معاملة الضريبة. التقريب والضريبة النهائية تحددهما المنصة لكل بند.", "The entered prices and fees after line discounts, before tax treatment. Final rounding and tax are determined per line by the platform.")}</p>
            {estimate == null ? <p className="mt-4 text-sm text-muted-foreground">{L("أكمل أسعار البنود والرسوم بأرقام صحيحة لعرض التقدير.", "Complete item prices and fees with valid numbers to see the estimate.")}</p> : <div className="mt-4 flex items-center justify-between gap-4"><span className="font-medium">{L("تقدير العرض", "Offer estimate")}</span><span className="flex flex-col items-end gap-0.5 text-sm"><span className="text-muted-foreground">{L("قبل الضريبة", "Before VAT")} <Money value={estimate.net} currency={request.currency} /></span><span className="text-muted-foreground">{L("الضريبة", "VAT")} <Money value={estimate.tax} currency={request.currency} /></span><span className="font-semibold">{L("الإجمالي", "Total")} <Money value={estimate.total} currency={request.currency} className="text-lg" /></span></span></div>}
          </div>
          {(savedTotals || detail?.status === "draft") && <div className="mt-4 space-y-2 rounded-xl border border-teal/30 bg-teal/5 p-4">
            <p className="text-sm font-semibold">{L("آخر مبالغ محسوبة", "Latest calculated amounts")}</p>
            <div className="flex justify-between gap-4 text-sm"><span>{t("m.subtotal")}</span><Money value={savedTotals?.subtotal ?? detail?.subtotal} currency={request.currency} /></div>
            <div className="flex justify-between gap-4 text-sm"><span>{t("m.tax")}</span><Money value={savedTotals?.taxTotal ?? detail?.taxTotal} currency={request.currency} /></div>
            <div className="flex justify-between gap-4 border-t border-teal/20 pt-2 font-semibold"><span>{t("m.total")}</span><Money value={savedTotals?.grandTotal ?? detail?.grandTotal} currency={request.currency} className="text-lg" /></div>
            <p className="text-xs text-muted-foreground">{L("إذا عدّلت النموذج بعد الحفظ، احفظ مرة أخرى لتحديث المبالغ.", "If you changed the form after saving, save again to update the amounts.")}</p>
          </div>}
        </Section>
        <Section title={L("مرفقات العرض الخاصة", "Private offer attachments")} description={L("أرفق المواصفات الفنية أو الكتالوجات دون شعارات أو وسائل تواصل قبل الترسية. تُحجب المرفقات في العروض المغلقة حتى الإغلاق الرسمي.", "Attach technical specs or catalogues without logos or contact details before award. In sealed mode, attachments stay hidden until official close.")}>
          {quoteId ? (
            <div className="space-y-3">
              <FileUploader
                context="quotation"
                quotationId={quoteId}
                value={[]}
                onChange={(files) => {
                  if (files.length) {
                    void utils.quote.detail.invalidate({ quotationId: quoteId });
                    toast.success(L("تم رفع مرفق العرض بنجاح.", "Offer attachment uploaded."));
                  }
                }}
                accept=".pdf,.jpg,.jpeg,.png,.webp,.doc,.docx,.xls,.xlsx"
                multiple
                disabled={busy}
                label={L("ارفع مرفقات العرض (PDF، صور، مستندات Office)", "Upload offer attachments (PDF, images, Office docs)")}
                hint={L("حتى 10 م.ب لكل ملف · تُنقّى أسماء الملفات تلقائياً إذا تضمنت هوية أو بيانات تواصل", "Up to 10 MB per file · File names are anonymized if they expose identity or contact details")}
              />
              {detail?.attachments && detail.attachments.length > 0 && (
                <div className="divide-y divide-border rounded-xl border border-border">
                  {detail.attachments.map((att) => (
                    <div key={att.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 text-sm">
                      <div className="flex min-w-0 items-center gap-2">
                        <Paperclip className="size-4 shrink-0 text-teal" aria-hidden />
                        <span className="truncate font-medium">{att.displayName}</span>
                        <span className="num text-xs text-muted-foreground">{fmtNum(Math.max(1, Math.round(att.size / 1024)))} KB</span>
                      </div>
                      <Button asChild variant="outline" size="sm">
                        <a href={fileUrl(att.id)} target="_blank" rel="noopener noreferrer"><Download className="size-4" aria-hidden />{L("تنزيل", "Download")}</a>
                      </Button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          ) : (
            <Note tone="info" title={L("احفظ المسودة أولاً لرفع المرفقات", "Save draft first to upload attachments")}>
              <p>{L("احفظ مسودة العرض لتفعيل رفع الملفات الفنية الخاصة بالعرض وربطها به بشكل آمن.", "Save the offer draft to enable uploading private technical files securely linked to this offer.")}</p>
              <Button type="button" variant="outline" size="sm" className="mt-3" onClick={() => void saveOnly()} disabled={busy || !canEdit || !taxReady}>
                {save.isPending ? <Spinner /> : <Save className="size-4" aria-hidden />}
                {L("حفظ المسودة الآن", "Save draft now")}
              </Button>
            </Note>
          )}
        </Section>
        <div className="surface sticky bottom-20 flex flex-wrap items-center gap-3 p-4 lg:bottom-4"><div className="me-auto flex items-center gap-2 text-sm text-muted-foreground"><FileText className="size-4" aria-hidden /><span>{revising ? L("يبقى عرضك الحالي ظاهراً للعميل حتى ترسل التعديل؛ عندها يصله كإصدار جديد.", "The buyer keeps seeing your current offer until you send the revision; it then arrives as a new version.") : L("المسودة غير مُقدَّمة ولا يراها العميل كعرض نشط.", "A draft is not submitted or treated as an active buyer offer.")}</span></div>{revising ? <Button type="button" variant="outline" onClick={() => setRevising(false)} disabled={busy}>{L("إلغاء التعديل", "Cancel revision")}</Button> : <Button type="button" variant="outline" onClick={() => void saveOnly()} disabled={busy || !canEdit || !taxReady}>{save.isPending ? <Spinner /> : <Save className="size-4" aria-hidden />}{L("حفظ المسودة", "Save draft")}</Button>}<Button type="button" onClick={() => { setAttempted(true); if (canEdit && taxReady && validateForm()) setConfirmOpen(true); }} disabled={busy || !canEdit || !taxReady}>{submit.isPending || revise.isPending ? <Spinner /> : <Send className="size-4" aria-hidden />}{revising ? L("إرسال التعديل", "Send revision") : t("pv.quoteCta")}</Button>{blockedReason && <p className="basis-full text-xs text-muted-foreground">{blockedReason}</p>}</div>
      </form>}
      <Note tone="legal">{t("m.noFunds")} {t("m.noTaxInvoice")}</Note>
      <ConfirmDialog open={confirmOpen} onOpenChange={(open) => { if (!busy) setConfirmOpen(open); }} title={L("تأكيد إرسال العرض؟", "Confirm offer submission")} description={L("عرضك مجهول الهوية حتى الترسية. راجع السعر والكميات والشروط؛ تتحقق المنصة من الموعد النهائي والأهلية وقواعد الضريبة عند الإرسال.", "Your offer remains anonymous until award. Review prices, quantities and terms; the platform checks the deadline, eligibility and tax rules when you submit.")} confirmLabel={t("a.submit")} pending={busy} confirmDisabled={!canEdit || !taxReady} onConfirm={submitOffer}><Note tone="privacy">{auction ? L("بعد التقديم، ادخل غرفة المزاد لمتابعة المنافسة وتقديم مزايداتك.", "After submission, enter the auction room to follow the competition and place bids.") : L("لا تدرج اسم نشاطك أو بيانات تواصلك في نصوص العرض.", "Do not include your business name or contact details in offer text.")}</Note></ConfirmDialog>
      <ConfirmDialog open={withdrawOpen} onOpenChange={(open) => { if (!busy) setWithdrawOpen(open); }} title={L("سحب العرض؟", "Withdraw this offer?")} description={L("سيُسحب العرض من قائمة المشتري. اذكر سبباً واضحاً؛ يُسجّل الإجراء للتدقيق.", "The offer will be withdrawn from the buyer's list. Give a clear reason; the action is audited.")} destructive pending={withdraw.isPending} confirmLabel={L("تأكيد السحب", "Withdraw offer")} confirmDisabled={reason.trim().length < 5} onConfirm={() => { setReasonTouched(true); if (reason.trim().length >= 5 && detail) withdraw.mutate({ quotationId: detail.id, reason: reason.trim() }); }}>
        <Field label={t("d.reason")} htmlFor="editor-withdraw-reason" required error={reasonTouched && reason.trim().length < 5 ? L("اكتب سبباً لا يقل عن 5 أحرف.", "Enter a reason of at least 5 characters.") : null}><Textarea id="editor-withdraw-reason" value={reason} minLength={5} maxLength={400} required onChange={(e) => setReason(e.target.value)} disabled={busy} /></Field>
      </ConfirmDialog>
    </div>
  );
}
