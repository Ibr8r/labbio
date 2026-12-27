import { Link } from "wouter";
import { SatisfactionPrompt } from "@/components/app/SatisfactionPrompt";
import { ClipboardList, FolderKanban, Hourglass, Plus, Workflow } from "lucide-react";
import { useI18n } from "@/i18n";
import { trpc } from "@/lib/trpc";
import { fmtRel } from "@/lib/format";
import { orgName } from "@/lib/orgName";
import { newRequestHref } from "@/lib/requestLinks";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { EmptyState, ErrorState, Money, Note, Num, PageSkeleton, StatCard, StatusBadge, Tag } from "@/components/app/ui";
import { SetupChecklist } from "@/components/app/SetupChecklist";
import { SavingsCard } from "@/components/app/BuyerInsights";
import { DashHeader, Kpis, ListCard, PendingPreview, StartSteps, useHello } from "@/components/app/Dashboard";
import { OrgPublishingNote, orgCan, orgHref, roleLabel, useOrg } from "./_shared";

/** How a member uses the company account decides what the dashboard leads with. */
function viewFor(role: string): "full" | "approver" | "finance" | "requester" {
  if (role === "approver") return "approver";
  if (role === "finance") return "finance";
  if (role === "employee" || role === "project_manager") return "requester";
  return "full"; // owner, manager, procurement, reader (reader sees everything, acts on nothing)
}

