import { Link, useLocation } from "wouter";
import { ArrowRight, Building2, ClipboardList, FolderKanban, Gavel, HelpCircle, Inbox, Plus, ShieldCheck, Workflow, ListChecks, Search } from "lucide-react";
import { useI18n } from "@/i18n";
import { SavingsCard, FavoritesCard } from "@/components/app/BuyerInsights";
import { trpc } from "@/lib/trpc";
import { fmtRel } from "@/lib/format";
import { useMe } from "@/lib/me";
import { Button } from "@/components/ui/button";
import { DataTable, type Column } from "@/components/app/DataTable";
import { EmptyState, ErrorState, Money, Note, Num, PageHeader, PageSkeleton, Section, StatCard, StatusBadge } from "@/components/app/ui";
import { NextActions } from "@/components/app/NextActions";
import { CategoryCrumb, ModeBadge, useBuyerCatalog, type ProjectRow, type RequestRow } from "./_shared";

export default function Dashboard() {
  const { t, L, locale } = useI18n();
  const [, nav] = useLocation();
  const me = useMe();
  const catalog = useBuyerCatalog();
  // the personal account only: company requests and projects live in the company account
  const account = "buyer";
  const recent = trpc.request.mine.useQuery({ page: 1, pageSize: 5, account });
  const all = trpc.request.mine.useQuery({ page: 1, pageSize: 100, account });
  const open = trpc.request.mine.useQuery({ page: 1, pageSize: 1, status: "published", account });
  const projects = trpc.project.list.useQuery({ page: 1, pageSize: 4, side: "buyer", account });
  const activeProjects = trpc.project.list.useQuery({ page: 1, pageSize: 1, side: "buyer", status: "in_progress", account });
  const approvals = trpc.org.myApprovals.useQuery(undefined);
  const activeStates = new Set(["draft", "pending_approval", "published", "closed", "awarded", "partially_awarded", "in_progress", "disputed"]);
  const activeRequests = (all.data?.items ?? []).filter((r) => activeStates.has(r.status));
  const offersReceived = activeRequests.reduce((sum, r) => sum + r.quotesCount, 0);
  const retryStats = () => { void recent.refetch(); void all.refetch(); void open.refetch(); void projects.refetch(); void activeProjects.refetch(); void approvals.refetch(); };
  const requestColumns: Column<RequestRow>[] = [
    { key: "requestNo", header: L("رقم الطلب", "Request no."), cell: (r) => <Link href={`/app/requests/${r.id}`} className="num text-teal hover:underline">{r.requestNo}</Link>, sortValue: (r) => r.requestNo, searchValue: (r) => r.requestNo },
    { key: "title", header: t("a.details"), cell: (r) => <div className="min-w-44"><Link href={`/app/requests/${r.id}`} className="font-semibold hover:text-teal">{r.title}</Link><div className="mt-1"><CategoryCrumb categoryId={r.categoryId} categories={catalog.data} /></div></div>, searchValue: (r) => r.title },
    { key: "mode", header: L("آلية المنافسة", "Competition"), cell: (r) => <ModeBadge mode={r.competitionMode} />, sortValue: (r) => r.competitionMode, searchValue: (r) => t(`mode.${r.competitionMode}`), hideOnMobile: true },
    { key: "status", header: t("a.status"), cell: (r) => <StatusBadge kind="request" status={r.status} />, sortValue: (r) => r.status, searchValue: (r) => t(`st.request.${r.status}`) },
    { key: "offers", header: t("nav.offers"), cell: (r) => <Num>{r.quotesCount}</Num>, sortValue: (r) => r.quotesCount, searchValue: (r) => r.quotesCount },
    { key: "budget", header: t("m.budget"), cell: (r) => r.budgetVisible ? <Money value={r.budget} currency={r.currency} /> : L("مخفية", "Hidden"), searchValue: (r) => r.budgetVisible ? `${r.currency} ${r.budget ?? ""}` : "", hideOnMobile: true },
    { key: "updated", header: L("آخر تحديث", "Updated"), cell: (r) => <span className="text-xs text-muted-foreground">{fmtRel(r.updatedAt, locale)}</span>, sortValue: (r) => new Date(r.updatedAt).getTime(), searchValue: (r) => fmtRel(r.updatedAt, locale), hideOnMobile: true },
  ];
  const projectColumns: Column<ProjectRow>[] = [
    { key: "projectNo", header: L("رقم المشروع", "Project no."), cell: (p) => <Link className="num text-teal hover:underline" href={`/app/projects/${p.id}`}>{p.projectNo}</Link>, searchValue: (p) => p.projectNo },
    { key: "title", header: L("المشروع", "Project"), cell: (p) => <Link href={`/app/projects/${p.id}`} className="font-medium hover:text-teal">{p.title}</Link>, searchValue: (p) => p.title },
    { key: "status", header: t("a.status"), cell: (p) => <StatusBadge kind="project" status={p.status} />, searchValue: (p) => t(`st.project.${p.status}`) },
    { key: "progress", header: L("الإنجاز", "Progress"), cell: (p) => <Num>{p.progress}%</Num>, searchValue: (p) => p.progress, hideOnMobile: true },
  ];
  if (recent.isLoading) return <PageSkeleton />;
  if (recent.error) return <ErrorState error={recent.error} onRetry={retryStats} />;
  const hasRequests = (recent.data?.total ?? 0) > 0;
  const canShowEmptyRequests = !all.isError && !all.isLoading;
  const nextActions = [
    ...(approvals.data?.length ? [{ key: "approvals", title: L("راجع الموافقات المعلقة", "Review pending approvals"), hint: L("تأكد من الخطوة المطلوبة قبل نشر طلبات الشركة.", "Confirm the required step before publishing organization requests."), href: "/company/approvals", icon: <ListChecks className="size-5" aria-hidden /> }] : []),
    ...(offersReceived > 0 ? [{ key: "offers", title: L("قارن العروض الجديدة", "Compare new offers"), hint: L("افتح طلباً يحتوي على عروض واستخدم المقارنة المجهولة قبل اتخاذ القرار.", "Open a request with offers and use anonymous comparison before deciding."), href: "/app/requests", icon: <Search className="size-5" aria-hidden /> }] : []),
    ...(!hasRequests ? [{ key: "first-request", title: L("أنشئ أول طلب", "Create your first request"), hint: L("اكتب احتياجك بكلماتك، ونقترح التصنيف ونسألك فقط عمّا ينقص.", "Describe what you need in your own words; we suggest the category and only ask what is missing."), href: "/request?for=me", icon: <Plus className="size-5" aria-hidden /> }] : []),
  ];
  return <>
    <PageHeader title={L("مرحباً بك في مساحة المشتري", "Welcome to your buyer workspace")} subtitle={t("app.tagline")} actions={<Button asChild data-tour="new-request"><Link href="/request?for=me"><Plus className="size-4" aria-hidden />{L("طلب شخصي جديد", "New personal request")}</Link></Button>} />
    <NextActions title={L("الخطوات التالية", "Next steps")} description={L("إجراءات مختصرة مبنية على نشاط مساحة المشتري الحالي.", "Short actions based on your current buyer workspace activity.")} items={nextActions} />
    <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
      <StatCard label={L("طلبات مفتوحة", "Open requests")} value={open.isLoading ? "…" : open.error ? "—" : <Num>{open.data?.total ?? 0}</Num>} hint={L("طلبات تقبل العروض الآن", "Requests accepting offers now")} icon={<ClipboardList className="size-5" aria-hidden />} tone="teal" />
      <StatCard label={L("العروض المستلمة", "Offers received")} value={all.isLoading ? "…" : all.error ? "—" : <Num>{offersReceived}</Num>} hint={all.data && all.data.total > 100 ? L("في الطلبات النشطة ضمن آخر 100 طلب", "Across active requests in the latest 100") : L("في الطلبات النشطة", "Across active requests")} icon={<Inbox className="size-5" aria-hidden />} />
      <StatCard label={L("مشاريع قيد التنفيذ", "Projects in progress")} value={activeProjects.isLoading ? "…" : activeProjects.error ? "—" : <Num>{activeProjects.data?.total ?? 0}</Num>} hint={L("من مشاريع مساحة المشتري", "In your buyer workspace")} icon={<FolderKanban className="size-5" aria-hidden />} />
      <StatCard label={L("موافقات بانتظارك", "Pending approvals")} value={approvals.isLoading ? "…" : approvals.error ? "—" : <Num>{approvals.data?.length ?? 0}</Num>} hint={L("موافقات شركاتك المسجلة", "Across your organizations")} icon={<Workflow className="size-5" aria-hidden />} tone="gold" />
    </div>
    {(all.error || open.error || projects.error || activeProjects.error || approvals.error) && <div className="mt-4"><ErrorState error={all.error ?? open.error ?? projects.error ?? activeProjects.error ?? approvals.error} onRetry={retryStats} title={L("تعذر تحميل بعض الإحصاءات", "Some statistics could not be loaded")} /></div>}
    {!hasRequests && canShowEmptyRequests && <EmptyState className="mt-6" icon={<Gavel className="size-7" aria-hidden />} title={L("ابدأ أول طلب شراء لك", "Post your first request")} hint={L("صف احتياجك، واستقبل عروضاً رسمية من مزودين موثقين. قارن السعر والجودة والجدول الزمني، ثم اختر الطرف المناسب.", "Describe what you need and receive formal offers from verified providers. Compare price, quality and timing before choosing.")} action={<Button asChild size="lg"><Link href="/request?for=me">{L("انشر أول طلب", "Post your first request")}<ArrowRight className="size-4 rtl:rotate-180" aria-hidden /></Link></Button>} />}
    <div className="mt-6 grid grid-cols-1 gap-6 xl:grid-cols-[minmax(0,1fr)_20rem]">
      <div className="min-w-0 space-y-6">
        <SavingsCard />
        <Section title={t("nav.requests")} description={L("آخر الطلبات، مرتبة حسب آخر تحديث.", "Your latest requests, ordered by last update.")} actions={<Button variant="outline" size="sm" asChild><Link href="/app/requests">{t("nav.requests")}<ArrowRight className="size-4 rtl:rotate-180" aria-hidden /></Link></Button>}>
          <DataTable data={recent.data?.items} columns={requestColumns} rowKey={(r) => r.id} onRowClick={(r) => nav(`/app/requests/${r.id}`)} initialPageSize={5} pageSizeOptions={[5]} exportName={L("آخر-الطلبات", "recent-requests")} emptyTitle={t("a.noData")} />
        </Section>
        <Section title={t("nav.projects")} description={L("متابعة العمل بعد الترسية.", "Follow work after the award.")} actions={<Button variant="outline" size="sm" asChild><Link href="/app/projects">{t("nav.projects")}<ArrowRight className="size-4 rtl:rotate-180" aria-hidden /></Link></Button>}>
          {projects.error ? <ErrorState error={projects.error} onRetry={() => void projects.refetch()} /> : projects.isLoading ? <div aria-busy="true" className="py-8 text-center text-muted-foreground">{t("a.loading")}</div> : !projects.data?.items.length ? <EmptyState title={L("لا توجد مشاريع بعد", "No projects yet")} hint={L("يظهر المشروع تلقائياً بعد ترسية عرض.", "A project appears automatically after an offer is awarded.")} /> : <DataTable data={projects.data.items} columns={projectColumns} rowKey={(p) => p.id} initialPageSize={4} pageSizeOptions={[4]} exportName={L("آخر-المشاريع", "recent-projects")} onRowClick={(p) => nav(`/app/projects/${p.id}`)} />}
        </Section>
      </div>
      <div className="space-y-6">
        <FavoritesCard />
        <Section title={L("إجراءات سريعة", "Quick actions")}><div className="space-y-2"><Button className="w-full justify-start" asChild><Link href="/request?for=me"><Plus className="size-4" aria-hidden />{L("طلب شخصي جديد", "New personal request")}</Link></Button><Button className="w-full justify-start" variant="outline" asChild><Link href="/app/requests"><ClipboardList className="size-4" aria-hidden />{t("nav.requests")}</Link></Button>{me.data?.memberships.length ? <Button className="w-full justify-start" variant="outline" asChild><Link href="/company"><Building2 className="size-4" aria-hidden />{L("مساحة الشركة", "Company workspace")}</Link></Button> : null}<Button className="w-full justify-start" variant="outline" asChild><Link href="/help"><HelpCircle className="size-4" aria-hidden />{t("nav.help")}</Link></Button><Button className="w-full justify-start" variant="ghost" asChild><Link href="/faq"><ShieldCheck className="size-4" aria-hidden />{t("nav.faq")}</Link></Button></div></Section>
        <Note tone="privacy" title={t("p.anonymous")}><p>{L("قارن العروض بهويتها المستعارة. لا يلزمك اختيار الأرخص، ولا تكشف هويات المزودين إلا بعد الترسية بين الطرفين المعنيين.", "Compare anonymous offers. You are not obliged to pick the cheapest, and provider identities are revealed only after award to the relevant parties.")}</p></Note>
        <Note tone="legal">{t("flags.free")} {t("m.noFunds")} {t("m.noTaxInvoice")}</Note>
      </div>
    </div>
  </>;
}
