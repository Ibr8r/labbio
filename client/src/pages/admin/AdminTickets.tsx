import { useState } from "react";
import { Link, useLocation, useParams } from "wouter";
import { ArrowLeft, Headphones } from "lucide-react";
import { toast } from "sonner";
import { useI18n } from "@/i18n";
import { trpc } from "@/lib/trpc";
import { errMsg } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { DataTable, type Column } from "@/components/app/DataTable";
import { ConfirmDialog, ErrorState, Field, KV, Note, Num, PageHeader, PageSkeleton, Section, SimpleSelect, StatusBadge, Tag } from "@/components/app/ui";
import { useMe } from "@/lib/me";
import { Age, CapGate, ServerPager, StaffMessageThread, compactTime, priorityLabel, priorityTone, type AdminOutputs, type PagedRow } from "./_shared";

type TicketRow = PagedRow<"tickets">;
type TicketDetailData = AdminOutputs["support"]["get"];
const STATUSES = ["open", "in_progress", "pending_user", "resolved", "closed"] as const;
const PRIORITIES = ["low", "normal", "high", "urgent"] as const;

function TicketsList() {
  const { t, L } = useI18n();
  const [, nav] = useLocation();
  const [status, setStatus] = useState("");
  const [page, setPage] = useState(1);
  const pageSize = 20;
  const query = trpc.admin.tickets.useQuery({ page, pageSize, status: status ? status as typeof STATUSES[number] : "all" });
  const columns : Column<TicketRow>[] = [
    { key: "number", header: L("رقم التذكرة", "Ticket number"), cell: (r: TicketRow) => <Num className="font-semibold text-teal">{r.ticketNo}</Num>, searchValue: (r: TicketRow) => r.ticketNo, sortValue: (r: TicketRow) => r.ticketNo },
    { key: "subject", header: L("الموضوع", "Subject"), cell: (r: TicketRow) => r.subject, searchValue: (r: TicketRow) => r.subject, sortValue: (r: TicketRow) => r.subject },
    { key: "user", header: L("المستخدم", "User"), cell: (r: TicketRow) => <div><p>{r.user?.name ?? L("مستخدم بدون اسم", "Unnamed user")}</p><p dir="ltr" className="text-xs text-muted-foreground">{r.user?.email ?? r.userId}</p></div>, searchValue: (r: TicketRow) => `${r.user?.name ?? ""} ${r.user?.email ?? ""} ${r.userId}` },
    { key: "category", header: L("الفئة", "Category"), cell: (r: TicketRow) => r.category ?? "—", searchValue: (r: TicketRow) => r.category ?? "" },
    { key: "priority", header: L("الأولوية", "Priority"), cell: (r: TicketRow) => <Tag tone={priorityTone(r.priority)}>{priorityLabel(r.priority, L)}</Tag>, searchValue: (r: TicketRow) => r.priority },
    { key: "status", header: t("a.status"), cell: (r: TicketRow) => <StatusBadge kind="ticket" status={r.status} />, searchValue: (r: TicketRow) => r.status },
    { key: "assignee", header: L("المسؤول", "Assignee"), cell: (r: TicketRow) => r.assignedToUserId ? <>{L("المستخدم","User")} <Num>{r.assignedToUserId}</Num></> : L("غير مسندة", "Unassigned"), searchValue: (r: TicketRow) => r.assignedToUserId ? `${r.assignedToUserId}` : "" },
    { key: "updated", header: L("آخر تحديث", "Updated"), cell: (r: TicketRow) => compactTime(r.updatedAt), csv: (r: TicketRow) => new Date(r.updatedAt).toISOString(), sortValue: (r: TicketRow) => new Date(r.updatedAt).getTime() },
  ];
  return <div className="space-y-6">
    <PageHeader title={t("nav.tickets")} subtitle={L("متابعة تذاكر الدعم والردود وإسناد المسؤولية إلى موظف موجود.","Monitor support tickets, replies, and assignment to an existing staff member.")} badge={<Headphones className="size-5 text-teal" />} />
    <SimpleSelect value={status} onChange={(value) => { setStatus(value); setPage(1); }} options={[{ value: "", label: L("كل الحالات", "All statuses") }, ...STATUSES.map((value) => ({ value, label: t(`st.ticket.${value}`) }))]} ariaLabel={t("a.status")} className="sm:w-64" />
    <DataTable data={query.data?.items} columns={columns} rowKey={(r) => r.id} isLoading={query.isLoading} error={query.error} onRetry={() => void query.refetch()} onRowClick={(r) => nav(`/admin/tickets/${r.id}`)} exportName="support-tickets-page" initialPageSize={pageSize} pageSizeOptions={[pageSize]} empty={L("لا توجد تذاكر بهذه الحالة.","No tickets match this status.")} />
    {query.data && <ServerPager total={query.data.total} page={page} pageSize={pageSize} onPage={setPage} busy={query.isFetching} />}
    <p className="text-xs text-muted-foreground">{L("البحث والتصدير يشملان الصفحة الحالية فقط؛ لا يوفر الخادم بحثاً عاماً بالتذاكر.","Search and export cover the current page only; the server does not offer global ticket search.")}</p>
  </div>;
}

