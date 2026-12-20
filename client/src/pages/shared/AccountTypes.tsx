import { useState } from "react";
import { Link, useLocation } from "wouter";
import { ArrowRight, Building2, CheckCircle2, Store, User, Wrench } from "lucide-react";
import { toast } from "sonner";
import { useI18n } from "@/i18n";
import { trpc } from "@/lib/trpc";
import { useMe, type Workspace } from "@/lib/me";
import { errMsg } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Field, Note, PageHeader, PageSkeleton, SimpleSelect, Spinner, Tag } from "@/components/app/ui";
import { useProviderCatalog } from "../provider/_shared";
import { CancelCreate } from "@/components/app/CancelCreate";

/**
 * One sign-in, four account types. Each card says whether the user already has that account, and either switches to it
 * or starts its sign-up. Nothing here creates a second user: every type hangs off the same account.
 */
export default function AccountTypes() {
  const { L } = useI18n();
  const me = useMe();
  const [, nav] = useLocation();
  const utils = trpc.useUtils();
  const cat = useProviderCatalog();
  const [buyerForm, setBuyerForm] = useState<{ open: boolean; fullName: string; emirateCode: string }>({ open: false, fullName: "", emirateCode: "" });
  const sw = trpc.me.switchWorkspace.useMutation();
  const onboard = trpc.buyer.completeOnboarding.useMutation({ onError: (e) => toast.error(errMsg(e)) });
  if (me.isLoading || !me.data) return <PageSkeleton />;
  const d = me.data;
  const go = async (ws: Workspace, href: string) => { try { await sw.mutateAsync({ workspace: ws }); await utils.me.bootstrap.invalidate(); } catch { /* the page's own gate explains what's missing */ } nav(href); };
  const hasBuyer = Boolean(d.buyerProfile?.onboardedAt);
  const hasBusiness = d.memberships.some((m) => m.type === "buyer_company");
  const hasProvider = Boolean(d.provider && d.provider.businessType !== "supplier");
  const hasSupplier = d.memberships.some((m) => m.type === "supplier");

  const cards = [
    { key: "buyer", icon: User, title: L("مشترٍ فرد", "Individual buyer"), body: L("اطلب خدمة أو منتجاً ودع المزودين والموردين يتنافسون بعروض مخفية الهوية.", "Request a service or product and let providers and suppliers compete with anonymous offers."), has: hasBuyer,
      open: () => go("buyer", "/app"), create: () => setBuyerForm((s) => ({ ...s, open: true, fullName: s.fullName || d.user.name || "" })) },
    { key: "business", icon: Building2, title: L("مشترٍ تجاري (شركة)", "Business buyer (company)"), body: L("مشتريات الشركة بفريق وموافقات وفروع ومراكز تكلفة.", "Company procurement with a team, approvals, branches and cost centres."), has: hasBusiness,
      open: () => go("company", "/company"), create: () => nav("/company/new?type=buyer_company") },
    { key: "provider", icon: Wrench, title: L("مزوّد خدمة", "Service provider"), body: L("تلقَّ طلبات خدمات مطابقة لتخصصك وقدّم عروضك وشارك بالمزادات.", "Receive service requests matched to your trade, submit offers and join auctions."), has: hasProvider,
      open: () => go("provider", "/provider"), create: () => nav("/provider/profile") },
    { key: "supplier", icon: Store, title: L("تاجر ومورّد", "Merchant & supplier"), body: L("كتالوج وأسعار ومخزون ومستودعات، عروض أسعار مرتبطة بالمنتجات، طلبات وشحن وفواتير ومرتجعات وتقارير وموظفون.", "Catalog, prices, stock and warehouses, product-linked offers, orders, dispatch, invoices, returns, reports and staff."), has: hasSupplier,
      open: () => go("supplier", "/supplier"), create: () => nav("/supplier/register") },
  ];

  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <PageHeader title={L("أنواع الحسابات", "Account types")} subtitle={L("حساب دخول واحد يكفي: أضف أي نوع وانتقل بينها من قائمة المساحات في أي وقت.", "One sign-in is enough: add any type and switch between them from the workspace menu any time.")} />
      <div className="grid gap-4 sm:grid-cols-2">
        {cards.map((c) => <article key={c.key} className="surface flex flex-col gap-3 p-5">
          <div className="flex items-start justify-between gap-3"><div className="flex items-center gap-3"><span className="grid size-10 place-items-center rounded-xl bg-teal/10 text-teal"><c.icon className="size-5" aria-hidden /></span><h2 className="font-semibold">{c.title}</h2></div>{c.has && <Tag tone="teal"><CheckCircle2 className="size-3.5" aria-hidden />{L("مفعّل", "Active")}</Tag>}</div>
          <p className="flex-1 text-sm text-muted-foreground">{c.body}</p>
          {c.key === "buyer" && buyerForm.open && !c.has ? <div className="grid gap-3 rounded-lg border border-border p-3">
            <Field label={L("الاسم الكامل", "Full name")} htmlFor="b-name" required><Input id="b-name" value={buyerForm.fullName} onChange={(e) => setBuyerForm({ ...buyerForm, fullName: e.target.value })} maxLength={200} /></Field>
            <Field label={L("الإمارة", "Emirate")} htmlFor="b-em"><SimpleSelect id="b-em" value={buyerForm.emirateCode} onChange={(v) => setBuyerForm({ ...buyerForm, emirateCode: v })} options={[{ value: "", label: "—" }, ...cat.regionOptions()]} /></Field>
            <Button disabled={buyerForm.fullName.trim().length < 2 || onboard.isPending} onClick={async () => { await onboard.mutateAsync({ fullName: buyerForm.fullName.trim(), emirateCode: buyerForm.emirateCode || undefined }); await utils.me.bootstrap.invalidate(); await go("buyer", "/app"); }}>{onboard.isPending && <Spinner />}{L("تفعيل حساب المشتري", "Activate buyer account")}</Button>
            <CancelCreate variant="ghost" dirty={Boolean(buyerForm.emirateCode) || buyerForm.fullName.trim() !== (d.user.name ?? "").trim()} onStop={() => setBuyerForm((st) => ({ ...st, open: false }))} />
          </div> : <Button variant={c.has ? "outline" : "default"} disabled={sw.isPending} onClick={() => void (c.has ? c.open() : c.create())}>{c.has ? L("الانتقال إليه", "Go to it") : L("إنشاء", "Create")}<ArrowRight className="size-4 rtl:rotate-180" aria-hidden /></Button>}
        </article>)}
      </div>
      <Note tone="privacy">{L("في كل الأنواع تبقى هوية مقدّم العرض مخفية عن المشتري حتى قبول العرض وترسيته.", "In every type, the offerer's identity stays hidden from the buyer until the offer is accepted and awarded.")} <Link href="/how-it-works" className="underline">{L("كيف تعمل المنافسة", "How competition works")}</Link></Note>
    </div>
  );
}
