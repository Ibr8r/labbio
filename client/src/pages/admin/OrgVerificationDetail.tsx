import { useState } from "react";
import { FollowsCompany, SharedLicence } from "./SharedLicence";
import { dayToStored, uaeDay } from "@shared/dateOnly";
import { Link, useParams } from "wouter";
import { ArrowLeft, ShieldCheck } from "lucide-react";
import { toast } from "sonner";
import { useI18n } from "@/i18n";
import { trpc } from "@/lib/trpc";
import { errMsg, fmtDate } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { DataTable, type Column } from "@/components/app/DataTable";
import { StaffNotes } from "./StaffNotes";
import { ErrorState, Field, KV, Note, PageHeader, PageSkeleton, RefNo, Section, StatusBadge } from "@/components/app/ui";
import { CapGate, FileDownload, ReasonDialog, compactTime, docTypeLabel, DocExpiryField, useCan, type AdminOutputs, type AuditRow } from "./_shared";
import { auditActionLabel } from "./auditLabels";

type Detail = AdminOutputs["admin"]["orgVerificationDetail"];
type Document = Detail["documents"][number];
type Decision = "approve" | "reject" | "request_info" | "suspend" | "reinstate";
type DocumentDecision = "approved" | "rejected" | "quarantined";

/** Review of a company or merchant that has no provider profile: same documents, same decisions, as a provider review. */
const dateInput = (v: Date | string | null | undefined) => uaeDay(v);

