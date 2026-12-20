import { useState } from "react";
import { Link } from "wouter";
import { Download, FileCheck2, ShieldCheck, Upload } from "lucide-react";
import { toast } from "sonner";
import { SettingsTabs } from "@/components/app/SettingsTabs";
import { useI18n } from "@/i18n";
import { useMe, providerBase } from "@/lib/me";
import { trpc } from "@/lib/trpc";
import { fmtDate } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { DataTable, type Column } from "@/components/app/DataTable";
import { DocumentStatusBadge, DOC_TYPES } from "./_shared";
import { EmptyState, ErrorState, Field, FileUploader, Note, Num, PageHeader, PageSkeleton, PrivacyNote, Section, SimpleSelect, StatusBadge, Tag, useNow } from "@/components/app/ui";

export default function Verification() {
  const { t, L, locale } = useI18n();
  const me = useMe();
  const utils = trpc.useUtils();
  const provider = me.data?.provider;
  const profile = trpc.provider.profile.useQuery(undefined, { enabled: Boolean(provider) });
  const docs = trpc.provider.docs.useQuery(undefined, { enabled: Boolean(provider) });
  const [docType, setDocType] = useState<(typeof DOC_TYPES)[number]>("trade_license");
  const [statusFilter, setStatusFilter] = useState("");
  const [typeFilter, setTypeFilter] = useState("");
  const now = useNow(60_000);
  const currentStatus = profile.data?.verificationStatus ?? provider?.verificationStatus;
  const typeLabel = (type: string) => ({
    trade_license: L("الرخصة التجارية", "Trade licence"), identity: L("الهوية / صلاحيات الممثل", "Identity / representative authority"), insurance: L("التأمين", "Insurance"), certification: L("شهادة مهنية أو فنية", "Professional or technical certification"), other: L("مستند آخر", "Other document"),
  })[type] ?? L("مستند", "Document");
  const statuses = [
    { status: "not_submitted", description: L("لم تُرفع مستندات كافية للمراجعة بعد. أكمل الملف وارفع المستندات المطلوبة.", "No documents have been submitted for review yet. Complete your profile and upload the required documents.") },
    { status: "pending", description: L("وصلت المستندات، وفريق labbio يراجعها يدوياً. لا تعني هذه الحالة الموافقة على العرض أو الترسية.", "Your documents were received and labbio staff are reviewing them manually. Pending review does not mean approved for quoting or award.") },
    { status: "verified", description: L("اعتُمد التوثيق. يظل الحساب خاضعاً لحالته النشطة وشروط الطلب والمناطق والتخصصات المسجلة.", "Verification is approved. Your account must also be active and match the request, service area and specialization.") },
    { status: "needs_information", description: L("يلزم تحديث أو استكمال بيانات. أضف المستندات الناقصة وعدّل تفاصيل النشاط؛ يعيد الفريق المراجعة بعد ذلك.", "Additional information or updated documents are required. Upload the missing evidence and correct your business details for staff to review again.") },
    { status: "rejected", description: L("لم يُقبل التوثيق في آخر مراجعة. راجع ملاحظة المراجعة وارفع مستندات صحيحة بديلة عند الحاجة.", "Verification was not approved in the latest review. Check the review note and upload corrected or replacement documents where needed.") },
    { status: "suspended", description: L("حساب التوثيق موقوف من الإدارة. لا يمكن تقديم العروض في هذه الحالة؛ لا يُرفع الإيقاف بمجرد رفع مستند جديد.", "The verification account is suspended by staff. You cannot quote in this state; uploading a new document alone does not remove the suspension.") },
    { status: "expired", description: L("انتهت صلاحية التوثيق أو انتهت مستندات مطلوبة. ارفع المستندات المجدّدة لمراجعة التجديد.", "Verification or a required document has expired. Upload renewed documents for a review of the renewal.") },
  ];
  const docColumns: Column<NonNullable<typeof docs.data>[number]>[] = [
    { key: "type", header: L("نوع المستند", "Document type"), searchValue: (doc) => typeLabel(doc.type), cell: (doc) => typeLabel(doc.type) },
    { key: "file", header: L("الملف الخاص", "Private file"), searchValue: (doc) => doc.displayName, cell: (doc) => <span className="inline-flex min-w-40 items-center gap-2"><FileCheck2 className="size-4 text-muted-foreground" aria-hidden /><span className="max-w-52 truncate"><Num>{doc.displayName}</Num></span></span> },
    { key: "status", header: t("a.status"), cell: (doc) => <DocumentStatusBadge status={doc.status} />, searchValue: (doc) => t(`st.verif.${doc.status}`) },
    { key: "notes", header: L("ملاحظة المراجعة", "Review note"), searchValue: (doc) => doc.reviewNote ?? "", cell: (doc) => <span className="inline-block max-w-sm whitespace-pre-wrap text-sm">{doc.reviewNote ?? "—"}</span> },
    {
      key: "expiry", header: L("الصلاحية", "Expiry"), sortValue: (doc) => doc.expiresAt ? new Date(doc.expiresAt).getTime() : null,
      cell: (doc) => { if (!doc.expiresAt) return <span className="text-muted-foreground">{L("لم تُحدَّد", "Not set")}</span>; const at = new Date(doc.expiresAt).getTime(); const warning = at <= now + 30 * 86400_000; const days = Math.ceil((at - now) / 86400_000); return <div className="min-w-32"><p className={warning ? "font-medium text-amber-700 dark:text-amber-300" : ""}>{fmtDate(doc.expiresAt, locale)}</p>{warning && <Tag tone="amber" className="mt-1">{at <= now ? L("منتهية", "Expired") : <>{L("تنتهي خلال", "Expires within")} <Num>{days}</Num> {t("u.days")}</>}</Tag>}</div>; },
    },
    { key: "created", header: L("تاريخ الرفع", "Uploaded"), cell: (doc) => fmtDate(doc.createdAt, locale), sortValue: (doc) => new Date(doc.createdAt).getTime() },
    { key: "download", header: t("a.download"), cell: (doc) => <Button variant="ghost" size="sm" asChild><a href={`/api/files/${doc.id}`} target="_blank" rel="noopener noreferrer"><Download className="size-4" aria-hidden />{t("a.download")}</a></Button> },
  ];
  const rows = (docs.data ?? []).filter((doc) => (!statusFilter || doc.status === statusFilter) && (!typeFilter || doc.type === typeFilter));

  if (!provider) return <><PageHeader title={t("nav.verification")} /><EmptyState title={t("onb.providerTitle")} action={<Button asChild><Link href={`${providerBase()}/profile`}>{t("nav.profile")}</Link></Button>} /></>;

  return (
    <div className="space-y-6">
      <SettingsTabs className="!mb-0" />
      <PageHeader title={t("nav.verification")} badge={<StatusBadge kind="verif" status={currentStatus} />} subtitle={L("أكمل بيانات النشاط وارفع المستندات الخاصة. يتولى فريق labbio المراجعة، ولا تُفعل الأهلية إلا بعد الاعتماد.", "Complete your business details and upload private documents. labbio staff review verification; quoting eligibility is enabled only after approval.")} actions={<Button asChild variant="outline"><Link href={`${providerBase()}/profile`}>{L("تعديل ملف النشاط", "Edit business profile")}</Link></Button>} />
      <PrivacyNote>{L("المستندات خاصة ولا تظهر للمشترين. تُخزَّن بإعدادات تخزين خاصة، ويمكن للمالك وفريق المراجعة المخوّل فقط الوصول إليها وفق صلاحيات الخادم.", "Documents are private and are not shown to buyers. Private storage and server-side permissions restrict access to the owner and authorized review staff.")}</PrivacyNote>
      <Note tone="warn" title={t("pv.verifiedOnly")}>{L("التوثيق شرط لتقديم العروض، وليس ضماناً للترسية. لا ترفع كلمة مرور أو بيانات دفع؛ ارفع الأدلة الخاصة بالتوثيق فقط.", "Verification is required to quote, but it does not guarantee an award. Do not upload passwords or payment credentials; upload verification evidence only.")}</Note>
      {profile.data?.verificationNote && <Note tone={currentStatus === "verified" ? "info" : "warn"} title={L("ملاحظة المراجعة الحالية", "Current review note")}>{profile.data.verificationNote}</Note>}
      {profile.error && <ErrorState error={profile.error} onRetry={() => void profile.refetch()} />}
      <Section title={L("المستندات المطلوبة للمراجعة", "Documents for review")} description={L("يحدد الفريق ما يلزم بحسب نوع النشاط والخدمات. هذه فئات المستندات، وليست قراءة آلية أو تحققاً فورياً.", "Staff determine what is needed for your business type and services. These are document categories, not automated checks or instant verification.")}>
        <div className="grid gap-3 sm:grid-cols-3">{[
          { type: "trade_license", description: L("رخصة النشاط سارية، مع الاسم القانوني والنشاط ورقم الترخيص. ارفع الصفحة التي تُظهر صلاحية الرخصة.", "Your valid business licence, showing legal name, activities and licence number. Upload the page that shows the licence validity.") },
          { type: "identity", description: L("هوية المالك أو الممثل المخوّل، وأي تفويض لازماً لإثبات صلاحية تمثيل النشاط.", "Identity of the owner or authorized representative, plus any authority needed to establish their right to represent the business.") },
          { type: "insurance", description: L("وثيقة التأمين اللازمة للخدمة أو النشاط عند طلبها، مع النطاق والصلاحية والجهة المؤمِّنة.", "Relevant insurance evidence when required for the service or business, showing coverage, expiry and insurer.") },
        ].map((requirement) => <div key={requirement.type} className="rounded-xl border border-border bg-muted/20 p-4"><ShieldCheck className="size-5 text-teal" aria-hidden /><h3 className="mt-3 text-sm font-semibold">{typeLabel(requirement.type)}</h3><p className="mt-2 text-sm leading-relaxed text-muted-foreground">{requirement.description}</p></div>)}</div>
      </Section>
      <Section title={L("ماذا تعني حالة التوثيق؟", "What does your verification status mean?")}><ol className="grid gap-3 sm:grid-cols-2">{statuses.map((entry) => <li key={entry.status} className={`rounded-xl border p-4 ${currentStatus === entry.status ? "border-teal bg-teal/5" : "border-border bg-card"}`}><StatusBadge kind="verif" status={entry.status} /><p className="mt-3 text-sm leading-relaxed text-muted-foreground">{entry.description}</p></li>)}</ol></Section>
      <Section title={L("رفع مستند للمراجعة", "Upload a document for review")} description={L("اختر نوع المستند ثم ارفعه. يُسجّل الرفع فوراً بصفته مستنداً قيد المراجعة؛ لا توجد خطوة إرسال منفصلة.", "Choose the document type and upload it. The upload is immediately recorded as pending review; there is no separate submit step.")}>
        <div className="mb-4 max-w-md"><Field label={L("نوع المستند", "Document type")} htmlFor="verification-doc-type" required><SimpleSelect id="verification-doc-type" value={docType} onChange={(v) => setDocType(v as typeof docType)} options={DOC_TYPES.map((type) => ({ value: type, label: typeLabel(type) }))} ariaLabel={L("نوع المستند المرفوع", "Uploaded document type")} /></Field></div>
        <FileUploader context="verification" docType={docType} value={[]} onChange={(files) => { if (files.length) { void Promise.all([utils.provider.docs.invalidate(), utils.provider.profile.invalidate(), utils.provider.dashboard.invalidate(), utils.me.bootstrap.invalidate()]); toast.success(L("استُلم المستند وأُضيف إلى المراجعة.", "Document received and added to the review.")); } }} accept=".pdf,.jpg,.jpeg,.png,.webp" multiple label={L("ارفع مستندات التوثيق الخاصة", "Upload private verification documents")} hint={L("PDF أو JPG أو PNG أو WEBP · حتى 10 م.ب لكل ملف · تخزين خاص", "PDF, JPG, PNG or WEBP · up to 10 MB per file · private storage")} />
        <p className="mt-3 text-xs text-muted-foreground">{L("تظهر المستندات المحفوظة في الجدول أدناه بأسماء الملفات الخاصة التي منحها الخادم. ارفع الملفات مباشرة؛ لا توجد مرحلة حفظ منفصلة ولا يوجد حذف محلي للمستندات.", "Saved documents appear in the table below under server-assigned private filenames. Uploads are stored directly; there is no separate save step or local document deletion.")}</p>
        <div className="mt-4 space-y-2"><Note tone="legal">{L("لم يُهيَّأ ماسح برمجيات خبيثة. لا تعني حالة الملف أنه خالٍ من البرمجيات الخبيثة، ولا تُقرأ المستندات تلقائياً بنظام OCR؛ يراجعها موظف بشرياً.", "No malware scanner is configured. A document's status is not a malware-clearance guarantee, and documents are not read with automated OCR; staff review them manually.")}</Note><Note tone="warn">{L("قد يلزم إعادة التوثيق بعد تغيير الاسم المعروض أو الاسم القانوني أو رقم الترخيص. غيّر التفاصيل من الملف وارفع المستندات المحدّثة.", "Changing your display name, legal name or licence number may require re-verification. Update the details in your profile and upload the updated documents.")}</Note></div>
      </Section>
      <Section title={L("مستنداتي الخاصة", "My private documents")} actions={<Button asChild variant="outline" size="sm"><Link href={`${providerBase()}/profile`}>{t("nav.profile")}</Link></Button>} description={L("تُعرض الأسماء التي منحها الخادم للملفات لحماية الخصوصية. لا تعني صلاحية المستند قبول النشاط كاملاً.", "Files are shown under server-assigned names to protect privacy. A document's status does not mean the whole business is approved.")}>
        <div className="mb-4 grid gap-3 sm:grid-cols-2"><SimpleSelect value={statusFilter} onChange={setStatusFilter} options={["pending", "approved", "rejected", "expired", "quarantined"].map((status) => ({ value: status, label: status === "approved" ? t("st.verif.verified") : status === "quarantined" ? L("معزول احترازياً", "Quarantined") : t(`st.verif.${status}`) }))} placeholder={L("كل حالات المستندات", "All document statuses")} ariaLabel={L("تصفية حالة المستند", "Filter document status")} /><SimpleSelect value={typeFilter} onChange={setTypeFilter} options={DOC_TYPES.map((type) => ({ value: type, label: typeLabel(type) }))} placeholder={L("كل أنواع المستندات", "All document types")} ariaLabel={L("تصفية نوع المستند", "Filter document type")} /></div>
        {docs.isLoading ? <PageSkeleton /> : docs.error ? <ErrorState error={docs.error} onRetry={() => void docs.refetch()} /> : <DataTable data={rows} columns={docColumns} rowKey={(doc) => doc.id} initialPageSize={25} searchPlaceholder={L("ابحث في المستندات", "Search documents")} exportName="provider-verification-documents" emptyTitle={L("لم ترفع مستندات بعد", "No documents uploaded yet")} empty={L("اختر نوع المستند وارفعه أعلاه. ستظهر المستندات هنا مع ملاحظات المراجعة والصلاحية عند توفرها.", "Choose a document type and upload it above. Documents will appear here with review notes and expiry when available.")} />}
      </Section>
      <Note tone="legal">{L("التوثيق لا يُشترى ولا يُمنح تلقائياً. لا تحتفظ labbio بالأموال ولا تصدر فاتورة ضريبية.", "Verification cannot be bought or granted automatically. labbio holds no funds and issues no tax invoice.")}</Note>
    </div>
  );
}
