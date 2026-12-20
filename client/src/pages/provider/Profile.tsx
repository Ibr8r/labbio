import { useEffect, useRef, useState } from "react";
import { Link } from "wouter";
import { Check, ChevronDown, Plus, Save, ShieldCheck, Star, X } from "lucide-react";
import { toast } from "sonner";
import { useI18n } from "@/i18n";
import { useMe, providerBase } from "@/lib/me";
import { trpc } from "@/lib/trpc";
import { errMsg } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { ErrorState, Field, Note, Num, PageHeader, PageSkeleton, PrivacyNote, Section, SimpleSelect, SkeletonRows, Spinner, StatusBadge, Tag } from "@/components/app/ui";
import { useProviderCatalog, type RouterInputs } from "./_shared";

type BusinessType = "independent" | "company" | "supplier";
const BUSINESS_TYPES: readonly BusinessType[] = ["independent", "company", "supplier"];
const validBusinessType = (value: unknown, fallback: BusinessType = "independent"): BusinessType =>
  typeof value === "string" && (BUSINESS_TYPES as readonly string[]).includes(value) ? (value as BusinessType) : fallback;
type ProfileForm = {
  displayName: string; legalName: string; businessType: BusinessType; orgId: string; licenseNo: string; licenseAuthority: string;
  experienceYears: string; headline: string; bio: string; capacityNote: string; businessHours: string; categoryIds: string[]; emirateCodes: string[];
};
type ProfileInput = RouterInputs["provider"]["saveProfile"];
const initialForm = (): ProfileForm => ({ displayName: "", legalName: "", businessType: "independent", orgId: "", licenseNo: "", licenseAuthority: "", experienceYears: "0", headline: "", bio: "", capacityNote: "", businessHours: "", categoryIds: [], emirateCodes: [] });
const displayText = (value: unknown) => value == null ? "" : typeof value === "string" ? value : JSON.stringify(value, null, 2);
const normalizeText = (value: string | null | undefined) => (value ?? "").trim();

