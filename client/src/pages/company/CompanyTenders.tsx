import { Link } from "wouter";
import { Landmark, Plus } from "lucide-react";
import { STAGE_LABELS, PARTICIPATION_INFO } from "@shared/tender";
import { useI18n } from "@/i18n";
import { trpc } from "@/lib/trpc";
import { fmtDateTime } from "@/lib/format";
import { newRequestHref } from "@/lib/requestLinks";
import { Button } from "@/components/ui/button";
import { EmptyState, ErrorState, Money, Note, Num, PageSkeleton, Tag } from "@/components/app/ui";
import { CompanyHeader, orgCan, useOrg } from "./_shared";

/** A company's tenders: stage, deadlines, offers and applications waiting for a decision. */
export default function CompanyTenders() {
  const { L, locale } = useI18n();
  const { orgId, membership, role } = useOrg();
  const isBuyerCo = membership?.type === "buyer_company";
  const q = trpc.tender.mine.useQuery({ orgId }, { enabled: Boolean(orgId) && isBuyerCo });
  const canCreate = orgCan(role, "publish");
  const header = <CompanyHeader title={L("المناقصات", "Tenders")} subtitle={L("للمشاريع الكبيرة: تأهيل مسبق، ملاحق رسمية، لجنة تقييم، ظرف فني ومالي، وضمان عطاء.", "For large projects: prequalification, official addenda, an evaluation committee, technical and financial envelopes, and a bid bond.")} actions={isBuyerCo && canCreate && <Button asChild data-testid="tender-new"><Link href={`${newRequestHref({ org: orgId })}&tender=1`}><Plus className="size-4" aria-hidden />{L("مناقصة جديدة", "New tender")}</Link></Button>} />;
  if (!orgId) return <>{header}<EmptyState title={L("اختر شركة", "Choose a company")} /></>;
  if (!isBuyerCo) return <>{header}<Note tone="info" title={L("المناقصات لشركات المشترين", "Tenders are for buying companies")}>{L("تطرح الشركات المشترية مناقصاتها هنا. مزوّدو الخدمات يجدون المناقصات في «الفرص».", "Buying companies run their tenders here. Service providers find tenders under «Opportunities».")}</Note></>;
  if (q.isLoading) return <>{header}<PageSkeleton /></>;
  if (q.error) return <>{header}<ErrorState error={q.error} onRetry={() => void q.refetch()} /></>;
  const rows = q.data ?? [];
  return (
    <>
      {header}
      {!rows.length ? <EmptyState icon={<Landmark className="size-8" aria-hidden />} title={L("لا مناقصات بعد", "No tenders yet")} hint={L("ابدأ بوصف المشروع، ثم اختر طريقة المشاركة وشروط الأهلية وأدوات التقييم.", "Start by describing the project, then choose the participation method, eligibility and evaluation tools.")} /> : (
        <ul className="grid gap-3" data-testid="tenders-list">
          {rows.map((r) => (
            <li key={r.requestId}>
              <Link href={`/company/requests/${r.requestId}?tab=tender`} className="surface block p-4 transition hover:border-teal/50">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="font-semibold">{r.title}</p>
                  <Tag tone={r.stage === "cancelled" ? "red" : r.stage === "concluded" ? "green" : "teal"}>{L(STAGE_LABELS[r.stage].ar, STAGE_LABELS[r.stage].en)}</Tag>
                </div>
                <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
                  <span className="num">{r.requestNo}</span>
                  <span>{L(PARTICIPATION_INFO[r.participation].ar, PARTICIPATION_INFO[r.participation].en)}</span>
                  {r.prequalDeadline && <span>{L("التأهيل حتى ", "Prequal until ")}<span className="num">{fmtDateTime(r.prequalDeadline, locale)}</span></span>}
                  <span>{L("العروض حتى ", "Offers until ")}<span className="num">{fmtDateTime(r.quotesDeadline, locale)}</span></span>
                  {r.budget && <span>{L("الميزانية ", "Budget ")}<Money value={r.budget} currency={r.currency} /></span>}
                  <span><Num>{r.offers}</Num> {L("عرض", "offer(s)")}</span>
                  {r.pendingApplications > 0 && <Tag tone="amber"><Num>{r.pendingApplications}</Num> {L("طلب تأهيل بانتظارك", "application(s) waiting")}</Tag>}
                  {r.retenderOfRequestId && <Tag>{L("إعادة طرح", "Re-tender")}</Tag>}
                </div>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
