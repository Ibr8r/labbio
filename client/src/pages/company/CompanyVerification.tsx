import { useI18n } from "@/i18n";
import { trpc } from "@/lib/trpc";
import { ErrorState, Note, PageSkeleton, StatusBadge } from "@/components/app/ui";
import { InheritedVerification, VerificationPanel } from "@/components/app/VerificationPanel";
import { CompanyHeader, OrgPublishingNote, orgCan, useOrg } from "./_shared";

/**
 * Verification for a company (buyer or provider company) and for a supplier: one page, one document
 * list. A document uploaded here also counts for the owner's provider account when that account is
 * linked to this company, so there is nothing to upload twice.
 */
export default function CompanyVerification() {
  const { L } = useI18n();
  const { orgId, role, me } = useOrg();
  const utils = trpc.useUtils();
  const query = trpc.org.get.useQuery({ orgId }, { enabled: Boolean(orgId) });
  const docs = trpc.org.documents.useQuery({ orgId }, { enabled: Boolean(orgId) });
  if (me.isLoading || query.isLoading) return <PageSkeleton />;
  if (query.error) return <ErrorState error={query.error} onRetry={() => void query.refetch()} />;
  if (!query.data) return null;
  const org = query.data;
  // the competition profile of this business: a merchant's own, or the provider company's service profile
  const provider = (me.data?.merchantProfiles ?? []).find((p) => p.orgId === orgId) ?? (me.data?.provider?.orgId === orgId ? me.data.provider : undefined);
  const linked = Boolean(provider);
  return (
    <>
      <CompanyHeader
        tabs
        title={L("التوثيق", "Verification")}
        subtitle={org.verificationSource
          ? L("هذا الحساب مفتوح من شركتك وبنفس رخصتها، فيُوثَّق معها مرة واحدة.", "This account was opened from your company, on its licence, so it is verified with it, once.")
          : L("مكان واحد لمستندات المنشأة: ارفع الرخصة وهوية المسؤول مرة واحدة، ويراجعها فريق لبيبد.", "One place for your company documents: upload the licence and the responsible person's ID once, and LabiBid staff review them.")}
      />
      {!org.verificationSource && linked && provider && provider.verificationStatus !== org.verificationStatus && (
        <Note tone="info" className="mb-5">
          {L("أهلية تقديم العروض لحسابك:", "Your eligibility to quote:")} <StatusBadge kind="verif" status={provider.verificationStatus} />{" "}
          {L("المستندات المرفوعة هنا تُحتسب لحسابك أيضاً.", "Documents uploaded here count for your account as well.")}
        </Note>
      )}
      <OrgPublishingNote org={org} className="mb-5" />
      {org.verificationSource ? <InheritedVerification source={org.verificationSource} /> : <VerificationPanel
        status={org.verificationStatus}
        note={org.verificationNote}
        docs={docs.data}
        loading={docs.isLoading}
        canUpload={orgCan(role, "manage")}
        orgId={orgId}
        expiresAt={org.licenseExpiresAt}
        onUploaded={() => void Promise.all([utils.org.documents.invalidate({ orgId }), utils.org.get.invalidate({ orgId }), utils.me.bootstrap.invalidate(), utils.me.setupChecklist.invalidate(), utils.provider.docs.invalidate()])}
      />}
    </>
  );
}
