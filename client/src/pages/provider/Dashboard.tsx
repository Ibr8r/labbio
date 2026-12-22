import { Link, useLocation } from "wouter";
import { useActingProvider } from "@/components/app/HeaderMenus";
import { LossInsights } from "../buyer/LossReasons";
import { ArrowRight, ClipboardList, FileCheck2, Gavel, Package, PenLine, Search, ShieldCheck, Star, Target, Timer, FileSearch } from "lucide-react";
import { useI18n } from "@/i18n";
import { RESPONSE_FAST_HOURS, RESPONSE_MIN_SAMPLES, formatWithin, responseTier } from "@shared/responseTime";
import { useMe, providerBase } from "@/lib/me";
import { trpc } from "@/lib/trpc";
import { fmtNum } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { DataTable, type Column } from "@/components/app/DataTable";
import { EmptyState, ErrorState, Note, Num, PageHeader, PageSkeleton, Section, StatCard, StatusBadge } from "@/components/app/ui";
import { NextActions } from "@/components/app/NextActions";
import { SetupChecklist } from "@/components/app/SetupChecklist";
import { DeadlineCountdown, ModeBadge, MyQuoteStatus, useProviderCatalog, type QuoteRow, type RequestRow } from "./_shared";

export default function Dashboard() {
  const { t, L, locale } = useI18n();
  const [, nav] = useLocation();
  const me = useMe();
  const provider = useActingProvider();
  const catalog = useProviderCatalog();
  const stats = trpc.provider.dashboard.useQuery(undefined, { enabled: Boolean(provider) });
  const opportunities = trpc.request.opportunities.useQuery({ page: 1, pageSize: 5 }, { enabled: Boolean(provider) });
  const quotes = trpc.quote.mine.useQuery({ page: 1, pageSize: 5 }, { enabled: Boolean(provider) });
  const s = stats.data;
  const verified = provider?.verificationStatus === "verified";

  const opportunityColumns: Column<RequestRow>[] = [
    {
      key: "title", header: L("الطلب", "Request"),
      searchValue: (r) => `${r.title} ${r.requestNo} ${catalog.categoryName(r.categoryId)}`,
      cell: (r) => <div className="min-w-52 max-w-md"><Link href={`${providerBase()}/opportunities/${r.id}`} onClick={(e) => e.stopPropagation()} className="font-semibold text-navy hover:text-teal dark:text-white">{r.title}</Link><p className="mt-1 text-xs text-muted-foreground"><Num>{r.requestNo}</Num></p></div>,
    },
    { key: "mode", header: L("نوع المنافسة", "Competition"), cell: (r) => <ModeBadge mode={r.competitionMode} /> },
    { key: "deadline", header: L("آخر موعد", "Deadline"), cell: (r) => <DeadlineCountdown to={r.quotesDeadline} />, sortValue: (r) => new Date(r.quotesDeadline).getTime() },
    { key: "status", header: L("عرضي", "My offer"), cell: (r) => <MyQuoteStatus status={r.myQuoteStatus} invited={r.invited} /> },
  ];
  const quoteColumns: Column<QuoteRow>[] = [
    {
      key: "request", header: L("الطلب", "Request"),
      searchValue: (r) => `${r.requestNo} ${r.requestTitle}`,
      cell: (r) => <div className="min-w-48 max-w-md"><p className="font-medium">{r.requestTitle}</p><p className="mt-1 text-xs text-muted-foreground"><Num>{r.requestNo}</Num></p></div>,
    },
    { key: "status", header: t("a.status"), cell: (r) => <StatusBadge kind="quote" status={r.status} /> },
    { key: "total", header: t("m.total"), cell: (r) => <span className="num whitespace-nowrap" dir="ltr">{r.currency} {fmtNum(r.grandTotal, 2)}</span>, sortValue: (r) => Number(r.grandTotal) },
  ];

  if (!provider) {
    return <><PageHeader title={t("nav.dashboard")} /><EmptyState title={t("onb.providerTitle")} hint={L("أنشئ ملفك أولاً للدخول إلى فرص العمل وإدارة العروض.", "Create your profile first to discover work and manage offers.")} action={<Button asChild><Link href={`${providerBase()}/profile`}>{L("إنشاء الملف", "Create profile")}</Link></Button>} /></>;
  }

  return (
    <div className="space-y-6">
      <PageHeader title={t("nav.dashboard")} subtitle={L("فرص مناسبة لتخصصك ومناطق خدمتك، مع سجل واضح للعروض والمشاريع.", "Opportunities matched to your specialization and service areas, with a clear record of offers and projects.")} actions={<Button asChild><Link href={`${providerBase()}/opportunities`}><Search className="size-4" aria-hidden />{t("nav.opportunities")}</Link></Button>} />

      <SetupChecklist workspace="provider" />

      <NextActions title={L("الخطوات التالية", "Next steps")} description={L("أكمل ما يساعدك على استقبال فرص مناسبة وتقديم عروض قابلة للمقارنة.", "Complete the actions that help you receive suitable opportunities and submit comparable offers.")} items={[
        ...(verified && (opportunities.data?.items?.length ?? 0) > 0 ? [{ key: "opportunities", title: L("راجع الفرص المطابقة", "Review matching opportunities"), hint: L("افتح تفاصيل الطلب وقدّم عرضاً دون تضمين بيانات اتصال خارجية.", "Open the request details and submit an offer without external contact details."), href: `${providerBase()}/opportunities`, icon: <FileSearch className="size-5" aria-hidden /> }] : []),
      ]} />

      {stats.isLoading ? <PageSkeleton /> : stats.error ? <ErrorState error={stats.error} onRetry={() => void stats.refetch()} /> : s && (
        <>
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <StatCard label={L("الطلبات المتاحة على المنصة", "Open requests on the platform")} value={<Num>{s.openOpportunities}</Num>} hint={L("الفرص المعروضة أدناه تخضع لمطابقة تخصصك ومنطقتك.", "The opportunities below are matched to your specialization and area.")} icon={<ClipboardList className="size-5" aria-hidden />} />
            <StatCard label={L("عروضي النشطة", "My active offers")} value={<Num>{s.activeQuotes}</Num>} hint={L("عروض مُقدَّمة أو معدّلة أو في القائمة المختصرة.", "Submitted, revised or shortlisted offers.")} icon={<PenLine className="size-5" aria-hidden />} tone="teal" />
            <StatCard label={L("نسبة الفوز", "Win rate")} value={s.winRate == null ? L("لا توجد نتائج محسومة بعد", "No decisions yet") : <><Num>{fmtNum(s.winRate)}</Num>%</>} hint={<TooltipProvider><Tooltip><TooltipTrigger asChild><span tabIndex={0} className="inline-flex items-center gap-1 underline decoration-dotted underline-offset-4">{L("كيف تُحسب؟", "How is this calculated?")}</span></TooltipTrigger><TooltipContent className="max-w-xs">{L("العروض المقبولة ÷ (المقبولة + غير المختارة + منتهية الصلاحية).", "Accepted offers / (accepted + not selected + expired).")}</TooltipContent></Tooltip></TooltipProvider>} icon={<Target className="size-5" aria-hidden />} tone="gold" />
            <StatCard label={L("عروض مقبولة / غير مختارة", "Accepted / not selected")} value={<><Num>{s.won}</Num><span className="text-muted-foreground"> / </span><Num>{s.lost}</Num></>} hint={L("عدد العروض، وليس عدد المشاريع المكتملة.", "Offer counts, not completed project counts.")} icon={<FileCheck2 className="size-5" aria-hidden />} />
            <StatCard label={L("مشاريع جارية", "Active projects")} value={<Num>{s.projectsActive}</Num>} icon={<Package className="size-5" aria-hidden />} />
            <StatCard label={t("r.completed")} value={<Num>{s.completed}</Num>} icon={<FileCheck2 className="size-5" aria-hidden />} />
            <StatCard label={t("r.rating")} value={s.rating == null ? t("r.noReviews") : <><Num>{fmtNum(s.rating, 1)}</Num><span className="text-sm text-muted-foreground"> / 5</span></>} hint={s.reviewCount ? <><Num>{s.reviewCount}</Num> {t("r.reviews")}</> : t("r.noReviews")} icon={<Star className="size-5" aria-hidden />} tone="gold" />
            <StatCard label={L("سرعة استجابتك", "Your responsiveness")} value={<span data-testid="my-response-speed">{s.reply.hours != null ? L(`ترد ${formatWithin(s.reply.hours, "ar")}`, `Reply ${formatWithin(s.reply.hours, "en")}`) : s.responseMinutes != null ? L(`عرضك ${formatWithin(s.responseMinutes / 60, "ar")}`, `Offer ${formatWithin(s.responseMinutes / 60, "en")}`) : L("لا توجد قياسات بعد", "Not measured yet")}</span>} hint={<>{s.reply.hours != null && s.responseMinutes != null && <>{L(`أول عرض ${formatWithin(s.responseMinutes / 60, "ar")} من نشر الطلب`, `First offer ${formatWithin(s.responseMinutes / 60, "en")} after posting`)}<br /></>}{responseTier(s.reply.hours) === "fast" ? L("يرى المشترون شارة «سريع الرد» على عروضك.", "Buyers see a «Quick to reply» badge on your offers.") : L(`الرد على رسائل المشترين خلال ${RESPONSE_FAST_HOURS} ساعة أو أقل يُظهر شارة «سريع الرد» على عروضك (بعد ${RESPONSE_MIN_SAMPLES} ردود على الأقل).`, `Replying to buyer messages within ${RESPONSE_FAST_HOURS} hours shows a «Quick to reply» badge on your offers (after at least ${RESPONSE_MIN_SAMPLES} replies).`)}</>} icon={<Timer className="size-5" aria-hidden />} />
          </div>
          <Section title={t("nav.verification")} description={L("التوثيق شرط للمطابقة وتقديم العروض.", "Verification is required for matching and submitting offers.")} actions={<Button asChild variant={verified ? "outline" : "default"}><Link href={`${providerBase()}/verification`}><ShieldCheck className="size-4" aria-hidden />{verified ? L("ملفات التوثيق", "Verification documents") : L("أكمل التوثيق", "Complete verification")}</Link></Button>}>
            <div className="flex flex-col gap-3 sm:flex-row sm:items-start"><StatusBadge kind="verif" status={provider.verificationStatus} /><p className="max-w-3xl text-sm text-muted-foreground">{verified ? L("حسابك موثّق. يمكنك تقديم العروض في التخصصات والمناطق المسجلة في ملفك، ما دام الحساب نشطاً والطلب مفتوحاً. يُراجع المزودون والمشاريع في موعد التوثيق المحدد.", "Your account is verified. You can submit offers for the specializations and areas in your profile while your account is active and the request is open. Staff review verification and required documents before expiry.") : L("لا يمكن تقديم العروض قبل اعتماد التوثيق. أكمل بيانات النشاط وارفع المستندات المطلوبة، ثم يتحقق منها فريق labbio.", "You cannot submit offers until verification is approved. Complete your business details and upload the required documents for labbio staff to review.")}</p></div>
          </Section>
          <LossInsights data={s.lossInsights} />
        </>
      )}


      <Section title={L("أحدث الفرص", "Latest opportunities")} description={L("طلبات متاحة وفق تخصصك ومناطق خدمتك وحالة التوثيق.", "Requests available to your specialization, service areas and verification status.")} actions={<><Button asChild variant="outline" size="sm"><Link href={`${providerBase()}/auctions`}><Gavel className="size-4" aria-hidden />{t("nav.auctions")}</Link></Button><Button asChild variant="ghost" size="sm"><Link href={`${providerBase()}/opportunities`}>{L("عرض الكل", "View all")}<ArrowRight className="size-4 rtl:rotate-180" /></Link></Button></>}>
        <DataTable data={opportunities.data?.items} columns={opportunityColumns} rowKey={(r) => r.id} isLoading={opportunities.isLoading} error={opportunities.error} onRetry={() => void opportunities.refetch()} onRowClick={(r) => nav(`${providerBase()}/opportunities/${r.id}`)} initialPageSize={5} pageSizeOptions={[5]} emptyTitle={verified ? L("لا توجد فرص مطابقة الآن", "No matching opportunities yet") : L("المطابقة تتطلب التوثيق", "Matching requires verification")} empty={verified ? L("ستظهر هنا الطلبات المناسبة لتخصصك ومناطق خدمتك. جرّب إضافة تخصص أو منطقة خدمة في ملفك.", "Requests suited to your specializations and service areas will appear here. Consider adding a specialization or service area to your profile.") : L("التوثيق معطّل حالياً للمطابقة. راجع وثائقك أو أكمل بيانات نشاطك.", "Matching is currently blocked by your verification status. Review your documents or complete your business details.")} />
      </Section>

      <Section title={t("nav.quotes")} actions={<Button asChild variant="ghost" size="sm"><Link href={`${providerBase()}/quotes`}>{L("عرض الكل", "View all")}<ArrowRight className="size-4 rtl:rotate-180" /></Link></Button>}>
        <DataTable data={quotes.data?.items} columns={quoteColumns} rowKey={(r) => r.id} isLoading={quotes.isLoading} error={quotes.error} onRetry={() => void quotes.refetch()} onRowClick={(r) => nav(`${providerBase()}/quotes?quote=${r.id}`)} initialPageSize={5} pageSizeOptions={[5]} empty={L("قدّم أول عرضك على طلب مناسب. تظهر هنا المسودات والعروض المقدّمة وقرارات العميل.", "Submit your first offer on a suitable request. Drafts, submitted offers and buyer decisions will appear here.")} />
      </Section>
      <Note tone="legal">{t("flags.free")} {t("m.noFunds")} {t("m.noTaxInvoice")}</Note>
    </div>
  );
}
