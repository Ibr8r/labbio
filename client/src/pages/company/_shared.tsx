import { useEffect, useMemo, type ReactNode, type ChangeEvent } from "react";
import type { inferRouterOutputs } from "@trpc/server";
import { Link, useSearchParams } from "wouter";

import type { AppRouter } from "../../../../server/routers";
import { trpc } from "@/lib/trpc";
import { useMe } from "@/lib/me";
import { getActiveOrg, pickOrg, setActiveOrg } from "@/lib/activeOrg";
import { SettingsTabs } from "@/components/app/SettingsTabs";
import { useI18n } from "@/i18n";
import { ErrorState, Field, Note, PageHeader, SimpleSelect } from "@/components/app/ui";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";

export const ORG_ROLES = ["owner", "manager", "procurement", "project_manager", "finance", "approver", "employee", "reader"] as const;
export type OrgRole = (typeof ORG_ROLES)[number];
export const INVITE_ROLES = ORG_ROLES.filter((r) => r !== "owner");
export const POLICY_ROLES = ["manager", "procurement", "finance", "approver", "owner"] as const;
export const ENTITY_TYPES = ["service_request", "purchase_order", "change_order", "award"] as const;
export type EntityType = (typeof ENTITY_TYPES)[number];
export type ApprovalStep = { step: number; orgRole: (typeof POLICY_ROLES)[number]; userId?: number; slaHours?: number };
export type OrgOutputs = inferRouterOutputs<AppRouter>;
export type Membership = NonNullable<ReturnType<typeof useMe>["data"]>["memberships"][number];
export type OrgDetail = OrgOutputs["org"]["get"];
export type MemberRow = OrgOutputs["org"]["members"][number];
export type BranchRow = OrgOutputs["org"]["branches"][number];
export type PolicyRow = Omit<OrgOutputs["org"]["approvalPolicies"][number], "steps"> & { steps: ApprovalStep[] };
export type ApprovalRow = OrgOutputs["org"]["myApprovals"][number];
export type RequestRow = OrgOutputs["request"]["mine"]["items"][number];
export type InvoiceRow = OrgOutputs["billing"]["list"]["items"][number];

export function useOrg() {
  const me = useMe();
  const [search, setSearch] = useSearchParams();
  const { L } = useI18n();
  // Supplier organizations live in the merchant workspace; the company workspace shows buyer/provider companies only.
  const inSupplier = typeof window !== "undefined" && window.location.pathname.startsWith("/supplier");
  const memberships = (me.data?.memberships ?? []).filter((m) => inSupplier ? m.type === "supplier" : m.type === "buyer_company");
  const queryOrg = search.get("org");
  const userId = me.data?.user.id;
  const area = inSupplier ? "supplier" : "company";
  // the link's company, else the one chosen last (so a menu link never silently shows another company), else the first
  const selected = pickOrg(memberships, queryOrg, getActiveOrg(userId, area));
  const orgId = selected?.orgId ?? "";
  const role = selected?.role ?? "reader";
  useEffect(() => { if (orgId) setActiveOrg(userId, area, orgId); }, [userId, area, orgId]);
  function selectOrg(id: string) {
    setActiveOrg(userId, area, id);
    const params = new URLSearchParams(search.toString());
    params.set("org", id);
    setSearch(params, { replace: true });
  }
  return { me, memberships, orgId, membership: selected, role, selectOrg, L };
}

/** Preserve the organization selection when moving between company pages. */
export function orgHref(path: string, orgId?: string) {
  return orgId ? `${path}?org=${encodeURIComponent(orgId)}` : path;
}

export function roleLabel(role: string, L: (ar: string, en: string) => string): string {
  const labels: Record<string, string> = {
    owner: L("المالك", "Owner"),
    manager: L("مدير", "Manager"),
    procurement: L("مسؤول مشتريات", "Procurement"),
    project_manager: L("مدير مشاريع", "Project manager"),
    finance: L("المالية", "Finance"),
    approver: L("معتمد", "Approver"),
    employee: L("موظف", "Employee"),
    reader: L("مطّلع", "Read only"),
  };
  return labels[role] ?? role;
}

export const roleOptions = (L: (ar: string, en: string) => string, roles: readonly string[] = ORG_ROLES) =>
  roles.map((role) => ({ value: role, label: roleLabel(role, L) }));

