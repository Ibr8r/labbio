import { useAccountKey } from "@/components/app/HeaderMenus";
import { PartyImage } from "@/components/app/ProfilePhoto";
import { TRIGGER_LABEL, type PaymentTrigger } from "@shared/paymentPlan";
import { useEffect, useState, type MouseEvent, type ReactNode } from "react";
import { useUrlState } from "@/lib/listContext";
import { RelatedRecords } from "./RelatedRecords";
import { Link, useLocation, useSearch } from "wouter";
import { toast } from "sonner";
import { Package, FileText, Plus, Check, X, MessageSquare, Scale, ExternalLink, UserRound, Building2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ProjectMaterialsPanel } from "../provider/Sourcing";
import { MaintenancePanel } from "./Maintenance";
import { DataTable, type Column } from "@/components/app/DataTable";
import { PageHeader, Section, KV, StatusBadge, Money, Num, Note, PrivacyNote, EmptyState, ErrorState, PageSkeleton, SkeletonRows, Spinner, Field, SimpleSelect, Tag, ConfirmDialog, Countdown, useStatusText } from "@/components/app/ui";
import { trpc } from "@/lib/trpc";
import { useI18n } from "@/i18n";
import { fmtDate, fmtDateTime, errMsg } from "@/lib/format";
import { openPdf, pdfUrl, fileUrl } from "@/lib/upload";
import { useMe } from "@/lib/me";
import { GoodsReturnsPanel } from "./GoodsReturns";
import { DocumentsCenter, TransactionTimeline, useHubDocuments } from "./TransactionHubViews";
import { EmbeddedContext } from "@/components/app/embedded";
import { hubSection, hubTarget, type HubSection } from "./hubSections";
import { InlineRecords, OfferPanel, RequestPanel } from "./HubPanels";
import { ContractDetail } from "./Contracts";
import { InvoiceDetail } from "./Billing";
import { DisputeDetail } from "./SupportDisputes";
import { MessageThread } from "./Messaging";
import { SupplierReturnsView } from "../supplier/SupplierReturns";
import { FinanceStrip, HubHero, HubNav, partyNames, RecentActivity, TransactionFinance, TransactionHeader, TransactionNextAction, useHubExtras, useProjectPending, smartCards } from "./TransactionHub";
import { BoardTabs, type BoardTab } from "@/components/app/ListBoard";
import { PROJECT_TABS, type ProjectTab } from "@shared/dealGroups";
import { ProjectOwnerControl, ProjectStageBar, ProjectsBoard, StageFlags, useStageLabels } from "./ProjectStage";
import { AddToCalendar, ShareLink } from "@/components/app/CalendarShare";
import type { CalEvent } from "@/lib/calendar";
import { ExcludeProviderControl, ProofFiles, ProofUploader, WarrantyPanel } from "./Warranty";
import type { UploadedFile } from "@/lib/upload";
import { BackLink, rememberHubTab, ListPager, QueryErrorRetry, StatusFilter, usePageState, useScopeBase, type Scope, type Outputs, type ProjectData, useCanonicalArea } from "./common";

type ProjectRow = Outputs["project"]["list"]["items"][number];
type Milestone = ProjectData["milestones"][number];
type Change = ProjectData["changeOrders"][number];
type Delivery = ProjectData["deliveryReceipts"][number];
type Review = ProjectData["reviews"][number];

function useProjectLabels() {
  const { t, L } = useI18n();
  const statusText = useStatusText(); // W9: milestone and change-order names come from st.milestone.* / st.change.*
  return {
    milestone: (status: string) => statusText("milestone", status),
    change: (status: string) => statusText("change", status),
    delivery: (status: string) => ({ draft: t("st.invoice.draft"), submitted: L("بانتظار قبول العميل", "Awaiting client acceptance"), accepted: L("مقبول", "Accepted"), rejected: L("مرفوض", "Rejected") }[status] ?? L("حالة غير معروفة", "Unknown status")),
    deliveryType: (type: string) => ({ service_receipt: L("إيصال خدمة", "Service receipt"), delivery_note: L("إشعار تسليم", "Delivery note"), partial_delivery: L("تسليم جزئي", "Partial delivery") }[type] ?? L("مستند تسليم", "Delivery document")),
    projectStatus: (status: string) => t(`st.project.${status}`),
    reason: (reason: string) => ({ non_delivery: L("عدم التسليم", "Non-delivery"), quality: L("جودة العمل", "Quality"), scope_dispute: L("خلاف على النطاق", "Scope dispute"), late: L("تأخر التنفيذ", "Late execution"), payment: L("دفع", "Payment"), other: L("سبب آخر", "Other") }[reason] ?? L("نزاع", "Dispute")),
  };
}

function ProjectListSummary({ id }: { id: string }) {
  const q = trpc.project.get.useQuery({ id });
  const { L } = useI18n();
  if (q.isLoading) return <SkeletonRows rows={1} />;
  if (q.error) return <div><p className="text-xs text-destructive">{L("تعذر تحميل الملخص", "Could not load summary")}</p><Button variant="link" size="sm" className="h-auto p-0" onClick={() => void q.refetch()}>{L("إعادة المحاولة", "Retry")}</Button></div>;
  return <div className="min-w-48"><p className="font-medium">{q.data?.request.title ?? q.data?.title ?? "—"}</p><p className="mt-0.5 text-xs text-muted-foreground">{q.data?.provider?.displayName ?? L("اسم المزود غير متاح", "Provider name not returned")}</p></div>;
}

function ProjectMilestoneProgress({ id, percent }: { id: string; percent: number }) {
  const q = trpc.project.get.useQuery({ id });
  const { L } = useI18n();
  if (q.isLoading) return <SkeletonRows rows={1} />;
  if (q.error) return <div><span className="text-xs text-destructive">{L("تعذر تحميل المراحل", "Could not load milestones")}</span><Button variant="link" size="sm" className="h-auto p-0" onClick={() => void q.refetch()}>{L("إعادة المحاولة", "Retry")}</Button></div>;
  return <div><p className="font-semibold"><Num>{q.data?.milestones.filter(m => m.status === "accepted").length ?? 0}/{q.data?.milestones.length ?? 0}</Num></p><p className="mt-0.5 text-xs text-muted-foreground">{L("مقبولة من الإجمالي", "accepted of total")} · <Num>{percent}%</Num></p></div>;
}

