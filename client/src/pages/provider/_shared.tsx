import { useEffect, useMemo, useState } from "react";
import type { inferRouterInputs, inferRouterOutputs } from "@trpc/server";
import { Link, useLocation } from "wouter";
import { toast } from "sonner";
import { ArrowRight, FileText, Lock, ShieldCheck, Star } from "lucide-react";
import type { AppRouter } from "../../../../server/routers";
import { useI18n } from "@/i18n";
import { trpc } from "@/lib/trpc";
import { useMe, providerBase } from "@/lib/me";
import { errMsg, fmtDate, fmtDateTime } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { DataTable, type Column } from "@/components/app/DataTable";
import { FinalOfferCard } from "./FinalOfferCard";
import { ExtendValidityCard } from "./ExtendValidityCard";
import { ConfirmDialog, Countdown, EmptyState, ErrorState, Field, KV, Money, Note, Num, PageSkeleton, Section, SkeletonRows, Spinner, StatusBadge, Tag, PrivacyNote } from "@/components/app/ui";

export type RouterOutputs = inferRouterOutputs<AppRouter>;
export type RouterInputs = inferRouterInputs<AppRouter>;
export type QuoteDraftInput = RouterInputs["quote"]["saveDraft"];
export type ProviderRequest = NonNullable<RouterOutputs["request"]["providerView"]>;
export type RequestRow = RouterOutputs["request"]["opportunities"]["items"][number];
export type QuoteRow = RouterOutputs["quote"]["mine"]["items"][number];
export type QuoteDetail = RouterOutputs["quote"]["detail"];
export type ProfileData = NonNullable<RouterOutputs["provider"]["profile"]>;
export type Category = RouterOutputs["catalog"]["flat"][number];
export type Emirate = RouterOutputs["catalog"]["regions"][number];
export type MatchReason = "exact_category" | "parent_category" | "rated" | "new_provider_no_reviews" | "serves_area" | "not_verified" | "category_not_offered" | "outside_service_area" | "not_invited" | "provider_suspended" | "offers_service" | "offers_sale" | "offers_rental" | "primary_activity" | "keyword_match" | "capacity_covers_quantity" | "capacity_below_quantity" | "offer_type_not_offered" | "below_minimum_order";

export const QUOTE_STATUSES = ["draft", "submitted", "revised", "shortlisted", "accepted", "rejected", "withdrawn", "expired"] as const;
export const REQUEST_TYPES = ["service", "recurring", "supply", "rental", "multiphase", "tender", "rfi", "rfq", "rfp"] as const;
export const DOC_TYPES = ["trade_license", "identity", "insurance", "certification", "other"] as const;
export const PRICING_MODELS = ["fixed", "hourly", "daily", "monthly", "unit_price", "unit_rental"] as const;
export type PricingModel = (typeof PRICING_MODELS)[number];