export function entityTypeLabel(value: string, L: (ar: string, en: string) => string): string {
  const labels: Record<string, string> = {
    service_request: L("طلب خدمة", "Service request"),
    purchase_order: L("أمر شراء", "Purchase order"),
    change_order: L("أمر تغيير", "Change order"),
    award: L("ترسية", "Award"),
  };
  return labels[value] ?? value;
}

/** Affordance only. All mutations still enforce this matrix on the server. */
export function orgCan(role: string, cap: "manage" | "invite" | "remove" | "branch" | "policy" | "approve" | "billing" | "invoice" | "create" | "publish"): boolean {
  const all = ["manage", "invite", "remove", "branch", "policy", "approve", "billing", "invoice", "create", "publish"];
  const caps: Record<string, string[]> = {
    owner: all,
    manager: all.filter((c) => !["remove", "billing"].includes(c)),
    procurement: ["create", "publish", "invoice"],
    project_manager: ["create"],
    finance: ["billing", "invoice"],
    approver: ["approve"],
    employee: ["create"],
    reader: [],
  };
  return caps[role]?.includes(cap) ?? false;
}

export function CompanyHeader({ title, subtitle, actions, tabs = false }: { title: string; subtitle?: string; actions?: ReactNode; tabs?: boolean }) {
  return <>{tabs && <SettingsTabs />}<PageHeader title={title} subtitle={subtitle} actions={actions} /></>;
}

export function CompanyLink({ href, children, orgId, className }: { href: string; children: ReactNode; orgId: string; className?: string }) {
  return <Link href={orgHref(href, orgId)} className={className}>{children}</Link>;
}

export function useRegions() {
  const query = trpc.catalog.regions.useQuery(undefined, { staleTime: 5 * 60_000 });
  const { L } = useI18n();
  const regions = useMemo(() => (query.data ?? []).filter((r) => r.kind === "emirate").map((r) => ({ value: r.code, label: L(r.nameAr, r.nameEn) })), [query.data, L]);
  return { ...query, regions };
}

export function EmirateField({ id, value, onChange, required = false, error, regions, loading, regionError, onRetry }: {
  id: string; value: string; onChange: (v: string) => void; required?: boolean; error?: string;
  regions: Array<{ value: string; label: string }>; loading?: boolean; regionError?: unknown; onRetry?: () => void;
}) {
  const { L } = useI18n();
  return <Field label={L("الإمارة", "Emirate")} htmlFor={id} required={required} error={error}>
    <SimpleSelect id={id} value={value || "__none"} onChange={(v) => onChange(v === "__none" ? "" : v)} disabled={loading} options={[{ value: "__none", label: L("اختر الإمارة", "Select emirate") }, ...regions]} ariaLabel={L("الإمارة", "Emirate")} />
    {regionError ? <ErrorState error={regionError} onRetry={onRetry} className="py-3" /> : null}
  </Field>;
}

