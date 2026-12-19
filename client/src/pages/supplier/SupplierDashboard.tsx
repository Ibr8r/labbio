import { Link } from "wouter";
import { AlertTriangle, BarChart3, Boxes, Briefcase, Gavel, Library, PackageCheck, ShieldCheck, Store, Truck, Undo2, Wallet } from "lucide-react";
import { useI18n } from "@/i18n";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import { EmptyState, ErrorState, Money, Note, Num, PageHeader, PageSkeleton, Section, StatCard, StatusBadge, Tag } from "@/components/app/ui";
import { NextActions } from "@/components/app/NextActions";
import { roleLabel } from "../company/_shared";
import { n4, SupplierOrgPicker, useSupplierOrg } from "./_shared";

export default function SupplierDashboard() {
  const { L } = useI18n();
  const org = useSupplierOrg();
  const dash = trpc.supplier.dashboard.useQuery(org.input, { enabled: Boolean(org.orgId), retry: false });

  if (org.orgs.isLoading || (org.orgId && dash.isLoading)) return <PageSkeleton />;
  if (org.orgs.error) return <ErrorState error={org.orgs.error} onRetry={() => void org.orgs.refetch()} />;
  if (!org.current) return <EmptyState title={L("لا يوجد حساب تاجر بعد", "No merchant account yet")} action={<Button asChild><Link href="/supplier/register">{L("إنشاء حساب تاجر / مورّد", "Create a merchant / supplier account")}</Link></Button>} />;
  if (dash.error) return <ErrorState error={dash.error} onRetry={() => void dash.refetch()} />;
  const d = dash.data!;
  const verified = d.providerVerification === "verified";

  return (
    <div className="space-y-6">
      <PageHeader
        title={d.orgName}
        subtitle={<div className="flex flex-wrap items-center gap-2"><span>{L("لوحة التاجر والمورّد", "Merchant & supplier dashboard")}</span><Tag tone="teal">{roleLabel(d.role, L)}</Tag></div>}
        actions={<div className="flex flex-wrap gap-2"><SupplierOrgPicker /><Button asChild><Link href="/supplier/opportunities"><Briefcase className="size-4" aria-hidden />{L("طلبات الشراء المطابقة", "Matching purchase requests")}</Link></Button><Button asChild variant="outline"><Link href="/supplier/auctions"><Gavel className="size-4" aria-hidden />{L("المزادات", "Auctions")}</Link></Button></div>}
      />

      {!d.hasProviderProfile && <Note tone="warn" title={L("ملف المنافسة غير مرتبط بهذه المنشأة", "Competition profile not linked to this business")}>{L("لتقديم عروض الأسعار والمشاركة بالمزادات باسم هذه المنشأة (بهوية مخفية حتى الترسية) اربط ملف النشاط بها.", "To quote and bid for this business (anonymously until award), link your business profile to it.")} <Button asChild variant="outline" size="sm" className="ms-2"><Link href="/supplier/profile">{L("ملف النشاط", "Business profile")}</Link></Button></Note>}
      {d.hasProviderProfile && !verified && <Note tone="info" title={L("التوثيق مطلوب للمنافسة", "Verification is required to compete")}>{L("ارفع الترخيص التجاري والمستندات؛ بعد اعتماد فريق المنصة تظهر لك طلبات الشراء المطابقة ويمكنك تقديم العروض.", "Upload your trade licence and documents; once approved you can see matching purchase requests and submit offers.")} <Button asChild variant="outline" size="sm" className="ms-2"><Link href="/supplier/verification"><ShieldCheck className="size-4" aria-hidden />{L("التوثيق", "Verification")}</Link></Button></Note>}

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard label={L("عروض نشطة", "Active offers")} value={<Num>{d.activeQuotes}</Num>} icon={<Briefcase className="size-5" />} tone="teal" />
        <StatCard label={L("نسبة الفوز", "Win rate")} value={d.winRate == null ? "—" : <Num>{`${d.winRate}%`}</Num>} icon={<BarChart3 className="size-5" />} />
        <StatCard label={L("طلبات قيد التنفيذ", "Open orders")} value={<Num>{d.openOrders}</Num>} icon={<Truck className="size-5" />} tone="gold" />
        <StatCard label={L("مرتجعات مفتوحة", "Open returns")} value={<Num>{d.openReturns}</Num>} icon={<Undo2 className="size-5" />} tone={d.openReturns ? "danger" : "default"} />
        <StatCard label={L("منتجات نشطة", "Active products")} value={<Num>{`${d.activeProducts} / ${d.products}`}</Num>} icon={<Library className="size-5" />} />
        <StatCard label={L("أصناف تحت حد الطلب", "Items below reorder point")} value={<Num>{d.lowStock}</Num>} icon={<AlertTriangle className="size-5" />} tone={d.lowStock ? "danger" : "default"} />
        {d.revenue != null && <StatCard label={L("المحصّل", "Collected")} value={<Money value={d.revenue} />} icon={<Wallet className="size-5" />} tone="teal" />}
        {d.outstanding != null && <StatCard label={L("مستحق غير محصّل", "Outstanding")} value={<Money value={d.outstanding} />} icon={<Wallet className="size-5" />} />}
        {d.stockValue != null && <StatCard label={L("قيمة المخزون (بسعر البيع)", "Stock value (list price)")} value={<Money value={d.stockValue} />} icon={<Boxes className="size-5" />} />}
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <Section title={L("تنبيهات المخزون", "Stock alerts")} actions={<Button asChild variant="ghost" size="sm"><Link href="/supplier/inventory">{L("المخزون", "Inventory")}</Link></Button>}>
          {d.lowStockItems.length ? <ul className="divide-y divide-border text-sm">{d.lowStockItems.map((i) => <li key={`${i.productId}-${i.warehouse}`} className="flex items-center justify-between gap-3 py-2"><span className="min-w-0 truncate font-medium">{i.name} <span className="text-xs text-muted-foreground" dir="ltr">· {i.warehouse}</span></span><span className="text-xs"><Num>{n4(i.available)}</Num> / <Num>{n4(i.reorderPoint)}</Num></span></li>)}</ul> : <p className="text-sm text-muted-foreground">{L("لا توجد أصناف تحت حد إعادة الطلب.", "No items are below their reorder point.")}</p>}
        </Section>
        <Section title={L("أحدث الطلبات", "Latest orders")} actions={<Button asChild variant="ghost" size="sm"><Link href="/supplier/orders">{L("كل الطلبات", "All orders")}</Link></Button>}>
          {d.recentOrders.length ? <ul className="divide-y divide-border text-sm">{d.recentOrders.map((o) => <li key={o.id} className="flex items-center justify-between gap-3 py-2"><Link href={`/supplier/projects/${o.id}`} className="min-w-0 truncate font-medium hover:text-teal">{o.title} <span className="text-xs text-muted-foreground"><Num>{o.projectNo}</Num></span></Link><StatusBadge kind="project" status={o.status} /></li>)}</ul> : <p className="text-sm text-muted-foreground">{L("تظهر هنا الطلبات بعد ترسية عروضك.", "Orders appear here once your offers are awarded.")}</p>}
        </Section>
      </div>

      <NextActions title={L("إدارة النشاط", "Run your business")} items={[
        { key: "catalog", title: L("المنتجات والأسعار", "Products & prices"), hint: L("أسعار القائمة وشرائح الكمية تملأ عروضك تلقائياً.", "List prices and quantity breaks fill your offers automatically."), href: "/supplier/catalog", icon: <Library className="size-5" aria-hidden /> },
        { key: "inventory", title: L("المستودعات والحركات", "Warehouses & movements"), hint: L("استلام، تسوية، تحويل بين المستودعات وسجل كامل لكل حركة.", "Receive, adjust, transfer between warehouses with a full movement log."), href: "/supplier/inventory", icon: <Boxes className="size-5" aria-hidden /> },
        { key: "orders", title: L("الشحن والتسليم", "Dispatch & delivery"), hint: L("اشحن من المستودع وسلّم الطلب ليؤكده المشتري.", "Dispatch from a warehouse and submit delivery for buyer acceptance."), href: "/supplier/orders", icon: <PackageCheck className="size-5" aria-hidden /> },
        { key: "staff", title: L("الموظفون والصلاحيات", "Staff & permissions"), hint: L("ادعُ موظفي المبيعات والمستودع والمالية بأدوار محددة.", "Invite sales, warehouse and finance staff with specific roles."), href: "/supplier/staff", icon: <Store className="size-5" aria-hidden /> },
      ]} />
    </div>
  );
}
