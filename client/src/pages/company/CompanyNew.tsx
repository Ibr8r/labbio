import { useState } from "react";
import { useMe } from "@/lib/me";
import { Link, Redirect, useLocation, useSearchParams } from "wouter";
import { toast } from "sonner";
import { Building2 } from "lucide-react";
import { CancelCreate } from "@/components/app/CancelCreate";
import { useI18n } from "@/i18n";
import { trpc } from "@/lib/trpc";
import { errMsg } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { Note, PageHeader, Section, Spinner, StatusBadge, revealFirstError } from "@/components/app/ui";
import { CreateSteps } from "@/components/app/CreateSteps";
import { VerificationPanel } from "@/components/app/VerificationPanel";
import { OrgProfileForm, emptyOrgForm, orgHref, orgPayload, validateOrgForm, type OrgFormValues } from "./_shared";

export default function CompanyNew() {
  const { L, t } = useI18n();
  const [, nav] = useLocation();
  const utils = trpc.useUtils();
  const me = useMe();
  const regions = trpc.catalog.regions.useQuery(undefined, { staleTime: 5 * 60_000 });
  const [search] = useSearchParams();
  // the account type is fixed by where the person came from: a business buyer (the default) or the company behind a
  // service provider; a merchant has its own sign-up (catalog, warehouse, competition profile)
  const kind: "buyer_company" | "provider_company" = search.get("type") === "provider_company" ? "provider_company" : "buyer_company";
  const isProvider = kind === "provider_company";
  const [initial] = useState<OrgFormValues>(() => ({ ...emptyOrgForm(), type: kind }));
  const [value, setValue] = useState(initial);
  const dirty = JSON.stringify(value) !== JSON.stringify(initial);
  const [errors, setErrors] = useState<Record<string, string>>({});
  // set once the company is created: the form moves on to the documents step
  const [createdId, setCreatedId] = useState<string | null>(null);
  const create = trpc.org.create.useMutation({ onError: (e) => toast.error(errMsg(e, t)) });
  // company first: a provider company or merchant is opened from the person's company, on the provider / merchant forms
  if (search.get("type") === "supplier") return <Redirect to="/supplier/register" />;
  if (search.get("type") === "provider_company") return <Redirect to="/provider/profile" />;
  const next = search.get("next");
  const safeNext = next && /^\/(provider|supplier)\/[a-z/]*$/.test(next) ? next : null;
  const allowance = me.data?.allowance;
  const atLimit = Boolean(allowance && allowance.used.buyerCompanies >= allowance.limits.buyerCompanies);
  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (create.isPending) return;
    const nextErrors = validateOrgForm(value, L, { isCreate: true });
    setErrors(nextErrors);
    if (Object.keys(nextErrors).length) { toast.error(L("تحقق من الحقول المطلوبة", "Check the required fields")); revealFirstError(); return; }
    try {
      const org = await create.mutateAsync({
        ...orgPayload(value),
        type: kind, countryCode: "AE",
      });
      await utils.me.bootstrap.invalidate();
      await utils.org.get.invalidate({ orgId: org.id });
      if (isProvider) {
        // back to the provider profile, with this company chosen, to finish the provider account
        toast.success(L("تم إنشاء الشركة. أكمل ملف مزوّد الخدمة المرتبط بها.", "Company created. Finish the provider profile linked to it."));
        nav(`/provider/profile?org=${org.id}`);
        return;
      }
      // step 2 on the same page: the documents, so the company goes to review as it is opened
      toast.success(L("حُفظت بيانات الشركة. ارفع الوثائق الثبوتية لإرسالها للمراجعة.", "Company details saved. Upload the documents to send it for review."));
      setCreatedId(org.id);
      window.scrollTo({ top: 0 });
    } catch { /* mutation onError reports the server error */ }
  }
  const steps = [L("بيانات الشركة", "Company details"), L("الوثائق الثبوتية", "Documents"), L("المراجعة", "Review")];
  if (createdId) return <div className="mx-auto max-w-4xl">
    <PageHeader title={L("الوثائق الثبوتية", "Company documents")} subtitle={L("ارفع الرخصة التجارية وهوية المالك أو المفوّض مرة واحدة. يُرسل حساب الشركة إلى فريق labbio للمراجعة، وحسابات مزوّد الخدمة والتاجر التي تفتحها منها تأخذ نفس التوثيق.", "Upload the trade licence and the owner's or representative's ID once. The company goes to labbio staff for review, and the provider and merchant accounts you open from it take the same verification.")} />
    <CreateSteps steps={steps} current={1} />
    <DocumentsStep orgId={createdId} onDone={() => {
      toast.success(L("أُرسل حساب الشركة للمراجعة. سنُعلمك بالنتيجة.", "The company was sent for review. We will tell you the result."));
      nav(safeNext ?? orgHref("/company/verification", createdId));
    }} />
  </div>;
  return <div className="mx-auto max-w-4xl">
    
    <PageHeader
      title={isProvider ? L("شركة مزوّد الخدمة", "Service provider company") : L("حساب مشترٍ تجاري (شركة)", "Business buyer account (company)")}
      subtitle={isProvider
        ? L("أنشئ الشركة التي تقدّم الخدمات باسمها، ثم يُربط بها ملف مزوّد الخدمة. هويتها مخفية عن المشترين حتى الترسية.", "Create the company you provide services under; your provider profile is then linked to it. Its identity stays hidden from buyers until award.")
        : L("مشتريات شركتك في مكان واحد: الفريق والموافقات والفروع. يمكنك إضافة شركات أخرى لاحقاً.", "Your company's procurement in one place: team, approvals and branches. You can add more companies later.")}
      back={<CancelCreate dirty={dirty} variant="ghost" />} />
    {!atLimit && <CreateSteps steps={steps} current={0} />}
    {atLimit && allowance ? <Note tone="warn" title={L("وصلت للحد المسموح من الشركات", "You have reached the company limit")} data-testid="company-limit">{L(`لديك ${allowance.used.buyerCompanies} من ${allowance.limits.buyerCompanies} شركات، وهو الحد المسموح لكل عميل. لإضافة شركة أخرى تواصل مع الدعم.`, `You have ${allowance.used.buyerCompanies} of ${allowance.limits.buyerCompanies} companies, the limit per customer. To add another company, contact support.`)}</Note> :
    <form noValidate onSubmit={submit} className="space-y-5">
      <Section title={L("بيانات الشركة", "Organization details")} description={L("يمكنك استكمال البيانات الاختيارية لاحقاً من الإعدادات.", "You can complete the optional details later in Settings.")}>
        <OrgProfileForm value={value} onChange={(v) => { setValue(v); setErrors({}); }} errors={errors} regions={regions.data?.filter((r) => r.kind === "emirate").map((r) => ({ value: r.code, label: L(r.nameAr, r.nameEn) })) ?? []} regionsLoading={regions.isLoading} regionError={regions.error} retryRegions={() => void regions.refetch()} disabled={create.isPending} showType={false} mode="create" />
      </Section>
      <Note tone="info" title={L("التحقق من الشركة يدوي", "Company verification is manual")}>
        <div className="flex flex-wrap items-center gap-2"><StatusBadge kind="verif" status="not_submitted" />{L("تتم مراجعة التحقق من قبل فريق labbio. إنشاء المساحة لا يعني توثيق الشركة أو منح المزود صلاحية تقديم العروض.", "labbio staff review verification manually. Creating a workspace does not verify the company or authorize a provider to quote.")}</div>
        {isProvider ? <p className="mt-2">{L("بعد الإنشاء تعود إلى ملف مزوّد الخدمة لاختيار تخصصاتك ومناطق خدمتك.", "After creation you return to the provider profile to choose your specialties and service areas.")} <Link href="/provider/profile" className="font-semibold underline">{t("nav.profile")}</Link></p> : null}
      </Note>
      <Note>{t("m.noTaxInvoice")} {t("flags.free")}</Note>
      <div className="flex flex-wrap justify-end gap-2">
        <CancelCreate dirty={dirty} />
        <Button type="submit" disabled={create.isPending}>{create.isPending ? <Spinner /> : <Building2 className="size-4" aria-hidden />}{isProvider ? L("إنشاء الشركة والمتابعة", "Create company and continue") : L("متابعة: الوثائق الثبوتية", "Continue: documents")}</Button>
      </div>
    </form>}
  </div>;
}