export function ProjectsList({ scope }: { scope: Scope }) {
  const { t, L, locale } = useI18n();
  const base = useScopeBase(scope);
  const [, nav] = useLocation();
  const { pageSize } = usePageState();
  const [page, setPage] = useUrlState("page", 1);
  const [status, setStatus] = useUrlState("status", "");
  const [tab, setTab] = useUrlState<ProjectTab | "all">("tab", () => { const v = new URLSearchParams(window.location.search).get("tab") ?? ""; return (PROJECT_TABS as readonly string[]).includes(v) ? (v as ProjectTab) : "all"; });
  const account = useAccountKey();
  const q = trpc.project.list.useQuery({ page, pageSize, status: status || undefined, tab: tab === "all" ? undefined : tab, side: scope, account }, { retry: 1, enabled: Boolean(account), placeholderData: (prev) => prev });
  const counts = q.data?.tabs;
  const projectTabs: Array<BoardTab<ProjectTab | "all">> = [
    { key: "sign", label: L("بانتظار التوقيع", "Awaiting signature"), count: counts?.sign, tone: "amber" },
    { key: "start", label: L("بانتظار البدء أو الجدولة", "Awaiting start"), count: counts?.start },
    { key: "progress", label: L("قيد التنفيذ", "In progress"), count: counts?.progress },
    { key: "acceptance", label: L("بانتظار الاستلام والقبول", "Awaiting acceptance"), count: counts?.acceptance, tone: "amber" },
    { key: "complete", label: L("مكتملة التنفيذ", "Work complete"), count: counts?.complete },
    { key: "closed", label: L("مغلقة مالياً", "Financially closed"), count: counts?.closed },
    { key: "held", label: L("موقوفة أو ملغاة", "On hold or cancelled"), count: counts?.held, hideWhenEmpty: true },
    { key: "all", label: L("الكل", "All"), count: counts?.all },
  ];
  const qError = q.data ? (q.error as Error | null) : null;
  const labels = useProjectLabels();
  const stageLabel = useStageLabels();
  // companies and providers follow many projects at once: they get the board as a second view (remembered per browser)
  const boardAllowed = base === "/company" || base === "/provider";
  const [view, setViewState] = useState<"table" | "board">(() => { try { return localStorage.getItem("labbio-projects-view") === "board" ? "board" : "table"; } catch { return "table"; } });
  const setView = (v: "table" | "board") => { setViewState(v); try { localStorage.setItem("labbio-projects-view", v); } catch { /* private mode */ } };
  const showBoard = boardAllowed && view === "board";
  const columns: Column<ProjectRow>[] = [
    { key: "projectNo", header: L("المشروع", "Project"), cell: r => <span className="font-semibold text-teal" dir="ltr">{r.projectNo}</span>, searchValue: r => r.projectNo, sortValue: r => r.projectNo },
    { key: "title", header: t("d.description"), cell: r => <ProjectListSummary id={r.id} />, csv: () => "" },
    { key: "status", header: t("a.status"), cell: r => <StatusBadge kind="project" status={r.status} />, searchValue: r => labels.projectStatus(r.status), sortValue: r => r.status },
    { key: "stage", header: L("المرحلة", "Stage"), cell: r => r.stage ? <div className="flex flex-wrap items-center gap-1"><Tag tone="teal">{stageLabel(r.stage.stage)}</Tag><StageFlags info={r.stage} side={scope === "provider" ? "provider" : "buyer"} /></div> : "—", searchValue: r => (r.stage ? stageLabel(r.stage.stage) : ""), csv: r => (r.stage ? stageLabel(r.stage.stage) : "") },
    { key: "value", header: L("قيمة العقد", "Contract value"), cell: r => <Money value={(r.priceSnapshot as { total?: string | null } | null)?.total} currency={(r.priceSnapshot as { currency?: string | null } | null)?.currency} />, sortValue: r => (r.priceSnapshot as { total?: string | null } | null)?.total ? Number((r.priceSnapshot as { total?: string | null }).total) : null, csv: r => (r.priceSnapshot as { total?: string | null } | null)?.total ?? "" },
    { key: "progress", header: L("المراحل المقبولة", "Accepted milestones"), cell: r => <ProjectMilestoneProgress id={r.id} percent={r.progress} />, csv: r => `${r.progress}%` },
    { key: "start", header: L("البداية", "Start"), cell: r => fmtDate(r.startDate, locale), hideOnMobile: true, sortValue: r => r.startDate?.getTime() },
    { key: "due", header: L("النهاية", "End"), cell: r => fmtDate(r.endDate, locale), hideOnMobile: true, sortValue: r => r.endDate?.getTime() },
  ];
  return <div className="space-y-5">
    <PageHeader title={t("nav.projects")} subtitle={L("متابعة نطاق العمل والتسليم والقبول والدفع. تُحدّد الأرقام والحالات.","Track the agreed scope, delivery, acceptance and billing. Values and statuses are authoritative on the platform.")} />
    {boardAllowed && <div className="inline-flex rounded-lg border border-border p-0.5" role="group" aria-label={L("طريقة العرض", "View")}>
      <Button size="sm" variant={showBoard ? "ghost" : "secondary"} aria-pressed={!showBoard} onClick={() => setView("table")} data-testid="view-table">{L("جدول", "Table")}</Button>
      <Button size="sm" variant={showBoard ? "secondary" : "ghost"} aria-pressed={showBoard} onClick={() => setView("board")} data-testid="view-board">{L("لوحة المتابعة", "Follow-up board")}</Button>
    </div>}
    {showBoard ? <ProjectsBoard side={scope === "provider" ? "provider" : "buyer"} base={base} /> : <>
    <BoardTabs tabs={projectTabs} value={tab} onChange={(k) => { setTab(k); setPage(1); }} label={L("تصنيف المشاريع", "Project groups")} testid="project" />
    <StatusFilter value={status} onChange={v => { setStatus(v); setPage(1); }} options={["awaiting_confirmation", "scheduled", "in_progress", "awaiting_acceptance", "completed", "cancelled", "disputed"].map(v => ({ value: v, label: labels.projectStatus(v) }))} />
    {q.isLoading ? <SkeletonRows rows={6} /> : q.error && !q.data ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : <>
      {qError && <QueryErrorRetry error={qError} retry={() => void q.refetch()} />}
      <DataTable data={q.data?.items} columns={columns} rowKey={r => r.id} isLoading={q.isLoading} error={q.data ? undefined : q.error} onRetry={() => void q.refetch()} exportName="labibid-projects" pageSizeOptions={[25]} initialPageSize={25} onRowClick={r => nav(`${base}/projects/${r.id}`)} searchPlaceholder={t("dt.searchPlaceholder")} empty={<><p>{L("ستظهر المشاريع بعد ترسية عرض.","Projects appear after an offer is awarded.")}</p><Button asChild size="sm" variant="outline" className="mt-2"><Link href={base}>{L("العودة إلى لوحة التحكم", "Back to dashboard")}</Link></Button></>} emptyTitle={t("e.emptyTitle")} />
      <ListPager page={page} pageSize={pageSize} total={q.data?.total ?? 0} onPage={setPage} pending={q.isFetching} />
    </>}
    </>}
  </div>;
}

function ActionDialog({ title, description, children, pending, onClose, submitLabel, onSubmit }: { title: string; description?: string; children: ReactNode; pending?: boolean; onClose: () => void; submitLabel?: string; onSubmit: () => void }) {
  const { t } = useI18n();
  return <Dialog open onOpenChange={v => { if (!v && !pending) onClose(); }}><DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg"><DialogHeader><DialogTitle>{title}</DialogTitle>{description && <DialogDescription>{description}</DialogDescription>}</DialogHeader><form onSubmit={e => { e.preventDefault(); onSubmit(); }} className="space-y-4">{children}<div className="flex justify-end gap-2 border-t border-border pt-4"><Button type="button" variant="outline" onClick={onClose} disabled={pending}>{t("a.cancel")}</Button><Button type="submit" disabled={pending}>{pending && <Spinner />}{submitLabel ?? t("a.confirm")}</Button></div></form></DialogContent></Dialog>;
}

function MilestoneActionDialog({ projectId, milestone, action, onClose }: { projectId: string; milestone: Milestone; action: "complete" | "decide"; onClose: () => void }) {
  const { t, L } = useI18n();
  const utils = trpc.useUtils();
  const [notes, setNotes] = useState("");
  const [files, setFiles] = useState<UploadedFile[]>([]);
  const [error, setError] = useState("");
  const done = trpc.project.completeMilestone.useMutation({ onSuccess: () => { toast.success(L("أُبلغ عن اكتمال المرحلة", "Milestone reported complete")); void utils.project.invalidate(); onClose(); }, onError: e => { setError(errMsg(e, t)); toast.error(errMsg(e, t)); } });
  const decide = trpc.project.decideMilestone.useMutation({ onSuccess: () => { toast.success(L("تم حفظ قرار المرحلة", "Milestone decision saved")); void utils.project.invalidate(); void utils.pending.invalidate(); onClose(); }, onError: e => { setError(errMsg(e, t)); toast.error(errMsg(e, t)); } });
  const pending = done.isPending || decide.isPending;
  function submit(accept: boolean) {
    setError("");
    if (action === "complete") done.mutate({ projectId, milestoneId: milestone.id, notes: notes.trim() || undefined, attachmentIds: files.map(f => f.id) });
    else { if (!accept && notes.trim().length < 3) return setError(L("اكتب سبباً من 3 أحرف على الأقل للرفض.","Enter a reason of at least 3 characters to reject.")); decide.mutate({ milestoneId: milestone.id, accept, comment: notes.trim() || undefined }); }
  }
  return <ActionDialog title={action === "complete" ? L("إبلاغ عن اكتمال المرحلة", "Report milestone complete") : L("مراجعة المرحلة", "Review milestone")} description={milestone.title} pending={pending} onClose={onClose} submitLabel={action === "complete" ? t("a.confirm") : L("قبول المرحلة", "Accept milestone")} onSubmit={() => submit(true)}>
    <Field label={action === "complete" ? L("ملاحظات التنفيذ (اختياري)","Execution notes (optional)") : L("ملاحظة القرار (اختياري)","Decision comment (optional)")} htmlFor="milestone-note"><Textarea id="milestone-note" maxLength={action === "complete" ? 2000 : 1000} value={notes} onChange={e => setNotes(e.target.value)} /></Field>
    {action === "complete" && <ProofUploader projectId={projectId} value={files} onChange={setFiles} label={L("صور الإنجاز (اختياري)", "Photos of the work (optional)")} hint={L("صور قبل/بعد أو ملفات PDF تُظهر ما أُنجز. يراها العميل قبل قبول المرحلة.", "Before/after photos or PDFs showing the work. The client sees them before accepting.")} />}
    {action === "decide" && <ProofFiles files={milestone.files} />}
    {error && <p className="text-sm text-destructive" role="alert">{error}</p>}
    {action === "decide" && <Button type="button" variant="outline" disabled={pending} onClick={() => submit(false)}><X className="size-4" />{L("رفض وإعادة العمل", "Reject and request more work")}</Button>}
  </ActionDialog>;
}

function DeliverySubmitDialog({ projectId, disabledReason, finalBlocked, onClose }: { projectId: string; disabledReason?: string; finalBlocked?: string; onClose: () => void }) {
  const { t, L } = useI18n();
  const utils = trpc.useUtils();
  const [type, setType] = useState<"service_receipt" | "delivery_note" | "partial_delivery">(finalBlocked ? "partial_delivery" : "service_receipt");
  const blocked = disabledReason ?? (type !== "partial_delivery" ? finalBlocked : undefined);
  const [notes, setNotes] = useState("");
  const labels = useProjectLabels();
  const m = trpc.project.submitDelivery.useMutation({ onSuccess: () => { toast.success(L("أُرسل مستند التسليم للعميل","Delivery document sent to the client")); void utils.project.invalidate(); onClose(); }, onError: e => toast.error(errMsg(e, t)) });
  return <ActionDialog title={L("تقديم مستند التسليم", "Submit delivery document")} pending={m.isPending} onClose={onClose} onSubmit={() => { if (!blocked) m.mutate({ projectId, type, notes: notes.trim() || undefined }); }}>
    {blocked && <Note tone="warn">{blocked}</Note>}
    {type === "partial_delivery" && <Note tone="info" data-testid="partial-delivery-note">{L("التسليم الجزئي يسجّل دفعة سُلّمت ويطلب من العميل تأكيدها. يبقى الطلب مفتوحاً والمراحل كما هي.","A partial delivery records one batch handed over and asks the client to confirm it. The order stays open and milestones are unchanged.")}</Note>}
    <Field label={L("نوع المستند", "Document type")} htmlFor="delivery-type" required><SimpleSelect id="delivery-type" value={type} onChange={v => setType(v as typeof type)} options={["service_receipt", "delivery_note", "partial_delivery"].map(v => ({ value: v, label: labels.deliveryType(v) }))} disabled={m.isPending} /></Field>
    <Field label={L("ملاحظات التسليم", "Delivery notes")} htmlFor="delivery-notes"><Textarea id="delivery-notes" maxLength={4000} value={notes} onChange={e => setNotes(e.target.value)} disabled={m.isPending} /></Field>
    <Note tone="info">{L("أرفق صور الإنجاز مع المراحل؛ مستند التسليم لا يحمل مرفقات.","Attach photos of the work to the milestones; the delivery document carries no files.")}</Note>
  </ActionDialog>;
}

