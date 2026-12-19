import { useState } from "react";
import { Link, useLocation, useSearchParams } from "wouter";
import { toast } from "sonner";
import { ArrowLeft, Building2 } from "lucide-react";
import { useI18n } from "@/i18n";
import { trpc } from "@/lib/trpc";
import { errMsg } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { Note, PageHeader, Section, Spinner, StatusBadge } from "@/components/app/ui";
import { OrgProfileForm, OrgSwitcher, emptyOrgForm, orgHref, validateOrgForm } from "./_shared";

export default function CompanyNew() {
  const { L, t } = useI18n();
  const [, nav] = useLocation();
  const utils = trpc.useUtils();
  const regions = trpc.catalog.regions.useQuery(undefined, { staleTime: 5 * 60_000 });
  const [search] = useSearchParams();
  const presetType = search.get("type");
  const [value, setValue] = useState(() => (presetType === "buyer_company" || presetType === "provider_company" ? { ...emptyOrgForm(), type: presetType } : emptyOrgForm()));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const create = trpc.org.create.useMutation({ onError: (e) => toast.error(errMsg(e, t)) });
  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (create.isPending) return;
    const nextErrors = validateOrgForm(value, L);
    setErrors(nextErrors);
    if (Object.keys(nextErrors).length) { toast.error(L("تحقق من الحقول المطلوبة", "Check the required fields")); return; }
    try {
      const org = await create.mutateAsync({
        name: value.name.trim(), legalName: value.legalName.trim() || undefined,
        type: value.type as "buyer_company" | "provider_company" | "supplier", countryCode: "AE",
        emirateCode: value.emirateCode || undefined, taxRegNo: value.taxRegNo.trim() || undefined,
        email: value.email.trim() || undefined, phone: value.phone.trim() || undefined, website: value.website.trim() || undefined,
      });
      await utils.me.bootstrap.invalidate();
      await utils.org.get.invalidate({ orgId: org.id });
      toast.success(L("تم إنشاء المنظمة. أصبحت مالكها.", "Organization created. You are its owner."));
      // supplier organizations live in the merchant workspace
      nav(value.type === "supplier" ? `/supplier?org=${org.id}` : orgHref("/company", org.id));
    } catch { /* mutation onError reports the server error */ }
  }
  return <div className="mx-auto max-w-4xl">
    <OrgSwitcher className="mb-5" />
    <PageHeader title={L("أنشئ مساحة منظمتك", "Create your organization workspace")} subtitle={L("مركز واحد لأعضاء فريقك وموافقات المشتريات وفروعكم. يمكنك إنشاء أكثر من منظمة لاحقاً.", "One place for your team, procurement approvals and branches. You can create more organizations later.")} back={<Button variant="ghost" size="sm" asChild><Link href="/company"><ArrowLeft className="size-4 rtl:rotate-180" />{t("a.back")}</Link></Button>} />
    <form onSubmit={submit} className="space-y-5">
      <Section title={L("بيانات المنظمة", "Organization details")} description={L("يمكنك استكمال البيانات الاختيارية لاحقاً من الإعدادات.", "You can complete the optional details later in Settings.")}>
        <OrgProfileForm value={value} onChange={(v) => { setValue(v); setErrors({}); }} errors={errors} regions={regions.data?.filter((r) => r.kind === "emirate").map((r) => ({ value: r.code, label: L(r.nameAr, r.nameEn) })) ?? []} regionsLoading={regions.isLoading} regionError={regions.error} retryRegions={() => void regions.refetch()} disabled={create.isPending} mode="create" />
      </Section>
      <Note tone="info" title={L("التحقق من المنظمة يدوي", "Company verification is manual")}>
        <div className="flex flex-wrap items-center gap-2"><StatusBadge kind="verif" status="not_submitted" />{L("تتم مراجعة التحقق من قبل فريق labbio. إنشاء المساحة لا يعني توثيق المنظمة أو منح المزود صلاحية تقديم العروض.", "labbio staff review verification manually. Creating a workspace does not verify the company or authorize a provider to quote.")}</div>
        {value.type !== "buyer_company" ? <p className="mt-2">{L("بعد الإنشاء، أضف ملف مزود الخدمة واربطه بهذه المنظمة من مساحة المزود.", "After creation, complete the provider profile and link it to this organization in the provider workspace.")} <Link href="/provider/profile" className="font-semibold underline">{t("nav.profile")}</Link></p> : null}
      </Note>
      <Note>{t("m.noTaxInvoice")} {t("flags.free")}</Note>
      <div className="flex flex-wrap justify-end gap-2">
        <Button type="button" variant="outline" asChild><Link href="/company">{t("a.cancel")}</Link></Button>
        <Button type="submit" disabled={create.isPending}>{create.isPending ? <Spinner /> : <Building2 className="size-4" aria-hidden />}{L("إنشاء المنظمة", "Create organization")}</Button>
      </div>
    </form>
  </div>;
}
