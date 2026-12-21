import { useMemo, useState } from "react";
import { useLocation } from "wouter";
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
import { Note, PageHeader, Section, Spinner, revealFirstError } from "@/components/app/ui";
import { useProviderCatalog } from "../provider/_shared";
import { OrgProfileForm, emptyOrgForm, orgPayload, validateOrgForm, type OrgFormValues } from "../company/_shared";

export default function SupplierRegister() {
  const { L } = useI18n();
  const me = useMe();
  const [, nav] = useLocation();
  const utils = trpc.useUtils();
  const cat = useProviderCatalog();
  const [f, setF] = useState<OrgFormValues>(() => ({ ...emptyOrgForm(), type: "supplier" }));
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
    const e = validateOrgForm(f, L, { isCreate: true, requireLicense: true });
    if (!hasProvider && !cats.length) e.cats = L("اختر فئة واحدة على الأقل مما تورّده", "Choose at least one category you supply");
    setErrors(e);
    if (Object.keys(e).length) { toast.error(L("تحقق من الحقول المطلوبة", "Check the required fields")); revealFirstError(); return; }
    const p = orgPayload(f);
    reg.mutate({ ...p, emirateCode: f.emirateCode, categoryIds: cats, emirateCodes: areas });
  }
  const hasProvider = Boolean(me.data?.provider);
  const dirty = JSON.stringify(f) !== JSON.stringify({ ...emptyOrgForm(), type: "supplier" }) || cats.length > 0 || areas.length > 0;
  const toggle = (list: string[], set: (v: string[]) => void, v: string) => set(list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <PageHeader title={L("حساب تاجر ومورّد", "Merchant & supplier account")} subtitle={L("أنشئ منشأتك التجارية بنفس حسابك الحالي. ستحصل على لوحة مستقلة للكتالوج والمخزون والطلبات والفواتير، وتنافس على طلبات الشراء والمزادات بهوية مخفية حتى الترسية.", "Create your trading business with your current sign-in. You get a separate workspace for catalog, stock, orders and invoices, and compete on purchase requests and auctions anonymously until award.")} />
      {me.data?.provider && <Note tone="info" className="mb-4">{me.data.provider.businessType === "supplier"
        ? L("ملف المنافسة لديك مرتبط بتاجر موجود، ولكل شخص ملف منافسة واحد: يعمل التاجر الجديد بالكتالوج والمخزون والطلبات والفواتير، وتبقى العروض من التاجر الأول.", "Your competition profile is linked to an existing merchant, and each person has one: the new merchant runs catalog, stock, orders and invoices, and offers stay with the first merchant.")
        : L("لديك ملف مزوّد خدمة، وهو ملف المنافسة الوحيد لك: يعمل التاجر بالكتالوج والمخزون والطلبات والفواتير، وتُقدَّم العروض من حساب المزوّد حتى لا تختلط.", "You have a service-provider profile, which is your one competition profile: the merchant runs catalog, stock, orders and invoices, and offers are made from the provider account so nothing mixes.")}</Note>}
      <Section title={L("بيانات المنشأة", "Business details")} description={L("الاسم بالعربية والإنجليزية إلزامي ويظهر حسب لغة الواجهة في العقود وأوامر الشراء بعد الترسية.", "Arabic and English names are required; after award they appear by interface language on contracts and purchase orders.")}>
        <OrgProfileForm value={f} onChange={(v) => { setF(v); setErrors({}); }} errors={errors} regions={cat.regionOptions()} regionsLoading={cat.isLoading} disabled={reg.isPending} showType={false} mode="create" />
      </Section>
      {!hasProvider && <Section title={<>{L("ما تورّده وأين", "What you supply and where")} <span className="text-destructive" aria-hidden>*</span></>} description={L("اختر فئة واحدة على الأقل؛ تُستخدم لمطابقتك مع طلبات الشراء. مناطق التوريد اختيارية (الافتراضي إمارة المنشأة). يمكن تعديلها لاحقاً.", "Choose at least one category; it matches you with purchase requests. Supply areas are optional (default: the business's emirate). You can change them later.")}>
        <Input className="mb-3" placeholder={L("بحث في التصنيفات", "Search categories")} value={q} onChange={(e) => setQ(e.target.value)} />
        {errors.cats && <p role="alert" className="mb-2 text-sm text-destructive">{errors.cats}</p>}
        {cats.length > 0 && <p className="mb-2 text-xs text-muted-foreground">{L(`المختار: ${cats.length}`, `Selected: ${cats.length}`)}</p>}
        <div className="grid max-h-64 gap-2 overflow-y-auto rounded-lg border border-border p-3 sm:grid-cols-2">{options.map((o) => <label key={o.value} className="flex items-center gap-2 text-sm"><Checkbox checked={cats.includes(o.value)} onCheckedChange={() => { toggle(cats, setCats, o.value); setErrors((x) => ({ ...x, cats: "" })); }} />{o.label}</label>)}</div>
        <p className="mb-2 mt-4 text-sm font-medium">{L("مناطق التوريد", "Supply areas")}</p>
        <div className="flex flex-wrap gap-3">{cat.regionOptions().map((o) => <label key={o.value} className="flex items-center gap-2 text-sm"><Checkbox checked={areas.includes(o.value)} onCheckedChange={() => toggle(areas, setAreas, o.value)} />{o.label}</label>)}</div>
      </Section>}
      <div className="flex flex-wrap gap-2">
        <Button disabled={reg.isPending} onClick={submit}>{reg.isPending ? <Spinner /> : <Store className="size-4" aria-hidden />}{L("إنشاء حساب التاجر", "Create merchant account")}</Button>
        <CancelCreate dirty={dirty} />
      </div>
    </div>
  );
}
