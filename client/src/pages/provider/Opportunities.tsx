import { useState } from "react";
import { useUrlState } from "@/lib/listContext";
import { useActingProvider } from "@/components/app/HeaderMenus";
import { CHOOSABLE_REQUEST_TYPES } from "@shared/requestTypes";
import { Link, useLocation } from "wouter";
import { ChevronLeft, ChevronRight, Info, ShieldCheck, SlidersHorizontal, X } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { BusyMode } from "@/components/app/BusyMode";
import { OpportunityAlerts } from "./OpportunityAlerts";
import { useI18n } from "@/i18n";
import { useMe, providerBase } from "@/lib/me";
import { trpc } from "@/lib/trpc";
import { fmtDate, fmtNum } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { DataTable, type Column } from "@/components/app/DataTable";
import { DeadlineCountdown, MatchReasons, ModeBadge, MyQuoteStatus, useProviderCatalog, QUOTE_STATUSES, type RequestRow } from "./_shared";
import { EmptyState, ErrorState, Money, Note, Num, PageHeader, PrivacyNote, Section, SimpleSelect, SkeletonRows, Tag } from "@/components/app/ui";

export default function Opportunities() {
  const { t, L, locale } = useI18n();
  const [, nav] = useLocation();
  const me = useMe();
  const provider = useActingProvider();
  const profileQ = trpc.provider.profile.useQuery(undefined, { enabled: Boolean(provider) });
  const catalog = useProviderCatalog();
  const [page, setPage] = useUrlState("page", 1);
  const [mode, setMode] = useUrlState("mode", "");
  const [emirate, setEmirate] = useUrlState("emirate", "");
  const [category, setCategory] = useUrlState("cat", "");
  const [requestType, setRequestType] = useUrlState("type", "");
  const [quoteStatus, setQuoteStatus] = useUrlState("qs", "");
  // tabs: new for you, I quoted, I won, closing soon (from the pending tab's link ?tab=)
  const [tab, setTab] = useUrlState<OppTab>("tab", () => { const v = new URLSearchParams(window.location.search).get("tab"); return (OPP_TABS as readonly string[]).includes(v ?? "") ? v as OppTab : "new"; });
  const wonQ = trpc.quote.mine.useQuery({ page: 1, pageSize: 50, status: "accepted" }, { enabled: Boolean(provider) });
  const q = trpc.request.opportunities.useQuery({
    page, pageSize: 100,
    ...(mode ? { mode: mode as "rfq" | "auction" | "sealed" } : {}),
    ...(emirate ? { emirateCode: emirate } : {}),
    ...(category ? { categoryId: category } : {}),
    ...(requestType ? { requestType } : {}),
  }, { enabled: Boolean(provider) });
  const verified = provider?.verificationStatus === "verified";
  const missingCats = Boolean(profileQ.data && profileQ.data.categoryIds.length === 0);
  const missingAreas = Boolean(profileQ.data && profileQ.data.emirateCodes.length === 0);
  const feed = (q.data?.items ?? []).filter((row) => !quoteStatus || (quoteStatus === "none" ? !row.myQuoteStatus : row.myQuoteStatus === quoteStatus));
  const soonMs = Date.now() + SOON_HOURS * 3600_000;
  const inTab: Record<Exclude<OppTab, "won">, (r: RequestRow) => boolean> = {
    new: (r) => !r.myQuoteStatus && !r.otherAccountOffer,
    quoted: (r) => Boolean(r.myQuoteStatus),
    soon: (r) => new Date(r.quotesDeadline).getTime() <= soonMs,
  };
  const counts = { new: feed.filter(inTab.new).length, quoted: feed.filter(inTab.quoted).length, won: wonQ.data?.total ?? 0, soon: feed.filter(inTab.soon).length };
  const rows = tab === "won" ? [] : feed.filter(inTab[tab]);
  const tabs: Array<{ key: OppTab; label: string }> = [
    { key: "new", label: L("جديدة لك", "New for you") },
    { key: "quoted", label: L("قدّمتُ عرضاً", "I quoted") },
    { key: "won", label: L("فزتُ بها", "I won") },
    { key: "soon", label: L("تنتهي قريباً", "Closing soon") },
  ];
  const activeFilters = [mode, emirate, category, requestType, quoteStatus].filter(Boolean).length;
  const total = q.data?.total ?? 0;
  const maxPage = Math.max(1, Math.ceil(total / 100));
  const filterChanged = (setter: (value: string) => void, value: string) => { setter(value); setPage(1); };
  const reset = () => { setMode(""); setEmirate(""); setCategory(""); setRequestType(""); setQuoteStatus(""); setPage(1); };

  const columns: Column<RequestRow>[] = [
    {
      key: "title", header: L("الفرصة", "Opportunity"),
      searchValue: (r) => `${r.title} ${r.requestNo} ${r.description ?? ""} ${catalog.categoryName(r.categoryId)}`,
      sortValue: (r) => r.title,
      cell: (r) => <div className="min-w-56 max-w-md"><Link href={`${providerBase()}/opportunities/${r.id}`} onClick={(e) => e.stopPropagation()} className="font-semibold text-navy hover:text-teal dark:text-white">{r.title}</Link><p className="mt-1 text-xs text-muted-foreground"><Num>{r.requestNo}</Num></p><div className="mt-1.5 flex flex-wrap gap-1.5">{r.invited && <Tag tone="teal">{L("دعوة مباشرة", "Direct invitation")}</Tag>}{r.requiresVerification && <Tag tone="amber">{L("معاينة — يلزم التوثيق لتقديم عرض", "Preview — verification required to quote")}</Tag>}</div></div>,
    },
    { key: "category", header: L("التصنيف", "Category"), searchValue: (r) => catalog.categoryBreadcrumb(r.categoryId), cell: (r) => <span className="inline-block min-w-32 max-w-48 text-sm">{catalog.categoryName(r.categoryId)}</span> },
    { key: "mode", header: L("نوع المنافسة", "Competition"), cell: (r) => <span className="inline-flex flex-wrap gap-1"><ModeBadge mode={r.competitionMode} />{r.isTender && <Tag tone="gold">{L("مناقصة", "Tender")}</Tag>}</span>, searchValue: (r) => `${t(`mode.${r.competitionMode}`)} ${r.isTender ? L("مناقصة", "tender") : ""}` },
    { key: "area", header: L("المنطقة", "Location"), searchValue: (r) => `${catalog.regionName(r.emirateCode)} ${r.city ?? ""} ${r.area ?? ""}`, cell: (r) => <div className="min-w-32"><p>{catalog.regionName(r.emirateCode)}</p>{(r.city || r.area) && <p className="mt-0.5 text-xs text-muted-foreground">{[r.city, r.area].filter(Boolean).join(" · ")}</p>}</div> },
    { key: "urgency", header: L("الأولوية", "Urgency"), cell: (r) => r.emergency ? <Tag tone="urgent" title={L("عروض خلال ساعات", "Offers within hours")}>{L("عاجل — طوارئ", "Urgent — emergency")}</Tag> : <Tag tone={r.urgency === "high" ? "red" : r.urgency === "low" ? "neutral" : "amber"}>{t(`urg.${r.urgency}`)}</Tag>, searchValue: (r) => t(`urg.${r.urgency}`) },
    { key: "deadline", header: L("آخر موعد للعروض", "Offer deadline"), sortValue: (r) => new Date(r.quotesDeadline).getTime(), cell: (r) => <DeadlineCountdown to={r.quotesDeadline} active={r.status === "published"} /> },
    { key: "budget", header: t("m.budget"), cell: (r) => r.budgetVisible && r.budget != null ? <span className="num whitespace-nowrap" dir="ltr">{r.currency} {fmtNum(r.budget, 2)}</span> : <Tag>{L("مخفية", "Hidden")}</Tag>, sortValue: (r) => r.budgetVisible && r.budget != null ? Number(r.budget) : null },
    {
      key: "match", header: L("ملاءمة المزود", "Provider match"), sortValue: (r) => r.matchScore,
      cell: (r) => <TooltipProvider><Tooltip><TooltipTrigger asChild><button type="button" className="inline-flex min-h-9 items-center gap-1.5 rounded-md text-sm font-semibold text-teal hover:bg-accent focus-visible:bg-accent" aria-label={L("عوامل المطابقة", "Matching factors")} onClick={(e) => e.stopPropagation()}><Info className="size-3.5" aria-hidden /><Num>{fmtNum(r.matchScore)}</Num></button></TooltipTrigger><TooltipContent side="top" className="max-w-sm"><p className="mb-2 font-semibold">{L("لماذا تظهر لك هذه الفرصة؟", "Why does this opportunity match you?")}</p><MatchReasons reasons={r.matchReasons} /></TooltipContent></Tooltip></TooltipProvider>,
    },
    { key: "mine", header: L("عرضي", "My offer"), cell: (r) => <MyQuoteStatus status={r.myQuoteStatus} invited={r.invited} otherAccount={r.otherAccountOffer} /> },
  ];

  return (
    <div className="space-y-6">
      <PageHeader title={t("nav.opportunities")} subtitle={L("اكتشف الطلبات المطابقة لتخصصاتك ومناطق خدمتك، وقارن الشروط قبل تقديم عرضك.", "Discover requests matched to your specializations and service areas, then review the scope before quoting.")} actions={<Button asChild variant="outline"><Link href={`${providerBase()}/auctions`}>{t("nav.auctions")}</Link></Button>} />
      <BusyMode compact />
      <OpportunityAlerts category={category} emirate={emirate} />
      <PrivacyNote>{L("هوية المشتري مخفية حتى الترسية، والميزانية لا تظهر إلا بإذن المشتري. لا تتواصل مع العملاء خارج المنصة قبل الترسية؛ استخدم أدوات المنصة المتاحة.", "Buyer identity is hidden until award, and the budget is shown only when the buyer permits it. Do not contact buyers outside the platform before award; use the available platform tools.")}</PrivacyNote>
      {!provider && <Note tone="warn" title={L("أكمل ملف المزود أو المورّد أولاً", "Complete your provider or supplier profile first")}>{L("تُطابق الفرص تلقائياً حسب تخصصاتك ومناطق خدمتك. أنشئ ملف النشاط الآن لتظهر لك الطلبات المناسبة.", "Opportunities are matched automatically by your specializations and service areas. Create your business profile to see relevant requests.")} <Button asChild variant="outline" size="sm" className="ms-2"><Link href={`${providerBase()}/profile`}>{t("nav.profile")}</Link></Button></Note>}
      {provider && (missingCats || missingAreas) && <Note tone="warn" title={L("أكمل التخصصات ومناطق الخدمة لظهور الفرص", "Add specializations and service areas to see opportunities")}>{missingCats && missingAreas ? L("ملفك لا يحتوي على تخصصات أو مناطق خدمة محددة بعد؛ أضفهما من ملف النشاط ليتم مطابقة الفرص تلقائياً.", "Your profile has no specializations or service areas yet; add them in your profile so opportunities match automatically.") : missingCats ? L("ملفك لا يحتوي على تخصصات محددة بعد؛ أضف تخصصاتك من ملف النشاط لظهور الفرص المطابقة.", "Your profile has no specializations yet; add them in your profile to see matching opportunities.") : L("ملفك لا يحتوي على مناطق خدمة محددة بعد؛ اختر الإمارات التي تخدمها لظهور الطلبات في الموقع.", "Your profile has no service areas yet; select the emirates you serve to see on-site requests.")} <Button asChild variant="outline" size="sm" className="ms-2"><Link href={`${providerBase()}/profile`}>{t("nav.profile")}</Link></Button></Note>}
      {provider && !verified && <Note tone="warn" title={t("pv.verifiedOnly")}>{L("تظهر لك الفرص العامة المطابقة لتخصصاتك ومناطق خدمتك بوضع المعاينة. أكمل التوثيق لتتمكن من تقديم العروض وتنزيل المرفقات الخاصة.", "Public opportunities matching your specializations and service areas are shown in preview mode. Complete verification to submit offers and download private attachments.")} <Button asChild variant="outline" size="sm" className="ms-2"><Link href={`${providerBase()}/verification`}><ShieldCheck className="size-4" aria-hidden />{t("nav.verification")}</Link></Button></Note>}
      {catalog.error && <ErrorState error={catalog.error} onRetry={catalog.retry} />}
      <Section title={L("الفرص", "Opportunities")} description={q.data ? <><Num>{fmtNum(total)}</Num> {L("طلب وفق المرشحات الحالية", "requests matching the current filters")}</> : L("تُحدَّث القائمة من الطلبات المنشورة.", "The feed is based on published requests.")}>
        <div className="mb-3 -mx-1 overflow-x-auto px-1 pb-1" role="tablist" aria-label={L("تصنيف الفرص", "Opportunity groups")}>
          <div className="flex w-max gap-1.5">{tabs.map((x) => <button key={x.key} type="button" role="tab" aria-selected={tab === x.key} data-testid={`opp-tab-${x.key}`} onClick={() => setTab(x.key)} className={`inline-flex items-center gap-1.5 rounded-full border px-3.5 py-1.5 text-sm font-medium transition-colors ${tab === x.key ? "border-teal bg-teal text-white" : "border-border bg-background text-foreground hover:border-teal/50"}`}>{x.label}<span className={`num rounded-full px-1.5 text-xs ${tab === x.key ? "bg-white/20" : x.key === "soon" && counts.soon ? "bg-amber-100 text-amber-800 dark:bg-amber-500/20 dark:text-amber-200" : "bg-muted text-muted-foreground"}`}>{fmtNum(counts[x.key])}</span></button>)}</div>
        </div>
        {tab !== "won" && <div className="mb-3 flex justify-end">
          <Popover><PopoverTrigger asChild><Button variant="outline" data-testid="opp-filter"><SlidersHorizontal className="size-4" aria-hidden />{L("تصفية", "Filter")}{activeFilters > 0 && <span className="num rounded-full bg-teal px-1.5 text-xs text-white">{activeFilters}</span>}</Button></PopoverTrigger><PopoverContent align="end" className="w-[min(92vw,30rem)]">
        <div className="grid gap-3 sm:grid-cols-2">
          <SimpleSelect value={mode} onChange={(v) => filterChanged(setMode, v)} options={["rfq", "auction", "sealed"].map((v) => ({ value: v, label: t(`mode.${v}`) }))} placeholder={L("نوع المنافسة", "Competition")} ariaLabel={L("تصفية نوع المنافسة", "Filter competition mode")} />
          <SimpleSelect value={emirate} onChange={(v) => filterChanged(setEmirate, v)} options={catalog.regionOptions()} placeholder={L("كل الإمارات", "All emirates")} ariaLabel={L("تصفية الإمارة", "Filter emirate")} />
          <SimpleSelect value={category} onChange={(v) => filterChanged(setCategory, v)} options={catalog.categoryOptions()} placeholder={L("كل التصنيفات", "All categories")} ariaLabel={L("تصفية التصنيف", "Filter category")} />
          <SimpleSelect value={requestType} onChange={(v) => filterChanged(setRequestType, v)} options={CHOOSABLE_REQUEST_TYPES.map((v) => ({ value: v, label: t(`type.${v}`) }))} placeholder={L("كل أنواع الطلبات", "All request types")} ariaLabel={L("تصفية نوع الطلب", "Filter request type")} />
          <SimpleSelect value={quoteStatus} onChange={(v) => filterChanged(setQuoteStatus, v)} options={[{ value: "none", label: L("لم أقدّم عرضاً", "Not quoted") }, ...QUOTE_STATUSES.map((v) => ({ value: v, label: t(`st.quote.${v}`) }))]} placeholder={L("حالة عرضي", "My offer status")} ariaLabel={L("تصفية حالة العرض", "Filter offer status")} />
          </div>
          {activeFilters > 0 && <Button variant="ghost" size="sm" className="mt-3" onClick={reset}><X className="size-4" aria-hidden />{L("مسح التصفية", "Clear filters")}</Button>}
          </PopoverContent></Popover>
        </div>}
        {tab === "won" ? <WonList rows={wonQ.data?.items ?? []} loading={wonQ.isLoading} error={wonQ.error} onRetry={() => void wonQ.refetch()} locale={locale} /> : null}
        {tab === "won" ? null : q.error ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : (
          <DataTable key={`${tab}:${page}:${mode}:${emirate}:${category}:${requestType}:${quoteStatus}`} data={rows} columns={columns} rowKey={(r) => r.id} isLoading={q.isLoading || catalog.isLoading} onRowClick={(r) => nav(`${providerBase()}/opportunities/${r.id}`)} searchPlaceholder={L("ابحث في الفرص المحمّلة", "Search loaded opportunities")} exportName="provider-opportunities" initialPageSize={100} pageSizeOptions={[25, 50, 100]} emptyTitle={L("لا توجد فرص مطابقة", "No matching opportunities")} empty={L("جرّب تغيير المرشحات أو أضف تخصصاً ومنطقة خدمة في ملفك. لا نملأ القائمة بفرص غير مطابقة.", "Try different filters or add a specialization and service area to your profile. The feed does not include invented matches.")} footer={total > 100 ? <div className="flex flex-wrap items-center justify-between gap-3 text-sm"><p className="text-muted-foreground">{L("المرشحات تُطبّق. البحث والتصدير يشمّلان الصفحة المحمّلة.", "Filters apply to all your results. Search and export cover the loaded page.")}</p><div className="flex items-center gap-2"><Button variant="outline" size="sm" disabled={page <= 1} onClick={() => setPage((p) => p - 1)} aria-label={t("a.prev")} title={page <= 1 ? L("هذه أول صفحة", "This is the first page") : undefined}><ChevronLeft className="size-4 rtl:rotate-180" aria-hidden />{t("a.prev")}</Button><span className="num px-2">{page} / {maxPage}</span><Button variant="outline" size="sm" disabled={page >= maxPage} onClick={() => setPage((p) => p + 1)} aria-label={t("a.next")} title={page >= maxPage ? L("هذه آخر صفحة", "This is the last page") : undefined}>{t("a.next")}<ChevronRight className="size-4 rtl:rotate-180" aria-hidden /></Button></div></div> : undefined} />
        )}
      </Section>
    </div>
  );
}

