import type { ReactNode } from "react";
import { Link } from "wouter";
import { ArrowRight, CheckCircle2, Clock3, Hourglass, Pencil, Scale, Star } from "lucide-react";
import { useI18n } from "@/i18n";
import { Button } from "@/components/ui/button";
import { Countdown, Money, Num } from "@/components/app/ui";
import { useStageLabels, type StageInfo } from "../shared/ProjectStage";
import { useProjectPending } from "../shared/TransactionHub";
import { RepeatRequestButton } from "./RepeatRequest";
import type { RequestFull } from "./_shared";

type Offer = { id: string; total?: number; currency?: string; excluded?: unknown; flags?: { cheapest?: boolean } };
type Props = {
  request: Pick<RequestFull, "id" | "status" | "tender" | "auction">;
  base: string;
  offers?: Offer[];
  sealed?: boolean;
  deadline?: Date | string | null;
  serverOffsetMs?: number;
  projects: Array<{ id: string; projectNo: string; stage: StageInfo | null }>;
  canEdit: boolean;
  canPublish: boolean;
  editable: boolean;
  canInviteBack: boolean;
  canAwardRest: boolean;
  openQuestions: number;
  onTab: (tab: string) => void;
  /** E2E-F1: an award was cancelled before signing and the buyer decides what happens next */
  decision?: { partial: boolean } | null;
};

