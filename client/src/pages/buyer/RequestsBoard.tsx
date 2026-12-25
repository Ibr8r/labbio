import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link, useLocation } from "wouter";
import { ArrowRight, ChevronLeft, ChevronRight, Clock3, LayoutGrid, Rows3, Search, SlidersHorizontal, X } from "lucide-react";
import { useI18n } from "@/i18n";
import { trpc } from "@/lib/trpc";
import { fmtDate, fmtRel } from "@/lib/format";
import { requestKindLabel } from "@/lib/requestKind";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { DataTable, type Column } from "@/components/app/DataTable";
import { EmptyState, ErrorState, Field, Money, Num, SimpleSelect, SkeletonRows, StatusBadge, Tag } from "@/components/app/ui";
import { REPEATABLE_STATUSES, RepeatRequestButton } from "./RepeatRequest";
import { useBuyerCatalog, useDebounced, type RequestRow } from "./_shared";

export const REQUEST_GROUPS = ["decide", "open", "progress", "drafts", "ended"] as const;
type Group = (typeof REQUEST_GROUPS)[number];
type Tab = Group | "all";
const REQUEST_TYPES = ["service", "recurring", "supply", "rental", "multiphase", "rfq", "rfp"] as const;
const STATUSES = ["draft", "pending_approval", "published", "closed", "awarded", "partially_awarded", "no_award", "in_progress", "completed", "cancelled", "expired", "disputed"];

type Props = {
  /** the company whose requests these are; without it, the personal account's own requests */
  orgId?: string;
  base: "/app" | "/company";
  /** the table is a company tool: individuals always see cards */
  allowTable?: boolean;
  canRepeat?: boolean;
  /** company: who raised the request */
  requester?: (userId: number) => string;
  exportName: string;
};

