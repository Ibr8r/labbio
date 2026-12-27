import { requestKindLabel } from "@/lib/requestKind";
import { SiteFacts, type SiteDetails } from "@/pages/buyer/Sites";
import { VisitBookingCard } from "@/pages/shared/SiteVisits";
import { useState } from "react";
import { PaymentPlanView } from "@/components/app/PaymentPlan";
import type { PaymentPlan } from "@shared/paymentPlan";
import { ShareLink } from "@/components/app/CalendarShare";
import { useActingProvider } from "@/components/app/HeaderMenus";
import { RequestQuestions } from "../shared/RequestQuestions";
import { fmtQty } from "@/pages/buyer/_shared";
import TenderProviderPanel, { TenderBlockers, useTenderForProvider } from "./TenderProviderPanel";
import { Link, useLocation, useParams } from "wouter";
import { ArrowRight, Download, FileText, Gavel, Lock, MessageSquare, ShieldCheck } from "lucide-react";
import { toast } from "sonner";
import { useI18n } from "@/i18n";
import { useMe, providerBase } from "@/lib/me";
import { trpc } from "@/lib/trpc";
import { errMsg, fmtDate, fmtDateTime, fmtNum } from "@/lib/format";
import { fileUrl } from "@/lib/upload";
import { Button } from "@/components/ui/button";
import { DataTable, type Column } from "@/components/app/DataTable";
import { AuctionRoom } from "@/pages/shared/DealsViews";
import { AuctionRulesNote, DeadlineCountdown, DynamicValue, ModeBadge, MyQuoteStatus, UnavailableRequest, useProviderCatalog, type ProviderRequest } from "./_shared";
import { ErrorState, KV, Money, Note, Num, PageHeader, PageSkeleton, PrivacyNote, Section, StatusBadge, Tag } from "@/components/app/ui";
import { listHref, restoreScrollOnNextNavigation } from "@/lib/listContext";
import { RelatedRecords } from "../shared/RelatedRecords";

