import { Link } from "wouter";
import { SatisfactionPrompt } from "@/components/app/SatisfactionPrompt";
import { LossInsights } from "../buyer/LossReasons";
import { AlertTriangle, BarChart3, Boxes, Briefcase, Gavel, Library, PackageCheck, Store, Truck, Undo2, Wallet } from "lucide-react";
import { useI18n } from "@/i18n";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import { EmptyState, ErrorState, Money, Num, PageHeader, PageSkeleton, Section, StatCard, StatusBadge, Tag } from "@/components/app/ui";
import { DashHeader, Kpis, ListCard, PendingPreview, StartSteps, useHello } from "@/components/app/Dashboard";
import { useMe } from "@/lib/me";
import { SetupChecklist } from "@/components/app/SetupChecklist";
import { BusyMode } from "@/components/app/BusyMode";
import { roleLabel } from "../company/_shared";
import { n4, useSupplierOrg } from "./_shared";

export default function SupplierDashboard() {
  const { L } = useI18n();
  const org = useSupplierOrg();
  const dash = trpc.supplier.dashboard.useQuery(org.input, { enabled: Boolean(org.orgId), retry: false });
  const me = useMe();
  const hello = useHello(me.data?.user.name);

  if (org.orgs.isLoading || (org.orgId && dash.isLoading)) return <PageSkeleton />;
  if (org.orgs.error) return <ErrorState error={org.orgs.error} onRetry={() => void org.orgs.refetch()} />;
  if (!org.current) return <EmptyState title={L("لا يوجد حساب تاجر بعد", "No merchant account yet")} action={<Button asChild><Link href="/supplier/register">{L("إنشاء حساب تاجر / مورّد", "Create a merchant / supplier account")}</Link></Button>} />;
  if (dash.error) return <ErrorState error={dash.error} onRetry={() => void dash.refetch()} />;
  const d = dash.data!;
  const isNew = d.products === 0 && d.activeQuotes === 0 && d.openOrders === 0 && (d.recentOrders?.length ?? 0) === 0;

  return (
    <div className="space-y-6">
      <DashHeader title={hello} subtitle={<>{d.orgName} · {L("المتجر والتوريد", "Store & supply")}</>} chip={<Tag tone="teal">{roleLabel(d.role, L)}</Tag>}
        actions={<Button asChild><Link href="/supplier/opportunities"><Briefcase className="size-4" aria-hidden />{L("فرص التوريد", "Supply opportunities")}</Link></Button>} />

      <SetupChecklist workspace="supplier" orgId={org.orgId} slim />
      <BusyMode />

      {isNew && (
        <StartSteps
          title={L("ثلاث خطوات لأول بيع", "Three steps to your first sale")}
          subtitle={L("تختفي بعد أول منتج أو عرض، وتظهر مكانها أرقام المتجر.", "They go away after your first product or offer; your store figures show here instead.")}
          steps={[
            { title: L("أضف منتجاتك", "Add your products"), hint: L("منتج نشط واحد على الأقل بسعره؛ يملأ عروضك تلقائياً.", "At least one active product with its price; it fills your offers automatically."), href: "/supplier/catalog", cta: L("المنتجات", "Products"), done: d.activeProducts > 0 },
            { title: L("سجّل المخزون", "Record your stock"), hint: L("كميات متوفرة في مستودعاتك وحد إعادة الطلب.", "Quantities in your warehouses and reorder points."), href: "/supplier/inventory", cta: L("المخزون", "Inventory") },
            { title: L("قدّم عرضاً على طلب شراء", "Quote on a purchase request"), hint: L("طلبات الشراء المطابقة لما تبيعه تظهر في فرص التوريد.", "Purchase requests matching what you sell show in supply opportunities."), href: "/supplier/opportunities", cta: L("فرص التوريد", "Opportunities") },
          ]}
        />
      )}

      <PendingPreview ws="supplier" />

      {!isNew && (
        <Kpis>
          <StatCard href={`/supplier/quotes?org=${org.orgId}`} label={L("عروض نشطة", "Active offers")} value={<Num>{d.activeQuotes}</Num>} hint={d.winRate == null ? undefined : <>{L("نسبة الفوز", "Win rate")} <Num>{`${d.winRate}%`}</Num></>} icon={<Briefcase className="size-5" />} />
          <StatCard href={`/supplier/orders?org=${org.orgId}`} label={L("طلبات قيد التنفيذ", "Open orders")} value={<Num>{d.openOrders}</Num>} icon={<Truck className="size-5" />} />
          <StatCard href={`/supplier/inventory?org=${org.orgId}`} label={L("أصناف تحت حد الطلب", "Items below reorder point")} value={<Num>{d.lowStock}</Num>} icon={<AlertTriangle className="size-5" />} tone={d.lowStock ? "danger" : "default"} />
          <StatCard label={L("مرتجعات مفتوحة", "Open returns")} value={<Num>{d.openReturns}</Num>} icon={<Undo2 className="size-5" />} tone={d.openReturns ? "danger" : "default"} />
        </Kpis>
      )}
      {(d.revenue != null || d.outstanding != null || d.stockValue != null) && !isNew && (
        <ListCard title={L("المال والمخزون", "Money & stock")} href="/supplier/reports" linkLabel={L("التقارير", "Reports")} testId="dash-money">
          <dl className="grid gap-4 p-4 sm:grid-cols-3">
            {d.revenue != null && <div><dt className="text-xs text-muted-foreground">{L("المحصّل", "Collected")}</dt><dd className="mt-1 font-semibold"><Money value={d.revenue} /></dd></div>}
            {d.outstanding != null && <div><dt className="text-xs text-muted-foreground">{L("مستحق غير محصّل", "Outstanding")}</dt><dd className="mt-1 font-semibold"><Money value={d.outstanding} /></dd></div>}
            {d.stockValue != null && <div><dt className="text-xs text-muted-foreground">{L("قيمة المخزون (بسعر البيع)", "Stock value (list price)")}</dt><dd className="mt-1 font-semibold"><Money value={d.stockValue} /></dd></div>}
          </dl>
        </ListCard>
      )}

      <div className="grid gap-6 lg:grid-cols-2">
        <Section title={L("تنبيهات المخزون", "Stock alerts")} actions={<Button asChild variant="ghost" size="sm"><Link href="/supplier/inventory">{L("المخزون", "Inventory")}</Link></Button>}>
          {d.lowStockItems.length ? <ul className="divide-y divide-border text-sm">{d.lowStockItems.map((i) => <li key={`${i.productId}-${i.warehouse}`} className="flex items-center justify-between gap-3 py-2"><span className="min-w-0 truncate font-medium">{i.name} <span className="text-xs text-muted-foreground" dir="ltr">· {i.warehouse}</span></span><span className="text-xs"><Num>{n4(i.available)}</Num> / <Num>{n4(i.reorderPoint)}</Num></span></li>)}</ul> : <p className="text-sm text-muted-foreground">{L("لا توجد أصناف تحت حد إعادة الطلب.", "No items are below their reorder point.")}</p>}
        </Section>
        <Section title={L("أحدث الطلبات", "Latest orders")} actions={<Button asChild variant="ghost" size="sm"><Link href="/supplier/orders">{L("كل الطلبات", "All orders")}</Link></Button>}>
          {d.recentOrders.length ? <ul className="divide-y divide-border text-sm">{d.recentOrders.map((o) => <li key={o.id} className="flex items-center justify-between gap-3 py-2"><Link href={`/supplier/projects/${o.id}`} className="min-w-0 truncate font-medium hover:text-teal">{o.title} <span className="text-xs text-muted-foreground"><Num>{o.projectNo}</Num></span></Link><StatusBadge kind="project" status={o.status} /></li>)}</ul> : <p className="text-sm text-muted-foreground">{L("تظهر هنا الطلبات بعد ترسية عروضك.", "Orders appear here once your offers are awarded.")}</p>}
        </Section>
      </div>

      <LossInsights data={d.lossInsights} />

      {/* U4: the survey comes after the work, not before it */}
      <SatisfactionPrompt accountKind="supplier" />
    </div>
  );
}
