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
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { useCan, Age, CapGate, ServerPager, StaffMessageThread, compactTime, priorityLabel, priorityTone, ticketCategoryLabel, TICKET_CATEGORIES, type AdminOutputs, type PagedRow } from "./_shared";

type TicketRow = PagedRow<"tickets">;
type TicketDetailData = AdminOutputs["support"]["get"];
const STATUSES = ["open", "in_progress", "pending_user", "resolved", "closed"] as const;
const PRIORITIES = ["low", "normal", "high", "urgent"] as const;

function TicketsList() {
  const { t, L, sys } = useI18n();
  const [, nav] = useLocation();
  const [status, setStatus] = useState("");
  const [category, setCategory] = useState("");
  const [assigned, setAssigned] = useState<"any" | "mine" | "unassigned">("any");
  const [overdue, setOverdue] = useState(false);
  const [draftQ, setDraftQ] = useState("");
  const [q, setQ] = useState("");
  const [page, setPage] = useState(1);
  const pageSize = 20;
  const query = trpc.admin.tickets.useQuery({ page, pageSize, status: status ? status as typeof STATUSES[number] : "all", q: q || undefined, category: category || undefined, assigned, overdue: overdue || undefined });
  const columns : Column<TicketRow>[] = [
    { key: "number", header: L("رقم التذكرة", "Ticket number"), cell: (r: TicketRow) => <Num className="font-semibold text-teal">{r.ticketNo}</Num>, searchValue: (r: TicketRow) => r.ticketNo, sortValue: (r: TicketRow) => r.ticketNo },
    { key: "subject", header: L("الموضوع", "Subject"), cell: (r: TicketRow) => sys(r.subject), searchValue: (r: TicketRow) => r.subject, sortValue: (r: TicketRow) => r.subject },
    { key: "user", header: L("المستخدم", "User"), cell: (r: TicketRow) => <div><p>{r.user?.name ?? L("مستخدم بدون اسم", "Unnamed user")}</p><p dir="ltr" className="text-xs text-muted-foreground">{r.user?.email ?? r.userId}</p></div>, searchValue: (r: TicketRow) => `${r.user?.name ?? ""} ${r.user?.email ?? ""} ${r.userId}` },
    { key: "category", header: L("الفئة", "Category"), cell: (r: TicketRow) => ticketCategoryLabel(r.category, L), searchValue: (r: TicketRow) => ticketCategoryLabel(r.category, L) },
    { key: "priority", header: L("الأولوية", "Priority"), cell: (r: TicketRow) => <Tag tone={priorityTone(r.priority)}>{priorityLabel(r.priority, L)}</Tag>, searchValue: (r: TicketRow) => r.priority },
    { key: "status", header: t("a.status"), cell: (r: TicketRow) => <div className="flex flex-wrap gap-1"><StatusBadge kind="ticket" status={r.status} />{r.overdue && <Tag tone="red">{L("متأخرة عن موعد الرد", "Past reply deadline")}</Tag>}</div>, searchValue: (r: TicketRow) => r.status },
    { key: "assignee", header: L("المسؤول", "Assignee"), cell: (r: TicketRow) => r.assignedToUserId ? (r.assignee?.name ?? `#${r.assignedToUserId}`) : <span className="text-muted-foreground">{L("غير مسندة", "Unassigned")}</span>, searchValue: (r: TicketRow) => r.assignee?.name ?? "" },
    { key: "updated", header: L("آخر تحديث", "Updated"), cell: (r: TicketRow) => compactTime(r.updatedAt), csv: (r: TicketRow) => new Date(r.updatedAt).toISOString(), sortValue: (r: TicketRow) => new Date(r.updatedAt).getTime() },
  ];
  return <div className="space-y-6">
    <PageHeader title={t("nav.tickets")} subtitle={L("متابعة تذاكر الدعم والردود وإسناد المسؤولية إلى موظف موجود.","Monitor support tickets, replies, and assignment to an existing staff member.")} badge={<Headphones className="size-5 text-teal" />} />
    <form role="search" className="flex flex-wrap items-center gap-2" onSubmit={(e) => { e.preventDefault(); setQ(draftQ.trim()); setPage(1); }}>
      <Input value={draftQ} onChange={(e) => setDraftQ(e.target.value)} maxLength={120} placeholder={L("ابحث في كل التذاكر: الرقم، الموضوع، الاسم، البريد، رقم الحساب", "Search all tickets: number, subject, name, email, account no.")} className="sm:w-96" data-testid="ticket-search" />
      <Button type="submit" variant="outline">{t("a.search")}</Button>
      <SimpleSelect value={status} onChange={(value) => { setStatus(value); setPage(1); }} options={[{ value: "", label: L("كل الحالات", "All statuses") }, ...STATUSES.map((value) => ({ value, label: t(`st.ticket.${value}`) }))]} ariaLabel={t("a.status")} className="sm:w-48" />
      <SimpleSelect value={category} onChange={(value) => { setCategory(value); setPage(1); }} options={[{ value: "", label: L("كل الفئات", "All categories") }, ...TICKET_CATEGORIES.filter((c) => c !== "payment").map((value) => ({ value, label: ticketCategoryLabel(value, L) }))]} ariaLabel={L("الفئة", "Category")} className="sm:w-48" />
      <SimpleSelect value={assigned} onChange={(value) => { setAssigned(value as typeof assigned); setPage(1); }} options={[{ value: "any", label: L("كل التذاكر", "All tickets") }, { value: "mine", label: L("المسندة إليّ", "Assigned to me") }, { value: "unassigned", label: L("غير المسندة", "Unassigned") }]} ariaLabel={L("الإسناد", "Assignment")} className="sm:w-44" />
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={overdue} onChange={(e) => { setOverdue(e.target.checked); setPage(1); }} data-testid="ticket-overdue" />{L("المتأخرة فقط", "Overdue only")}</label>
    </form>
    <DataTable mobileCards data={query.data?.items} columns={columns} rowKey={(r) => r.id} isLoading={query.isLoading} error={query.error} onRetry={() => void query.refetch()} onRowClick={(r) => nav(`/admin/tickets/${r.id}`)} exportName="support-tickets-page" initialPageSize={pageSize} pageSizeOptions={[pageSize]} empty={L("لا توجد تذاكر بهذه الحالة.","No tickets match this status.")} />
    {query.data && <ServerPager total={query.data.total} page={page} pageSize={pageSize} onPage={setPage} busy={query.isFetching} />}
    <p className="text-xs text-muted-foreground">{L("مربع البحث أعلاه يبحث في كل التذاكر. موعد الرد: ساعتان للعاجلة، 8 ساعات للعالية، 24 ساعة لغيرها.","The search box above searches every ticket. Reply deadline: 2 hours for urgent, 8 for high, 24 otherwise.")} {L("عند تجاوز موعد الرد يصل تنبيه للموظف المسند، أو للمشرفين إن لم تُسند.", "When a ticket passes its deadline, its assignee is alerted, or the supervisors when it has none.")}</p>
    <CannedRepliesManager />
  </div>;
}

