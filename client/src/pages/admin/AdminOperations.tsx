import { useState } from "react";
import { Link } from "wouter";
import { AlertTriangle, RefreshCw, ShieldAlert, Wrench } from "lucide-react";
import { toast } from "sonner";
import { useI18n } from "@/i18n";
import { trpc } from "@/lib/trpc";
import { errMsg, fmtNum } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { DataTable, type Column } from "@/components/app/DataTable";
import { ErrorState, Note, Num, PageHeader, PageSkeleton, Section, SimpleSelect, StatCard, Tag } from "@/components/app/ui";
import { PlatformFunnel } from "./PlatformFunnel";
import { SupplyDemand } from "./SupplyDemand";
import { Satisfaction } from "./Satisfaction";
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


  return (
    <div className="space-y-6">
      <PageHeader
        title={t("nav.operations")}
        subtitle={L("قمع التحويل حسب الفترة، فجوات العرض والطلب، رادار حماية الخصوصية، وإدارة صندوق الإرسال وصيانة النظام.", "Conversion funnel by period, supply-demand gaps, anti-leak privacy monitor, outbox queue, and safe maintenance tasks.")}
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

      <PlatformFunnel />
      <SupplyDemand />
      <Satisfaction />
      <MissingFiles />
      <StaleAcceptedQuotes />

      <Section
        id="gaps"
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

/** AUD-1: stored images whose file is gone. Read-only: owners see the image as missing in their checklist and upload it again. */
function MissingFiles() {
  const { L } = useI18n();
  const q = trpc.admin.missingFiles.useQuery();
  const kind = (k: "org_logo" | "provider_logo" | "user_photo") =>
    k === "org_logo" ? L("شعار شركة", "Company logo") : k === "provider_logo" ? L("شعار مزود", "Provider logo") : L("صورة شخصية", "Personal photo");
  if (q.isLoading) return null;
  if (q.error) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const d = q.data;
  if (!d) return null;
  return (
    <Section
      id="missing-files"
      title={L("صور مفقودة الملف", "Images with a missing file")}
      description={L(
        "سجلات تشير إلى صورة لم يعد ملفها موجوداً. لا يُحذف شيء: يرى صاحب الحساب الصورة ناقصة في قائمة «أكمل حسابك» ويرفعها من جديد.",
        "Records that point at an image whose file is gone. Nothing is deleted: the owner sees the image as missing in the account checklist and uploads it again.",
      )}
    >
      {d.missing.length === 0 ? (
        <Note tone="info">{L(`كل الصور موجودة (فُحصت ${d.checked}).`, `All images are present (${d.checked} checked).`)}</Note>
      ) : (
        <ul className="divide-y divide-border text-sm" data-testid="missing-files">
          {d.missing.map((m) => (
            <li key={`${m.kind}:${m.id}`} className="flex flex-wrap items-center justify-between gap-2 py-2">
              <span className="min-w-0 truncate font-medium">{m.name || "—"}</span>
              <Tag tone="amber">{kind(m.kind)}</Tag>
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

export default function AdminOperations() {
  return (
    <CapGate cap="reports.view">
      <OperationsContent />
    </CapGate>
  );
}

/** RQ-2 leftovers: offers still «accepted» after every award on them was cancelled before signing. */
function StaleAcceptedQuotes() {
  const { L } = useI18n();
  const can = useCan("moderation.manage");
  const q = trpc.admin.staleAcceptedQuotes.useQuery(undefined, { enabled: can });
  const fix = trpc.admin.repairStaleAcceptedQuotes.useMutation({
    onSuccess: (r) => { toast.success(L(`نُقل ${r.repaired} عرض إلى «غير مختار».`, `${r.repaired} offers moved to «not selected».`)); void q.refetch(); },
    onError: (e) => toast.error(errMsg(e)),
  });
  if (!can || q.isLoading) return null;
  if (q.error) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const items = q.data?.items ?? [];
  return (
    <Section
      id="stale-accepted-quotes"
      title={L("عروض مقبولة أُلغيت ترسيتها", "Accepted offers whose award was cancelled")}
      description={L(
        "عروض بقيت «مقبولة» مع أن كل ترسية عليها أُلغيت قبل التوقيع (قبل إصلاح 28 ديسمبر 2026). الإصلاح ينقلها إلى «غير مختار» مع السبب ويسجّل ذلك في سجل التدقيق، ولا يحذف شيئاً.",
        "Offers still «accepted» although every award on them was cancelled before signing (before the 28 Dec 2026 fix). The repair moves them to «not selected» with the reason, in the audit log; nothing is deleted.",
      )}
    >
      {items.length === 0 ? (
        <Note tone="info">{L("لا توجد عروض تحتاج إصلاحاً.", "No offers need repair.")}</Note>
      ) : (
        <div className="space-y-3" data-testid="stale-accepted-quotes">
          <ul className="divide-y divide-border text-sm">{items.map((x) => <li key={x.id} className="py-2 font-mono text-xs">{x.quoteNo}</li>)}</ul>
          <Button size="sm" disabled={fix.isPending} onClick={() => fix.mutate()}><Wrench className="me-1 size-4" />{L(`إصلاح ${items.length}`, `Repair ${items.length}`)}</Button>
        </div>
      )}
    </Section>
  );
}