export type OrgFormValues = {
  name: string; legalName: string; type: string; emirateCode: string;
  taxRegNo: string; email: string; phone: string; website: string;
  nameAr: string; nameEn: string; aboutAr: string; aboutEn: string;
  licenseNo: string; licenseAuthority: string; licenseExpiresAt: string;
  contactPersonName: string; contactPersonTitle: string; city: string; addressLine: string;
};
export const emptyOrgForm = (): OrgFormValues => ({ name: "", legalName: "", type: "buyer_company", emirateCode: "", taxRegNo: "", email: "", phone: "", website: "", nameAr: "", nameEn: "", aboutAr: "", aboutEn: "", licenseNo: "", licenseAuthority: "", licenseExpiresAt: "", contactPersonName: "", contactPersonTitle: "", city: "", addressLine: "" });
const ARABIC_RE = /[\u0600-\u06FF]/;
const LATIN_RE = /[A-Za-z]/;
export function orgFormFrom(org: OrgDetail): OrgFormValues {
  // companies created before bilingual names: put the old name in the field matching its script
  const legacyAr = !org.nameAr && !org.nameEn && ARABIC_RE.test(org.name) ? org.name : "";
  const legacyEn = !org.nameAr && !org.nameEn && !ARABIC_RE.test(org.name) ? org.name : "";
  const exp = org.licenseExpiresAt ? new Date(org.licenseExpiresAt) : null;
  return {
    name: org.name, legalName: org.legalName ?? "", type: org.type, emirateCode: org.emirateCode ?? "", taxRegNo: org.taxRegNo ?? "", email: org.email ?? "", phone: org.phone ?? "", website: org.website ?? "",
    nameAr: org.nameAr ?? legacyAr, nameEn: org.nameEn ?? legacyEn, aboutAr: org.aboutAr ?? "", aboutEn: org.aboutEn ?? "",
    licenseNo: org.licenseNo ?? "", licenseAuthority: org.licenseAuthority ?? "", licenseExpiresAt: exp && !Number.isNaN(exp.getTime()) ? exp.toISOString().slice(0, 10) : "",
    contactPersonName: org.contactPersonName ?? "", contactPersonTitle: org.contactPersonTitle ?? "", city: org.city ?? "", addressLine: org.addressLine ?? "",
  };
}
/** Fields for org.create / org.update (and supplier.register) from the form. */
export function orgPayload(v: OrgFormValues) {
  const opt = (s: string) => s.trim() || undefined;
  return {
    name: v.nameAr.trim() || v.nameEn.trim(), nameAr: v.nameAr.trim(), nameEn: v.nameEn.trim(), legalName: opt(v.legalName),
    emirateCode: opt(v.emirateCode), taxRegNo: opt(v.taxRegNo), email: opt(v.email), phone: opt(v.phone), website: opt(v.website),
    aboutAr: opt(v.aboutAr), aboutEn: opt(v.aboutEn), licenseNo: opt(v.licenseNo), licenseAuthority: opt(v.licenseAuthority),
    licenseExpiresAt: v.licenseExpiresAt ? new Date(`${v.licenseExpiresAt}T00:00:00`) : undefined,
    contactPersonName: opt(v.contactPersonName), contactPersonTitle: opt(v.contactPersonTitle), city: opt(v.city), addressLine: opt(v.addressLine),
  };
}
export function validateOrgForm(v: OrgFormValues, L: (ar: string, en: string) => string, opts: { isCreate?: boolean; requireLicense?: boolean } = {}): Record<string, string> {
  const e: Record<string, string> = {};
  if (v.nameAr.trim().length < 2) e.nameAr = L("أدخل اسم المنشأة بالعربية", "Enter the company name in Arabic");
  else if (!ARABIC_RE.test(v.nameAr)) e.nameAr = L("اكتب الاسم بحروف عربية", "Use Arabic letters");
  if (v.nameEn.trim().length < 2) e.nameEn = L("أدخل اسم المنشأة بالإنجليزية", "Enter the company name in English");
  else if (!LATIN_RE.test(v.nameEn) || ARABIC_RE.test(v.nameEn)) e.nameEn = L("اكتب الاسم بحروف لاتينية", "Use Latin letters");
  if (v.nameAr.length > 200 || v.nameEn.length > 200) e.nameAr = L("الاسم أطول من الحد المسموح", "The name exceeds the allowed length");
  if (v.legalName.length > 300) e.legalName = L("الاسم القانوني أطول من الحد المسموح", "The legal name exceeds the allowed length");
  if (!["buyer_company", "provider_company", "supplier"].includes(v.type)) e.type = L("اختر نوع الشركة", "Choose an organization type");
  if (v.emirateCode.length > 8) e.emirateCode = L("رمز الإمارة غير صالح", "Invalid emirate code");
  if (v.taxRegNo.length > 40) e.taxRegNo = L("الرقم الضريبي أطول من الحد المسموح", "The TRN exceeds the allowed length");
  else if (v.taxRegNo.trim() && !/^\d{15}$/.test(v.taxRegNo.replace(/[\s-]/g, ""))) e.taxRegNo = L("الرقم الضريبي في الإمارات 15 رقماً", "A UAE TRN has 15 digits");
  // a new business account (company, provider company, merchant) is created with its emirate and trade licence
  const needLicence = opts.isCreate || opts.requireLicense;
  if (opts.isCreate && !v.emirateCode) e.emirateCode = L("اختر الإمارة", "Choose the emirate");
  if (needLicence && v.licenseNo.replace(/[\s\-/.]/g, "").length < 3) e.licenseNo = L("أدخل رقم الرخصة التجارية", "Enter the trade licence number");
  if (needLicence && !v.licenseAuthority.trim()) e.licenseAuthority = L("أدخل جهة إصدار الرخصة", "Enter the issuing authority");
  if (opts.isCreate && !v.licenseExpiresAt) e.licenseExpiresAt = L("أدخل تاريخ انتهاء الرخصة", "Enter the licence expiry date");
  if (v.licenseExpiresAt && opts.isCreate && new Date(`${v.licenseExpiresAt}T23:59:59`).getTime() < Date.now()) e.licenseExpiresAt = L("الرخصة منتهية — جدّدها قبل التسجيل", "The licence has expired — renew it before registering");
  if (v.email && (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.email) || v.email.length > 320)) e.email = L("أدخل بريداً إلكترونياً صحيحاً", "Enter a valid email address");
  if (v.phone.length > 40) e.phone = L("رقم الهاتف أطول من الحد المسموح", "The phone number exceeds the allowed length");
  if (v.website && (v.website.length > 300 || !isWebUrl(v.website))) e.website = L("أدخل رابطاً يبدأ بـ http:// أو https://", "Enter a URL beginning with http:// or https://");
  if (v.aboutAr.length > 2000 || v.aboutEn.length > 2000) e.aboutAr = L("النبذة أطول من 2000 حرف", "About text exceeds 2,000 characters");
  return e;
}
function isWebUrl(v: string) {
  try { const u = new URL(v); return ["http:", "https:"].includes(u.protocol) && Boolean(u.hostname); } catch { return false; }
}

