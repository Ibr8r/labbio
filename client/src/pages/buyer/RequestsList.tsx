import { JoinedGroups } from "./GroupRequest";
import { useEffect, useState } from "react";
import { Link, useLocation } from "wouter";
import { ChevronLeft, ChevronRight, Plus, Search } from "lucide-react";
import { useI18n } from "@/i18n";
import { trpc } from "@/lib/trpc";
import { fmtDate, fmtRel } from "@/lib/format";
import { useMe } from "@/lib/me";
import { RequestOwnerTag } from "@/components/app/RequestOwnerTag";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { DataTable, type Column } from "@/components/app/DataTable";
import { Countdown, EmptyState, Money, Num, PageHeader, SimpleSelect, StatusBadge } from "@/components/app/ui";
import { REPEATABLE_STATUSES, RepeatRequestButton } from "./RepeatRequest";
import { CategoryCrumb, ModeBadge, useBuyerCatalog, useDebounced, VisibilityBadge, type RequestRow } from "./_shared";

const STATUSES = ["draft", "pending_approval", "published", "closed", "awarded", "partially_awarded", "no_award", "in_progress", "completed", "cancelled", "expired", "disputed"];
const PAGE_SIZE = 50;

export default function RequestsList() {
  const { t, L, locale } = useI18n();
  const [, nav] = useLocation();
  const me = useMe();
  const catalog = useBuyerCatalog();
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(PAGE_SIZE);
  // a dashboard figure opens the list already filtered (?status=published)
  const [status, setStatus] = useState(() => { const v = new URLSearchParams(window.location.search).get("status") ?? ""; return (STATUSES as readonly string[]).includes(v) ? v : ""; });
  // the personal account lists personal requests only; an old "?org=" link opens that company's own list
  const [orgId] = useState(() => new URLSearchParams(window.location.search).get("org") ?? "");
  const [categoryId, setCategoryId] = useState("");
  const [mode, setMode] = useState<"" | "rfq" | "auction" | "sealed">("");
  const [search, setSearch] = useState("");
  const q = useDebounced(search);
  const memberships = (me.data?.memberships ?? []).filter((m) => m.type === "buyer_company");
  const validOrg = memberships.some((m) => m.orgId === orgId) ? orgId : "";
  useEffect(() => { if (validOrg) nav(`/company/requests?org=${validOrg}`, { replace: true }); }, [validOrg, nav]);
  const query = trpc.request.mine.useQuery({ page, pageSize, status: status || undefined, account: "buyer", categoryId: categoryId || undefined, mode: mode || undefined, q: q.trim() || undefined });
  const pages = Math.max(1, Math.ceil((query.data?.total ?? 0) / pageSize));
  const reset = () => { setPage(1); };
  const categories = (catalog.data ?? []).filter((c) => (c.level === 2 || c.level === 3) && c.isActive).map((c) => ({ value: c.id, label: locale === "ar" ? c.nameAr : c.nameEn }));
  const columns: Column<RequestRow>[] = [
    { key: "requestNo", header: L("رقم الطلب", "Request no."), cell: (r) => <span className="num whitespace-nowrap text-xs text-muted-foreground">{r.requestNo}</span>, sortValue: (r) => r.requestNo, csv: (r) => r.requestNo },
    { key: "title", header: L("الطلب", "Request"), cell: (r) => <div className="min-w-56"><Link href={`/app/requests/${r.id}`} className="font-semibold text-foreground hover:text-teal">{r.title}</Link><div className="mt-1"><RequestOwnerTag orgId={r.buyerOrgId} /></div><div className="mt-1 max-w-xs"><CategoryCrumb categoryId={r.categoryId} categories={catalog.data} /></div></div>, sortValue: (r) => r.title, searchValue: (r) => r.title },
    { key: "mode", header: L("آلية المنافسة", "Competition"), cell: (r) => <div className="flex flex-col items-start gap-1.5"><ModeBadge mode={r.competitionMode} /><VisibilityBadge visibility={r.visibility} /></div>, sortValue: (r) => r.competitionMode, searchValue: (r) => `${t(`mode.${r.competitionMode}`)} ${t(`vis.${r.visibility}`)}` },
    { key: "status", header: t("a.status"), cell: (r) => <StatusBadge kind="request" status={r.status} />, sortValue: (r) => r.status, searchValue: (r) => t(`st.request.${r.status}`) },
    { key: "offers", header: t("nav.offers"), cell: (r) => <Num>{r.offersReceived}</Num>, sortValue: (r) => r.offersReceived, searchValue: (r) => r.offersReceived },
    { key: "deadline", header: L("إغلاق العروض", "Offers deadline"), cell: (r) => <div className="min-w-28"><p className="text-xs">{fmtDate(r.quotesDeadline, locale)}</p>{r.status === "published" && <Countdown to={r.quotesDeadline} className="mt-1 block text-xs text-muted-foreground" />}</div>, sortValue: (r) => new Date(r.quotesDeadline).getTime(), searchValue: (r) => fmtDate(r.quotesDeadline, locale) },
    { key: "budget", header: t("m.budget"), cell: (r) => r.budgetVisible ? <Money value={r.budget} currency={r.currency} /> : <span className="text-xs text-muted-foreground">{L("مخفية", "Hidden")}</span>, sortValue: (r) => r.budgetVisible ? Number(r.budget ?? 0) : null, searchValue: (r) => r.budgetVisible ? `${r.currency} ${r.budget ?? ""}` : L("مخفية", "Hidden"), hideOnMobile: true },
    { key: "updated", header: L("آخر تحديث", "Updated"), cell: (r) => <span className="text-xs text-muted-foreground">{fmtRel(r.updatedAt, locale)}</span>, sortValue: (r) => new Date(r.updatedAt).getTime(), searchValue: (r) => fmtRel(r.updatedAt, locale), hideOnMobile: true },
    { key: "again", header: <span className="sr-only">{t("a.actions")}</span>, cell: (r) => REPEATABLE_STATUSES.includes(r.status) ? <span onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}><RepeatRequestButton id={r.id} variant="ghost" className="whitespace-nowrap" /></span> : null },
  ];
  return <>
    <PageHeader title={t("nav.requests")} subtitle={L("إدارة طلباتك من المسودة إلى المقارنة والترسية.", "Manage your requests from draft through comparison and award.")} actions={<Button asChild><Link href="/request?for=me"><Plus className="size-4" aria-hidden />{L("طلب شخصي جديد", "New personal request")}</Link></Button>} />
    <div className="mb-4"><JoinedGroups /></div>
    <div className="mb-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
      <SimpleSelect value={status} onChange={(v) => { setStatus(v); reset(); }} options={[{ value: "", label: L("كل الحالات", "All statuses") }, ...STATUSES.map((s) => ({ value: s, label: t(`st.request.${s}`) }))]} ariaLabel={t("a.status")} />
      <SimpleSelect value={categoryId} onChange={(v) => { setCategoryId(v); reset(); }} options={[{ value: "", label: L("كل الفئات", "All categories") }, ...categories]} ariaLabel={L("تصفية حسب الفئة", "Filter by category")} />
      <SimpleSelect value={mode} onChange={(v) => { setMode(v as "" | "rfq" | "auction" | "sealed"); reset(); }} options={[{ value: "", label: L("كل آليات المنافسة", "All competition modes") }, ...["rfq", "auction", "sealed"].map((m) => ({ value: m, label: t(`mode.${m}`) }))]} ariaLabel={L("تصفية حسب آلية المنافسة", "Filter by competition mode")} />
      <SimpleSelect value={String(pageSize)} onChange={(v) => { setPageSize(Number(v)); reset(); }} options={[{ value: "50", label: L("50 طلباً", "50 requests") }]} ariaLabel={t("dt.perPage")} />
    </div>
    <DataTable data={query.data?.items} columns={columns} rowKey={(r) => r.id} isLoading={query.isLoading || me.isLoading} error={query.error} onRetry={() => void query.refetch()} onRowClick={(r) => nav(`/app/requests/${r.id}`)} filters={[{ key: "mode", label: L("آلية المنافسة", "Competition mode"), options: ["rfq", "auction", "sealed"].map((m) => ({ value: m, label: t(`mode.${m}`) })), predicate: (r, v) => r.competitionMode === v }]} pageSizeOptions={[pageSize]} initialPageSize={pageSize} exportName={L("طلباتي", "my-requests")} toolbar={<div className="relative w-full sm:w-64"><Search className="pointer-events-none absolute inset-y-0 start-3 my-auto size-4 text-muted-foreground" aria-hidden /><Input aria-label={L("ابحث في الطلبات", "Search requests")} placeholder={L("ابحث عن طلب…", "Search requests…")} value={search} onChange={(e) => { setSearch(e.target.value); reset(); }} className="ps-9" maxLength={120} /></div>} emptyTitle={L("لا توجد طلبات في هذه النتيجة", "No requests found")} empty={L("ابدأ طلباً جديداً، أو غيّر الفلاتر للبحث ضمن طلباتك.", "Post a new request, or change the filters to search your requests.")} footer={<div className="flex flex-wrap items-center justify-between gap-3 text-xs text-muted-foreground"><p>{q.trim() !== search.trim() ? L("جارٍ البحث…", "Searching…") : L("طلباتك في هذا الحساب", "Your requests in this account")} · <Num>{query.data?.total ?? "—"}</Num> {t("a.results")}<span className="ms-2">{L("تصدير CSV للصفحة الحالية", "CSV exports the current page")}</span></p><div className="flex items-center gap-2"><Button size="icon" variant="outline" className="size-8" onClick={() => setPage((p) => Math.max(1, p - 1))} disabled={page <= 1 || query.isFetching} aria-label={t("a.prev")}><ChevronLeft className="size-4 rtl:rotate-180" aria-hidden /></Button><span className="num">{page} / {pages}</span><Button size="icon" variant="outline" className="size-8" onClick={() => setPage((p) => Math.min(pages, p + 1))} disabled={page >= pages || query.isFetching} aria-label={t("a.next")}><ChevronRight className="size-4 rtl:rotate-180" aria-hidden /></Button></div></div>} />
  </>;
}