function TicketDetail({ id }: { id: string }) {
  const { t, L, sys } = useI18n();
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
    <PageHeader title={<Num>{detail.ticketNo}</Num>} subtitle={sys(detail.subject)} back={<Link href="/admin/tickets" className="inline-flex items-center gap-2 text-sm text-teal"><ArrowLeft className="size-4 rtl:rotate-180" />{t("nav.tickets")}</Link>} badge={<StatusBadge kind="ticket" status={detail.status} />} actions={<Button variant="outline" disabled={query.isFetching || mutation.isPending} onClick={() => { setNextStatus(""); setNextPriority(""); setAssignee("unchanged"); setOtherAssignee(""); setEditOpen(true); }}>{L("تعديل التذكرة","Edit ticket")}</Button>} />
    <Section title={L("بيانات التذكرة","Ticket information")}><KV items={[
      { k: L("الموضوع","Subject"), v: sys(detail.subject) },
      { k: L("حالة التذكرة","Ticket status"), v: <StatusBadge kind="ticket" status={detail.status} /> },
      { k: L("الأولوية","Priority"), v: <Tag tone={priorityTone(detail.priority)}>{priorityLabel(detail.priority, L)}</Tag> },
      { k: L("الفئة","Category"), v: ticketCategoryLabel(detail.category, L) },
      { k: L("المستخدم","User"), v: <>{L("المستخدم","User")} <Num>{detail.userId}</Num></> },
      { k: L("المسؤول","Assignee"), v: detail.assignedToUserId ? <>{L("المستخدم","User")} <Num>{detail.assignedToUserId}</Num></> : L("غير مسندة", "Unassigned") },
      { k: L("الطلب المرتبط","Linked request"), v: <Num>{detail.requestId ?? "—"}</Num> },
      { k: L("تاريخ الإنشاء","Created"), v: compactTime(detail.createdAt) },
      { k: L("آخر تحديث","Last updated"), v: compactTime(detail.updatedAt) },
      { k: L("العمر منذ الإنشاء","Age since creation"), v: <Age value={detail.createdAt} /> },
      { k: L("تاريخ الاستحقاق المسجل","Recorded due date"), v: <span>{compactTime(detail.slaDueAt)}{due !== null && due < Date.now() && !closed && <span className="ms-2 text-destructive">{L("تجاوز الموعد المسجل","Recorded due time has passed")}</span>}</span> },
    ]} /></Section>
    <Note tone="info">{L("الموعد المسجل بيانات أولوية عند إنشاء التذكرة، وليس التزام خدمة مثبتاً أو اتفاق مستوى خدمة رسمياً. لا تُحسب SLA جديدة في المتصفح.","The recorded due date is priority data from ticket creation, not a proven service commitment or formal SLA. No new SLA is calculated in the browser.")}</Note>
    {detail.category === "account_deletion" && <DeletionPanel ticketId={detail.id} />}
    <StaffMessageThread key={detail.id} target={{ ticketId: detail.id }} closed={closed} onSent={() => { void query.refetch(); void utils.admin.tickets.invalidate(); }} />
    <Note tone="info"><p>{L("رد الموظف يُرسل داخل محادثة التذكرة. عند أول رد قد تتغير حالة التذكرة من «مفتوحة» إلى «قيد المعالجة» وتُسند إليك.","Staff replies are sent in the ticket conversation. On the first reply, an open ticket may move to in progress and be assigned to you.")}</p></Note>
    <ConfirmDialog open={editOpen} onOpenChange={(open) => { if (!mutation.isPending) setEditOpen(open); }} title={L("تعديل بيانات التذكرة","Update ticket details")} description={<Num>{detail.ticketNo}</Num>} pending={mutation.isPending} confirmDisabled={!hasChange || !otherValid || mutation.isPending} onConfirm={() => { if (!hasChange || !otherValid || mutation.isPending) return; mutation.mutate({ ticketId: detail.id, ...(nextStatus ? { status: nextStatus as typeof STATUSES[number] } : {}), ...(nextPriority ? { priority: nextPriority as typeof PRIORITIES[number] } : {}), ...(assignee !== "unchanged" ? { assignedToUserId: assignee === "unassigned" ? null : assignee === "self" ? selfId : Number(otherAssignee) } : {}) }); }}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label={L("الحالة الجديدة","New status")} htmlFor="ticket-next-status"><SimpleSelect id="ticket-next-status" value={nextStatus} onChange={setNextStatus} options={[{ value: "", label: L("لا تغيير","No change") }, ...STATUSES.map((value) => ({ value, label: t(`st.ticket.${value}`) }))]} /></Field>
        <Field label={L("الأولوية الجديدة","New priority")} htmlFor="ticket-next-priority"><SimpleSelect id="ticket-next-priority" value={nextPriority} onChange={setNextPriority} options={[{ value: "", label: L("لا تغيير","No change") }, ...PRIORITIES.map((value) => ({ value, label: priorityLabel(value, L) }))]} /></Field>
        <Field label={L("المسؤول","Assignee")} htmlFor="ticket-next-assignee" hint={L("لا يوفر الخادم بحث موظفين لصلاحية الدعم. اختر نفسك أو أدخل معرّف مستخدم موظف موجود.","The API offers no staff lookup for support capability. Choose yourself or enter an existing staff user's ID.")}><SimpleSelect id="ticket-next-assignee" value={assignee} onChange={setAssignee} options={[{ value: "unchanged", label: L("لا تغيير","No change") }, { value: "self", label: L("إسناد إليّ","Assign to me") }, { value: "unassigned", label: L("إزالة الإسناد","Unassign") }, { value: "other", label: L("معرّف مستخدم آخر","Another user ID") }]} /></Field>
        {assignee === "other" && <Field label={L("معرّف المستخدم الموظفي","Staff user ID")} htmlFor="ticket-assignee-id" error={!otherValid ? L("أدخل عدداً صحيحاً موجباً.","Enter a positive whole number.") : null} hint={L("الخادم لا يتحقق من أن المعرّف يخص موظفاً.","The server does not verify that the ID belongs to staff.")}><Input id="ticket-assignee-id" type="number" min={1} step={1} value={otherAssignee} onChange={(e) => setOtherAssignee(e.target.value)} disabled={mutation.isPending} /></Field>}
      </div>
      <Note tone="info">{L("هذا التحديث يُسجَّل في سجل التدقيق، ولا يُطلب له سبب.","This update is recorded in the audit log; no reason is needed.")}</Note>
      {!hasChange && <p className="text-sm text-muted-foreground">{L("اختر تغييراً واحداً على الأقل لتفعيل التحديث.","Choose at least one change to enable the update.")}</p>}
    </ConfirmDialog>
  </div>;
}