function DeliveryDecisionDialog({ receipt, onClose }: { receipt: Delivery; onClose: () => void }) {
  const { t, L } = useI18n();
  const utils = trpc.useUtils();
  // no decision is preselected: accepting ends the project, so it must be a choice (RC-2)
  const [accept, setAccept] = useState<boolean | null>(null);
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");
  const m = trpc.project.decideDelivery.useMutation({ onSuccess: () => { toast.success(L("تم حفظ قرار التسليم","Delivery decision saved")); void utils.project.invalidate(); void utils.pending.invalidate(); onClose(); }, onError: e => { setError(errMsg(e, t)); toast.error(errMsg(e, t)); } });
  return <ActionDialog title={L("قبول أو رفض التسليم", "Accept or reject delivery")} description={receipt.receiptNo} pending={m.isPending} onClose={onClose} submitLabel={accept === null ? undefined : accept ? (receipt.type === "partial_delivery" ? L("تأكيد الاستلام", "Confirm receipt") : L("قبول التسليم", "Accept delivery")) : L("رفض التسليم", "Reject delivery")} onSubmit={() => { setError(""); if (accept === null) return setError(L("اختر قرارك أولاً: القبول أو الرفض.","Choose first: accept or reject.")); if (!accept && reason.trim().length < 3) return setError(L("اكتب سبباً من 3 أحرف على الأقل للرفض.","Enter a reason of at least 3 characters to reject.")); m.mutate({ receiptId: receipt.id, accept, reason: accept ? undefined : reason.trim() }); }}>
    <Field label={L("القرار", "Decision")} htmlFor="delivery-decision" required><SimpleSelect id="delivery-decision" placeholder={L("اختر القرار", "Choose a decision")} value={accept === null ? "" : accept ? "accept" : "reject"} onChange={v => { setAccept(v === "accept"); setError(""); }} options={[{ value: "accept", label: receipt.type === "partial_delivery" ? L("تأكيد استلام هذه الدفعة", "Confirm this batch was received") : L("قبول التسليم وإكمال المشروع", "Accept delivery and complete project") }, { value: "reject", label: L("رفض التسليم مع بيان السبب", "Reject delivery with a reason") }]} /></Field>
    {accept === false && <Field label={L("سبب الرفض", "Rejection reason")} htmlFor="delivery-reason" required><Textarea id="delivery-reason" value={reason} maxLength={400} onChange={e => setReason(e.target.value)} disabled={m.isPending} /></Field>}
    {error && <p className="text-sm text-destructive" role="alert">{error}</p>}
    {accept && (receipt.type === "partial_delivery" ? <Note tone="info">{L("تأكيد التسليم الجزئي يثبت استلام هذه الدفعة فقط؛ يبقى الطلب مفتوحاً حتى التسليم النهائي.","Confirming a partial delivery records this batch only; the order stays open until the final delivery.")}</Note> : <Note tone="warn">{L("قبول التسليم ينهي المشروع ويحدّث حالته.","Acceptance completes the project and updates its status on the platform.")}</Note>)}
  </ActionDialog>;
}

function ChangeDialog({ projectId, change, currency, onClose }: { projectId: string; change?: Change; currency: string; onClose: () => void }) {
  const { t, L } = useI18n();
  const utils = trpc.useUtils();
  const [description, setDescription] = useState("");
  const [price, setPrice] = useState("0");
  const [days, setDays] = useState("0");
  const [comment, setComment] = useState("");
  const [approve, setApprove] = useState<boolean | null>(null);
  const [error, setError] = useState("");
  const propose = trpc.project.proposeChange.useMutation({ onSuccess: () => { toast.success(L("أُرسل أمر التغيير للطرف الآخر","Change order sent to the other party")); void utils.project.invalidate(); onClose(); }, onError: e => { setError(errMsg(e, t)); toast.error(errMsg(e, t)); } });
  const decide = trpc.project.decideChange.useMutation({ onSuccess: (r) => { toast.success(r.pendingApproval ? L("أُرسل أمر التغيير لموافقة شركتك حسب سياسة الموافقات. تُسجَّل موافقة الشركة تلقائياً بعد آخر موافقة.", "Sent for your company's approval under its policy. The company's agreement is recorded automatically after the last approval.") : L("تم حفظ قرار أمر التغيير","Change order decision saved"), r.pendingApproval ? { duration: 8000 } : undefined); void utils.project.invalidate(); void utils.pending.invalidate(); onClose(); }, onError: e => { setError(errMsg(e, t)); toast.error(errMsg(e, t)); } });
  const pending = propose.isPending || decide.isPending;
  if (change) return <ActionDialog title={`${L("أمر تغيير", "Change order")} #${change.changeNo}`} description={change.description} pending={pending} onClose={onClose} submitLabel={t("a.save")} onSubmit={() => { if (approve === null) return setError(L("اختر قرارك أولاً: القبول أو الرفض.","Choose first: accept or reject.")); if (!approve && comment.trim().length < 1) return setError(L("أكّد قرارك أو أضف تعليقاً.","Confirm your decision or add a comment.")); decide.mutate({ changeOrderId: change.id, approve, comment: comment.trim() || undefined }); }}><KV items={[{ k: L("تغيير القيمة (شامل الضريبة)", "Price change (incl. VAT)"), v: <Money value={change.priceDelta} currency={currency} /> }, { k: L("تغيير المدة", "Time change"), v: <Num>{change.timeDeltaDays}</Num> }]} /><Note tone="info">{L("القيمة المالية تُحفظ في بيانات المشروع. تُعرض هنا بعملة العقد المرتبطة بالمشروع.","The platform stores this price change in the project. It is shown here in the currency of the linked contract.")}</Note><Field label={L("تعليق القرار", "Decision comment")} htmlFor="change-comment"><Textarea id="change-comment" maxLength={1000} value={comment} onChange={e => setComment(e.target.value)} /></Field><Note tone="warn">{L("تعليقات قرار أمر التغيير لا تُحفظ حالياً في سجل القرار.","Change-order decision comments are not currently stored in the decision record.")}</Note><div className="flex gap-2"><Button type="button" variant={approve === true ? "default" : "outline"} aria-pressed={approve === true} disabled={pending} onClick={() => { setApprove(true); setError(""); }}>{t("a.approve")}</Button><Button type="button" variant={approve === false ? "default" : "outline"} aria-pressed={approve === false} disabled={pending} onClick={() => { setApprove(false); setError(""); }}>{t("a.reject")}</Button><span className="self-center text-xs text-muted-foreground">{approve === null ? L("اختر قرارك", "Choose your decision") : approve ? L("سترسل الموافقة", "Approval will be sent") : L("سترسل الرفض", "Rejection will be sent")}</span></div>{error && <p role="alert" className="text-sm text-destructive">{error}</p>}</ActionDialog>;
  return <ActionDialog title={L("اقتراح أمر تغيير","Propose change order")} description={L("يتطلب تغيير النطاق موافقة الطرفين.","A scope change requires both parties to agree.")} pending={pending} onClose={onClose} onSubmit={() => {
    if (description.trim().length < 5) return setError(L("اكتب وصفاً من 5 أحرف على الأقل.","Enter a description of at least 5 characters."));
    if (!/^\d+(\.\d+)?$/.test(price) || !/^-?\d+$/.test(days)) return setError(L("أدخل تغيير قيمة موجباً وتغيير مدة صحيحاً.","Enter a non-negative price change and a whole-number time change."));
    const n = Number(days); if (n < -365 || n > 365) return setError(L("يجب أن تكون المدة بين سالب 365 و365 يوماً.","The time change must be between −365 and +365 days."));
    propose.mutate({ projectId, description: description.trim(), priceDelta: price, timeDeltaDays: n });
  }}><Field label={L("وصف التغيير المطلوب", "Description of the requested change")} required htmlFor="change-description"><Textarea id="change-description" maxLength={4000} value={description} onChange={e => setDescription(e.target.value)} disabled={pending} /></Field><div className="grid gap-3 sm:grid-cols-2"><Field label={L("تغيير القيمة شامل الضريبة (موجب)","Price change incl. VAT (non-negative)")} hint={L("تُقسم الفاتورة هذا المبلغ إلى صافٍ وضريبة بنسبة العقد نفسها.","The invoice splits this amount into net and VAT at the contract's own rate.")} required htmlFor="change-price"><Input id="change-price" dir="ltr" inputMode="decimal" value={price} onChange={e => setPrice(e.target.value)} disabled={pending} /></Field><Field label={L("تغيير المدة بالأيام", "Time change in days")} required htmlFor="change-days"><Input id="change-days" dir="ltr" type="number" min={-365} max={365} step={1} value={days} onChange={e => setDays(e.target.value)} disabled={pending} /></Field></div><Note tone="info">{L("عند إرسال العميل للمبلغ تحوّله المنصة إلى تخفيض، ويحوّل إرسال المزود إلى زيادة. ليست هذه قيمة نهائية قبل الموافقة.","When the client submits an amount, the platform records a decrease; a provider submission records an increase. Neither is final until approved.")}</Note>{error && <p role="alert" className="text-sm text-destructive">{error}</p>}</ActionDialog>;
}

