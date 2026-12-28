import { useMemo } from "react";
import { Plus, Trash2, CalendarClock } from "lucide-react";
import { useI18n } from "@/i18n";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Field, Money, Note, Num, SimpleSelect, Tag } from "@/components/app/ui";
import { serverErrorAr } from "@shared/serverErrors";
import {
  MAX_PAYMENT_STAGES,
  PAYMENT_TRIGGERS,
  TRIGGER_LABEL,
  filsToStr,
  pctToBp,
  planProblems,
  sharesFromAmounts,
  stageAmounts,
  toFils,
  type PaymentPlan,
  type PaymentStageInput,
  type PaymentTrigger,
} from "@shared/paymentPlan";

type Item = { itemNo: number; description: string };

/** One stage in words: "40% · on contract signing" (+ the item or the date it waits for). */
export function triggerText(st: PaymentStageInput, L: (ar: string, en: string) => string, items: Item[] = []): string {
  const base = L(TRIGGER_LABEL[st.trigger].ar, TRIGGER_LABEL[st.trigger].en);
  if (st.trigger === "milestone" && st.itemNo) {
    const it = items.find((x) => x.itemNo === st.itemNo);
    return `${base}: ${L("البند", "item")} ${st.itemNo}${it ? ` (${it.description.slice(0, 60)})` : ""}`;
  }
  if (st.trigger === "date" && st.dueDate) return `${L("في", "on")} ${st.dueDate}`;
  return base;
}

const PRESETS: Array<{ key: string; ar: string; en: string; plan: PaymentPlan }> = [
  { key: "50-50", ar: "50% مقدم + 50% عند القبول", en: "50% advance + 50% on acceptance", plan: { stages: [
    { label: "دفعة مقدمة", pct: "50", trigger: "signing" }, { label: "عند القبول النهائي", pct: "50", trigger: "acceptance" }] } },
  { key: "30-40-30", ar: "30% مقدم + 40% عند التسليم + 30% عند القبول", en: "30% advance + 40% on delivery + 30% on acceptance", plan: { stages: [
    { label: "دفعة مقدمة", pct: "30", trigger: "signing" }, { label: "عند التسليم", pct: "40", trigger: "delivery" }, { label: "عند القبول النهائي", pct: "30", trigger: "acceptance" }] } },
];

/**
 * The agreed payment schedule editor, shared by the request (buyer: shares only) and the offer (provider: shares or
 * fixed amounts of the offer total). `null` means a single invoice for the whole value, as before.
 */