export function useProviderCatalog() {
  const { L, bi } = useI18n();
  const flat = trpc.catalog.flat.useQuery(undefined, { staleTime: 60_000 });
  const regions = trpc.catalog.regions.useQuery(undefined, { staleTime: 60_000 });
  const categories = useMemo(() => (flat.data ?? []).filter((c) => c.isActive), [flat.data]);
  // names come from every category, archived ones included, so old requests and specialties keep their name;
  // only the active ones are offered for choosing
  const byId = useMemo(() => new Map((flat.data ?? []).map((c) => [c.id, c])), [flat.data]);
  const emirates = useMemo(() => (regions.data ?? []).filter((r) => r.kind === "emirate" && r.isActive), [regions.data]);
  const crumb = (id: string | null | undefined): Category[] => {
    const out: Category[] = [];
    let cur = id ? byId.get(id) : undefined;
    const seen = new Set<string>();
    while (cur && !seen.has(cur.id)) {
      seen.add(cur.id);
      out.unshift(cur);
      cur = cur.parentId ? byId.get(cur.parentId) : undefined;
    }
    return out;
  };
  return {
    categories, emirates, byId, isLoading: flat.isLoading || regions.isLoading,
    error: flat.error ?? regions.error, retry: () => { void flat.refetch(); void regions.refetch(); },
    categoryName: (id: string | null | undefined) => {
      if (!id) return "—";
      const c = byId.get(id);
      if (!c) return L("تصنيف غير متاح", "Unavailable category");
      return c.isActive ? bi(c) : `${bi(c)} ${L("(مؤرشف)", "(archived)")}`;
    },
    categoryBreadcrumb: (id: string | null | undefined) => crumb(id).map(bi).join(" / "),
    categoryCrumb: crumb,
    regionName: (code: string | null | undefined) => code ? bi(emirates.find((r) => r.code === code)) || L("إمارة غير متاحة", "Unavailable emirate") : "—",
    regionOptions: () => emirates.map((r) => ({ value: r.code, label: bi(r) })),
    categoryOptions: () => categories.filter((c) => c.level === 2 || c.level === 3).map((c) => ({ value: c.id, label: bi(c) })),
  };
}

export function useDeadlineActive(deadline: Date | string | null | undefined, status?: string) {
  const [done, setDone] = useState(false);
  useEffect(() => setDone(false), [deadline]);
  const timestamp = deadline ? new Date(deadline).getTime() : NaN;
  return { active: status === "published" && Number.isFinite(timestamp) && timestamp > Date.now() && !done, onDone: () => setDone(true) };
}

export function DeadlineCountdown({ to, active = true, serverOffsetMs = 0 }: { to: Date | string | null | undefined; active?: boolean; serverOffsetMs?: number }) {
  const { L } = useI18n();
  const state = useDeadlineActive(to, active ? "published" : undefined);
  if (!active || !state.active) return <span className="text-sm text-muted-foreground">{L("انتهى الموعد", "Deadline passed")}</span>;
  return <Countdown to={to} serverOffsetMs={serverOffsetMs} onDone={state.onDone} className="font-semibold" />;
}

export function ModeBadge({ mode }: { mode: string }) {
  const { t } = useI18n();
  return <Tag tone={mode === "auction" ? "gold" : mode === "sealed" ? "blue" : "neutral"}>{t(`mode.${mode}`)}</Tag>;
}

export function MyQuoteStatus({ status, invited, otherAccount }: { status: string | null | undefined; invited?: boolean; otherAccount?: boolean }) {
  const { t, L } = useI18n();
  if (status) return <StatusBadge kind="quote" status={status} />;
  // one offer per person per request: it was made from the person's other account (provider or a merchant)
  if (otherAccount) return <Tag tone="neutral">{L("عرض من حسابك الآخر", "Offer from your other account")}</Tag>;
  return <Tag tone={invited ? "teal" : "neutral"}>{invited ? L("بدعوة", "Invited") : L("لم يُقدّم عرض", "Not quoted")}</Tag>;
}

export function BidStatusBadge({ status }: { status: string }) {
  const { L } = useI18n();
  const label = status === "active" ? L("سارية", "Active") : status === "withdrawn" ? L("مسحوبة", "Withdrawn") : status === "invalid" ? L("مستبدلة", "Superseded") : L("حالة غير معروفة", "Unknown status");
  return <Tag tone={status === "active" ? "green" : "neutral"}>{label}</Tag>;
}

export function DocumentStatusBadge({ status }: { status: string }) {
  const { L } = useI18n();
  if (status === "quarantined") return <Tag tone="red">{L("معزول احترازياً", "Quarantined")}</Tag>;
  if (status === "approved") return <StatusBadge kind="verif" status="verified" />;
  return <StatusBadge kind="verif" status={status} />;
}

