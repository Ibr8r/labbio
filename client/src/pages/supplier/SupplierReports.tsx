import { useState } from "react";
import { BarChart3, Percent, Trophy, Undo2, Wallet } from "lucide-react";
import { useI18n } from "@/i18n";
import { trpc } from "@/lib/trpc";
import { EmptyState, ErrorState, Money, Note, Num, PageHeader, PageSkeleton, Section, SimpleSelect, StatCard, Tag } from "@/components/app/ui";
import { n4, returnStatusLabel, returnTone, SupplierOrgPicker, useSupplierOrg } from "./_shared";

export default function SupplierReports() {
  const { L } = useI18n();
  const org = useSupplierOrg();
  const [months, setMonths] = useState(6);
  const rep = trpc.supplier.reports.useQuery({ ...org.input, months }, { enabled: Boolean(org.orgId), retry: false });
  if (org.orgs.isLoading || (org.orgId && rep.isLoading)) return <PageSkeleton />;
  if (!org.current) return <EmptyState title={L("لا يوجد حساب تاجر", "No merchant account")} />;
  if (rep.error) return <ErrorState error={rep.error} onRetry={() => void rep.refetch()} />;
  const r = rep.data!;
  const max = Math.max(1, ...r.monthly.map((m) => Number(m.invoiced)));
  return (
    <div className="space-y-6">
      <PageHeader title={L("التقارير والأرباح", "Reports & earnings")} subtitle={L("المبيعات والتحصيل من الفواتير الفعلية، أداء العروض، أفضل المنتجات والمرتجعات.", "Sales and collections from actual invoices, offer performance, top products and returns.")} actions={<div className="flex gap-2"><SupplierOrgPicker /><SimpleSelect className="w-36" ariaLabel={L("الفترة", "Period")} value={String(months)} onChange={(v) => setMonths(Number(v))} options={[3, 6, 12, 24].map((m) => ({ value: String(m), label: L(`آخر ${m} شهر`, `Last ${m} months`) }))} /></div>} />
      {!r.finance && <Note tone="info">{L("دورك لا يتيح عرض المبالغ المالية؛ تظهر لك المؤشرات التشغيلية فقط.", "Your role does not include financial figures; only operational indicators are shown.")}</Note>}
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {r.totals && <StatCard label={L("المفوتر", "Invoiced")} value={<Money value={r.totals.invoiced} />} icon={<BarChart3 className="size-5" />} tone="teal" />}
        {r.totals && <StatCard label={L("المحصّل", "Collected")} value={<Money value={r.totals.paid} />} icon={<Wallet className="size-5" />} />}
        <StatCard label={L("نسبة الفوز بالعروض", "Offer win rate")} value={r.quotes.winRate == null ? "—" : <Num>{`${r.quotes.winRate}%`}</Num>} icon={<Percent className="size-5" />} tone="gold" />
        <StatCard label={L("نسبة الإرجاع", "Return rate")} value={r.orders.returnRate == null ? "—" : <Num>{`${r.orders.returnRate}%`}</Num>} icon={<Undo2 className="size-5" />} />
      </div>
      {r.finance && <Section title={L("المبيعات الشهرية", "Monthly sales")} description={L("الفواتير الصادرة (غير الملغاة) والمبالغ المحصلة منها.", "Issued (non-cancelled) invoices and the amounts collected on them.")}>
        {r.monthly.length ? <div className="space-y-2">{r.monthly.map((m) => <div key={m.month} className="grid grid-cols-[5rem_1fr_auto] items-center gap-3 text-sm">
          <Num>{m.month}</Num>
          <div className="relative h-5 rounded bg-muted"><div className="absolute inset-y-0 start-0 rounded bg-teal/30" style={{ width: `${(Number(m.invoiced) / max) * 100}%` }} /><div className="absolute inset-y-0 start-0 rounded bg-teal" style={{ width: `${(Number(m.paid) / max) * 100}%` }} /></div>
          <span className="text-xs"><Money value={m.invoiced} /> · <Money value={m.paid} /></span>
        </div>)}<p className="text-xs text-muted-foreground">{L("الشريط الفاتح: المفوتر · الداكن: المحصّل", "Light bar: invoiced · dark: collected")}</p></div> : <p className="text-sm text-muted-foreground">{L("لا توجد فواتير في هذه الفترة.", "No invoices in this period.")}</p>}
      </Section>}
      <div className="grid gap-6 lg:grid-cols-2">
        <Section title={L("أداء العروض", "Offer performance")}>
          <dl className="grid grid-cols-2 gap-3 text-sm">
            <div><dt className="text-muted-foreground">{L("عروض مقدمة", "Submitted")}</dt><dd className="text-lg font-semibold"><Num>{r.quotes.submitted}</Num></dd></div>
            <div><dt className="text-muted-foreground">{L("فائزة", "Won")}</dt><dd className="text-lg font-semibold text-teal"><Num>{r.quotes.won}</Num></dd></div>
            <div><dt className="text-muted-foreground">{L("خاسرة / منتهية", "Lost / expired")}</dt><dd className="text-lg font-semibold"><Num>{r.quotes.lost}</Num></dd></div>
            {r.quotes.wonValue != null && <div><dt className="text-muted-foreground">{L("قيمة العروض الفائزة", "Won value")}</dt><dd className="text-lg font-semibold"><Money value={r.quotes.wonValue} /></dd></div>}
            <div><dt className="text-muted-foreground">{L("طلبات منفذة", "Orders completed")}</dt><dd className="text-lg font-semibold"><Num>{`${r.orders.completed} / ${r.orders.total}`}</Num></dd></div>
          </dl>
        </Section>
        <Section title={L("المرتجعات حسب الحالة", "Returns by status")}>
          {r.returnsByStatus.length ? <ul className="space-y-2 text-sm">{r.returnsByStatus.map((x) => <li key={x.status} className="flex items-center justify-between"><Tag tone={returnTone(x.status)}>{returnStatusLabel(x.status, L)}</Tag><span><Num>{x.count}</Num>{x.amount != null && <> · <Money value={x.amount} /></>}</span></li>)}</ul> : <p className="text-sm text-muted-foreground">{L("لا توجد مرتجعات.", "No returns.")}</p>}
        </Section>
      </div>
      <Section title={L("أفضل المنتجات مبيعاً", "Top-selling products")} description={L("من بنود العروض الفائزة المرتبطة بالكتالوج.", "From catalog-linked lines of won offers.")}>
        {r.topProducts.length ? <table className="w-full text-sm"><thead className="text-xs text-muted-foreground"><tr><th className="py-1 text-start">#</th><th className="text-start">{L("المنتج", "Product")}</th><th className="text-start">{L("الكمية", "Qty")}</th><th className="text-start">{L("طلبات", "Orders")}</th>{r.finance && <th className="text-start">{L("الإيراد", "Revenue")}</th>}</tr></thead>
          <tbody className="divide-y divide-border">{r.topProducts.map((p, i) => <tr key={p.productId}><td className="py-1.5">{i === 0 ? <Trophy className="size-4 text-gold" aria-hidden /> : <Num>{i + 1}</Num>}</td><td>{p.name} {p.sku && <span className="text-xs text-muted-foreground" dir="ltr">{p.sku}</span>}</td><td><Num>{n4(p.quantity)}</Num></td><td><Num>{p.orders}</Num></td>{r.finance && <td><Money value={p.revenue} /></td>}</tr>)}</tbody></table> : <p className="text-sm text-muted-foreground">{L("اربط بنود عروضك بمنتجات الكتالوج لتظهر هنا.", "Link your offer lines to catalog products to see them here.")}</p>}
      </Section>
    </div>
  );
}
