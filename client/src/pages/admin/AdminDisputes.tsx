import { useState } from "react";
import { Link, useLocation, useParams } from "wouter";
import { ArrowLeft, Gavel } from "lucide-react";
import { toast } from "sonner";
import { useI18n } from "@/i18n";
import { trpc } from "@/lib/trpc";
import { errMsg } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { DataTable, type Column } from "@/components/app/DataTable";
import { ErrorState, Field, KV, Note, Num, PageHeader, PageSkeleton, Section, SimpleSelect, StatusBadge } from "@/components/app/ui";
import { Age, CapGate, FileDownload, ReasonDialog, ServerPager, StaffMessageThread, compactTime, type AdminOutputs, type PagedRow } from "./_shared";

type DisputeRow = PagedRow<"dispute.list">;
type DisputeDetailData = AdminOutputs["dispute"]["get"];
type Outcome = "resolved_buyer" | "resolved_provider" | "resolved_split" | "cancelled";
const OUTCOMES: Outcome[] = ["resolved_buyer", "resolved_provider", "resolved_split", "cancelled"];
const STATUSES = ["open", "under_review", "awaiting_response", "escalated", "resolved_buyer", "resolved_provider", "resolved_split", "cancelled"];

function reasonLabel(reason: string, L: (ar: string, en: string) => string) {
  return L({ non_delivery: "عدم التسليم", quality: "الجودة", scope_dispute: "خلاف حول النطاق", late: "تأخر التنفيذ", payment: "الدفع", other: "أخرى" }[reason] ?? reason, { non_delivery: "Non-delivery", quality: "Quality", scope_dispute: "Scope disagreement", late: "Late delivery", payment: "Payment", other: "Other" }[reason] ?? reason);
}