export function matchReasonLabel(reason: string): MatchReason | null {
  return (["exact_category", "parent_category", "rated", "new_provider_no_reviews", "serves_area", "not_verified", "category_not_offered", "outside_service_area", "not_invited", "provider_suspended", "offers_service", "offers_sale", "offers_rental", "primary_activity", "keyword_match", "capacity_covers_quantity", "capacity_below_quantity", "offer_type_not_offered", "below_minimum_order"] as string[]).includes(reason) ? reason as MatchReason : null;
}

export function MatchReasons({ reasons }: { reasons: string[] }) {
  const { L } = useI18n();
  if (!reasons.length) return <span className="text-xs text-muted-foreground">—</span>;
  const labels: Record<MatchReason, string> = {
    exact_category: L("التصنيف يطابق طلبك", "Exact category match"),
    parent_category: L("تخصصك يغطي تصنيف الطلب", "Your specialization covers the category"),
    rated: L("لديك تقييمات العملاء", "You have customer reviews"),
    new_provider_no_reviews: L("لا تقييمات بعد؛ لا يُضاف تقييم افتراضي", "No reviews yet; no rating is invented"),
    serves_area: L("تخدم منطقة الطلب", "You serve the request area"),
    not_verified: L("يلزم التوثيق للقبول في المطابقة", "Verification is required for matching"),
    category_not_offered: L("التصنيف خارج تخصصاتك", "The category is outside your specializations"),
    outside_service_area: L("الطلب خارج مناطق خدمتك", "The request is outside your service areas"),
    not_invited: L("هذا الطلب متاح بالدعوة فقط", "This request is invitation-only"),
    provider_suspended: L("حساب المزود موقوف", "Provider account is suspended"),
    offers_service: L("تقدّم هذه الخدمة", "You offer this as a service"),
    offers_sale: L("تبيع في هذا التخصص", "You sell in this specialty"),
    offers_rental: L("تؤجّر في هذا التخصص", "You rent out in this specialty"),
    primary_activity: L("من أنشطتك الرئيسية", "One of your main activities"),
    keyword_match: L("الطلب يذكر كلماتك المفتاحية", "The request mentions your keywords"),
    capacity_covers_quantity: L("طاقتك تغطي الكمية المطلوبة", "Your capacity covers the quantity"),
    capacity_below_quantity: L("الكمية أكبر من طاقتك المعلنة", "The quantity exceeds your stated capacity"),
    offer_type_not_offered: L("نوع الطلب (بيع/تأجير/خدمة) لا تقدّمه", "You don't offer this request type (sale/rental/service)"),
    below_minimum_order: L("الطلب أقل من الحد الأدنى للطلب لديك", "The request is below your minimum order"),
  };
  return <ul className="space-y-1 text-xs text-muted-foreground">{reasons.map((reason, i) => { const known = matchReasonLabel(reason); return <li key={`${reason}:${i}`}>{known ? labels[known] : L("عامل مطابقة آخر", "Another matching factor")}</li>; })}</ul>;
}

export function DynamicValue({ field, value, locale }: { field: NonNullable<RouterOutputs["catalog"]["get"]>["fields"][number]; value: unknown; locale: "ar" | "en" }) {
  const { L } = useI18n();
  if (value === null || value === undefined || value === "") return <span>—</span>;
  if (field.type === "boolean") return <>{value ? L("نعم", "Yes") : L("لا", "No")}</>;
  if (field.type === "date") return <>{fmtDate(String(value), locale)}</>;
  const display = (v: unknown): string => {
    const options = (Array.isArray(field.options) ? field.options : []) as Array<{ ar?: string; en?: string; value?: string }>;
    const hit = options.find((o) => String(o.value ?? o.en ?? o.ar) === String(v) || o.ar === String(v) || o.en === String(v));
    return hit ? (locale === "ar" ? hit.ar ?? hit.en : hit.en ?? hit.ar) ?? String(v) : String(v);
  };
  if (Array.isArray(value)) return <>{value.map(display).join(", ")}</>;
  if (typeof value === "object") return <span className="whitespace-pre-wrap break-words">{JSON.stringify(value, null, 2)}</span>;
  return <span className="whitespace-pre-wrap break-words">{display(value)}</span>;
}

