import { useState } from "react";
import { useLocation } from "wouter";
import { BellRing, CalendarClock, FileWarning, Hourglass, MessageSquareWarning, UserPlus } from "lucide-react";
import { toast } from "sonner";
import { useI18n } from "@/i18n";
import { trpc } from "@/lib/trpc";
import { errMsg, fmtDate } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { DataTable, type Column } from "@/components/app/DataTable";
import { ConfirmDialog, ErrorState, Note, Num, PageHeader, RefNo, SimpleSelect, StatCard, StatusBadge } from "@/components/app/ui";
import { CapGate, accountTypeLabel, compactTime } from "./_shared";

type Stage = "documents" | "review" | "info" | "renewal";
type Row = {
  kind: "organization" | "provider"; id: string; refNo: string | null; name: string; accountType: string; verificationStatus: string; stage: string;
  createdAt: string | Date; updatedAt: string | Date; expiresAt: string | Date | null; owner: { id: number; name: string | null; accountNo: string | null } | null;
  docs: { total: number; pending: number }; derived: number; lastRemindedAt: string | Date | null; href: string;
};
const DAY = 86_400_000;
const daysSince = (v: string | Date) => Math.max(0, Math.floor((Date.now() - new Date(v).getTime()) / DAY));
/** Arabic counted noun: اليوم، يوم واحد، يومان، 3–10 أيام، 11+ يوماً */
const dayCount = (n: number, L: (ar: string, en: string) => string) =>
  L(n === 0 ? "اليوم" : n === 1 ? "يوم واحد" : n === 2 ? "يومان" : n <= 10 ? `${n} أيام` : `${n} يوماً`, n === 0 ? "today" : n === 1 ? "1 day" : `${n} days`);
const sameDay = (v: string | Date | null) => !!v && new Date(v).toISOString().slice(0, 10) === new Date().toISOString().slice(0, 10);

