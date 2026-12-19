import { useState } from "react";
import { Link } from "wouter";
import { Activity, AlertTriangle, RefreshCw, ShieldAlert, TrendingUp, Wrench } from "lucide-react";
import { toast } from "sonner";
import { useI18n } from "@/i18n";
import { trpc } from "@/lib/trpc";
import { errMsg, fmtNum } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { DataTable, type Column } from "@/components/app/DataTable";
import { ErrorState, Note, Num, PageHeader, PageSkeleton, Section, SimpleSelect, StatCard, Tag } from "@/components/app/ui";
import { CapGate, ServerPager, compactTime, useCan, type PagedRow } from "./_shared";

type OutboxRow = PagedRow<"outboxList">;
const OUTBOX_STATUSES = ["failed", "pending", "processing", "done", "all"] as const;

function OperationsContent() {
  const { t, L, locale } = useI18n();
  const canSettings = useCan("settings.manage");
  const utils = trpc.useUtils();
  const [outboxStatus, setOutboxStatus] = useState<(typeof OUTBOX_STATUSES)[number]>("failed");
  const [outboxPage, setOutboxPage] = useState(1);

  const overview = trpc.admin.operationsOverview.useQuery();
  const outboxQ = trpc.admin.outboxList.useQuery(
    { page: outboxPage, pageSize: 20, status: outboxStatus },
    { enabled: canSettings },
  );

  const retryMut = trpc.admin.retryOutbox.useMutation({
    onSuccess: async () => {
      toast.success(L("أُعيد الحدث إلى قائمة الانتظار بنجاح.", "Event requeued for processing."));
      await Promise.all([utils.admin.outboxList.invalidate(), utils.admin.dashboard.invalidate()]);
    },
    onError: (e) => toast.error(errMsg(e, t)),
  });

  const maintMut = trpc.admin.runMaintenance.useMutation({
    onSuccess: async (res) => {
      toast.success(
        res.task === "sweep_deadlines"
          ? L("تم فحص المواعيد وإغلاق المزادات/العروض المنتهية.", "Deadlines and expired auctions swept.")
          : L("تم تحديث كاش المطابقة بنجاح.", "Matching cache refreshed."),
      );
      await Promise.all([utils.admin.operationsOverview.invalidate(), utils.admin.requests.invalidate(), utils.admin.dashboard.invalidate()]);
    },
    onError: (e) => toast.error(errMsg(e, t)),
  });

  if (overview.isLoading) return <PageSkeleton />;
  if (overview.error) return <ErrorState error={overview.error} onRetry={() => void overview.refetch()} />;
  const data = overview.data;
  if (!data) return null;

  type GapRow = (typeof data.supplyDemandGaps)[number];
  const gapColumns: Column<GapRow>[] = [
    {
      key: "cat",
      header: L("التصنيف", "Category"),
      searchValue: (r) => `${r.nameAr} ${r.nameEn} ${r.path}`,
      cell: (r) => (
        <div>
          <p className="font-medium">{locale === "ar" ? r.nameAr : r.nameEn}</p>
          <p className="text-xs text-muted-foreground"><Num>{r.path}</Num></p>
        </div>
      ),
    },
    { key: "reqs", header: L("إجمالي الطلبات", "Total requests"), sortValue: (r) => r.requestsCount, cell: (r) => <Num className="font-semibold">{r.requestsCount}</Num> },
    { key: "pub", header: L("منشورة الآن", "Published now"), sortValue: (r) => r.publishedCount, cell: (r) => <Num>{r.publishedCount}</Num> },
    {
      key: "provs",
      header: L("مزودون موثّقون", "Verified providers"),
      sortValue: (r) => r.verifiedProvidersCount,
      cell: (r) => <Tag tone={r.verifiedProvidersCount === 0 ? "red" : r.severity === "warning" ? "amber" : "teal"}><Num>{r.verifiedProvidersCount}</Num></Tag>,
    },
    {
      key: "gap",
      header: L("حالة التغطية", "Coverage"),
      cell: (r) =>
        r.severity === "critical" ? (
          <Tag tone="red">{L("فجوة حرجة — لا مزود موثّق", "Critical gap — 0 verified")}</Tag>
        ) : r.severity === "warning" ? (
          <Tag tone="amber">{L("طلب أعلى من العرض", "Demand exceeds supply")}</Tag>
        ) : (
          <Tag tone="teal">{L("تغطية متوازنة", "Balanced")}</Tag>
        ),
    },
  ];

  type OffenderRow = (typeof data.antiLeak.repeatOffenders)[number];
  const offenderColumns: Column<OffenderRow>[] = [
    {
      key: "user",
      header: L("المستخدم", "User"),
      cell: (r) => (
        <div>
          <p className="font-medium">{r.name ?? `${L("مستخدم", "User")} #${r.userId}`}</p>
          <p className="text-xs text-muted-foreground" dir="ltr">{r.email ?? "—"}</p>
        </div>
      ),
    },
    { key: "count", header: L("محاولات محجوبة", "Blocked attempts"), sortValue: (r) => r.blockedCount, cell: (r) => <Tag tone={r.blockedCount >= 3 ? "red" : "amber"}><Num>{r.blockedCount}</Num></Tag> },
    { key: "reason", header: L("آخر سبب حجب", "Last block reason"), cell: (r) => <span className="text-xs text-muted-foreground">{r.lastReason ?? L("بيانات تواصل قبل الترسية", "Pre-award contact details")}</span> },
    { key: "time", header: L("آخر محاولة", "Last attempt"), cell: (r) => compactTime(r.lastBlockedAt) },
    {
      key: "action",
      header: t("a.actions"),
      cell: (r) => (
        <Button size="sm" variant="outline" asChild>
          <Link href="/admin/users">{L("إدارة المستخدم", "Manage user")}</Link>
        </Button>
      ),
    },
  ];

  const outboxColumns: Column<OutboxRow>[] = [
    { key: "type", header: L("نوع الحدث", "Event type"), cell: (r) => <code className="text-xs" dir="ltr">{r.type}</code> },
    { key: "agg", header: L("السجل", "Aggregate"), cell: (r) => <span className="text-xs">{r.aggregateType} · <Num>{r.aggregateId}</Num></span> },
    {
      key: "status",
      header: t("a.status"),
      cell: (r) => <Tag tone={r.status === "failed" ? "red" : r.status === "done" ? "teal" : "amber"}>{r.status}</Tag>,
    },
    { key: "attempts", header: L("المحاولات", "Attempts"), cell: (r) => <Num>{r.attempts}</Num> },
    { key: "err", header: L("آخر خطأ", "Last error"), cell: (r) => <span className="line-clamp-2 max-w-xs text-xs text-muted-foreground" dir="ltr">{r.lastError ?? "—"}</span> },
    { key: "created", header: t("a.date"), cell: (r) => compactTime(r.createdAt) },
    {
      key: "retry",
      header: t("a.actions"),
      cell: (r) =>
        r.status === "failed" ? (
          <Button size="sm" variant="outline" disabled={retryMut.isPending} onClick={() => retryMut.mutate({ eventId: r.id })}>
            <RefreshCw className="size-3.5" aria-hidden />
            {t("a.retry")}
          </Button>
        ) : (
          <span className="text-xs text-muted-foreground">—</span>
        ),
    },
  ];

  const f = data.funnel;
  const pct = (part: number, whole: number) => (whole > 0 ? `${Math.round((part / whole) * 100)}%` : "0%");

  return (
    <div className="space-y-6">
      <PageHeader
        title={t("nav.operations")}
        subtitle={L("قمع التحويل الحي، فجوات العرض والطلب، رادار حماية الخصوصية، وإدارة صندوق الإرسال وصيانة النظام.", "Live conversion funnel, supply-demand gaps, anti-leak privacy monitor, outbox queue, and safe maintenance tasks.")}
        actions={
          canSettings && (
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" size="sm" disabled={maintMut.isPending} onClick={() => maintMut.mutate({ task: "sweep_deadlines" })}>
                <Wrench className="size-4" aria-hidden />
                {L("فحص المواعيد والمزادات", "Sweep deadlines")}
              </Button>
              <Button variant="outline" size="sm" disabled={maintMut.isPending} onClick={() => maintMut.mutate({ task: "invalidate_match_cache" })}>
                <RefreshCw className="size-4" aria-hidden />
                {L("تحديث كاش المطابقة", "Refresh match cache")}
              </Button>
            </div>
          )
        }
      />

      <Section title={L("قمع التحويل الحي للسوق", "Live marketplace conversion funnel")}>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-5">
          <StatCard label={L("1. طلبات معتمدة/منشورة", "1. Submitted requests")} value={<Num>{fmtNum(f.publishedOrBeyond)}</Num>} icon={<Activity className="size-5" />} />
          <StatCard label={L("2. تلقّت عروضاً", "2. Received offers")} value={<Num>{fmtNum(f.withQuotes)}</Num>} hint={pct(f.withQuotes, f.publishedOrBeyond)} icon={<TrendingUp className="size-5" />} tone="teal" />
          <StatCard label={L("3. تمت الترسية", "3. Awarded")} value={<Num>{fmtNum(f.awarded)}</Num>} hint={pct(f.awarded, f.withQuotes)} icon={<TrendingUp className="size-5" />} />
          <StatCard label={L("4. عقود نشطة/مكتملة", "4. Active contracts")} value={<Num>{fmtNum(f.activeContracts)}</Num>} hint={pct(f.activeContracts, f.awarded)} icon={<TrendingUp className="size-5" />} tone="gold" />
          <StatCard label={L("5. مشاريع مكتملة", "5. Completed projects")} value={<Num>{fmtNum(f.completedProjects)}</Num>} hint={pct(f.completedProjects, f.activeContracts)} icon={<TrendingUp className="size-5" />} tone="teal" />
        </div>
      </Section>

      <Section
        title={L("خريطة فجوات العرض والطلب", "Supply vs. demand gaps")}
        description={L("التصنيفات التي عليها طلبات فعلية مقارنة بعدد المزودين الموثقين النشطين (بشمول الفئات الأب والفرع) لتوجيه استقطاب الشركات والموردين.", "Categories with real requests compared to active verified providers (including parent/child hierarchy) to guide onboarding.")}
      >
        <DataTable
          data={data.supplyDemandGaps}
          columns={gapColumns}
          rowKey={(r) => r.categoryId}
          exportName="admin-supply-demand-gaps"
          initialPageSize={25}
          pageSizeOptions={[10, 25]}
          emptyTitle={L("لا توجد فجوات مسجلة بعد", "No demand data yet")}
        />
      </Section>

      <Section
        title={L("رادار حماية الخصوصية (محاولات تسريب بيانات التواصل)", "Anti-leak privacy monitor")}
        description={
          <>
            {L("إجمالي الرسائل التي حُجبت منها بيانات تواصل قبل الترسية:", "Total pre-award messages with blocked contact details:")}{" "}
            <Num className="font-semibold">{fmtNum(data.antiLeak.totalBlockedMessages)}</Num>
          </>
        }
      >
        <Note tone="privacy" className="mb-4">
          {L("حفاظاً على خصوصية الأطراف، يُعرض هنا عدد المحاولات وسبب الحجب فقط دون كشف نص الرسائل.", "To protect participant privacy, only attempt counts and block reasons are shown without exposing message content.")}
        </Note>
        <DataTable
          data={data.antiLeak.repeatOffenders}
          columns={offenderColumns}
          rowKey={(r) => String(r.userId)}
          exportName="admin-anti-leak"
          initialPageSize={10}
          pageSizeOptions={[10, 25]}
          emptyTitle={L("لا توجد محاولات تسريب مسجلة", "No blocked contact attempts recorded")}
        />
      </Section>

      <Section
        title={L("صندوق الإرسال وأحداث النظام (Outbox)", "System outbox events")}
        actions={
          canSettings && (
            <SimpleSelect
              className="w-40"
              value={outboxStatus}
              onChange={(v) => {
                setOutboxStatus(v as (typeof OUTBOX_STATUSES)[number]);
                setOutboxPage(1);
              }}
              options={OUTBOX_STATUSES.map((st) => ({ value: st, label: st === "all" ? t("a.all") : st }))}
              ariaLabel={t("a.status")}
            />
          )
        }
      >
        {!canSettings ? (
          <Note tone="info">
            <AlertTriangle className="me-1 inline size-4" aria-hidden />
            {L("إدارة أحداث صندوق الإرسال ومهام الصيانة متاحة لدور مدير المنصة (Super Admin).", "Outbox management and maintenance tasks require Super Admin permissions.")}
          </Note>
        ) : outboxQ.error ? (
          <ErrorState error={outboxQ.error} onRetry={() => void outboxQ.refetch()} />
        ) : (
          <>
            <DataTable
              data={outboxQ.data?.items}
              columns={outboxColumns}
              rowKey={(r) => r.id}
              isLoading={outboxQ.isLoading}
              exportName="admin-outbox"
              initialPageSize={20}
              pageSizeOptions={[20]}
              emptyTitle={L("لا توجد أحداث بهذه الحالة", "No events in this status")}
            />
            {outboxQ.data && <ServerPager total={outboxQ.data.total} page={outboxPage} pageSize={20} onPage={setOutboxPage} busy={outboxQ.isFetching} />}
          </>
        )}
      </Section>
    </div>
  );
}

export default function AdminOperations() {
  return (
    <CapGate cap="reports.view">
      <OperationsContent />
    </CapGate>
  );
}
