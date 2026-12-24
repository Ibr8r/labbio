import { CreateSteps } from "@/components/app/CreateSteps";
import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation, useSearch } from "wouter";
import { Plus, Save, Star, Tags } from "lucide-react";
import { toast } from "sonner";
import { CancelCreate } from "@/components/app/CancelCreate";
import { useI18n } from "@/i18n";
import { useMe, providerBase } from "@/lib/me";
import { trpc } from "@/lib/trpc";
import { errMsg } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { Textarea } from "@/components/ui/textarea";
import { ErrorState, Field, Note, Num, PageHeader, PageSkeleton, PrivacyNote, Section, SimpleSelect, SkeletonRows, Spinner, StatusBadge, Tag, revealFirstError } from "@/components/app/ui";
import { useProviderCatalog, type RouterInputs } from "./_shared";
import { PublicPageCard } from "./PublicPageCard";
import { WorkScheduleCard } from "@/components/app/WorkSchedule";
import { CompanyLogo } from "@/pages/company/CompanyFiles";
import { ProviderLogo } from "@/components/app/ProfilePhoto";
import { useCurrentAccount } from "@/components/app/HeaderMenus";

type BusinessType = "independent" | "company" | "supplier";
const BUSINESS_TYPES: readonly BusinessType[] = ["independent", "company", "supplier"];
const validBusinessType = (value: unknown, fallback: BusinessType = "independent"): BusinessType =>
  typeof value === "string" && (BUSINESS_TYPES as readonly string[]).includes(value) ? (value as BusinessType) : fallback;
type ProfileForm = {
  displayName: string; legalName: string; businessType: BusinessType; orgId: string; licenseNo: string; licenseAuthority: string;
  experienceYears: string; headline: string; bio: string; capacityNote: string; businessHours: string; categoryIds: string[]; emirateCodes: string[];
  /** A provider company made in the same step, when the person has none yet. */
  /** The person's buyer company the provider company is opened from (company first, same licence). */
  fromOrgId: string;
};
type ProfileInput = RouterInputs["provider"]["saveProfile"];
const initialForm = (): ProfileForm => ({ displayName: "", legalName: "", businessType: "independent", orgId: "", licenseNo: "", licenseAuthority: "", experienceYears: "0", headline: "", bio: "", capacityNote: "", businessHours: "", categoryIds: [], emirateCodes: [], fromOrgId: "" });
const displayText = (value: unknown) => value == null ? "" : typeof value === "string" ? value : JSON.stringify(value, null, 2);
const normalizeText = (value: string | null | undefined) => (value ?? "").trim();

