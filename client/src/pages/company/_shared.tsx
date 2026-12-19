import { useMemo, type ReactNode, type ChangeEvent } from "react";
import type { inferRouterOutputs } from "@trpc/server";
import { Link, useSearchParams } from "wouter";
import { Building2 } from "lucide-react";
import type { AppRouter } from "../../../../server/routers";
import { trpc } from "@/lib/trpc";
import { useMe } from "@/lib/me";
import { useI18n } from "@/i18n";
import { ErrorState, Field, Note, PageHeader, SimpleSelect } from "@/components/app/ui";
import { Input } from "@/components/ui/input";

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
  const memberships = (me.data?.memberships ?? []).filter((m) => (m.type === "supplier") === inSupplier);
  const queryOrg = search.get("org");
  const selected = memberships.find((m) => m.orgId === queryOrg) ?? memberships[0];
  const orgId = selected?.orgId ?? "";
  const role = selected?.role ?? "reader";
  function selectOrg(id: string) {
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

export function OrgSwitcher({ className }: { className?: string }) {
  const { memberships, orgId, selectOrg } = useOrg();
  const { L } = useI18n();
  if (!memberships.length) return null;
  if (memberships.length === 1) {
    return <div className={`inline-flex min-w-0 max-w-full items-center gap-2 rounded-lg border border-border bg-card px-3 py-2 text-sm ${className ?? ""}`}><Building2 className="size-4 shrink-0 text-teal" aria-hidden /><span className="truncate">{memberships[0].name}</span></div>;
  }
  return <div className={`w-full min-w-0 sm:w-72 ${className ?? ""}`}>
    <SimpleSelect ariaLabel={L("اختيار المنظمة", "Choose organization")} value={orgId} onChange={selectOrg} options={Array.from(new Map(memberships.map((m) => [m.orgId, m])).values()).map((m) => ({ value: m.orgId, label: `${m.name} — ${roleLabel(m.role, L)}` }))} />
  </div>;
}

export function CompanyHeader({ title, subtitle, actions }: { title: string; subtitle?: string; actions?: ReactNode }) {
  return <><OrgSwitcher className="mb-5" /><PageHeader title={title} subtitle={subtitle} actions={actions} /></>;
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
};
export const emptyOrgForm = (): OrgFormValues => ({ name: "", legalName: "", type: "buyer_company", emirateCode: "", taxRegNo: "", email: "", phone: "", website: "" });
export function orgFormFrom(org: OrgDetail): OrgFormValues {
  return { name: org.name, legalName: org.legalName ?? "", type: org.type, emirateCode: org.emirateCode ?? "", taxRegNo: org.taxRegNo ?? "", email: org.email ?? "", phone: org.phone ?? "", website: org.website ?? "" };
}
export function validateOrgForm(v: OrgFormValues, L: (ar: string, en: string) => string): Record<string, string> {
  const e: Record<string, string> = {};
  if (v.name.trim().length < 2) e.name = L("أدخل اسماً لا يقل عن حرفين", "Enter a name of at least two characters");
  if (v.name.trim().length > 200) e.name = L("الاسم أطول من الحد المسموح", "The name exceeds the allowed length");
  if (v.legalName.length > 300) e.legalName = L("الاسم القانوني أطول من الحد المسموح", "The legal name exceeds the allowed length");
  if (!["buyer_company", "provider_company", "supplier"].includes(v.type)) e.type = L("اختر نوع المنظمة", "Choose an organization type");
  if (v.emirateCode.length > 8) e.emirateCode = L("رمز الإمارة غير صالح", "Invalid emirate code");
  if (v.taxRegNo.length > 40) e.taxRegNo = L("الرقم الضريبي أطول من الحد المسموح", "The TRN exceeds the allowed length");
  if (v.email && (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.email) || v.email.length > 320)) e.email = L("أدخل بريداً إلكترونياً صحيحاً", "Enter a valid email address");
  if (v.phone.length > 40) e.phone = L("رقم الهاتف أطول من الحد المسموح", "The phone number exceeds the allowed length");
  if (v.website && (v.website.length > 300 || !isWebUrl(v.website))) e.website = L("أدخل رابطاً يبدأ بـ http:// أو https://", "Enter a URL beginning with http:// or https://");
  return e;
}
function isWebUrl(v: string) {
  try { const u = new URL(v); return ["http:", "https:"].includes(u.protocol) && Boolean(u.hostname); } catch { return false; }
}

