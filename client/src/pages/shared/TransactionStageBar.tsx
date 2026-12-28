import { Check, CircleDashed, HelpCircle } from "lucide-react";
import { useI18n } from "@/i18n";
import { cn } from "@/lib/utils";
import { Num, Tag } from "@/components/app/ui";
import type { Outputs } from "./common";
import { stageText, type L } from "./txLabels";

/** On a phone a row of steps or records scrolls sideways: bring the current one into view (callback ref, no page scroll). */
export function keepCurrentInView(el: HTMLElement | null) {
  if (!el) return;
  requestAnimationFrame(() => {
    if (el.scrollWidth <= el.clientWidth + 1) return;
    const cur = el.querySelector<HTMLElement>('[aria-current="page"], [aria-current="step"]');
    if (!cur) return;
    const box = el.getBoundingClientRect(), c = cur.getBoundingClientRect();
    el.scrollLeft += c.left + c.width / 2 - (box.left + box.width / 2);
  });
}

type View = Outputs["transaction"]["state"];
type Part = View["parts"][number];
type Tri = "yes" | "no" | "unknown";

const COMPETITION: Record<string, [string, string]> = {
  receiving: ["استقبال العروض", "Receiving offers"], sealed_receiving: ["استقبال العروض المغلقة", "Receiving sealed offers"], sealed_opened: ["فُتحت العروض", "Offers opened"],
  auction_scheduled: ["المزاد مجدول", "Auction scheduled"], auction_live: ["المزاد جارٍ", "Auction live"], auction_ended: ["انتهى المزاد", "Auction ended"],
  prequal: ["التأهيل المسبق", "Prequalification"], invited: ["الدعوات", "Invitations"], bidding: ["تقديم العطاءات", "Bidding"],
  technical: ["التقييم الفني", "Technical evaluation"], financial: ["التقييم المالي", "Financial evaluation"], committee: ["قرار اللجنة", "Committee decision"],
};
const CLOSING: Array<[keyof Part["closing"], string, string]> = [
  ["executionDone", "اكتمال التنفيذ", "Work done"], ["acceptanceDone", "الاستلام والقبول", "Accepted"],
  ["financialClosed", "الإقفال المالي", "Financially closed"], ["finalClosed", "الإقفال النهائي", "Finally closed"],
];
const REASON: Record<string, [string, string]> = {
  finance_unavailable: ["البيانات المالية غير متاحة", "Financial data unavailable"], no_contract_value: ["لا قيمة للعقد", "No contract value"],
  amount_remaining: ["مبلغ متبقٍّ", "Amount remaining"], invoice_open: ["فاتورة مفتوحة", "Invoice open"], not_yet_claimed: ["دفعات لم تُطالَب بعد", "Payments not yet claimed"],
  awaiting_confirmation: ["دفعة بانتظار التأكيد", "Payment awaiting confirmation"], credit_owed: ["رصيد دائن مستحق", "Credit owed"],
  change_order_pending: ["أمر تغيير معلّق", "Change order pending"], refund_pending: ["استرداد معلّق", "Refund pending"],
  not_accepted: ["لم يُقبل التسليم", "Delivery not accepted"], delivery_waiting: ["تسليم بانتظار المراجعة", "Delivery awaiting review"],
  return_open: ["إرجاع مفتوح", "Return open"], dispute_open: ["نزاع مفتوح", "Dispute open"],
};
const SIDE = ["held", "cancelled", "no_award", "not_awarded"];

/** The four closing levels of one part, kept apart (§18.2.3), each with why it is not reached yet. */
export function ClosingLevels({ part }: { part: Pick<Part, "closing" | "reasons"> }) {
  const { L } = useI18n();
  const why = part.reasons.map((r) => (REASON[r] ? L(REASON[r][0], REASON[r][1]) : r)).join("، ");
  return <ul className="flex flex-wrap items-center gap-1.5" aria-label={L("مستويات الإقفال", "Closing levels")} data-testid="closing-levels">
    {CLOSING.map(([k, ar, en]) => {
      const v = part.closing[k] as Tri;
      const I = v === "yes" ? Check : v === "unknown" ? HelpCircle : CircleDashed;
      return <li key={k} data-level={k} data-value={v} title={v === "yes" ? undefined : v === "unknown" ? L("لا تكفي البيانات لإثباته", "The data cannot prove it") : why || undefined}
        className={cn("inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium", v === "yes" ? "border-transparent bg-[var(--st-done-bg)] text-[var(--st-done-fg)]" : v === "unknown" ? "border-transparent bg-[var(--st-warn-bg)] text-[var(--st-warn-fg)]" : "border-border text-muted-foreground")}>
        <I className="size-3" aria-hidden />{L(ar, en)}
      </li>;
    })}
  </ul>;
}

