import { Link, useLocation } from "wouter";
import { FileText, ShieldCheck } from "lucide-react";
import { useI18n } from "@/i18n";
import { trpc } from "@/lib/trpc";
import { fmtDate, shortId } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { DataTable, type Column } from "@/components/app/DataTable";
import { ErrorState, Money, Note, Num, Section, StatusBadge } from "@/components/app/ui";
import { CompanyHeader, orgCan, useOrg, type InvoiceRow } from "./_shared";

export default function CompanyInvoices() {
  const { L, t, locale } = useI18n();
  const { orgId, role } = useOrg();
  const [, nav] = useLocation();
  const canView = orgCan(role, "invoice");
  const query = trpc.billing.list.useQuery({ page: 1, pageSize: 100, side: "buyer", account: `company:${orgId}` }, { enabled: Boolean(orgId) && canView });
  const rows = (query.data?.items ?? []).filter((invoice) => invoice.buyerOrgId === orgId);
  const columns: Column<InvoiceRow>[] = [
    { key: "invoiceNo", header: L("رقم الفاتورة", "Invoice no."), cell: (r) => <Link href={`/company/invoices/${r.id}`} className="font-semibold text-teal hover:underline"><Num>{r.invoiceNo}</Num></Link>, searchValue: (r) => r.invoiceNo, sortValue: (r) => r.invoiceNo },
    { key: "project", header: L("المشروع / مرجع الطلب", "Project / request reference"), cell: (r) => <span className="block whitespace-nowrap text-xs"><Num>{r.projectNo || (r.requestId ? shortId(r.requestId) : "—")}</Num></span>, searchValue: (r) => `${r.projectNo ?? ""} ${r.requestId ?? ""}` },
    { key: "provider", header: L("مقدم الخدمة", "Service provider"), cell: () => <span className="inline-flex items-center gap-1 text-xs text-muted-foreground"><ShieldCheck className="size-3.5 shrink-0" aria-hidden />{L("مقدم الخدمة — الهوية غير معروضة", "Service provider — identity not displayed")}</span>, searchValue: () => L("مقدم الخدمة", "Service provider") },
    { key: "amount", header: L("المبلغ", "Amount"), cell: (r) => <Money value={r.total} currency={r.currency} className="font-semibold" />, sortValue: (r) => Number(r.total), csv: (r) => r.total },
    { key: "status", header: t("a.status"), cell: (r) => <StatusBadge kind="invoice" status={r.status} />, searchValue: (r) => t(`st.invoice.${r.status}`), sortValue: (r) => r.status },
    { key: "due", header: L("تاريخ الاستحقاق", "Due date"), cell: (r) => <span className="whitespace-nowrap">{fmtDate(r.dueDate, locale)}</span>, sortValue: (r) => r.dueDate ? new Date(r.dueDate).getTime() : null, csv: (r) => r.dueDate ? new Date(r.dueDate).toISOString() : "", hideOnMobile: true },
    { key: "paid", header: L("المدفوع والمؤكّد", "Confirmed paid"), cell: (r) => <Money value={r.amountPaid} currency={r.currency} />, sortValue: (r) => Number(r.amountPaid), csv: (r) => r.amountPaid },
  ];
  return <>
    <CompanyHeader title={t("nav.invoices")} subtitle={L("تابع فواتير الشركة المختارة وحالة الدفع المؤكّد من الطرف الآخر.", "Track the selected organization’s invoices and payments confirmed by the other party.")} actions={<Button variant="outline" asChild><Link href="/app/invoices"><FileText className="size-4" aria-hidden />{L("الفواتير في مساحة المشتري", "Invoices in buyer workspace")}</Link></Button>} />
    <Note className="mb-5">{L("الخادم يعيد فواتير المشتري لجميع شركاتك، وليس للفاتورة اختيار orgId. نعرض فقط فواتير الشركة المختارة من أول 100 فاتورة يعيدها الخادم. هذه القائمة قد تكون ناقصة إذا تخطى الإجمالي 100 فاتورة بين الشركات؛ لا ندّعي إجمالي كامل للشركة.", "The server returns buyer invoices across all your memberships; billing.list has no orgId filter. We display only the selected organization’s invoices from the first 100 returned. The list may be incomplete when the cross-organization total exceeds 100; this is not an authoritative organization-wide total.")}</Note>
    {!canView ? <Section><ErrorState title={L("لا تملك صلاحية عرض الفواتير", "Invoice-viewing permission required")} className="border-dashed" /><p className="mt-3 text-center text-sm text-muted-foreground">{L("يمكن لمالك الشركة أو مديرها أو مسؤول المشتريات أو المالية عرض الفواتير حسب صلاحيات الخادم.", "Owners, managers, procurement users and finance can view invoices, according to the server’s permissions.")}</p></Section> : <Section>
      <div className="mb-4 flex flex-wrap items-center gap-2 text-sm text-muted-foreground"><FileText className="size-4 text-teal" aria-hidden /><Num>{rows.length}</Num><span>{L("فاتورة للشركة المختارة ضمن الدفعة المحمّلة", "invoices for the selected organization in the loaded batch")}</span></div>
      <DataTable data={rows} columns={columns} rowKey={(r) => r.id} isLoading={query.isLoading} error={query.error} onRetry={() => void query.refetch()} onRowClick={(r) => nav(`/company/invoices/${r.id}`)} exportName="company-invoices" emptyTitle={L("لا توجد فواتير للشركة المختارة", "No invoices for the selected organization")} empty={L("ستظهر الفواتير التي تصدرها مقدمي الخدمة للشركة عند توفرها.", "Invoices issued by service providers to this organization will appear when available.")} filters={[{ key: "status", label: t("a.status"), options: ["draft", "issued", "pending", "partially_paid", "paid", "overdue", "failed", "refunded", "cancelled"].map((s) => ({ value: s, label: t(`st.invoice.${s}`) })), predicate: (r, v) => r.status === v }]} />
      {query.error ? <ErrorState error={query.error} onRetry={() => void query.refetch()} className="mt-4" /> : null}
      {query.data && query.data.total > query.data.items.length ? <Note tone="warn" className="mt-4">{L("يتجاوز إجمالي فواتيرك بين الشركات دفعة الـ100. اختيار الشركة غير مدعوم في الخادم؛ قد تكون بعض فواتير الشركة المختارة غير محمّلة. افتح مساحة المشتري لتصفّح الفواتير، أو يحتاج الخادم إلى إضافة فلترة orgId وترقيم صحيح لهذه الصفحة.", "Your cross-organization invoice total exceeds the 100-invoice batch. The server has no organization filter, so some invoices for the selected organization may be missing. Open the buyer workspace to browse invoices; this page needs server-side orgId filtering and pagination to be complete.")}</Note> : null}
    </Section>}
    <Note className="mt-5">{t("m.noFunds")} {t("m.noTaxInvoice")} {t("flags.free")}</Note>
    <Note className="mt-3">{L("تُصدر شركتك كمزود فواتيرها الخاصة من مساحة المزود. هذه الصفحة تعرض فواتير الشركة بصفتها مشترية، وليست فواتير صادرة منها.", "Your organization issues its own provider invoices in the provider workspace. This page shows invoices where it is the buyer, not invoices issued by it.")}</Note>
  </>;
}