/** New accounts on their way to verification, and the licences due for renewal, with a reminder to the owner. */
function BoardContent() {
  const { L, locale } = useI18n();
  const [, nav] = useLocation();
  const [stage, setStage] = useState<Stage>("documents");
  const [days, setDays] = useState<7 | 30 | 90>(30);
  const query = trpc.admin.accountsBoard.useQuery({ stage, days });
  const utils = trpc.useUtils();
  const remind = trpc.admin.remindAccount.useMutation({
    onSuccess: (r) => {
      if (r.sent) toast.success(L("أُرسل التذكير لصاحب الحساب", "Reminder sent to the account owner"));
      else if (r.reason === "already_today") toast.info(L("أُرسل تذكير لهذا الحساب اليوم. يمكن الإرسال مرة واحدة يومياً.", "This account was already reminded today. One reminder a day."));
      else if (r.reason === "no_recipient") toast.error(L("لا يوجد مالك أو مدير نشط لهذا الحساب.", "This account has no active owner or manager."));
      else toast.info(L("لا يحتاج هذا الحساب إلى تذكير الآن.", "This account does not need a reminder now."));
      void utils.admin.accountsBoard.invalidate();
    },
    onError: (e) => toast.error(errMsg(e)),
  });
  const [bulkOpen, setBulkOpen] = useState(false);
  const bulk = trpc.adminTools.remindStuckAtDocuments.useMutation({
    onSuccess: (r) => { setBulkOpen(false); toast.success(L(`أُرسل ${r.sent} تذكيراً${r.skipped ? `، وتُرك ${r.skipped} (ذُكّر اليوم أو بلا مالك)` : ""}.`, `${r.sent} reminders sent${r.skipped ? `, ${r.skipped} skipped (reminded today or no owner)` : ""}.`)); void utils.admin.accountsBoard.invalidate(); },
    onError: (e) => toast.error(errMsg(e)),
  });
  const s = query.data?.summary;

  const stageInfo: Record<Stage, { label: string; hint: string; icon: React.ReactNode; tone: "default" | "teal" | "gold" | "danger" }> = {
    documents: { label: L("توقفت عند الوثائق", "Stopped at documents"), hint: L("فتحت الحساب ولم ترسل الوثائق", "Opened, no documents sent"), icon: <FileWarning className="size-5" />, tone: "gold" },
    review: { label: L("بانتظار المراجعة", "Waiting for review"), hint: L("الوثائق عند فريق لبيبد", "Documents are with LabiBid staff"), icon: <Hourglass className="size-5" />, tone: "teal" },
    info: { label: L("بانتظار معلومات منها", "Waiting for their information"), hint: L("طُلبت معلومات أو رُفض التوثيق", "Information requested, or rejected"), icon: <MessageSquareWarning className="size-5" />, tone: "danger" },
    renewal: { label: L("تجديد الرخصة", "Licence renewal"), hint: L(`تنتهي خلال 60 يوماً أو انتهت`, "Ends within 60 days, or expired"), icon: <CalendarClock className="size-5" />, tone: "default" },
  };

  const columns: Column<Row>[] = [
    { key: "name", header: L("الحساب", "Account"), cell: (r) => <div><span className="font-semibold text-teal">{r.name}</span><div><RefNo no={r.refNo} className="text-muted-foreground" /></div>{r.derived > 0 && <p className="text-xs text-muted-foreground">{L(`يتبعها ${r.derived} حساب مفتوح منها`, `${r.derived} account(s) opened from it`)}</p>}</div>, searchValue: (r) => `${r.name} ${r.refNo ?? ""} ${r.owner?.name ?? ""} ${r.owner?.accountNo ?? ""}` },
    { key: "type", header: L("النوع", "Type"), cell: (r) => accountTypeLabel(r.accountType === "independent" ? "provider_independent" : r.accountType, L), hideOnMobile: true },
    { key: "owner", header: L("المالك", "Owner"), cell: (r) => r.owner ? <div><span>{r.owner.name ?? "—"}</span><div><RefNo no={r.owner.accountNo} className="text-muted-foreground" /></div></div> : "—", csv: (r) => r.owner?.accountNo ?? "" },
    { key: "status", header: L("الحالة", "Status"), cell: (r) => <StatusBadge kind="verif" status={r.verificationStatus} /> },
    stage === "renewal"
      ? { key: "expires", header: L("تنتهي الرخصة", "Licence ends"), cell: (r) => r.expiresAt ? <span className={new Date(r.expiresAt).getTime() < Date.now() ? "font-medium text-destructive" : ""}>{fmtDate(r.expiresAt, locale)}</span> : "—", sortValue: (r) => (r.expiresAt ? new Date(r.expiresAt).getTime() : 0) }
      : { key: "age", header: L("مفتوح منذ", "Opened"), cell: (r) => <span title={new Date(r.createdAt).toISOString()}>{dayCount(daysSince(r.createdAt), L)}</span>, sortValue: (r) => new Date(r.createdAt).getTime() },
    { key: "docs", header: L("الوثائق", "Documents"), cell: (r) => <span><Num>{r.docs.total}</Num>{r.docs.pending > 0 && <> · {L("بانتظار:", "pending:")} <Num>{r.docs.pending}</Num></>}</span>, hideOnMobile: true },
    { key: "reminded", header: L("آخر تذكير", "Last reminder"), cell: (r) => (r.lastRemindedAt ? compactTime(r.lastRemindedAt) : <span className="text-muted-foreground">{L("لم يُذكَّر", "Never")}</span>), hideOnMobile: true },
    ...(stage === "review" ? [] : [{
      key: "remind", header: "", csv: () => "",
      cell: (r: Row) => <Button size="sm" variant="outline" data-testid="remind-account" disabled={remind.isPending || sameDay(r.lastRemindedAt)} onClick={(e) => { e.stopPropagation(); remind.mutate({ kind: r.kind, id: r.id }); }}>
        <BellRing className="size-4" />{sameDay(r.lastRemindedAt) ? L("ذُكّر اليوم", "Reminded today") : L("تذكير", "Remind")}
      </Button>,
    } as Column<Row>]),
  ];

  return <div className="space-y-6">
    <PageHeader title={L("الحسابات الجديدة", "New accounts")} subtitle={L("أين وصلت الحسابات في طريقها للتوثيق، ومن تقترب رخصته من الانتهاء. الحسابات المفتوحة من شركة تتبعها ولا تظهر وحدها.", "Where accounts stand on their way to verification, and whose licence is ending. Accounts opened from a company follow it and are not listed on their own.")} />

    <section className="surface flex flex-wrap items-center justify-between gap-3 p-4" data-testid="opened-period">
      <div className="flex items-center gap-3">
        <span className="grid size-9 place-items-center rounded-lg bg-teal/10 text-teal-600"><UserPlus className="size-5" /></span>
        <p className="text-sm">{s ? L(`فُتح ${s.opened} حساباً خلال آخر ${days} يوماً، وُثّق منها ${s.openedVerified}، وتوقف ${s.stuckAtDocuments} عند الوثائق لأكثر من يوم.`, `${s.opened} accounts opened in the last ${days} days: ${s.openedVerified} verified, ${s.stuckAtDocuments} stopped at documents for over a day.`) : "…"}</p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
      <Button variant="outline" size="sm" disabled={bulk.isPending} onClick={() => setBulkOpen(true)} data-testid="remind-all-documents"><BellRing className="size-4" />{L("تذكير كل من توقف عند الوثائق", "Remind everyone stuck at documents")}</Button>
      <div className="w-44"><SimpleSelect value={String(days)} onChange={(v) => setDays(Number(v) as 7 | 30 | 90)} ariaLabel={L("الفترة", "Period")} options={[{ value: "7", label: L("آخر 7 أيام", "Last 7 days") }, { value: "30", label: L("آخر 30 يوماً", "Last 30 days") }, { value: "90", label: L("آخر 90 يوماً", "Last 90 days") }]} /></div>
      </div>
    </section>
    <ConfirmDialog
      open={bulkOpen} onOpenChange={setBulkOpen}
      title={L("تذكير كل الحسابات المتوقفة عند الوثائق؟", "Remind every account stuck at documents?")}
      description={L("يصل تذكير لكل حساب فُتح قبل أكثر من يوم ولم يرفع وثائقه بعد. الحساب الذي ذُكّر اليوم لا يُذكَّر مرة ثانية. يُسجَّل في التدقيق.", "Every account opened over a day ago without documents gets a reminder. An account already reminded today is skipped. Recorded in the audit log.")}
      confirmLabel={L("إرسال التذكيرات", "Send reminders")}
      pending={bulk.isPending}
      onConfirm={() => bulk.mutate()}
    />

    <div className="grid grid-cols-2 gap-3 lg:grid-cols-4" role="tablist" aria-label={L("المراحل", "Stages")}>
      {(Object.keys(stageInfo) as Stage[]).map((key) => (
        <button key={key} type="button" role="tab" aria-selected={stage === key} data-testid={`stage-${key}`} onClick={() => setStage(key)} className={`rounded-xl text-start outline-none ring-teal transition focus-visible:ring-2 ${stage === key ? "ring-2" : ""}`}>
          <StatCard label={stageInfo[key].label} value={s ? s.stages[key] : "…"} hint={stageInfo[key].hint} icon={stageInfo[key].icon} tone={stageInfo[key].tone} />
        </button>
      ))}
    </div>

    {query.error && <ErrorState error={query.error} onRetry={() => void query.refetch()} />}
    <DataTable mobileCards data={query.data?.items as Row[] | undefined} columns={columns} rowKey={(r) => `${r.kind}:${r.id}`} isLoading={query.isLoading} error={query.error} onRetry={() => void query.refetch()} onRowClick={(r) => nav(r.href)} exportName={`new-accounts-${stage}`} emptyTitle={L("لا توجد حسابات في هذه المرحلة", "No accounts at this stage")} />
    <Note tone="info"><p>{L("التذكير يصل لمالك الحساب ومديريه كإشعار، مرة واحدة يومياً على الأكثر. يصلهم تلقائياً أيضاً تذكير تجديد الرخصة قبل 60 و30 و7 أيام من انتهائها، ويتوقف بعد رفع الرخصة المجدّدة.", "The reminder reaches the account owner and managers as a notification, at most once a day. Licence renewal reminders also go out automatically 60, 30 and 7 days before expiry, and stop once the renewed licence is uploaded.")}</p></Note>
  </div>;
}

export default function AccountsBoard() {
  return <CapGate cap="verification.review"><BoardContent /></CapGate>;
}