export function OrgProfileForm({ value, onChange, errors, regions, regionsLoading, regionError, retryRegions, disabled, showType = true, mode = "edit", licenceDateLocked = false }: {
  value: OrgFormValues; onChange: (v: OrgFormValues) => void; errors: Record<string, string>;
  regions: Array<{ value: string; label: string }>; regionsLoading?: boolean; regionError?: unknown; retryRegions?: () => void;
  disabled?: boolean; showType?: boolean; mode?: "create" | "edit";
  /** Verified (or opened from a company): the licence date is set by labbio staff when they approve the renewed licence. */
  licenceDateLocked?: boolean;
}) {
  const { L } = useI18n();
  const field = (key: keyof OrgFormValues) => (e: ChangeEvent<HTMLInputElement>) => onChange({ ...value, [key]: e.target.value });
  const typeDescription = value.type === "buyer_company"
    ? L("تشترك شركتك في شراء الخدمات. أضف الطلبات إلى مساحة الشركة ونظّم موافقاتها وفروعها.", "Your organization buys services. Post company requests and manage approvals and branches.")
    : L("تقدّم شركتك الخدمات. يمكن ربط ملف الشركة بملف المزود، مع إبقاء هويتها مخفية قبل الترسية.", "Your organization provides services. Link the organization to your provider profile; its identity stays hidden before award.");
  return <div className="space-y-5">
    <div className="grid gap-4 sm:grid-cols-2">
      <Field label={L("اسم المنشأة بالعربية", "Company name in Arabic")} htmlFor="org-name-ar" required error={errors.nameAr} hint={L("يظهر للمستخدمين بالواجهة العربية", "Shown in the Arabic interface")}><Input id="org-name-ar" dir="rtl" value={value.nameAr} onChange={field("nameAr")} maxLength={200} required disabled={disabled} autoComplete="organization" /></Field>
      <Field label={L("اسم المنشأة بالإنجليزية", "Company name in English")} htmlFor="org-name-en" required error={errors.nameEn} hint={L("يظهر للمستخدمين بالواجهة الإنجليزية", "Shown in the English interface")}><Input id="org-name-en" dir="ltr" className="text-start" value={value.nameEn} onChange={field("nameEn")} maxLength={200} required disabled={disabled} autoComplete="organization" /></Field>
      <Field label={L("الاسم القانوني (اختياري)", "Legal name (optional)")} htmlFor="org-legal" error={errors.legalName}><Input id="org-legal" value={value.legalName} onChange={field("legalName")} maxLength={300} disabled={disabled} /></Field>
      {showType ? <Field label={L("نوع الشركة", "Organization type")} htmlFor="org-type" required error={errors.type} hint={L("لا يمكن تغيير النوع بعد الإنشاء", "The type cannot be changed after creation")}><SimpleSelect id="org-type" value={value.type} onChange={(v) => onChange({ ...value, type: v })} options={[{ value: "buyer_company", label: L("شركة مشترية", "Buyer organization") }, { value: "provider_company", label: L("شركة مزودة", "Provider organization") }, { value: "supplier", label: L("مورد", "Supplier") }]} disabled={disabled || mode === "edit"} /></Field> : null}
      <EmirateField id="org-emirate" required={mode === "create"} value={value.emirateCode} onChange={(v) => onChange({ ...value, emirateCode: v })} regions={regions} loading={regionsLoading} regionError={regionError} onRetry={retryRegions} error={errors.emirateCode} />
    </div>
    {showType ? <Note>{typeDescription}</Note> : null}
    <div className="grid gap-4 sm:grid-cols-2">
      <Field label={L("الرقم الضريبي للمنشأة — TRN (اختياري)", "Tax registration number — TRN (optional)")} htmlFor="org-trn" error={errors.taxRegNo} hint={L("للمحفوظات والفواتير التي تصدرها شركتك. labbio لا تصدر فاتورة ضريبية.", "For your records and invoices issued by your organization. labbio issues no tax invoice.")}><Input id="org-trn" value={value.taxRegNo} onChange={field("taxRegNo")} maxLength={40} disabled={disabled} dir="ltr" className="text-start" autoComplete="off" /></Field>
      <Field label={L("البريد الإلكتروني للشركة (اختياري)", "Organization email (optional)")} htmlFor="org-email" error={errors.email}><Input id="org-email" type="email" value={value.email} onChange={field("email")} maxLength={320} disabled={disabled} dir="ltr" className="text-start" autoComplete="organization" /></Field>
      <Field label={L("الهاتف (اختياري)", "Phone (optional)")} htmlFor="org-phone" error={errors.phone}><Input id="org-phone" type="tel" value={value.phone} onChange={field("phone")} maxLength={40} disabled={disabled} dir="ltr" className="text-start" autoComplete="organization" /></Field>
      <Field label={L("الموقع الإلكتروني (اختياري)", "Website (optional)")} htmlFor="org-web" error={errors.website}><Input id="org-web" type="url" value={value.website} onChange={field("website")} maxLength={300} placeholder="https://" disabled={disabled} dir="ltr" className="text-start" autoComplete="url" /></Field>
    </div>
    <fieldset className="space-y-4 border-t border-border pt-5">
      <legend className="text-sm font-semibold">{L("الرخصة والمسؤول والعنوان", "Licence, responsible person and address")}</legend>
      <p className="text-xs text-muted-foreground">{mode === "create" ? L("بيانات الرخصة التجارية مطلوبة لإنشاء الحساب، وتُستخدم للتوثيق ولا تظهر لأي طرف قبل الترسية.", "The trade licence details are required to create the account; they are used for verification and never shown to the other party before award.") : L("تُستخدم للتوثيق ولا تظهر لأي طرف قبل الترسية.", "Used for verification; never shown to the other party before award.")}</p>
      <div className="grid gap-4 sm:grid-cols-3">
        <Field label={L("رقم الرخصة التجارية", "Trade licence no.")} htmlFor="org-lic" required={mode === "create"} error={errors.licenseNo}><Input id="org-lic" dir="ltr" className="text-start" value={value.licenseNo} onChange={field("licenseNo")} maxLength={60} disabled={disabled} /></Field>
        <Field label={L("جهة الإصدار", "Issuing authority")} htmlFor="org-lic-auth" required={mode === "create"} error={errors.licenseAuthority}><Input id="org-lic-auth" value={value.licenseAuthority} onChange={field("licenseAuthority")} maxLength={120} placeholder={L("مثال: دائرة التنمية الاقتصادية", "e.g. Department of Economic Development")} disabled={disabled} /></Field>
        <Field label={L("تاريخ انتهاء الرخصة", "Licence expiry date")} htmlFor="org-lic-exp" required={mode === "create"} error={errors.licenseExpiresAt} hint={licenceDateLocked ? L("يحدّثه فريق labbio عند اعتماد الرخصة المجدّدة: ارفعها من صفحة التوثيق.", "Updated by labbio staff when they approve the renewed licence: upload it on the verification page.") : undefined}><Input id="org-lic-exp" type="date" dir="ltr" className="text-start" value={value.licenseExpiresAt} onChange={field("licenseExpiresAt")} disabled={disabled || licenceDateLocked} data-testid="licence-date" /></Field>
        <Field label={L("اسم الشخص المسؤول", "Responsible person")} htmlFor="org-cp"><Input id="org-cp" value={value.contactPersonName} onChange={field("contactPersonName")} maxLength={200} disabled={disabled} autoComplete="name" /></Field>
        <Field label={L("المسمى الوظيفي", "Job title")} htmlFor="org-cp-title"><Input id="org-cp-title" value={value.contactPersonTitle} onChange={field("contactPersonTitle")} maxLength={120} disabled={disabled} autoComplete="organization-title" /></Field>
        <Field label={L("المدينة", "City")} htmlFor="org-city"><Input id="org-city" value={value.city} onChange={field("city")} maxLength={120} disabled={disabled} autoComplete="address-level2" /></Field>
      </div>
      <Field label={L("العنوان", "Address")} htmlFor="org-addr"><Input id="org-addr" value={value.addressLine} onChange={field("addressLine")} maxLength={400} disabled={disabled} autoComplete="street-address" /></Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={L("نبذة عن المنشأة بالعربية", "About (Arabic)")} htmlFor="org-about-ar" error={errors.aboutAr}><Textarea id="org-about-ar" dir="rtl" rows={3} value={value.aboutAr} onChange={(e) => onChange({ ...value, aboutAr: e.target.value })} maxLength={2000} disabled={disabled} /></Field>
        <Field label={L("نبذة عن المنشأة بالإنجليزية", "About (English)")} htmlFor="org-about-en"><Textarea id="org-about-en" dir="ltr" rows={3} value={value.aboutEn} onChange={(e) => onChange({ ...value, aboutEn: e.target.value })} maxLength={2000} disabled={disabled} /></Field>
      </div>
    </fieldset>
  </div>;
}

