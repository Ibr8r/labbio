/**
 * Two explainers that used to sit on the home page and now live on «كيف تعمل المنصة» (/how-it-works), in full:
 * «أي عرض يناسبك؟» (an educational comparison with made-up numbers) and «واضح من البداية» (privacy, choice, competition,
 * verification, fees, support). The home page keeps a one-line trust strip that links here.
 */
import { useState } from "react";
import { BadgeCheck, EyeOff, Gavel, LifeBuoy, ShieldCheck, Star, Wallet, type LucideIcon } from "lucide-react";
import { useI18n } from "@/i18n";
import { cn } from "@/lib/utils";
import { Num } from "@/components/app/ui";
import { Heading } from "./_shared";

type Criterion = "price" | "speed" | "warranty" | "rating";

/** «أي عرض يناسبك؟» An educational example with made-up numbers: the best offer depends on what matters to you. */
export function WhichOffer({ embedded = false }: { embedded?: boolean }) {
  const { L } = useI18n();
  const [by, setBy] = useState<Criterion>("price");
  const offers = [
    { key: "A", alias: L("المزود أ", "Provider A"), price: 4850, days: 5, warranty: 12, rating: 4.9, match: 100 },
    { key: "B", alias: L("المزود ب", "Provider B"), price: 4400, days: 9, warranty: 3, rating: 4.5, match: 90 },
    { key: "C", alias: L("المزود ج", "Provider C"), price: 5300, days: 3, warranty: 6, rating: 4.7, match: 100 },
  ];
  const best = by === "price" ? offers.reduce((a, b) => (b.price < a.price ? b : a)) : by === "speed" ? offers.reduce((a, b) => (b.days < a.days ? b : a)) : by === "warranty" ? offers.reduce((a, b) => (b.warranty > a.warranty ? b : a)) : offers.reduce((a, b) => (b.rating > a.rating ? b : a));
  const why: Record<Criterion, string> = {
    price: L("المزود ب هو الأقل سعراً (4,400 درهم)، لكن ضمانه 3 أشهر فقط ومدته 9 أيام، ومطابقته للمواصفات 90%.", "Provider B is the cheapest (AED 4,400), but its warranty is only 3 months, it takes 9 days and matches 90% of the specs."),
    speed: L("المزود ج ينجز خلال 3 أيام، مقابل سعر أعلى (5,300 درهم).", "Provider C finishes in 3 days, at a higher price (AED 5,300)."),
    warranty: L("المزود أ يقدّم أطول ضمان (12 شهراً) بفارق 450 درهماً عن الأرخص.", "Provider A gives the longest warranty (12 months), AED 450 more than the cheapest."),
    rating: L("المزود أ الأعلى تقييماً (4.9 من مشاريع مكتملة) ويطابق المواصفات بالكامل.", "Provider A has the highest rating (4.9 from completed projects) and fully matches the specs."),
  };
  const toggles: Array<[Criterion, string]> = [["price", L("الأقل سعراً", "Lowest price")], ["speed", L("الأسرع تنفيذاً", "Fastest")], ["warranty", L("أطول ضمان", "Longest warranty")], ["rating", L("الأعلى تقييماً", "Highest rated")]];
  return (
    <section id="which" className={embedded ? "mb-14 scroll-mt-24 sm:mb-20" : "py-14 sm:py-20"} aria-labelledby="which-h">
      <div className={embedded ? undefined : "container"}>
        <div className="mx-auto max-w-4xl">
          <Heading eyebrow={L("المقارنة", "Comparison")} title={<span id="which-h">{L("أي عرض يناسبك؟", "Which offer fits you?")}</span>} description={L("الأرخص ليس دائماً الأنسب. اختر ما يهمك ولاحظ كيف يتغير العرض الأنسب.", "The cheapest isn't always the best fit. Pick what matters to you and see the best fit change.")} />
          <div className="surface overflow-hidden">
            <div className="flex flex-wrap items-center gap-2 border-b border-border p-3 sm:p-4" role="radiogroup" aria-label={L("ما الأهم لك؟", "What matters most?")}>
              {toggles.map(([k, label]) => (
                <button key={k} type="button" role="radio" aria-checked={by === k} onClick={() => setBy(k)} className={cn("min-h-10 rounded-full border px-3.5 text-sm transition-colors", by === k ? "border-teal bg-teal text-white" : "border-border bg-card text-foreground hover:border-teal/60")}>{label}</button>
              ))}
              <span className="ms-auto rounded-full bg-muted px-2.5 py-1 text-[11px] text-muted-foreground">{L("مثال تعليمي بأرقام افتراضية", "Educational example, made-up numbers")}</span>
            </div>
            <ul className="grid gap-3 p-3 sm:grid-cols-3 sm:p-4">
              {offers.map((o) => {
                const on = o.key === best.key;
                return (
                  <li key={o.key} className={cn("rounded-xl border p-4 transition-colors", on ? "border-teal bg-accent/60 ring-1 ring-teal" : "border-border")}>
                    <div className="flex items-center justify-between gap-2">
                      <span className="flex items-center gap-2 text-sm font-semibold text-foreground"><span className="grid size-7 place-items-center rounded-full bg-muted"><EyeOff className="size-3.5 text-muted-foreground" aria-hidden /></span>{o.alias}</span>
                      {on && <span className="rounded-full bg-teal px-2 py-0.5 text-[10px] font-semibold text-white">{L("الأنسب لاختيارك", "Best for your choice")}</span>}
                    </div>
                    <p className="mt-3 text-xl font-bold text-foreground" dir="ltr">AED <Num>{o.price.toLocaleString("en")}</Num></p>
                    <dl className="mt-3 grid grid-cols-2 gap-x-3 gap-y-1.5 text-xs">
                      <dt className="text-muted-foreground">{L("المدة", "Timeline")}</dt><dd className={cn("text-foreground", by === "speed" && on && "font-semibold")}><Num>{o.days}</Num> {L("أيام", "days")}</dd>
                      <dt className="text-muted-foreground">{L("الضمان", "Warranty")}</dt><dd className={cn("text-foreground", by === "warranty" && on && "font-semibold")}><Num>{o.warranty}</Num> {L("شهر", "mo")}</dd>
                      <dt className="text-muted-foreground">{L("التقييم", "Rating")}</dt><dd className={cn("inline-flex items-center gap-1 text-foreground", by === "rating" && on && "font-semibold")}><Star className="size-3 fill-amber-400 text-amber-400" aria-hidden /><Num>{o.rating}</Num></dd>
                      <dt className="text-muted-foreground">{L("مطابقة المواصفات", "Spec match")}</dt><dd className="text-foreground"><Num>{o.match}</Num>%</dd>
                    </dl>
                  </li>
                );
              })}
            </ul>
            <p className="border-t border-border bg-muted/40 px-4 py-3 text-sm leading-relaxed text-foreground" aria-live="polite"><span className="font-semibold">{L("لماذا؟ ", "Why? ")}</span>{why[by]} <span className="text-muted-foreground">{L("وفي طلبك الحقيقي، القرار لك: يمكنك اختيار أي عرض أو عدم الترسية.", "In your real request, you decide: choose any offer, or none.")}</span></p>
          </div>
        </div>
      </div>
    </section>
  );
}

