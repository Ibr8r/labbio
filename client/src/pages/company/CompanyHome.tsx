import { Link } from "wouter";
import { ArrowRight, BarChart3, Building2, ClipboardList, FileSignature, FileText, ListChecks, Network, Plus, Search, Settings, ShieldCheck, Users, Workflow } from "lucide-react";
import { NextActions } from "@/components/app/NextActions";
import { useI18n } from "@/i18n";
import { trpc } from "@/lib/trpc";
import { fmtDate } from "@/lib/format";
import { orgName } from "@/lib/orgName";
import { Button } from "@/components/ui/button";
import { EmptyState, ErrorState, KV, Note, Num, PageSkeleton, Section, StatCard, StatusBadge, Tag } from "@/components/app/ui";
import { SetupChecklist } from "@/components/app/SetupChecklist";
import { SavingsCard } from "@/components/app/BuyerInsights";
import { CompanyHeader, CompanyLink, OrgPublishingNote, orgCan, orgHref, roleLabel, useOrg, useRegions } from "./_shared";

export default function CompanyHome() {
  const { L, t, locale } = useI18n();
  const { orgId, role, me } = useOrg();
  const regions = useRegions();
  const org = trpc.org.get.useQuery({ orgId }, { enabled: Boolean(orgId) });
  const members = trpc.org.members.useQuery({ orgId }, { enabled: Boolean(orgId) });
  const branches = trpc.org.branches.useQuery({ orgId }, { enabled: Boolean(orgId) });
  const policies = trpc.org.approvalPolicies.useQuery({ orgId }, { enabled: Boolean(orgId) });
  const requests = trpc.request.mine.useQuery({ orgId, page: 1, pageSize: 5 }, { enabled: Boolean(orgId) });
  const approvals = trpc.org.myApprovals.useQuery({ orgId }, { enabled: Boolean(orgId) && ["owner", "manager", "approver", "finance"].includes(role) });
  const canCreate = orgCan(role, "create");
  if (me.isLoading || (orgId && org.isLoading)) return <PageSkeleton />;
  if (!orgId || (!org.data && !org.error)) return <EmptyState title={L("أنشئ شركتك للبدء", "Create your organization to get started")} action={<Button asChild><Link href="/company/new">{L("إنشاء شركة", "Create organization")}</Link></Button>} />;
  if (org.error) return <ErrorState error={org.error} onRetry={() => void org.refetch()} />;
  if (!org.data) return null;
  const o = org.data;
  const typeLabel = o.type === "buyer_company" ? L("شركة مشترية", "Buyer organization") : o.type === "supplier" ? L("مورد", "Supplier") : L("شركة مزودة", "Provider organization");
  const emirate = regions.regions.find((r) => r.value === o.emirateCode)?.label ?? o.emirateCode ?? "—";
  const quick = [
    { to: "/company/requests", label: t("nav.requests"), icon: ClipboardList },
    { to: "/company/members", label: t("nav.members"), icon: Users },
    { to: "/company/approvals", label: t("nav.approvals"), icon: Workflow },
    { to: "/company/branches", label: t("nav.branches"), icon: Network },
    { to: "/company/contracts", label: t("nav.contractsLpo"), icon: FileSignature },
    { to: "/company/invoices", label: t("nav.invoices"), icon: FileText },
    { to: "/company/reports", label: t("nav.spendReport"), icon: BarChart3 },
    { to: "/company/settings", label: t("nav.settings"), icon: Settings },
  ];
  const recentRequests = requests.data?.items ?? [];
  const withOffers = recentRequests.filter((r) => r.status === "published" && r.quotesCount > 0);
  const nextActions = [
    ...(approvals.data?.length ? [{ key: "approvals", title: L("راجع الموافقات المعلقة", "Review pending approvals"), hint: L("طلبات الشركة تنتظر قرارك قبل النشر أو الترسية.", "Organization requests are waiting for your decision before publishing or award."), href: orgHref("/company/approvals", orgId), icon: <ListChecks className="size-5" aria-hidden /> }] : []),
    ...(withOffers.length ? [{ key: "offers", title: L("قارن العروض الجديدة", "Compare new offers"), hint: L("افتح طلباً فيه عروض واستخدم المقارنة المجهولة قبل اتخاذ القرار.", "Open a request with offers and use anonymous comparison before deciding."), href: orgHref(`/company/requests/${withOffers[0].id}`, orgId), icon: <Search className="size-5" aria-hidden /> }] : []),
    ...(requests.data && requests.data.total === 0 && canCreate ? [{ key: "first-request", title: L("أنشئ أول طلب للشركة", "Create the organization's first request"), hint: L("اكتب احتياجك بكلماتك، ونقترح التصنيف ونسألك فقط عمّا ينقص.", "Describe what you need in your own words; we suggest the category and only ask what is missing."), href: `/request?org=${orgId}`, icon: <Plus className="size-5" aria-hidden /> }] : []),
  ];
  return <>
    <CompanyHeader title={orgName(o, locale)} subtitle={L("مساحة شركتك للمشتريات والتعاون الداخلي", "Your organization’s procurement and internal collaboration workspace")} actions={<Button disabled={!canCreate} title={!canCreate ? L("تحتاج صلاحية إنشاء الطلبات في هذه الشركة", "Request-creation permission required in this organization") : undefined} asChild={canCreate}>{canCreate ? <Link href={`/request?kind=procurement&org=${encodeURIComponent(orgId)}`}><ClipboardList className="size-4" aria-hidden />{L("طلب شراء جديد للشركة", "New company purchase request")}</Link> : <span><ClipboardList className="size-4" aria-hidden />{L("طلب شراء جديد للشركة", "New company purchase request")}</span>}</Button>} />
    <div className="mb-5 flex flex-wrap items-center gap-2 text-sm text-muted-foreground"><Building2 className="size-4 text-teal" aria-hidden /><span>{L("دورك", "Your role")}: <strong className="text-foreground">{roleLabel(role, L)}</strong></span><Tag tone={o.status !== "active" ? "red" : o.pausedAt ? "gold" : "green"}>{o.status !== "active" ? L("موقوفة", "Suspended") : o.pausedAt ? L("متوقفة مؤقتاً", "Paused") : L("نشطة", "Active")}</Tag></div>
    <OrgPublishingNote org={o} className="mb-5" />
    <div className="mb-6"><NextActions title={L("الخطوات التالية", "Next steps")} description={L("إجراءات مختصرة من نشاط هذه الشركة فقط.", "Short actions from this organization's activity only.")} items={nextActions} /></div>
    <div className="mb-6"><SetupChecklist workspace="company" orgId={orgId} /></div>
    <div className="mb-6 grid gap-4 sm:grid-cols-2 xl:grid-cols-5">
      <StatCard label={t("nav.members")} icon={<Users className="size-4" />} value={members.data ? <Num>{members.data.length}</Num> : "—"} hint={L("الأعضاء والدعوات المعلّقة", "Members and pending invitations")} />
      <StatCard label={t("nav.branches")} icon={<Network className="size-4" />} value={branches.data ? <Num>{branches.data.filter((b) => b.isActive).length}</Num> : "—"} hint={L("الفروع المفعّلة", "Active branches")} />
      <StatCard label={L("سياسات الموافقة", "Approval policies")} icon={<ShieldCheck className="size-4" />} value={policies.data ? <Num>{policies.data.length}</Num> : "—"} hint={policies.data ? <><Num>{policies.data.filter((p) => p.isActive).length}</Num> {L("سياسات مفعّلة", "active policies")}</> : undefined} />
      <StatCard label={L("الموافقات المعلّقة", "Pending approvals")} icon={<Workflow className="size-4" />} value={approvals.data ? <Num>{approvals.data.length}</Num> : "—"} hint={L("موافقات الشركة المعلّقة؛ يعتمد القرار على دورك وخطوتك", "Organization-wide pending approvals; decisions depend on your role and step")} />
      <StatCard label={L("طلبات الشركة", "Organization requests")} icon={<ClipboardList className="size-4" />} value={requests.data ? <Num>{requests.data.total}</Num> : "—"} hint={L("إجمالي الطلبات المسجلة للشركة", "All requests recorded for this organization")} />
    </div>
    {(members.error || branches.error || policies.error || requests.error || approvals.error) ? <div className="mb-6 space-y-3">
      {members.error ? <ErrorState error={members.error} onRetry={() => void members.refetch()} /> : null}
      {branches.error ? <ErrorState error={branches.error} onRetry={() => void branches.refetch()} /> : null}
      {policies.error ? <ErrorState error={policies.error} onRetry={() => void policies.refetch()} /> : null}
      {requests.error ? <ErrorState error={requests.error} onRetry={() => void requests.refetch()} /> : null}
      {approvals.error ? <ErrorState error={approvals.error} onRetry={() => void approvals.refetch()} /> : null}
    </div> : null}
    <div className="mb-5"><SavingsCard orgId={orgId} /></div>
    {recentRequests.length > 0 && <Section className="mb-5" title={L("أحدث طلبات الشركة", "Latest organization requests")} actions={<Button variant="outline" size="sm" asChild><Link href={orgHref("/company/requests", orgId)}>{L("كل الطلبات", "All requests")}</Link></Button>}>
      <ul className="divide-y divide-border">{recentRequests.map((r) => <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-sm"><Link href={orgHref(`/company/requests/${r.id}`, orgId)} className="min-w-0 flex-1 truncate font-medium hover:text-teal"><span className="num me-2 text-xs text-muted-foreground">{r.requestNo}</span>{r.title}</Link><span className="flex items-center gap-2"><span className="text-xs text-muted-foreground"><Num>{r.quotesCount}</Num> {t("nav.offers")}</span><StatusBadge kind="request" status={r.status} /></span></li>)}</ul>
    </Section>}
    <div className="grid gap-5 xl:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
      <Section title={L("بيانات الشركة", "Organization information")} actions={orgCan(role, "manage") ? <Button variant="outline" size="sm" asChild><Link href={orgHref("/company/settings", orgId)}>{t("a.edit")}</Link></Button> : undefined}>
        <KV items={[
          { k: L("الاسم بالعربية", "Name in Arabic"), v: o.nameAr || o.name },
          { k: L("الاسم بالإنجليزية", "Name in English"), v: o.nameEn || "—" },
          { k: L("الاسم القانوني", "Legal name"), v: o.legalName || "—" },
          { k: L("النوع", "Type"), v: typeLabel },
          { k: L("حالة الشركة", "Organization status"), v: <Tag tone={o.status !== "active" ? "red" : o.pausedAt ? "gold" : "green"}>{o.status !== "active" ? L("موقوفة", "Suspended") : o.pausedAt ? L("متوقفة مؤقتاً", "Paused") : L("نشطة", "Active")}</Tag> },
          { k: L("التحقق", "Verification"), v: <div className="space-y-1"><StatusBadge kind="verif" status={o.verificationStatus} /><p className="text-xs font-normal text-muted-foreground">{L("التحقق من الشركات تتم مراجعته يدوياً", "Company verification is reviewed manually")}</p></div> },
          { k: L("الإمارة", "Emirate"), v: emirate },
          { k: L("الرقم الضريبي", "Tax registration number"), v: o.taxRegNo ? <Num>{o.taxRegNo}</Num> : "—" },
          { k: L("الموقع الإلكتروني", "Website"), v: o.website ? <a href={o.website} target="_blank" rel="noopener noreferrer" dir="ltr" className="break-all text-teal hover:underline">{o.website}</a> : "—" },
          { k: L("آخر تحديث", "Last updated"), v: fmtDate(o.updatedAt, locale) },
        ]} />
      </Section>
      <div className="space-y-5">
        <Section title={L("اختصارات العمل", "Workspace shortcuts")} description={L("انتقل مباشرة إلى مساحة فريقك.", "Jump straight into your team workspace.")}>
          <div className="grid grid-cols-2 gap-2">{quick.map((item) => { const Icon = item.icon; return <CompanyLink key={item.to} href={item.to} orgId={orgId} className="group flex min-h-20 flex-col justify-between rounded-lg border border-border bg-muted/30 p-3 text-sm font-medium hover:border-teal/50 hover:bg-accent"><Icon className="size-5 text-teal" aria-hidden /><span className="flex items-center justify-between gap-2">{item.label}<ArrowRight className="size-3.5 text-muted-foreground rtl:rotate-180" aria-hidden /></span></CompanyLink>; })}</div>
        </Section>
        <Section title={L("إضافة شركة أخرى", "Another organization")}><Button variant="outline" asChild><Link href="/company/new"><Building2 className="size-4" aria-hidden />{L("إنشاء شركة", "Create organization")}</Link></Button><p className="mt-2 text-xs text-muted-foreground">{L("يمكنك أن تكون عضواً في أكثر من شركة والتبديل بينها من أعلى الصفحة.", "You can belong to multiple organizations and switch between them above.")}</p></Section>
      </div>
    </div>
    <Note className="mt-5">{t("flags.free")} {t("m.noTaxInvoice")} {t("m.noFunds")}</Note>
  </>;
}
