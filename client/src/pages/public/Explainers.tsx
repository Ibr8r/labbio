/**
 * Sections that used to close the home page and now live on «كيف تعمل المنصة» (/how-it-works):
 * «واضح من البداية» (#trust), «تقييمات من مشاريع مكتملة» (#reviews, real published reviews only) and
 * «ابدأ من المكان المناسب لك» (#who). The FAQ lives on /help and the closing call to action is the one this page ends with.
 */
import { Link } from "wouter";
import { ArrowUpRight, BadgeCheck, Building2, EyeOff, Gavel, LifeBuoy, ShieldCheck, Star, Store, Truck, Users, Wallet, Wrench, type LucideIcon } from "lucide-react";
import { useI18n } from "@/i18n";
import { trpc } from "@/lib/trpc";
import { fmtDate } from "@/lib/format";
import { ErrorState, Num } from "@/components/app/ui";
import { Heading } from "./_shared";

export function Trust() {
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
    <section id="trust" className="mb-14 scroll-mt-24 sm:mb-20" aria-labelledby="trust-h">
      <div>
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

export function RecentReviews() {
  const { L, t, locale } = useI18n();
  const reviews = trpc.cms.recentReviews.useQuery(undefined, { staleTime: 60_000 });
  if (reviews.isError) return <div className="mb-14"><ErrorState error={reviews.error} onRetry={() => void reviews.refetch()} /></div>;
  if (!reviews.data?.length) return null; // real, published reviews only; nothing shown otherwise
  return (
    <section id="reviews" className="mb-14 scroll-mt-24 sm:mb-20">
      <div><Heading eyebrow={L("تجارب حقيقية", "Real experiences")} title={L("تقييمات من مشاريع مكتملة", "Reviews from completed projects")} description={L("تقييمات منشورة فقط، مرتبطة بمشاريع مكتملة، دون أسماء أصحابها.", "Only published reviews linked to completed projects, without reviewers' names.")} />
      <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
        {reviews.data.map((review, index) => (
          <article key={`${review.createdAt}-${index}`} className="surface p-6">
            <div className="flex items-center gap-2"><span className="flex gap-0.5" aria-hidden>{[1, 2, 3, 4, 5].map((star) => <Star key={star} className={`size-4 ${star <= review.rating ? "fill-amber-400 text-amber-400" : "text-muted-foreground/30"}`} />)}</span><span aria-label={`${L("التقييم", "Rating")}: ${review.rating} / 5`}><Num className="text-xs text-muted-foreground">{review.rating} / 5</Num></span></div>
            <blockquote className="mt-4 text-sm leading-relaxed text-foreground">{review.comment ? `“${review.comment}”` : L("تقييم منشور بدون تعليق.", "Published rating without a comment.")}</blockquote>
            <p className="mt-5 text-xs text-muted-foreground">{t("r.completed")} · <Num>{fmtDate(review.createdAt, locale)}</Num></p>
          </article>
        ))}
      </div></div>
    </section>
  );
}

/** Who labbio is for, each with the right way in (existing accounts and workspaces). */
export function Paths() {
  const { L } = useI18n();
  const paths: Array<{ icon: LucideIcon; title: string; body: string; href: string; cta: string }> = [
    { icon: Users, title: L("الأفراد", "Individuals"), body: L("صيانة وتشطيبات وخدمات للمنزل، بعروض قابلة للمقارنة.", "Home maintenance, finishing and services, with comparable offers."), href: "/request", cta: L("اطلب خدمة", "Request a service") },
    { icon: Wrench, title: L("مقدمو الخدمات", "Service providers"), body: L("فرص تطابق تخصصك ومناطقك، ونافس بعرضك لا بالاتصالات.", "Opportunities matching your specialty and areas; compete on your offer, not calls."), href: "/providers/join", cta: L("انضم كمزود", "Join as a provider") },
    { icon: Truck, title: L("الموردون والتجار", "Suppliers and traders"), body: L("طلبات توريد من الأفراد والشركات ومقدمي الخدمات، مع كتالوج ومخزون وأوامر.", "Supply requests from people, companies and providers, with catalog, stock and orders."), href: "/suppliers/join", cta: L("انضم كمورد", "Join as a supplier") },
    { icon: Building2, title: L("الشركات", "Companies"), body: L("مناقصات وسياسات موافقة وفروع ومراكز تكلفة وعقود صيانة سنوية.", "Tenders, approval policies, branches, cost centers and annual maintenance contracts."), href: "/business", cta: L("للشركات", "For business") },
    { icon: Store, title: L("أعضاء الفريق", "Team members"), body: L("انضم بدعوة من شركتك، واعمل حسب صلاحياتك: طلب، موافقة، مالية أو قراءة.", "Join by your company's invitation and work within your role: request, approve, finance or read."), href: "/login", cta: L("تسجيل الدخول", "Sign in") },
  ];
  return (
    <section id="who" className="mb-14 scroll-mt-24 sm:mb-20" aria-labelledby="paths-h">
      <div>
        <Heading eyebrow={L("لمن labbio", "Who it's for")} title={<span id="paths-h">{L("ابدأ من المكان المناسب لك", "Start where it fits you")}</span>} />
        <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
          {paths.map((p) => (
            <li key={p.title}>
              <Link href={p.href} className="group flex h-full flex-col rounded-2xl border border-border bg-card p-5 transition-colors hover:border-teal-brand/50">
                <span className="grid size-10 place-items-center rounded-xl bg-accent text-teal-brand"><p.icon className="size-5" aria-hidden /></span>
                <h3 className="mt-3 text-base font-bold text-foreground">{p.title}</h3>
                <p className="mt-1 flex-1 text-sm leading-relaxed text-muted-foreground">{p.body}</p>
                <span className="mt-3 inline-flex items-center gap-1 text-sm font-semibold text-teal">{p.cta}<ArrowUpRight className="size-4 rtl:-scale-x-100" aria-hidden /></span>
              </Link>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