export function OrgProfileForm({ value, onChange, errors, regions, regionsLoading, regionError, retryRegions, disabled, showType = true, mode = "edit" }: {
  value: OrgFormValues; onChange: (v: OrgFormValues) => void; errors: Record<string, string>;
  regions: Array<{ value: string; label: string }>; regionsLoading?: boolean; regionError?: unknown; retryRegions?: () => void;
  disabled?: boolean; showType?: boolean; mode?: "create" | "edit";
}) {
  const { L } = useI18n();
  const field = (key: keyof OrgFormValues) => (e: ChangeEvent<HTMLInputElement>) => onChange({ ...value, [key]: e.target.value });
  const typeDescription = value.type === "buyer_company"
    ? L("تشترك منظمتك في شراء الخدمات. أضف الطلبات إلى مساحة الشركة ونظّم موافقاتها وفروعها.", "Your organization buys services. Post company requests and manage approvals and branches.")
    : L("تقدّم منظمتك الخدمات. يمكن ربط ملف المنظمة بملف المزود، مع إبقاء هويتها مخفية قبل الترسية.", "Your organization provides services. Link the organization to your provider profile; its identity stays hidden before award.");
  return <div className="space-y-5">
    <div className="grid gap-4 sm:grid-cols-2">
      <Field label={L("اسم المنظمة التجاري", "Trading / display name")} htmlFor="org-name" required error={errors.name}><Input id="org-name" value={value.name} onChange={field("name")} maxLength={200} required disabled={disabled} autoComplete="organization" /></Field>
      <Field label={L("الاسم القانوني (اختياري)", "Legal name (optional)")} htmlFor="org-legal" error={errors.legalName}><Input id="org-legal" value={value.legalName} onChange={field("legalName")} maxLength={300} disabled={disabled} /></Field>
      {showType ? <Field label={L("نوع المنظمة", "Organization type")} htmlFor="org-type" required error={errors.type} hint={L("لا يمكن تغيير النوع بعد الإنشاء", "The type cannot be changed after creation")}><SimpleSelect id="org-type" value={value.type} onChange={(v) => onChange({ ...value, type: v })} options={[{ value: "buyer_company", label: L("منظمة مشترية", "Buyer organization") }, { value: "provider_company", label: L("منظمة مزودة", "Provider organization") }, { value: "supplier", label: L("مورد", "Supplier") }]} disabled={disabled || mode === "edit"} /></Field> : null}
      <EmirateField id="org-emirate" value={value.emirateCode} onChange={(v) => onChange({ ...value, emirateCode: v })} regions={regions} loading={regionsLoading} regionError={regionError} onRetry={retryRegions} error={errors.emirateCode} />
    </div>
    {showType ? <Note>{typeDescription}</Note> : null}
    <div className="grid gap-4 sm:grid-cols-2">
      <Field label={L("الرقم الضريبي للمنشأة — TRN (اختياري)", "Tax registration number — TRN (optional)")} htmlFor="org-trn" error={errors.taxRegNo} hint={L("للمحفوظات والفواتير التي تصدرها منظمتك. labbio لا تصدر فاتورة ضريبية.", "For your records and invoices issued by your organization. labbio issues no tax invoice.")}><Input id="org-trn" value={value.taxRegNo} onChange={field("taxRegNo")} maxLength={40} disabled={disabled} dir="ltr" className="text-start" autoComplete="off" /></Field>
      <Field label={L("البريد الإلكتروني للمنظمة (اختياري)", "Organization email (optional)")} htmlFor="org-email" error={errors.email}><Input id="org-email" type="email" value={value.email} onChange={field("email")} maxLength={320} disabled={disabled} dir="ltr" className="text-start" autoComplete="organization" /></Field>
      <Field label={L("الهاتف (اختياري)", "Phone (optional)")} htmlFor="org-phone" error={errors.phone}><Input id="org-phone" type="tel" value={value.phone} onChange={field("phone")} maxLength={40} disabled={disabled} dir="ltr" className="text-start" autoComplete="organization" /></Field>
      <Field label={L("الموقع الإلكتروني (اختياري)", "Website (optional)")} htmlFor="org-web" error={errors.website}><Input id="org-web" type="url" value={value.website} onChange={field("website")} maxLength={300} placeholder="https://" disabled={disabled} dir="ltr" className="text-start" autoComplete="url" /></Field>
    </div>
  </div>;
}