/** An account deletion request: what still blocks it, and carrying it out (staff with users.manage). */
function DeletionPanel({ ticketId }: { ticketId: string }) {
  const { t, L } = useI18n();
  const utils = trpc.useUtils();
  // staff without users.manage get FORBIDDEN here and see no panel
  const q = trpc.admin.deletionCheck.useQuery({ ticketId }, { retry: false });
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const run = trpc.admin.executeDeletion.useMutation({
    onSuccess: () => { toast.success(L("نُفّذ حذف الحساب", "The account was deleted")); setOpen(false); void q.refetch(); void utils.support.get.invalidate({ id: ticketId }); void utils.admin.tickets.invalidate(); },
    onError: (error) => toast.error(errMsg(error, t)),
  });
  if (q.isLoading || q.error || !q.data) return null;
  const d = q.data;
  const names: Record<string, string> = { requests: L("طلبات مفتوحة", "Open requests"), contracts: L("عقود غير منتهية", "Unfinished contracts"), projects: L("مشاريع جارية", "Running projects"), disputes: L("نزاعات مفتوحة", "Open disputes"), invoices: L("فواتير غير مسددة", "Unpaid invoices"), companies: L("شركات يعمل فيها غيره (تحتاج نقل ملكية)", "Companies with other members (ownership hand-over needed)") };
  const ticketOpen = ["open", "in_progress", "pending_user"].includes(d.ticketStatus);
  return <>
    <Section title={L("طلب حذف الحساب", "Account deletion request")} description={L("التنفيذ يغلق الحساب ويسجّل خروجه من كل الأجهزة ويحذف الاسم والبريد والموبايل وبيانات التواصل في طلباته. العقود والفواتير والعروض والرسائل وسجل التدقيق تبقى.", "Carrying it out closes the account, signs it out everywhere and removes the name, email, mobile and request contact details. Contracts, invoices, offers, messages and the audit trail stay.")}>
      <div className="space-y-3" data-testid="deletion-panel">
        <p className="text-sm">{L("الحساب", "Account")} <Num>{d.user.accountNo ?? d.user.id}</Num> · {d.user.name ?? "—"}</p>
        {d.deleted ? <Note tone="info">{L("نُفّذ الحذف لهذا الحساب.", "This account has been deleted.")}</Note>
          : d.blockers.length ? <Note tone="warn" title={L("لا يمكن التنفيذ الآن", "Cannot be carried out yet")}><ul className="list-disc ps-5">{d.blockers.map((b) => <li key={b.kind}>{names[b.kind] ?? b.kind}: <Num>{b.count}</Num></li>)}</ul></Note>
          : <Note tone="info">{L("لا أعمال مفتوحة. يمكن تنفيذ الحذف.", "No open work. The deletion can be carried out.")}</Note>}
        {!d.deleted && <Button variant="destructive" data-testid="execute-deletion" disabled={!ticketOpen || d.blockers.length > 0 || run.isPending} onClick={() => { setOpen(true); setReason(""); }}>{L("تنفيذ الحذف", "Carry out the deletion")}</Button>}
      </div>
      <ConfirmDialog open={open} onOpenChange={(v) => { if (!run.isPending) setOpen(v); }} title={L("تنفيذ حذف الحساب؟", "Carry out the account deletion?")} description={L("لا يمكن التراجع عن هذا.", "This cannot be undone.")} destructive pending={run.isPending} confirmDisabled={reason.trim().length < 3} confirmLabel={L("تنفيذ الحذف", "Carry out the deletion")} onConfirm={() => run.mutate({ ticketId, reason: reason.trim() })}>
        <Field label={L("سبب الإجراء (للتدقيق)", "Reason (for the audit)")} htmlFor="del-exec-reason"><Input id="del-exec-reason" value={reason} maxLength={400} onChange={(e) => setReason(e.target.value)} /></Field>
      </ConfirmDialog>
    </Section>
  </>;
}

