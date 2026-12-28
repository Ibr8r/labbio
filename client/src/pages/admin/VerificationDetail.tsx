import { useState } from "react";
import { FollowsCompany, SharedLicence } from "./SharedLicence";
import { Link, useParams } from "wouter";
import { ArrowLeft, CheckCircle2, FileCheck2, ShieldCheck } from "lucide-react";
import { toast } from "sonner";
import { useI18n } from "@/i18n";
import { trpc } from "@/lib/trpc";
import { errMsg } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { DataTable, type Column } from "@/components/app/DataTable";
import { ConfirmDialog, ErrorState, Field, KV, Note, Num, PageHeader, PageSkeleton, RefNo, Section, Spinner, StatusBadge, Tag } from "@/components/app/ui";
import { BusinessType, CapGate, FileDownload, ReasonDialog, compactTime, docTypeLabel, DocExpiryField, useCan, type AdminOutputs, type AuditRow } from "./_shared";
import { auditActionLabel } from "./auditLabels";

type Detail = AdminOutputs["admin"]["verificationDetail"];
type Document = Detail["documents"][number];
type Decision = "approve" | "reject" | "needs_information" | "suspend" | "reinstate";
type DocumentDecision = "approved" | "rejected" | "quarantined";

function VerificationDetailContent() {
  const { id } = useParams<{ id: string }>();
  const { t, L } = useI18n();
  const canAudit = useCan("audit.view");
  const utils = trpc.useUtils();
  const query = trpc.admin.verificationDetail.useQuery({ providerId: id ?? "" }, { enabled: Boolean(id) });
  const history = trpc.admin.audit.useQuery({ page: 1, pageSize: 20, entityType: "provider_profile", entityId: id }, { enabled: canAudit && Boolean(id) });
  const [dialog, setDialog] = useState<{ decision: Decision } | null>(null);
  const [note, setNote] = useState("");
  const [months, setMonths] = useState("12");
  const [documentDialog, setDocumentDialog] = useState<{ document: Document; decision: DocumentDecision } | null>(null);
  const [documentNote, setDocumentNote] = useState("");
  const [documentExpiry, setDocumentExpiry] = useState("");
  const review = trpc.admin.reviewVerification.useMutation({
    onSuccess: () => { toast.success(t("a.saved")); setDialog(null); setNote(""); void utils.admin.verificationDetail.invalidate({ providerId: id }); void utils.admin.verificationQueue.invalidate(); void utils.admin.dashboard.invalidate(); void utils.admin.audit.invalidate(); },
    onError: (error) => toast.error(errMsg(error, t)),
  });
  const documentReview = trpc.admin.reviewDocument.useMutation({
    onSuccess: () => { toast.success(t("a.saved")); setDocumentDialog(null); setDocumentNote(""); void utils.admin.verificationDetail.invalidate({ providerId: id }); void utils.admin.verificationQueue.invalidate(); void utils.admin.audit.invalidate(); void utils.admin.dashboard.invalidate(); },
    onError: (error) => toast.error(errMsg(error, t)),
  });
  const detail = query.data;
  const historyColumns : Column<AuditRow>[] = [
    { key: "time", header: L("الوقت", "Time"), cell: (r: AuditRow) => compactTime(r.createdAt) },
    { key: "action", header: L("الإجراء", "Action"), cell: (r: AuditRow) => <span title={r.action}>{auditActionLabel(r.action, L)}</span> },
    { key: "actor", header: L("منفّذ الإجراء", "Actor"), cell: (r: AuditRow) => <span><Num>{r.actorUserId ?? "—"}</Num> · {r.actorRole ?? "—"}</span> },
    { key: "reason", header: t("ad.reason"), cell: (r: AuditRow) => <span className="whitespace-pre-wrap">{r.reason ?? "—"}</span> },
  ];
  const documentColumns : Column<Document>[] = [
    { key: "type", header: L("نوع المستند", "Document type"), cell: (r: Document) => docTypeLabel(r.type, L) },
    { key: "file", header: L("الملف", "File"), cell: (r: Document) => <FileDownload id={r.id} name={r.displayName} mime={r.mime} scanStatus={(r as { scanStatus?: string }).scanStatus} /> },
    { key: "status", header: t("a.status"), cell: (r: Document) => <StatusBadge kind="verif" status={r.status === "approved" ? "verified" : r.status === "rejected" ? "rejected" : r.status === "expired" ? "expired" : "pending"} /> },
    { key: "expires", header: L("انتهاء الصلاحية", "Expiry date"), cell: (r: Document) => compactTime(r.expiresAt) },
    { key: "uploaded", header: L("أُضيف", "Uploaded"), cell: (r: Document) => compactTime(r.createdAt) },
    { key: "reviewed", header: L("روجع", "Reviewed"), cell: (r: Document) => compactTime(r.reviewedAt) },
    { key: "note", header: L("ملاحظة المراجعة", "Review note"), cell: (r: Document) => <span className="whitespace-pre-wrap">{r.reviewNote ?? "—"}</span> },
    { key: "actions", header: t("a.actions"), cell: (r: Document) => <div className="flex flex-wrap gap-1"><Button size="sm" variant="outline" disabled={documentReview.isPending} onClick={() => { setDocumentDialog({ document: r, decision: "approved" }); setDocumentNote(""); setDocumentExpiry(r.expiresAt ? new Date(r.expiresAt).toISOString().slice(0, 10) : ""); }}>{t("a.approve")}</Button><Button size="sm" variant="outline" disabled={documentReview.isPending} onClick={() => { setDocumentDialog({ document: r, decision: "rejected" }); setDocumentNote(""); }}>{t("a.reject")}</Button><Button size="sm" variant="destructive" disabled={documentReview.isPending} onClick={() => { setDocumentDialog({ document: r, decision: "quarantined" }); setDocumentNote(""); }}>{L("عزل","Quarantine")}</Button></div> },
  ];

  if (!id) return <ErrorState title={L("ملف التوثيق غير موجود","Verification profile not found")} />;
  if (query.isLoading) return <PageSkeleton />;
  if (query.error) return <ErrorState error={query.error} onRetry={() => void query.refetch()} />;
  if (!detail) return <ErrorState title={L("لم يُعثر على ملف التوثيق","Verification profile not found")} onRetry={() => void query.refetch()} />;
  const provider = detail.provider;
  const busy = review.isPending || documentReview.isPending;
  const reasonRequired = dialog?.decision !== "approve";
  const monthsNumber = Number(months);
  const monthsValid = Number.isInteger(monthsNumber) && monthsNumber >= 1 && monthsNumber <= 60;

  return <div className="space-y-6">
    <PageHeader title={L("مراجعة ملف التوثيق","Review verification profile")} subtitle={provider.displayName} back={<Link href="/admin/verification" className="inline-flex items-center gap-2 text-sm text-teal"><ArrowLeft className="size-4 rtl:rotate-180" />{t("nav.verification")}</Link>} badge={<StatusBadge kind="verif" status={provider.verificationStatus} />} actions={<Button variant="outline" disabled={query.isFetching || busy} onClick={() => void query.refetch()}>{t("a.retry")}</Button>} />
    <SharedLicence items={query.data?.sharedLicence} />
    <FollowsCompany source={query.data?.verificationSource} />
    <Note tone="warn" title={L("بيانات خاصة بالمراجعة","Private review data")}><p>{L("هذه البيانات للتوثيق الإداري فقط، وليست إذناً بكشف الهوية للمشتري قبل الترسية. الملفات بلا فحص برمجيات خبيثة.","This information is for administrative verification only, not permission to reveal identity to a buyer before award. Files have no malware scanner.")}</p></Note>
    <div className="grid min-w-0 gap-6 xl:grid-cols-[1.6fr_1fr]">
      <Section title={L("ملف مزود الخدمة","Provider profile")}><KV items={[
        { k: L("رقم حساب المزوّد","Provider account no."), v: <RefNo no={provider.providerNo} /> },
        { k: L("الاسم المعروض","Display name"), v: provider.displayName },
        { k: L("الاسم القانوني","Legal name"), v: provider.legalName ?? "—" },
        { k: L("نوع النشاط","Business type"), v: <BusinessType value={provider.businessType} /> },
        { k: L("حالة الحساب","Account status"), v: provider.status === "active" ? L("نشط","Active") : L("موقوف","Suspended") },
        { k: L("حالة التوثيق","Verification status"), v: <StatusBadge kind="verif" status={provider.verificationStatus} /> },
        { k: L("انتهاء التوثيق","Verification expiry"), v: compactTime(provider.verificationExpiresAt) },
        { k: L("ملاحظة الحالة","Status note"), v: <span className="whitespace-pre-wrap">{provider.verificationNote ?? "—"}</span> },
        { k: L("رقم الرخصة","Licence number"), v: provider.licenseNo ?? "—" },
        { k: L("جهة إصدار الرخصة","Licensing authority"), v: provider.licenseAuthority ?? "—" },
        { k: L("سنوات الخبرة","Experience (years)"), v: <Num>{provider.experienceYears}</Num> },
        { k: L("نبذة المزود","Provider biography"), v: <span className="whitespace-pre-wrap">{provider.bio ?? "—"}</span> },
        { k: L("العنوان التعريفي","Headline"), v: provider.headline ?? "—" },
      ]} /></Section>
      <Section title={L("حساب المستخدم","User account")}><KV items={[
        { k: L("رقم الحساب","Account no."), v: <RefNo no={detail.user?.accountNo} /> },
        { k: L("الاسم","Name"), v: detail.user?.name ?? "—" },
        { k: L("البريد الإلكتروني","Email"), v: detail.user?.email ? <span dir="ltr">{detail.user.email}</span> : "—" },
        { k: L("حالة الحساب","Account status"), v: detail.user ? (detail.user.status === "active" ? L("نشط","Active") : detail.user.status === "suspended" ? L("موقوف","Suspended") : L("مغلق","Closed")) : "—" },
        { k: L("أُنشئ","Created"), v: compactTime(detail.user?.createdAt) },
        { k: L("المنظمة","Organization"), v: detail.org?.name ?? L("لا توجد منظمة مرتبطة","No linked organization") },
      ]} /></Section>
    </div>
    {detail.org && <Section title={L("معلومات المنظمة","Organization information")}><KV items={[
      { k: L("رقم الحساب","Account no."), v: <RefNo no={detail.org.orgNo} /> }, { k: L("الاسم","Name"), v: detail.org.name }, { k: L("الاسم القانوني","Legal name"), v: detail.org.legalName ?? "—" },
      { k: L("النوع","Type"), v: detail.org.type === "buyer_company" ? L("شركة مشترية","Buyer company") : detail.org.type === "provider_company" ? L("شركة مزودة","Provider company") : L("مورد","Supplier") },
      { k: L("البلد","Country"), v: detail.org.countryCode }, { k: L("الرقم الضريبي","Tax registration"), v: detail.org.taxRegNo ?? "—" },
      { k: L("حالة المنظمة","Organization status"), v: detail.org.status === "active" ? L("نشطة","Active") : L("موقوفة","Suspended") },
      { k: L("حالة توثيق المنظمة","Organization verification"), v: <StatusBadge kind="verif" status={detail.org.verificationStatus} /> },
    ]} /></Section>}
    <Section title={L("دليل المراجعة","Review checklist")} description={L("قائمة إرشادية، وليست تأكيداً بأن الملف مطابق أو مكتمل.","A guide only, not a claim that the profile is compliant or complete.")}><ul className="space-y-3 text-sm">
      <li className="flex gap-3"><CheckCircle2 className="mt-0.5 size-4 shrink-0 text-teal" /><span>{L("تحقق من صلاحية الرخصة التجارية والتاريخ الظاهر عليها ومطابقة النشاط.","Check trade-licence validity, the dates shown on it, and that the activity matches.")}</span></li>
      <li className="flex gap-3"><CheckCircle2 className="mt-0.5 size-4 shrink-0 text-teal" /><span>{L("طابق الاسم القانوني في المستند مع الملف؛ سجّل أي اختلاف في سبب القرار.","Match the document's legal name to the profile; record any discrepancy in the decision reason.")}</span></li>
      <li className="flex gap-3"><CheckCircle2 className="mt-0.5 size-4 shrink-0 text-teal" /><span>{L("راجع وثائق التأمين إن وُجدت، وشروطها وحدودها وتواريخها.","Review insurance documents where supplied, including coverage, limits, and dates.")}</span></li>
      <li className="flex gap-3"><CheckCircle2 className="mt-0.5 size-4 shrink-0 text-teal" /><span>{L("راجع إثبات الهوية وشهادات التخصص عند توفرها؛ لا تستنتج مطابقة غير مثبتة.","Review identity and specialist certifications where supplied; do not infer unproven compliance.")}</span></li>
      <li className="flex gap-3"><CheckCircle2 className="mt-0.5 size-4 shrink-0 text-teal" /><span>{L("التصنيفات والمناطق ليست ضمن بيانات تفاصيل التوثيق الحالية؛ راجع الملف الأصلي لدى المزود قبل اكتمال المراجعة.","Categories and areas are not included in the current verification-detail response. Check the provider's original profile before completing review.")}</span></li>
    </ul></Section>
    <Section title={L("المستندات المرفقة","Submitted documents")} description={<>{L("تنزيل الملفات مسموح لدور مراجع التوثيق ويُسجَّل في التدقيق.","Download is authorized for the verification reviewer and recorded in audit.")}</>}>
      <DataTable data={detail.documents} columns={documentColumns} rowKey={(r) => r.id} initialPageSize={10} exportName="verification-documents" empty={L("لم يُرفع أي مستند لهذا الملف.","No documents have been uploaded for this profile.")} />
      <p className="mt-3 text-xs text-muted-foreground">{L("بصمة SHA-256 تُعرض كبيانات فقط إن أعادها الخادم؛ لا يتوفر فحص برمجيات خبيثة.","SHA-256 is shown only as returned server data; no malware scan is available.")}</p>
    </Section>
    <Section title={L("قرار التوثيق","Verification decision")} description={L("كل قرار حساس يلزمه تأكيد. الرفض وطلب المعلومات والإيقاف وإعادة التفعيل تتطلب سبباً، وسيُحفظ في سجل التدقيق.","Every sensitive decision needs confirmation. Rejection, information requests, suspension, and reinstatement require a reason saved in audit.")}>
      <div className="flex flex-wrap gap-2">
        {!query.data?.verificationSource && <>
        <Button disabled={busy || provider.verificationStatus === "verified"} title={provider.verificationStatus === "verified" ? L("الملف موثّق بالفعل.","This profile is already verified.") : undefined} onClick={() => { setDialog({ decision: "approve" }); setNote(""); setMonths("12"); }}><ShieldCheck className="size-4" />{L("اعتماد التوثيق","Approve verification")}</Button>
        <Button variant="outline" disabled={busy} onClick={() => { setDialog({ decision: "reject" }); setNote(""); }}>{t("a.reject")}</Button>
        <Button variant="outline" disabled={busy} onClick={() => { setDialog({ decision: "needs_information" }); setNote(""); }}>{L("طلب معلومات إضافية","Request information")}</Button>
        </>}
        <Button variant="destructive" disabled={busy || provider.status === "suspended"} title={provider.status === "suspended" ? L("حساب المزود موقوف بالفعل.","The provider account is already suspended.") : undefined} onClick={() => { setDialog({ decision: "suspend" }); setNote(""); }}>{L("إيقاف المزود","Suspend provider")}</Button>
        <Button variant="outline" disabled={busy || provider.status === "active"} title={provider.status === "active" ? L("حساب المزود نشط بالفعل.","The provider account is already active.") : undefined} onClick={() => { setDialog({ decision: "reinstate" }); setNote(""); setMonths("12"); }}>{L("إعادة تفعيل المزود","Reinstate provider")}</Button>
      </div>
      <Note tone="warn" className="mt-4"><p>{L("قبول الملف الشخصي يعتمد مستندات قيد المراجعة المعتمدة، لكنه لا يعتمد تلقائياً مستندات سبق رفضها أو عزلها. المزود ليس مؤهلاً تلقائياً لكل خدمة منظمة.","Approving the profile approves pending documents, but does not automatically approve documents previously rejected or quarantined. It does not automatically qualify the provider for every regulated service.")}</p></Note>
    </Section>
    <Section title={L("سجل المراجعات السابقة","Previous review history")} actions={canAudit && <Button variant="outline" size="sm" disabled={history.isFetching} onClick={() => void history.refetch()}>{t("a.retry")}</Button>}>
      {canAudit ? <DataTable data={history.data?.items} columns={historyColumns} rowKey={(r) => r.id} isLoading={history.isLoading} error={history.error} onRetry={() => void history.refetch()} initialPageSize={10} exportName="verification-review-history" empty={L("لا توجد مراجعات مسجلة لهذا الملف.","No previous reviews are recorded.")} /> : <p className="text-sm text-muted-foreground">{L("دور موظفك لا يسمح بعرض سجل التدقيق.","Your staff role cannot view the audit log.")}</p>}
      {history.data && <p className="mt-3 text-xs text-muted-foreground">{L("آخر 20 سجل تدقيق للملف الشخصي، بما فيها تحديثات أخرى مرتبطة به.","The latest 20 audit records for this profile, including related updates.")}</p>}
    </Section>
    <ReasonDialog open={Boolean(dialog)} onOpenChange={(open) => { if (!open && !review.isPending) setDialog(null); }} title={dialog ? { approve: L("اعتماد ملف التوثيق","Approve verification profile"), reject: L("رفض ملف التوثيق","Reject verification profile"), needs_information: L("طلب معلومات إضافية","Request additional information"), suspend: L("إيقاف حساب المزود","Suspend provider account"), reinstate: L("إعادة تفعيل المزود","Reinstate provider") }[dialog.decision] : ""} description={provider.displayName} required={reasonRequired} max={1000} reason={note} setReason={setNote} pending={review.isPending} destructive={dialog?.decision === "reject" || dialog?.decision === "suspend"} confirmLabel={t("a.confirm")} onConfirm={() => { if (!dialog || review.isPending) return; if (reasonRequired && note.trim().length < 3) { toast.error(L("أدخل سبباً صالحاً.","Enter a valid reason.")); return; } if ((dialog.decision === "approve" || dialog.decision === "reinstate") && !monthsValid) { toast.error(L("أدخل عدد أشهر صحيحاً.","Enter a valid number of months.")); return; } review.mutate({ providerId: provider.id, decision: dialog.decision, note: note.trim(), validMonths: dialog.decision === "approve" || dialog.decision === "reinstate" ? monthsNumber : 12 }); }}>
      <Field label={L("ملاحظة للمزود","Note to the provider")} required={reasonRequired} htmlFor="verification-decision-note" error={reasonRequired && note.length > 0 && note.trim().length < 3 ? L("أدخل 3 أحرف على الأقل.","Enter at least 3 characters.") : null} hint={reasonRequired ? t("ad.reason") : t("a.optional")}><textarea id="verification-decision-note" value={note} onChange={(e) => setNote(e.target.value)} maxLength={1000} className="min-h-24 w-full rounded-md border border-input bg-card px-3 py-2 text-sm" disabled={review.isPending} /></Field>
      {(dialog?.decision === "approve" || dialog?.decision === "reinstate") && <Field label={L("مدة الصلاحية بالأشهر","Validity in months")} required htmlFor="verification-validity-months" hint={<>{L("يُحسب تاريخ الانتهاء على الخادم بإضافة","Expiry is calculated by the server by adding")} <Num>{monthsValid ? monthsNumber : 0}</Num> {L("× 30 يوماً إلى وقت المراجعة؛ ليس إدخال تاريخ انتهاء حر.","× 30 days to the review time; there is no arbitrary expiry-date input.")}</>} error={!monthsValid ? L("أدخل عدداً صحيحاً من 1 إلى 60.","Enter a whole number from 1 to 60.") : null}><Input id="verification-validity-months" type="number" min={1} max={60} step={1} value={months} onChange={(e) => setMonths(e.target.value)} disabled={review.isPending} /></Field>}
    </ReasonDialog>
    <ReasonDialog open={Boolean(documentDialog)} onOpenChange={(open) => { if (!open && !documentReview.isPending) setDocumentDialog(null); }} title={documentDialog ? (documentDialog.decision === "approved" ? L("اعتماد المستند","Approve document") : documentDialog.decision === "rejected" ? L("رفض المستند","Reject document") : L("عزل المستند","Quarantine document")) : ""} description={documentDialog?.document.displayName} required={documentDialog?.decision !== "approved"} min={1} max={500} reason={documentNote} setReason={setDocumentNote} pending={documentReview.isPending} destructive={documentDialog?.decision !== "approved"} onConfirm={() => { if (documentDialog && !documentReview.isPending && (documentDialog.decision === "approved" || documentNote.trim())) documentReview.mutate({ documentId: documentDialog.document.id, decision: documentDialog.decision, note: documentNote.trim(), expiresOn: documentDialog.decision === "approved" && documentExpiry ? documentExpiry : undefined }); }}>
      {documentDialog?.decision === "approved" && <DocExpiryField type={documentDialog.document.type} value={documentExpiry} onChange={setDocumentExpiry} id="document-expiry" />}
      {documentDialog?.decision === "approved" && <Field label={L("ملاحظة المراجعة","Review note")} htmlFor="document-review-note" hint={t("a.optional")}><Input id="document-review-note" value={documentNote} maxLength={500} onChange={(e) => setDocumentNote(e.target.value)} disabled={documentReview.isPending} /></Field>}
      {documentDialog?.decision === "quarantined" && <Note tone="warn">{L("العزل يمنع تنزيل المستند من مسار التنزيل العادي. راجع سبب القرار واحفظه.","Quarantine blocks the normal download route. Record the reason for the decision.")}</Note>}
    </ReasonDialog>
  </div>;
}

export default function VerificationDetail() {
  return <CapGate cap="verification.review"><VerificationDetailContent /></CapGate>;
}