function InvoiceCreateDialog({ projectId, disabledReason, amount, currency, onClose, onCreated }: { projectId: string; disabledReason?: string; amount?: string | null; currency: string; onClose: () => void; onCreated: (id: string) => void }) {
  const { t, L } = useI18n();
  const utils = trpc.useUtils();
  const [type, setType] = useState<"invoice" | "payment_claim">("invoice");
  const [notes, setNotes] = useState("");
  const [days, setDays] = useState("14");
  const [error, setError] = useState("");
  const m = trpc.billing.createInvoice.useMutation({ onSuccess: r => { toast.success(L("أُصدرت الفاتورة","Invoice issued")); void utils.billing.invalidate(); void utils.project.invalidate(); onClose(); onCreated(r.id); }, onError: e => { setError(errMsg(e, t)); toast.error(errMsg(e, t)); } });
  return <ActionDialog title={L("إصدار فاتورة أو مطالبة دفع", "Issue an invoice or payment claim")} pending={m.isPending} onClose={onClose} onSubmit={() => { const n = Number(days); if (!Number.isInteger(n) || n < 0 || n > 365) return setError(L("أدخل مهلة من 0 إلى 365 يوماً.", "Enter a due period between 0 and 365 days.")); m.mutate({ projectId, type, notes: notes.trim() || undefined, dueInDays: n }); }}>{disabledReason && <Note tone="warn">{disabledReason}</Note>}{amount != null && Number(amount) > 0 && <KV items={[{ k: L("مبلغ الفاتورة (شامل الضريبة)", "Invoice amount (incl. tax)"), v: <Money value={amount} currency={currency} /> }]} />}<Field label={L("نوع المستند", "Document type")} htmlFor="invoice-type"><SimpleSelect id="invoice-type" value={type} onChange={v => setType(v as typeof type)} options={[{ value: "invoice", label: L("فاتورة", "Invoice") }, { value: "payment_claim", label: L("مطالبة دفع", "Payment claim") }]} disabled={m.isPending} /></Field><Field label={L("مهلة السداد بالأيام", "Due in days")} required htmlFor="invoice-days"><Input id="invoice-days" type="number" dir="ltr" min={0} max={365} step={1} value={days} onChange={e => setDays(e.target.value)} disabled={m.isPending} /></Field><Field label={L("ملاحظات الفاتورة", "Invoice notes")} htmlFor="invoice-notes"><Textarea id="invoice-notes" maxLength={2000} value={notes} onChange={e => setNotes(e.target.value)} disabled={m.isPending} /></Field><Note tone="warn">{t("m.taxNote")} {t("m.noTaxInvoice")}</Note>{error && <p role="alert" className="text-sm text-destructive">{error}</p>}</ActionDialog>;
}