function OrgVerificationContent() {
  const { id } = useParams<{ id: string }>();
  const { t, L, locale } = useI18n();
  const canAudit = useCan("audit.view");
  const utils = trpc.useUtils();
  const query = trpc.admin.orgVerificationDetail.useQuery({ orgId: id ?? "" }, { enabled: Boolean(id) });
  const history = trpc.admin.audit.useQuery({ page: 1, pageSize: 20, entityType: "organization", entityId: id }, { enabled: canAudit && Boolean(id) });
  const [dialog, setDialog] = useState<Decision | null>(null);
  const [reason, setReason] = useState("");
  const [licenceDate, setLicenceDate] = useState("");
  const [docDialog, setDocDialog] = useState<{ document: Document; decision: DocumentDecision } | null>(null);
  const [docNote, setDocNote] = useState("");
  const [docExpiry, setDocExpiry] = useState("");
  const refresh = () => Promise.all([utils.admin.orgVerificationDetail.invalidate({ orgId: id }), utils.admin.verificationQueue.invalidate(), utils.admin.dashboard.invalidate(), utils.admin.audit.invalidate(), utils.admin.organizations.invalidate()]);
  const decide = trpc.admin.setOrganizationStatus.useMutation({
    onSuccess: () => { toast.success(t("a.saved")); setDialog(null); setReason(""); void refresh(); },
    onError: (error) => toast.error(errMsg(error, t)),
  });
  const reviewDoc = trpc.admin.reviewDocument.useMutation({
    onSuccess: () => { toast.success(t("a.saved")); setDocDialog(null); setDocNote(""); void refresh(); },
    onError: (error) => toast.error(errMsg(error, t)),
  });

  if (!id) return <ErrorState title={L("ملف التوثيق غير موجود", "Verification profile not found")} />;
  if (query.isLoading) return <PageSkeleton />;
  if (query.error) return <ErrorState error={query.error} onRetry={() => void query.refetch()} />;
  if (!query.data) return null;
  const { org, managers, documents, linkedProviderId, sharedLicence, verificationSource } = query.data;
  const name = org.nameAr || org.name;
  const busy = decide.isPending || reviewDoc.isPending;
  // a company that is (or was) verified: approving means approving its renewed licence, with the date read on it
  const renewal = org.verificationStatus === "verified" || org.verificationStatus === "expired";
  const renewalWaiting = documents.some((d) => d.status === "pending");
  const typeLabel = { buyer_company: L("شركة مشترية", "Buyer company"), provider_company: L("شركة مزودة", "Provider company"), supplier: L("متجر / مورد", "Merchant / supplier") }[org.type];

  const docColumns: Column<Document>[] = [
    { key: "type", header: L("نوع المستند", "Document type"), cell: (r) => docTypeLabel(r.type, L) },
    { key: "file", header: L("الملف", "File"), cell: (r) => <FileDownload id={r.id} name={r.displayName} mime={r.mime} scanStatus={(r as { scanStatus?: string }).scanStatus} /> },
    { key: "status", header: t("a.status"), cell: (r) => <StatusBadge kind="verif" status={r.status === "approved" ? "verified" : r.status === "rejected" ? "rejected" : r.status === "expired" ? "expired" : "pending"} /> },
    { key: "uploaded", header: L("أُضيف", "Uploaded"), cell: (r) => compactTime(r.createdAt) },
    { key: "note", header: L("ملاحظة المراجعة", "Review note"), cell: (r) => <span className="whitespace-pre-wrap">{r.reviewNote ?? "—"}</span> },
    { key: "actions", header: t("a.actions"), cell: (r) => <div className="flex flex-wrap gap-1">
      <Button size="sm" variant="outline" disabled={busy} onClick={() => { setDocDialog({ document: r, decision: "approved" }); setDocExpiry(r.expiresAt ? new Date(r.expiresAt).toISOString().slice(0, 10) : ""); setDocNote(""); }}>{t("a.approve")}</Button>
      <Button size="sm" variant="outline" disabled={busy} onClick={() => { setDocDialog({ document: r, decision: "rejected" }); setDocNote(""); }}>{t("a.reject")}</Button>
      <Button size="sm" variant="ghost" disabled={busy} onClick={() => { setDocDialog({ document: r, decision: "quarantined" }); setDocNote(""); }}>{L("عزل", "Quarantine")}</Button>
    </div> },
  ];
  const historyColumns: Column<AuditRow>[] = [
    { key: "time", header: L("الوقت", "Time"), cell: (r) => compactTime(r.createdAt) },
    { key: "action", header: L("الإجراء", "Action"), cell: (r) => <span title={r.action}>{auditActionLabel(r.action, L)}</span> },
    { key: "reason", header: t("ad.reason"), cell: (r) => <span className="whitespace-pre-wrap">{r.reason ?? "—"}</span> },
  ];
  const titles: Record<Decision, string> = {
    approve: L("اعتماد توثيق المنشأة", "Approve company verification"),
    reject: L("رفض توثيق المنشأة", "Reject company verification"),
    request_info: L("طلب معلومات إضافية", "Request additional information"),
    suspend: L("إيقاف المنشأة", "Suspend company"),
    reinstate: L("إعادة تفعيل المنشأة", "Reinstate company"),
  };

  return <div className="space-y-6">
    <PageHeader title={L("مراجعة توثيق منشأة", "Review company verification")} subtitle={name} back={<Link href="/admin/verification" className="inline-flex items-center gap-2 text-sm text-teal"><ArrowLeft className="size-4 rtl:rotate-180" />{t("nav.verification")}</Link>} badge={<StatusBadge kind="verif" status={org.verificationStatus} />} />
    <SharedLicence items={sharedLicence} />
    <FollowsCompany source={verificationSource} />
    {linkedProviderId && <Note tone="info">{L("هذه المنشأة مرتبطة بملف مزود، ومراجعتها الأساسية من ملفه.", "This company is linked to a provider profile; its main review is on that profile.")} <Link href={`/admin/verification/${linkedProviderId}`} className="font-medium text-teal underline">{L("فتح ملف المزود", "Open the provider profile")}</Link></Note>}
    <div className="grid min-w-0 gap-6 xl:grid-cols-[1.6fr_1fr]">
      <Section title={L("بيانات المنشأة", "Company details")}><KV items={[
        { k: L("رقم الحساب", "Account no."), v: <RefNo no={org.orgNo} /> },
        { k: L("الاسم", "Name"), v: name },
        { k: L("الاسم القانوني", "Legal name"), v: org.legalName ?? "—" },
        { k: L("النوع", "Type"), v: typeLabel },
        { k: L("رقم الرخصة", "Licence number"), v: org.licenseNo ?? "—" },
        { k: L("جهة إصدار الرخصة", "Licensing authority"), v: org.licenseAuthority ?? "—" },
        { k: L("انتهاء الرخصة", "Licence expiry"), v: org.licenseExpiresAt ? fmtDate(dayToStored(org.licenseExpiresAt), locale) : "—" },
        { k: L("الرقم الضريبي", "Tax registration"), v: org.taxRegNo ?? "—" },
        { k: L("الإمارة / المدينة", "Emirate / city"), v: [org.emirateCode, org.city].filter(Boolean).join(" · ") || "—" },
        { k: L("حالة المنشأة", "Company status"), v: org.status === "active" ? L("نشطة", "Active") : L("موقوفة", "Suspended") },
        { k: L("ملاحظة الحالة", "Status note"), v: <span className="whitespace-pre-wrap">{org.verificationNote ?? "—"}</span> },
      ]} /></Section>
      <Section title={L("المسؤولون", "People in charge")}>
        {managers.length ? <ul className="space-y-2 text-sm">{managers.map((m) => <li key={m.userId}><span className="font-medium">{m.name ?? "—"}</span> · {m.role === "owner" ? L("المالك", "Owner") : L("مدير", "Manager")}{m.email && <span className="block text-xs text-muted-foreground" dir="ltr">{m.email}</span>}</li>)}</ul> : <p className="text-sm text-muted-foreground">—</p>}
        <p className="mt-3 text-xs text-muted-foreground">{L("أُنشئت", "Created")} {compactTime(org.createdAt)}</p>
      </Section>
    </div>
    <Section title={L("المستندات المرفقة", "Submitted documents")} description={L("تنزيل الملفات مسموح لدور مراجع التوثيق ويُسجَّل في التدقيق.", "Download is authorized for the verification reviewer and recorded in audit.")}>
      <DataTable data={documents} columns={docColumns} rowKey={(r) => r.id} initialPageSize={10} exportName="org-verification-documents" empty={L("لم يُرفع أي مستند لهذه المنشأة.", "No documents have been uploaded for this company.")} />
    </Section>
    <Section title={L("ملاحظات الفريق", "Staff notes")}><StaffNotes entityType="organization" entityId={org.id} /></Section>
    <Section title={L("قرار التوثيق", "Verification decision")} description={L("كل قرار يُسجَّل في التدقيق ويصل إشعار به لمالك المنشأة.", "Every decision is audited and the company owner is notified.")}>
      <div className="flex flex-wrap gap-2" data-testid="org-verification-actions">
        {!verificationSource && <>
        <Button data-testid="approve-org" disabled={busy || (org.verificationStatus === "verified" && !renewalWaiting)} onClick={() => { setDialog("approve"); setLicenceDate(renewal ? "" : dateInput(org.licenseExpiresAt)); setReason(renewal ? L("روجعت الرخصة المجدّدة واعتُمدت.", "Renewed licence reviewed and approved.") : L("روجعت المستندات واعتُمدت.", "Documents reviewed and approved.")); }}><ShieldCheck className="size-4" />{renewal ? L("اعتماد التجديد", "Approve renewal") : L("اعتماد التوثيق", "Approve verification")}</Button>
        <Button variant="outline" disabled={busy} onClick={() => { setDialog("reject"); setReason(""); }}>{t("a.reject")}</Button>
        <Button variant="outline" disabled={busy} onClick={() => { setDialog("request_info"); setReason(""); }}>{L("طلب معلومات إضافية", "Request information")}</Button>
        </>}
        <Button variant="destructive" disabled={busy || org.status === "suspended"} onClick={() => { setDialog("suspend"); setReason(""); }}>{L("إيقاف المنشأة", "Suspend company")}</Button>
        <Button variant="outline" disabled={busy || org.status === "active"} onClick={() => { setDialog("reinstate"); setReason(""); }}>{L("إعادة تفعيل", "Reinstate")}</Button>
      </div>
      <Note tone="warn" className="mt-4"><p>{L("الاعتماد يعتمد المستندات التي بانتظار المراجعة، والرفض يرفضها. المستندات المعزولة أو المرفوضة سابقاً لا تتغير.", "Approval approves documents awaiting review, rejection rejects them. Documents already quarantined or rejected stay as they are.")}</p></Note>
    </Section>
    {canAudit && <Section title={L("سجل المراجعات السابقة", "Previous review history")}>
      <DataTable data={history.data?.items} columns={historyColumns} rowKey={(r) => r.id} isLoading={history.isLoading} error={history.error} onRetry={() => void history.refetch()} initialPageSize={10} exportName="org-verification-history" empty={L("لا توجد مراجعات مسجلة.", "No previous reviews are recorded.")} />
    </Section>}
    <ReasonDialog open={Boolean(dialog)} onOpenChange={(open) => { if (!open && !decide.isPending) setDialog(null); }} title={dialog === "approve" && renewal ? L("اعتماد تجديد الرخصة", "Approve licence renewal") : dialog ? titles[dialog] : ""} description={name} reason={reason} setReason={setReason} pending={decide.isPending} destructive={dialog === "reject" || dialog === "suspend"} confirmLabel={t("a.confirm")} onConfirm={() => { if (!dialog) return; if (reason.trim().length < 3) { toast.error(L("أدخل سبباً صالحاً.", "Enter a valid reason.")); return; } if (dialog === "approve" && renewal && !licenceDate) { toast.error(L("أدخل تاريخ انتهاء الرخصة المجدّدة.", "Enter the renewed licence's expiry date.")); return; } decide.mutate({ orgId: org.id, decision: dialog, reason: reason.trim(), ...(dialog === "approve" && licenceDate ? { licenseExpiresAt: dayToStored(licenceDate) } : {}) }); }}>
      {dialog === "approve" && <Field label={renewal ? L("تاريخ انتهاء الرخصة المجدّدة", "Renewed licence expiry date") : L("تاريخ انتهاء الرخصة", "Licence expiry date")} htmlFor="org-approve-lic-exp" required={renewal} hint={renewal ? L("كما يظهر في الرخصة المجدّدة. يُحدَّث للشركة وللحسابات المفتوحة منها، ولا يستطيع العميل تغييره بعد ذلك.", "As shown on the renewed licence. It is set for the company and the accounts opened from it; the customer cannot change it afterwards.") : L("تحقق منه مقابل الرخصة المرفوعة، وعدّله إن اختلف.", "Check it against the uploaded licence and correct it if it differs.")}>
        <Input id="org-approve-lic-exp" type="date" dir="ltr" className="text-start" value={licenceDate} onChange={(e) => setLicenceDate(e.target.value)} />
      </Field>}
    </ReasonDialog>
    <ReasonDialog open={Boolean(docDialog)} onOpenChange={(open) => { if (!open && !reviewDoc.isPending) setDocDialog(null); }} title={docDialog ? (docDialog.decision === "approved" ? L("اعتماد المستند", "Approve document") : docDialog.decision === "rejected" ? L("رفض المستند", "Reject document") : L("عزل المستند", "Quarantine document")) : ""} description={docDialog ? docTypeLabel(docDialog.document.type, L) : undefined} required={docDialog?.decision !== "approved"} max={500} reason={docNote} setReason={setDocNote} pending={reviewDoc.isPending} destructive={docDialog?.decision !== "approved"} confirmLabel={t("a.confirm")} onConfirm={() => { if (!docDialog) return; if (docDialog.decision !== "approved" && docNote.trim().length < 3) { toast.error(L("أدخل سبباً صالحاً.", "Enter a valid reason.")); return; } reviewDoc.mutate({ documentId: docDialog.document.id, decision: docDialog.decision, note: docNote.trim() || undefined, expiresOn: docDialog.decision === "approved" && docExpiry ? docExpiry : undefined }); }}>
      {docDialog?.decision === "approved" && <DocExpiryField type={docDialog.document.type} value={docExpiry} onChange={setDocExpiry} id="org-doc-expiry" />}
      {docDialog?.decision === "approved" && <Field label={L("ملاحظة المراجعة", "Review note")} htmlFor="org-doc-note" hint={t("a.optional")}><Input id="org-doc-note" value={docNote} maxLength={500} onChange={(e) => setDocNote(e.target.value)} /></Field>}
    </ReasonDialog>
  </div>;
}

export default function OrgVerificationDetail() {
  return <CapGate cap="verification.review"><OrgVerificationContent /></CapGate>;
}
