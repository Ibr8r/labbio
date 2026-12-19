import { useMemo, useState } from "react";
import { Link, useLocation } from "wouter";
import { Store } from "lucide-react";
import { toast } from "sonner";
import { useI18n } from "@/i18n";
import { trpc } from "@/lib/trpc";
import { useMe } from "@/lib/me";
import { errMsg } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, Note, PageHeader, Section, SimpleSelect, Spinner } from "@/components/app/ui";
import { useProviderCatalog } from "../provider/_shared";

export default function SupplierRegister() {
  const { L } = useI18n();
  const me = useMe();
  const [, nav] = useLocation();
  const utils = trpc.useUtils();
  const cat = useProviderCatalog();
  const [f, setF] = useState({ name: "", legalName: "", emirateCode: "", taxRegNo: "", licenseNo: "", licenseAuthority: "", phone: "", email: "" });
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
      nav(`/supplier?org=${r.orgId}`);
    },
    onError: (e) => toast.error(errMsg(e)),
  });
  const hasProvider = Boolean(me.data?.provider);
  const valid = f.name.trim().length >= 2 && f.emirateCode && (!f.email || /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(f.email));
  const toggle = (list: string[], set: (v: string[]) => void, v: string) => set(list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <PageHeader title={L("حساب تاجر / مورّد", "Merchant / supplier account")} subtitle={L("أنشئ منشأتك التجارية بنفس حسابك الحالي. ستحصل على لوحة مستقلة للكتالوج والمخزون والطلبات والفواتير، وتنافس على طلبات الشراء والمزادات بهوية مخفية حتى الترسية.", "Create your trading business with your current sign-in. You get a separate workspace for catalog, stock, orders and invoices, and compete on purchase requests and auctions anonymously until award.")} />
      {hasProvider && <Note tone="info">{L("لديك ملف مزود خدمة بالفعل؛ سيبقى كما هو. لتقديم عروض باسم المنشأة الجديدة اربط ملف النشاط بها لاحقاً من «ملف النشاط».", "You already have a provider profile; it stays as is. To quote for the new business, link your business profile to it later from “Business profile”.")}</Note>}
      <Section title={L("بيانات المنشأة", "Business details")}>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={L("الاسم التجاري", "Trade name")} htmlFor="s-name" required><Input id="s-name" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} maxLength={200} /></Field>
          <Field label={L("الاسم القانوني", "Legal name")} htmlFor="s-legal"><Input id="s-legal" value={f.legalName} onChange={(e) => setF({ ...f, legalName: e.target.value })} maxLength={300} /></Field>
          <Field label={L("الإمارة", "Emirate")} htmlFor="s-em" required><SimpleSelect id="s-em" value={f.emirateCode} onChange={(v) => setF({ ...f, emirateCode: v })} placeholder={L("اختر", "Choose")} options={cat.regionOptions()} /></Field>
          <Field label={L("الرقم الضريبي (TRN)", "Tax registration no. (TRN)")} htmlFor="s-trn"><Input id="s-trn" dir="ltr" value={f.taxRegNo} onChange={(e) => setF({ ...f, taxRegNo: e.target.value })} maxLength={40} /></Field>
          <Field label={L("رقم الرخصة التجارية", "Trade licence no.")} htmlFor="s-lic"><Input id="s-lic" dir="ltr" value={f.licenseNo} onChange={(e) => setF({ ...f, licenseNo: e.target.value })} maxLength={60} /></Field>
          <Field label={L("جهة الإصدار", "Issuing authority")} htmlFor="s-auth"><Input id="s-auth" value={f.licenseAuthority} onChange={(e) => setF({ ...f, licenseAuthority: e.target.value })} maxLength={120} /></Field>
          <Field label={L("هاتف المنشأة", "Business phone")} htmlFor="s-phone"><Input id="s-phone" dir="ltr" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} maxLength={40} /></Field>
          <Field label={L("بريد المنشأة", "Business email")} htmlFor="s-email"><Input id="s-email" dir="ltr" type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} maxLength={320} /></Field>
        </div>
      </Section>
      {!hasProvider && <Section title={L("ما تورّده وأين", "What you supply and where")} description={L("تُستخدم لمطابقتك مع طلبات الشراء. يمكن تعديلها لاحقاً من ملف النشاط.", "Used to match you with purchase requests. You can change them later in your business profile.")}>
        <Input className="mb-3" placeholder={L("بحث في التصنيفات", "Search categories")} value={q} onChange={(e) => setQ(e.target.value)} />
        <div className="grid max-h-64 gap-2 overflow-y-auto rounded-lg border border-border p-3 sm:grid-cols-2">{options.map((o) => <label key={o.value} className="flex items-center gap-2 text-sm"><Checkbox checked={cats.includes(o.value)} onCheckedChange={() => toggle(cats, setCats, o.value)} />{o.label}</label>)}</div>
        <p className="mb-2 mt-4 text-sm font-medium">{L("مناطق التوريد", "Supply areas")}</p>
        <div className="flex flex-wrap gap-3">{cat.regionOptions().map((o) => <label key={o.value} className="flex items-center gap-2 text-sm"><Checkbox checked={areas.includes(o.value)} onCheckedChange={() => toggle(areas, setAreas, o.value)} />{o.label}</label>)}</div>
      </Section>}
      <div className="flex flex-wrap gap-2">
        <Button disabled={!valid || reg.isPending} onClick={() => reg.mutate({ name: f.name.trim(), legalName: f.legalName || undefined, emirateCode: f.emirateCode, taxRegNo: f.taxRegNo || undefined, licenseNo: f.licenseNo || undefined, licenseAuthority: f.licenseAuthority || undefined, phone: f.phone || undefined, email: f.email || undefined, categoryIds: cats, emirateCodes: areas })}>{reg.isPending ? <Spinner /> : <Store className="size-4" aria-hidden />}{L("إنشاء حساب التاجر", "Create merchant account")}</Button>
        <Button variant="ghost" asChild><Link href="/account/types">{L("رجوع", "Back")}</Link></Button>
      </div>
    </div>
  );
}
