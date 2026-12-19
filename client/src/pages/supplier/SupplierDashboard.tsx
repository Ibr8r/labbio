import { Link } from "wouter";
import { Briefcase, ClipboardList, FileText, Package, Store, ShieldCheck } from "lucide-react";
import { useI18n } from "@/i18n";
import { useMe } from "@/lib/me";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import { ErrorState, Note, PageHeader, Section, Spinner, StatCard } from "@/components/app/ui";
import { NextActions } from "@/components/app/NextActions";

export default function SupplierDashboard() {
  const { L } = useI18n();
  const me = useMe();
  const dashboard = trpc.supplier.dashboard.useQuery(undefined, {
    enabled: Boolean(me.data?.roles.some((role) => role.role === "supplier")),
    retry: false,
  });

  if (me.isLoading || dashboard.isLoading) {
    return <div className="p-6"><Spinner /></div>;
  }

  if (!me.data?.roles.some((role) => role.role === "supplier")) {
    return <Note tone="warn">{L("لا تملك صلاحية مساحة المورد.", "You do not have access to the supplier workspace.")}</Note>;
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title={L("مساحة التاجر والمورد", "Merchant & supplier workspace")}
        subtitle={L("إدارة فرص التوريد والعروض والعمليات التجارية من مساحة مستقلة مرتبطة بحسابك الحالي.", "Manage sourcing opportunities, quotations and commercial operations from a dedicated workspace linked to your existing account.")}
        actions={<div className="flex flex-wrap gap-2"><Button asChild><Link href="/supplier/opportunities"><Briefcase className="size-4" aria-hidden />{L("الفرص التجارية", "Opportunities")}</Link></Button><Button asChild variant="outline"><Link href="/provider/profile"><Store className="size-4" aria-hidden />{L("ملف النشاط", "Business profile")}</Link></Button></div>}
      />

      <NextActions title={L("الخطوات التالية", "Next steps")} description={L("إجراءات عملية لإكمال مساحة التاجر والمورد اعتماداً على البيانات الموجودة فقط.", "Practical actions for the merchant and supplier workspace using existing data only.")} items={[
        { key: "opportunities", title: L("تصفح الفرص التجارية", "Browse sourcing opportunities"), hint: L("اطلع على طلبات التوريد والخدمات المطابقة لتخصصاتك ومناطق خدمتك وقدّم عروضك.", "Review supply and service requests matched to your specializations and service areas."), href: "/supplier/opportunities", icon: <Briefcase className="size-5" aria-hidden /> },
        { key: "catalog", title: L("راجع الكتالوج", "Review catalog"), hint: L("تأكد من أن المنتجات والخدمات النشطة تحمل وصفاً واضحاً قبل استقبال فرص التوريد.", "Make sure active products and services have clear descriptions before receiving sourcing opportunities."), href: "/supplier/catalog", icon: <Package className="size-5" aria-hidden /> },
        { key: "profile", title: L("حدّث ملف النشاط", "Update business profile"), hint: L("أكمل بيانات النشاط والتخصصات حتى ترتبط الفرص بالحساب الصحيح.", "Complete business details and specializations so opportunities map to the right account."), href: "/provider/profile", icon: <Store className="size-5" aria-hidden /> },
        { key: "verification", title: L("راجع حالة التوثيق", "Review verification status"), hint: L("التوثيق والمستندات يخضعان للمراجعة؛ لا تظهر شارة اعتماد ما لم يعتمدها فريق المنصة.", "Verification and documents are reviewed; no approval badge appears until the platform team approves them."), href: "/provider/verification", icon: <ShieldCheck className="size-5" aria-hidden /> },
      ]} />

      {dashboard.error ? (
        <ErrorState error={dashboard.error} onRetry={() => void dashboard.refetch()} />
      ) : dashboard.data ? (
        <Section title={L("ملخص النشاط الحالي", "Current activity summary")}>
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <StatCard label={L("إجمالي المنتجات والخدمات", "Products and services")} value={dashboard.data.products} icon={<ClipboardList className="size-5" />} tone="teal" />
            <StatCard label={L("العناصر النشطة", "Active catalog items")} value={dashboard.data.activeProducts} icon={<FileText className="size-5" />} />
            <StatCard label={L("أسطر المخزون", "Inventory lines")} value={dashboard.data.inventoryLines} icon={<Package className="size-5" />} tone="gold" />
            <StatCard label={L("تحتاج إعادة طلب", "Low-stock lines")} value={dashboard.data.lowStock} icon={<Store className="size-5" />} />
          </div>
        </Section>
      ) : null}

      <Note tone="info" title={L("التوسعة التجارية على مراحل", "Commercial modules are being enabled in stages")}>
        {L("هذه المساحة تستخدم دور المورد الحالي ولا تنشئ حساباً مكرراً. سيُضاف الكتالوج والمخزون والطلبات والشحن والفواتير بعد إنشاء جداولها وواجهات API المعزولة واختبارها؛ لا نعرض بيانات غير موجودة في قاعدة البيانات.", "This workspace uses the existing supplier role and does not create a duplicate account. Catalog, inventory, orders, shipping and invoicing will be added after their isolated tables and APIs are implemented and tested; no data is fabricated here.")}
      </Note>
    </div>
  );
}
