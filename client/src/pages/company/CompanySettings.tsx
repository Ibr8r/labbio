import { useState } from "react";
import { Link } from "wouter";
import { toast } from "sonner";
import { LockKeyhole, Save, ShieldCheck } from "lucide-react";
import { useI18n } from "@/i18n";
import { trpc } from "@/lib/trpc";
import { errMsg, fmtDate } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { ErrorState, KV, Note, PageSkeleton, Section, Spinner, StatusBadge, Tag } from "@/components/app/ui";
import { CompanyFiles } from "./CompanyFiles";
import { CompanyHeader, OrgProfileForm, orgCan, orgFormFrom, orgPayload, roleLabel, useOrg, useRegions, validateOrgForm, type OrgDetail } from "./_shared";

function ProfileEditor({ org, canManage }: { org: OrgDetail; canManage: boolean }) {
  const { L, t, locale } = useI18n();
  const { orgId, role } = useOrg();
  const utils = trpc.useUtils();
  const regions = useRegions();
  const [value, setValue] = useState(() => orgFormFrom(org));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const save = trpc.org.update.useMutation({ onError: (e) => toast.error(errMsg(e, t)) });
  const typeLabel = org.type === "buyer_company" ? L("منظمة مشترية", "Buyer organization") : org.type === "supplier" ? L("مورد", "Supplier") : L("منظمة مزودة", "Provider organization");
  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!canManage || save.isPending) return;
    const next = validateOrgForm(value, L);
    setErrors(next);
    if (Object.keys(next).length) return;
    try {
      const r = await save.mutateAsync({ orgId, ...orgPayload(value) });
      await Promise.all([utils.org.get.invalidate({ orgId }), utils.me.bootstrap.invalidate()]);
      if (r.reverificationRequired) toast.warning(L("حُفظت البيانات. تغيّرت بيانات قانونية فأُعيدت المنشأة للمراجعة.", "Saved. Legal details changed, so the company is back under review."));
      else toast.success(L("تم حفظ بيانات المنظمة", "Organization profile saved"));
    } catch { /* mutation onError reports the server error */ }
  }
  const emirate = regions.regions.find((r) => r.value === org.emirateCode)?.label ?? org.emirateCode ?? "—";
  return <>
    <Section title={L("ملف المنظمة", "Organization profile")} description={L("بيانات التواصل والهوية التجارية وقسمك الداخلي.", "Contact information, business identity and your internal departments.")}>
      <form onSubmit={submit} className="space-y-5"><OrgProfileForm value={value} onChange={(v) => { setValue(v); setErrors({}); }} errors={errors} regions={regions.regions} regionsLoading={regions.isLoading} regionError={regions.error} retryRegions={() => void regions.refetch()} disabled={!canManage || save.isPending} showType={false} />
        {!canManage ? <Note tone="info">{L("إعدادات الملف متاحة للمالك والمدير فقط. يمكنك الاطلاع على البيانات دون تعديل.", "Only owners and managers can edit profile settings. You can view the details without editing.")}</Note> : null}
        <div className="flex flex-wrap justify-end gap-2"><Button type="button" variant="outline" disabled={!canManage || save.isPending} onClick={() => { setValue(orgFormFrom(org)); setErrors({}); }}>{t("a.reset")}</Button><Button type="submit" disabled={!canManage || save.isPending} title={!canManage ? L("تحتاج صلاحية إدارة المنظمة", "Organization-management permission required") : undefined}>{save.isPending ? <Spinner /> : <Save className="size-4" aria-hidden />}{t("a.save")}</Button></div>
      </form>
    </Section>
    <div className="mt-5"><CompanyFiles orgId={orgId} canManage={canManage} verificationStatus={org.verificationStatus} verificationNote={org.verificationNote} hasLogo={Boolean(org.logoKey)} /></div>
    <div className="mt-5 grid gap-5 xl:grid-cols-2">
      <Section title={L("حالة المنظمة", "Organization status")}><KV items={[
        { k: L("دورك", "Your role"), v: roleLabel(role, L) },
        { k: L("النوع", "Type"), v: typeLabel },
        { k: L("حالة الوصول", "Access status"), v: <Tag tone={org.status === "active" ? "green" : "red"}>{org.status === "active" ? L("نشطة", "Active") : L("موقوفة", "Suspended")}</Tag> },
        { k: L("التحقق", "Verification"), v: <StatusBadge kind="verif" status={org.verificationStatus} /> },
        { k: L("الإمارة المسجّلة", "Registered emirate"), v: emirate },
        { k: L("الدولة", "Country"), v: org.countryCode === "AE" ? L("الإمارات العربية المتحدة", "United Arab Emirates") : org.countryCode },
        { k: L("تاريخ الإنشاء", "Created"), v: fmtDate(org.createdAt, locale) },
        { k: L("آخر تحديث", "Updated"), v: fmtDate(org.updatedAt, locale, true) },
      ]} />
        <Note tone="warn" className="mt-4">{L("الإيقاف وإعادة التفعيل وإجراءات المنظمة تتطلب موظفي labbio. لا يوجد حذف للمنظمة أو زر إيقاف في هذه الصفحة. لطلب مراجعة، استخدم تذكرة الدعم.", "Suspension, reactivation and organization actions are staff-only. There is no organization-deletion or suspension button here. Use a support ticket for a review request.")} <Link href="/app/support" className="font-semibold underline">{t("nav.support")}</Link></Note>
      </Section>
      <div className="space-y-5"><Section title={L("التدقيق والموافقة", "Audit and consent")}><Note icon={<LockKeyhole className="size-4" />}>{L("تُسجّل تغييرات المنظمة والدعوات والصلاحيات والموافقات في سجل التدقيق. ينقّح الخادم الحقول الحساسة مثل البريد والهاتف والاسم القانوني والرقم الضريبي قبل تسجيلها.", "Organization updates, invitations, role changes and approval decisions are audited. The server redacts sensitive fields such as email, phone, legal name and TRN before storing audit details.")}</Note><Note icon={<ShieldCheck className="size-4" />} className="mt-3">{L("تفاصيل المنظمة لا تُستخدم لعرضها للمزودين قبل الترسية. إدارة الموافقات المباشرة على بيانات المنظمة غير مهيأة؛ إرسال البريد وSMS والإشعارات الفورية عبر مزودين خارجيين غير مفعّل في هذه النسخة.", "Organization details are not disclosed to providers before award. Organization-data consent management is not configured; external email, SMS and push providers are not enabled in this build.")}</Note></Section><Note tone="legal">{t("legal.draft")} {t("m.noTaxInvoice")} {t("flags.free")}</Note></div>
    </div>
  </>;
}

export default function CompanySettings() {
  const { L } = useI18n();
  const { orgId, role, me } = useOrg();
  const query = trpc.org.get.useQuery({ orgId }, { enabled: Boolean(orgId) });
  if (me.isLoading || query.isLoading) return <PageSkeleton />;
  if (query.error) return <ErrorState error={query.error} onRetry={() => void query.refetch()} />;
  if (!query.data) return null;
  return <><CompanyHeader title={L("إعدادات المنظمة", "Organization settings")} subtitle={L("أبقِ ملف منظمتك محدثاً وتعرّف على نطاق الوصول والتدقيق.", "Keep your organization profile current and review access and audit policies.")} /><ProfileEditor key={orgId} org={query.data} canManage={orgCan(role, "manage")} /></>;
}
