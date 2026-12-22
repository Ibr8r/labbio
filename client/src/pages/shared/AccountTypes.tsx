import { useState } from "react";
import { Link, useLocation, useSearch } from "wouter";
import { ArrowRight, Building2, CheckCircle2, Plus, Store, User, Wrench } from "lucide-react";
import { toast } from "sonner";
import { useI18n } from "@/i18n";
import { trpc } from "@/lib/trpc";
import { useMe, type Workspace } from "@/lib/me";
import { errMsg } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Field, Note, PageHeader, PageSkeleton, RefNo, SimpleSelect, Spinner, Tag } from "@/components/app/ui";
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
  const isNew = new URLSearchParams(useSearch()).get("new") === "1";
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
  // the service-provider account and each merchant are separate: each competes in its own name with its own profile
  const hasProvider = Boolean(d.provider);
  const hasSupplier = d.memberships.some((m) => m.type === "supplier");
  const merchantNos = (d.merchantProfiles ?? []).filter((p) => p.providerNo).map((p) => ({ no: p.providerNo as string, label: d.memberships.find((m) => m.orgId === p.orgId)?.name }));

  const orgName = (m: (typeof d.memberships)[number]) => L(m.nameAr || m.nameEn || m.name, m.nameEn || m.nameAr || m.name);
  const orgNos = (type: string) => d.memberships.filter((m) => m.type === type && m.orgNo).map((m) => ({ no: m.orgNo as string, label: orgName(m) }));
  const numbers: Record<string, Array<{ no: string; label?: string }>> = {
    buyer: hasBuyer && d.user.accountNo ? [{ no: d.user.accountNo }] : [],
    business: orgNos("buyer_company"),
    provider: hasProvider && d.provider?.providerNo ? [{ no: d.provider.providerNo }] : [],
    supplier: [...orgNos("supplier"), ...merchantNos.map((x) => ({ no: x.no, label: `${L("ملف المنافسة", "Competition profile")} · ${x.label ?? ""}` }))],
  };
  // how many accounts this customer may own, and the company-first rule for provider companies and merchants
  const al = d.allowance;
  const quota: Record<string, { used: number; max: number } | undefined> = al ? { business: { used: al.used.buyerCompanies, max: al.limits.buyerCompanies }, provider: { used: al.used.providers, max: al.limits.providers }, supplier: { used: al.used.merchants, max: al.limits.merchants } } : {};
  const full = (k: string) => Boolean(quota[k] && quota[k]!.used >= quota[k]!.max);
  const noCompanyForMerchant = Boolean(al && !al.sources.some((x) => x.canMerchant));
  const cards = [
    { key: "buyer", icon: User, title: L("مشترٍ فرد", "Individual buyer"), body: L("اطلب خدمة أو منتجاً ودع المزودين والموردين يتنافسون بعروض مخفية الهوية.", "Request a service or product and let providers and suppliers compete with anonymous offers."), has: hasBuyer,
      open: () => go("buyer", "/app"), create: () => setBuyerForm((s) => ({ ...s, open: true, fullName: s.fullName || d.user.name || "" })) },
    { key: "business", icon: Building2, title: L("مشترٍ تجاري (شركة)", "Business buyer (company)"), body: L("مشتريات الشركة بفريق وموافقات وفروع ومراكز تكلفة.", "Company procurement with a team, approvals, branches and cost centres."), has: hasBusiness,
      open: () => go("company", "/company"), create: () => nav("/company/new?type=buyer_company"),
      another: { label: L("إضافة شركة أخرى", "Add another company"), href: "/company/new?type=buyer_company" } },
    { key: "provider", icon: Wrench, title: L("مزوّد خدمة", "Service provider"), body: L("تلقَّ طلبات خدمات مطابقة لتخصصك وقدّم عروضك وشارك بالمزادات.", "Receive service requests matched to your trade, submit offers and join auctions."), has: hasProvider,
      open: () => go("provider", "/provider"), create: () => nav("/provider/profile"),
      note: hasSupplier && !hasProvider ? L("حساب مزوّد الخدمة منفصل عن حساب التاجر: لكلٍّ ملف منافسة باسمه. يقدّم كل شخص عرضاً واحداً على الطلب الواحد من أحد حساباته.", "The service-provider account is separate from your merchant account: each has its own competition profile in its own name. A person makes one offer per request, from one of their accounts.") : undefined },
    { key: "supplier", icon: Store, title: L("تاجر ومورّد", "Merchant & supplier"), body: L("كتالوج وأسعار ومخزون ومستودعات، عروض أسعار مرتبطة بالمنتجات، طلبات وشحن وفواتير ومرتجعات وتقارير وموظفون.", "Catalog, prices, stock and warehouses, product-linked offers, orders, dispatch, invoices, returns, reports and staff."), has: hasSupplier,
      open: () => go("supplier", "/supplier"), create: () => nav("/supplier/register"),
      another: { label: L("إضافة تاجر آخر", "Add another merchant"), href: "/supplier/register" },
      note: hasProvider && !hasSupplier ? L("كل تاجر تنشئه يحصل على ملف منافسة خاص به يقدّم منه عروضه باسمه، منفصلاً عن حساب مزوّد الخدمة.", "Each merchant you create gets its own competition profile and makes offers in its own name, separate from the service-provider account.") : undefined },
  ];

  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <PageHeader title={L("أنواع الحسابات", "Account types")} subtitle={L("حساب دخول واحد يكفي: أضف أي نوع وانتقل بينها من قائمة المساحات في أي وقت.", "One sign-in is enough: add any type and switch between them from the workspace menu any time.")} />
      {isNew && <Note tone="info" title={L("هل لديك حساب سابق؟", "Already have an account?")}>{L("أنشأنا لك حساب دخول جديداً. إن كان لديك حساب سابق ببريد أو رقم آخر، فسجّل الخروج وادخل به ثم أضف رقمك من «رقم الهاتف» في الإعدادات، حتى تبقى كل حساباتك (فرد، شركة، مزوّد، تاجر) تحت دخول واحد.", "We created a new sign-in for you. If you already have an account with another email or number, sign out, sign in with it and add your number under “Phone number” in settings, so all your accounts (personal, company, provider, merchant) stay under one sign-in.")} <Link href="/account/phone" className="underline">{L("رقم الهاتف", "Phone number")}</Link></Note>}
      {d.user.accountNo && <p className="text-sm text-muted-foreground" data-testid="my-account-no">{L("رقم حسابك", "Your account number")}: <RefNo no={d.user.accountNo} /> <span className="text-xs">{L("— اذكره عند التواصل مع الدعم.", "— quote it when you contact support.")}</span></p>}
      <div className="grid gap-4 sm:grid-cols-2">
        {cards.map((c) => <article key={c.key} className="surface flex flex-col gap-3 p-5">
          <div className="flex items-start justify-between gap-3"><div className="flex items-center gap-3"><span className="grid size-10 place-items-center rounded-xl bg-teal/10 text-teal"><c.icon className="size-5" aria-hidden /></span><h2 className="font-semibold">{c.title}</h2></div>{c.has && <Tag tone="teal"><CheckCircle2 className="size-3.5" aria-hidden />{L("مفعّل", "Active")}</Tag>}</div>
          <p className="flex-1 text-sm text-muted-foreground">{c.body}</p>
          {quota[c.key] && <p className="text-xs text-muted-foreground" data-testid={`quota-${c.key}`}>{L(`لديك ${quota[c.key]!.used} من ${quota[c.key]!.max}`, `You have ${quota[c.key]!.used} of ${quota[c.key]!.max}`)}{full(c.key) ? L(" — وصلت للحد المسموح", " — limit reached") : ""}</p>}
          {c.key === "supplier" && !c.has && noCompanyForMerchant && <p className="rounded-lg bg-muted/60 p-3 text-xs text-muted-foreground" data-testid="company-first-note">{L("يُفتح حساب التاجر من حساب شركتك وبنفس رخصتها: أنشئ حساب الشركة أولاً.", "A merchant account is opened from your company account, on its licence: create the company account first.")}</p>}
          {numbers[c.key]?.length ? <ul className="space-y-1 text-xs text-muted-foreground" data-testid={`numbers-${c.key}`}>{numbers[c.key].map((n) => <li key={n.no}>{L("رقم الحساب", "Account no.")}: <RefNo no={n.no} />{n.label ? <> · {n.label}</> : null}</li>)}</ul> : null}
          {c.key === "buyer" && buyerForm.open && !c.has ? <div className="grid gap-3 rounded-lg border border-border p-3">
            <Field label={L("الاسم الكامل", "Full name")} htmlFor="b-name" required><Input id="b-name" value={buyerForm.fullName} onChange={(e) => setBuyerForm({ ...buyerForm, fullName: e.target.value })} maxLength={200} /></Field>
            <Field label={L("الإمارة", "Emirate")} htmlFor="b-em"><SimpleSelect id="b-em" value={buyerForm.emirateCode} onChange={(v) => setBuyerForm({ ...buyerForm, emirateCode: v })} options={[{ value: "", label: "—" }, ...cat.regionOptions()]} /></Field>
            <Button disabled={buyerForm.fullName.trim().length < 2 || onboard.isPending} onClick={async () => { await onboard.mutateAsync({ fullName: buyerForm.fullName.trim(), emirateCode: buyerForm.emirateCode || undefined }); await utils.me.bootstrap.invalidate(); await go("buyer", "/app"); }}>{onboard.isPending && <Spinner />}{L("تفعيل حساب المشتري", "Activate buyer account")}</Button>
            <CancelCreate variant="ghost" dirty={Boolean(buyerForm.emirateCode) || buyerForm.fullName.trim() !== (d.user.name ?? "").trim()} onStop={() => setBuyerForm((st) => ({ ...st, open: false }))} />
          </div> : <>
            {"note" in c && c.note && <p className="rounded-lg bg-muted/60 p-3 text-xs text-muted-foreground">{c.note}</p>}
            {<Button variant={c.has ? "outline" : "default"} disabled={sw.isPending} onClick={() => void (c.has ? c.open() : c.create())}>{c.has ? L("الانتقال إليه", "Go to it") : L("إنشاء", "Create")}<ArrowRight className="size-4 rtl:rotate-180" aria-hidden /></Button>}
            {c.has && "another" in c && c.another && !full(c.key) && <Button variant="ghost" size="sm" asChild><Link href={c.another.href}><Plus className="size-4" aria-hidden />{c.another.label}</Link></Button>}
          </>}
        </article>)}
      </div>
      <Note tone="privacy">{L("في كل الأنواع تبقى هوية مقدّم العرض مخفية عن المشتري حتى قبول العرض وترسيته.", "In every type, the offerer's identity stays hidden from the buyer until the offer is accepted and awarded.")} <Link href="/how-it-works" className="underline">{L("كيف تعمل المنافسة", "How competition works")}</Link></Note>
    </div>
  );
}
