import { CheckCircle2, ClipboardCheck, FileCheck2, Gavel, PlayCircle } from "lucide-react";
import { useI18n } from "@/i18n";
import { Stepper, Tag } from "@/components/app/ui";
import type { RequestFull } from "./_shared";

type Props = { request: Pick<RequestFull, "status">; offersCount?: number };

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

export function RequestJourney({ request, offersCount }: Props) {
  const { L } = useI18n();
  // closed with nothing to compare: the request is still waiting for offers, not at "compare"
  const noOffers = request.status === "closed" && offersCount === 0;
  const current = noOffers ? 1 : currentStep(request.status);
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
        <Tag tone={isCancelled || isWaitingApproval || noOffers ? "amber" : "teal"}>
          {isCancelled ? L("ملغى", "Cancelled") : noOffers ? L("انتهت المهلة دون عروض", "No offers by the deadline") : isWaitingApproval ? L("بانتظار الموافقة", "Awaiting approval") : L(STEPS[current].ar, STEPS[current].en)}
        </Tag>
      </div>
      <Stepper steps={STEPS.map((step, index) => ({ key: step.key, label: <span className="inline-flex items-center gap-1.5">{iconFor(index)}{L(step.ar, step.en)}</span> }))} current={current} />
      {isWaitingApproval && <p className="text-xs text-amber-700 dark:text-amber-300">{L("لن يظهر الطلب للمزودين حتى تكتمل الموافقات المطلوبة من المنظمة.", "The request will not appear to providers until the required organization approvals are complete.")}</p>}
      {isCancelled && <p className="text-xs text-amber-700 dark:text-amber-300">{L("هذا الطلب متوقف ولا يستقبل عروضاً جديدة.", "This request is stopped and does not accept new offers.")}</p>}
    </section>
  );
}
