import { useState } from "react";
import { useLocation } from "wouter";
import { ShieldCheck } from "lucide-react";
import { useI18n } from "@/i18n";
import { trpc } from "@/lib/trpc";
import { DataTable, type Column } from "@/components/app/DataTable";
import { ErrorState, Note, Num, PageHeader, SimpleSelect, StatusBadge } from "@/components/app/ui";
import { BusinessType, CapGate, ServerPager, compactTime, type VerificationRow } from "./_shared";

const STATUSES = ["pending", "needs_information", "verified", "rejected", "suspended", "expired"] as const;

function QueueContent() {
  const { t, L } = useI18n();
  const [, nav] = useLocation();
  const [status, setStatus] = useState<string>("pending");
  const [page, setPage] = useState(1);
  const pageSize = 20;
  const query = trpc.admin.verificationQueue.useQuery({ page, pageSize, status: status as typeof STATUSES[number] | "all" });
  const columns : Column<VerificationRow>[] = [
    { key: "provider", header: L("مزود الخدمة", "Provider"), cell: (r: VerificationRow) => <span className="font-semibold text-teal">{r.displayName}</span>, searchValue: (r: VerificationRow) => r.displayName, sortValue: (r: VerificationRow) => r.displayName },
    { key: "businessType", header: L("نوع النشاط", "Business type"), cell: (r: VerificationRow) => <BusinessType value={r.businessType} />, searchValue: (r: VerificationRow) => r.businessType },
    { key: "status", header: t("a.status"), cell: (r: VerificationRow) => <StatusBadge kind="verif" status={r.verificationStatus} />, searchValue: (r: VerificationRow) => r.verificationStatus, sortValue: (r: VerificationRow) => r.verificationStatus },
    { key: "created", header: L("تاريخ الإنشاء", "Created date"), cell: (r: VerificationRow) => compactTime(r.createdAt), csv: (r: VerificationRow) => new Date(r.createdAt).toISOString(), sortValue: (r: VerificationRow) => new Date(r.createdAt).getTime() },
    { key: "updated", header: L("آخر تحديث", "Last updated"), cell: (r: VerificationRow) => compactTime(r.updatedAt), csv: (r: VerificationRow) => new Date(r.updatedAt).toISOString(), sortValue: (r: VerificationRow) => new Date(r.updatedAt).getTime() },
    { key: "docs", header: L("المستندات", "Documents"), cell: (r: VerificationRow) => <span><Num>{r.docCounts.total}</Num> · {L("معلّق:", "Pending:")} <Num>{r.docCounts.pending}</Num></span>, searchValue: (r: VerificationRow) => `${r.docCounts.total}`, sortValue: (r: VerificationRow) => r.docCounts.total },
  ];
  return <div className="space-y-6">
    <PageHeader title={t("nav.verification")} subtitle={L("مراجعة بيانات المزودين والمستندات الخاصة بهم. لا تُكشف هذه البيانات للعملاء أو المنافسين.","Review provider profiles and their documents. These details are not exposed to buyers or competitors.")} badge={<ShieldCheck className="size-5 text-teal" />} />
    <Note tone="warn" title={L("ملفات بلا فحص برمجي للبرمجيات الخبيثة","Files without a malware scanner")}><p>{L("المستندات مخزنة بخصوصية، لكن لا يوجد ماسح برمجيات خبيثة مهيأ. افتح الملفات من رابط التنزيل المصرح به فقط.","Documents use private storage, but no malware scanner is configured. Open them only through the authorized download endpoint.")}</p></Note>
    <SimpleSelect value={status} onChange={(value) => { setStatus(value); setPage(1); }} options={[{ value: "all", label: L("كل الحالات", "All statuses") }, ...STATUSES.map((value) => ({ value, label: t(`st.verif.${value}`) }))]} ariaLabel={t("a.status")} className="sm:w-64" />
    {query.error && <ErrorState error={query.error} onRetry={() => void query.refetch()} />}
    <DataTable data={query.data?.items} columns={columns} rowKey={(r) => r.id} isLoading={query.isLoading} error={query.error} onRetry={() => void query.refetch()} onRowClick={(r) => nav(`/admin/verification/${r.id}`)} exportName="verification-queue-page" initialPageSize={pageSize} pageSizeOptions={[pageSize]} emptyTitle={t("a.noData")} empty={<div className="space-y-1"><p>{L("لا توجد ملفات بهذه الحالة.","No profiles match this status.")}</p><p>{L("اختر حالة أخرى أو عرض كل الحالات.","Choose another status or view all statuses.")}</p></div>} toolbar={<span className="text-xs text-muted-foreground">{L("اضغط صفاً لفتح الملف. التصدير للصفحة الحالية فقط.","Select a row to open the profile. Export includes the current page only.")}</span>} />
    {query.data && <ServerPager total={query.data.total} page={page} pageSize={pageSize} onPage={setPage} busy={query.isFetching} />}
    <Note tone="info"><p>{L("لا تعيد واجهة القائمة تاريخ تقديم منفصل أو مجالات الخدمات والتصنيفات. يُعرض تاريخ الإنشاء وآخر تحديث فقط؛ تُطلب هذه التفاصيل من الملف الشخصي المكتمل.","The queue API does not return a separate submission date, service areas, or categories. Only creation and last-update dates are shown; these details need the completed profile.")}</p></Note>
  </div>;
}

export default function VerificationQueue() {
  return <CapGate cap="verification.review"><QueueContent /></CapGate>;
}
