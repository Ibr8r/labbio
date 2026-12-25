import { Link } from "wouter";
import { Plus } from "lucide-react";
import { useI18n } from "@/i18n";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import { ErrorState, Note, Section } from "@/components/app/ui";
import { RequestsBoard } from "@/pages/buyer/RequestsBoard";
import { TemplatesSection } from "./RequestTemplates";
import { CompanyHeader, orgCan, useOrg } from "./_shared";

export default function CompanyRequests() {
  const { L, t } = useI18n();
  const { orgId, role } = useOrg();
  const members = trpc.org.members.useQuery({ orgId }, { enabled: Boolean(orgId) });
  const requester = (id: number) => members.data?.find((m) => m.userId === id)?.name || L("عضو الشركة", "Organization member");
  const canCreate = orgCan(role, "create");
  return <>
    <CompanyHeader title={t("nav.requests")} subtitle={L("جميع طلبات شركتك، بما فيها الطلبات التي ينشئها أعضاء الفريق.", "All requests for your organization, including requests created by team members.")} actions={<Button disabled={!canCreate} title={!canCreate ? L("إنشاء طلبات الشركة يتطلب صلاحية إنشاء الطلب", "Creating organization requests requires request-creation permission") : undefined} asChild={canCreate}>{canCreate ? <Link href={`/request?kind=procurement&org=${encodeURIComponent(orgId)}`}><Plus className="size-4" aria-hidden />{L("طلب شراء جديد للشركة", "New company purchase request")}</Link> : <span><Plus className="size-4" aria-hidden />{L("طلب باسم الشركة", "Post request for the company")}</span>}</Button>} />
    <Note className="mb-5">{L("يفتح الزر الطلب الذكي باسم الشركة المختارة، ويمكنك تغييرها في خطوة المراجعة. للبنود المتعددة والمزاد العكسي اختر «الطلب الاحترافي» من المراجعة. دور الموظف ومدير المشاريع يسمح بحفظ المسودات فقط؛ النشر للمالك أو المدير أو مسؤول المشتريات.", "The button opens the smart request in the selected company's name; you can change the company at review. For multiple items or reverse auctions, choose the professional request at review. Employees and project managers can save drafts only; the owner, a manager or procurement publishes.")}</Note>
    <TemplatesSection orgId={orgId} canCreate={canCreate} />
    <Section>
      <RequestsBoard orgId={orgId} base="/company" allowTable canRepeat={canCreate} requester={requester} exportName="company-requests" />
      {members.error ? <ErrorState error={members.error} onRetry={() => void members.refetch()} className="mt-4" /> : null}
    </Section>
  </>;
}
