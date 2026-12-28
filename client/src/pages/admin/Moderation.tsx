import { Link } from "wouter";
import { useState } from "react";
import { Flag } from "lucide-react";
import { toast } from "sonner";
import { useI18n } from "@/i18n";
import { trpc } from "@/lib/trpc";
import { useMe } from "@/lib/me";
import { errMsg } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DataTable, type Column } from "@/components/app/DataTable";
import { ErrorState, KV, Note, Num, PageHeader, SimpleSelect } from "@/components/app/ui";
import { AuctionWithdrawals } from "./AuctionWithdrawals";
import { CapGate, ExtraStatus, ReasonDialog, ServerPager, compactTime, moderationTargetLabel, type PagedRow } from "./_shared";

type ReportRow = PagedRow<"moderation">;
type Action = "dismiss" | "hide" | "remove" | "warn";
const ACTIONS: Action[] = ["dismiss", "hide", "remove", "warn"];
const STATUSES = ["open", "investigating", "actioned", "dismissed"] as const;

function actionLabel(action: Action, L: (ar: string, en: string) => string) {
  return L({ dismiss: "إغلاق البلاغ دون إجراء", hide: "إخفاء المحتوى", remove: "إزالة المحتوى", warn: "إنذار وإخطار", }[action], { dismiss: "Dismiss report", hide: "Hide content", remove: "Remove content", warn: "Warn and notify" }[action]);
}

