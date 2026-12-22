import { LOSS_REASONS, LOSS_REASONS_MAX, LOSS_REASON_LABELS, type LossReason } from "@shared/lossReasons";
import { useI18n } from "@/i18n";
import { cn } from "@/lib/utils";

/** Award dialog: optional reasons the other offers were not chosen. Sent to those providers, never with a name. */
export function LossReasonPicker({ value, onChange, otherCount, disabled }: { value: LossReason[]; onChange: (v: LossReason[]) => void; otherCount: number; disabled?: boolean }) {
  const { L, locale } = useI18n();
  const lang = locale === "ar" ? "ar" : "en";
  const full = value.length >= LOSS_REASONS_MAX;
  function toggle(code: LossReason) {
    onChange(value.includes(code) ? value.filter((c) => c !== code) : full ? value : [...value, code]);
  }
  return (
    <fieldset className="rounded-lg border border-border p-3" data-testid="loss-reasons">
      <legend className="px-1 text-sm font-medium">{L("لماذا لم تختر العروض الأخرى؟ (اختياري)", "Why not the other offers? (optional)")}</legend>
      <p className="mb-2 text-xs text-muted-foreground">
        {L(`يصل السبب إلى أصحاب العروض الأخرى (${otherCount}) ليحسّنوا عروضهم القادمة، دون اسمك أو اسم الفائز أو سعره. اختر حتى ${LOSS_REASONS_MAX} أسباب.`, `The reason goes to the other ${otherCount} bidder(s) so they can improve, without your name or the winner's name or price. Pick up to ${LOSS_REASONS_MAX}.`)}
      </p>
      <div className="flex flex-wrap gap-2">
        {LOSS_REASONS.map((code) => {
          const on = value.includes(code);
          return (
            <button key={code} type="button" data-testid={`loss-reason-${code}`} aria-pressed={on} disabled={disabled || (!on && full)} onClick={() => toggle(code)}
              className={cn("rounded-full border px-3 py-1 text-sm transition-colors disabled:opacity-50", on ? "border-teal bg-teal/10 font-medium text-teal" : "border-border hover:bg-muted")}>
              {LOSS_REASON_LABELS[code][lang]}
            </button>
          );
        })}
      </div>
    </fieldset>
  );
}

/** Provider side: the reasons as small tags. */
export function LossReasonTags({ codes, className }: { codes: readonly string[]; className?: string }) {
  const { locale } = useI18n();
  const lang = locale === "ar" ? "ar" : "en";
  const list = codes.filter((c): c is LossReason => c in LOSS_REASON_LABELS);
  if (!list.length) return null;
  return <span className={cn("flex flex-wrap gap-1", className)} data-testid="loss-reason-tags">{list.map((c) => <span key={c} className="rounded-full bg-amber-500/10 px-2 py-0.5 text-xs text-amber-800 dark:text-amber-300">{LOSS_REASON_LABELS[c][lang]}</span>)}</span>;
}

const TIPS: Record<LossReason, { ar: string; en: string }> = {
  price: { ar: "راجع تسعير البنود والرسوم، ووضّح ما يشمله السعر.", en: "Review item pricing and fees, and spell out what the price includes." },
  timeline: { ar: "اقترح مدة أقصر أو قسّم التنفيذ إلى مراحل واضحة.", en: "Offer a shorter timeline or split the work into clear stages." },
  scope: { ar: "غطِّ كل بنود الطلب، واذكر المستثنى صراحةً.", en: "Cover every requested item and state exclusions explicitly." },
  warranty: { ar: "اذكر مدة الضمان وما يغطيه.", en: "State the warranty period and what it covers." },
  payment_terms: { ar: "قدّم شروط دفع مرتبطة بمراحل التسليم.", en: "Tie payment terms to delivery milestones." },
  experience: { ar: "أكمل ملفك وأضف أعمالاً سابقة واطلب تقييمات من عملائك.", en: "Complete your profile, add past work and ask clients for reviews." },
  communication: { ar: "رد على أسئلة العملاء بسرعة داخل المنصة.", en: "Answer client questions quickly on the platform." },
  other: { ar: "قارن عرضك بشروط الطلب قبل الإرسال.", en: "Check your offer against the request terms before sending." },
};

/** Provider dashboard: what buyers said about lost offers. Hidden until at least one lost offer carried a reason. */
export function LossInsights({ data }: { data: { days: number; lost: number; explained: number; top: Array<{ code: string; count: number }>; pricePosition?: { ranked: number; highest: number; lowest: number } } }) {
  const { L, locale } = useI18n();
  const lang = locale === "ar" ? "ar" : "en";
  const top = data.top.filter((x): x is { code: LossReason; count: number } => x.code in LOSS_REASON_LABELS).slice(0, 4);
  const pp = data.pricePosition;
  const showPrice = Boolean(pp && pp.ranked > 0);
  if ((!data.explained || !top.length) && !showPrice) return null;
  return (
    <section className="rounded-xl border border-border bg-card p-4 sm:p-5" data-testid="loss-insights">
      <h2 className="font-semibold">{L("لماذا لم تُختر عروضك", "Why your offers were not chosen")}</h2>
      {data.explained > 0 && <p className="mt-1 text-sm text-muted-foreground">{L(`حسب ما ذكره العملاء في ${data.explained} من ${data.lost} عرضاً لم يُختر خلال آخر ${data.days} يوماً.`, `As stated by buyers on ${data.explained} of ${data.lost} offers not chosen in the last ${data.days} days.`)}</p>}
      {showPrice && pp && <p data-testid="loss-price-position" className="mt-2 rounded-md bg-muted px-3 py-2 text-sm">
        {L(`من ${pp.ranked} عرضاً خاسراً: كان سعرك الأعلى في ${pp.highest}${pp.lowest ? ` والأقل في ${pp.lowest}` : ""}.`, `Of ${pp.ranked} lost offers: your price was the highest in ${pp.highest}${pp.lowest ? ` and the lowest in ${pp.lowest}` : ""}.`)}
        {" "}{pp.highest * 2 > pp.ranked ? L("راجع تسعيرك: أغلب عروضك الخاسرة كانت الأغلى.", "Review your pricing: most of your lost offers were the most expensive.") : pp.lowest * 2 > pp.ranked ? L("السعر ليس المشكلة غالباً: ركّز على المدة والضمان ووضوح العرض.", "Price is rarely the issue: focus on timeline, warranty and a clear offer.") : null}
      </p>}
      {top.length > 0 && data.explained > 0 && <ul className="mt-3 space-y-3">
        {top.map(({ code, count }) => (
          <li key={code} className="flex items-start gap-3">
            <span className="num mt-0.5 min-w-8 rounded-md bg-amber-500/10 px-2 py-0.5 text-center text-sm font-semibold text-amber-800 dark:text-amber-300">{count}</span>
            <div><p className="text-sm font-medium">{LOSS_REASON_LABELS[code][lang]}</p><p className="text-xs text-muted-foreground">{TIPS[code][lang]}</p></div>
          </li>
        ))}
      </ul>}
    </section>
  );
}