function TicketDetail({ id }: { id: string }) {
  const { t, L } = useI18n();
  const me = useMe();
  const utils = trpc.useUtils();
  const query = trpc.support.get.useQuery({ id });
  const [editOpen, setEditOpen] = useState(false);
  const [nextStatus, setNextStatus] = useState("");
  const [nextPriority, setNextPriority] = useState("");
  const [assignee, setAssignee] = useState("unchanged");
  const [otherAssignee, setOtherAssignee] = useState("");
  const mutation = trpc.admin.updateTicket.useMutation({
    onSuccess: () => { toast.success(t("a.saved")); setEditOpen(false); void utils.support.get.invalidate({ id }); void utils.admin.tickets.invalidate(); void utils.admin.dashboard.invalidate(); void utils.admin.audit.invalidate(); },
    onError: (error) => toast.error(errMsg(error, t)),
  });
  const detail: TicketDetailData | undefined = query.data;
  const otherValid = assignee !== "other" || (Number.isInteger(Number(otherAssignee)) && Number(otherAssignee) > 0);
  const hasChange = Boolean(nextStatus || nextPriority || assignee !== "unchanged");
  const closed = Boolean(detail && ["resolved", "closed"].includes(detail.status));
  const selfId = me.data?.user.id;
  const due = detail?.slaDueAt ? new Date(detail.slaDueAt).getTime() : null;
  if (query.isLoading) return <PageSkeleton />;
  if (query.error) return <ErrorState error={query.error} onRetry={() => void query.refetch()} />;
  if (!detail) return <ErrorState title={L("لم يُعثر على التذكرة","Ticket not found")} onRetry={() => void query.refetch()} />;
  return <div className="space-y-6">
    <PageHeader title={<Num>{detail.ticketNo}</Num>} subtitle={detail.subject} back={<Link href="/admin/tickets" className="inline-flex items-center gap-2 text-sm text-teal"><ArrowLeft className="size-4 rtl:rotate-180" />{t("nav.tickets")}</Link>} badge={<StatusBadge kind="ticket" status={detail.status} />} actions={<Button variant="outline" disabled={query.isFetching || mutation.isPending} onClick={() => { setNextStatus(""); setNextPriority(""); setAssignee("unchanged"); setOtherAssignee(""); setEditOpen(true); }}>{L("تعديل التذكرة","Edit ticket")}</Button>} />
    <Section title={L("بيانات التذكرة","Ticket information")}><KV items={[
      { k: L("الموضوع","Subject"), v: detail.subject },
      { k: L("حالة التذكرة","Ticket status"), v: <StatusBadge kind="ticket" status={detail.status} /> },
      { k: L("الأولوية","Priority"), v: <Tag tone={priorityTone(detail.priority)}>{priorityLabel(detail.priority, L)}</Tag> },
      { k: L("الفئة","Category"), v: detail.category ?? "—" },
      { k: L("المستخدم","User"), v: <>{L("المستخدم","User")} <Num>{detail.userId}</Num></> },
      { k: L("المسؤول","Assignee"), v: detail.assignedToUserId ? <>{L("المستخدم","User")} <Num>{detail.assignedToUserId}</Num></> : L("غير مسندة", "Unassigned") },
      { k: L("الطلب المرتبط","Linked request"), v: <Num>{detail.requestId ?? "—"}</Num> },
      { k: L("تاريخ الإنشاء","Created"), v: compactTime(detail.createdAt) },
      { k: L("آخر تحديث","Last updated"), v: compactTime(detail.updatedAt) },
      { k: L("العمر منذ الإنشاء","Age since creation"), v: <Age value={detail.createdAt} /> },
      { k: L("تاريخ الاستحقاق المسجل","Recorded due date"), v: <span>{compactTime(detail.slaDueAt)}{due !== null && due < Date.now() && !closed && <span className="ms-2 text-destructive">{L("تجاوز الموعد المسجل","Recorded due time has passed")}</span>}</span> },
    ]} /></Section>
    <Note tone="info">{L("الموعد المسجل بيانات أولوية عند إنشاء التذكرة، وليس التزام خدمة مثبتاً أو اتفاق مستوى خدمة رسمياً. لا تُحسب SLA جديدة في المتصفح.","The recorded due date is priority data from ticket creation, not a proven service commitment or formal SLA. No new SLA is calculated in the browser.")}</Note>
    <StaffMessageThread key={detail.id} target={{ ticketId: detail.id }} closed={closed} onSent={() => { void query.refetch(); void utils.admin.tickets.invalidate(); }} />
    <Note tone="info"><p>{L("الرد الموظفي يستخدم messaging.send داخل محادثة التذكرة الموجودة. قد يغيّر الخادم الحالة من مفتوحة إلى قيد المعالجة ويسند التذكرة عند أول رد.","Staff replies use messaging.send in the existing ticket conversation. The server may change an open ticket to in progress and assign it on the first reply.")}</p></Note>
    <ConfirmDialog open={editOpen} onOpenChange={(open) => { if (!mutation.isPending) setEditOpen(open); }} title={L("تعديل بيانات التذكرة","Update ticket details")} description={<Num>{detail.ticketNo}</Num>} pending={mutation.isPending} confirmDisabled={!hasChange || !otherValid || mutation.isPending} onConfirm={() => { if (!hasChange || !otherValid || mutation.isPending) return; mutation.mutate({ ticketId: detail.id, ...(nextStatus ? { status: nextStatus as typeof STATUSES[number] } : {}), ...(nextPriority ? { priority: nextPriority as typeof PRIORITIES[number] } : {}), ...(assignee !== "unchanged" ? { assignedToUserId: assignee === "unassigned" ? null : assignee === "self" ? selfId : Number(otherAssignee) } : {}) }); }}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label={L("الحالة الجديدة","New status")} htmlFor="ticket-next-status"><SimpleSelect id="ticket-next-status" value={nextStatus} onChange={setNextStatus} options={[{ value: "", label: L("لا تغيير","No change") }, ...STATUSES.map((value) => ({ value, label: t(`st.ticket.${value}`) }))]} /></Field>
        <Field label={L("الأولوية الجديدة","New priority")} htmlFor="ticket-next-priority"><SimpleSelect id="ticket-next-priority" value={nextPriority} onChange={setNextPriority} options={[{ value: "", label: L("لا تغيير","No change") }, ...PRIORITIES.map((value) => ({ value, label: priorityLabel(value, L) }))]} /></Field>
        <Field label={L("المسؤول","Assignee")} htmlFor="ticket-next-assignee" hint={L("لا يوفر الخادم بحث موظفين لصلاحية الدعم. اختر نفسك أو أدخل معرّف مستخدم موظف موجود.","The API offers no staff lookup for support capability. Choose yourself or enter an existing staff user's ID.")}><SimpleSelect id="ticket-next-assignee" value={assignee} onChange={setAssignee} options={[{ value: "unchanged", label: L("لا تغيير","No change") }, { value: "self", label: L("إسناد إليّ","Assign to me") }, { value: "unassigned", label: L("إزالة الإسناد","Unassign") }, { value: "other", label: L("معرّف مستخدم آخر","Another user ID") }]} /></Field>
        {assignee === "other" && <Field label={L("معرّف المستخدم الموظفي","Staff user ID")} htmlFor="ticket-assignee-id" error={!otherValid ? L("أدخل عدداً صحيحاً موجباً.","Enter a positive whole number.") : null} hint={L("الخادم لا يتحقق من أن المعرّف يخص موظفاً.","The server does not verify that the ID belongs to staff.")}><Input id="ticket-assignee-id" type="number" min={1} step={1} value={otherAssignee} onChange={(e) => setOtherAssignee(e.target.value)} disabled={mutation.isPending} /></Field>}
      </div>
      <Note tone="info">{L("هذا التحديث مسجّل في التدقيق؛ واجهة admin.updateTicket لا تقبل سبباً، لذلك لا تُرسل خانة سبب غير مدعومة.","This update is audited. admin.updateTicket does not accept a reason field, so no unsupported reason is sent.")}</Note>
      {!hasChange && <p className="text-sm text-muted-foreground">{L("اختر تغييراً واحداً على الأقل لتفعيل التحديث.","Choose at least one change to enable the update.")}</p>}
    </ConfirmDialog>
  </div>;
}

function TicketsContent() {
  const params = useParams<{ id?: string }>();
  return params.id ? <TicketDetail key={params.id} id={params.id} /> : <TicketsList />;
}

export default function AdminTickets() {
  return <CapGate cap="support.manage"><TicketsContent /></CapGate>;
}