export default function CompanyHome() {
  const { L, t, locale } = useI18n();
  const { orgId, role, me } = useOrg();
  const view = viewFor(role);
  const on = Boolean(orgId);
  const account = `company:${orgId}`;
  const mineOnly = view === "requester";
  const org = trpc.org.get.useQuery({ orgId }, { enabled: on });
  const requests = trpc.request.mine.useQuery({ orgId, page: 1, pageSize: 5, createdByMe: mineOnly || undefined }, { enabled: on });
  const openReqs = trpc.request.mine.useQuery({ orgId, page: 1, pageSize: 1, status: "published", createdByMe: mineOnly || undefined }, { enabled: on });
  const waitingApproval = trpc.request.mine.useQuery({ orgId, page: 1, pageSize: 1, status: "pending_approval", createdByMe: mineOnly || undefined }, { enabled: on });
  const projects = trpc.project.list.useQuery({ page: 1, pageSize: 1, side: "buyer", status: "in_progress", account }, { enabled: on && !mineOnly });
  const approvals = trpc.org.myApprovals.useQuery({ orgId }, { enabled: on && ["owner", "manager", "approver", "finance"].includes(role) });
  const members = trpc.org.members.useQuery({ orgId }, { enabled: on && view === "full" });
  const costCenters = trpc.org.costCenters.useQuery({ orgId }, { enabled: on && (view === "full" || view === "finance") });
  const activity = trpc.notification.list.useQuery({ page: 1, pageSize: 50, scopes: [account] }, { enabled: on && view !== "requester" });
  const hello = useHello(me.data?.user.name);
  // what happened on the company's work; sign-ins and other security notices stay in the bell
  const events = (activity.data?.items ?? []).filter((n) => n.priority !== "security" && !n.type.startsWith("auth.")).slice(0, 5);
  const canCreate = orgCan(role, "create");

  if (me.isLoading || (orgId && org.isLoading)) return <PageSkeleton />;
  if (!orgId || (!org.data && !org.error)) return <EmptyState title={L("أنشئ شركتك للبدء", "Create your organization to get started")} action={<Button asChild><Link href="/company/new">{L("إنشاء شركة", "Create organization")}</Link></Button>} />;
  if (org.error) return <ErrorState error={org.error} onRetry={() => void org.refetch()} />;
  if (!org.data) return null;
  const o = org.data;
  const newHref = newRequestHref({ org: orgId, kind: "procurement" });
  const actions = canCreate ? <Button asChild data-tour="new-request"><Link href={newHref}><Plus className="size-4" aria-hidden />{L("طلب شراء جديد", "New purchase request")}</Link></Button> : undefined;
  const header = (
    <DashHeader
      title={hello}
      subtitle={<>{orgName(o, locale)} · {view === "requester" ? L("طلباتك في الشركة", "Your requests in the company") : L("مساحة مشتريات الشركة", "The company's procurement workspace")}</>}
      chip={<Tag tone="teal">{roleLabel(role, L)}</Tag>}
      actions={actions}
    />
  );
  const recent = requests.data?.items ?? [];
  const requestsCard = (
    <ListCard title={mineOnly ? L("طلباتي", "My requests") : L("طلبات الشراء الأخيرة", "Latest purchase requests")} href={orgHref("/company/requests", orgId)} testId="dash-requests">
      {recent.length ? (
        <ul className="divide-y divide-border">
          {recent.map((r) => (
            <li key={r.id}>
              <Link href={orgHref(`/company/requests/${r.id}`, orgId)} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3 text-sm transition-colors hover:bg-muted/50">
                <span className="min-w-0 flex-1"><span className="block truncate font-medium">{r.title}</span><span className="num text-xs text-muted-foreground">{r.requestNo}{r.internalRef ? ` · ${r.internalRef}` : ""} · {fmtRel(r.updatedAt, locale)}</span></span>
                <span className="text-xs text-muted-foreground" data-testid="dash-offers"><Num>{r.offersReceived}</Num> {L("عروض", "offers")}</span>
                <StatusBadge kind="request" status={r.status} />
              </Link>
            </li>
          ))}
        </ul>
      ) : <p className="px-4 py-6 text-sm text-muted-foreground">{mineOnly ? L("لم ترفع طلباً بعد.", "You have not raised a request yet.") : L("لا توجد طلبات بعد.", "No requests yet.")}</p>}
    </ListCard>
  );

  // a requester: their own requests, nothing else
  if (view === "requester") {
    return (
      <div className="space-y-6">
        {header}
        <OrgPublishingNote org={o} />
        <PendingPreview ws="company" />
        <Kpis>
          <StatCard href={`/company/requests?org=${orgId}&status=published`} label={L("طلباتي المفتوحة", "My open requests")} value={<Num>{openReqs.data?.total ?? 0}</Num>} icon={<ClipboardList className="size-5" aria-hidden />} />
          <StatCard href={`/company/requests?org=${orgId}&status=pending_approval`} label={L("بانتظار الموافقة", "Awaiting approval")} value={<Num>{waitingApproval.data?.total ?? 0}</Num>} icon={<Hourglass className="size-5" aria-hidden />} />
          <StatCard href={`/company/requests?org=${orgId}`} label={L("كل طلباتي", "All my requests")} value={<Num>{requests.data?.total ?? 0}</Num>} />
        </Kpis>
        {requestsCard}
      </div>
    );
  }

  const hasActivity = (requests.data?.total ?? 0) > 0;
  const isNew = view === "full" && !hasActivity && requests.isSuccess;
  const team = members.data?.length ?? 0;
  const budgets = (costCenters.data ?? []).filter((c) => c.isActive && c.budgetAmount && Number(c.budgetAmount) > 0);

  return (
    <div className="space-y-6">
      {header}
      <OrgPublishingNote org={o} />
      <SetupChecklist workspace="company" orgId={orgId} slim />
      {isNew ? (
        <StartSteps
          title={L("ثلاث خطوات لتبدأ الشراء باسم الشركة", "Three steps to start buying as the company")}
          subtitle={L("تختفي بعد أول طلب شراء، وتظهر مكانها أرقام الشركة.", "They go away after the first purchase request; the company's figures show here instead.")}
          steps={[
            { title: L("ادعُ فريقك", "Invite your team"), hint: L("أضف زملاءك بأدوار: مشتريات، مالية، موافقة.", "Add colleagues with roles: procurement, finance, approver."), href: orgHref("/company/members", orgId), cta: L("دعوة عضو", "Invite a member"), done: team > 1 },
            { title: L("حدّد الموافقات والميزانيات", "Set approvals and budgets"), hint: L("من يوافق ومتى، ومراكز التكلفة وميزانياتها.", "Who approves and when, and cost centres with budgets."), href: orgHref("/company/approvals", orgId), cta: L("الموافقات", "Approvals") },
            { title: L("أنشئ أول طلب شراء", "Raise the first purchase request"), hint: L("اكتب احتياجك، واختر الفرع ومركز التكلفة، ودع المزودين يتنافسون.", "Describe the need, pick the branch and cost centre, and let providers compete."), href: newHref, cta: L("طلب شراء جديد", "New purchase request") },
          ]}
        />
      ) : null}
      {view === "approver" ? (
        <PendingPreview ws="company" title={L("موافقات بانتظارك", "Approvals waiting for you")} only={(k) => k === "approve_request"} />
      ) : view === "finance" ? (
        <PendingPreview ws="company" title={L("بانتظار المالية", "Waiting for finance")} only={(k) => k === "approve_request" || k === "pay_invoice"} />
      ) : (
        <PendingPreview ws="company" />
      )}
      {!isNew && (
        <Kpis>
          <StatCard href={`/company/requests?org=${orgId}&status=published`} label={L("طلبات مفتوحة", "Open requests")} value={<Num>{openReqs.data?.total ?? 0}</Num>} hint={L("تستقبل العروض الآن", "Receiving offers now")} icon={<ClipboardList className="size-5" aria-hidden />} />
          <StatCard href={`/company/requests?org=${orgId}&status=pending_approval`} label={L("بانتظار الموافقة", "Awaiting approval")} value={<Num>{waitingApproval.data?.total ?? 0}</Num>} hint={L("قبل النشر", "Before publishing")} icon={<Hourglass className="size-5" aria-hidden />} />
          <StatCard href={`/company/projects?org=${orgId}`} label={L("مشاريع قيد التنفيذ", "Projects in progress")} value={<Num>{projects.data?.total ?? 0}</Num>} icon={<FolderKanban className="size-5" aria-hidden />} />
          <StatCard href={`/company/approvals?org=${orgId}`} label={L("موافقات معلّقة", "Pending approvals")} value={approvals.data ? <Num>{approvals.data.length}</Num> : "—"} hint={L("في الشركة كلها", "Across the company")} icon={<Workflow className="size-5" aria-hidden />} />
        </Kpis>
      )}
      <div className="grid grid-cols-1 gap-6 xl:grid-cols-2">
        {requestsCard}
        <ListCard title={L("آخر النشاط", "Recent activity")} testId="dash-activity">
          {events.length ? (
            <ul className="divide-y divide-border">
              {events.map((n) => {
                const body = <><span className="block truncate font-medium">{L(n.titleAr, n.titleEn)}</span><span className="block text-xs text-muted-foreground">{fmtRel(n.createdAt, locale)}</span></>;
                return <li key={n.id} className="text-sm">{n.link ? <Link href={n.link} className="block px-4 py-3 transition-colors hover:bg-muted/50">{body}</Link> : <div className="px-4 py-3">{body}</div>}</li>;
              })}
            </ul>
          ) : <p className="px-4 py-6 text-sm text-muted-foreground">{L("لا نشاط بعد. يظهر هنا ما يحدث في طلبات الشركة.", "No activity yet. What happens on company requests shows here.")}</p>}
        </ListCard>
      </div>
      {budgets.length > 0 && (
        <ListCard title={L("الميزانيات هذا العام", "Budgets this year")} href={orgHref("/company/branches", orgId)} linkLabel={L("مراكز التكلفة", "Cost centres")} testId="dash-budgets">
          <ul className="grid gap-4 p-4 md:grid-cols-2">
            {budgets.map((c) => {
              const pct = Math.min(100, Math.round((Number(c.spentThisYear) / Number(c.budgetAmount)) * 100));
              return (
                <li key={c.id}>
                  <div className="flex items-baseline justify-between gap-2 text-sm"><span className="truncate font-medium"><span className="num">{c.code}</span> · {c.name}</span><span className="num shrink-0 text-xs text-muted-foreground">{pct}%</span></div>
                  <Progress value={pct} className="mt-1.5 h-2" aria-label={`${c.code} ${pct}%`} />
                  <p className="mt-1 text-xs text-muted-foreground"><Money value={c.spentThisYear} /> {L("من", "of")} <Money value={String(c.budgetAmount)} /></p>
                </li>
              );
            })}
          </ul>
        </ListCard>
      )}
      {view === "full" && <SavingsCard orgId={orgId} />}
      <Note>{t("flags.free")} {t("m.noTaxInvoice")} {t("m.noFunds")}</Note>
      {/* U4: the survey comes after the work, not before it */}
      <SatisfactionPrompt accountKind="company" />
    </div>
  );
}
