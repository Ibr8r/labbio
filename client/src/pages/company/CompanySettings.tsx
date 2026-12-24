import { useState } from "react";
import { Link } from "wouter";
import { toast } from "sonner";
import { LockKeyhole, Save, ShieldCheck } from "lucide-react";
import { useI18n } from "@/i18n";
import { trpc } from "@/lib/trpc";
import { errMsg, fmtDate } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { ErrorState, KV, Note, PageSkeleton, Section, Spinner, StatusBadge, Tag } from "@/components/app/ui";
import { CompanyLogo } from "./CompanyFiles";
import { ExcludedProvidersSection } from "../shared/Warranty";
import { CompanyApiSection } from "./CompanyApi";
import { CompanyHeader, OrgProfileForm, orgCan, orgFormFrom, orgPayload, roleLabel, useOrg, useRegions, validateOrgForm, type OrgDetail } from "./_shared";

/** The owner pauses the company or merchant for a while and resumes it; staff suspension is separate and only staff lift it. */
function PauseControl({ org, isOwner }: { org: OrgDetail; isOwner: boolean }) {
  const { L, t } = useI18n();
  const utils = trpc.useUtils();
  const pause = trpc.org.setPaused.useMutation({
    onSuccess: async (_r, v) => { await Promise.all([utils.org.get.invalidate({ orgId: org.id }), utils.me.bootstrap.invalidate()]); toast.success(v.paused ? L("أُوقف الحساب مؤقتاً. حساباتك الأخرى تعمل كالمعتاد.", "Paused. Your other accounts keep working as usual.") : L("استُؤنف النشاط", "Resumed")); },
    onError: (e) => toast.error(errMsg(e, t)),
  });
  if (org.status !== "active") return <Note tone="warn" className="mt-4">{L("أوقفت إدارة لبيبد هذا الحساب، ولا يستطيع المالك إعادة تفعيله. لطلب مراجعة افتح تذكرة دعم. حساباتك الأخرى لا تتأثر.", "LabiBid staff suspended this account; the owner cannot reactivate it. Open a support ticket to ask for a review. Your other accounts are not affected.")}</Note>;
  return <div className="mt-4 rounded-lg border border-border p-3">
    <p className="text-sm font-medium">{org.pausedAt ? L("هذا الحساب موقوف مؤقتاً", "This account is paused") : L("إيقاف مؤقت", "Pause for a while")}</p>
    <p className="mt-1 text-xs text-muted-foreground">{L("الإيقاف المؤقت يمنع الطلبات والعروض والترسيات الجديدة باسم هذا الحساب فقط. العمل القائم والسجلات وحساباتك الأخرى (الشخصي والشركات الأخرى والمزوّد) تبقى كما هي.", "A pause blocks new requests, offers and awards in this account's name only. Open work, records and your other accounts (personal, other companies, provider) stay as they are.")}</p>
    {isOwner
      ? <Button className="mt-3" size="sm" variant={org.pausedAt ? "default" : "outline"} disabled={pause.isPending} onClick={() => pause.mutate({ orgId: org.id, paused: !org.pausedAt })} data-testid="org-pause">{pause.isPending && <Spinner />}{org.pausedAt ? L("استئناف النشاط", "Resume") : L("إيقاف مؤقت لهذا الحساب فقط", "Pause this account only")}</Button>
      : <p className="mt-2 text-xs text-muted-foreground">{L("المالك وحده يستطيع الإيقاف المؤقت والاستئناف.", "Only the owner can pause and resume.")}</p>}
  </div>;
}