function TicketsContent() {
  const params = useParams<{ id?: string }>();
  return params.id ? <TicketDetail key={params.id} id={params.id} /> : <TicketsList />;
}

export default function AdminTickets() {
  return <CapGate cap="support.manage"><TicketsContent /></CapGate>;
}

type Canned = { id?: string; titleAr: string; titleEn: string; bodyAr: string; bodyEn: string; isActive: boolean };
const EMPTY_CANNED: Canned = { titleAr: "", titleEn: "", bodyAr: "", bodyEn: "", isActive: true };

/** Saved replies staff insert into a ticket reply; supervisors keep them. */
function CannedRepliesManager() {
  const { t, L } = useI18n();
  const canManage = useCan("moderation.manage");
  const utils = trpc.useUtils();
  const q = trpc.adminTools.cannedReplies.useQuery({ all: true }, { enabled: canManage });
  const [edit, setEdit] = useState<Canned | null>(null);
  const save = trpc.adminTools.saveCannedReply.useMutation({
    onSuccess: async () => { toast.success(L("حُفظ الرد الجاهز.", "Saved reply stored.")); setEdit(null); await utils.adminTools.cannedReplies.invalidate(); },
    onError: (e) => toast.error(errMsg(e, t)),
  });
  if (!canManage) return null;
  const valid = edit && edit.titleAr.trim().length >= 2 && edit.titleEn.trim().length >= 2 && edit.bodyAr.trim().length >= 2 && edit.bodyEn.trim().length >= 2;
  return (
    <Section title={L("الردود الجاهزة", "Saved replies")} description={L("تظهر للموظفين عند الرد على تذكرة، بلغة المحادثة، ويمكن تعديلها قبل الإرسال.", "Shown to staff when replying to a ticket, in the conversation's language, and editable before sending.")} actions={!edit && <Button size="sm" variant="outline" onClick={() => setEdit({ ...EMPTY_CANNED })} data-testid="canned-new">{L("رد جديد", "New reply")}</Button>}>
      {edit ? (
        <div className="grid gap-3 sm:grid-cols-2" data-testid="canned-form">
          <Field label={L("العنوان بالعربية", "Title (Arabic)")}><Input value={edit.titleAr} maxLength={120} onChange={(e) => setEdit({ ...edit, titleAr: e.target.value })} /></Field>
          <Field label={L("العنوان بالإنجليزية", "Title (English)")}><Input dir="ltr" value={edit.titleEn} maxLength={120} onChange={(e) => setEdit({ ...edit, titleEn: e.target.value })} /></Field>
          <Field label={L("النص بالعربية", "Text (Arabic)")}><Textarea rows={4} value={edit.bodyAr} maxLength={4000} onChange={(e) => setEdit({ ...edit, bodyAr: e.target.value })} /></Field>
          <Field label={L("النص بالإنجليزية", "Text (English)")}><Textarea dir="ltr" rows={4} value={edit.bodyEn} maxLength={4000} onChange={(e) => setEdit({ ...edit, bodyEn: e.target.value })} /></Field>
          <label className="flex items-center gap-2 text-sm"><Checkbox checked={edit.isActive} onCheckedChange={(v) => setEdit({ ...edit, isActive: Boolean(v) })} />{L("مفعّل", "Active")}</label>
          <div className="flex justify-end gap-2 sm:col-span-2">
            <Button variant="ghost" onClick={() => setEdit(null)}>{L("إلغاء", "Cancel")}</Button>
            <Button disabled={!valid || save.isPending} onClick={() => edit && save.mutate({ ...edit, titleAr: edit.titleAr.trim(), titleEn: edit.titleEn.trim(), bodyAr: edit.bodyAr.trim(), bodyEn: edit.bodyEn.trim() })}>{L("حفظ", "Save")}</Button>
          </div>
        </div>
      ) : q.error ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : (
        <ul className="divide-y">
          {(q.data ?? []).map((r) => (
            <li key={r.id} className="flex items-center gap-3 py-2.5 text-sm">
              <span className="min-w-0 flex-1"><span className="block truncate font-medium">{L(r.titleAr, r.titleEn)}</span><span className="block truncate text-xs text-muted-foreground">{L(r.bodyAr, r.bodyEn)}</span></span>
              {!r.isActive && <Tag tone="neutral">{L("موقوف", "Off")}</Tag>}
              <Button size="sm" variant="ghost" onClick={() => setEdit({ id: r.id, titleAr: r.titleAr, titleEn: r.titleEn, bodyAr: r.bodyAr, bodyEn: r.bodyEn, isActive: r.isActive })}>{L("تعديل", "Edit")}</Button>
            </li>
          ))}
          {!q.data?.length && <li className="py-2 text-sm text-muted-foreground">{L("لا ردود جاهزة بعد.", "No saved replies yet.")}</li>}
        </ul>
      )}
    </Section>
  );
}