/** «My requests»: tabs with counts, one search box, a «Filter» button, and cards (or the company table). */
export function RequestsBoard({ orgId, base, allowTable = false, canRepeat = true, requester, exportName }: Props) {
  const { t, L, locale, bi } = useI18n();
  const [, nav] = useLocation();
  const catalog = useBuyerCatalog();
  const regions = trpc.catalog.regions.useQuery(undefined, { staleTime: 60_000 });
  const params = new URLSearchParams(window.location.search);
  const [tab, setTab] = useState<Tab>(() => { const v = params.get("tab"); return (REQUEST_GROUPS as readonly string[]).includes(v ?? "") ? (v as Group) : "all"; });
  // an older dashboard link opens the list on one status (?status=published): kept as a removable filter
  const [status, setStatus] = useState(() => { const v = params.get("status") ?? ""; return STATUSES.includes(v) ? v : ""; });
  const [search, setSearch] = useState("");
  const q = useDebounced(search);
  const [requestType, setRequestType] = useState("");
  const [categoryId, setCategoryId] = useState("");
  const [emirateCode, setEmirateCode] = useState("");
  const [mode, setMode] = useState<"" | "rfq" | "auction" | "sealed">("");
  const [branchId, setBranchId] = useState("");
  const [costCenterId, setCostCenterId] = useState("");
  const [page, setPage] = useState(1);
  const [view, setView] = useState<"cards" | "table">(() => allowTable && localStorage.getItem("labbio-requests-view") !== "cards" ? "table" : "cards");
  const pageSize = view === "table" ? 50 : 24;
  const prevOrg = useRef(orgId);
  useEffect(() => { if (prevOrg.current === orgId) return; prevOrg.current = orgId; setPage(1); setSearch(""); setStatus(""); setBranchId(""); setCostCenterId(""); }, [orgId]);
  const branches = trpc.org.branches.useQuery({ orgId: orgId ?? "" }, { enabled: Boolean(orgId), staleTime: 60_000 });
  const costCenters = trpc.org.costCenters.useQuery({ orgId: orgId ?? "" }, { enabled: Boolean(orgId), staleTime: 60_000 });
  const query = trpc.request.mine.useQuery({
    ...(orgId ? { orgId } : { account: "buyer" as const }),
    page, pageSize,
    group: tab === "all" ? undefined : tab,
    status: status || undefined,
    q: q.trim() || undefined,
    requestType: (requestType || undefined) as never,
    categoryId: categoryId || undefined,
    emirateCode: emirateCode || undefined,
    mode: mode || undefined,
    branchId: branchId || undefined,
    costCenterId: costCenterId || undefined,
  }, { placeholderData: (prev) => prev });
  const groups = query.data?.groups;
  const total = query.data?.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const byId = useMemo(() => new Map((catalog.data ?? []).map((c) => [c.id, c])), [catalog.data]);
  const categoryName = (id: string | null | undefined) => { const c = id ? byId.get(id) : undefined; return c ? bi({ ar: c.nameAr, en: c.nameEn }) : null; };
  const categories = (catalog.data ?? []).filter((c) => (c.level === 2 || c.level === 3) && c.isActive).map((c) => ({ value: c.id, label: locale === "ar" ? c.nameAr : c.nameEn }));
  const emirates = (regions.data ?? []).filter((r) => r.kind === "emirate").map((r) => ({ value: r.code, label: bi(r) }));
  const activeFilters = [requestType, categoryId, emirateCode, mode, branchId, costCenterId].filter(Boolean).length;
  const clearFilters = () => { setRequestType(""); setCategoryId(""); setEmirateCode(""); setMode(""); setBranchId(""); setCostCenterId(""); setPage(1); };
  const reset = () => setPage(1);
  const href = (r: RequestRow) => `${base}/requests/${r.id}`;
  const tabs: Array<{ key: Tab; label: string; count?: number; tone?: "amber" }> = [
    { key: "decide", label: L("تحتاج قرارك", "Needs your decision"), count: groups?.decide, tone: "amber" },
    { key: "open", label: L("مفتوحة", "Open"), count: groups?.open },
    { key: "progress", label: L("قيد التنفيذ", "In progress"), count: groups?.progress },
    { key: "drafts", label: L("مسودات", "Drafts"), count: groups?.drafts },
    { key: "ended", label: L("منتهية", "Ended"), count: groups?.ended },
    { key: "all", label: L("الكل", "All"), count: groups?.all },
  ];
  function nextStep(r: RequestRow): { label: string; to?: string; repeat?: boolean } {
    if (r.status === "draft") return { label: L("أكمل وانشر", "Finish & publish"), to: `${href(r)}/edit` };
    if (r.status === "pending_approval") return { label: L("تابع الموافقة", "Follow approval"), to: `${href(r)}?tab=approvals` };
    if ((r.status === "published" || r.status === "closed") && r.quotesCount > 0) return { label: L("قارن واختر", "Compare & choose"), to: `${href(r)}?tab=offers` };
    if (r.status === "published") return { label: L("وسّع طلبك", "Widen your request"), to: href(r) };
    if (r.status === "closed") return { label: L("أعد فتح الطلب", "Re-open the request"), to: href(r) };
    if (r.status === "partially_awarded") return { label: L("استكمل الترسية", "Award the rest"), to: `${href(r)}?tab=offers` };
    if (["awarded", "in_progress", "disputed"].includes(r.status)) return { label: L("تابع التنفيذ", "Follow the work"), to: href(r) };
    if (canRepeat && REPEATABLE_STATUSES.includes(r.status)) return { label: L("اطلبه مرة ثانية", "Order again"), repeat: true };
    return { label: L("عرض الطلب", "View request"), to: href(r) };
  }
  const offersLine = (r: RequestRow): ReactNode => r.offersReceived ? <span><Num>{r.offersReceived}</Num> {r.offersReceived === 1 ? L("عرض", "offer") : r.offersReceived === 2 ? L("عرضان", "offers") : r.offersReceived <= 10 ? L("عروض", "offers") : L("عرضاً", "offers")}{r.lowestOffer && <> · {L("أقلها", "lowest")} <Money value={r.lowestOffer} currency={r.currency} /></>}</span> : <span className="text-muted-foreground">{r.status === "draft" ? L("لم يُنشر بعد", "Not published yet") : L("لا عروض بعد", "No offers yet")}</span>;
  const timeLine = (r: RequestRow): ReactNode => r.status === "published"
    ? <span className={new Date(r.quotesDeadline).getTime() - Date.now() < 24 * 3600_000 ? "text-amber-700 dark:text-amber-300" : undefined}>{L("تُغلق العروض", "Offers close")} {fmtRel(r.quotesDeadline, locale)}</span>
    : <span>{L("آخر تحديث", "Updated")} {fmtRel(r.updatedAt, locale)}</span>;

  const columns: Column<RequestRow>[] = [
    { key: "title", header: L("الطلب", "Request"), cell: (r) => <div className="min-w-48 max-w-72"><Link href={href(r)} className="block font-medium text-foreground hover:text-teal">{r.title}</Link><p className="mt-0.5 text-xs text-muted-foreground"><span className="num whitespace-nowrap">{r.requestNo}</span>{categoryName(r.categoryId) && <> · {categoryName(r.categoryId)}</>}</p></div>, sortValue: (r) => r.title, csv: (r) => `${r.requestNo} ${r.title}` },
    { key: "status", header: t("a.status"), cell: (r) => <StatusBadge kind="request" status={r.status} />, sortValue: (r) => r.status, csv: (r) => t(`st.request.${r.status}`) },
    ...(requester ? [{ key: "requester", header: L("مقدم الطلب", "Requested by"), cell: (r: RequestRow) => <span className="text-xs">{requester(r.createdByUserId)}</span>, csv: (r: RequestRow) => requester(r.createdByUserId), hideOnMobile: true }] : []),
    { key: "offers", header: L("العروض", "Offers"), cell: (r) => <span className="whitespace-nowrap">{offersLine(r)}</span>, sortValue: (r) => r.offersReceived, csv: (r) => r.offersReceived },
    { key: "deadline", header: L("إغلاق العروض", "Offers close"), cell: (r) => <span className="whitespace-nowrap text-xs">{fmtDate(r.quotesDeadline, locale)}</span>, sortValue: (r) => new Date(r.quotesDeadline).getTime(), csv: (r) => new Date(r.quotesDeadline).toISOString(), hideOnMobile: true },
    { key: "next", header: <span className="sr-only">{L("الخطوة التالية", "Next step")}</span>, cell: (r) => { const n = nextStep(r); return <span onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>{n.repeat ? <RepeatRequestButton id={r.id} variant="ghost" className="whitespace-nowrap" /> : <Button size="sm" variant="ghost" asChild><Link href={n.to!} className="whitespace-nowrap">{n.label}</Link></Button>}</span>; } },
  ];

  const filterPanel = <div className="grid gap-3 sm:grid-cols-2">
    <Field label={L("نوع الطلب", "Request type")}><SimpleSelect value={requestType} onChange={(v) => { setRequestType(v); reset(); }} ariaLabel={L("نوع الطلب", "Request type")} options={[{ value: "", label: L("كل الأنواع", "All types") }, ...REQUEST_TYPES.map((x) => ({ value: x, label: t(`type.${x}`) }))]} /></Field>
    <Field label={L("الخدمة", "Service")}><SimpleSelect value={categoryId} onChange={(v) => { setCategoryId(v); reset(); }} ariaLabel={L("الخدمة", "Service")} options={[{ value: "", label: L("كل الخدمات", "All services") }, ...categories]} /></Field>
    <Field label={L("الإمارة", "Emirate")}><SimpleSelect value={emirateCode} onChange={(v) => { setEmirateCode(v); reset(); }} ariaLabel={L("الإمارة", "Emirate")} options={[{ value: "", label: L("كل الإمارات", "All emirates") }, ...emirates]} /></Field>
    <Field label={L("آلية المنافسة", "Competition mode")}><SimpleSelect value={mode} onChange={(v) => { setMode(v as typeof mode); reset(); }} ariaLabel={L("آلية المنافسة", "Competition mode")} options={[{ value: "", label: L("كل الآليات", "All modes") }, ...(["rfq", "auction", "sealed"] as const).map((m) => ({ value: m, label: t(`mode.${m}`) }))]} /></Field>
    {orgId && <Field label={L("الفرع", "Branch")}><SimpleSelect value={branchId} onChange={(v) => { setBranchId(v); reset(); }} ariaLabel={L("الفرع", "Branch")} options={[{ value: "", label: L("كل الفروع", "All branches") }, ...(branches.data ?? []).map((b) => ({ value: b.id, label: b.name }))]} /></Field>}
    {orgId && <Field label={L("مركز التكلفة", "Cost center")}><SimpleSelect value={costCenterId} onChange={(v) => { setCostCenterId(v); reset(); }} ariaLabel={L("مركز التكلفة", "Cost center")} options={[{ value: "", label: L("كل المراكز", "All cost centers") }, ...(costCenters.data ?? []).map((c) => ({ value: c.id, label: `${c.code} · ${c.name}` }))]} /></Field>}
    {activeFilters > 0 && <Button variant="ghost" size="sm" className="justify-self-start sm:col-span-2" onClick={clearFilters}><X className="size-4" aria-hidden />{L("مسح التصفية", "Clear filters")}</Button>}
  </div>;

  return <div className="space-y-4" data-testid="requests-board">
    <div className="scroll-x -mx-1 px-1 pb-1" role="tablist" aria-label={L("تصنيف الطلبات", "Request groups")}>
      <div className="flex w-max gap-1.5">{tabs.map((x) => <button key={x.key} type="button" role="tab" aria-selected={tab === x.key} data-testid={`req-tab-${x.key}`} onClick={() => { setTab(x.key); reset(); }} className={`inline-flex items-center gap-1.5 rounded-full border px-3.5 py-1.5 text-sm font-medium transition-colors ${tab === x.key ? "border-teal bg-teal text-white" : "border-border bg-background text-foreground hover:border-teal/50"}`}>
        {x.label}{x.count !== undefined && <span className={`num rounded-full px-1.5 text-xs ${tab === x.key ? "bg-white/20" : x.tone === "amber" && x.count > 0 ? "bg-amber-500 text-white" : "bg-muted text-muted-foreground"}`}>{x.count}</span>}
      </button>)}</div>
    </div>
    <div className="flex flex-wrap items-center gap-2">
      <div className="relative min-w-0 flex-1 sm:max-w-sm"><Search className="pointer-events-none absolute inset-y-0 start-3 my-auto size-4 text-muted-foreground" aria-hidden /><Input aria-label={L("ابحث في الطلبات", "Search requests")} placeholder={L("ابحث بالعنوان أو الرقم…", "Search by title or number…")} value={search} onChange={(e) => { setSearch(e.target.value); reset(); }} className="ps-9" maxLength={120} data-testid="req-search" /></div>
      <Popover><PopoverTrigger asChild><Button variant="outline" data-testid="req-filter"><SlidersHorizontal className="size-4" aria-hidden />{L("تصفية", "Filter")}{activeFilters > 0 && <span className="num rounded-full bg-teal px-1.5 text-xs text-white">{activeFilters}</span>}</Button></PopoverTrigger><PopoverContent align="end" className="w-[min(92vw,30rem)]">{filterPanel}</PopoverContent></Popover>
      {allowTable && <div className="hidden items-center rounded-lg border border-border p-0.5 md:flex" role="group" aria-label={L("طريقة العرض", "View")}>
        <Button size="sm" variant={view === "cards" ? "secondary" : "ghost"} aria-pressed={view === "cards"} onClick={() => { setView("cards"); localStorage.setItem("labbio-requests-view", "cards"); reset(); }}><LayoutGrid className="size-4" aria-hidden />{L("بطاقات", "Cards")}</Button>
        <Button size="sm" variant={view === "table" ? "secondary" : "ghost"} aria-pressed={view === "table"} onClick={() => { setView("table"); localStorage.setItem("labbio-requests-view", "table"); reset(); }}><Rows3 className="size-4" aria-hidden />{L("جدول", "Table")}</Button>
      </div>}
    </div>
    {status && <div><Tag tone="teal">{t("a.status")}: {t(`st.request.${status}`)}<button type="button" className="ms-1" aria-label={L("إزالة", "Remove")} onClick={() => { setStatus(""); reset(); }}><X className="size-3.5" aria-hidden /></button></Tag></div>}
    {query.error ? <ErrorState error={query.error} onRetry={() => void query.refetch()} />
      : allowTable && view === "table"
        ? <div className="hidden md:block"><DataTable data={query.data?.items} columns={columns} rowKey={(r) => r.id} isLoading={query.isLoading} onRowClick={(r) => nav(href(r))} exportName={exportName} initialPageSize={pageSize} pageSizeOptions={[pageSize]} emptyTitle={L("لا توجد طلبات هنا", "No requests here")} /></div>
        : null}
    {!query.error && <div className={allowTable && view === "table" ? "md:hidden" : undefined}>
      {query.isLoading ? <SkeletonRows rows={4} /> : !(query.data?.items.length) ? <EmptyState title={L("لا توجد طلبات هنا", "No requests here")} hint={search || activeFilters || status ? L("جرّب بحثاً آخر أو امسح التصفية.", "Try another search or clear the filters.") : tab === "decide" ? L("لا شيء ينتظر قرارك الآن.", "Nothing is waiting for your decision now.") : L("ابدأ طلباً جديداً من الزر في الأعلى.", "Start a new request from the button above.")} />
        : <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3" data-testid="req-cards">{query.data.items.map((r) => { const n = nextStep(r); return <li key={r.id} className="surface flex flex-col gap-3 p-4" data-testid="req-card">
          <div className="flex items-start justify-between gap-2"><Link href={href(r)} className="min-w-0 font-semibold leading-snug text-foreground hover:text-teal">{r.title}</Link><StatusBadge kind="request" status={r.status} /></div>
          <div className="flex flex-wrap items-center gap-1.5 text-xs"><Tag>{requestKindLabel(r, t, L)}</Tag>{r.emergency && <Tag tone="amber">{L("عاجل", "Urgent")}</Tag>}{categoryName(r.categoryId) && <span className="text-muted-foreground">{categoryName(r.categoryId)}</span>}<span className="num ms-auto text-muted-foreground">{r.requestNo}</span></div>
          <div className="space-y-1 text-sm">{offersLine(r)}<p className="flex items-center gap-1.5 text-xs text-muted-foreground"><Clock3 className="size-3.5" aria-hidden />{timeLine(r)}</p>{requester && <p className="text-xs text-muted-foreground">{L("مقدم الطلب:", "Requested by:")} {requester(r.createdByUserId)}</p>}</div>
          <div className="mt-auto">{n.repeat ? <RepeatRequestButton id={r.id} className="w-full" /> : <Button size="sm" variant={["decide"].includes(tab) || (r.quotesCount > 0 && ["published", "closed"].includes(r.status)) ? "default" : "outline"} className="w-full" asChild><Link href={n.to!}>{n.label}<ArrowRight className="size-4 rtl:rotate-180" aria-hidden /></Link></Button>}</div>
        </li>; })}</ul>}
    </div>}
    {pages > 1 && <div className="flex items-center justify-between gap-3 text-sm text-muted-foreground"><span><Num>{total}</Num> {t("a.results")}</span><div className="flex items-center gap-2"><Button size="icon" variant="outline" className="size-8" onClick={() => setPage((p) => Math.max(1, p - 1))} disabled={page <= 1 || query.isFetching} aria-label={t("a.prev")}><ChevronLeft className="size-4 rtl:rotate-180" aria-hidden /></Button><span className="num">{page} / {pages}</span><Button size="icon" variant="outline" className="size-8" onClick={() => setPage((p) => Math.min(pages, p + 1))} disabled={page >= pages || query.isFetching} aria-label={t("a.next")}><ChevronRight className="size-4 rtl:rotate-180" aria-hidden /></Button></div></div>}
  </div>;
}
