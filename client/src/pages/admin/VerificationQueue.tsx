import { useState } from "react";
import { useLocation } from "wouter";
import { ShieldCheck } from "lucide-react";
import { useI18n } from "@/i18n";
import { trpc } from "@/lib/trpc";
import { Input } from "@/components/ui/input";
import { DataTable, type Column } from "@/components/app/DataTable";
import { ErrorState, Note, Num, PageHeader, SimpleSelect, StatusBadge } from "@/components/app/ui";
import { CapGate, ServerPager, accountTypeLabel, compactTime, type VerificationRow } from "./_shared";

const STATUSES = ["pending", "needs_information", "verified", "rejected", "suspended", "expired", "not_submitted"] as const;
const SUBJECTS = ["all", "provider", "organization"] as const;

/** Every account that sends verification documents: providers (with their linked company) and companies or merchants reviewed on their own. */
function QueueContent() {
  const { t, L } = useI18n();
  const [, nav] = useLocation();
  const [status, setStatus] = useState<string>("pending");
  const [subject, setSubject] = useState<(typeof SUBJECTS)[number]>("all");
  const [q, setQ] = useState("");
  const [page, setPage] = useState(1);
  const pageSize = 20;
  const query = trpc.admin.verificationQueue.useQuery({ page, pageSize, status: status as typeof STATUSES[number] | "all", subject, q: q.trim() || undefined });
  const columns: Column<VerificationRow>[] = [
    { key: "name", header: L("الحساب", "Account"), cell: (r) => <span className="font-semibold text-teal">{r.displayName}</span>, searchValue: (r) => r.displayName, sortValue: (r) => r.displayName },
    { key: "type", header: L("نوع الحساب", "Account type"), cell: (r) => accountTypeLabel(r.accountType, L), searchValue: (r) => accountTypeLabel(r.accountType, L) },
    { key: "status", header: t("a.status"), cell: (r) => <StatusBadge kind="verif" status={r.verificationStatus} />, searchValue: (r) => r.verificationStatus, sortValue: (r) => r.verificationStatus },
    { key: "docs", header: L("المستندات", "Documents"), cell: (r) => <span><Num>{r.docCounts.total}</Num> · {L("بانتظار المراجعة:", "Awaiting review:")} <Num>{r.docCounts.pending}</Num></span>, sortValue: (r) => r.docCounts.pending },
    { key: "updated", header: L("آخر تحديث", "Last updated"), cell: (r) => compactTime(r.updatedAt), csv: (r) => new Date(r.updatedAt).toISOString(), sortValue: (r) => new Date(r.updatedAt).getTime() },
    { key: "created", header: L("تاريخ الإنشاء", "Created"), cell: (r) => compactTime(r.createdAt), csv: (r) => new Date(r.createdAt).toISOString(), sortValue: (r) => new Date(r.createdAt).getTime() },
  ];
  return <div className="space-y-6">
    <PageHeader title={t("nav.verification")} subtitle={L("مستندات التوثيق من كل الحسابات: مزودو الخدمة والشركات والمتاجر. لا تُكشف هذه البيانات للعملاء أو المنافسين.", "Verification documents from every account: providers, companies and merchants. These details are not shown to buyers or competitors.")} badge={<ShieldCheck className="size-5 text-teal" />} />
    <Note tone="warn" title={L("ملفات بلا فحص برمجي للبرمجيات الخبيثة", "Files without a malware scanner")}><p>{L("المستندات مخزنة بخصوصية، لكن لا يوجد ماسح برمجيات خبيثة مهيأ. افتح الملفات من رابط التنزيل المصرح به فقط.", "Documents use private storage, but no malware scanner is configured. Open them only through the authorized download endpoint.")}</p></Note>
    <div className="grid gap-3 sm:grid-cols-3">
      <SimpleSelect value={status} onChange={(value) => { setStatus(value); setPage(1); }} options={[{ value: "all", label: L("كل الحالات", "All statuses") }, ...STATUSES.map((value) => ({ value, label: t(`st.verif.${value}`) }))]} ariaLabel={t("a.status")} />
      <SimpleSelect value={subject} onChange={(value) => { setSubject(value as typeof subject); setPage(1); }} options={[{ value: "all", label: L("كل الحسابات", "All accounts") }, { value: "provider", label: L("مزودو الخدمة والمتاجر", "Providers and merchants") }, { value: "organization", label: L("شركات بلا ملف مزود", "Companies without a provider profile") }]} ariaLabel={L("نوع الحساب", "Account type")} />
      <Input value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} placeholder={L("ابحث بالاسم", "Search by name")} aria-label={L("ابحث بالاسم", "Search by name")} maxLength={120} />
    </div>
    {query.error && <ErrorState error={query.error} onRetry={() => void query.refetch()} />}
    <DataTable data={query.data?.items} columns={columns} rowKey={(r) => `${r.subject}:${r.id}`} isLoading={query.isLoading} error={query.error} onRetry={() => void query.refetch()} onRowClick={(r) => nav(r.href)} exportName="verification-queue-page" initialPageSize={pageSize} pageSizeOptions={[pageSize]} emptyTitle={t("a.noData")} empty={<div className="space-y-1"><p>{L("لا توجد حسابات بهذه الحالة.", "No accounts match this status.")}</p><p>{L("اختر حالة أخرى أو عرض كل الحالات.", "Choose another status or view all statuses.")}</p></div>} toolbar={<span className="text-xs text-muted-foreground">{L("اضغط صفاً لفتح المراجعة. التصدير للصفحة الحالية فقط.", "Select a row to open the review. Export includes the current page only.")}</span>} />
    {query.data && <ServerPager total={query.data.total} page={page} pageSize={pageSize} onPage={setPage} busy={query.isFetching} />}
    <Note tone="info"><p>{L("الشركة المرتبطة بملف مزود تُراجع مع ملفه في صف واحد، وقرارك عليه يسري على الشركة أيضاً.", "A company linked to a provider profile is reviewed with that profile in one row, and your decision applies to the company too.")}</p></Note>
  </div>;
}

export default function VerificationQueue() {
  return <CapGate cap="verification.review"><QueueContent /></CapGate>;
}
