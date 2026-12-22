import { Link } from "wouter";
import { useActingProvider } from "@/components/app/HeaderMenus";
import { SettingsTabs } from "@/components/app/SettingsTabs";
import { InheritedVerification, VerificationPanel } from "@/components/app/VerificationPanel";
import { useI18n } from "@/i18n";
import { useMe, providerBase } from "@/lib/me";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import { EmptyState, ErrorState, PageHeader, PageSkeleton, StatusBadge } from "@/components/app/ui";

/** Provider verification: the same panel as a company or merchant, with the provider's own documents and those of its linked company. */
export default function Verification() {
  const { t, L } = useI18n();
  const me = useMe();
  const utils = trpc.useUtils();
  const provider = useActingProvider();
  const profile = trpc.provider.profile.useQuery(undefined, { enabled: Boolean(provider) });
  const docs = trpc.provider.docs.useQuery(undefined, { enabled: Boolean(provider) });
  // a provider company opened from the person's company is verified through that company
  const linkedOrgId = profile.data?.orgId ?? null;
  const linkedOrg = trpc.org.get.useQuery({ orgId: linkedOrgId ?? "" }, { enabled: Boolean(linkedOrgId) });
  const source = linkedOrg.data?.verificationSource ?? null;

  if (me.isLoading) return <PageSkeleton />;
  if (!provider) return <><PageHeader title={t("nav.verification")} /><EmptyState title={t("onb.providerTitle")} action={<Button asChild><Link href={`${providerBase()}/profile`}>{t("nav.profile")}</Link></Button>} /></>;
  const status = profile.data?.verificationStatus ?? provider.verificationStatus;

  return (
    <div className="space-y-6">
      <SettingsTabs className="!mb-0" />
      <PageHeader
        title={t("nav.verification")}
        badge={<StatusBadge kind="verif" status={status} />}
        subtitle={L("ارفع مستندات نشاطك مرة واحدة، ويراجعها فريق labbio. تقديم العروض متاح بعد الاعتماد.", "Upload your business documents once and labbio staff review them. Quoting opens after approval.")}
        actions={<Button asChild variant="outline"><Link href={`${providerBase()}/profile`}>{L("تعديل ملف النشاط", "Edit business profile")}</Link></Button>}
      />
      {profile.error && <ErrorState error={profile.error} onRetry={() => void profile.refetch()} />}
      {source ? <InheritedVerification source={source} /> : <VerificationPanel
        status={status}
        note={profile.data?.verificationNote}
        expiresAt={profile.data?.verificationExpiresAt}
        docs={docs.data}
        loading={docs.isLoading}
        canUpload
        onUploaded={() => void Promise.all([utils.provider.docs.invalidate(), utils.provider.profile.invalidate(), utils.provider.dashboard.invalidate(), utils.me.bootstrap.invalidate(), utils.me.setupChecklist.invalidate()])}
      />}
    </div>
  );
}