/** One clear action for the request as it stands now: the first thing the buyer reads on the page. */
export function RequestNextStep({ request: r, base, offers, sealed, deadline, serverOffsetMs, projects, canEdit, canPublish, editable, canInviteBack, canAwardRest, openQuestions, onTab, decision }: Props) {
  const { L } = useI18n();
  const stageLabel = useStageLabels();
  // the server's own list says whether a review is still open; nothing is offered once it is written
  const canReview = useProjectPending(projects[0]?.id ?? "").some((i) => i.kind === "leave_review");
  const count = offers?.length ?? 0;
  const active = (offers ?? []).filter((o) => !o.excluded && typeof o.total === "number");
  const cheapest = active.find((o) => o.flags?.cheapest) ?? active.slice().sort((a, b) => a.total! - b.total!)[0];
  const editHref = `${base}/requests/${r.id}/edit`;
  let tone: "teal" | "amber" | "neutral" = "teal";
  let icon: ReactNode = <ArrowRight className="size-5" aria-hidden />;
  let title: ReactNode = null;
  let hint: ReactNode = null;
  let action: ReactNode = null;

  if (decision && !decision.partial) {
    tone = "amber"; icon = <Scale className="size-5" aria-hidden />;
    title = L("أُلغيت الترسية: القرار لك", "The award was cancelled: your decision");
    hint = L("اختر عرضاً آخر، أو اطلب تجديد العروض المنتهية، أو أعد فتح المنافسة بموعد جديد، أو ألغِ الطلب.", "Choose another offer, ask for lapsed offers to be renewed, re-open the competition with a new deadline, or cancel the request.");
    action = <Button onClick={() => document.querySelector("[data-testid=award-recovery]")?.scrollIntoView({ behavior: "smooth", block: "center" })}>{L("اتخذ القرار", "Decide")}<ArrowRight className="size-4 rtl:rotate-180" aria-hidden /></Button>;
  } else if (r.status === "draft") {
    icon = <Pencil className="size-5" aria-hidden />;
    title = L("أكمل طلبك وانشره", "Finish your request and publish it");
    hint = L("المسودة لا يراها أي مزوّد حتى تنشرها.", "No provider sees a draft until you publish it.");
    if (canEdit) action = <Button asChild><Link href={canPublish ? `${editHref}?publish=1` : editHref}>{canPublish ? L("راجع وانشر", "Review & publish") : L("أكمل الطلب", "Finish the request")}<ArrowRight className="size-4 rtl:rotate-180" aria-hidden /></Link></Button>;
  } else if (r.status === "pending_approval") {
    tone = "amber"; icon = <Hourglass className="size-5" aria-hidden />;
    title = L("الطلب بانتظار موافقة الشركة", "Waiting for company approval");
    hint = L("يُنشر للمزوّدين بعد اكتمال الموافقة.", "It goes to providers once approval is complete.");
    action = <Button variant="outline" onClick={() => onTab("approvals")}>{L("تابع الموافقة", "Follow the approval")}</Button>;
  } else if ((r.status === "published" || r.status === "closed") && count > 0) {
    icon = <Scale className="size-5" aria-hidden />;
    title = sealed || !cheapest
      ? <>{L("لديك", "You have")} <Num>{count}</Num> {count === 1 ? L("عرض", "offer") : L("عروض", "offers")}</>
      : <>{L("لديك", "You have")} <Num>{count}</Num> {count === 1 ? L("عرض بسعر", "offer at") : L("عروض، أقلها", "offers, the lowest")} <Money value={cheapest.total} currency={cheapest.currency} /></>;
    hint = sealed ? L("الأسعار مختومة حتى تُفتح وفق قواعد الطلب.", "Prices stay sealed until they open under the request rules.") : L("قارن السعر والمدة والتقييم، ثم اختر.", "Compare price, time and rating, then choose.");
    action = <Button onClick={() => onTab("offers")}>{L("قارن واختر", "Compare and choose")}<ArrowRight className="size-4 rtl:rotate-180" aria-hidden /></Button>;
  } else if (r.status === "published") {
    tone = "amber"; icon = <Clock3 className="size-5" aria-hidden />;
    title = L("لم يصلك عرض بعد", "No offers yet");
    hint = L("وسّع المنطقة أو الفئة، أو أضف صوراً وتفاصيل ليسهل التسعير.", "Widen the area or category, or add photos and details to make pricing easier.");
    if (canEdit && editable && !r.tender && !r.auction) action = <Button variant="outline" asChild><Link href={editHref}><Pencil className="size-4" aria-hidden />{L("وسّع طلبك", "Widen your request")}</Link></Button>;
  } else if (r.status === "closed") {
    tone = "amber"; icon = <Clock3 className="size-5" aria-hidden />;
    title = L("انتهت المهلة دون عروض", "No offers by the deadline");
    hint = L("عدّل الطلب وأعد فتحه بموعد جديد.", "Edit the request and re-open it with a new deadline.");
    if (canEdit) action = <Button variant="outline" asChild><Link href={editHref}><Pencil className="size-4" aria-hidden />{L("عدّل وأعد الفتح", "Edit and re-open")}</Link></Button>;
  } else if (["awarded", "partially_awarded", "in_progress", "disputed"].includes(r.status) && projects.length) {
    const p = projects[0];
    title = p.stage ? <>{L("المرحلة الحالية:", "Current stage:")} {stageLabel(p.stage.stage)}</> : L("بدأ المشروع", "The project has started");
    hint = p.stage?.overdue ? <span className="text-amber-700 dark:text-amber-300">{L("مرحلة تأخرت عن موعدها: راجعها مع المزوّد.", "A milestone is past its date: check it with the provider.")}</span> : p.stage?.waitingStart ? L("العقد ساري والعمل لم يبدأ بعد.", "The contract is active and work has not started yet.") : L("تابع المراحل والدفعات والتسليم من صفحة المشروع.", "Follow milestones, payments and handover on the project page.");
    action = <Button asChild><Link href={`${base}/projects/${p.id}`}>{L("تابع التنفيذ", "Follow the work")}<ArrowRight className="size-4 rtl:rotate-180" aria-hidden /></Link></Button>;
    if (canAwardRest) action = <>{action}<Button variant="outline" onClick={() => onTab("offers")}>{L("استكمل الترسية", "Award the rest")}</Button></>;
  } else if (r.status === "completed") {
    icon = <CheckCircle2 className="size-5" aria-hidden />;
    title = L("اكتمل العمل", "The work is complete");
    hint = canReview ? L("قيّم المزوّد ليستفيد غيرك، أو اطلب الخدمة نفسها مرة ثانية.", "Rate the provider to help others, or order the same service again.") : L("يمكنك طلب الخدمة نفسها مرة ثانية.", "You can order the same service again.");
    action = <>{canReview && <Button asChild><Link href={`${base}/projects/${projects[0].id}?tab=reviews`}><Star className="size-4" aria-hidden />{L("قيّم المزوّد", "Rate the provider")}</Link></Button>}{canEdit && <RepeatRequestButton id={r.id} canInvite={canInviteBack} size="default" />}</>;
  } else {
    return null;
  }
  const ring = tone === "amber" ? "border-amber-500/40 bg-amber-500/5" : "border-teal/40 bg-teal/5";
  const iconTone = tone === "amber" ? "bg-amber-500/15 text-amber-700 dark:text-amber-300" : "bg-teal/15 text-teal";
  return <section data-testid="next-step" data-step={r.status} className={`surface flex flex-wrap items-center gap-3 border p-4 ${ring}`} aria-label={L("الخطوة التالية", "Next step")}>
    <span className={`grid size-10 shrink-0 place-items-center rounded-full ${iconTone}`}>{icon}</span>
    <div className="min-w-0 flex-1">
      <p className="text-xs text-muted-foreground">{L("الخطوة التالية", "Next step")}</p>
      <p className="font-semibold leading-snug">{title}</p>
      {hint && <p className="mt-0.5 text-sm text-muted-foreground">{hint}</p>}
      {openQuestions > 0 && <button type="button" className="mt-1 text-sm font-medium text-amber-700 underline-offset-4 hover:underline dark:text-amber-300" onClick={() => onTab("questions")} data-testid="next-step-questions"><Num>{openQuestions}</Num> {L("سؤال من المزوّدين بانتظار إجابتك", openQuestions === 1 ? "provider question awaits your answer" : "provider questions await your answer")}</button>}
    </div>
    {r.status === "published" && deadline && <div className="text-end"><p className="text-xs text-muted-foreground">{L("تُغلق العروض بعد", "Offers close in")}</p><Countdown to={deadline} serverOffsetMs={serverOffsetMs} className="text-base font-bold text-teal" /></div>}
    {action && <div className="flex w-full flex-wrap gap-2 sm:w-auto">{action}</div>}
  </section>;
}
