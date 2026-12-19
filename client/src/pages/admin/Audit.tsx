import { useEffect, useId, useState } from "react";
import { ChevronDown, ChevronUp, ScrollText } from "lucide-react";
import { useI18n } from "@/i18n";
import { trpc } from "@/lib/trpc";
import { useMe } from "@/lib/me";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { DataTable, type Column } from "@/components/app/DataTable";
import { Field, Note, Num, PageHeader, Section } from "@/components/app/ui";
import { CapGate, JsonBlock, ServerPager, appRoleLabel, compactTime, type AuditRow } from "./_shared";

function AuditContent() {
  const { t, L } = useI18n();
  const me = useMe();
  const ids = useId();
  const [draftActor, setDraftActor] = useState("");
  const [draftAction, setDraftAction] = useState("");
  const [draftType, setDraftType] = useState("");
  const [draftEntity, setDraftEntity] = useState("");
  const [applied, setApplied] = useState({ actorUserId: undefined as number | undefined, action: undefined as string | undefined, entityType: undefined as string | undefined, entityId: undefined as string | undefined });
  const [page, setPage] = useState(1);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const pageSize = 20;
  const query = trpc.admin.audit.useQuery({ page, pageSize, ...applied });
  const actorNumber = Number(draftActor);
  const actorError = draftActor.trim() !== "" && (!Number.isInteger(actorNumber) || actorNumber < 1);
  useEffect(() => setExpandedId(null), [page, applied]);
  const expanded = query.data?.items.find((row) => row.id === expandedId);
  const columns : Column<AuditRow>[] = [
    { key: "time", header: L("الوقت", "Time"), cell: (r: AuditRow) => compactTime(r.createdAt), csv: (r: AuditRow) => new Date(r.createdAt).toISOString(), sortValue: (r: AuditRow) => new Date(r.createdAt).getTime() },
    { key: "actor", header: L("منفّذ الإجراء ودوره", "Actor and role"), cell: (r: AuditRow) => <div><p>{r.actorUserId === me.data?.user.id ? <>{me.data?.user.name ?? L("أنت", "You")} · {L("أنت", "You")}</> : r.actorUserId ? <>{L("المستخدم", "User")} <Num>{r.actorUserId}</Num></> : L("النظام", "System")}</p><p className="text-xs text-muted-foreground">{r.actorRole ? appRoleLabel(r.actorRole, L) : "—"}</p></div>, csv: (r: AuditRow) => `${r.actorUserId ?? ""} ${r.actorRole ?? "system"}` },
    { key: "action", header: L("الإجراء", "Action"), cell: (r: AuditRow) => <code dir="ltr" className="text-xs">{r.action}</code>, csv: (r: AuditRow) => r.action, sortValue: (r: AuditRow) => r.action },
    { key: "entity", header: L("السجل", "Entity"), cell: (r: AuditRow) => <div><p dir="ltr" className="text-xs">{r.entityType}</p><Num className="text-xs text-muted-foreground">{r.entityId ?? "—"}</Num></div>, csv: (r: AuditRow) => `${r.entityType}:${r.entityId ?? ""}`, sortValue: (r: AuditRow) => r.entityType },
    { key: "request", header: L("الطلب", "Request"), cell: (r: AuditRow) => <Num>{r.requestId ?? "—"}</Num>, csv: (r: AuditRow) => r.requestId ?? "" },
    { key: "reason", header: t("ad.reason"), cell: (r: AuditRow) => <span className="block max-w-xs whitespace-pre-wrap text-xs">{r.reason ?? "—"}</span>, csv: (r: AuditRow) => r.reason ?? "", sortValue: (r: AuditRow) => r.reason ?? "" },
    { key: "expand", header: t("a.details"), cell: (r: AuditRow) => <Button size="sm" variant="outline" aria-label={L("عرض أو إخفاء قبل وبعد JSON", "Show or hide before/after JSON")} aria-expanded={expandedId === r.id} onClick={(event) => { event.stopPropagation(); setExpandedId((current) => current === r.id ? null : r.id); }}>{expandedId === r.id ? <ChevronUp className="size-4" /> : <ChevronDown className="size-4" />}{expandedId === r.id ? L("إخفاء", "Hide") : L("قبل / بعد", "Before / after")}</Button> },
  ];
  function apply() {
    if (actorError) return;
    setApplied({ actorUserId: draftActor ? actorNumber : undefined, action: draftAction.trim() || undefined, entityType: draftType.trim() || undefined, entityId: draftEntity.trim() || undefined });
    setPage(1);
  }
  function reset() { setDraftActor(""); setDraftAction(""); setDraftType(""); setDraftEntity(""); setApplied({ actorUserId: undefined, action: undefined, entityType: undefined, entityId: undefined }); setPage(1); }
  return <div className="space-y-6">
    <PageHeader title={t("nav.audit")} subtitle={L("تتبع القرارات الإدارية وأسبابها والتغييرات المسجلة. لا تتحايل الصفحة على إخفاء بيانات الخادم.","Trace administrative decisions, their reasons, and recorded changes without bypassing server-side data controls.")} badge={<ScrollText className="size-5 text-teal" />} />
    <Section title={L("مرشحات سجل التدقيق", "Audit filters")}>
      <form onSubmit={(event) => { event.preventDefault(); apply(); }} role="search"><div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Field label={L("معرّف المستخدم المنفّذ", "Actor user ID")} htmlFor={`${ids}-actor`} error={actorError ? L("أدخل عدداً صحيحاً موجباً.", "Enter a positive whole number.") : null}><Input id={`${ids}-actor`} type="number" min={1} step={1} value={draftActor} maxLength={10} onChange={(event) => setDraftActor(event.target.value)} /></Field>
        <Field label={L("الإجراء — يطابق بداية الاسم", "Action — prefix match")} htmlFor={`${ids}-action`}><Input id={`${ids}-action`} value={draftAction} maxLength={120} placeholder={L("مثال: catalog.", "Example: catalog.")} onChange={(event) => setDraftAction(event.target.value)} dir="ltr" /></Field>
        <Field label={L("نوع السجل", "Entity type")} htmlFor={`${ids}-type`}><Input id={`${ids}-type`} value={draftType} maxLength={60} placeholder={L("مثال: category", "Example: category")} onChange={(event) => setDraftType(event.target.value)} dir="ltr" /></Field>
        <Field label={L("معرّف السجل", "Entity ID")} htmlFor={`${ids}-entity`}><Input id={`${ids}-entity`} value={draftEntity} maxLength={60} onChange={(event) => setDraftEntity(event.target.value)} dir="ltr" /></Field>
      </div><div className="mt-4 flex flex-wrap gap-2"><Button type="submit" disabled={actorError || query.isFetching}>{t("a.search")}</Button><Button type="button" variant="ghost" onClick={reset}>{t("a.reset")}</Button><Button type="button" variant="outline" disabled={query.isFetching} onClick={() => void query.refetch()}>{t("a.retry")}</Button></div></form>
      <Note tone="info" className="mt-4"><p>{L("admin.audit لا يقبل مرشح from/to؛ لا تعرض هذه الصفحة تاريخاً بوصفه مرشحاً غير مدعوم. يُطبّق مرشح الإجراء كبداية مطابقة. لا يرتبط السجل باسم المنفّذ، لذلك يُعرض اسمك إذا كان المنفّذ أنت، وإلا معرّفه ودوره.","admin.audit accepts no from/to filter, so no unsupported date filter is presented. The action filter is a prefix match. The record is not joined to actor names; your name is shown for your own actions, otherwise the actor ID and role are shown.")}</p></Note>
    </Section>
    <DataTable data={query.data?.items} columns={columns} rowKey={(row) => row.id} isLoading={query.isLoading} error={query.error} onRetry={() => void query.refetch()} onRowClick={(row) => setExpandedId((current) => current === row.id ? null : row.id)} initialPageSize={pageSize} pageSizeOptions={[pageSize]} exportName="audit-current-page" empty={L("لا توجد سجلات مطابقة. جرّب إعادة تعيين المرشحات.", "No matching records. Try resetting the filters.")} toolbar={<span className="text-xs text-muted-foreground">{L("اضغط صفاً لعرض JSON. التصدير للصفحة الحالية.","Select a row to inspect JSON. Export covers the current page.")}</span>} />
    {query.data && <ServerPager total={query.data.total} page={page} pageSize={pageSize} onPage={setPage} busy={query.isFetching} />}
    {expanded && <Section title={L("سجل التدقيق المفتوح", "Expanded audit record")} description={<><code dir="ltr">{expanded.action}</code> · <Num>{expanded.id}</Num></>} actions={<Button variant="outline" size="sm" onClick={() => setExpandedId(null)}>{L("إخفاء التفاصيل", "Hide details")}</Button>}><div className="grid gap-4 xl:grid-cols-2"><div className="min-w-0 space-y-2"><h3 className="text-sm font-semibold">{L("قبل", "Before")}</h3><JsonBlock value={expanded.before} /></div><div className="min-w-0 space-y-2"><h3 className="text-sm font-semibold">{L("بعد", "After")}</h3><JsonBlock value={expanded.after} /></div></div><p className="mt-4 text-xs text-muted-foreground">{L("معرّف الطلب بيانات فقط؛ لا تفترض أن للموظف صلاحية فتح صفحة الطلب دون عضوية أو ترخيص.","The request ID is data only; staff do not automatically have access to the request page without membership or authorization.")}</p></Section>}
    <p className="text-xs text-muted-foreground">{L("التصدير يضم الصفوف التي أعادها الخادم في هذه الصفحة فقط. JSON يُعرض في لوحة التفاصيل تحت الجدول لأن مكون الجدول المشترك لا يدعم صفاً موسعاً مضمّناً.","Export includes only the current server page. JSON is shown in the details panel beneath the table because the shared table component does not support an inline expandable row.")}</p>
  </div>;
}

export default function Audit() {
  return <CapGate cap="audit.view"><AuditContent /></CapGate>;
}