export default function OpportunityDetail() {
  const params = useParams<{ id: string }>();
  const id = params.id ?? "";
  const { t, L, locale } = useI18n();
  const [, nav] = useLocation();
  // private clarification thread between this provider and the buyer (other providers never see it)
  const askBuyer = trpc.messaging.open.useMutation({ onSuccess: (res) => nav(`${providerBase()}/messages/${res.id}`), onError: (e) => toast.error(errMsg(e, t)) });
  const me = useMe();
  const provider = useActingProvider();
  const catalog = useProviderCatalog();
  const request = trpc.request.providerView.useQuery({ id }, { enabled: Boolean(id) && Boolean(provider), retry: false });
  const r = request.data;
  const fields = trpc.catalog.get.useQuery({ slugOrId: r?.categoryId ?? "" }, { enabled: Boolean(r?.categoryId) });
  const [auctionOpen, setAuctionOpen] = useState(false);
  const verified = provider?.verificationStatus === "verified";
  const auctionBase = r?.auction;
  const auctionPublished = Boolean(auctionBase && r?.status === "published" && auctionBase.status !== "cancelled");
  // the live auction state carries the real end (anti-snipe extensions), extension count and status
  const live = trpc.auction.state.useQuery({ requestId: id }, { enabled: auctionPublished, retry: false, refetchInterval: (q) => (q.state.data?.status === "running" ? 5_000 : 20_000) });
  const auction = auctionBase && live.data ? { ...auctionBase, status: live.data.status, endAt: live.data.endAt, extensionsUsed: live.data.extensionsUsed, maxExtensions: live.data.maxExtensions } : auctionBase;
  const offersDeadline = auction && live.data ? live.data.endAt : r?.quotesDeadline;
  const open = r?.status === "published" && !!offersDeadline && new Date(offersDeadline).getTime() > Date.now();
  const tender = useTenderForProvider(id, Boolean(r?.isTender));
  const tenderBlocked = Boolean(r?.isTender && !tender.data?.canQuote);
  const otherAccount = Boolean(r?.otherAccountOffer);
  const canCreateOffer = Boolean(open && verified && !r?.myQuoteId && !tenderBlocked && !otherAccount);
  const blockedReason = otherAccount ? L("لديك عرض على هذا الطلب من حسابك الآخر", "You have an offer on this request from your other account") : tenderBlocked ? L("أكمل متطلبات المناقصة أولاً", "Complete the tender requirements first") : !open ? L("الطلب مغلق للعروض أو انتهى موعده", "The request is closed or its deadline has passed") : !verified ? t("pv.verifiedOnly") : undefined;
  const values = new Map((r?.fieldValues ?? []).map((v) => [v.fieldId, v.value]));
  const visibleFields = (fields.data?.fields ?? []).filter((f) => { const v = values.get(f.id); return v !== null && v !== undefined && v !== "" && !(Array.isArray(v) && v.length === 0); });
  const lineColumns: Column<ProviderRequest["items"][number]>[] = [
    { key: "item", header: L("البند", "Item"), searchValue: (item) => `${item.description} ${item.specs ?? ""}`, cell: (item) => <div className="min-w-48 max-w-md"><p className="font-medium"><Num>{item.itemNo}.</Num> {item.description}</p>{item.specs && <p className="mt-2 whitespace-pre-wrap text-xs text-muted-foreground">{item.specs}</p>}</div> },
    { key: "quantity", header: L("الكمية / الوحدة", "Quantity / unit"), cell: (item) => <span className="num whitespace-nowrap">{fmtQty(item.quantity, item.unit, L)}</span>, sortValue: (item) => Number(item.quantity) },
    { key: "mandatory", header: L("إلزامي", "Mandatory"), cell: (item) => <Tag tone={item.isMandatory ? "neutral" : "blue"}>{item.isMandatory ? L("إلزامي", "Mandatory") : L("اختياري", "Optional")}</Tag>, searchValue: (item) => item.isMandatory ? "mandatory" : "optional" },
    { key: "alternatives", header: L("البدائل", "Alternatives"), cell: (item) => <Tag tone={item.alternativesAllowed ? "teal" : "neutral"}>{item.alternativesAllowed ? L("مسموح بها", "Allowed") : L("غير مسموح بها", "Not allowed")}</Tag> },
    { key: "delivery", header: L("موعد التسليم", "Delivery date"), cell: (item) => fmtDate(item.deliveryDate, locale), sortValue: (item) => item.deliveryDate ? new Date(item.deliveryDate).getTime() : null },
    { key: "rental", header: L("مدة الإيجار", "Rental period"), cell: (item) => item.rentalPeriodValue != null ? <><Num>{item.rentalPeriodValue}</Num> {item.rentalPeriodUnit === "day" ? t("u.perDay") : item.rentalPeriodUnit === "week" ? L("أسبوع", "weeks") : item.rentalPeriodUnit === "month" ? t("u.month") : item.rentalPeriodUnit === "year" ? t("u.year") : ""}</> : "—" },
  ];

  const offerActions = r && <>
    {r.myQuoteId ? <>
      <Button asChild variant={canCreateOffer ? "default" : "outline"}><Link href={r.myQuoteStatus === "draft" ? `${providerBase()}/quote/${id}` : `${providerBase()}/quotes?quote=${r.myQuoteId}`}><FileText className="size-4" aria-hidden />{r.myQuoteStatus === "draft" ? L("متابعة المسودة", "Continue draft") : L("عرض عرضي", "View my offer")}</Link></Button>
      {!auction && r.status === "published" && ["submitted", "revised", "shortlisted"].includes(r.myQuoteStatus ?? "") && <Button asChild variant="outline"><Link href={`${providerBase()}/quote/${id}?revise=1`}>{L("تعديل العرض", "Revise offer")}</Link></Button>}
      <Button asChild variant="outline"><Link href={`${providerBase()}/quotes?quote=${r.myQuoteId}`}>{t("nav.quotes")}<ArrowRight className="size-4 rtl:rotate-180" /></Link></Button>
    </> : <Button asChild disabled={!canCreateOffer} title={blockedReason} data-testid="opp-quote-cta" variant={canCreateOffer ? "default" : "outline"}><Link href={`${providerBase()}/quote/${id}`} onClick={(e) => { if (!canCreateOffer) e.preventDefault(); }}><FileText className="size-4" aria-hidden />{auction ? L("إعداد عرض أولي", "Prepare initial offer") : canCreateOffer && offersDeadline ? <>{L("قدّم عرضك قبل", "Quote before")} <span className="num">{fmtDateTime(offersDeadline, locale)}</span></> : t("pv.quoteCta")}</Link></Button>}
    {r.status === "published" && <Button variant="outline" data-testid="ask-buyer" disabled={askBuyer.isPending} onClick={() => askBuyer.mutate({ requestId: id })}><MessageSquare className="size-4" aria-hidden />{L("اسأل المشتري", "Ask the buyer")}</Button>}
    {auction && auctionPublished && <Button variant="outline" onClick={() => { setAuctionOpen(true); window.setTimeout(() => document.getElementById("auction-room")?.scrollIntoView({ behavior: "smooth", block: "start" }), 50); }}><Gavel className="size-4" aria-hidden />{L("ادخل غرفة المزاد", "Enter auction room")}</Button>}
  </>;

  return (
    <div className="space-y-6">
      <PageHeader back={<div className="space-y-2"><Button variant="ghost" size="sm" asChild><Link href={listHref(`${providerBase()}/opportunities`)} onClick={restoreScrollOnNextNavigation} data-testid="back-to-list">{t("a.back")}</Link></Button>{r?.myQuoteStatus && <RelatedRecords requestId={r.id} current="request" />}</div>} title={r?.title ?? t("nav.opportunities")} subtitle={r && <div className="flex flex-wrap items-center gap-2"><Num>{r.requestNo}</Num><ModeBadge mode={r.competitionMode} /><StatusBadge kind="request" status={r.status} /><MyQuoteStatus status={r.myQuoteStatus} invited={r.invited} /></div>} actions={r && <>{offerActions}<ShareLink path={`${providerBase()}/opportunities/${r.id}`} text={`${r.requestNo} — ${r.title}`} label={L("شارك مع فريقك", "Share with your team")} note={L("يفتح الرابط لفريق حسابك فقط، ولا يكشف الفرصة لغيرهم.", "The link opens for your account's team only; nobody else can see the opportunity.")} testId="share-opportunity" /></>} />
      {request.isLoading || !me.data ? <PageSkeleton /> : request.error ? <ErrorState error={request.error} onRetry={() => void request.refetch()} /> : !r ? <UnavailableRequest /> : <>
        {!open && <Note tone="info">{L("هذا الطلب مغلق للعروض الجديدة. ما زال بإمكانك مراجعة العرض الذي قدّمته إذا كان متاحاً.", "This request is closed for new offers. You can still review your submitted offer when available.")}</Note>}
        {!verified && <Note tone="warn" title={t("pv.verifiedOnly")}><Button asChild variant="outline" size="sm"><Link href={`${providerBase()}/verification`}><ShieldCheck className="size-4" aria-hidden />{t("nav.verification")}</Link></Button></Note>}
        {otherAccount && <Note tone="info" data-testid="other-account-offer">{L("قدّمت عرضاً على هذا الطلب من حسابك الآخر (مزوّد الخدمة أو أحد التجار). لكل شخص عرض واحد على الطلب الواحد، فتابعه من ذلك الحساب.", "You made an offer on this request from your other account (service provider or one of your merchants). One offer per person per request: follow it from that account.")}</Note>}
        {r?.isTender && tender.data && <TenderBlockers v={tender.data} />}
        <PrivacyNote>{L("نعرض نطاق العمل والميزانية المصرّح بها فقط. بيانات هوية المشتري وعنوانه الخاص وبيانات الاتصال مخفية حتى الترسية.", "Only the scope and permitted budget are shown. Buyer identity, private address and contact details remain hidden until award.")}</PrivacyNote>
        {r.groupCode && <Note tone="info" title={L("طلب جماعي: السعر للوحدة", "Group request: priced per unit")} data-testid="group-unit-note">{L("جيران في البناية نفسها يطلبون الخدمة معاً، وقد ينضم آخرون حتى إغلاق العروض. سعرك للوحدة يُطبَّق على العدد النهائي للوحدات عند الترسية، وتصلك رسالة عند كل تغيّر في العدد.", "Neighbours in one building ask together, and others may join until offers close. Your unit price applies to the final number of units at award; you are told whenever the number changes.")}</Note>}
        {r.emergency && <Note tone="warn" title={L("طلب عاجل", "Urgent request")} data-testid="emergency-note">{L("العميل يحتاج الخدمة بسرعة: العروض تُغلق خلال ساعات. قدّم عرضك فقط إن كنت تستطيع الحضور اليوم.", "The client needs this fast: offers close within hours. Quote only if you can come today.")}</Note>}
        {r.siteInfo && <Section title={L("عن الموقع", "About the site")}><SiteFacts kind={r.siteInfo.kind} details={r.siteInfo.details as SiteDetails} /></Section>}
        {r.status === "published" && <VisitBookingCard requestId={id} open={open} />}
        {r.description?.trim() && <Section title={t("d.description")}><p className="whitespace-pre-wrap text-sm leading-relaxed">{r.description}</p></Section>}
        {r.items.length > 0 && <Section title={L("نطاق العمل والبنود", "Scope and items")} description={catalog.categoryBreadcrumb(r.categoryId)}>
          {catalog.error && <ErrorState error={catalog.error} onRetry={catalog.retry} />}
          <DataTable data={r.items} columns={lineColumns.filter((c) => c.key === "delivery" ? r.items.some((it) => it.deliveryDate) : c.key === "rental" ? r.items.some((it) => it.rentalPeriodValue != null) : true)} rowKey={(item) => item.id} initialPageSize={25} pageSizeOptions={[10, 25, 50]} emptyTitle={L("لا توجد بنود منشورة", "No published items")} bare={r.items.length <= 5} {...(r.items.length > 5 ? { exportName: "opportunity-items" } : {})} />
        </Section>}
        {visibleFields.length > 0 && <Section title={L("متطلبات الخدمة", "Service requirements")}>
          {fields.isLoading ? <PageSkeleton /> : fields.error ? <ErrorState error={fields.error} onRetry={() => void fields.refetch()} /> : <KV items={visibleFields.map((field) => ({ k: locale === "ar" ? field.labelAr : field.labelEn, v: <DynamicValue field={field} value={values.get(field.id)} locale={locale} /> }))} />}
        </Section>}
        <Section title={L("شروط الطلب", "Request terms")}>
          <KV items={filled([
            { k: t("nav.categories"), v: catalog.categoryName(r.categoryId) },
            { k: L("نوع الطلب", "Request type"), v: requestKindLabel(r, t, L) },
            { k: L("طريقة التنفيذ", "Delivery mode"), v: t(`exec.${r.executionMode}`) },
            { k: L("المنطقة", "Location"), v: [catalog.regionName(r.emirateCode), r.city, r.area].filter(Boolean).join(" · ") },
            { k: L("آخر موعد للعروض", "Offer deadline"), v: <div><DeadlineCountdown to={offersDeadline ?? r.quotesDeadline} active={r.status === "published"} /><p className="mt-1 text-xs font-normal text-muted-foreground">{fmtDateTime(offersDeadline ?? r.quotesDeadline, locale)}</p></div> },
            { k: L("تاريخ البدء المطلوب", "Requested start date"), v: r.startDate ? fmtDate(r.startDate, locale) : null },
            { k: t("m.budget"), v: r.budgetVisible || r.revealed ? <Money value={r.budget} currency={r.currency} /> : <Tag>{L("مخفية", "Hidden")}</Tag> },
            { k: L("الضمان المطلوب", "Requested warranty"), v: r.warrantyMonths == null ? null : <><Num>{r.warrantyMonths}</Num> {L("شهر", "months")}</> },
            { k: L("شروط الدفع", "Payment terms"), v: r.paymentTerms },
            { k: L("خطة الدفعات المقترحة", "Proposed payment schedule"), v: <PaymentPlanView plan={r.paymentPlan as PaymentPlan | null} items={(r.items ?? []).map((it: { itemNo: number; description: string }) => ({ itemNo: it.itemNo, description: it.description }))} /> },
            { k: L("زيارة الموقع", "Site visit"), v: r.siteVisitRequired ? L("مطلوبة", "Required") : L("غير مطلوبة", "Not required") },
            { k: L("نافذة الزيارة", "Visit window"), v: r.visitWindow },
            { k: L("الترسية الجزئية", "Partial award"), v: r.allowPartialAward ? L("مسموحة", "Allowed") : L("غير مسموحة", "Not allowed") },
            { k: L("نطاق الدعوة", "Visibility"), v: t(`vis.${r.visibility}`) },
          ])} />
        </Section>
        {(!verified || (r.attachments?.length ?? 0) > 0) && <Section title={L("المرفقات الخاصة", "Private attachments")}>
          {r.attachments && r.attachments.length > 0 ? (
            <div className="space-y-3">
              <div className="divide-y divide-border rounded-xl border border-border">
                {r.attachments.map((att) => (
                  <div key={att.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-sm">
                    <div className="flex min-w-0 items-center gap-2.5">
                      <FileText className="size-4 shrink-0 text-teal" aria-hidden />
                      <div className="min-w-0">
                        <p className="truncate font-medium">{att.displayName}</p>
                        <p className="num text-xs text-muted-foreground">{att.mime} · {fmtNum(Math.max(1, Math.round(att.size / 1024)))} KB</p>
                      </div>
                    </div>
                    <Button asChild variant="outline" size="sm">
                      <a href={fileUrl(att.id)} target="_blank" rel="noopener noreferrer">
                        <Download className="size-4" aria-hidden />
                        {L("تنزيل", "Download")}
                      </a>
                    </Button>
                  </div>
                ))}
              </div>
              <p className="text-xs text-muted-foreground">{L("مرفقات خاصة متاحة للمزودين المؤهلين لهذه الفرصة فقط. تُنقّى أسماء الملفات تلقائياً إذا تضمنت بيانات تواصل قبل الترسية، و مهيّأ.", "Private attachments available only to providers eligible for this opportunity. File names are anonymized if they contain contact details before award")}</p>
            </div>
          ) : (
            <div className="flex items-start gap-3"><Lock className="mt-0.5 size-5 shrink-0 text-muted-foreground" aria-hidden /><div><p className="text-sm">{!verified ? L("تُتاح المرفقات الخاصة بعد اعتماد توثيق حسابك.", "Private attachments become available after your account is verified.") : L("لا توجد مرفقات خاصة على هذا الطلب.", "There are no private attachments on this request.")}</p></div></div>
          )}
        </Section>}
        {r?.isTender && tender.data && <TenderProviderPanel requestId={id} v={tender.data} refetch={() => void tender.refetch()} />}
        <RequestQuestions requestId={id} />
        {auction && <Section title={L("قواعد المزاد العكسي", "Reverse auction rules")} actions={<StatusBadge kind="auction" status={auction.status} />}>
          <AuctionRulesNote auction={auction} />
          <KV className="mt-4" items={[
            { k: L("يبدأ", "Starts"), v: fmtDateTime(auction.startAt, locale) },
            { k: L("ينتهي", "Ends"), v: fmtDateTime(auction.endAt, locale) },
            { k: L("الحد الأدنى للخفض", "Minimum decrement"), v: auction.decrementType === "percent" ? <><Num>{fmtNum(auction.decrementValue)}</Num>%</> : <Money value={auction.decrementValue} currency={auction.currency} /> },
            { k: L("حدود المزايدة", "Bid bounds"), v: <span className="inline-flex flex-wrap gap-2">{auction.minBid != null && <span>{L("الأدنى:", "Min:")} <Money value={auction.minBid} currency={auction.currency} /></span>}{auction.maxBid != null && <span>{L("الأعلى:", "Max:")} <Money value={auction.maxBid} currency={auction.currency} /></span>}{auction.minBid == null && auction.maxBid == null && L("لا توجد حدود إضافية معلنة", "No additional bounds announced")}</span> },
            { k: L("التمديدات", "Extensions"), v: <><Num>{auction.extensionsUsed} / {auction.maxExtensions}</Num></> },
          ]} />
          {auction.rulesText && <Note tone="info" className="mt-4">{auction.rulesText}</Note>}
          {auctionPublished && !auctionOpen && <Button variant="outline" className="mt-4" onClick={() => setAuctionOpen(true)}><Gavel className="size-4" aria-hidden />{L("ادخل غرفة المزاد", "Enter auction room")}</Button>}
        </Section>}
        {auctionOpen && auctionPublished && <div id="auction-room"><Section title={L("غرفة المزاد المباشرة", "Live auction room")}><AuctionRoom requestId={id} /></Section></div>}
        {r.revealed && <Section title={L("بيانات العميل بعد الترسية", "Buyer details after award")}><Note tone="success" className="mb-4">{t("p.identityRevealed")}</Note><KV items={[
          { k: L("جهة الاتصال", "Contact name"), v: r.contactName },
          { k: L("البريد", "Email"), v: r.contactEmail },
          { k: L("الهاتف", "Phone"), v: r.contactPhone },
          { k: L("العنوان الخاص", "Private address"), v: r.privateAddress ? <span className="whitespace-pre-wrap">{[(r.privateAddress as { line1?: string | null; notes?: string | null }).line1, (r.privateAddress as { line1?: string | null; notes?: string | null }).notes].filter(Boolean).join("\n")}</span> : null },
        ]} /></Section>}
        <Note tone="legal">{t("m.noFunds")} {t("m.noTaxInvoice")}</Note>
      </>}
    </div>
  );
}

/** Leave out rows with nothing to show, so the terms list is only what the buyer set. */
function filled<T extends { v: unknown }>(rows: T[]): T[] {
  return rows.filter((x) => x.v !== null && x.v !== undefined && x.v !== "");
}