export function AuctionRulesNote({ auction }: { auction: ProviderRequest["auction"] | null }) {
  const { L } = useI18n();
  return (
    <Note tone="info" title={L("كيف يعمل المزاد؟", "How the auction works")}>
      <p>{L("يُعتمد توقيت المنصة لتحديد موعد البدء والإغلاق وقبول المزايدة. كل تحسين يجب أن يكون أقل من مزايدتك السارية بفارق لا يقل عن الحد الأدنى المعلن. لا يمكن رفع مزايدة معتمدة. طلب السحب يُراجع بشرياً ولا يعني حذف المزايدة تلقائياً.", "The platform clock controls start, close and bid acceptance. Each improvement must be lower than your active bid by at least the announced minimum decrement. A confirmed bid cannot be raised. Withdrawal requests receive human review; they do not automatically remove a bid.")}</p>
      {auction?.antiSnipeEnabled && <p className="mt-2">{L("التمديد ضد المزايدة اللحظية: تُمدَّد النهاية عند مزايدة صالحة داخل آخر", "Anti-sniping: the end is extended for a valid bid within the final")} <Num>{auction.antiSnipeWindowSec}</Num> {L("ثانية، بمقدار", "seconds, by")} <Num>{auction.antiSnipeExtendSec}</Num> {L("ثانية، حتى حد التمديدات المعلن.", "seconds, up to the announced extension cap.")}</p>}
      <p className="mt-2 font-medium">{L("انتهاء المزاد لا يعني ترسية تلقائية. يختار المشتري العرض المناسب بعد الإغلاق.", "Auction expiry does not mean automatic award. The buyer selects a suitable offer after close.")}</p>
    </Note>
  );
}

export function UnavailableRequest() {
  const { L } = useI18n();
  return (
    <EmptyState icon={<Lock className="size-6" aria-hidden />} title={L("هذا الطلب غير متاح لك", "This request isn't open to you")} hint={L("قد يكون خارج تخصصك أو منطقتك، أو يتطلب دعوة، أو لم يعد منشوراً. لا نعرض تفاصيل الطلبات غير المتاحة.", "It may be outside your specialization or area, require an invitation, or no longer be published. Details are not exposed for requests you cannot access.")} action={<Button asChild variant="outline"><Link href={`${providerBase()}/opportunities`}>{L("العودة إلى الفرص", "Back to opportunities")}</Link></Button>} />
  );
}