/** Step 2 of opening a company: its documents. The company goes to review with them; both required ones finish the step. */
function DocumentsStep({ orgId, onDone }: { orgId: string; onDone: () => void }) {
  const { L } = useI18n();
  const utils = trpc.useUtils();
  const org = trpc.org.get.useQuery({ orgId });
  const docs = trpc.org.documents.useQuery({ orgId });
  const live = (docs.data ?? []).filter((d) => !["rejected", "expired", "quarantined"].includes(d.status));
  const ready = live.some((d) => d.type === "trade_license") && live.some((d) => d.type === "identity");
  return <div className="space-y-5">
    <VerificationPanel
      status={org.data?.verificationStatus ?? "not_submitted"}
      note={org.data?.verificationNote}
      docs={docs.data}
      loading={docs.isLoading}
      canUpload
      orgId={orgId}
      expiresAt={org.data?.licenseExpiresAt}
      onUploaded={() => void Promise.all([utils.org.documents.invalidate({ orgId }), utils.org.get.invalidate({ orgId }), utils.me.bootstrap.invalidate(), utils.me.setupChecklist.invalidate()])}
    />
    {!ready && <Note tone="info" data-testid="documents-needed">{L("ارفع الرخصة التجارية وهوية المالك أو المفوّض لإنهاء فتح الحساب وإرساله للمراجعة.", "Upload the trade licence and the owner's or representative's ID to finish and send the company for review.")}</Note>}
    <div className="flex justify-end">
      <Button disabled={!ready} onClick={onDone} data-testid="send-for-review">{L("إرسال للمراجعة", "Send for review")}</Button>
    </div>
  </div>;
}
