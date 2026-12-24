import { Link } from "wouter";
import { SatisfactionPrompt } from "@/components/app/SatisfactionPrompt";
import { ClipboardList, FolderKanban, Inbox, Plus } from "lucide-react";
import { useI18n } from "@/i18n";
import { SavingsCard, FavoritesCard } from "@/components/app/BuyerInsights";
import { trpc } from "@/lib/trpc";
import { fmtRel } from "@/lib/format";
import { useMe } from "@/lib/me";
import { newRequestHref } from "@/lib/requestLinks";
import { Button } from "@/components/ui/button";
import { ErrorState, Note, Num, PageSkeleton, StatCard, StatusBadge } from "@/components/app/ui";
import { QuickStartCards } from "@/components/smart/RequestTypeCards";
import { DashHeader, Kpis, LegalLine, ListCard, PendingPreview, StartSteps, useHello } from "@/components/app/Dashboard";

/** The personal account: what waits for you, your requests and projects. Company work lives in the company account. */
export default function Dashboard() {
  const { t, L, locale } = useI18n();
  const me = useMe();
  const account = "buyer";
  const recent = trpc.request.mine.useQuery({ page: 1, pageSize: 5, account });
  const all = trpc.request.mine.useQuery({ page: 1, pageSize: 100, account });
  const projects = trpc.project.list.useQuery({ page: 1, pageSize: 4, side: "buyer", account });
  const activeProjects = trpc.project.list.useQuery({ page: 1, pageSize: 1, side: "buyer", status: "in_progress", account });
  const hello = useHello(me.data?.user.name);
  const newHref = newRequestHref({ forMe: true });

  if (recent.isLoading) return <PageSkeleton />;
  if (recent.error) return <ErrorState error={recent.error} onRetry={() => void recent.refetch()} />;

  const rows = all.data?.items ?? [];
  const openNow = rows.filter((r) => r.status === "published").length;
  const waitingDecision = rows.filter((r) => r.status === "published" || r.status === "closed").reduce((n, r) => n + r.quotesCount, 0);
  const isNew = (recent.data?.total ?? 0) === 0 && (projects.data?.total ?? 0) === 0;
  const actions = <Button asChild data-tour="new-request"><Link href={newHref}><Plus className="size-4" aria-hidden />{L("طلب جديد", "New request")}</Link></Button>;

  if (isNew) {
    return (
      <div className="space-y-6">
        <DashHeader title={hello} subtitle={L("حسابك الشخصي: اطلب ما تحتاجه ودع المزودين الموثّقين يتنافسون.", "Your personal account: ask for what you need and let verified providers compete.")} actions={actions} />
        <QuickStartCards hrefFor={(card) => newRequestHref({ forMe: true, card })} />
        <StartSteps
          title={L("ثلاث خطوات وتبدأ", "Three steps to start")}
          subtitle={L("تختفي هذه الخطوات بعد أول طلب، وتظهر مكانها طلباتك ومشاريعك.", "These steps go away after your first request; your requests and projects show here instead.")}
          steps={[
            { title: L("اكتب ما تحتاجه", "Describe what you need"), hint: L("بكلماتك، ونقترح التصنيف ونسألك فقط عمّا ينقص.", "In your own words; we suggest the category and only ask what is missing."), href: newHref, cta: L("ابدأ الطلب", "Start request") },
            { title: L("قارن العروض", "Compare offers"), hint: L("تصلك عروض من مزودين موثّقين بهويات مستعارة، وتقارن السعر والمدة والتقييم.", "Verified providers send offers under aliases; compare price, time and rating."), href: "/app/requests", cta: L("طلباتي", "My requests") },
            { title: L("اختر وتابع التنفيذ", "Choose and follow the work"), hint: L("بعد الترسية يظهر المزود، وتتابع المراحل والتسليم من مكان واحد.", "After the award the provider is revealed and you follow milestones and delivery in one place."), href: "/app/projects", cta: L("المشاريع", "Projects") },
          ]}
        />
        <PendingPreview ws="buyer" />
      <SatisfactionPrompt accountKind="buyer" />
        <LegalLine />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <DashHeader title={hello} subtitle={L("هذا ما يحتاج انتباهك في حسابك الشخصي.", "Here is what needs your attention in your personal account.")} actions={actions} />
      <PendingPreview ws="buyer" />
      <Kpis>
        <StatCard href="/app/requests?status=published" label={L("طلبات مفتوحة", "Open requests")} value={all.isLoading ? "…" : <Num>{openNow}</Num>} hint={L("تقبل العروض الآن", "Accepting offers now")} icon={<ClipboardList className="size-5" aria-hidden />} />
        <StatCard href="/app/requests?status=closed" label={L("عروض بانتظار قرارك", "Offers to decide on")} value={all.isLoading ? "…" : <Num>{waitingDecision}</Num>} hint={L("في الطلبات المفتوحة", "On open requests")} icon={<Inbox className="size-5" aria-hidden />} />
        <StatCard href="/app/projects" label={L("مشاريع قيد التنفيذ", "Projects in progress")} value={activeProjects.isLoading ? "…" : <Num>{activeProjects.data?.total ?? 0}</Num>} icon={<FolderKanban className="size-5" aria-hidden />} />
        <StatCard href="/app/requests" label={L("كل طلباتك", "All your requests")} value={<Num>{recent.data?.total ?? 0}</Num>} hint={L("منذ فتح الحساب", "Since you joined")} />
      </Kpis>
      <div className="grid grid-cols-1 gap-6 xl:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="min-w-0 space-y-6">
          <ListCard title={L("آخر طلباتك", "Your latest requests")} href="/app/requests" testId="dash-requests">
            <ul className="divide-y divide-border">
              {(recent.data?.items ?? []).map((r) => (
                <li key={r.id}>
                  <Link href={`/app/requests/${r.id}`} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3 text-sm transition-colors hover:bg-muted/50">
                    <span className="min-w-0 flex-1"><span className="block truncate font-medium">{r.title}</span><span className="num text-xs text-muted-foreground">{r.requestNo} · {fmtRel(r.updatedAt, locale)}</span></span>
                    <span className="text-xs text-muted-foreground" data-testid="dash-offers"><Num>{r.offersReceived}</Num> {L("عروض", "offers")}</span>
                    <StatusBadge kind="request" status={r.status} />
                  </Link>
                </li>
              ))}
            </ul>
          </ListCard>
          {(projects.data?.items.length ?? 0) > 0 && (
            <ListCard title={t("nav.projects")} href="/app/projects">
              <ul className="divide-y divide-border">
                {projects.data!.items.map((p) => (
                  <li key={p.id}>
                    <Link href={`/app/projects/${p.id}`} className="flex items-center gap-3 px-4 py-3 text-sm transition-colors hover:bg-muted/50">
                      <span className="min-w-0 flex-1"><span className="block truncate font-medium">{p.title}</span><span className="num text-xs text-muted-foreground">{p.projectNo}</span></span>
                      {(p.status === "in_progress" || p.status === "awaiting_acceptance") && <span className="num text-xs text-muted-foreground">{p.progress}%</span>}
                      <StatusBadge kind="project" status={p.status} />
                    </Link>
                  </li>
                ))}
              </ul>
            </ListCard>
          )}
          <SavingsCard />
        </div>
        <div className="space-y-6">
          <QuickStartCards hrefFor={(card) => newRequestHref({ forMe: true, card })} />
          <FavoritesCard />
        </div>
      </div>
      <LegalLine />
    </div>
  );
}
