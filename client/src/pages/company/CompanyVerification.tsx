import { useI18n } from "@/i18n";
import { trpc } from "@/lib/trpc";
import { ErrorState, Note, PageSkeleton, StatusBadge } from "@/components/app/ui";
import { CompanyDocs } from "./CompanyFiles";
import { CompanyHeader, OrgPublishingNote, orgCan, useOrg } from "./_shared";

/**
 * Verification for a company (buyer or provider company) and for a supplier: one page, one document
 * list. A document uploaded here also counts for the owner's provider account when that account is
 * linked to this company, so there is nothing to upload twice.
 */
export default function CompanyVerification() {
  const { L } = useI18n();
  const { orgId, role, me } = useOrg();
  const query = trpc.org.get.useQuery({ orgId }, { enabled: Boolean(orgId) });
  if (me.isLoading || query.isLoading) return <PageSkeleton />;
  if (query.error) return <ErrorState error={query.error} onRetry={() => void query.refetch()} />;
  if (!query.data) return null;
  const org = query.data;
  const provider = me.data?.provider;
  const linked = provider && provider.orgId === orgId;
  return (
    <>
      <CompanyHeader
        tabs
        title={L("التوثيق", "Verification")}
        subtitle={L("مكان واحد لمستندات المنشأة: ارفع الرخصة وهوية المسؤول مرة واحدة، ويراجعها فريق labbio.", "One place for your company documents: upload the licence and the responsible person's ID once, and labbio staff review them.")}
      />
      {linked && provider.verificationStatus !== org.verificationStatus && (
        <Note tone="info" className="mb-5">
          {L("أهلية تقديم العروض لحسابك:", "Your eligibility to quote:")} <StatusBadge kind="verif" status={provider.verificationStatus} />{" "}
          {L("المستندات المرفوعة هنا تُحتسب لحسابك أيضاً.", "Documents uploaded here count for your account as well.")}
        </Note>
      )}
      <OrgPublishingNote org={org} className="mb-5" />
      <CompanyDocs orgId={orgId} canManage={orgCan(role, "manage")} verificationStatus={org.verificationStatus} verificationNote={org.verificationNote} />
      <p className="mt-4 text-xs text-muted-foreground">{L("التوثيق لا يُشترى ولا يُمنح تلقائياً.", "Verification cannot be bought or granted automatically.")}</p>
    </>
  );
}