export default function Profile() {
  const { t, L, bi } = useI18n();
  const me = useMe();
  const utils = trpc.useUtils();
  const [, navigate] = useLocation();
  const presetOrg = new URLSearchParams(useSearch()).get("org") ?? "";
  // inside a merchant account this page is that merchant's own competition profile (separate from the service-provider one)
  const merchantWs = providerBase() === "/supplier";
  const merchantAcc = useCurrentAccount("supplier");
  const merchantOrgId = merchantWs ? merchantAcc?.orgId ?? "" : "";
  const catalog = useProviderCatalog();
  const [catQuery, setCatQuery] = useState("");
  const profileQ = trpc.provider.profile.useQuery(undefined, { enabled: Boolean(me.data) });
  const profile = profileQ.data;
  const stats = trpc.provider.publicStats.useQuery(undefined, { enabled: Boolean(profile) });
  const [form, setForm] = useState<ProfileForm>(initialForm);
  const [attempted, setAttempted] = useState(false);
  const [lastStatus, setLastStatus] = useState<string | null>(null);
  const initialized = useRef("");
  // a service provider links to a provider company; a merchant's profile belongs to that merchant
  const isNew = !profile;
  const orgs = (me.data?.memberships ?? []).filter((m) => (form.businessType === "supplier" ? m.type === "supplier" : m.type === "provider_company"));
  const eligibleOrgs = orgs.filter((m) => m.role === "owner" || m.role === "manager");
  const selectedOrg = orgs.find((m) => m.orgId === form.orgId);
  const orgEligible = !form.orgId || Boolean(eligibleOrgs.find((m) => m.orgId === form.orgId));
  const orgOptions = [...eligibleOrgs.map((m) => ({ value: m.orgId, label: m.name })), ...(form.orgId && !eligibleOrgs.some((m) => m.orgId === form.orgId) ? [{ value: form.orgId, label: `${selectedOrg?.name ?? L("مساحة الشركة", "Company workspace")} — ${L("يلزم صلاحية المالك أو المدير", "Owner or manager access required")}` }] : [])];
  const currentStatus = lastStatus ?? profile?.verificationStatus ?? "not_submitted";
  const verified = profile?.verificationStatus === "verified";
  const identityChanged = verified && (normalizeText(form.displayName) !== normalizeText(profile?.displayName) || normalizeText(form.legalName) !== normalizeText(profile?.legalName) || normalizeText(form.licenseNo) !== normalizeText(profile?.licenseNo));
  const experience = /^\d+$/.test(form.experienceYears) && Number(form.experienceYears) <= 80;
  const categoriesValid = form.categoryIds.length <= 60;
  const independent = form.businessType === "independent";
  // a new company provider without a provider company creates it from this form (its licence is then required here)
  const newCompany = form.businessType === "company" && !eligibleOrgs.length && !profile?.orgId;
  // company first: the provider company is opened from one of the person's buyer companies, on its licence
  const sources = (me.data?.allowance?.sources ?? []).filter((x) => x.canProvider);
  const licenceMissing = isNew && independent && (form.licenseNo.replace(/[\s\-/.]/g, "").length < 3 || !form.licenseAuthority.trim());
  const specialtiesMissing = isNew && (!form.categoryIds.length || !form.emirateCodes.length);
  const catOptions = useMemo(() => catalog.categoryOptions().filter((o) => !catQuery || o.label.toLowerCase().includes(catQuery.toLowerCase())).slice(0, 80), [catalog, catQuery]);
  const newCompanyValid = sources.some((x) => x.orgId === form.fromOrgId);
  const orgValid = form.businessType === "independent" || (newCompany ? newCompanyValid : Boolean(form.orgId) && orgEligible && ["owner", "manager"].includes(selectedOrg?.role ?? ""));
  const ready = !profileQ.isLoading && !profileQ.error && Boolean(me.data);
  const save = trpc.provider.saveProfile.useMutation({
    onError: (error) => toast.error(errMsg(error, t)),
    onSuccess: async (result) => {
      const firstSave = !profile;
      setLastStatus(result.verificationStatus ?? "not_submitted");
      toast.success(L("حُفظ ملف المزود.", "Provider profile saved."));
      if (result.verificationStatus === "needs_information") toast.warning(L("يحتاج الملف معلومات إضافية قبل إعادة التوثيق.", "The profile needs additional information before re-verification."));
      await Promise.all([utils.provider.profile.invalidate(), utils.provider.publicStats.invalidate(), utils.provider.dashboard.invalidate(), utils.provider.docs.invalidate(), utils.me.bootstrap.invalidate(), utils.request.opportunities.invalidate(), utils.request.providerView.invalidate(), utils.quote.detail.invalidate()]);
      // documents at opening: a new independent provider continues to its documents (it is verified on its own);
      // a company provider is verified through its company, so it continues to specialties and coverage
      if (firstSave && form.businessType === "independent") {
        toast.info(L("ارفع الآن رخصتك أو تصريح العمل الحر وهويتك لإرسال الحساب للمراجعة.", "Now upload your licence or freelance permit and your ID to send the account for review."));
        navigate(`${providerBase()}/verification`);
      } else if (firstSave) navigate(`${providerBase()}/specialties`);
    },
  });

  useEffect(() => {
    if (!me.data || profileQ.isLoading || profileQ.error) return;
    const key = profile?.id ?? `new:${me.data.user.id}:${merchantOrgId}`;
    if (initialized.current === key) return;
    initialized.current = key;
    setForm(profile ? {
      displayName: profile.displayName, legalName: profile.legalName ?? "", businessType: validBusinessType(profile.businessType), orgId: profile.orgId ?? "",
      licenseNo: profile.licenseNo ?? "", licenseAuthority: profile.licenseAuthority ?? "", experienceYears: String(profile.experienceYears),
      headline: profile.headline ?? "", bio: profile.bio ?? "", capacityNote: profile.capacityNote ?? "", businessHours: displayText(profile.businessHours),
      categoryIds: profile.categoryIds, emirateCodes: profile.emirateCodes, fromOrgId: "",
    } : { ...initialForm(), ...(merchantOrgId ? { businessType: "supplier" as const, orgId: merchantOrgId, displayName: me.data.memberships.find((m) => m.orgId === merchantOrgId)?.name ?? "" } : presetOrg && me.data.memberships.some((m) => m.orgId === presetOrg && m.type === "provider_company") ? { businessType: "company" as const, orgId: presetOrg, displayName: me.data.memberships.find((m) => m.orgId === presetOrg)?.name ?? "" } : {}) });
    setLastStatus(profile?.verificationStatus ?? null);
  }, [me.data?.user.id, profileQ.isLoading, profileQ.error, profile, merchantOrgId]);

  const update = <K extends keyof ProfileForm>(key: K, value: ProfileForm[K]) => setForm((current) => ({ ...current, [key]: value }));
  const displayNameError = attempted && form.displayName.trim().length < 2 ? L("اكتب اسماً معروضاً من حرفين على الأقل.", "Enter a display name of at least 2 characters.") : null;
  const orgError = attempted && !orgValid ? L("اختر مساحة شركة أنت مالكها أو مديرها، أو أنشئ مساحة جديدة أولاً.", "Select a company workspace you own or manage, or create a new workspace first.") : null;
  const yearsError = attempted && !experience ? L("أدخل عدد سنوات صحيحاً بين 0 و80.", "Enter a whole number of years from 0 to 80.") : null;
  const licenseNoError = attempted && licenceMissing && form.licenseNo.replace(/[\s\-/.]/g, "").length < 3 ? L("أدخل رقم الرخصة التجارية أو تصريح العمل الحر.", "Enter the trade licence or freelance permit number.") : null;
  const licenseAuthError = attempted && licenceMissing && !form.licenseAuthority.trim() ? L("أدخل جهة الإصدار.", "Enter the issuing authority.") : null;
  const catsError = attempted && isNew && !form.categoryIds.length ? L("اختر تخصصاً واحداً على الأقل.", "Choose at least one specialty.") : null;
  const areasError = attempted && isNew && !form.emirateCodes.length ? L("اختر منطقة خدمة واحدة على الأقل.", "Choose at least one service area.") : null;

  function validate(): boolean {
    if (!form.displayName.trim() || form.displayName.trim().length < 2 || !experience || !orgValid || !categoriesValid || licenceMissing || specialtiesMissing || form.businessHours.length > 500) {
      toast.error(!categoriesValid ? L("لا يمكن اختيار أكثر من 60 تخصصاً.", "You can select no more than 60 specialties.") : L("راجع الحقول المطلوبة", "Review the required fields")); revealFirstError(); return false;
    }
    return true;
  }
  async function saveProfile() {
    setAttempted(true);
    if (!ready || save.isPending || !validate()) return;
    const businessType = validBusinessType(form.businessType, validBusinessType(profile?.businessType));
    const payload: ProfileInput = {
      displayName: form.displayName.trim(), legalName: form.legalName.trim() || undefined, businessType,
      orgId: businessType === "independent" || newCompany ? undefined : form.orgId || undefined,
      fromOrgId: newCompany ? form.fromOrgId : undefined,
      licenseNo: form.licenseNo.trim() || undefined, licenseAuthority: form.licenseAuthority.trim() || undefined,
      experienceYears: Number(form.experienceYears), headline: form.headline.trim() || undefined, bio: form.bio.trim() || undefined,
      capacityNote: form.capacityNote.trim() || undefined, businessHours: form.businessHours.trim() || undefined,
      categoryIds: [...new Set(form.categoryIds)], emirateCodes: [...new Set(form.emirateCodes)],
    };
    try { await save.mutateAsync(payload); } catch { /* onError displays the server message. */ }
  }

  if (me.isLoading || profileQ.isLoading) return <><PageHeader title={t("nav.profile")} /><PageSkeleton /></>;
  if (profileQ.error) return <><PageHeader title={t("nav.profile")} /><ErrorState error={profileQ.error} onRetry={() => void profileQ.refetch()} /></>;
  if (!me.data) return null;

  return (
    <div className="space-y-6">
      
      <PageHeader title={profile ? L("الملف التعريفي", "Public profile") : t("onb.providerTitle")} badge={<StatusBadge kind="verif" status={currentStatus} />} subtitle={L("عرّف المشترين بخبرتك وتخصصاتك ومناطق خدمتك، دون كشف هويتك قبل الترسية.", "Describe your experience, specializations and service areas without revealing your identity before award.")} />
      {!profile && !merchantWs && <CreateSteps steps={independent ? [L("بيانات النشاط", "Business details"), L("الوثائق الثبوتية", "Documents"), L("المراجعة", "Review")] : [L("الشركة والتخصصات", "Company and specialties"), L("التوثيق من شركتك", "Verified through your company")]} current={0} />}
      <PrivacyNote>{L("الاسم ورقم الترخيص تفاصيل خاصة للمراجعة، وليسا معاينة علنية. يرى المشتري الاسم المستعار والتحقق والخبرة والتقييمات فقط قبل الترسية.", "Your name and licence number are private review details, not a public preview. Buyers see an alias, verification, experience and reviews before award.")}</PrivacyNote>
      {currentStatus === "needs_information" && <Note tone="warn" title={t("st.verif.needs_information")}>{L("راجع البيانات، وأكمل المستندات المطلوبة من صفحة التوثيق، ثم يتحقق منها الفريق مرة أخرى. حفظ البيانات وحده لا يضمن إعادة اعتماد التوثيق.", "Check your details and complete the required documents on the verification page for staff to review again. Saving profile data alone does not guarantee renewed verification.")}</Note>}
      {currentStatus === "verified" && identityChanged && <Note tone="warn">{L("غيّرت الاسم المعروض أو الاسم القانوني أو رقم الترخيص. الحفظ يضع حالة التوثيق في «مطلوب معلومات» حتى يعيد الفريق المراجعة.", "You changed your display name, legal name or licence number. Saving moves verification to “needs information” until staff review it again.")}</Note>}
      {catalog.error && <ErrorState error={catalog.error} onRetry={catalog.retry} />}
      <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1fr)_22rem]">
        <form noValidate className="space-y-5" onSubmit={(event) => { event.preventDefault(); void saveProfile(); }}>
          <Section title={L("هوية النشاط ونوع المزود", "Business identity and provider type")}>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label={L("الاسم المعروض", "Display name")} htmlFor="provider-display-name" required error={displayNameError} hint={L("اسم خاص للمراجعة؛ لا يظهر للمشترين قبل الترسية.", "A private review name; hidden from buyers before award.")}><Input id="provider-display-name" value={form.displayName} maxLength={200} required onChange={(e) => update("displayName", e.target.value)} disabled={save.isPending} /></Field>
              <Field label={L("نوع المزود", "Provider type")} htmlFor="provider-business-type" required><SimpleSelect id="provider-business-type" value={form.businessType} onChange={(value) => { if (BUSINESS_TYPES.includes(value as BusinessType)) update("businessType", value as BusinessType); }} options={merchantWs || form.businessType === "supplier" ? [{ value: "supplier", label: L("تاجر ومورّد", "Merchant & supplier") }] : [{ value: "independent", label: L("مستقل (فرد)", "Independent (individual)") }, { value: "company", label: L("شركة", "Company") }]} ariaLabel={L("نوع المزود", "Provider type")} disabled={save.isPending || merchantWs} /></Field>
              <Field label={L("الاسم القانوني", "Legal name")} htmlFor="provider-legal-name" hint={independent ? L("اسم النشاط كما يظهر في الرخصة أو التصريح.", "The business name on the licence or permit.") : L("إن تُرك فارغاً يُستخدم اسم الشركة المرتبطة.", "Left empty, the linked company's name is used.")}><Input id="provider-legal-name" value={form.legalName} maxLength={300} onChange={(e) => update("legalName", e.target.value)} disabled={save.isPending} /></Field>
              <Field label={independent ? L("رقم الرخصة التجارية أو تصريح العمل الحر", "Trade licence or freelance permit no.") : L("رقم الرخصة التجارية", "Trade licence no.")} htmlFor="provider-license-no" required={isNew && independent} error={licenseNoError} hint={independent ? undefined : newCompany ? L("تُؤخذ من شركتك إن تُرك فارغاً.", "Taken from your company if left empty.") : L("إن تُرك فارغاً تُستخدم رخصة الشركة المرتبطة.", "Left empty, the linked company's licence is used.")}><Input id="provider-license-no" value={form.licenseNo} maxLength={60} onChange={(e) => update("licenseNo", e.target.value)} disabled={save.isPending} /></Field>
              <Field label={L("جهة إصدار الترخيص", "Licence authority")} htmlFor="provider-license-authority" required={isNew && independent} error={licenseAuthError}><Input id="provider-license-authority" value={form.licenseAuthority} maxLength={120} placeholder={L("مثال: DED أو DM أو ADGM — اكتب الجهة الصحيحة", "e.g. DED, DM or ADGM — enter the issuing authority")} onChange={(e) => update("licenseAuthority", e.target.value)} disabled={save.isPending} /></Field>
              <Field label={L("سنوات الخبرة", "Years of experience")} htmlFor="provider-experience" required error={yearsError}><Input id="provider-experience" type="text" inputMode="numeric" dir="ltr" className="num text-start" value={form.experienceYears} maxLength={2} onChange={(e) => update("experienceYears", e.target.value.replace(/[٠-٩]/g, (n) => String("٠١٢٣٤٥٦٧٨٩".indexOf(n))).replace(/[^0-9]/g, ""))} disabled={save.isPending} required /></Field>
              {form.businessType !== "independent" && !newCompany && <Field label={L("مساحة الشركة المرتبطة", "Linked company workspace")} htmlFor="provider-org" required className="sm:col-span-2" error={orgError} hint={L("شركة مزوّد خدمة أنت مالكها أو مديرها (شركات الشراء لا تُربط هنا).", "A service-provider company you own or manage (buyer companies are not linked here).")}><SimpleSelect id="provider-org" value={form.orgId} onChange={(value) => update("orgId", value)} options={orgOptions} placeholder={L("اختر مساحة الشركة", "Select company workspace")} ariaLabel={L("مساحة الشركة المرتبطة", "Linked company workspace")} disabled={save.isPending || !orgOptions.length} /></Field>}
            </div>
            {newCompany && <div className="mt-4 space-y-3 rounded-lg border p-4" data-testid="new-provider-company">
              {sources.length ? <>
                <p className="text-sm text-muted-foreground">{L("تُفتح شركة مزوّد الخدمة من شركتك وبنفس رخصتها التجارية، فلا تعيد كتابة بياناتها. اختر الشركة:", "The provider company is opened from your company, on the same trade licence, so you don't re-enter its details. Choose the company:")}</p>
                <Field label={L("الشركة (الرخصة التجارية)", "Company (trade licence)")} htmlFor="from-org" required error={attempted && !newCompanyValid ? L("اختر شركتك.", "Choose your company.") : null}><SimpleSelect id="from-org" value={form.fromOrgId} onChange={(v) => update("fromOrgId", v)} options={sources.map((x) => ({ value: x.orgId, label: `${L(x.nameAr || x.nameEn || x.name, x.nameEn || x.nameAr || x.name)}${x.orgNo ? ` · ${x.orgNo}` : ""}` }))} placeholder={L("اختر الشركة", "Choose the company")} ariaLabel={L("الشركة", "Company")} disabled={save.isPending} /></Field>
              </> : <Note tone="info" title={L("أنشئ حساب شركتك أولاً", "Create your company account first")}>
                {L("حساب مزوّد الخدمة كشركة يُفتح من حساب شركتك وبنفس رخصتها. أنشئ شركتك (الاسم والرخصة التجارية)، ثم ارجع هنا واخترها. أو اختر «مستقل (فرد)» إن كنت تعمل برخصة عمل حر.", "A company service-provider account is opened from your company account, on its licence. Create your company (name and trade licence), then come back and choose it. Or choose “Independent” if you work on a freelance permit.")}
                <div className="mt-3"><Button asChild size="sm"><Link href="/company/new?type=buyer_company&next=%2Fprovider%2Fprofile">{L("إنشاء حساب الشركة", "Create the company account")}</Link></Button></div>
              </Note>}
            </div>}
            {form.businessType !== "independent" && eligibleOrgs.length > 0 && !orgEligible && <Note tone="warn" className="mt-4">{L("المساحة المحفوظة غير متاحة بصلاحية المالك أو المدير. اختر مساحة مؤهلة أو عدّل صلاحيتك مع مالكها.", "The saved workspace is not available with owner or manager access. Select an eligible workspace or ask its owner to update your access.")}</Note>}
          </Section>
          <Section title={L("كيف تعرّف المشترين بنفسك؟", "How do you describe your work?")}>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label={L("عنوان مختصر", "Short headline")} htmlFor="provider-headline" className="sm:col-span-2"><Input id="provider-headline" value={form.headline} maxLength={300} onChange={(e) => update("headline", e.target.value)} disabled={save.isPending} /></Field>
              <Field label={L("نبذة عن خبرتك", "Experience biography")} htmlFor="provider-bio" className="sm:col-span-2"><Textarea id="provider-bio" rows={5} value={form.bio} maxLength={3000} onChange={(e) => update("bio", e.target.value)} disabled={save.isPending} /></Field>
              <Field label={L("طاقة العمل والمواعيد", "Capacity and working hours")} htmlFor="provider-capacity" hint={L("اذكر نطاق القدرة أو الأطقم المتاحة، دون أرقام غير موثقة.", "Describe available teams or capacity without unverified numbers.")}><Textarea id="provider-capacity" rows={3} value={form.capacityNote} maxLength={300} onChange={(e) => update("capacityNote", e.target.value)} disabled={save.isPending} /></Field>
              <Field label={L("ساعات العمل", "Business hours")} htmlFor="provider-hours" error={form.businessHours.length > 500 ? L("لا تتجاوز 500 حرف.", "Use no more than 500 characters.") : null}><Textarea id="provider-hours" rows={3} value={form.businessHours} maxLength={500} onChange={(e) => update("businessHours", e.target.value)} disabled={save.isPending} /></Field>
            </div>
          </Section>
          <Section title={L("التخصصات والتغطية", "Specialties & coverage")} description={L("تُدار التخصصات ومناطق الخدمة من مكان واحد: تبويب «التخصصات والتغطية».", "Specialties and service areas are managed in one place: the “Specialties & coverage” tab.")} actions={profile ? <Button asChild variant="outline" size="sm"><Link href={`${providerBase()}/specialties`}><Tags className="size-4" aria-hidden />{L("إدارة التخصصات والتغطية", "Manage specialties & coverage")}</Link></Button> : undefined}>
            {!profile ? <div className="space-y-4" data-testid="new-provider-specialties">
              <Field label={L("التخصصات", "Specialties")} htmlFor="provider-cat-search" required error={catsError} hint={L("ما تقدّمه من خدمات؛ تُطابق بها الطلبات. تضيف التفاصيل (النشاط الرئيسي، الكلمات المفتاحية) في الخطوة التالية.", "The services you offer; requests are matched on them. You add details (main activity, keywords) in the next step.")}>
                <Input id="provider-cat-search" placeholder={L("بحث في التخصصات", "Search specialties")} value={catQuery} onChange={(e) => setCatQuery(e.target.value)} disabled={save.isPending} />
              </Field>
              {form.categoryIds.length > 0 && <div className="flex flex-wrap gap-1.5">{form.categoryIds.map((id) => <Tag key={id} tone="teal">{catalog.categoryName(id)}</Tag>)}</div>}
              <div className="grid max-h-64 gap-2 overflow-y-auto rounded-lg border border-border p-3 sm:grid-cols-2">{catOptions.map((o) => <label key={o.value} className="flex items-center gap-2 text-sm"><Checkbox checked={form.categoryIds.includes(o.value)} onCheckedChange={() => update("categoryIds", form.categoryIds.includes(o.value) ? form.categoryIds.filter((x) => x !== o.value) : [...form.categoryIds, o.value])} disabled={save.isPending} />{o.label}</label>)}</div>
              <Field label={L("مناطق الخدمة", "Service areas")} htmlFor="provider-areas" required error={areasError}>
                <div id="provider-areas" className="flex flex-wrap gap-3">{catalog.regionOptions().map((o) => <label key={o.value} className="flex items-center gap-2 text-sm"><Checkbox checked={form.emirateCodes.includes(o.value)} onCheckedChange={() => update("emirateCodes", form.emirateCodes.includes(o.value) ? form.emirateCodes.filter((x) => x !== o.value) : [...form.emirateCodes, o.value])} disabled={save.isPending} />{o.label}</label>)}</div>
              </Field>
            </div> : (
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="rounded-lg border border-border bg-muted/30 p-3"><p className="text-xs text-muted-foreground">{L("التخصصات", "Specialties")}</p><p className="mt-1 text-lg font-semibold"><Num>{form.categoryIds.length}</Num></p>{form.categoryIds.length > 0 && <div className="mt-2 flex flex-wrap gap-1.5">{form.categoryIds.slice(0, 4).map((id) => <Tag key={id} tone="neutral">{catalog.categoryName(id)}</Tag>)}{form.categoryIds.length > 4 && <Tag><Plus className="size-3" aria-hidden /><Num>{form.categoryIds.length - 4}</Num></Tag>}</div>}</div>
                <div className="rounded-lg border border-border bg-muted/30 p-3"><p className="text-xs text-muted-foreground">{L("مناطق الخدمة", "Service areas")}</p><p className="mt-1 text-lg font-semibold"><Num>{form.emirateCodes.length}</Num></p>{form.emirateCodes.length > 0 && <p className="mt-2 text-xs text-muted-foreground">{form.emirateCodes.map(catalog.regionName).join(" · ")}</p>}</div>
              </div>
            )}
          </Section>
          <Note tone="warn">{L("تغيير الاسم المعروض أو الاسم القانوني أو رقم الترخيص بعد التوثيق يلزم إعادة المراجعة. حفظ الملف قد يضع حالة التوثيق في «مطلوب معلومات».", "Changing your display name, legal name or licence number after verification requires re-review. Saving may move verification to “needs information”.")}</Note>
          <div className="surface sticky bottom-20 flex flex-wrap items-center gap-3 p-4 lg:bottom-4"><p className="me-auto max-w-md text-xs text-muted-foreground">{L("حفظ الملف لا يفعّل التوثيق تلقائياً؛ ارفع المستندات للمراجعة.", "Saving a profile does not enable verification automatically; upload documents for review.")}</p>{!profile && <CancelCreate dirty={JSON.stringify(form) !== JSON.stringify(initialForm())} />}<Button type="submit" disabled={!ready || save.isPending || !categoriesValid || !orgValid}>{save.isPending ? <Spinner /> : <Save className="size-4" aria-hidden />}{t("a.save")}</Button></div>
        </form>

        <aside className="space-y-4 xl:sticky xl:top-6">
          <Section title={L("كيف يراك المشتري؟", "How buyers see you")} description={L("معاينة مجهولة الهوية قبل الترسية، وليست عرضاً للاسم الخاص.", "An anonymous preview before award, not a display of your private name.")}>
            <div className="rounded-xl border border-border bg-muted/30 p-4"><div className="flex items-center justify-between gap-2"><Tag tone="teal">{L("مقدم الخدمة", "Provider")} <Num>A</Num></Tag><StatusBadge kind="verif" status={profile?.verificationStatus ?? "not_submitted"} /></div><h3 className="mt-4 text-lg font-semibold">{form.headline || L("عنوان النشاط يظهر هنا", "Your headline appears here")}</h3><p className="mt-2 whitespace-pre-wrap text-sm text-muted-foreground">{form.bio || L("عرّف العملاء بخبرتك ونطاق عملك.", "Tell buyers about your experience and scope of work.")}</p>
              <div className="mt-4 flex flex-wrap gap-2"><Tag tone="gold"><Star className="size-3.5" aria-hidden />{profile && stats.data?.rating != null ? <><Num>{stats.data.rating}</Num> / 5</> : t("r.noReviews")}</Tag><Tag>{L("الخبرة", "Experience")}: <Num>{experience ? Number(form.experienceYears) : "—"}</Num> {L("سنوات", "years")}</Tag></div>
              {profile && stats.data && <p className="mt-3 text-xs text-muted-foreground"><Num>{stats.data.reviewCount}</Num> {t("r.reviews")} · <Num>{stats.data.completedCount}</Num> {L("مشروع مكتمل", "completed projects")}</p>}
              {form.categoryIds.length > 0 && <div className="mt-4"><p className="text-xs font-semibold">{L("التخصصات", "Specializations")}</p><div className="mt-2 flex flex-wrap gap-1.5">{form.categoryIds.slice(0, 5).map((id) => <Tag key={id} tone="neutral">{catalog.categoryName(id)}</Tag>)}{form.categoryIds.length > 5 && <Tag><Plus className="size-3" aria-hidden /><Num>{form.categoryIds.length - 5}</Num></Tag>}</div></div>}
              {form.emirateCodes.length > 0 && <div className="mt-3"><p className="text-xs font-semibold">{L("مناطق الخدمة", "Service areas")}</p><p className="mt-1 text-xs text-muted-foreground">{form.emirateCodes.map(catalog.regionName).join(" · ")}</p></div>}
            </div>
            <p className="mt-4 text-xs text-muted-foreground">{L("التقييمات والخبرة والمشاريع المكتملة حقائق من سجلك. لا يُنشأ تقييم عند غياب المراجعات، ولا تُستبدل شارة التوثيق بالدفع.", "Reviews, experience and completed projects come from your record. No rating is invented when there are no reviews, and verification cannot be bought.")}</p>
          </Section>
          {profile && <PublicPageCard profile={profile} />}
          {profile && <WorkScheduleCard />}
          {profile && <ProfileImageCard profileId={profile.id} orgId={profile.orgId ?? null} hasOwnLogo={Boolean((profile as { logoKey?: string | null }).logoKey)} />}
          <Note tone="privacy">{L("لن يظهر اسم النشاط أو رقم الترخيص أو بيانات التواصل في هذه المعاينة. تكشف الهوية للطرفين فقط بعد الترسية.", "Your business name, licence number and contact details are not shown in this preview. Identity is revealed to the two deal parties only after award.")}</Note>
        </aside>
      </div>
      <Note tone="legal">{t("flags.free")} {L("لا تحتفظ لبيبد بالأموال ولا تصدر فاتورة ضريبية. التوثيق ومراجعة المستندات يدويان.", "LabiBid holds no funds and issues no tax invoice. Verification and document review are manual.")}</Note>
    </div>
  );
}

/** The image the client sees after award (and on the public page): the company logo for a company profile, else the provider's own logo. */
function ProfileImageCard({ profileId, orgId, hasOwnLogo }: { profileId: string; orgId: string | null; hasOwnLogo: boolean }) {
  const me = useMe();
  const m = orgId ? me.data?.memberships.find((x) => x.orgId === orgId) : undefined;
  if (orgId) return m ? <CompanyLogo orgId={orgId} canManage={m.role === "owner" || m.role === "manager"} hasLogo={Boolean(m.hasLogo)} /> : null;
  return <ProviderLogo profileId={profileId} hasLogo={hasOwnLogo} />;
}