/**
 * What an unverified company may publish, shown before anyone hits the limit: renew-first for a
 * rejected / expired / suspended company, an "N of M open requests" meter for one not verified yet,
 * and a licence-expiry warning within 30 days.
 */
export function OrgPublishingNote({ org, className = "" }: { org: { id: string; type: string; verificationStatus: string; licenseExpiresAt?: Date | string | null; publishing?: { openRequests: number; openLimit: number | null; blocked: boolean } }; className?: string }) {
  const { L, locale } = useI18n();
  const p = org.publishing;
  const verifyHref = orgHref(org.type === "supplier" ? "/supplier/verification" : "/company/verification", org.id);
  const exp = org.licenseExpiresAt ? new Date(org.licenseExpiresAt) : null;
  const daysLeft = exp ? Math.ceil((exp.getTime() - Date.now()) / 86_400_000) : null;
  const notes: ReactNode[] = [];
  if (p?.blocked) notes.push(<Note key="b" tone="warn" title={L("لا يمكن النشر باسم المنشأة حالياً", "Publishing in the company's name is paused")}>{L("توثيق المنشأة منتهٍ أو مرفوض أو موقوف. جدّده لتعود للنشر؛ يمكنك حفظ الطلبات مسودات حتى ذلك الحين.", "The company's verification has expired, was rejected or is suspended. Renew it to publish again; you can keep saving requests as drafts.")} <Link className="font-semibold underline" href={verifyHref}>{L("انتقل إلى التوثيق", "Go to verification")}</Link></Note>);
  else if (p && p.openLimit != null) {
    const full = p.openRequests >= p.openLimit;
    notes.push(<Note key="l" tone={full ? "warn" : "info"} title={L(`طلبات مفتوحة: ${p.openRequests} من ${p.openLimit}`, `Open requests: ${p.openRequests} of ${p.openLimit}`)}>{full ? L("وصلت للحد المسموح للمنشآت غير الموثّقة. أغلق طلباً أو وثّق المنشأة لنشر المزيد.", "You reached the limit for unverified companies. Close a request or verify the company to publish more.") : L("المنشآت غير الموثّقة لها حد للطلبات المفتوحة في وقت واحد. التوثيق يزيل الحد ويزيد ثقة المزودين بطلباتك.", "Unverified companies have a limit on requests open at the same time. Verification removes it and makes providers trust your requests more.")} <Link className="font-semibold underline" href={verifyHref}>{L("وثّق المنشأة", "Verify the company")}</Link></Note>);
  }
  if (exp && daysLeft != null && daysLeft <= 30) notes.push(<Note key="x" tone="warn" title={daysLeft < 0 ? L("انتهت الرخصة التجارية", "Trade licence expired") : L(`الرخصة التجارية تنتهي خلال ${daysLeft} يوم`, `Trade licence expires in ${daysLeft} days`)}>{L("حدّث تاريخ الرخصة في ملف المنشأة وارفع الرخصة المجدّدة في التوثيق", "Update the licence date in the company profile and upload the renewed licence under Verification")} ({exp.toLocaleDateString(locale === "ar" ? "ar-AE" : "en-GB")}).</Note>);
  if (!notes.length) return null;
  return <div className={`space-y-3 ${className}`}>{notes}</div>;
}