export function PaymentPlanEditor({
  value, onChange, items = [], mode, total, currency = "AED", allowMilestones = true, idPrefix = "plan",
}: {
  value: PaymentPlan | null;
  onChange: (p: PaymentPlan | null) => void;
  items?: Item[];
  mode: "request" | "offer";
  /** offer total (with tax), for amounts and the preview */
  total?: string | null;
  currency?: string;
  allowMilestones?: boolean;
  idPrefix?: string;
}) {
  const { L, locale } = useI18n();
  const byAmount = mode === "offer" && !!value?.stages.every((x) => x.amount != null && x.amount !== "");
  const totalFils = total ? toFils(total) : 0;
  const problems = useMemo(() => {
    if (!value) return [];
    return planProblems(value, { itemNos: items.map((x) => x.itemNo), total: byAmount ? total ?? null : null, allowAmounts: mode === "offer", allowMilestones });
  }, [value, items, total, byAmount, mode, allowMilestones]);
  const say = (m: string) => (locale === "ar" ? serverErrorAr(m) ?? m : m);
  const sumBp = value?.stages.reduce((a, x) => a + pctToBp(x.pct || "0"), 0) ?? 0;
  const sumAmount = byAmount ? value!.stages.reduce((a, x) => a + toFils(x.amount || "0"), 0) : 0;
  const preview = value && totalFils > 0 && !problems.length ? stageAmounts(value, totalFils) : null;

  const set = (stages: PaymentStageInput[]) => onChange({ stages });
  const patch = (i: number, p: Partial<PaymentStageInput>) => {
    const stages = value!.stages.map((x, j) => (j === i ? { ...x, ...p } : x));
    if (byAmount && "amount" in p) {
      const sh = sharesFromAmounts(stages.map((x) => x.amount ?? "0"));
      stages.forEach((x, j) => (x.pct = sh[j]));
    }
    set(stages);
  };
  const triggerOpts = PAYMENT_TRIGGERS.filter((t) => allowMilestones || t !== "milestone").map((t) => ({ value: t, label: L(TRIGGER_LABEL[t].ar, TRIGGER_LABEL[t].en) }));

  return (
    <div className="space-y-3 rounded-xl border border-border p-3 sm:p-4" data-testid={`${idPrefix}-editor`}>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" size="sm" variant={value ? "outline" : "default"} onClick={() => onChange(null)} data-testid={`${idPrefix}-single`}>
          {L("دفعة واحدة", "Single payment")}
        </Button>
        <Button type="button" size="sm" variant={value ? "default" : "outline"} data-testid={`${idPrefix}-staged`}
          onClick={() => !value && onChange(PRESETS[0].plan)}>
          {L("على دفعات متفق عليها", "Agreed payment stages")}
        </Button>
      </div>
      {!value ? (
        <p className="text-sm text-muted-foreground">
          {mode === "request"
            ? L("تُصدر فاتورة واحدة بقيمة العقد بعد بدء العمل. اختر «على دفعات» لتقسيم الدفع على مراحل يتفق عليها الطرفان.", "One invoice for the contract value after work starts. Choose “Agreed payment stages” to split payment into stages both sides agree.")
            : L("لا خطة دفعات: فاتورة واحدة بقيمة العقد.", "No payment schedule: one invoice for the contract value.")}
        </p>
      ) : (
        <>
          <div className="flex flex-wrap gap-2">
            {PRESETS.map((p) => (
              <Button key={p.key} type="button" size="sm" variant="ghost" className="h-auto whitespace-normal py-1 text-xs" onClick={() => onChange(p.plan)}>{L(p.ar, p.en)}</Button>
            ))}
            {mode === "offer" && totalFils > 0 && (
              <Button type="button" size="sm" variant="ghost" className="text-xs" data-testid={`${idPrefix}-by-amount`}
                onClick={() => {
                  if (byAmount) set(value.stages.map(({ amount: _a, ...x }) => x));
                  else { const am = stageAmounts({ stages: value.stages.map(({ amount: _a, ...x }) => x) }, totalFils); set(value.stages.map((x, i) => ({ ...x, amount: filsToStr(am[i]) }))); }
                }}>
                {byAmount ? L("إدخال بالنسب", "Enter as shares") : L("إدخال بالمبالغ", "Enter as amounts")}
              </Button>
            )}
          </div>
          <ol className="space-y-3">
            {value.stages.map((st, i) => (
              <li key={i} className="grid gap-2 rounded-lg bg-muted/40 p-3 sm:grid-cols-12 sm:items-end" data-testid={`${idPrefix}-stage`}>
                <Field label={`${L("الدفعة", "Stage")} ${i + 1}`} htmlFor={`${idPrefix}-label-${i}`} className="sm:col-span-4">
                  <Input id={`${idPrefix}-label-${i}`} value={st.label} maxLength={120} onChange={(e) => patch(i, { label: e.target.value })} placeholder={L("مثال: دفعة مقدمة", "e.g. Advance")} />
                </Field>
                <Field label={L("تستحق", "Due")} htmlFor={`${idPrefix}-trigger-${i}`} className="sm:col-span-4">
                  <SimpleSelect id={`${idPrefix}-trigger-${i}`} value={st.trigger} options={triggerOpts} onChange={(v) => patch(i, { trigger: v as PaymentTrigger })} />
                </Field>
                {byAmount ? (
                  <Field label={`${L("المبلغ", "Amount")} (${currency})`} htmlFor={`${idPrefix}-amount-${i}`} className="sm:col-span-3">
                    <Input id={`${idPrefix}-amount-${i}`} dir="ltr" inputMode="decimal" value={st.amount ?? ""} onChange={(e) => patch(i, { amount: e.target.value.replace(/[^\d.]/g, "") })} />
                  </Field>
                ) : (
                  <Field label={L("النسبة %", "Share %")} htmlFor={`${idPrefix}-pct-${i}`} className="sm:col-span-3">
                    <Input id={`${idPrefix}-pct-${i}`} dir="ltr" inputMode="decimal" value={st.pct} onChange={(e) => patch(i, { pct: e.target.value.replace(/[^\d.]/g, "") })} />
                  </Field>
                )}
                <div className="flex justify-end sm:col-span-1">
                  <Button type="button" variant="ghost" size="icon" aria-label={L("حذف الدفعة", "Remove stage")} disabled={value.stages.length <= 1}
                    onClick={() => set(value.stages.filter((_, j) => j !== i))}><Trash2 className="size-4" aria-hidden /></Button>
                </div>
                {st.trigger === "milestone" && (
                  <Field label={L("البند الذي يجعلها مستحقة عند قبول مرحلته", "Item whose accepted work stage makes it due")} htmlFor={`${idPrefix}-item-${i}`} className="sm:col-span-12">
                    <SimpleSelect id={`${idPrefix}-item-${i}`} value={st.itemNo ? String(st.itemNo) : ""} placeholder={L("اختر البند", "Choose the item")}
                      options={items.map((it) => ({ value: String(it.itemNo), label: `${it.itemNo}. ${it.description.slice(0, 80)}` }))} onChange={(v) => patch(i, { itemNo: Number(v) || undefined })} />
                  </Field>
                )}
                {st.trigger === "date" && (
                  <Field label={L("تاريخ الاستحقاق", "Due date")} htmlFor={`${idPrefix}-date-${i}`} className="sm:col-span-6">
                    <Input id={`${idPrefix}-date-${i}`} type="date" dir="ltr" value={st.dueDate ?? ""} onChange={(e) => patch(i, { dueDate: e.target.value || undefined })} />
                  </Field>
                )}
                {preview && (
                  <p className="text-xs text-muted-foreground sm:col-span-12">
                    {byAmount ? <><Num>{st.pct}</Num>% {L("من الإجمالي", "of the total")}</> : <>{L("≈ المبلغ", "≈ amount")} <Money value={filsToStr(preview[i])} currency={currency} /></>}
                  </p>
                )}
              </li>
            ))}
          </ol>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Button type="button" size="sm" variant="outline" disabled={value.stages.length >= MAX_PAYMENT_STAGES} data-testid={`${idPrefix}-add`}
              onClick={() => set([...value.stages, { label: "", pct: "0", trigger: "acceptance", ...(byAmount ? { amount: "0" } : {}) }])}>
              <Plus className="size-4" aria-hidden />{L("إضافة دفعة", "Add stage")}
            </Button>
            <Tag tone={problems.length ? "neutral" : "green"}>
              {byAmount
                ? <>{L("المجموع", "Total")} <Money value={filsToStr(sumAmount)} currency={currency} /> / <Money value={total ?? "0"} currency={currency} /></>
                : <>{L("مجموع النسب", "Shares total")} <Num>{(sumBp / 100).toFixed(2)}</Num>%</>}
            </Tag>
          </div>
          {problems.length > 0 && <Note tone="warn" data-testid={`${idPrefix}-problems`}><ul className="list-disc ps-4">{problems.map((p) => <li key={p}>{say(p)}</li>)}</ul></Note>}
          <p className="text-xs text-muted-foreground">
            {mode === "request"
              ? L("يستطيع المزوّد قبول خطتك أو اقتراح خطة أخرى في عرضه، وتظهر لك المقارنة قبل الترسية. بعد التعاقد تُصدر مطالبة مستقلة لكل دفعة عند استحقاقها.", "Providers can accept your plan or propose another in their offer; you see the difference before awarding. After the contract, each stage is claimed on its own invoice when it falls due.")
              : L("بعد التعاقد تصدر مطالبة مستقلة لكل دفعة عند استحقاقها، والدفعة الأخيرة تشمل أي أوامر تغيير معتمدة.", "After the contract you claim each stage on its own invoice when it falls due; the last stage also carries any approved change orders.")}
          </p>
        </>
      )}
    </div>
  );
}

