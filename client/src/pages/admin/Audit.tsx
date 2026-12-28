import { useEffect, useId, useState } from "react";
import { ChevronDown, ChevronUp, ScrollText } from "lucide-react";
import { useI18n } from "@/i18n";
import { trpc } from "@/lib/trpc";
import { useMe } from "@/lib/me";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { DataTable, type Column } from "@/components/app/DataTable";
import { Field, Note, Num, PageHeader, Section } from "@/components/app/ui";
import { CapGate, JsonBlock, ServerPager, roleListLabel, compactTime, type AuditRow } from "./_shared";
import { auditActionLabel, auditRecordLabel } from "./auditLabels";
import { downloadText, toCsv } from "@/lib/format";
import { toast } from "sonner";
import { Download } from "lucide-react";

function AuditContent() {
  const { t, L } = useI18n();
  const me = useMe();
  const ids = useId();
  const [draftActor, setDraftActor] = useState("");
  const [draftAction, setDraftAction] = useState("");
  const [draftType, setDraftType] = useState("");
  const [draftEntity, setDraftEntity] = useState("");
  const [draftFrom, setDraftFrom] = useState("");
  const [draftTo, setDraftTo] = useState("");
  const empty = { actorUserId: undefined as number | undefined, action: undefined as string | undefined, entityType: undefined as string | undefined, entityId: undefined as string | undefined, from: undefined as Date | undefined, to: undefined as Date | undefined };
  const [applied, setApplied] = useState(empty);
  const utils = trpc.useUtils();
  const [exporting, setExporting] = useState(false);
  async function exportAll() {
    setExporting(true);
    try {
      const res = await utils.admin.auditExport.fetch(applied);
      const csv = toCsv([L("الوقت", "Time"), L("المنفّذ", "Actor"), L("رقم الحساب", "Account no."), L("الدور", "Role"), L("الإجراء", "Action"), L("رمز الإجراء", "Action code"), L("السجل", "Record"), L("معرّف السجل", "Record ID"), L("السبب", "Reason")],
        res.items.map((r) => [new Date(r.createdAt).toISOString(), r.actorName ?? (r.actorUserId ? `#${r.actorUserId}` : L("النظام", "System")), r.actorAccountNo ?? "", r.actorRole ? roleListLabel(r.actorRole, L) : "", auditActionLabel(r.action, L), r.action, auditRecordLabel(r.entityType, L), r.entityId ?? "", r.reason ?? ""]));
      downloadText(`audit-${new Date().toISOString().slice(0, 10)}.csv`, csv);
      if (res.capped) toast.info(L("صُدّرت أحدث 5000 سجل. ضيّق التاريخ لتصدير الباقي.", "The newest 5,000 rows were exported. Narrow the dates for the rest."));
    } catch (e) { toast.error(e instanceof Error ? e.message : String(e)); } finally { setExporting(false); }
  }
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
    { key: "actor", header: L("منفّذ الإجراء ودوره", "Actor and role"), cell: (r: AuditRow) => <div><p>{r.actorUserId ? <>{r.actorName ?? `${L("المستخدم", "User")} ${r.actorUserId}`}{r.actorUserId === me.data?.user.id && <span className="text-muted-foreground"> · {L("أنت", "You")}</span>}</> : L("النظام", "System")}</p>{r.actorAccountNo && <Num className="text-xs text-muted-foreground">{r.actorAccountNo}</Num>}<p className="text-xs text-muted-foreground">{r.actorRole ? roleListLabel(r.actorRole, L) : "—"}</p></div>, csv: (r: AuditRow) => `${r.actorName ?? r.actorUserId ?? ""} ${r.actorAccountNo ?? ""}` },
    { key: "action", header: L("الإجراء", "Action"), cell: (r: AuditRow) => <div><p>{auditActionLabel(r.action, L)}</p><code dir="ltr" className="text-[11px] text-muted-foreground">{r.action}</code></div>, csv: (r: AuditRow) => auditActionLabel(r.action, L), sortValue: (r: AuditRow) => r.action },
    { key: "entity", header: L("السجل", "Entity"), cell: (r: AuditRow) => <div><p className="text-xs">{auditRecordLabel(r.entityType, L)}</p><Num className="text-xs text-muted-foreground">{r.entityId ?? "—"}</Num></div>, csv: (r: AuditRow) => `${r.entityType}:${r.entityId ?? ""}`, sortValue: (r: AuditRow) => r.entityType },
    { key: "request", header: L("الطلب", "Request"), cell: (r: AuditRow) => <Num>{r.requestId ?? "—"}</Num>, csv: (r: AuditRow) => r.requestId ?? "" },
    { key: "reason", header: t("ad.reason"), cell: (r: AuditRow) => <span className="block max-w-xs whitespace-pre-wrap text-xs">{r.reason ?? "—"}</span>, csv: (r: AuditRow) => r.reason ?? "", sortValue: (r: AuditRow) => r.reason ?? "" },
    { key: "expand", header: t("a.details"), cell: (r: AuditRow) => <Button size="sm" variant="outline" aria-expanded={expandedId === r.id} onClick={(event) => { event.stopPropagation(); setExpandedId((current) => current === r.id ? null : r.id); }}>{expandedId === r.id ? <ChevronUp className="size-4" /> : <ChevronDown className="size-4" />}{expandedId === r.id ? L("إخفاء", "Hide") : L("قبل / بعد", "Before / after")}</Button> },
  ];
  function apply() {
    if (actorError) return;
    // "to" is inclusive of the chosen day (UAE time)
    const day = (v: string, add: number) => v ? new Date(new Date(`${v}T00:00:00+04:00`).getTime() + add * 86_400_000) : undefined;
    setApplied({ actorUserId: draftActor ? actorNumber : undefined, action: draftAction.trim() || undefined, entityType: draftType.trim() || undefined, entityId: draftEntity.trim() || undefined, from: day(draftFrom, 0), to: day(draftTo, 1) });
    setPage(1);
  }
  function reset() { setDraftActor(""); setDraftAction(""); setDraftType(""); setDraftEntity(""); setDraftFrom(""); setDraftTo(""); setApplied(empty); setPage(1); }
  return <div className="space-y-6">
    <PageHeader title={t("nav.audit")} subtitle={L("تتبع القرارات الإدارية وأسبابها والتغييرات المسجلة. لا تتحايل الصفحة على إخفاء بيانات الخادم.","Trace administrative decisions, their reasons, and recorded changes without bypassing server-side data controls.")} badge={<ScrollText className="size-5 text-teal" />} />
    <Section title={L("مرشحات سجل التدقيق", "Audit filters")}>
      <form onSubmit={(event) => { event.preventDefault(); apply(); }} role="search"><div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Field label={L("معرّف المستخدم المنفّذ", "Actor user ID")} htmlFor={`${ids}-actor`} error={actorError ? L("أدخل عدداً صحيحاً موجباً.", "Enter a positive whole number.") : null}><Input id={`${ids}-actor`} type="number" min={1} step={1} value={draftActor} maxLength={10} onChange={(event) => setDraftActor(event.target.value)} /></Field>
        <Field label={L("الإجراء — يطابق بداية الاسم", "Action — prefix match")} htmlFor={`${ids}-action`}><Input id={`${ids}-action`} value={draftAction} maxLength={120} placeholder={L("مثال: catalog.", "Example: catalog.")} onChange={(event) => setDraftAction(event.target.value)} dir="ltr" /></Field>
        <Field label={L("نوع السجل", "Entity type")} htmlFor={`${ids}-type`}><Input id={`${ids}-type`} value={draftType} maxLength={60} placeholder={L("مثال: category", "Example: category")} onChange={(event) => setDraftType(event.target.value)} dir="ltr" /></Field>
        <Field label={L("معرّف السجل", "Entity ID")} htmlFor={`${ids}-entity`}><Input id={`${ids}-entity`} value={draftEntity} maxLength={60} onChange={(event) => setDraftEntity(event.target.value)} dir="ltr" /></Field>
        <Field label={L("من تاريخ", "From date")} htmlFor={`${ids}-from`}><Input id={`${ids}-from`} type="date" value={draftFrom} onChange={(event) => setDraftFrom(event.target.value)} data-testid="audit-from" /></Field>
        <Field label={L("إلى تاريخ", "To date")} htmlFor={`${ids}-to`}><Input id={`${ids}-to`} type="date" value={draftTo} onChange={(event) => setDraftTo(event.target.value)} data-testid="audit-to" /></Field>
      </div><div className="mt-4 flex flex-wrap gap-2"><Button type="submit" disabled={actorError || query.isFetching}>{t("a.search")}</Button><Button type="button" variant="ghost" onClick={reset}>{t("a.reset")}</Button><Button type="button" variant="outline" disabled={query.isFetching} onClick={() => void query.refetch()}>{t("a.retry")}</Button><Button type="button" variant="outline" disabled={exporting} onClick={() => void exportAll()} data-testid="audit-export-all"><Download className="size-4" />{L("تصدير كل النتائج", "Export all results")}</Button></div></form>
      <Note tone="info" className="mt-4"><p>{L("مرشح الإجراء يطابق بداية رمز الإجراء (مثال: request. لكل ما يخص الطلبات). «تصدير كل النتائج» يصدّر كل ما يطابق المرشحات حتى 5000 سجل.","The action filter matches the start of the action code (e.g. request. for everything about requests). «Export all results» exports everything matching the filters, up to 5,000 rows.")}</p></Note>
    </Section>
    <DataTable mobileCards data={query.data?.items} columns={columns} rowKey={(row) => row.id} isLoading={query.isLoading} error={query.error} onRetry={() => void query.refetch()} onRowClick={(row) => setExpandedId((current) => current === row.id ? null : row.id)} initialPageSize={pageSize} pageSizeOptions={[pageSize]} exportName="audit-current-page" empty={L("لا توجد سجلات مطابقة. جرّب إعادة تعيين المرشحات.", "No matching records. Try resetting the filters.")} toolbar={<span className="text-xs text-muted-foreground">{L("اضغط صفاً لعرض ما تغيّر قبل الإجراء وبعده.","Select a row to see what changed before and after.")}</span>} />
    {query.data && <ServerPager total={query.data.total} page={page} pageSize={pageSize} onPage={setPage} busy={query.isFetching} />}
    {expanded && <Section title={L("سجل التدقيق المفتوح", "Expanded audit record")} description={<>{auditActionLabel(expanded.action, L)} · <code dir="ltr">{expanded.action}</code></>} actions={<Button variant="outline" size="sm" onClick={() => setExpandedId(null)}>{L("إخفاء التفاصيل", "Hide details")}</Button>}><div className="grid gap-4 xl:grid-cols-2"><div className="min-w-0 space-y-2"><h3 className="text-sm font-semibold">{L("قبل", "Before")}</h3><JsonBlock value={expanded.before} /></div><div className="min-w-0 space-y-2"><h3 className="text-sm font-semibold">{L("بعد", "After")}</h3><JsonBlock value={expanded.after} /></div></div><p className="mt-4 text-xs text-muted-foreground">{L("معرّف الطلب بيانات فقط؛ لا تفترض أن للموظف صلاحية فتح صفحة الطلب دون عضوية أو ترخيص.","The request ID is data only; staff do not automatically have access to the request page without membership or authorization.")}</p></Section>}
  </div>;
}

export default function Audit() {
  return <CapGate cap="audit.view"><AuditContent /></CapGate>;
}