export default function Profile() {
  const { t, L, bi } = useI18n();
  const me = useMe();
  const utils = trpc.useUtils();
  const catalog = useProviderCatalog();
  const profileQ = trpc.provider.profile.useQuery(undefined, { enabled: Boolean(me.data) });
  const profile = profileQ.data;
  const stats = trpc.provider.publicStats.useQuery(undefined, { enabled: Boolean(profile) });
  const [form, setForm] = useState<ProfileForm>(initialForm);
  const [search, setSearch] = useState("");
  const [pickerOpen, setPickerOpen] = useState(false);
  const [attempted, setAttempted] = useState(false);
  const [lastStatus, setLastStatus] = useState<string | null>(null);
  const initialized = useRef("");
  const orgs = (me.data?.memberships ?? []).filter((m) => m.type !== "buyer_company");
  const eligibleOrgs = orgs.filter((m) => m.role === "owner" || m.role === "manager");
  const selectedOrg = orgs.find((m) => m.orgId === form.orgId);
  const orgEligible = !form.orgId || Boolean(eligibleOrgs.find((m) => m.orgId === form.orgId));
  const orgOptions = [...eligibleOrgs.map((m) => ({ value: m.orgId, label: m.name })), ...(form.orgId && !eligibleOrgs.some((m) => m.orgId === form.orgId) ? [{ value: form.orgId, label: `${selectedOrg?.name ?? L("مساحة الشركة", "Company workspace")} — ${L("يلزم صلاحية المالك أو المدير", "Owner or manager access required")}` }] : [])];
  const currentStatus = lastStatus ?? profile?.verificationStatus ?? "not_submitted";
  const verified = profile?.verificationStatus === "verified";
  const identityChanged = verified && (normalizeText(form.displayName) !== normalizeText(profile?.displayName) || normalizeText(form.legalName) !== normalizeText(profile?.legalName) || normalizeText(form.licenseNo) !== normalizeText(profile?.licenseNo));
  const experience = /^\d+$/.test(form.experienceYears) && Number(form.experienceYears) <= 80;
  const categoriesValid = form.categoryIds.length <= 60;
  const orgValid = form.businessType === "independent" || (Boolean(form.orgId) && orgEligible && ["owner", "manager"].includes(selectedOrg?.role ?? ""));
  const unknownAreas = form.emirateCodes.filter((code) => !catalog.emirates.some((region) => region.code === code));
  const knownCategoryIds = new Set(catalog.byId.keys());
  const unknownCategories = form.categoryIds.filter((id) => !knownCategoryIds.has(id));
  const ready = !profileQ.isLoading && !profileQ.error && Boolean(me.data);
  const save = trpc.provider.saveProfile.useMutation({
    onError: (error) => toast.error(errMsg(error, t)),
    onSuccess: async (result) => {
      setLastStatus(result.verificationStatus ?? "not_submitted");
      toast.success(L("حُفظ ملف المزود.", "Provider profile saved."));
      if (result.verificationStatus === "needs_information") toast.warning(L("يحتاج الملف معلومات إضافية قبل إعادة التوثيق.", "The profile needs additional information before re-verification."));
      await Promise.all([utils.provider.profile.invalidate(), utils.provider.publicStats.invalidate(), utils.provider.dashboard.invalidate(), utils.provider.docs.invalidate(), utils.me.bootstrap.invalidate(), utils.request.opportunities.invalidate(), utils.request.providerView.invalidate(), utils.quote.detail.invalidate()]);
    },
  });

  useEffect(() => {
    if (!me.data || profileQ.isLoading || profileQ.error) return;
    const key = profile?.id ?? `new:${me.data.user.id}`;
    if (initialized.current === key) return;
    initialized.current = key;
    setForm(profile ? {
      displayName: profile.displayName, legalName: profile.legalName ?? "", businessType: validBusinessType(profile.businessType), orgId: profile.orgId ?? "",
      licenseNo: profile.licenseNo ?? "", licenseAuthority: profile.licenseAuthority ?? "", experienceYears: String(profile.experienceYears),
      headline: profile.headline ?? "", bio: profile.bio ?? "", capacityNote: profile.capacityNote ?? "", businessHours: displayText(profile.businessHours),
      categoryIds: profile.categoryIds, emirateCodes: profile.emirateCodes,
    } : initialForm());
    setLastStatus(profile?.verificationStatus ?? null);
  }, [me.data?.user.id, profileQ.isLoading, profileQ.error, profile]);

  const update = <K extends keyof ProfileForm>(key: K, value: ProfileForm[K]) => setForm((current) => ({ ...current, [key]: value }));
  const addCategory = (id: string) => { if (form.categoryIds.includes(id) || form.categoryIds.length >= 60) return; update("categoryIds", [...form.categoryIds, id]); setSearch(""); };
  const filteredCategories = catalog.categories.filter((category) => (category.level === 2 || category.level === 3) && !form.categoryIds.includes(category.id) && `${category.nameAr} ${category.nameEn} ${catalog.categoryBreadcrumb(category.id)}`.toLowerCase().includes(search.trim().toLowerCase())).slice(0, 60);
  const displayNameError = attempted && form.displayName.trim().length < 2 ? L("اكتب اسماً معروضاً من حرفين على الأقل.", "Enter a display name of at least 2 characters.") : null;
  const orgError = attempted && !orgValid ? L("اختر مساحة شركة أنت مالكها أو مديرها، أو أنشئ مساحة جديدة أولاً.", "Select a company workspace you own or manage, or create a new workspace first.") : null;
  const yearsError = attempted && !experience ? L("أدخل عدد سنوات صحيحاً بين 0 و80.", "Enter a whole number of years from 0 to 80.") : null;

  function validate(): boolean {
    if (!form.displayName.trim() || form.displayName.trim().length < 2 || !experience || !orgValid || !categoriesValid || form.businessHours.length > 500) {
      toast.error(L("راجع الحقول المطلوبة. لا يمكن إضافة أكثر من 60 تخصصاً.", "Review required fields. You can select no more than 60 specializations.")); return false;
    }
    return true;
  }
  async function saveProfile() {
    setAttempted(true);
    if (!ready || save.isPending || !validate()) return;
    const businessType = validBusinessType(form.businessType, validBusinessType(profile?.businessType));
    const payload: ProfileInput = {
      displayName: form.displayName.trim(), legalName: form.legalName.trim() || undefined, businessType,
      orgId: businessType === "independent" ? undefined : form.orgId || undefined,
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
      <PageHeader title={profile ? t("nav.profile") : t("onb.providerTitle")} badge={<StatusBadge kind="verif" status={currentStatus} />} subtitle={L("عرّف المشترين بخبرتك وتخصصاتك ومناطق خدمتك، دون كشف هويتك قبل الترسية.", "Describe your experience, specializations and service areas without revealing your identity before award.")} actions={<Button asChild variant="outline"><Link href={`${providerBase()}/verification`}><ShieldCheck className="size-4" aria-hidden />{t("nav.verification")}</Link></Button>} />
      <PrivacyNote>{L("الاسم ورقم الترخيص تفاصيل خاصة للمراجعة، وليسا معاينة علنية. يرى المشتري الاسم المستعار والتحقق والخبرة والتقييمات فقط قبل الترسية.", "Your name and licence number are private review details, not a public preview. Buyers see an alias, verification, experience and reviews before award.")}</PrivacyNote>
      {currentStatus === "needs_information" && <Note tone="warn" title={t("st.verif.needs_information")}>{L("راجع البيانات، وأكمل المستندات المطلوبة من صفحة التوثيق، ثم يتحقق منها الفريق مرة أخرى. حفظ البيانات وحده لا يضمن إعادة اعتماد التوثيق.", "Check your details and complete the required documents on the verification page for staff to review again. Saving profile data alone does not guarantee renewed verification.")}</Note>}
      {currentStatus === "verified" && identityChanged && <Note tone="warn">{L("غيّرت الاسم المعروض أو الاسم القانوني أو رقم الترخيص. الحفظ يضع حالة التوثيق في «مطلوب معلومات» حتى يعيد الفريق المراجعة.", "You changed your display name, legal name or licence number. Saving moves verification to “needs information” until staff review it again.")}</Note>}
      {catalog.error && <ErrorState error={catalog.error} onRetry={catalog.retry} />}
      <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1fr)_22rem]">
        <form className="space-y-5" onSubmit={(event) => { event.preventDefault(); void saveProfile(); }}>
          <Section title={L("هوية النشاط ونوع المزود", "Business identity and provider type")}>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label={L("الاسم المعروض", "Display name")} htmlFor="provider-display-name" required error={displayNameError} hint={L("اسم خاص للمراجعة؛ لا يظهر للمشترين قبل الترسية.", "A private review name; hidden from buyers before award.")}><Input id="provider-display-name" value={form.displayName} maxLength={200} required onChange={(e) => update("displayName", e.target.value)} disabled={save.isPending} /></Field>
              <Field label={L("نوع المزود", "Provider type")} htmlFor="provider-business-type" required><SimpleSelect id="provider-business-type" value={form.businessType} onChange={(value) => { if (BUSINESS_TYPES.includes(value as BusinessType)) update("businessType", value as BusinessType); }} options={[{ value: "independent", label: L("مستقل", "Independent") }, { value: "company", label: L("شركة", "Company") }, { value: "supplier", label: L("مورّد", "Supplier") }]} ariaLabel={L("نوع المزود", "Provider type")} disabled={save.isPending} /></Field>
              <Field label={L("الاسم القانوني", "Legal name")} htmlFor="provider-legal-name" hint={L("اسم النشاط كما يظهر في الرخصة، عند توفرها.", "The business name on the licence, when available.")}><Input id="provider-legal-name" value={form.legalName} maxLength={300} onChange={(e) => update("legalName", e.target.value)} disabled={save.isPending} /></Field>
              <Field label={L("رقم الترخيص", "Licence number")} htmlFor="provider-license-no"><Input id="provider-license-no" value={form.licenseNo} maxLength={60} onChange={(e) => update("licenseNo", e.target.value)} disabled={save.isPending} /></Field>
              <Field label={L("جهة إصدار الترخيص", "Licence authority")} htmlFor="provider-license-authority"><Input id="provider-license-authority" value={form.licenseAuthority} maxLength={120} placeholder={L("مثال: DED أو DM أو ADGM — اكتب الجهة الصحيحة", "e.g. DED, DM or ADGM — enter the issuing authority")} onChange={(e) => update("licenseAuthority", e.target.value)} disabled={save.isPending} /></Field>
              <Field label={L("سنوات الخبرة", "Years of experience")} htmlFor="provider-experience" required error={yearsError}><Input id="provider-experience" type="text" inputMode="numeric" dir="ltr" className="num text-start" value={form.experienceYears} maxLength={2} onChange={(e) => update("experienceYears", e.target.value.replace(/[٠-٩]/g, (n) => String("٠١٢٣٤٥٦٧٨٩".indexOf(n))).replace(/[^0-9]/g, ""))} disabled={save.isPending} required /></Field>
              {form.businessType !== "independent" && <Field label={L("مساحة الشركة المرتبطة", "Linked company workspace")} htmlFor="provider-org" required className="sm:col-span-2" error={orgError} hint={L("يجب أن تكون مالكاً أو مديراً لمساحة مزود/مورّد، وليس شركة مشتري.", "You must own or manage a provider/supplier workspace, not a buyer company.")}><SimpleSelect id="provider-org" value={form.orgId} onChange={(value) => update("orgId", value)} options={orgOptions} placeholder={L("اختر مساحة الشركة", "Select company workspace")} ariaLabel={L("مساحة الشركة المرتبطة", "Linked company workspace")} disabled={save.isPending || !orgOptions.length} /></Field>}
            </div>
            {form.businessType !== "independent" && !eligibleOrgs.length && <Note tone="warn" className="mt-4">{L("لا توجد مساحة شركة أو مورد متاحة لك. أنشئ مساحة أولاً بصلاحية مالك، ثم عد لربط ملف المزود بها.", "You do not have an eligible company or supplier workspace. Create one as its owner first, then return to link your provider profile.")} <Button asChild variant="outline" size="sm" className="ms-2"><Link href="/company/new">{L("إنشاء مساحة شركة", "Create company workspace")}</Link></Button></Note>}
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
          <Section title={L("التخصصات والخدمات", "Specializations and services")} description={L("اختر حتى 60 تصنيفاً. يساعد ذلك المطابقة مع الطلبات المناسبة.", "Select up to 60 categories to help match suitable requests.")} actions={profile ? <Button asChild variant="outline" size="sm"><Link href={`${providerBase()}/specialties`}>{L("تفاصيل التخصصات (بيع/تأجير، كلمات مفتاحية)", "Specialty details (sale/rental, keywords)")}</Link></Button> : undefined}>
            <Field label={L("تصنيفات الخدمة", "Service categories")} htmlFor="provider-category-search" error={!categoriesValid ? L("اختر 60 تخصصاً كحد أقصى. احذف بعض الاختيارات قبل الحفظ.", "Select no more than 60 specializations. Remove some selections before saving.") : null}>
              <div className="flex flex-col gap-2 sm:flex-row">
                <Input id="provider-category-search" value={search} maxLength={120} onChange={(e) => { setSearch(e.target.value); setPickerOpen(true); }} placeholder={L("ابحث بالعربية أو الإنجليزية", "Search in Arabic or English")} disabled={save.isPending || catalog.isLoading} />
                <Popover open={pickerOpen} onOpenChange={setPickerOpen}><PopoverTrigger asChild><Button type="button" variant="outline" disabled={save.isPending || catalog.isLoading || form.categoryIds.length >= 60} title={form.categoryIds.length >= 60 ? L("الحد الأقصى 60 تخصصاً", "Maximum of 60 specializations") : undefined}><Plus className="size-4" aria-hidden />{L("إضافة تخصص", "Add specialization")}<ChevronDown className="size-4" aria-hidden /></Button></PopoverTrigger><PopoverContent align="start" role="dialog" aria-label={L("اختيار تخصصات متعددة", "Select multiple specializations")} className="w-[min(30rem,calc(100vw-2rem))] p-3">
                <p className="mb-2 text-xs text-muted-foreground"><Num>{form.categoryIds.length} / 60</Num> {L("تخصصات مختارة", "specializations selected")}</p>
                <Input aria-label={L("بحث التصنيفات", "Search categories")} value={search} maxLength={120} onChange={(e) => setSearch(e.target.value)} placeholder={L("ابحث في الخدمات والفئات الفرعية", "Search services and subcategories")} autoFocus />
                <div className="my-3 border-t border-border" />
                <div role="listbox" aria-multiselectable="true" aria-label={L("التخصصات المتاحة", "Available specializations")} className="max-h-72 overflow-y-auto">{catalog.isLoading ? <SkeletonRows rows={4} /> : catalog.error ? <ErrorState error={catalog.error} onRetry={catalog.retry} /> : !filteredCategories.length ? <p className="px-2 py-6 text-center text-sm text-muted-foreground">{L("لا توجد تصنيفات مطابقة", "No matching categories")}</p> : filteredCategories.map((category) => <button type="button" key={category.id} role="option" aria-selected={form.categoryIds.includes(category.id)} className="flex w-full items-start gap-2 rounded-md px-2 py-3 text-start hover:bg-accent focus-visible:bg-accent disabled:opacity-50" disabled={save.isPending || form.categoryIds.length >= 60} onClick={() => addCategory(category.id)}><Check className="mt-0.5 size-4 shrink-0 opacity-30" aria-hidden /><div><p className="text-sm font-medium">{bi(category)}</p><p className="mt-1 text-xs text-muted-foreground">{catalog.categoryBreadcrumb(category.id)}</p>{category.isRegulated && <Tag tone="amber" className="mt-1">{L("التعاقد خاضع للمراجعة التنظيمية", "Contracting subject to regulatory review")}</Tag>}</div></button>)}</div>
                </PopoverContent></Popover>
              </div>
              {form.categoryIds.length > 0 && <div className="mt-3 space-y-2">{form.categoryIds.map((id) => <div key={id} className="flex items-start gap-2 rounded-lg border border-border bg-muted/30 p-3"><Check className="mt-1 size-4 shrink-0 text-teal" aria-hidden /><div className="min-w-0 flex-1"><p className="text-sm font-medium">{catalog.categoryName(id)}</p><p className="mt-0.5 text-xs text-muted-foreground">{catalog.categoryBreadcrumb(id)}</p></div><button type="button" className="rounded-md p-1 hover:bg-muted focus-visible:bg-muted" aria-label={`${L("إزالة", "Remove")}: ${catalog.categoryName(id)}`} onClick={() => update("categoryIds", form.categoryIds.filter((category) => category !== id))} disabled={save.isPending}><X className="size-4" aria-hidden /></button></div>)}</div>}
              {unknownCategories.length > 0 && <Note tone="warn" className="mt-3">{L("توجد اختيارات محفوظة غير موجودة في الكتالوج النشط. يمكنك إبقاؤها أو إزالتها؛ لن نستبدلها تلقائياً.", "Some saved selections are not in the active catalog. You can keep or remove them; they are not replaced automatically.")}</Note>}
            </Field>
          </Section>
          <Section title={L("مناطق الخدمة", "Service areas")} description={L("حدد الإمارات التي تخدمها فعلاً. تُستخدم في المطابقة مع الطلبات في الموقع أو التنفيذ المختلط.", "Select emirates you actually serve. Matching uses these for on-site and hybrid work.")}>
            {catalog.isLoading ? <SkeletonRows rows={3} /> : catalog.error ? <ErrorState error={catalog.error} onRetry={catalog.retry} /> : <div className="grid gap-3 sm:grid-cols-2">{catalog.emirates.map((region) => { const id = `service-area-${region.code}`; const checked = form.emirateCodes.includes(region.code); return <label key={region.code} htmlFor={id} className={`flex cursor-pointer items-center gap-3 rounded-lg border p-3 ${checked ? "border-teal bg-teal/5" : "border-border bg-card"}`}><Checkbox id={id} checked={checked} disabled={save.isPending} onCheckedChange={(value) => update("emirateCodes", value === true ? [...form.emirateCodes, region.code] : form.emirateCodes.filter((code) => code !== region.code))} /><span className="text-sm font-medium">{bi(region)}</span><Num className="ms-auto text-xs text-muted-foreground">{region.code}</Num></label>; })}</div>}
            {unknownAreas.length > 0 && <Note tone="warn" className="mt-3"><p>{L("رموز مناطق خدمة محفوظة لا تظهر في قائمة الإمارات الحالية. راجعها وأزلها إذا كانت غير صحيحة.", "Saved service-area codes are not in the current emirate list. Check them and remove any incorrect codes.")}</p><div className="mt-2 flex flex-wrap gap-2">{unknownAreas.map((code) => <Tag key={code} tone="amber">{code}<button type="button" className="ms-1 rounded p-0.5 focus-visible:bg-muted" onClick={() => update("emirateCodes", form.emirateCodes.filter((area) => area !== code))} aria-label={`${L("إزالة منطقة", "Remove area")}: ${code}`} disabled={save.isPending}><X className="size-3" aria-hidden /></button></Tag>)}</div></Note>}
          </Section>
          <Note tone="warn">{L("تغيير الاسم المعروض أو الاسم القانوني أو رقم الترخيص بعد التوثيق يلزم إعادة المراجعة. حفظ الملف قد يضع حالة التوثيق في «مطلوب معلومات».", "Changing your display name, legal name or licence number after verification requires re-review. Saving may move verification to “needs information”.")}</Note>
          <div className="surface sticky bottom-20 flex flex-wrap items-center gap-3 p-4 lg:bottom-4"><p className="me-auto max-w-md text-xs text-muted-foreground">{L("حفظ الملف لا يفعّل التوثيق تلقائياً؛ ارفع المستندات للمراجعة.", "Saving a profile does not enable verification automatically; upload documents for review.")}</p><Button type="submit" disabled={!ready || save.isPending || !categoriesValid || !orgValid}>{save.isPending ? <Spinner /> : <Save className="size-4" aria-hidden />}{t("a.save")}</Button></div>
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
          <Note tone="privacy">{L("لن يظهر اسم النشاط أو رقم الترخيص أو بيانات التواصل في هذه المعاينة. تكشف الهوية للطرفين فقط بعد الترسية.", "Your business name, licence number and contact details are not shown in this preview. Identity is revealed to the two deal parties only after award.")}</Note>
          <Button asChild variant="outline" className="w-full"><Link href={`${providerBase()}/verification`}><ShieldCheck className="size-4" aria-hidden />{L("انتقل إلى مستندات التوثيق", "Go to verification documents")}</Link></Button>
        </aside>
      </div>
      <Note tone="legal">{t("flags.free")} {L("لا تحتفظ labbio بالأموال ولا تصدر فاتورة ضريبية. التوثيق ومراجعة المستندات يدويان.", "labbio holds no funds and issues no tax invoice. Verification and document review are manual.")}</Note>
    </div>
  );
}
