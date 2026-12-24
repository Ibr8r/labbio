import { useEffect, useRef, useState } from "react";
import { Link, useLocation } from "wouter";
import { ChevronLeft, ChevronRight, Plus } from "lucide-react";
import { useI18n } from "@/i18n";
import { trpc } from "@/lib/trpc";
import { fmtDate } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { DataTable, type Column } from "@/components/app/DataTable";
import { ErrorState, Money, Note, Num, Section, SimpleSelect, Spinner, StatusBadge } from "@/components/app/ui";
import { REPEATABLE_STATUSES, RepeatRequestButton } from "@/pages/buyer/RepeatRequest";
import { TemplatesSection } from "./RequestTemplates";
import { CompanyHeader, orgCan, orgHref, useOrg, type RequestRow } from "./_shared";

const REQUEST_STATUSES = ["draft", "pending_approval", "published", "closed", "awarded", "partially_awarded", "no_award", "in_progress", "completed", "cancelled", "expired", "disputed"];

export default function CompanyRequests() {
  const { L, t, locale } = useI18n();
  const { orgId, role } = useOrg();
  const [, nav] = useLocation();
  const [q, setQ] = useState("");
  const [search, setSearch] = useState("");
  // a dashboard figure opens the list already filtered (?status=published)
  const [status, setStatus] = useState(() => new URLSearchParams(window.location.search).get("status")?.replace(/[^a-z_]/g, "") ?? "");
  const [page, setPage] = useState(1);
  const prevOrg = useRef(orgId);
  useEffect(() => { const timer = window.setTimeout(() => { setSearch(q); setPage(1); }, 250); return () => window.clearTimeout(timer); }, [q]);
  useEffect(() => { if (prevOrg.current === orgId) return; prevOrg.current = orgId; setPage(1); setQ(""); setSearch(""); setStatus(""); }, [orgId]);
  const query = trpc.request.mine.useQuery({ orgId, page, pageSize: 100, q: search || undefined, status: status || undefined }, { enabled: Boolean(orgId) });
  const members = trpc.org.members.useQuery({ orgId }, { enabled: Boolean(orgId) });
  const requester = (id: number) => members.data?.find((m) => m.userId === id)?.name || L("عضو الشركة", "Organization member");
  const canCreate = orgCan(role, "create");
  const columns: Column<RequestRow>[] = [
    { key: "requestNo", header: L("رقم الطلب", "Request no."), cell: (r) => <Link href={`/company/requests/${r.id}`} className="font-semibold text-teal hover:underline"><Num>{r.requestNo}</Num></Link>, searchValue: (r) => r.requestNo, sortValue: (r) => r.requestNo },
    { key: "title", header: L("الطلب", "Request"), cell: (r) => <Link href={`/company/requests/${r.id}`} className="block max-w-80 font-medium text-foreground hover:text-teal">{r.title}</Link>, searchValue: (r) => r.title, sortValue: (r) => r.title },
    { key: "status", header: t("a.status"), cell: (r) => <StatusBadge kind="request" status={r.status} />, searchValue: (r) => t(`st.request.${r.status}`), sortValue: (r) => r.status },
    { key: "requester", header: L("مقدم الطلب", "Requested by"), cell: (r) => <span>{requester(r.createdByUserId)}</span>, searchValue: (r) => requester(r.createdByUserId), hideOnMobile: true },
    { key: "offers", header: L("العروض", "Offers"), cell: (r) => <Num>{r.offersReceived}</Num>, sortValue: (r) => r.offersReceived, csv: (r) => r.offersReceived },
    { key: "budget", header: L("الميزانية — AED", "Budget — AED"), cell: (r) => r.budgetVisible && r.budget != null ? <Money value={r.budget} currency={r.currency} /> : <span className="text-muted-foreground">{L("غير معلنة", "Not disclosed")}</span>, searchValue: (r) => r.budgetVisible ? r.budget ?? "" : "", sortValue: (r) => r.budgetVisible && r.budget ? Number(r.budget) : null, hideOnMobile: true },
    { key: "deadline", header: L("آخر موعد للعروض", "Offers deadline"), cell: (r) => <span className="whitespace-nowrap">{fmtDate(r.quotesDeadline, locale, true)}</span>, sortValue: (r) => new Date(r.quotesDeadline).getTime(), csv: (r) => new Date(r.quotesDeadline).toISOString(), hideOnMobile: true },
    { key: "updated", header: L("آخر تحديث", "Updated"), cell: (r) => <span className="whitespace-nowrap text-muted-foreground">{fmtDate(r.updatedAt, locale, true)}</span>, sortValue: (r) => new Date(r.updatedAt).getTime(), csv: (r) => new Date(r.updatedAt).toISOString(), hideOnMobile: true },
    { key: "again", header: <span className="sr-only">{t("a.actions")}</span>, cell: (r) => canCreate && REPEATABLE_STATUSES.includes(r.status) ? <span onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}><RepeatRequestButton id={r.id} variant="ghost" className="whitespace-nowrap" /></span> : null },
  ];
  const total = query.data?.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / 100));
  return <>
    <CompanyHeader title={t("nav.requests")} subtitle={L("جميع طلبات شركتك، بما فيها الطلبات التي ينشئها أعضاء الفريق.", "All requests for your organization, including requests created by team members.")} actions={<Button disabled={!canCreate} title={!canCreate ? L("إنشاء طلبات الشركة يتطلب صلاحية إنشاء الطلب", "Creating organization requests requires request-creation permission") : undefined} asChild={canCreate}>{canCreate ? <Link href={`/request?kind=procurement&org=${encodeURIComponent(orgId)}`}><Plus className="size-4" aria-hidden />{L("طلب شراء جديد للشركة", "New company purchase request")}</Link> : <span><Plus className="size-4" aria-hidden />{L("طلب باسم الشركة", "Post request for the company")}</span>}</Button>} />
    <Note className="mb-5">{L("يفتح الزر الطلب الذكي باسم الشركة المختارة، ويمكنك تغييرها في خطوة المراجعة. للبنود المتعددة والمزاد العكسي اختر «الطلب الاحترافي» من المراجعة. دور الموظف ومدير المشاريع يسمح بحفظ المسودات فقط؛ النشر للمالك أو المدير أو مسؤول المشتريات.", "The button opens the smart request in the selected company's name; you can change the company at review. For multiple items or reverse auctions, choose the professional request at review. Employees and project managers can save drafts only; the owner, a manager or procurement publishes.")}</Note>
    <TemplatesSection orgId={orgId} canCreate={canCreate} />
    <Section>
      <div className="mb-4 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between"><p className="text-sm text-muted-foreground"><Num>{total}</Num> {L("طلب في الشركة المختارة", "requests in the selected organization")}</p><div className="w-full sm:w-52"><SimpleSelect ariaLabel={t("a.status")} value={status || "__all"} onChange={(v) => { setStatus(v === "__all" ? "" : v); setPage(1); }} options={[{ value: "__all", label: L("جميع الحالات", "All statuses") }, ...REQUEST_STATUSES.map((s) => ({ value: s, label: t(`st.request.${s}`) }))]} /></div></div>
      <DataTable data={query.data?.items} columns={columns} rowKey={(r) => r.id} isLoading={query.isLoading || query.isFetching} error={query.error} onRetry={() => void query.refetch()} onRowClick={(r) => nav(`/company/requests/${r.id}`)} exportName="company-requests" initialPageSize={50} pageSizeOptions={[25, 50, 100]} emptyTitle={L("لا توجد طلبات للعرض", "No requests to show")} empty={search || status ? L("جرّب تغيير البحث أو الحالة.", "Try a different search or status.") : L("أنشئ طلب الشركة الأول للبدء.", "Create your organization’s first request to get started.")} />
      {query.error ? <ErrorState error={query.error} onRetry={() => void query.refetch()} className="mt-4" /> : null}
      {members.error ? <ErrorState error={members.error} onRetry={() => void members.refetch()} className="mt-4" /> : null}
      {pages > 1 ? <div className="mt-4 flex flex-wrap items-center justify-between gap-3 text-sm"><span className="text-muted-foreground">{L("تُحمّل دفعة من الطلبات", "Requests loaded in pages")} · <Num>{Math.min(total, page * 100)} / {total}</Num></span><div className="flex items-center gap-2"><Button variant="outline" size="sm" disabled={page <= 1 || query.isFetching} onClick={() => setPage((p) => Math.max(1, p - 1))}><ChevronLeft className="size-4 rtl:rotate-180" />{t("a.prev")}</Button><span>{L("صفحة", "Page")} <Num>{page} / {pages}</Num></span><Button variant="outline" size="sm" disabled={page >= pages || query.isFetching} onClick={() => setPage((p) => p + 1)}>{t("a.next")}<ChevronRight className="size-4 rtl:rotate-180" /></Button>{query.isFetching ? <Spinner /> : null}</div></div> : null}
      <p className="mt-3 text-xs text-muted-foreground">{L("حد التحميل 100 طلب لكل دفعة. البحث والحالة ؛ الفرز والتصدير يغطيان الطلبات المحمّلة حالياً.", "The platform returns at most 100 requests per page. Search and status filtering run on the platform; sorting and CSV cover the currently loaded page.")}</p>
    </Section>
  </>;
}