function Steps({ steps, on, done, count, labels }: { steps: string[]; on: Set<string>; done: Set<string>; count?: Partial<Record<string, number>>; labels?: Partial<Record<string, string>> }) {
  const { L } = useI18n();
  return <ol className="flex w-max items-center gap-1 sm:w-auto sm:flex-wrap sm:gap-y-1.5" data-testid="tx-stage-steps">
    {steps.map((st, i) => {
      const isOn = on.has(st), isDone = done.has(st);
      return <li key={st} className="flex items-center gap-1" aria-current={isOn ? "step" : undefined} data-stage={st} data-state={isOn ? "current" : isDone ? "done" : "todo"}>
        {i > 0 && <span aria-hidden className={cn("h-px w-3", isDone || isOn ? "bg-teal" : "bg-border")} />}
        <span className={cn("inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium", isOn ? "bg-teal text-white" : isDone ? "bg-teal/10 text-teal" : "bg-muted text-muted-foreground")}>
          {isDone && <Check className="size-3" aria-hidden />}{stageText(L, st, labels)}{isOn && (count?.[st] ?? 0) > 1 && <Num>{count![st]}</Num>}
        </span>
      </li>;
    })}
  </ol>;
}

/**
 * The stage bar of a transaction's type, above the pages of its records (Phase 4, §17.5): read from the server's engine
 * (transaction.state, already loaded by RelatedRecords), never computed here. On a request or opportunity it shows the
 * whole cycle with how many parts stand at each stage; on a contract or invoice, that part's own path; on a project the
 * hub keeps its own stage bar unchanged and only the four closing levels are added.
 */
export function TransactionStageBar({ v, focus, onProject }: { v: View; focus: Part | null; onProject: boolean }) {
  const { L } = useI18n();
  if (focus) {
    if (onProject) return <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground" data-testid="tx-stage-bar" data-mode="closing"><span>{L("الإقفال:", "Closing:")}</span><ClosingLevels part={focus} /></div>;
    const steps = focus.steps as string[];
    const at = steps.indexOf(focus.stage);
    return <div className="space-y-1.5" data-testid="tx-stage-bar" data-mode="part">
      {SIDE.includes(focus.stage) ? <Tag tone={focus.stage === "held" ? "red" : "neutral"}>{stageText(L, focus.stage)}</Tag>
        : <div className="scroll-x no-scrollbar fade-x -mx-1 px-1 sm:overflow-visible" ref={keepCurrentInView}><Steps steps={steps} on={new Set([focus.stage])} done={new Set(at > 0 ? steps.slice(0, at) : [])} labels={focus.labels} /></div>}
      <ClosingLevels part={focus} />
    </div>;
  }
  // the whole transaction: its cycle with the parts counted where they stand
  const parts = v.parts.filter((p) => p.stage !== "cancelled");
  const count: Partial<Record<string, number>> = { ...v.summary };
  if (v.remaining) count[v.remaining] = (count[v.remaining] ?? 0) + 1;
  const after = parts.some((p) => (p.steps as string[]).includes("aftercare"));
  const steps = [...(v.stage === "approval" ? ["approval"] : []), "competition", "evaluation", "contract", "preparation", "execution", "delivery", "settlement", "closed", ...(after ? ["aftercare"] : [])];
  const on = new Set(parts.length ? [...parts.map((p) => p.stage as string), ...(v.remaining ? [v.remaining] : [])] : [v.stage as string]);
  const first = Math.min(...[...on].map((st) => steps.indexOf(st)).filter((i) => i >= 0));
  const done = new Set(Number.isFinite(first) ? steps.slice(0, first) : []);
  const labels = parts[0]?.labels;
  const phase = v.stage === "competition" || v.stage === "evaluation" ? v.competition.phase : null;
  return <div className="space-y-1" data-testid="tx-stage-bar" data-mode="transaction">
    {SIDE.includes(v.stage) ? <Tag tone={v.stage === "held" ? "red" : "neutral"}>{stageText(L, v.stage)}</Tag>
      : <div className="scroll-x no-scrollbar fade-x -mx-1 px-1 sm:overflow-visible" ref={keepCurrentInView}><Steps steps={steps} on={on} done={done} count={count} labels={labels} /></div>}
    {phase && <p className="text-xs text-muted-foreground">{competitionText(L, v.competition.steps, phase)}</p>}
    {v.stage === "multi" && <p className="text-xs text-muted-foreground">{L("أجزاء هذه المعاملة في مراحل مختلفة؛ لكل جزء مساره في صفحته.", "This transaction's parts stand at different stages; each part has its own path on its page.")}</p>}
  </div>;
}

function competitionText(L: L, steps: string[], phase: string) {
  const name = (k: string) => (COMPETITION[k] ? L(COMPETITION[k][0], COMPETITION[k][1]) : k);
  const i = steps.indexOf(phase);
  return `${L("المنافسة", "Competition")}: ${name(phase)}${steps.length > 1 && i >= 0 ? ` (${i + 1}/${steps.length})` : ""}`;
}