function DisputesList() {
  const { t, L } = useI18n();
  const [, nav] = useLocation();
  const [status, setStatus] = useState("");
  const [page, setPage] = useState(1);
  const pageSize = 20;
  const query = trpc.dispute.list.useQuery({ mine: false, page, pageSize, status: status || undefined });
  const columns : Column<DisputeRow>[] = [
    { key: "number", header: L("رقم النزاع", "Dispute number"), cell: (r: DisputeRow) => <Num className="font-semibold text-teal">{r.disputeNo}</Num>, searchValue: (r: DisputeRow) => r.disputeNo, sortValue: (r: DisputeRow) => r.disputeNo },
    { key: "reason", header: L("سبب النزاع", "Dispute reason"), cell: (r: DisputeRow) => reasonLabel(r.reason, L), searchValue: (r: DisputeRow) => r.reason },
    { key: "status", header: t("a.status"), cell: (r: DisputeRow) => <StatusBadge kind="dispute" status={r.status} />, searchValue: (r: DisputeRow) => r.status },
    { key: "opened", header: L("فتح بواسطة", "Opened by"), cell: (r: DisputeRow) => <Party p={r.openedBy} id={r.openedByUserId} />, searchValue: (r: DisputeRow) => `${r.openedBy?.name ?? ""} ${r.openedBy?.accountNo ?? ""}`, sortValue: (r: DisputeRow) => r.openedBy?.name ?? "" },
    { key: "against", header: L("ضد", "Against"), cell: (r: DisputeRow) => <Party p={r.against} id={r.againstUserId} />, searchValue: (r: DisputeRow) => `${r.against?.name ?? ""} ${r.against?.accountNo ?? ""}` },
    { key: "request", header: L("الطلب / المشروع", "Request / project"), cell: (r: DisputeRow) => <div className="text-xs">{r.request ? <p><Num>{r.request.requestNo}</Num> · {r.request.title}</p> : null}{r.project ? <p className="text-muted-foreground">{L("المشروع","Project")} <Num>{r.project.projectNo}</Num></p> : null}{!r.request && !r.project ? "—" : null}</div>, csv: (r: DisputeRow) => `${r.request?.requestNo ?? ""} ${r.project?.projectNo ?? ""}`, searchValue: (r: DisputeRow) => `${r.request?.requestNo ?? ""} ${r.request?.title ?? ""} ${r.project?.projectNo ?? ""}` },
    { key: "created", header: L("تاريخ الفتح", "Opened date"), cell: (r: DisputeRow) => compactTime(r.createdAt), csv: (r: DisputeRow) => new Date(r.createdAt).toISOString(), sortValue: (r: DisputeRow) => new Date(r.createdAt).getTime() },
    { key: "age", header: L("العمر منذ الفتح", "Age since opening"), cell: (r: DisputeRow) => <Age value={r.createdAt} />, csv: (r: DisputeRow) => new Date(r.createdAt).toISOString() },
  ];
  return <div className="space-y-6">
    <PageHeader title={t("nav.disputes")} subtitle={L("سجل النزاعات بين الأطراف ومراجعة الأدلة والرسائل. لا تحتفظ المنصة بالأموال ولا تنفّذ استرداداً.","Review party disputes, evidence, and messages. The platform holds no funds and processes no refunds.")} badge={<Gavel className="size-5 text-teal" />} />
    <Note tone="warn"><p>{L("لبيبد لا تفصل النزاعات قضائياً. نتيجة الإدارة تسجل اتفاقاً أو قراراً إدارياً؛ تسوية المدفوعات والاستردادات تتم خارج المنصة.","LabiBid does not arbitrate disputes. An administrative outcome records a resolution; payments and refunds happen off-platform.")}</p></Note>
    <SimpleSelect value={status} onChange={(value) => { setStatus(value); setPage(1); }} options={[{ value: "", label: L("كل الحالات", "All statuses") }, ...STATUSES.map((value) => ({ value, label: t(`st.dispute.${value}`) }))]} ariaLabel={t("a.status")} className="sm:w-64" />
    <DataTable mobileCards data={query.data?.items} columns={columns} rowKey={(r) => r.id} isLoading={query.isLoading} error={query.error} onRetry={() => void query.refetch()} onRowClick={(r) => nav(`/admin/disputes/${r.id}`)} exportName="disputes-page" initialPageSize={pageSize} pageSizeOptions={[pageSize]} empty={L("لا توجد نزاعات مسجلة بهذه الحالة.","No disputes match this status.")} />
    {query.data && <ServerPager total={query.data.total} page={page} pageSize={pageSize} onPage={setPage} busy={query.isFetching} />}
    <p className="text-xs text-muted-foreground">{L("العمر منذ الفتح ليس مؤشر التزام بخدمة. التصدير للصفحة الحالية.","Age since opening is not a service-level metric. Export covers the current page.")}</p>
  </div>;
}

function Party({ p, id }: { p: { name: string | null; accountNo: string | null } | null; id: number | null }) {
  const { L } = useI18n();
  if (!p) return <span className="text-muted-foreground">{id ? `${L("المستخدم", "User")} ${id}` : "—"}</span>;
  return <div><p>{p.name ?? L("بلا اسم", "No name")}</p>{p.accountNo && <Num className="text-xs text-muted-foreground">{p.accountNo}</Num>}</div>;
}