export function Trust({ embedded = false }: { embedded?: boolean }) {
  const { L, t } = useI18n();
  const items: Array<{ icon: LucideIcon; title: string; body: string }> = [
    { icon: EyeOff, title: L("خصوصيتك", "Your privacy"), body: L("لا يرى المزودون اسمك ولا رقمك ولا عنوانك الدقيق قبل الترسية، وتصلك العروض بأسماء مستعارة.", "Providers don't see your name, number or exact address before award; offers arrive under aliases.") },
    { icon: BadgeCheck, title: L("أنت من يختار", "You choose"), body: L("لا ترسية تلقائية ولا إلزام بالأرخص. يمكنك الترسية على أي عرض، أو عدم الترسية.", "No automatic award and no obligation to take the cheapest. Award any offer, or none.") },
    { icon: Gavel, title: L("كيف تتم المنافسة", "How competition works"), body: L("عروض أسعار مفصّلة، أو عروض مغلقة تُفتح معاً، أو مزاد عكسي بقواعد معلنة، مع جولة عرض نهائي اختيارية.", "Detailed quotes, sealed offers opened together, or a reverse auction with published rules, plus an optional final-offer round.") },
    { icon: ShieldCheck, title: L("توثيق المزودين", "Provider verification"), body: L("يراجع فريق labbio رخصة المزود ومستنداته قبل أن يتمكن من تقديم العروض، ويتابع انتهاء صلاحيتها.", "The labbio team reviews each provider's licence and documents before they can submit offers, and tracks expiry.") },
    { icon: Wallet, title: L("الرسوم الفعلية", "Actual fees"), body: `${t("flags.free")} ${L("ولا تحتفظ المنصة بأموالك؛ الدفع بينك وبين المزود.", "The platform holds no funds; payment is between you and the provider.")}` },
    { icon: LifeBuoy, title: L("الدعم والنزاعات", "Support and disputes"), body: L("تذاكر دعم بمواعيد استجابة، ومسار نزاعات موثّق بالأدلة يراجعه فريق المنصة.", "Support tickets with response times, and a documented dispute process reviewed by the platform team.") },
  ];
  return (
    <section id="trust" className={embedded ? "mb-14 scroll-mt-24 sm:mb-20" : "py-14 sm:py-20"} aria-labelledby="trust-h">
      <div className={embedded ? undefined : "container"}>
        <Heading eyebrow={L("الثقة", "Trust")} title={<span id="trust-h">{L("واضح من البداية", "Clear from the start")}</span>} description={L("كيف نحمي خصوصيتك، ومن يختار، وكم تدفع.", "How we protect your privacy, who chooses, and what it costs.")} />
        <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {items.map((it) => (
            <li key={it.title} className="surface p-5 sm:p-6">
              <span className="grid size-11 place-items-center rounded-xl bg-accent text-teal-brand"><it.icon className="size-5" aria-hidden /></span>
              <h3 className="mt-4 text-base font-bold text-foreground">{it.title}</h3>
              <p className="mt-1.5 text-sm leading-relaxed text-muted-foreground">{it.body}</p>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