const OPP_TABS = ["new", "quoted", "won", "soon"] as const;
type OppTab = (typeof OPP_TABS)[number];
/** «Closing soon»: offers close within two days. */
const SOON_HOURS = 48;

type WonRow = { id: string; requestId: string; requestTitle: string; requestNo: string; quoteNo: string; grandTotal: string; currency: string; decidedAt?: Date | string | null; updatedAt?: Date | string | null };

/** «فزتُ بها»: accepted offers, each opening its offer in «عروضي» (contract and project links are there). */
function WonList({ rows, loading, error, onRetry, locale }: { rows: WonRow[]; loading: boolean; error: unknown; onRetry: () => void; locale: string }) {
  const { L } = useI18n();
  if (error) return <ErrorState error={error as Error} onRetry={onRetry} />;
  if (loading) return <SkeletonRows rows={3} />;
  if (!rows.length) return <EmptyState title={L("لم تفز بفرصة بعد", "No won opportunities yet")} hint={L("تظهر هنا العروض التي اختارها المشترون.", "Offers chosen by buyers appear here.")} />;
  return <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3" data-testid="opp-won">{rows.map((r) => (
    <Link key={r.id} href={`${providerBase()}/quotes?quote=${r.id}`} className="block rounded-xl border bg-card p-4 transition-colors hover:border-teal/60" data-testid="opp-won-card">
      <div className="flex items-start justify-between gap-2"><p className="font-semibold text-foreground">{r.requestTitle}</p><Tag tone="teal">{L("فزتَ بها", "Won")}</Tag></div>
      <p className="mt-1 text-xs text-muted-foreground"><Num>{r.requestNo}</Num> · <Num>{r.quoteNo}</Num></p>
      <div className="mt-3 flex items-center justify-between text-sm"><Money value={r.grandTotal} currency={r.currency} className="font-semibold" /><span className="text-xs text-muted-foreground">{fmtDate(r.decidedAt ?? r.updatedAt, locale as never)}</span></div>
    </Link>
  ))}</div>;
}