function DisputeDetail({ id }: { id: string }) {
  const { t, L } = useI18n();
  const utils = trpc.useUtils();
  const query = trpc.dispute.get.useQuery({ id });
  const [resolveOpen, setResolveOpen] = useState(false);
  const [outcome, setOutcome] = useState<Outcome>("resolved_split");
  const [resolution, setResolution] = useState("");
  const mutation = trpc.dispute.resolve.useMutation({
    onSuccess: () => { toast.success(t("a.saved")); setResolveOpen(false); setResolution(""); void utils.dispute.get.invalidate({ id }); void utils.dispute.list.invalidate(); void utils.admin.dashboard.invalidate(); void utils.admin.audit.invalidate(); },
    onError: (error) => toast.error(errMsg(error, t)),
  });
  const detail: DisputeDetailData | undefined = query.data;
  const closed = Boolean(detail && ["cancelled", "resolved_buyer", "resolved_provider", "resolved_split"].includes(detail.status));
  const evidenceColumns : Column<DisputeDetailData["evidence"][number]>[] = [
    { key: "file", header: L("ملف الدليل", "Evidence file"), cell: (r: DisputeDetailData["evidence"][number]) => <FileDownload id={r.id} name={r.displayName} mime={r.mime} note={r.note} /> },
    { key: "uploader", header: L("رفع بواسطة", "Uploaded by"), cell: (r: DisputeDetailData["evidence"][number]) => <>{L("المستخدم", "User")} <Num>{r.uploadedByUserId}</Num></> },
    { key: "time", header: L("تاريخ الرفع", "Upload date"), cell: (r: DisputeDetailData["evidence"][number]) => compactTime(r.createdAt) },
  ];
  if (query.isLoading) return <PageSkeleton />;
  if (query.error) return <ErrorState error={query.error} onRetry={() => void query.refetch()} />;
  if (!detail) return <ErrorState title={L("لم يُعثر على النزاع","Dispute not found")} onRetry={() => void query.refetch()} />;
  return <div className="space-y-6">
    <PageHeader title={<Num>{detail.disputeNo}</Num>} subtitle={reasonLabel(detail.reason, L)} back={<Link href="/admin/disputes" className="inline-flex items-center gap-2 text-sm text-teal"><ArrowLeft className="size-4 rtl:rotate-180" />{t("nav.disputes")}</Link>} badge={<StatusBadge kind="dispute" status={detail.status} />} actions={<Button variant="outline" disabled={query.isFetching} onClick={() => void query.refetch()}>{t("a.retry")}</Button>} />
    <Note tone="warn"><p>{L("لبيبد لا تعمل محكّماً. تسجيل نتيجة النزاع لا يصدر فاتورة ضريبية ولا ينفّذ دفعاً أو استرداداً؛ يتفق الطرفان على التسوية المالية خارج المنصة.","LabiBid does not act as an arbitrator. Recording an outcome issues no tax invoice and executes no payment or refund; parties settle financial matters off-platform.")}</p></Note>
    <Section title={L("تفاصيل النزاع","Dispute details")}><KV items={[
      { k: L("الأطراف","Parties"), v: <div className="space-y-1"><p>{L("فتح بواسطة","Opened by")}: <Num>{detail.openedByUserId}</Num></p><p>{L("ضد","Against")}: <Num>{detail.againstUserId}</Num></p></div> },
      { k: L("حالة النزاع","Dispute status"), v: <StatusBadge kind="dispute" status={detail.status} /> },
      { k: L("تاريخ الفتح","Opened date"), v: compactTime(detail.createdAt) },
      { k: L("العمر منذ الفتح","Age since opening"), v: <Age value={detail.createdAt} /> },
      { k: L("الاستحقاق المسجل","Recorded due date"), v: compactTime(detail.dueAt) },
      { k: L("الطلب","Request"), v: <Num>{detail.requestId ?? "—"}</Num> },
      { k: L("المشروع","Project"), v: <Num>{detail.projectId ?? "—"}</Num> },
      { k: L("العقد","Contract"), v: <Num>{detail.contractId ?? "—"}</Num> },
      { k: L("آخر تحديث","Last updated"), v: compactTime(detail.updatedAt) },
      { k: L("الوصف","Description"), v: <p className="whitespace-pre-wrap leading-7">{detail.description}</p> },
      { k: L("النتيجة المسجلة","Recorded resolution"), v: <p className="whitespace-pre-wrap leading-7">{detail.resolution ?? L("لم تُسجّل نتيجة بعد.","No outcome has been recorded yet.")}</p> },
      { k: L("حُلّ في","Resolved at"), v: compactTime(detail.resolvedAt) },
      { k: L("أُغلقت بواسطة","Resolved by"), v: detail.resolvedByUserId ? <Num>{detail.resolvedByUserId}</Num> : "—" },
    ]} /></Section>
    <Section title={L("الأدلة المرفقة","Submitted evidence")} description={L("التنزيل مسموح للموظفين من المسار المصرح به ويُسجل وصوله.","Downloads use the authorized staff route and record access.")}><DataTable data={detail.evidence} columns={evidenceColumns} rowKey={(r) => r.id} exportName="dispute-evidence" empty={L("لم تُرفع أدلة لهذا النزاع.","No evidence has been uploaded for this dispute.")} /><Note tone="warn" className="mt-3">{L("المرفقات لا تمر عبر ماسح برمجيات خبيثة. لا ترفع محتوى حساساً أو كلمات مرور إلى النزاع.","Attachments do not pass through a malware scanner. Do not upload sensitive content or passwords to a dispute.")}</Note></Section>
    <StaffMessageThread key={detail.id} target={{ disputeId: detail.id }} closed={closed} onSent={() => { void query.refetch(); }} />
    <Note tone="info"><p>{L("الرد على النزاع نفسه متاح للطرفين فقط. رد الموظف أعلاه يُرسل كرسالة بعد الانضمام إلى محادثة موجودة بين الطرفين. فتح النزاع لا يُنشئ محادثة تلقائياً، لذلك قد لا تتوفر محادثة للانضمام.","Replying to the dispute itself is open to the two parties only. The staff reply above is sent as a message after joining an existing conversation between them. Opening a dispute does not create a conversation, so there may be none to join.")}</p></Note>
    <Section title={L("تسجيل نتيجة النزاع","Record a dispute outcome")} description={L("اختر النتيجة الإدارية واكتب توضيحاً لا يقل عن 10 أحرف. يُحفظ السبب في التدقيق.","Choose an administrative outcome and enter at least 10 characters of explanation. The reason is saved in audit.")}>
      <div className="space-y-4"><SimpleSelect value={outcome} onChange={(value) => setOutcome(value as Outcome)} options={OUTCOMES.map((value) => ({ value, label: t(`st.dispute.${value}`) }))} ariaLabel={L("نتيجة النزاع","Dispute outcome")} className="sm:w-80" /><Button variant="outline" disabled={closed || mutation.isPending} title={closed ? L("النزاع مغلق بالفعل.","This dispute is already closed.") : undefined} onClick={() => { if (!closed) { setResolution(""); setResolveOpen(true); } }}><Gavel className="size-4" />{L("تسجيل النتيجة","Record outcome")}</Button>{closed && <p className="text-sm text-muted-foreground">{L("النزاع مغلق؛ لا يمكن تسجيل نتيجة جديدة.","This dispute is closed; no new outcome can be recorded.")}</p>}</div>
    </Section>
    <ReasonDialog open={resolveOpen} onOpenChange={(open) => { if (!open && !mutation.isPending) setResolveOpen(false); }} title={L("تأكيد نتيجة النزاع","Confirm dispute outcome")} description={<>{t(`st.dispute.${outcome}`)} · <Num>{detail.disputeNo}</Num></>} reason={resolution} setReason={setResolution} min={10} max={4000} pending={mutation.isPending} destructive={outcome === "cancelled"} onConfirm={() => { if (resolution.trim().length < 10) { toast.error(L("اكتب توضيحاً لا يقل عن 10 أحرف.","Enter an explanation of at least 10 characters.")); return; } mutation.mutate({ disputeId: detail.id, outcome, resolution: resolution.trim() }); }}>
      <Field label={L("النتيجة الإدارية","Administrative outcome")} htmlFor="dispute-outcome-confirm"><SimpleSelect id="dispute-outcome-confirm" value={outcome} onChange={(value) => setOutcome(value as Outcome)} options={OUTCOMES.map((value) => ({ value, label: t(`st.dispute.${value}`) }))} /></Field>
      <Note tone="warn">{L("هذا الإجراء يحدّث حالة النزاع والمشروع والعقد والطلب وفق الخادم، ويرسل إخطاراً للطرفين. لا ينفّذ أي مبلغ مالي.","This action updates dispute, project, contract, and request status according to the server and notifies both parties. It executes no financial transaction.")}</Note>
    </ReasonDialog>
  </div>;
}

function DisputesContent() {
  const params = useParams<{ id?: string }>();
  return params.id ? <DisputeDetail key={params.id} id={params.id} /> : <DisputesList />;
}

export default function AdminDisputes() {
  return <CapGate cap="disputes.manage"><DisputesContent /></CapGate>;
}