/** Read-only schedule (request, offer, contract). With a total, the amount of each stage is shown. */
export function PaymentPlanView({ plan, items = [], total, currency = "AED", empty }: { plan: PaymentPlan | null | undefined; items?: Item[]; total?: string | null; currency?: string; empty?: string }) {
  const { L } = useI18n();
  if (!plan?.stages?.length) return <span className="text-sm text-muted-foreground">{empty ?? L("دفعة واحدة بقيمة العقد", "A single payment for the contract value")}</span>;
  const am = total && toFils(total) > 0 ? stageAmounts(plan, toFils(total)) : null;
  return (
    <ol className="space-y-1.5 text-sm" data-testid="plan-view">
      {plan.stages.map((st, i) => (
        <li key={i} className="flex flex-wrap items-baseline gap-x-2">
          <span className="inline-flex items-center gap-1 font-medium"><CalendarClock className="size-3.5 text-teal" aria-hidden /><Num>{i + 1}</Num>. {st.label}</span>
          <span className="num">{(pctToBp(st.pct) / 100).toFixed(2)}%</span>
          {am && <Money value={filsToStr(am[i])} currency={currency} />}
          <span className="text-muted-foreground">· {triggerText(st, L, items)}</span>
        </li>
      ))}
    </ol>
  );
}
