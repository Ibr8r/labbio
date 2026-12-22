import { useMemo, useState } from "react";
import { Link, useLocation } from "wouter";
import { CancelCreate } from "@/components/app/CancelCreate";
import { Store } from "lucide-react";
import { toast } from "sonner";
import { useI18n } from "@/i18n";
import { trpc } from "@/lib/trpc";
import { useMe } from "@/lib/me";
import { errMsg } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, Note, PageHeader, Section, SimpleSelect, Spinner, revealFirstError } from "@/components/app/ui";
import { useProviderCatalog } from "../provider/_shared";
import { CreateSteps } from "@/components/app/CreateSteps";

export default function SupplierRegister() {
  const { L } = useI18n();
  const me = useMe();
  const [, nav] = useLocation();
  const utils = trpc.useUtils();
  const cat = useProviderCatalog();
  // company first: the merchant is opened from one of the person's companies, on its trade licence
  const allowance = me.data?.allowance;
  const sources = (allowance?.sources ?? []).filter((x) => x.canMerchant);
  const atLimit = Boolean(allowance && allowance.used.merchants >= allowance.limits.merchants);
  const [fromOrgId, setFromOrgId] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [cats, setCats] = useState<string[]>([]);
  const [areas, setAreas] = useState<string[]>([]);
  const [q, setQ] = useState("");
  const options = useMemo(() => cat.categoryOptions().filter((o) => !q || o.label.toLowerCase().includes(q.toLowerCase())).slice(0, 80), [cat, q]);
  const reg = trpc.supplier.register.useMutation({
    onSuccess: async (r) => {
      await utils.me.bootstrap.invalidate();
      await utils.supplier.myOrgs.invalidate();
      try { await utils.client.me.switchWorkspace.mutate({ workspace: "supplier" }); } catch { /* the gate shows the workspace anyway */ }
      toast.success(r.providerProfileCreated ? L("تم إنشاء حساب التاجر وملف المنافسة", "Merchant account and competition profile created") : L("تم إنشاء حساب التاجر", "Merchant account created"));
      // next: logo and verification documents
      nav(`/supplier/verification?org=${r.orgId}`);
    },
    onError: (e) => toast.error(errMsg(e)),
  });
  function submit() {
    const e: Record<string, string> = {};
    if (!sources.some((x) => x.orgId === fromOrgId)) e.from = L("اختر شركتك.", "Choose your company.");
    if (!cats.length) e.cats = L("اختر فئة واحدة على الأقل مما تورّده", "Choose at least one category you supply");
    setErrors(e);
    if (Object.keys(e).length) { toast.error(L("تحقق من الحقول المطلوبة", "Check the required fields")); revealFirstError(); return; }
    reg.mutate({ fromOrgId, categoryIds: cats, emirateCodes: areas } as never);
  }
  const dirty = Boolean(fromOrgId) || cats.length > 0 || areas.length > 0;
  const toggle = (list: string[], set: (v: string[]) => void, v: string) => set(list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <PageHeader title={L("حساب تاجر ومورّد", "Merchant & supplier account")} subtitle={L("أنشئ منشأتك التجارية بنفس حسابك الحالي. ستحصل على لوحة مستقلة للكتالوج والمخزون والطلبات والفواتير، وتنافس على طلبات الشراء والمزادات بهوية مخفية حتى الترسية.", "Create your trading business with your current sign-in. You get a separate workspace for catalog, stock, orders and invoices, and compete on purchase requests and auctions anonymously until award.")} />
      {me.data?.provider && <Note tone="info" className="mb-4">{L("سيحصل التاجر على ملف منافسة خاص به يقدّم منه عروضه باسمه، منفصلاً عن حساب مزوّد الخدمة. يبقى لكل شخص عرض واحد على الطلب الواحد من أحد حساباته.", "The merchant gets its own competition profile and makes offers in its own name, separate from the service-provider account. A person still makes one offer per request, from one of their accounts.")}</Note>}
      {!atLimit && <CreateSteps steps={[L("الشركة", "Company"), L("ما تورّده", "What you supply"), L("التوثيق من شركتك", "Verified through your company")]} current={!sources.length || !fromOrgId ? 0 : 1} />}
      {atLimit && allowance ? <Note tone="warn" title={L("وصلت للحد المسموح من حسابات التاجر", "You have reached the merchant account limit")} data-testid="merchant-limit">{L(`لديك ${allowance.used.merchants} من ${allowance.limits.merchants} حساب تاجر، وهو الحد المسموح لكل عميل. للمزيد تواصل مع الدعم.`, `You have ${allowance.used.merchants} of ${allowance.limits.merchants} merchant accounts, the limit per customer. For more, contact support.`)}</Note>
      : !sources.length ? <Note tone="info" title={L("أنشئ حساب شركتك أولاً", "Create your company account first")} data-testid="company-first">
        {L("حساب التاجر يُفتح من حساب شركتك وبنفس رخصتها التجارية. أنشئ شركتك (الاسم والرخصة)، ثم ارجع هنا واخترها.", "A merchant account is opened from your company account, on its trade licence. Create your company (name and licence), then come back and choose it.")}
        <div className="mt-3"><Button asChild size="sm"><Link href="/company/new?type=buyer_company&next=%2Fsupplier%2Fregister">{L("إنشاء حساب الشركة", "Create the company account")}</Link></Button></div>
      </Note>
      : <Section title={L("الشركة", "Company")} description={L("يُفتح حساب التاجر من شركتك وبنفس اسمها ورخصتها التجارية، فلا تعيد كتابة بياناتها.", "The merchant account is opened from your company, with its name and trade licence, so you don't re-enter its details.")}>
        <Field label={L("الشركة (الرخصة التجارية)", "Company (trade licence)")} htmlFor="from-org" required error={errors.from ?? null}><SimpleSelect id="from-org" value={fromOrgId} onChange={(v) => { setFromOrgId(v); setErrors({}); }} options={sources.map((x) => ({ value: x.orgId, label: `${L(x.nameAr || x.nameEn || x.name, x.nameEn || x.nameAr || x.name)}${x.orgNo ? ` · ${x.orgNo}` : ""}` }))} placeholder={L("اختر الشركة", "Choose the company")} ariaLabel={L("الشركة", "Company")} disabled={reg.isPending} /></Field>
      </Section>}
      {!atLimit && sources.length > 0 && <Section title={<>{L("ما تورّده وأين", "What you supply and where")} <span className="text-destructive" aria-hidden>*</span></>} description={L("اختر فئة واحدة على الأقل؛ تُستخدم لمطابقتك مع طلبات الشراء. مناطق التوريد اختيارية (الافتراضي إمارة المنشأة). يمكن تعديلها لاحقاً.", "Choose at least one category; it matches you with purchase requests. Supply areas are optional (default: the business's emirate). You can change them later.")}>
        <Input className="mb-3" placeholder={L("بحث في التصنيفات", "Search categories")} value={q} onChange={(e) => setQ(e.target.value)} />
        {errors.cats && <p role="alert" className="mb-2 text-sm text-destructive">{errors.cats}</p>}
        {cats.length > 0 && <p className="mb-2 text-xs text-muted-foreground">{L(`المختار: ${cats.length}`, `Selected: ${cats.length}`)}</p>}
        <div className="grid max-h-64 gap-2 overflow-y-auto rounded-lg border border-border p-3 sm:grid-cols-2">{options.map((o) => <label key={o.value} className="flex items-center gap-2 text-sm"><Checkbox checked={cats.includes(o.value)} onCheckedChange={() => { toggle(cats, setCats, o.value); setErrors((x) => ({ ...x, cats: "" })); }} />{o.label}</label>)}</div>
        <p className="mb-2 mt-4 text-sm font-medium">{L("مناطق التوريد", "Supply areas")}</p>
        <div className="flex flex-wrap gap-3">{cat.regionOptions().map((o) => <label key={o.value} className="flex items-center gap-2 text-sm"><Checkbox checked={areas.includes(o.value)} onCheckedChange={() => toggle(areas, setAreas, o.value)} />{o.label}</label>)}</div>
      </Section>}
      <div className="flex flex-wrap gap-2">
        {!atLimit && sources.length > 0 && <Button disabled={reg.isPending} onClick={submit}>{reg.isPending ? <Spinner /> : <Store className="size-4" aria-hidden />}{L("إنشاء حساب التاجر", "Create merchant account")}</Button>}
        <CancelCreate dirty={dirty} />
      </div>
    </div>
  );
}