function ModerationContent() {
  const { t, L } = useI18n();
  const me = useMe();
  const utils = trpc.useUtils();
  const [status, setStatus] = useState("open");
  const [page, setPage] = useState(1);
  const pageSize = 20;
  const query = trpc.admin.moderation.useQuery({ page, pageSize, status: status as typeof STATUSES[number] });
  const [inspect, setInspect] = useState<ReportRow | null>(null);
  const [resolving, setResolving] = useState<ReportRow | null>(null);
  const [action, setAction] = useState<Action>("dismiss");
  const [resolution, setResolution] = useState("");
  const mutation = trpc.admin.resolveModeration.useMutation({
    onSuccess: () => { toast.success(t("a.saved")); setResolving(null); setResolution(""); void utils.admin.moderation.invalidate(); void utils.admin.dashboard.invalidate(); void utils.admin.audit.invalidate(); },
    onError: (error) => toast.error(errMsg(error, t)),
  });
  const columns : Column<ReportRow>[] = [
    { key: "target", header: L("الهدف", "Target"), cell: (r: ReportRow) => <div className="max-w-sm space-y-1"><p className="font-medium">{moderationTargetLabel(r.subject?.type ?? r.targetType, L)}{r.target.requestNo && <span className="text-xs text-muted-foreground"> · <Num>{r.target.requestNo}</Num></span>}</p>{r.target.found ? <>{r.target.excerpt && <p className="line-clamp-2 text-xs">«{r.target.excerpt}»</p>}{r.target.owner && <p className="text-xs text-muted-foreground">{L("صاحبه:", "Owner:")} {r.target.owner.name ?? `#${r.target.owner.id}`}{r.target.owner.accountNo ? ` · ${r.target.owner.accountNo}` : ""}</p>}</> : <p className="text-xs text-muted-foreground">{L("المحتوى غير موجود (ربما حُذف).", "Content not found (it may have been deleted).")}</p>}</div>, searchValue: (r: ReportRow) => `${r.targetType} ${r.target.excerpt ?? ""} ${r.target.owner?.name ?? ""} ${r.target.requestNo ?? ""}`, sortValue: (r: ReportRow) => r.targetType },
    { key: "reason", header: L("سبب البلاغ", "Report reason"), cell: (r: ReportRow) => <span className="whitespace-pre-wrap">{r.reason}</span>, searchValue: (r: ReportRow) => `${r.reason} ${r.details ?? ""}`, sortValue: (r: ReportRow) => r.reason },
    { key: "reporter", header: L("أبلغ عنه", "Reported by"), cell: (r: ReportRow) => r.reporterUserId === me.data?.user.id ? L("أنت", "You") : <>{L("المستخدم", "User")} <Num>{r.reporterUserId}</Num></>, searchValue: (r: ReportRow) => `${r.reporterUserId}` },
    { key: "created", header: L("تاريخ البلاغ", "Reported date"), cell: (r: ReportRow) => compactTime(r.createdAt), csv: (r: ReportRow) => new Date(r.createdAt).toISOString(), sortValue: (r: ReportRow) => new Date(r.createdAt).getTime() },
    { key: "status", header: t("a.status"), cell: (r: ReportRow) => <ExtraStatus status={r.status} />, searchValue: (r: ReportRow) => r.status },
    { key: "actions", header: t("a.actions"), cell: (r: ReportRow) => <div className="flex flex-wrap gap-1"><Button size="sm" variant="outline" onClick={() => setInspect(r)}>{t("a.details")}</Button><Button size="sm" variant="outline" disabled={["actioned", "dismissed"].includes(r.status) || mutation.isPending} title={["actioned", "dismissed"].includes(r.status) ? L("البلاغ مغلق بالفعل.","This report is already closed.") : undefined} onClick={() => { if (!["actioned", "dismissed"].includes(r.status)) { setResolving(r); setAction("dismiss"); setResolution(""); } }}>{L("معالجة","Resolve")}</Button></div> },
  ];
  const actsOnContent = resolving && ["message", "review"].includes(resolving.targetType) && ["hide", "remove"].includes(action);
  return <div className="space-y-6">
    <PageHeader title={t("nav.moderation")} subtitle={L("معالجة البلاغات عن المحتوى والمستخدمين مع توضيح الإجراء المسجل.","Handle content and user reports with an explicit record of the action taken.")} badge={<Flag className="size-5 text-teal" />} />
    <SimpleSelect value={status} onChange={(value) => { setStatus(value); setPage(1); }} options={STATUSES.map((value) => ({ value, label: L({ open: "مفتوح", investigating: "قيد التحقيق", actioned: "تم اتخاذ إجراء", dismissed: "تم الرفض" }[value], { open: "Open", investigating: "Investigating", actioned: "Actioned", dismissed: "Dismissed" }[value]) }))} ariaLabel={t("a.status")} className="sm:w-64" />
    <Note tone="warn" title={L("حدود تنفيذ الإجراءات","Action implementation limits")}><p>{L("الخادم يطبّق الإخفاء والإزالة على التقييمات والرسائل فقط. الإنذار يرسل إخطاراً. البلاغات عن أهداف أخرى تُسجّل نتيجتها دون حذف ذلك المحتوى تلقائياً.","The server implements hide/remove for reviews and messages only. Warn sends a notification. Other target types record the report outcome without automatically removing their content.")}</p></Note>
    <DataTable mobileCards data={query.data?.items} columns={columns} rowKey={(r) => r.id} isLoading={query.isLoading} error={query.error} onRetry={() => void query.refetch()} initialPageSize={pageSize} pageSizeOptions={[pageSize]} exportName="moderation-page" empty={L("لا توجد بلاغات بهذه الحالة.","No reports match this status.")} />
    {query.data && <ServerPager total={query.data.total} page={page} pageSize={pageSize} onPage={setPage} busy={query.isFetching} />}
    <AuctionWithdrawals />
    <Note tone="info"><p>{L("يظهر مع كل بلاغ مقتطف من المحتوى وصاحبه ورقم الطلب المرتبط به عند وجوده.","Each report shows an excerpt of the content, its owner and the related request number when there is one.")}</p></Note>
    <Dialog open={Boolean(inspect)} onOpenChange={(open) => { if (!open && !mutation.isPending) setInspect(null); }}><DialogContent className="max-h-[85dvh] overflow-y-auto sm:max-w-2xl"><DialogHeader><DialogTitle>{L("تفاصيل البلاغ","Report details")}</DialogTitle><DialogDescription>{inspect && moderationTargetLabel(inspect.subject?.type ?? inspect.targetType, L)} · <Num>{inspect?.targetId}</Num></DialogDescription></DialogHeader>{inspect && <KV items={[
      { k: L("حالة البلاغ","Report status"), v: <ExtraStatus status={inspect.status} /> }, { k: L("نوع الهدف","Target type"), v: moderationTargetLabel(inspect.subject?.type ?? inspect.targetType, L) }, { k: L("معرّف الهدف","Target ID"), v: <Num>{inspect.targetId}</Num> }, { k: L("المحتوى المبلّغ عنه","Reported content"), v: inspect.target.found ? <div className="space-y-1">{inspect.target.rating != null && <p>{L("التقييم:", "Rating:")} <Num>{inspect.target.rating}</Num>/5</p>}<p className="whitespace-pre-wrap">{inspect.target.excerpt ?? "—"}</p>{inspect.target.owner && <p className="text-xs text-muted-foreground">{L("صاحبه:", "Owner:")} {inspect.target.owner.name ?? `#${inspect.target.owner.id}`}{inspect.target.owner.accountNo ? ` · ${inspect.target.owner.accountNo}` : ""}</p>}{inspect.target.requestNo && <p className="text-xs">{L("الطلب:", "Request:")} <Link className="text-teal hover:underline" href={`/admin/requests?q=${encodeURIComponent(inspect.target.requestNo)}`}><Num>{inspect.target.requestNo}</Num></Link></p>}</div> : L("غير موجود (ربما حُذف)", "Not found (may be deleted)") }, { k: L("أبلغ بواسطة","Reported by"), v: inspect.reporter ? <>{inspect.reporter.name ?? `#${inspect.reporter.id}`}{inspect.reporter.accountNo ? <Num className="text-xs text-muted-foreground"> · {inspect.reporter.accountNo}</Num> : null}</> : "—" }, { k: L("السبب","Reason"), v: inspect.reason }, { k: L("التفاصيل","Details"), v: <p className="whitespace-pre-wrap">{inspect.details ?? "—"}</p> }, { k: L("تاريخ البلاغ","Reported at"), v: compactTime(inspect.createdAt) }, { k: L("عالجه","Handled by"), v: inspect.handledByUserId ? <Num>{inspect.handledByUserId}</Num> : "—" }, { k: L("النتيجة","Resolution"), v: <p className="whitespace-pre-wrap">{inspect.resolution ?? "—"}</p> },
    ]} />}<DialogFooter><Button variant="outline" onClick={() => setInspect(null)} disabled={mutation.isPending}>{t("a.close")}</Button></DialogFooter></DialogContent></Dialog>
    <ReasonDialog open={Boolean(resolving)} onOpenChange={(open) => { if (!open && !mutation.isPending) setResolving(null); }} title={L("تأكيد معالجة البلاغ","Confirm moderation resolution")} description={resolving ? <>{moderationTargetLabel(resolving.subject?.type ?? resolving.targetType, L)} · <Num>{resolving.targetId}</Num></> : ""} reason={resolution} setReason={setResolution} min={3} max={400} pending={mutation.isPending} destructive={["hide", "remove"].includes(action)} onConfirm={() => { if (!resolving || resolution.trim().length < 3 || mutation.isPending) return; mutation.mutate({ reportId: resolving.id, action, resolution: resolution.trim() }); }}>
      <SimpleSelect value={action} onChange={(value) => setAction(value as Action)} options={ACTIONS.map((value) => ({ value, label: actionLabel(value, L) }))} ariaLabel={L("إجراء المعالجة","Moderation action")} disabled={mutation.isPending} />
      {actsOnContent ? <Note tone="warn"><p>{L("سيُخفى أو يُزال المحتوى وفق الخادم، وتُحدّث حالة التقييم أو الرسالة عند دعمها. يُسجّل الإجراء والسبب في التدقيق.","The server hides or removes the content and updates the review or message status where supported. The action and reason are saved in audit.")}</p></Note> : action === "warn" ? <Note tone="info">{L("الإنذار يرسل إخطاراً للمستخدم المرتبط عند توفر صاحب المحتوى؛ لا يغيّر حالة الحساب تلقائياً.","Warn notifies the related user when the content owner is available; it does not automatically change account status.")}</Note> : !["message", "review"].includes(resolving?.targetType ?? "") && ["hide", "remove"].includes(action) ? <Note tone="warn">{L("لهذا النوع من الأهداف لا يملك الخادم إجراء حذف فعلياً؛ سيُسجّل البلاغ كمُعالَج مع النتيجة فقط.","The server has no actual removal handler for this target type. It only records the report as actioned with the outcome.")}</Note> : null}
    </ReasonDialog>
  </div>;
}

export default function Moderation() {
  return <CapGate cap="moderation.manage"><ModerationContent /></CapGate>;
}