function ProfileEditor({ org, canManage }: { org: OrgDetail; canManage: boolean }) {
  const { L, t, locale } = useI18n();
  const { orgId, role } = useOrg();
  const utils = trpc.useUtils();
  const regions = useRegions();
  const [value, setValue] = useState(() => orgFormFrom(org));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const save = trpc.org.update.useMutation({ onError: (e) => toast.error(errMsg(e, t)) });
  const typeLabel = org.type === "buyer_company" ? L("شركة مشترية", "Buyer organization") : org.type === "supplier" ? L("مورد", "Supplier") : L("شركة مزودة", "Provider organization");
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
      else toast.success(L("تم حفظ بيانات الشركة", "Organization profile saved"));
    } catch { /* mutation onError reports the server error */ }
  }
  const emirate = regions.regions.find((r) => r.value === org.emirateCode)?.label ?? org.emirateCode ?? "—";
  return <>
    <Section title={L("ملف الشركة", "Organization profile")} description={L("بيانات التواصل والهوية التجارية وقسمك الداخلي.", "Contact information, business identity and your internal departments.")}>
      <form noValidate onSubmit={submit} className="space-y-5"><OrgProfileForm licenceDateLocked={org.verificationStatus === "verified" || Boolean(org.sourceOrgId)} value={value} onChange={(v) => { setValue(v); setErrors({}); }} errors={errors} regions={regions.regions} regionsLoading={regions.isLoading} regionError={regions.error} retryRegions={() => void regions.refetch()} disabled={!canManage || save.isPending} showType={false} />
        {!canManage ? <Note tone="info">{L("إعدادات الملف متاحة للمالك والمدير فقط. يمكنك الاطلاع على البيانات دون تعديل.", "Only owners and managers can edit profile settings. You can view the details without editing.")}</Note> : null}
        <div className="flex flex-wrap justify-end gap-2"><Button type="button" variant="outline" disabled={!canManage || save.isPending} onClick={() => { setValue(orgFormFrom(org)); setErrors({}); }}>{t("a.reset")}</Button><Button type="submit" disabled={!canManage || save.isPending} title={!canManage ? L("تحتاج صلاحية إدارة الشركة", "Organization-management permission required") : undefined}>{save.isPending ? <Spinner /> : <Save className="size-4" aria-hidden />}{t("a.save")}</Button></div>
      </form>
    </Section>
    <div className="mt-5 grid gap-5 xl:grid-cols-2">
      <Section title={L("حالة الشركة", "Organization status")}><KV items={[
        { k: L("دورك", "Your role"), v: roleLabel(role, L) },
        { k: L("النوع", "Type"), v: typeLabel },
        { k: L("حالة الوصول", "Access status"), v: <Tag tone={org.status !== "active" ? "red" : org.pausedAt ? "gold" : "green"}>{org.status !== "active" ? L("موقوفة من الإدارة", "Suspended by staff") : org.pausedAt ? L("موقوفة مؤقتاً من المالك", "Paused by the owner") : L("نشطة", "Active")}</Tag> },
        { k: L("التحقق", "Verification"), v: <StatusBadge kind="verif" status={org.verificationStatus} /> },
        { k: L("الإمارة المسجّلة", "Registered emirate"), v: emirate },
        { k: L("الدولة", "Country"), v: org.countryCode === "AE" ? L("الإمارات العربية المتحدة", "United Arab Emirates") : org.countryCode },
        { k: L("تاريخ الإنشاء", "Created"), v: fmtDate(org.createdAt, locale) },
        { k: L("آخر تحديث", "Updated"), v: fmtDate(org.updatedAt, locale, true) },
      ]} />
        <PauseControl org={org} isOwner={role === "owner"} />
      </Section>
      <div className="space-y-5"><CompanyLogo orgId={orgId} canManage={canManage} hasLogo={Boolean(org.logoKey)} /><Section title={L("التدقيق والموافقة", "Audit and consent")}><Note icon={<LockKeyhole className="size-4" />}>{L("تُسجّل تغييرات الشركة والدعوات والصلاحيات والموافقات في سجل التدقيق. تنقّح المنصة الحقول الحساسة مثل البريد والهاتف والاسم القانوني والرقم الضريبي قبل تسجيلها.", "Organization updates, invitations, role changes and approval decisions are audited. The platform redacts sensitive fields such as email, phone, legal name and TRN before storing audit details.")}</Note><Note icon={<ShieldCheck className="size-4" />} className="mt-3">{L("تفاصيل الشركة لا تُستخدم لعرضها للمزودين قبل الترسية. إدارة الموافقات المباشرة على بيانات الشركة غير مهيأة؛ إرسال البريد والرسائل النصية والإشعارات الفورية عبر مزودين خارجيين غير مفعّل في هذه النسخة.", "Organization details are not disclosed to providers before award. Organization-data consent management is not configured; external email, SMS and push providers are not enabled in this build.")}</Note></Section><Note tone="legal">{t("legal.draft")} {t("m.noTaxInvoice")} {t("flags.free")}</Note></div>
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
  return <><CompanyHeader tabs title={L("ملف المنشأة", "Company profile")} subtitle={L("بيانات المنشأة بالعربية والإنجليزية والرخصة والشعار. المستندات في تبويب «التوثيق».", "Company details in Arabic and English, licence and logo. Documents are in the “Verification” tab.")} /><ProfileEditor key={orgId} org={query.data} canManage={orgCan(role, "manage")} /><ExcludedProvidersSection orgId={orgId} canManage={role === "owner" || role === "manager"} />{query.data.type === "buyer_company" && orgCan(role, "manage") ? <CompanyApiSection orgId={orgId} /> : null}</>;
}
