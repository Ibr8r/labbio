import { CheckCircle2, ClipboardCheck, FileCheck2, Gavel, PlayCircle } from "lucide-react";
import { useI18n } from "@/i18n";
import { Stepper, Tag } from "@/components/app/ui";
import type { RequestFull } from "./_shared";
import { Link } from "wouter";
import { StageFlags, useStageLabels, type StageInfo } from "../shared/ProjectStage";

type JourneyProject = { id: string; projectNo: string; stage: StageInfo | null };
type Props = { request: Pick<RequestFull, "status">; offersCount?: number; projects?: JourneyProject[]; base?: string; decision?: boolean };

const STEPS = [
  { key: "prepare", ar: "إعداد الطلب", en: "Prepare request" },
  { key: "publish", ar: "استقبال العروض", en: "Receive offers" },
  { key: "compare", ar: "المقارنة والاختيار", en: "Compare & choose" },
  { key: "execute", ar: "العقد والتنفيذ", en: "Contract & delivery" },
  { key: "complete", ar: "الإكمال", en: "Complete" },
];

function currentStep(status: string) {
  if (["completed"].includes(status)) return 4;
  if (["awarded", "partially_awarded", "in_progress", "disputed"].includes(status)) return 3;
  if (["closed", "no_award", "expired"].includes(status)) return 2;
  if (["published"].includes(status)) return 1;
  return 0;
}

function iconFor(step: number) {
  if (step === 0) return <ClipboardCheck className="size-4" aria-hidden />;
  if (step === 1) return <Gavel className="size-4" aria-hidden />;
  if (step === 2) return <FileCheck2 className="size-4" aria-hidden />;
  if (step === 3) return <PlayCircle className="size-4" aria-hidden />;
  return <CheckCircle2 className="size-4" aria-hidden />;
}

export function RequestJourney({ request, offersCount, projects = [], base = "/app", decision = false }: Props) {
  const { L } = useI18n();
  const stageLabel = useStageLabels();
  // closed with nothing to compare: the request is still waiting for offers, not at "compare"
  // E2E-F1: an award cancelled before signing is back at "compare and choose", awaiting the buyer's decision
  const noOffers = request.status === "closed" && offersCount === 0 && !decision;
  const current = decision ? 2 : noOffers ? 1 : currentStep(request.status);
  const isCancelled = request.status === "cancelled";
  const isWaitingApproval = request.status === "pending_approval";
  return (
    <section className="surface space-y-4 p-4 sm:p-5" aria-label={L("مراحل الطلب", "Request journey")}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold">{L("أين وصل طلبك؟", "Where is your request now?")}</h2>
          <p className="mt-1 text-xs text-muted-foreground">
            {L("تابع انتقال الطلب من المسودة إلى المقارنة ثم التنفيذ دون فقدان السياق.", "Follow the request from draft to comparison and delivery without losing context.")}
          </p>
        </div>
        <Tag tone={isCancelled || isWaitingApproval || noOffers || decision ? "amber" : "teal"}>
          {isCancelled ? L("ملغى", "Cancelled") : decision ? L("بانتظار قرار المشتري", "Awaiting the buyer's decision") : noOffers ? L("انتهت المهلة دون عروض", "No offers by the deadline") : isWaitingApproval ? L("بانتظار الموافقة", "Awaiting approval") : L(STEPS[current].ar, STEPS[current].en)}
        </Tag>
      </div>
      <Stepper steps={STEPS.map((step, index) => ({ key: step.key, label: <span className="inline-flex items-center gap-1.5">{iconFor(index)}{L(step.ar, step.en)}</span> }))} current={current} />
      {isWaitingApproval && <p className="text-xs text-amber-700 dark:text-amber-300">{L("لن يظهر الطلب للمزودين حتى تكتمل الموافقات المطلوبة من الشركة.", "The request will not appear to providers until the required organization approvals are complete.")}</p>}
      {/* after the award the request lives on as a project: show where it stands and take the buyer there */}
      {projects.map((p) => <div key={p.id} className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-muted/30 px-3 py-2 text-sm" data-testid="journey-project">
        <span className="text-muted-foreground">{L("المشروع", "Project")}</span>
        <span className="font-semibold text-teal" dir="ltr">{p.projectNo}</span>
        {p.stage && <><span className="text-muted-foreground">·</span><Tag tone="teal">{stageLabel(p.stage.stage)}</Tag><StageFlags info={p.stage} side="buyer" /></>}
        <Link href={`${base}/projects/${p.id}`} className="ms-auto text-sm font-medium text-teal underline-offset-4 hover:underline" data-testid="journey-open-project">{L("افتح المشروع", "Open the project")}</Link>
      </div>)}
      {isCancelled && <p className="text-xs text-amber-700 dark:text-amber-300">{L("هذا الطلب متوقف ولا يستقبل عروضاً جديدة.", "This request is stopped and does not accept new offers.")}</p>}
    </section>
  );
}