export function QuoteDetailSheet({ quote, open, onOpenChange }: {
  quote: { id: string; requestId: string; requestTitle?: string; requestNo?: string } | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { L, locale, dir, t } = useI18n();
  const [, nav] = useLocation();
  const utils = trpc.useUtils();
  const me = useMe();
  const id = quote?.id ?? "";
  const q = trpc.quote.detail.useQuery({ quotationId: id }, { enabled: open && Boolean(id) });
  const request = trpc.request.providerView.useQuery({ id: quote?.requestId ?? "" }, { enabled: open && Boolean(quote?.requestId) && Boolean(me.data?.provider), retry: false });
  const [withdrawOpen, setWithdrawOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [touched, setTouched] = useState(false);
  const withdraw = trpc.quote.withdraw.useMutation({
    onSuccess: async () => {
      toast.success(L("تم سحب العرض", "Offer withdrawn"));
      setWithdrawOpen(false);
      onOpenChange(false);
      await Promise.all([utils.quote.detail.invalidate(), utils.quote.mine.invalidate(), utils.request.providerView.invalidate(), utils.provider.dashboard.invalidate()]);
    },
    onError: (e) => toast.error(errMsg(e, t)),
  });
  const d = q.data;
  const auction = request.data?.competitionMode === "auction";
  const canWithdraw = !!d && !auction && ["submitted", "revised", "shortlisted"].includes(d.status);
  const lineColumns: Column<NonNullable<QuoteDetail>["items"][number]>[] = [
    { key: "description", header: L("البند", "Item"), cell: (line) => <div className="min-w-44"><p className="font-medium">{line.description}</p><p className="mt-0.5 text-xs text-muted-foreground"><Num>{line.quantity}</Num> {line.unit ?? ""}</p></div>, searchValue: (line) => line.description },
    { key: "unitPrice", header: L("سعر الوحدة", "Unit price"), cell: (line) => <Money value={line.unitPrice} currency={d?.currency} /> },
    { key: "discount", header: L("الخصم", "Discount"), cell: (line) => <Num>{line.discountPct}%</Num> },
    { key: "tax", header: t("m.tax"), cell: (line) => <div><Num>{line.taxRatePct}%</Num><p className="text-xs text-muted-foreground"><Money value={line.taxAmount} currency={d?.currency} /></p></div> },
    { key: "total", header: t("a.total"), cell: (line) => <Money value={line.lineTotal} currency={d?.currency} className="font-semibold" /> },
  ];
  const versionColumns: Column<NonNullable<QuoteDetail>["versions"][number]>[] = [
    { key: "version", header: L("الإصدار", "Version"), cell: (v) => <Num>v{v.version}</Num>, sortValue: (v) => v.version },
    { key: "date", header: t("a.date"), cell: (v) => fmtDateTime(v.createdAt, locale), sortValue: (v) => new Date(v.createdAt).getTime() },
  ];
  const bidColumns: Column<NonNullable<NonNullable<QuoteDetail>["bids"]>[number]>[] = [
    { key: "sequence", header: L("رقم المزايدة", "Bid no."), cell: (b) => <Num>#{b.seq}</Num>, sortValue: (b) => b.seq },
    { key: "amount", header: L("المبلغ", "Amount"), cell: (b) => <Money value={b.amount} currency={d?.currency} /> },
    { key: "status", header: t("a.status"), cell: (b) => <BidStatusBadge status={b.status} /> },
    { key: "at", header: t("a.date"), cell: (b) => fmtDateTime(b.createdAt, locale), sortValue: (b) => new Date(b.createdAt).getTime() },
  ];
  return (
    <>
      <Sheet open={open} onOpenChange={(v) => { if (!withdraw.isPending) onOpenChange(v); }}>
        <SheetContent side={dir === "rtl" ? "left" : "right"} className="w-full overflow-y-auto sm:max-w-3xl">
          <SheetHeader className="px-5 pb-2 pt-6 text-start sm:px-6">
            <SheetTitle className="flex flex-wrap items-center gap-2">{L("تفاصيل العرض", "Offer details")} {d && <StatusBadge kind="quote" status={d.status} />}</SheetTitle>
            <SheetDescription>{quote?.requestNo ?? L("طلب خدمة", "Service request")} · {request.data?.title ?? quote?.requestTitle ?? ""}</SheetDescription>
          </SheetHeader>
          <div className="space-y-5 px-5 pb-6 sm:px-6">
            {q.isLoading ? <PageSkeleton /> : q.error ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : !d ? <EmptyState title={t("e.notFound")} /> : (
              <>
                <PrivacyNote>{L("العرض يظهر للعميل باسم مستعار قبل الترسية. لا تُضِف بيانات تواصلك إلى النصوص.", "The buyer sees your offer under an alias before award. Do not add contact details to its text.")}</PrivacyNote>
                {!auction && ["submitted", "revised", "shortlisted"].includes(d.status) && <FinalOfferCard quotationId={id} />}
                {!auction && <ExtendValidityCard offer={d} requestStatus={request.data?.status} />}
                {d.needsReconfirmation && <Note tone="warn">{L("تغيّر الطلب منذ تقديم عرضك. يلزم إعادة تأكيد شروط العرض قبل الاعتماد.", "The request changed after your submission. Re-confirm your offer terms before acceptance.")}</Note>}
                <Section title={L("ملخص العرض", "Offer summary")} description={auction ? L("المبلغ الإجمالي هو أحدث مزايدة معتمدة للعرض.", "The total is the latest confirmed auction bid for your offer.") : undefined}>
                  <KV items={[
                    { k: L("رقم العرض", "Quote no."), v: <Num>{d.quoteNo}</Num> },
                    { k: L("الاسم المستعار", "Alias"), v: <Tag tone="teal">{L("مقدم الخدمة", "Provider")} <Num>{d.alias}</Num></Tag> },
                    { k: L("الإصدار", "Version"), v: <Num>v{d.version}</Num> },
                    { k: L("تاريخ التقديم", "Submitted"), v: fmtDateTime(d.submittedAt, locale) },
                    { k: L("صالح حتى", "Valid until"), v: fmtDate(d.validUntil, locale) },
                    { k: L("مدة التنفيذ", "Delivery timeline"), v: d.timelineDays == null ? "—" : <><Num>{d.timelineDays}</Num> {t("u.days")}</> },
                    { k: L("الضمان", "Warranty"), v: d.warrantyMonths == null ? "—" : <><Num>{d.warrantyMonths}</Num> {L("شهر", "months")}</> },
                    { k: L("شروط الدفع", "Payment terms"), v: d.paymentTerms },
                  ]} />
                  <div className="mt-5 space-y-2 border-t border-border pt-4">
                    <div className="flex justify-between gap-4 text-sm"><span>{t("m.subtotal")}</span><Money value={d.subtotal} currency={d.currency} /></div>
                    <div className="flex justify-between gap-4 text-sm"><span>{t("m.discount")} ({L("حسب البنود", "Line discounts")})</span><Money value={d.discountTotal} currency={d.currency} /></div>
                    <div className="flex justify-between gap-4 text-sm"><span>{t("m.transport")}</span><Money value={d.transportFee} currency={d.currency} /></div>
                    <div className="flex justify-between gap-4 text-sm"><span>{t("m.installation")}</span><Money value={d.installationFee} currency={d.currency} /></div>
                    <div className="flex justify-between gap-4 text-sm"><span>{t("m.tax")}</span><Money value={d.taxTotal} currency={d.currency} /></div>
                    <div className="flex justify-between gap-4 border-t border-border pt-3 font-semibold"><span>{t("m.total")}</span><Money value={d.grandTotal} currency={d.currency} className="text-lg" /></div>
                  </div>
                </Section>
                <Section title={L("بنود التسعير", "Priced items")}><DataTable data={d.items} columns={lineColumns} rowKey={(line) => line.id} initialPageSize={10} emptyTitle={L("لا توجد بنود مسعّرة", "No priced items")} /></Section>
                <Section title={L("ما يشمله العرض وشروطه", "Scope and terms")}><KV items={[
                  { k: L("ما يشمله العرض", "Inclusions"), v: <span className="whitespace-pre-wrap">{d.inclusions}</span> },
                  { k: L("المستثنى", "Exclusions"), v: <span className="whitespace-pre-wrap">{d.exclusions}</span> },
                  { k: L("البدائل المقترحة", "Proposed alternatives"), v: <span className="whitespace-pre-wrap">{d.alternatives}</span> },
                  { k: L("ملاحظات", "Notes"), v: <span className="whitespace-pre-wrap">{d.notes}</span> },
                ]} /></Section>
                <Section title={L("سجل الإصدارات", "Revision history")} description={L("الإصدارات تُسجّل عند تقديم العرض أو اعتماد تعديل.", "Versions are recorded when you submit or confirm a revision.")}><DataTable data={d.versions} columns={versionColumns} rowKey={(v) => String(v.version)} initialPageSize={10} emptyTitle={L("لم يُقدَّم العرض بعد", "The offer has not been submitted yet")} /></Section>
                {d.bids && d.bids.length > 0 && <Section title={L("سجل مزايداتي", "My bid history")}><DataTable data={d.bids} columns={bidColumns} rowKey={(b) => `${b.seq}:${b.createdAt}`} initialPageSize={10} /></Section>}
                {request.data?.revealed && <Section title={L("بيانات العميل بعد الترسية", "Buyer details after award")}><KV items={[{ k: L("جهة الاتصال", "Contact"), v: request.data.contactName }, { k: L("البريد", "Email"), v: request.data.contactEmail }, { k: L("الهاتف", "Phone"), v: request.data.contactPhone }]} /></Section>}
                <Note tone="legal">{t("m.noFunds")} {t("m.noTaxInvoice")}</Note>
              </>
            )}
            {request.error && <ErrorState error={request.error} onRetry={() => void request.refetch()} />}
          </div>
          <SheetFooter className="border-t border-border bg-card px-5 py-4 sm:px-6">
            <div className="flex flex-wrap gap-2">
              {d?.status === "draft" && quote?.requestId && <Button onClick={() => { onOpenChange(false); nav(`${providerBase()}/quote/${quote.requestId}`); }}><FileText className="size-4" aria-hidden />{L("متابعة المسودة", "Continue draft")}</Button>}
              {!auction && d && ["submitted", "revised", "shortlisted"].includes(d.status) && quote?.requestId && <Button onClick={() => { onOpenChange(false); nav(`${providerBase()}/quote/${quote.requestId}?revise=1`); }} data-testid="drawer-revise"><FileText className="size-4" aria-hidden />{L("تعديل العرض", "Revise offer")}</Button>}
              {d?.status === "accepted" && <><Button asChild><Link href={`${providerBase()}/contracts`}>{L("العقد", "Contract")}</Link></Button><Button asChild variant="outline"><Link href={`${providerBase()}/projects`}>{L("المشروع", "Project")}</Link></Button></>}
              {auction && quote?.requestId && <Button asChild variant="outline" onClick={() => onOpenChange(false)}><Link href={`${providerBase()}/auctions?request=${quote.requestId}`}>{L("غرفة المزاد", "Auction room")}<ArrowRight className="size-4 rtl:rotate-180" /></Link></Button>}
              {canWithdraw && <Button variant="outline" className="text-destructive" onClick={() => { setReason(""); setTouched(false); setWithdrawOpen(true); }} disabled={withdraw.isPending}>{L("سحب العرض", "Withdraw offer")}</Button>}
              <Button variant="ghost" onClick={() => onOpenChange(false)} disabled={withdraw.isPending}>{t("a.close")}</Button>
            </div>
          </SheetFooter>
        </SheetContent>
      </Sheet>
      <ConfirmDialog open={withdrawOpen} onOpenChange={setWithdrawOpen} title={L("سحب العرض؟", "Withdraw this offer?")} description={L("سيُسحب العرض من قائمة عروض المشتري. اذكر سبباً واضحاً؛ يُسجّل الإجراء للتدقيق.", "The buyer will no longer have this offer to consider. Give a clear reason; the action is audited.")} confirmLabel={L("تأكيد السحب", "Withdraw offer")} destructive pending={withdraw.isPending} confirmDisabled={reason.trim().length < 5} onConfirm={() => { setTouched(true); if (reason.trim().length < 5) return; if (quote) withdraw.mutate({ quotationId: quote.id, reason: reason.trim() }); }}>
        <Field label={t("d.reason")} htmlFor={`withdraw-reason-${id}`} required error={touched && reason.trim().length < 5 ? L("اكتب سبباً لا يقل عن 5 أحرف.", "Enter a reason of at least 5 characters.") : null}>
          <Textarea id={`withdraw-reason-${id}`} value={reason} onChange={(e) => setReason(e.target.value)} minLength={5} maxLength={400} required disabled={withdraw.isPending} />
        </Field>
      </ConfirmDialog>
    </>
  );
}