type PayStage = NonNullable<Outputs["project"]["get"]["paymentStages"]>[number];
/** The contract's agreed payment schedule: each stage, when it falls due, its claim and payment. The provider claims a due stage on its own invoice. */
function PaymentStagesPanel({ projectId, stages, side, currency, milestones, onCreated }: { onCreated: (id: string) => void; projectId: string; stages: PayStage[]; side: "buyer" | "provider"; currency: string; milestones: Array<{ id: string; title: string }> }) {
  const { t, L, locale } = useI18n();
  const base = useScopeBase();
  const utils = trpc.useUtils();
  const claim = trpc.billing.createInvoice.useMutation({
    onSuccess: (r) => { toast.success(L("صدرت مطالبة الدفعة", "Payment stage claim issued")); void utils.billing.invalidate(); void utils.project.invalidate(); onCreated(r.id); },
    onError: (e) => toast.error(errMsg(e, t)),
  });
  const stateTag = (s: PayStage["state"]) => s === "paid" ? <Tag tone="green">{L("مدفوعة", "Paid")}</Tag> : s === "claimed" ? <Tag tone="teal">{L("صدرت مطالبتها", "Claimed")}</Tag> : s === "due" ? <Tag tone="amber">{L("مستحقة", "Due")}</Tag> : <Tag>{L("بانتظار موعدها", "Waiting")}</Tag>;
  const when = (s: PayStage) => {
    const tl = TRIGGER_LABEL[s.trigger as PaymentTrigger];
    const w = L(tl.ar, tl.en);
    if (s.trigger === "milestone") { const m = milestones.find((x) => x.id === s.milestoneId); return m ? `${w}: ${m.title}` : w; }
    if (s.trigger === "date" && s.dueDate) return `${L("في", "on")} ${fmtDate(s.dueDate, locale)}`;
    return w;
  };
  const total = stages.reduce((a, s) => a + Number(s.amount), 0);
  const paid = stages.filter((s) => s.state === "paid").reduce((a, s) => a + Number(s.amount), 0);
  return <Section title={L("خطة الدفعات المتفق عليها", "Agreed payment schedule")} description={side === "provider" ? L("أصدر مطالبة مستقلة لكل دفعة عند استحقاقها. الدفعة الأخيرة تشمل أي أوامر تغيير معتمدة.", "Issue a separate claim for each stage when it falls due. The last stage also carries any approved change orders.") : L("تصلك مطالبة مستقلة لكل دفعة عند استحقاقها حسب العقد، ويمكنك سدادها على أكثر من دفعة.", "You receive a separate claim for each stage when it falls due under the contract; you can pay each in parts.")}>
    <div className="mb-3 flex flex-wrap gap-2 text-sm"><Tag>{L("إجمالي الخطة", "Schedule total")} <Money value={total.toFixed(2)} currency={currency} /></Tag><Tag tone="green">{L("المدفوع", "Paid")} <Money value={paid.toFixed(2)} currency={currency} /></Tag></div>
    <ol className="space-y-2" data-testid="payment-stages">{stages.map((s) => <li key={s.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border border-border p-3" data-testid="payment-stage" data-state={s.state}>
      <div className="min-w-0 flex-1 basis-48"><p className="font-medium"><Num>{s.seq}</Num>. {s.label} <span className="num text-muted-foreground">({Number(s.pct).toFixed(2)}%)</span></p><p className="text-xs text-muted-foreground">{when(s)}{s.dueAt ? <> · {L("استحقت في", "Due since")} <span className="num">{fmtDate(s.dueAt, locale)}</span></> : null}</p></div>
      <Money value={s.amount} currency={currency} className="font-semibold" />
      {stateTag(s.state)}
      {s.invoice && <Button asChild size="sm" variant="ghost"><Link href={`${base}/invoices/${s.invoice.id}`}><span dir="ltr">{s.invoice.invoiceNo}</span></Link></Button>}
      {side === "provider" && s.state === "due" && <Button size="sm" disabled={claim.isPending} data-testid="claim-stage" onClick={() => claim.mutate({ projectId, paymentStageId: s.id, type: "payment_claim" })}>{claim.isPending && <Spinner />}{L("إصدار مطالبة هذه الدفعة", "Claim this payment")}</Button>}
    </li>)}</ol>
  </Section>;
}

function DisputeCreateDialog({ projectId, onClose, onCreated }: { projectId: string; onClose: () => void; onCreated: (id: string) => void }) {
  const { t, L } = useI18n();
  const utils = trpc.useUtils();
  const [reason, setReason] = useState("non_delivery");
  const [description, setDescription] = useState("");
  const [error, setError] = useState("");
  const m = trpc.dispute.open.useMutation({ onSuccess: r => { toast.success(L("فُتح النزاع للمراجعة","Dispute opened for review")); void utils.dispute.invalidate(); void utils.project.invalidate(); onClose(); onCreated(r.id); }, onError: e => { setError(errMsg(e, t)); toast.error(errMsg(e, t)); } });
  return <ActionDialog title={t("d.open")} pending={m.isPending} onClose={onClose} onSubmit={() => { if (description.trim().length < 10) return setError(L("اكتب وصفاً من 10 أحرف على الأقل.","Enter a description of at least 10 characters.")); m.mutate({ projectId, reason: reason as "non_delivery" | "quality" | "scope_dispute" | "late" | "payment" | "other", description: description.trim() }); }}><Field label={t("d.reason")} htmlFor="dispute-reason"><SimpleSelect id="dispute-reason" value={reason} onChange={setReason} options={[{ value: "non_delivery", label: L("عدم التسليم", "Non-delivery") }, { value: "quality", label: L("جودة العمل", "Quality") }, { value: "scope_dispute", label: L("خلاف على النطاق", "Scope dispute") }, { value: "late", label: L("تأخر التنفيذ", "Late execution") }, { value: "payment", label: L("دفع", "Payment") }, { value: "other", label: L("سبب آخر", "Other") }]} /></Field><Field label={t("d.description")} required htmlFor="dispute-description"><Textarea id="dispute-description" maxLength={4000} value={description} onChange={e => setDescription(e.target.value)} disabled={m.isPending} /></Field><Note tone="warn">{L("فتح نزاع يوقف المشروع للمراجعة لدى فريق لبيبد. لا تشارك بيانات دفع أو تفاصيل خاصة في الوصف.","Opening a dispute puts the project under LabiBid staff review. Do not share payment credentials or private contact details.")}</Note>{error && <p role="alert" className="text-sm text-destructive">{error}</p>}</ActionDialog>;
}

/** N1: the buyer rates the service; the provider rates the buyer's conduct, with its own criteria (never one index) */
function ReviewDialog({ projectId, reply, aboutBuyer, onClose }: { projectId: string; reply?: Review; aboutBuyer?: boolean; onClose: () => void }) {
  const { t, L } = useI18n();
  const utils = trpc.useUtils();
  const [rating, setRating] = useState(0); // chosen by the person, never preselected (RC-5)
  const [quality, setQuality] = useState("");
  const [commitment, setCommitment] = useState("");
  const [price, setPrice] = useState("");
  const [communication, setCommunication] = useState("");
  const [comment, setComment] = useState("");
  const [replyText, setReplyText] = useState("");
  const [error, setError] = useState("");
  const create = trpc.review.create.useMutation({ onSuccess: () => { toast.success(L("تم نشر تقييمك","Your review was published")); void utils.project.invalidate(); void utils.pending.invalidate(); onClose(); }, onError: e => { setError(errMsg(e, t)); toast.error(errMsg(e, t)); } });
  const replyM = trpc.review.reply.useMutation({ onSuccess: () => { toast.success(L("أُرسل الرد","Reply sent")); void utils.project.invalidate(); onClose(); }, onError: e => { setError(errMsg(e, t)); toast.error(errMsg(e, t)); } });
  const pending = create.isPending || replyM.isPending;
  if (reply) return <ActionDialog title={t("r.reply")} description={reply.comment ?? undefined} pending={pending} onClose={onClose} onSubmit={() => { if (replyText.trim().length < 2) return setError(L("اكتب رداً من حرفين على الأقل.","Enter a reply of at least 2 characters.")); replyM.mutate({ reviewId: reply.id, text: replyText.trim() }); }}><Field label={t("r.reply")} required htmlFor="review-reply"><Textarea id="review-reply" maxLength={2000} value={replyText} onChange={e => setReplyText(e.target.value)} /></Field>{error && <p role="alert" className="text-sm text-destructive">{error}</p>}</ActionDialog>;
  const metrics = aboutBuyer
    ? [{ key: "quality", label: L("وضوح المتطلبات", "Clear requirements"), value: quality, set: setQuality }, { key: "commitment", label: L("الالتزام بالدفع والاستلام في موعدهما", "Paying and accepting on time"), value: commitment, set: setCommitment }, { key: "communication", label: L("التواصل والتعاون", "Communication and cooperation"), value: communication, set: setCommunication }]
    : [{ key: "quality", label: L("جودة العمل", "Quality"), value: quality, set: setQuality }, { key: "commitment", label: L("الالتزام", "Commitment"), value: commitment, set: setCommitment }, { key: "price", label: L("القيمة مقابل السعر", "Value for price"), value: price, set: setPrice }, { key: "communication", label: L("التواصل", "Communication"), value: communication, set: setCommunication }];
  return <ActionDialog title={aboutBuyer ? L("قيّم تعامل المشتري","Rate the buyer") : L("اترك تقييمك","Leave a review")} description={aboutBuyer ? L("تقييم سلوك المشتري في هذه المعاملة، منفصل عن تقييمات جودة الخدمة.","How the buyer dealt with this transaction; kept apart from service-quality ratings.") : undefined} pending={pending} onClose={onClose} onSubmit={() => { if (!rating) return setError(L("اختر التقييم العام من 1 إلى 5.","Choose an overall rating from 1 to 5.")); create.mutate({ projectId, rating, quality: quality ? Number(quality) : undefined, commitment: commitment ? Number(commitment) : undefined, price: !aboutBuyer && price ? Number(price) : undefined, communication: communication ? Number(communication) : undefined, comment: comment.trim() || undefined }); }}><Field label={L("التقييم العام", "Overall rating")} required><div className="flex flex-wrap gap-1" role="group" aria-label={t("r.rating")}>{[1, 2, 3, 4, 5].map(n => <Button key={n} type="button" variant={n === rating ? "default" : "outline"} className="size-10" aria-label={L(`${n} من 5`, `${n} out of 5`)} aria-pressed={rating === n} onClick={() => { setRating(n); setError(""); }}><Num>{n}</Num></Button>)}</div></Field><div className="grid gap-3 sm:grid-cols-2">{metrics.map(mt => <Field key={mt.key} label={mt.label} htmlFor={`rating-${mt.key}`}><SimpleSelect id={`rating-${mt.key}`} value={mt.value} onChange={mt.set} options={[{ value: "", label: t("a.optional") }, ...[1, 2, 3, 4, 5].map(n => ({ value: String(n), label: `${n} / 5` }))]} /></Field>)}</div><Field label={L("تعليق (اختياري)","Comment (optional)")} htmlFor="review-comment"><Textarea id="review-comment" maxLength={2000} value={comment} onChange={e => setComment(e.target.value)} disabled={pending} /></Field><Note tone="privacy">{L("تُحذف وسائل التواصل من التعليق قبل النشر. لا يمكن نشر تقييمين لنفس المشروع.","Contact details are removed before publication. Each party can review a project only once.")}</Note>{error && <p role="alert" className="text-sm text-destructive">{error}</p>}</ActionDialog>;
}

export function ProjectDetail({ id, scope }: { id: string; scope: Scope }) {
  const { t, L, locale } = useI18n();
  const statusText = useStatusText();
  const base = useScopeBase(scope);
  const me = useMe();
  const labels = useProjectLabels();
  const q = trpc.project.get.useQuery({ id });
  useCanonicalArea(q.data);
  const qError = q.data ? (q.error as Error | null) : null;
  const d = q.data;
  const side = d?.side;
  const utils = trpc.useUtils();
  const [tab, setTab] = useState<HubSection>(() => hubSection(new URLSearchParams(window.location.search).get("tab")) ?? "overview");
  // the invoice, dispute or conversation open inside its section: undefined until one is chosen, "" when closed
  const [doc, setDoc] = useState<string | undefined>(() => new URLSearchParams(window.location.search).get("doc") ?? undefined);
  // a link that opens a tab (e.g. from "waiting for you") scrolls to the tabs once the project is loaded
  const loaded = Boolean(q.data);
  useEffect(() => { if (loaded && new URLSearchParams(window.location.search).get("tab")) document.getElementById("project-tabs")?.scrollIntoView({ block: "start" }); }, [loaded]);
  const [milestoneAction, setMilestoneAction] = useState<{ m: Milestone; action: "complete" | "decide" } | null>(null);
  const [deliverySubmit, setDeliverySubmit] = useState(false);
  const [deliveryDecision, setDeliveryDecision] = useState<Delivery | null>(null);
  const [changeForm, setChangeForm] = useState<{ change?: Change } | null>(null);
  const [invoiceForm, setInvoiceForm] = useState(false);
  const [disputeForm, setDisputeForm] = useState(false);
  const [reviewForm, setReviewForm] = useState<{ reply?: Review } | null>(null);
  const openConv = trpc.messaging.open.useMutation({ onSuccess: async r => { await utils.project.get.invalidate({ id }); openSection("messages", r.id); }, onError: e => toast.error(errMsg(e, t)) });
  const start = trpc.project.start.useMutation({ onSuccess: () => { toast.success(L("بدأ المشروع","Project started")); void utils.project.invalidate(); void utils.pending.invalidate(); }, onError: e => toast.error(errMsg(e, t)) });
  const projectPending = useProjectPending(id);
  const hubExtras = useHubExtras(id, { maintenance: base !== "/supplier", materials: scope === "provider" });
  const hubDocs = useHubDocuments(id);
  // a smart button or a next action opens its part of the page and keeps the transaction in view
  // the open section is kept in the address (browser back returns to it) and remembered for the way back from a document
  useEffect(() => {
    if (!loaded) return;
    rememberHubTab(id, tab);
    const u = new URL(window.location.href);
    const before = u.search;
    u.searchParams.set("tab", tab);
    if (doc) u.searchParams.set("doc", doc); else u.searchParams.delete("doc");
    if (u.search !== before) window.history.replaceState(window.history.state, "", u.toString());
  }, [id, tab, doc, loaded]);
  // a notification or a "waiting for you" link to another part of this same page opens that part
  const search = useSearch();
  useEffect(() => { const p = new URLSearchParams(search); const next = hubSection(p.get("tab")); if (next) { setTab(next); const x = p.get("doc"); if (x) setDoc(x); } }, [search]);
  const openSection = (next: HubSection, record?: string) => {
    setTab(next); setDoc(record);
    // the list and its content share the screen: the page moves only when the content's top is out of sight
    requestAnimationFrame(() => { const el = document.getElementById("project-tabs"); const top = el?.getBoundingClientRect().top ?? 0; if (top < 0 || top > window.innerHeight * 0.6) el?.scrollIntoView({ behavior: "smooth", block: "start" }); });
  };
  if (q.isLoading) return <PageSkeleton />;
  if (q.error) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  if (!d || !side) return <EmptyState title={t("e.notFoundTitle")} hint={t("e.notFound")} />;
  const active = ["in_progress", "awaiting_acceptance"].includes(d.status) || (d.status === "scheduled" && side === "provider");
  // R2: the server's list of actions open to me (state, side and company role), the same checks billing.createInvoice makes
  const canInvoice = (d.actions ?? []).some((x) => x.key === "invoice.create");
  const invoiceDisabled = side !== "provider" ? L("يُصدر المزود الفاتورة.","Only the provider issues an invoice.") : canInvoice ? undefined : ["in_progress", "awaiting_acceptance", "completed"].includes(d.status) && ["active", "signed_buyer", "signed_provider", "completed", "disputed"].includes(d.contract.status) && d.billableNow != null && Number(d.billableNow) <= 0 ? L("لا يوجد مبلغ قابل للفوترة الآن: تُفوتر الأعمال المقبولة فقط (مرحلة مقبولة أو تسليم مقبول) أو دفعة متفق عليها حان موعدها.","Nothing is billable now: only accepted work (an accepted milestone or delivery) or an agreed payment stage that is due can be invoiced.") : ["in_progress", "awaiting_acceptance", "completed"].includes(d.status) && ["active", "signed_buyer", "signed_provider", "completed", "disputed"].includes(d.contract.status) ? L("دورك في الشركة لا يسمح بإصدار الفواتير.","Your company role cannot issue invoices.") : !["in_progress", "awaiting_acceptance", "completed"].includes(d.status) ? L("يتطلب العقد توقيعاً وبدء التنفيذ أو اكتماله.","The contract must be signed and work must be in progress or completed.") : L("يجب توقيع العقد قبل الفوترة.","The contract must be signed before invoicing.");
  const startDisabled = !d.canStart || d.status !== "scheduled" ? (side === "buyer" ? L("يبدأ المزود العمل بعد تفعيل العقد.","The provider starts work after the contract is active.") : L("يتطلب تفعيل العقد وحالة المشروع المجدول.","An active contract and a scheduled project are required.")) : undefined;
  // what the "Execution" note says follows the project's own status (it used to read "starts after the contract is active" for running and finished work too)
  const execNote: { tone: "info" | "success" | "warn"; text: string } =
    d.status === "completed" ? { tone: "success", text: L("اكتمل المشروع وقُبل التسليم.", "The project is complete and the delivery was accepted.") }
    : d.status === "awaiting_acceptance" ? { tone: "info", text: side === "buyer" ? L("سلّم المزود العمل وينتظر قرارك بقبول التسليم.", "The provider has delivered; your decision on the delivery is awaited.") : L("سلّمت العمل وتنتظر قرار العميل بقبول التسليم.", "You delivered; waiting for the client to accept the delivery.") }
    : d.status === "in_progress" ? { tone: "info", text: side === "buyer" ? L("العمل قيد التنفيذ. يبلّغ المزود عن اكتمال كل مرحلة لتراجعها.", "Work is in progress. The provider reports each milestone for you to review.") : L("العمل قيد التنفيذ. أبلغ عن اكتمال كل مرحلة ليراجعها العميل.", "Work is in progress. Report each milestone for the client to review.") }
    : d.status === "disputed" ? { tone: "warn", text: L("المشروع عليه نزاع مفتوح.", "There is an open dispute on this project.") }
    : d.status === "cancelled" ? { tone: "warn", text: L("أُلغي المشروع.", "The project was cancelled.") }
    : startDisabled ? { tone: "info", text: startDisabled }
    : { tone: "success", text: L("يمكن للمزود البدء في العمل والمطالبة بالدفعات وفق شروط العقد.", "The provider can start work and issue payment claims under the contract terms.") };
  // every date of this project the person may want in their own calendar: milestones still open, warranty visits, warranty end
  const projectUrl = `${window.location.origin}${base}/projects/${d.id}`;
  const projectEvents: CalEvent[] = [
    ...d.milestones.filter(m => m.dueDate && !["completed", "accepted"].includes(m.status)).map(m => ({ uid: `ms-${m.id}`, title: `${d.projectNo} · ${m.title}`, start: new Date(m.dueDate!), allDay: true, url: `${projectUrl}?tab=milestones` })),
    ...d.warrantyClaims.filter(c => c.visitAt && ["accepted", "open"].includes(c.status)).map(c => ({ uid: `wv-${c.id}`, title: `${L("زيارة ضمان", "Warranty visit")} · ${d.projectNo}`, start: new Date(c.visitAt!), url: `${projectUrl}?tab=warranty` })),
    ...(d.warranty.active && d.warranty.endsAt ? [{ uid: `we-${d.id}`, title: `${L("ينتهي الضمان", "Warranty ends")} · ${d.projectNo}`, start: new Date(d.warranty.endsAt), allDay: true, url: `${projectUrl}?tab=warranty` }] : []),
  ];
  const allMilestonesDone = d.milestones.length > 0 && d.milestones.every(m => m.status === "completed" || m.status === "accepted");
  const deliveryDisabled = side !== "provider" ? L("يقدّم المزود مستند التسليم.","The provider submits the delivery document.") : !["scheduled", "in_progress"].includes(d.status) ? L("التسليم متاح في حالة مجدول أو قيد التنفيذ فقط.","Delivery is available only while scheduled or in progress.") : undefined;
  // a partial delivery can be recorded at any time; the final receipt needs every milestone reported first (B7)
  const finalDeliveryBlocked = !allMilestonesDone ? L("أبلغ عن اكتمال جميع المراحل أولاً، أو سجّل تسليماً جزئياً.","Report all milestones complete first, or record a partial delivery.") : undefined;
  const changeDisabled = !["scheduled", "in_progress", "awaiting_acceptance"].includes(d.status) ? L("أوامر التغيير متاحة أثناء التنفيذ وقبل القبول فقط.","Change orders are available during work and before acceptance.") : undefined;
  // one review per side, from the server's own list of actions (a colleague on the side that already reviewed sees no button)
  const canReview = (d.actions ?? []).some((x) => x.key === "review.leave");
  const milestonesDone = d.milestones.filter(m => m.status === "accepted").length;
  const columns: Column<Change>[] = [
    { key: "no", header: "#", cell: r => <Num>{r.changeNo}</Num>, sortValue: r => r.changeNo },
    { key: "description", header: t("d.description"), cell: r => r.description, searchValue: r => r.description },
    { key: "price", header: L("تغيير القيمة (شامل الضريبة)", "Price change (incl. VAT)"), cell: r => <Money value={r.priceDelta} currency={d.contract.currency} /> },
    { key: "days", header: L("الأيام", "Days"), cell: r => <Num>{r.timeDeltaDays}</Num> },
    { key: "status", header: t("a.status"), cell: r => <Tag>{labels.change(r.status)}</Tag>, searchValue: r => labels.change(r.status) },
    { key: "actions", header: t("a.actions"), cell: r => r.requestedByUserId !== me.data?.user.id && ["pending", "buyer_approved", "provider_approved"].includes(r.status) ? <Button size="sm" variant="outline" onClick={e => { e.stopPropagation(); setChangeForm({ change: r }); }}>{L("مراجعة القرار", "Review decision")}</Button> : <span className="text-xs text-muted-foreground">{r.requestedByUserId === me.data?.user.id ? L("اقتراحك", "Your proposal") : labels.change(r.status)}</span> },
  ];
  const names = partyNames(d, locale);
  // a link to one of this project's own records opens it here; a new-tab press and every other link stay links
  const records = { projectId: d.id, requestId: d.request.id, contractId: d.contract.id, invoiceIds: d.invoices.map((x) => x.id), disputeIds: d.disputes.map((x) => x.id), conversationIds: d.conversationIds };
  const openHere = (e: MouseEvent) => {
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const link = (e.target as Element).closest?.("a");
    if (!link || link.target === "_blank" || link.hasAttribute("download") || link.origin !== window.location.origin) return;
    const target = hubTarget(link.pathname + link.search, base, records);
    if (!target) return;
    e.preventDefault(); e.stopPropagation();
    openSection(target.section, target.doc);
  };
  const invoiceType = (type: string) => type === "payment_claim" ? L("مطالبة دفع", "Payment claim") : type === "credit_note" ? L("إشعار دائن", "Credit note") : L("فاتورة", "Invoice");
  // the main buttons shown beside the next step: only those that apply (none means the box shows the transaction's status)
  const nextActs = [
    side === "provider" && d.status === "scheduled" && !projectPending.some((i) => i.kind === "start_work") ? <Button key="start" size="sm" disabled={start.isPending || !!startDisabled} title={startDisabled} onClick={() => start.mutate({ id })} data-testid="hub-start-work">{start.isPending && <Spinner />}<Check className="size-4" />{L("بدء العمل", "Start work")}</Button> : null,
    canInvoice && !d.paymentStages?.length ? <Button key="inv" size="sm" onClick={() => setInvoiceForm(true)}><Plus className="size-4" />{L("إصدار فاتورة", "Create invoice")}</Button> : null,
  ].filter(Boolean);
  return <div className="space-y-4 pb-16 lg:pb-14 lg:pe-10" onClickCapture={openHere}>
    <HubHero><TransactionHeader back={<div className="flex flex-wrap items-center justify-between gap-2"><BackLink href={`${base}/projects`} label={t("nav.projects")} /><RelatedRecords projectId={d.id} current="project" currentId={d.id} closingOnly /></div>} title={d.request.title} badge={<span className="inline-flex flex-wrap items-center gap-1.5"><StatusBadge kind="project" status={d.status} />{d.progressSplit.deliveryState === "rejected" && <Tag tone="urgent" data-testid="delivery-rejected">{L("التسليم مرفوض — بانتظار التصحيح", "Delivery rejected — awaiting correction")}</Tag>}</span>}
      refs={[{ label: L("المشروع", "Project"), value: d.projectNo }, { label: d.contract.type === "purchase_order" || d.contract.type === "lpo" ? L("أمر الشراء", "PO") : L("العقد", "Contract"), value: d.contract.contractNo }]}
      parties={[{ label: L("العميل", "Client"), value: names.client ?? L("العميل المعتمد للطلب", "Client on the awarded request"), icon: d.buyerOrg ? Building2 : UserRound }, { label: L("المزوّد", "Provider"), value: d.provider?.displayName ?? "—", icon: Building2 }]}
      dates={[{ label: L("الطلب", "Request"), value: d.request.requestNo }, ...(d.startDate ? [{ label: L("البدء", "Start"), value: fmtDate(d.startDate, locale) }] : []), ...(d.endDate ? [{ label: L("الانتهاء", "End"), value: fmtDate(d.endDate, locale) }] : [])]} />
    <FinanceStrip projectId={d.id} onOpen={() => openSection("overview")} /></HubHero>
    {qError && <QueryErrorRetry error={qError} retry={() => void q.refetch()} />}
    <TransactionNextAction projectId={d.id} base={base} items={projectPending} onTab={openSection} status={execNote} inPage={d.canStart && d.status === "scheduled" ? { start_work: { label: L("بدء العمل", "Start work"), run: () => start.mutate({ id }), busy: start.isPending } } : undefined} actions={nextActs.length ? <>{nextActs}</> : undefined} />
    {d.stage && <ProjectStageBar info={d.stage} side={side} actions={<>
      <AddToCalendar events={projectEvents} filename={d.projectNo} calName={d.projectNo} label={L("تقويم المشروع", "Project calendar")} testId="project-calendar" />
      {base === "/company" && <ShareLink path={`/company/projects/${d.id}`} text={`${d.projectNo} — ${d.request.title}`} label={L("شارك مع زميل", "Share with a colleague")} note={L("يفتح الرابط لأعضاء الشركة فقط.", "The link opens for members of the company only.")} testId="share-project" />}
    </>} />}
    {/* the sections, then the chosen one whole below them; nothing here sends the person to another page */}
    <div id="project-tabs" className="scroll-mt-16 space-y-3">
        <HubNav active={tab} onOpen={openSection} cards={smartCards({ d, items: projectPending, L, statusText, extras: hubExtras, hub: hubDocs.data ? { documents: hubDocs.data.documents.length, ...hubDocs.data.counts } : undefined, show: { maintenance: base !== "/supplier", materials: side === "provider" && scope === "provider" }, can: { change: !changeDisabled, delivery: side === "provider" && !deliveryDisabled, invoice: canInvoice, review: canReview, warrantyTab: d.status === "completed" || d.warrantyClaims.length > 0, paymentsTab: Boolean(d.paymentStages?.length) } })} />
      <EmbeddedContext.Provider value={true}>
        <div className="mt-3 min-w-0" data-testid="hub-section" data-section={tab}>
            {tab === "overview" && <div className="grid gap-4 xl:grid-cols-2 xl:items-start">
              <TransactionFinance projectId={d.id} progress={d.progressSplit} />
              <RecentActivity d={d} onTimeline={() => openSection("timeline")} />
              <div className="space-y-4 xl:col-span-2">{d.ownerInfo && <ProjectOwnerControl projectId={d.id} info={d.ownerInfo} />}<Section title={L("بيانات الاتفاق", "Agreement details")}><div className="space-y-4" data-testid="hub-agreement"><KV items={[{ k: L("رقم المشروع", "Project no."), v: <span dir="ltr">{d.projectNo}</span> }, { k: L("الطلب", "Request"), v: <Link className="text-teal" href={`${base}/requests/${d.request.id}`}><span dir="ltr">{d.request.requestNo}</span> · {d.request.title}</Link> }, { k: L("العميل", "Client"), v: <span className="inline-flex items-center gap-2"><PartyImage src={d.partyImages.buyer} name={names.client ?? undefined} className="size-7" />{names.client ?? L("العميل المعتمد للطلب", "Client on the awarded request")}</span> }, ...(d.buyerOrg && d.buyerUser?.name ? [{ k: L("ممثل العميل", "Client representative"), v: d.buyerUser.name }] : []), { k: L("مزود الخدمة", "Provider"), v: <span className="inline-flex items-center gap-2"><PartyImage src={d.partyImages.provider} name={d.provider?.displayName} className="size-7" />{d.provider?.displayName ?? L("مزود الخدمة", "Service provider")}</span> }, { k: L("تاريخ البدء", "Start date"), v: fmtDate(d.startDate, locale) }, { k: L("تاريخ الانتهاء", "End date"), v: fmtDate(d.endDate, locale) }]} />{side === "buyer" && base === "/company" && <ExcludeProviderControl d={d} />}<PrivacyNote>{L("أصبحت هوية الطرفين ظاهرة بعد الترسية لهذه الاتفاقية فقط. تُعرض الأسماء الضرورية للعقد ولا تُعرض بيانات الاتصال الخاصة هنا.","The parties were revealed after award for this agreement only. Necessary contracting names are shown; private contact details are not exposed here.")}</PrivacyNote></div></Section></div>
            </div>}
            {tab === "request" && <RequestPanel d={d} base={base} />}
            {tab === "offer" && <OfferPanel d={d} />}
            {tab === "contract" && <ContractDetail id={d.contract.id} scope={scope} />}
            {tab === "parts" && <Section title={L("أجزاء الطلب", "Parts of the request")}><Note tone="info" data-testid="hub-parts">{L("هذه المعاملة جزء من ترسية جزئية للطلب نفسه، ولكل جزء عقده وفواتيره ومدفوعاته المستقلة:", "This transaction is one part of a partial award of the same request; each part has its own contract, invoices and payments:")} <span className="inline-flex flex-wrap gap-2">{d.siblings.map((x) => x.current ? <Num key={x.id}>{x.projectNo}</Num> : <Link key={x.id} className="text-teal underline" href={`${base}/projects/${x.id}`}><Num>{x.projectNo}</Num></Link>)}</span></Note></Section>}
            {tab === "milestones" && <Section title={L("خطة التسليم", "Delivery plan")} description={L("يكمل المزود المراحل ثم يوافق العميل عليها. قيمة كل مرحلة قبل الضريبة ورسوم النقل والتركيب.","The provider completes each milestone and the client accepts it. Milestone values are before tax and transport or installation fees.")}><ol className="space-y-3">{d.milestones.map((m, i) => <li key={m.id} className="rounded-lg border border-border p-4"><div className="flex flex-wrap items-start justify-between gap-3"><div className="min-w-0"><p className="text-xs text-muted-foreground"><Num>{i + 1}</Num> / <Num>{d.milestones.length}</Num></p><h3 className="mt-1 font-semibold">{m.title}</h3><p className="mt-1 text-sm text-muted-foreground">{L("الاستحقاق: ","Due: ")}{fmtDate(m.dueDate, locale)}</p>{m.dueDate && !["completed", "accepted"].includes(m.status) && <div className="mt-1"><AddToCalendar variant="ghost" events={[{ uid: `ms-${m.id}`, title: `${d.projectNo} · ${m.title}`, start: new Date(m.dueDate), allDay: true, url: `${window.location.origin}${base}/projects/${d.id}?tab=milestones` }]} filename={`${d.projectNo}-${i + 1}`} testId="milestone-calendar" /></div>}</div><div className="flex flex-wrap items-center gap-2"><Money value={m.amount} currency={d.contract.currency} /><Tag tone={m.status === "accepted" ? "green" : m.status === "completed" ? "blue" : "neutral"}>{labels.milestone(m.status)}</Tag></div></div>{m.status === "in_progress" && m.completedAt && <Note tone="warn" className="mt-3" title={side === "provider" ? L("أعادها العميل لاستكمال العمل", "Sent back by the client for more work") : L("أعدتها للمزوّد لاستكمال العمل", "You sent this back for more work")}>{m.notes}</Note>}{m.notes && !(m.status === "in_progress" && m.completedAt) && <p className="mt-3 whitespace-pre-wrap text-sm">{m.notes}</p>}<ProofFiles files={m.files} /><div className="mt-3 flex flex-wrap items-center gap-2">{side === "provider" && ["pending", "in_progress"].includes(m.status) && <Button size="sm" variant="outline" disabled={d.status !== "in_progress"} title={d.status === "scheduled" ? L("ابدأ المشروع أولاً.","Start the project first.") : undefined} onClick={() => setMilestoneAction({ m, action: "complete" })}>{L("إبلاغ عن الاكتمال", "Report complete")}</Button>}{side === "buyer" && m.status === "completed" && <Button size="sm" variant="outline" onClick={() => setMilestoneAction({ m, action: "decide" })}>{L("مراجعة المرحلة", "Review milestone")}</Button>}{(side === "provider" && !["pending", "in_progress"].includes(m.status)) || (side === "buyer" && m.status !== "completed") ? <p className="text-xs text-muted-foreground">{side === "provider" ? L("لا يوجد إجراء متاح للمزود الآن.", "No provider action available now.") : L("قرار العميل يكون بعد إبلاغ المزود بالاكتمال.","The client can decide after the provider reports completion.")}</p> : null}</div></li>)}</ol>{!d.milestones.length && <EmptyState title={L("لم تُسجّل مراحل", "No milestones recorded")} />}</Section>}
            {tab === "deliveries" && <Section title={L("مستندات التسليم", "Delivery documents")} actions={side === "provider" ? <Button variant="outline" disabled={!!deliveryDisabled} title={deliveryDisabled} onClick={() => setDeliverySubmit(true)}>{L("تقديم مستند تسليم", "Submit delivery document")}</Button> : undefined}>{deliveryDisabled && side === "provider" && <p className="mb-3 text-xs text-muted-foreground">{deliveryDisabled}</p>}<Note tone="info">{L("صور الإنجاز وملفاته تُرفق مع كل مرحلة، لا مع مستند التسليم.","Photos and files of the work are attached to each milestone, not to the delivery document.")}</Note><div className="mt-4 space-y-3">{d.deliveryReceipts.map(rc => <div key={rc.id} className="rounded-lg border border-border p-4"><div className="flex flex-wrap items-center justify-between gap-2"><div><p className="font-semibold" dir="ltr">{rc.receiptNo}</p><p className="text-xs text-muted-foreground">{labels.deliveryType(rc.type)} · {fmtDateTime(rc.createdAt, locale)}</p></div><Tag tone={rc.status === "accepted" ? "green" : rc.status === "rejected" ? "red" : "blue"}>{labels.delivery(rc.status)}</Tag></div>{rc.notes && <p className="mt-3 whitespace-pre-wrap text-sm">{rc.notes}</p>}{rc.rejectionReason && <p className="mt-2 text-sm text-destructive">{rc.rejectionReason}</p>}<div className="mt-3 flex flex-wrap gap-2"><Button size="sm" variant="outline" onClick={() => void openPdf(pdfUrl("receipt", rc.id, locale))}><FileText className="size-4" />{L("إيصال التسليم PDF", "Delivery receipt PDF")}</Button>{side === "buyer" && rc.status === "submitted" && <Button size="sm" onClick={() => setDeliveryDecision(rc)}>{L("قبول / رفض", "Accept / reject")}</Button>}</div></div>)}{!d.deliveryReceipts.length && <EmptyState title={L("لا توجد مستندات تسليم بعد", "No delivery documents yet")} />}</div></Section>}
            {tab === "changes" && <Section title={L("أوامر التغيير", "Change orders")} actions={<Button variant="outline" disabled={!!changeDisabled} title={changeDisabled} onClick={() => setChangeForm({})}>{L("اقتراح تغيير", "Propose change")}</Button>} description={changeDisabled}><DataTable data={d.changeOrders} columns={columns} rowKey={r => r.id} exportName="project-change-orders" empty={L("لا توجد تغييرات على النطاق.","No scope changes yet.")} /></Section>}
            {tab === "returns" && (side === "buyer" ? <GoodsReturnsPanel projectId={d.id} /> : <SupplierReturnsView projectId={d.id} />)}
            {tab === "materials" && side === "provider" && scope === "provider" && <ProjectMaterialsPanel projectId={d.id} />}
            {tab === "warranty" && <WarrantyPanel d={d} side={side} onOpenDispute={() => setDisputeForm(true)} />}
            {tab === "maintenance" && base !== "/supplier" && <MaintenancePanel projectId={d.id} base={base} />}
            {tab === "invoices" && <Section title={L("الفواتير ومطالبات الدفع", "Invoices and payment claims")} actions={side === "provider" && <Button disabled={!canInvoice} title={canInvoice ? undefined : invoiceDisabled} onClick={() => d.paymentStages?.length ? openSection("stages") : setInvoiceForm(true)}><Plus className="size-4" />{d.paymentStages?.length ? L("مطالبات الدفعات", "Payment stage claims") : L("إصدار فاتورة", "Create invoice")}</Button>}>{d.invoices.length > 0 && <InlineRecords testId="hub-invoices" open={doc} onOpen={setDoc} rows={d.invoices.map((x) => ({ id: x.id, head: <><span className="font-semibold" dir="ltr">{x.invoiceNo}</span><span className="text-muted-foreground">{invoiceType(x.type)}</span><Money value={x.total} currency={x.currency} className="font-semibold" /><StatusBadge kind="invoice" status={x.status} /></> }))}>{(x) => <InvoiceDetail id={x} scope={scope} />}</InlineRecords>}{d.invoicesRestricted ? <EmptyState title={L("لا تتيح صلاحيتك عرض الفواتير", "Your role does not show invoices")} hint={L("يرى الفواتير ومطالبات الدفع المالك والمدير والمالية والمشتريات في الشركة.", "Owners, managers, finance and procurement see invoices and payment claims.")} /> : !d.invoices.length && <EmptyState title={t("a.noData")} hint={L("تظهر الفواتير ومطالبات الدفع الصادرة عن المزوّد هنا.","Invoices and payment claims issued by the provider appear here.")} />}</Section>}
            {tab === "stages" && (d.paymentStages?.length ? <PaymentStagesPanel projectId={d.id} stages={d.paymentStages} side={side} currency={d.contract.currency} milestones={d.milestones} onCreated={(x) => openSection("invoices", x)} /> : <Section title={L("خطة الدفعات", "Payment plan")}><EmptyState title={L("لا خطة دفعات في هذا العقد", "This contract has no payment plan")} hint={L("يُفوتر المزوّد العمل المقبول مباشرة، وتظهر فواتيره في «الفواتير والمطالبات».", "The provider invoices accepted work directly; see “Invoices & claims”.")} /></Section>)}
            {tab === "documents" && <DocumentsCenter projectId={d.id} base={base} />}
            {tab === "timeline" && <TransactionTimeline key="timeline" projectId={d.id} base={base} />}
            {tab === "approvals" && hubDocs.data?.counts.approvals != null && <TransactionTimeline key="approvals" projectId={d.id} base={base} only="approvals" />}
            {tab === "messages" && <div className="space-y-4">
              {d.conversationIds.length > 1 && <div className="flex flex-wrap gap-2">{d.conversationIds.map((cid, i) => <Button key={cid} size="sm" variant={cid === (doc || d.conversationIds[0]) ? "default" : "outline"} aria-pressed={cid === (doc || d.conversationIds[0])} onClick={() => setDoc(cid)}>{L("المحادثة", "Conversation")} <Num>{i + 1}</Num></Button>)}</div>}
              {doc || d.conversationIds[0] ? <MessageThread conversationId={doc || d.conversationIds[0]} />
                : <Section title={t("nav.messages")}><EmptyState title={L("لا محادثة لهذا المشروع بعد", "No conversation for this project yet")} action={<Button disabled={openConv.isPending} onClick={() => openConv.mutate({ projectId: d.id })}>{openConv.isPending ? <Spinner /> : <MessageSquare className="size-4" />}{L("ابدأ محادثة", "Start a conversation")}</Button>} /></Section>}
            </div>}
            {tab === "disputes" && <Section title={L("النزاعات", "Disputes")} actions={<Button variant="outline" onClick={() => setDisputeForm(true)}><Scale className="size-4" />{L("فتح نزاع", "Open dispute")}</Button>}>{d.disputes.length ? <InlineRecords testId="hub-disputes" open={doc} onOpen={setDoc} rows={d.disputes.map((x) => ({ id: x.id, head: <><span className="font-semibold" dir="ltr">{x.disputeNo}</span><span className="text-muted-foreground">{labels.reason(x.reason)}</span><StatusBadge kind="dispute" status={x.status} /></> }))}>{(x) => <DisputeDetail id={x} />}</InlineRecords> : <EmptyState title={L("لا نزاعات مسجلة", "No disputes recorded")} hint={L("يمكنك فتح نزاع لمراجعة فريق لبيبد؛ لا يتم دفع أو استرداد تلقائي.", "You can open a dispute for LabiBid review; no payment or refund is automatic.")} />}</Section>}
            {tab === "reviews" && <Section title={t("r.reviews")} actions={canReview && <Button onClick={() => setReviewForm({})}>{side === "provider" ? L("قيّم تعامل المشتري", "Rate the buyer") : L("اترك تقييماً", "Leave a review")}</Button>}>{d.status !== "completed" && <p className="mb-3 text-sm text-muted-foreground">{L("يتاح التقييم بعد قبول التسليم واكتمال المشروع.","Reviews are available after delivery acceptance and project completion.")}</p>}{d.reviews.map(r => <article key={r.id} className="border-b border-border py-4 last:border-0"><div className="flex flex-wrap items-center gap-2"><Tag tone="gold">{L("تقييم", "Rating")} <Num>{r.rating}/5</Num></Tag><Tag tone={r.targetType === "provider" ? "teal" : "neutral"}>{r.targetType === "provider" ? L("جودة الخدمة · من المشتري", "Service quality · by the buyer") : L("تعامل المشتري · من المزود", "Buyer conduct · by the provider")}</Tag><span className="text-xs text-muted-foreground">{fmtDate(r.createdAt, locale)}</span></div>{r.comment && <p className="mt-2 whitespace-pre-wrap text-sm">{r.comment}</p>}{r.replyText && <div className="ms-4 mt-3 border-s-2 border-teal ps-3"><p className="text-xs font-medium text-teal">{t("r.reply")}</p><p className="mt-1 whitespace-pre-wrap text-sm">{r.replyText}</p></div>}{!r.mine && r.targetType === side && !r.replyText && <Button size="sm" variant="outline" className="mt-3" onClick={() => setReviewForm({ reply: r })}>{t("r.reply")}</Button>}</article>)}{!d.reviews.length && <EmptyState title={t("r.noReviews")} />}</Section>}
        </div>
      </EmbeddedContext.Provider>
    </div>
    {milestoneAction && <MilestoneActionDialog projectId={id} milestone={milestoneAction.m} action={milestoneAction.action} onClose={() => setMilestoneAction(null)} />}
    {deliverySubmit && <DeliverySubmitDialog projectId={id} disabledReason={deliveryDisabled} finalBlocked={finalDeliveryBlocked} onClose={() => setDeliverySubmit(false)} />}
    {deliveryDecision && <DeliveryDecisionDialog receipt={deliveryDecision} onClose={() => setDeliveryDecision(null)} />}
    {changeForm && <ChangeDialog projectId={id} change={changeForm.change} currency={d.contract.currency} onClose={() => setChangeForm(null)} />}
    {invoiceForm && <InvoiceCreateDialog projectId={id} amount={d.billableNow} currency={d.contract.currency} disabledReason={canInvoice ? undefined : invoiceDisabled} onClose={() => setInvoiceForm(false)} onCreated={(x) => openSection("invoices", x)} />}
    {disputeForm && <DisputeCreateDialog projectId={id} onClose={() => setDisputeForm(false)} onCreated={(x) => openSection("disputes", x)} />}
    {reviewForm && <ReviewDialog projectId={id} reply={reviewForm.reply} aboutBuyer={side === "provider"} onClose={() => setReviewForm(null)} />}
  </div>;
}
