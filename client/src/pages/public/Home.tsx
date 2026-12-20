import { useMemo, useState } from "react";
import { Link, useLocation } from "wouter";
import { ArrowUpRight, BadgeCheck, Check, EyeOff, FileCheck2, Gavel, LayoutGrid, Lock, MapPin, Scale, Search, ShieldCheck, Star, Timer, TrendingDown, Wrench } from "lucide-react";
import { useI18n } from "@/i18n";
import { trpc } from "@/lib/trpc";
import { fmtDate } from "@/lib/format";
import { cn } from "@/lib/utils";
import { CatIcon } from "@/components/app/CatIcon";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { EmptyState, ErrorState, Note, Num, SkeletonRows } from "@/components/app/ui";
import { CtaLink, FaqAccordion, Heading, ProcessSteps, RequestCta, ServiceCount, TextLink, categoryServiceCount, type CategoryNode, type Step } from "./_shared";

/** Illustrative anonymous comparison: shows what a buyer sees, with made-up numbers clearly labelled. */
function ComparisonVisual() {
  const { L } = useI18n();
  const offers = [
    { alias: L("المزود أ", "Provider A"), total: "4,850", days: 5, warranty: L("12 شهراً", "12 months"), rating: "4.9", best: true },
    { alias: L("المزود ب", "Provider B"), total: "4,400", days: 9, warranty: L("3 أشهر", "3 months"), rating: "4.6", best: false },
    { alias: L("المزود ج", "Provider C"), total: "5,300", days: 4, warranty: L("6 أشهر", "6 months"), rating: "4.8", best: false },
  ];
  return (
    <div className="relative mx-auto hidden w-full max-w-md sm:block lg:ms-4" aria-label={L("مثال توضيحي لمقارنة عروض مجهولة الهوية", "Illustrative comparison of anonymous offers")}>
      <div className="pointer-events-none absolute -inset-8 rounded-[2rem] bg-teal/10 blur-3xl" aria-hidden />
      <div className="relative rounded-2xl border border-white/10 bg-white/[0.06] p-4 shadow-2xl backdrop-blur-sm sm:p-5">
        <div className="mb-4 flex items-center justify-between gap-3">
          <div className="min-w-0">
            <p className="truncate text-sm font-semibold text-white">{L("صيانة تكييف — 12 وحدة", "AC maintenance — 12 units")}</p>
            <p className="mt-0.5 flex items-center gap-1.5 text-[11px] text-slate-300"><Timer className="size-3.5 text-gold" aria-hidden />{L("ينتهي استقبال العروض خلال يومين", "Offers close in 2 days")}</p>
          </div>
          <span className="shrink-0 rounded-full bg-white/5 px-2.5 py-1 text-[10px] text-slate-300">{L("مثال توضيحي", "Illustration")}</span>
        </div>
        <ul className="space-y-2.5">
          {offers.map((offer) => (
            <li key={offer.alias} className={cn("rounded-xl border px-3.5 py-3", offer.best ? "border-teal/60 bg-teal/10" : "border-white/5 bg-navy-900/40")}>
              <div className="flex items-center justify-between gap-3">
                <span className="flex min-w-0 items-center gap-2">
                  <span className="grid size-7 shrink-0 place-items-center rounded-full border border-white/15 bg-white/5"><EyeOff className="size-3.5 text-slate-300" aria-hidden /></span>
                  <span className="truncate text-sm font-medium text-white">{offer.alias}</span>
                  {offer.best && <span className="shrink-0 rounded-full bg-teal px-2 py-0.5 text-[10px] font-semibold text-white">{L("الأنسب لك", "Best fit")}</span>}
                </span>
                <span className="shrink-0 text-sm font-bold text-white" dir="ltr">AED {offer.total}</span>
              </div>
              <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-slate-300">
                <span>{L("المدة", "Timeline")}: <Num>{offer.days}</Num> {L("أيام", "days")}</span>
                <span>{L("الضمان", "Warranty")}: {offer.warranty}</span>
                <span className="inline-flex items-center gap-1"><Star className="size-3 fill-gold text-gold" aria-hidden /><Num>{offer.rating}</Num></span>
              </div>
            </li>
          ))}
        </ul>
        <div className="mt-4 flex items-start gap-2.5 border-t border-white/10 pt-4">
          <ShieldCheck className="mt-0.5 size-4 shrink-0 text-teal-300" aria-hidden />
          <div>
            <p className="text-xs font-medium text-white">{L("الهوية مخفية حتى الترسية", "Identities hidden until award")}</p>
            <p className="mt-1 text-[11px] leading-relaxed text-slate-400">{L("الأرخص ليس دائماً الأنسب: قارن السعر والمدة والضمان، والقرار لك.", "The cheapest isn't always the best fit: compare price, timeline and warranty. You decide.")}</p>
          </div>
        </div>
      </div>
    </div>
  );
}

/** Search box that sits on the dark hero; suggestions are the largest real categories. */
function HeroSearch({ categories }: { categories: CategoryNode[] }) {
  const { L, t, bi } = useI18n();
  const [, navigate] = useLocation();
  const [search, setSearch] = useState("");
  const popular = useMemo(() => [...categories].sort((a, b) => categoryServiceCount(b) - categoryServiceCount(a)).slice(0, 5), [categories]);
  function submit() { if (search.trim().length >= 2) navigate(`/categories?q=${encodeURIComponent(search.trim())}`); }
  return (
    <div className="mt-8 max-w-2xl">
      <form role="search" onSubmit={(event) => { event.preventDefault(); submit(); }} className="flex gap-2 rounded-2xl bg-white p-2 shadow-2xl shadow-navy-900/40 dark:bg-card">
        <label htmlFor="hero-search" className="sr-only">{L("ابحث عن خدمة أو تصنيف", "Find a service or category")}</label>
        <div className="relative min-w-0 flex-1">
          <Search className="pointer-events-none absolute inset-y-0 start-3 my-auto size-5 text-muted-foreground" aria-hidden />
          <Input id="hero-search" type="search" value={search} onChange={(event) => setSearch(event.target.value)} maxLength={80} placeholder={L("ابحث: تكييف، تنظيف، برمجة…", "Search: AC, cleaning, software…")} className="h-12 border-0 bg-transparent ps-10 text-base text-foreground shadow-none focus-visible:ring-0" />
        </div>
        <Button type="submit" size="lg" className="h-12 shrink-0 bg-teal px-5 text-white hover:bg-teal-600">{t("a.search")}</Button>
      </form>
      {popular.length > 0 && (
        <div className="mt-4 flex flex-wrap items-center gap-2 text-xs">
          <span className="text-slate-400">{L("الأكثر طلباً:", "Popular:")}</span>
          {popular.map((category, index) => <Link key={category.id} href={`/categories/${category.slug}`} className={cn(index >= 3 ? "hidden sm:inline-flex" : "inline-flex", "rounded-full border border-white/15 bg-white/5 px-3 py-1.5 text-slate-200 transition-colors hover:border-teal/60 hover:bg-teal/15 hover:text-white")}>{bi(category)}</Link>)}
        </div>
      )}
    </div>
  );
}

/** Facts only: counts come from the published catalog; nothing is estimated. */
function FactsStrip({ categories }: { categories: CategoryNode[] }) {
  const { L } = useI18n();
  const services = categories.reduce((sum, category) => sum + categoryServiceCount(category), 0);
  const facts = [
    { value: services, label: L("خدمة في الكتالوج", "services in the catalog"), icon: Wrench },
    { value: categories.length, label: L("تصنيفاً رئيسياً", "main categories"), icon: LayoutGrid },
    { value: 7, label: L("إمارات: نغطي الدولة كاملة", "emirates: the whole country"), icon: MapPin },
    { value: 0, label: L("عمولة إلزامية عند الإطلاق", "mandatory commission at launch"), icon: BadgeCheck, suffix: "%" },
  ];
  return (
    <div className="container relative z-10 -mt-10 sm:-mt-12">
      <ul className="grid grid-cols-2 overflow-hidden rounded-2xl border border-border bg-card shadow-xl shadow-navy/5 lg:grid-cols-4">
        {facts.map((fact, index) => {
          const Icon = fact.icon;
          return (
            <li key={fact.label} className={cn("flex items-center gap-3 p-4 sm:p-6", index % 2 === 1 && "border-s border-border", index >= 2 && "border-t border-border lg:border-t-0", index === 2 && "lg:border-s")}>
              <span aria-hidden className="hidden size-11 shrink-0 place-items-center rounded-xl bg-accent text-teal sm:grid"><Icon className="size-5" /></span>
              <div className="flex min-w-0 flex-col">
                <p className="order-2 mt-0.5 text-xs leading-snug text-muted-foreground sm:text-sm">{fact.label}</p>
                <p className="order-1 text-2xl font-bold text-foreground sm:text-3xl"><span dir="ltr"><Num>{fact.value}</Num>{fact.suffix ?? ""}</span></p>
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** The largest categories as tiles, ending with a tile to the full catalog. */
function CategoryTiles({ categories }: { categories: CategoryNode[] }) {
  const { L, bi } = useI18n();
  const top = useMemo(() => [...categories].sort((a, b) => categoryServiceCount(b) - categoryServiceCount(a)).slice(0, 11), [categories]);
  return (
    <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
      {top.map((category) => (
        <li key={category.id}>
          <Link href={`/categories/${category.slug}`} className="group surface flex h-full flex-col gap-2.5 p-3.5 transition-all hover:-translate-y-0.5 hover:border-teal/50 hover:shadow-lg hover:shadow-teal/5 sm:p-5">
            <span className="grid size-10 place-items-center rounded-xl bg-accent text-teal transition-colors sm:size-11 group-hover:bg-teal group-hover:text-white"><CatIcon name={category.icon} className="size-5" /></span>
            <span className="min-w-0"><span className="block text-sm font-semibold leading-snug text-foreground group-hover:text-teal">{bi(category)}</span><span className="mt-1.5 block"><ServiceCount count={categoryServiceCount(category)} /></span></span>
          </Link>
        </li>
      ))}
      <li>
        <Link href="/categories" className="group flex h-full flex-col justify-between gap-3 rounded-xl border border-dashed border-teal/40 bg-accent/40 p-3.5 transition-colors hover:border-teal hover:bg-accent sm:p-5">
          <span className="grid size-11 place-items-center rounded-xl bg-teal text-white"><LayoutGrid className="size-5" aria-hidden /></span>
          <span className="flex items-center justify-between gap-2 text-sm font-semibold text-teal"><span>{L("كل التصنيفات", "All categories")} <span className="font-normal text-muted-foreground">(<Num>{categories.length}</Num>)</span></span><ArrowUpRight className="size-4 shrink-0 rtl:rotate-180" aria-hidden /></span>
        </Link>
      </li>
    </ul>
  );
}

function WhyLabbio() {
  const { L } = useI18n();
  const items = [
    { icon: EyeOff, title: L("منافسة بدون ضغط", "Competition without pressure"), body: L("تصلك العروض بأسماء مستعارة، فلا مكالمات ولا ملاحقة. تُكشف الهوية للطرفين فقط بعد الترسية.", "Offers arrive under aliases: no calls, no chasing. Identities are revealed to the two parties only after award.") },
    { icon: Scale, title: L("مقارنة عادلة وواضحة", "Clear, fair comparison"), body: L("كل العروض بنفس البنود: الإجمالي والمدة والضمان والنطاق، جنباً إلى جنب.", "Every offer in the same shape: total, timeline, warranty and scope, side by side.") },
    { icon: BadgeCheck, title: L("القرار قرارك", "You make the call"), body: L("لا ترسية آلية ولا إلزام بالأرخص. تختار الأنسب لك، ويمكنك طلب عرض نهائي من أفضل المتنافسين.", "No automatic award and no obligation to pick the cheapest. Choose what fits, and ask the best bidders for a final offer.") },
    { icon: FileCheck2, title: L("كل شيء موثّق", "Everything on record"), body: L("عقد أو أمر شراء، مراحل وتسليم وقبول، وفواتير وسجل كامل مرتبط بالطلب.", "Contract or LPO, milestones, delivery and acceptance, invoices and a full history linked to the request.") },
  ];
  return (
    <section className="bg-sand/50 py-14 sm:py-20 dark:bg-white/[0.02]">
      <div className="container">
        <Heading eyebrow={L("لماذا labbio", "Why labbio")} title={L("المحترفون يتنافسون، وأنت تختار بثقة", "Professionals compete. You choose with confidence.")} description={L("منصة مناقصات عكسية للخدمات في الإمارات، مصممة لتحمي خصوصيتك وتمنحك أفضل قيمة.", "A reverse-tender marketplace for services in the UAE, built to protect your privacy and get you the best value.")} />
        <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {items.map((item) => {
            const Icon = item.icon;
            return (
              <li key={item.title} className="surface p-6">
                <span className="grid size-12 place-items-center rounded-xl bg-navy text-teal-300 dark:bg-white/5"><Icon className="size-6" aria-hidden /></span>
                <h3 className="mt-5 text-base font-semibold text-foreground">{item.title}</h3>
                <p className="mt-2 text-sm leading-relaxed text-muted-foreground">{item.body}</p>
              </li>
            );
          })}
        </ul>
      </div>
    </section>
  );
}

function CompetitionModes() {
  const { L, t } = useI18n();
  const modes = [
    { icon: FileCheck2, name: t("mode.rfq"), fit: L("الأنسب لمعظم الخدمات", "Fits most services"), body: L("يقدّم كل مزود عرضاً مفصلاً بالبنود والسعر والمدة، ويمكن تحديثه حتى الموعد النهائي.", "Each provider submits an itemized offer with price and timeline, and can update it until the deadline.") },
    { icon: TrendingDown, name: t("mode.auction"), fit: L("الأنسب للنطاق الواضح والمحدد", "For clear, well-defined scope"), body: L("يتنافس المزودون مباشرة على السعر خلال مدة محددة، ويرى كل منهم ترتيبه فقط.", "Providers compete live on price within a set window; each sees only their own rank.") },
    { icon: Lock, name: t("mode.sealed"), fit: L("الأنسب للمشتريات الحساسة", "For sensitive procurement"), body: L("عروض مختومة لا يراها أحد قبل الإغلاق، ثم تُفتح كلها معاً للمقارنة.", "Sealed offers nobody sees before closing, then opened together for comparison.") },
  ];
  return (
    <section className="py-14 sm:py-20">
      <div className="container">
        <Heading eyebrow={L("طرق المنافسة", "Competition modes")} title={L("اختر طريقة المنافسة التي تناسب طلبك", "Pick the competition that fits your request")} description={L("ثلاث طرق مجربة في المشتريات، بقواعد واضحة يعرفها الجميع مسبقاً.", "Three proven procurement methods, with rules everyone knows up front.")} action={<TextLink href="/how-it-works">{t("a.learnMore")}</TextLink>} />
        <ul className="grid gap-4 lg:grid-cols-3">
          {modes.map((mode) => {
            const Icon = mode.icon;
            return (
              <li key={mode.name} className="surface relative overflow-hidden p-6">
                <div className="pointer-events-none absolute -end-6 -top-6 size-24 rounded-full bg-teal/5" aria-hidden />
                <div className="flex items-center gap-3"><span className="grid size-11 place-items-center rounded-xl bg-accent text-teal"><Icon className="size-5" aria-hidden /></span><div><h3 className="text-lg font-semibold text-foreground">{mode.name}</h3><p className="text-xs font-medium text-teal">{mode.fit}</p></div></div>
                <p className="mt-4 text-sm leading-relaxed text-muted-foreground">{mode.body}</p>
              </li>
            );
          })}
        </ul>
        <div className="mt-4 flex items-start gap-3 rounded-xl border border-gold/30 bg-gold/5 p-4 sm:items-center">
          <Gavel className="mt-0.5 size-5 shrink-0 text-gold sm:mt-0" aria-hidden />
          <p className="text-sm leading-relaxed text-foreground"><span className="font-semibold">{L("جولة العرض النهائي:", "Best & final offer round:")}</span> {L("بعد الإغلاق، ادعُ أفضل المتنافسين لتقديم عرضهم الأخير قبل أن تقرر.", "After closing, invite the top bidders to submit their final offer before you decide.")}</p>
        </div>
      </div>
    </section>
  );
}

function RecentReviews() {
  const { L, t, locale } = useI18n();
  const reviews = trpc.cms.recentReviews.useQuery(undefined, { staleTime: 60_000 });
  if (reviews.isError) return <div className="container py-10"><ErrorState error={reviews.error} onRetry={() => void reviews.refetch()} /></div>;
  if (!reviews.data?.length) return null;
  return (
    <section className="pt-14 sm:pt-20">
      <div className="container"><Heading eyebrow={L("تجارب حقيقية", "Real experiences")} title={L("تجارب من مشاريع مكتملة", "Experiences from completed projects")} description={L("تقييمات منشورة فقط، مرتبطة بمشاريع مكتملة. لا تُعرض أسماء أصحابها.", "Only published reviews linked to completed projects. Reviewers' names are not shown.")} />
      <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
        {reviews.data.map((review, index) => (
          <article key={`${review.createdAt}-${index}`} className="surface p-6">
            <div className="flex items-center gap-2"><span className="flex gap-0.5" aria-hidden>{[1, 2, 3, 4, 5].map((star) => <Star key={star} className={`size-4 ${star <= review.rating ? "fill-gold text-gold" : "text-muted-foreground/30"}`} />)}</span><span aria-label={`${L("التقييم", "Rating")}: ${review.rating} / 5`}><Num className="text-xs text-muted-foreground">{review.rating} / 5</Num></span></div>
            <blockquote className="mt-4 text-sm leading-relaxed text-foreground">{review.comment ? `“${review.comment}”` : L("تقييم منشور بدون تعليق.", "Published rating without a comment.")}</blockquote>
            <p className="mt-5 text-xs text-muted-foreground">{t("r.completed")} · <Num>{fmtDate(review.createdAt, locale)}</Num></p>
          </article>
        ))}
      </div></div>
    </section>
  );
}

function AudienceCards() {
  const { L, t } = useI18n();
  const cards = [
    { kicker: t("nav.forBusiness"), title: L("مشتريات أوضح. قرارات قابلة للتتبع.", "Clearer procurement. Traceable decisions."), points: [L("صلاحيات للفريق وسياسات موافقة بحسب المبلغ", "Team roles and amount-based approvals"), L("فروع ومراكز تكلفة", "Branches and cost centers"), L("عقود وأوامر شراء LPO وعقود صيانة سنوية", "Contracts, LPOs and annual maintenance contracts")], href: "/business", cta: t("nav.forBusiness"), className: "border-border bg-card" },
    { kicker: t("nav.forProviders"), title: L("فرص تناسب تخصصك", "Opportunities that fit your expertise"), points: [L("طلبات مطابقة لتخصصك ومناطق خدمتك", "Requests matched to your expertise and areas"), L("نافس بعرضك وجودتك، لا بالاتصالات", "Compete on your offer and quality, not cold calls"), L("وفّر المواد من الموردين داخل المنصة", "Source materials from suppliers on the platform")], href: "/providers/join", cta: t("nav.forProviders"), className: "border-teal/25 bg-accent/40" },
    { kicker: t("nav.forSuppliers"), title: L("بضاعتك أمام من يحتاجها", "Your goods in front of real demand"), points: [L("طلبات توريد من الأفراد والشركات ومقدمي الخدمات", "Supply requests from individuals, companies and providers"), L("كتالوج وأسعار كميات ومخازن ومخزون", "Catalog, quantity pricing, warehouses and stock"), L("أوامر وشحن جزئي وفواتير ومرتجعات", "Orders, partial dispatch, invoices and returns")], href: "/suppliers/join", cta: t("nav.forSuppliers"), className: "border-gold/30 bg-gold/5" },
  ];
  return (
    <section className="container py-14 sm:py-20">
      <div className="grid gap-5 lg:grid-cols-3">
        {cards.map((card) => (
          <div key={card.href} className={cn("flex flex-col rounded-2xl border p-6 sm:p-8", card.className)}>
            <p className="kicker mb-3 text-teal">{card.kicker}</p>
            <h2 className="text-xl font-bold text-foreground sm:text-2xl">{card.title}</h2>
            <ul className="my-5 space-y-2.5">{card.points.map((point) => <li key={point} className="flex items-start gap-2.5 text-sm text-muted-foreground"><span className="mt-0.5 grid size-5 shrink-0 place-items-center rounded-full bg-teal/15 text-teal"><Check className="size-3" aria-hidden /></span>{point}</li>)}</ul>
            <div className="mt-auto"><CtaLink href={card.href} className="border-teal/30 bg-card text-teal hover:bg-card/80">{card.cta}</CtaLink></div>
          </div>
        ))}
      </div>
    </section>
  );
}

/** The platform's honest boundaries, kept on the home page in a compact form. */
function ClarityStrip() {
  const { L, t } = useI18n();
  const items = [t("flags.free"), t("m.noFunds"), t("m.noTaxInvoice")];
  return (
    <section className="container pb-14 sm:pb-20">
      <div className="rounded-2xl border border-border bg-sand/40 p-5 sm:p-6 dark:bg-white/[0.03]">
        <div className="mb-4 flex items-center gap-2"><ShieldCheck className="size-5 text-teal" aria-hidden /><h2 className="text-lg font-semibold text-foreground">{L("وضوح من البداية", "Clarity from the start")}</h2></div>
        <ul className="grid gap-3 md:grid-cols-3">{items.map((item) => <li key={item} className="flex items-start gap-2.5 text-sm leading-relaxed text-muted-foreground"><Check className="mt-0.5 size-4 shrink-0 text-teal" aria-hidden />{item}</li>)}</ul>
      </div>
    </section>
  );
}

function FaqTeaser() {
  const { L } = useI18n();
  const faq = trpc.cms.faq.useQuery(undefined, { staleTime: 60_000 });
  if (faq.isError) return <ErrorState error={faq.error} onRetry={() => void faq.refetch()} />;
  if (!faq.data?.length) return null;
  return <div><FaqAccordion entries={faq.data} limit={5} /><TextLink href="/help" className="mt-5">{L("كل الأسئلة والمساعدة", "All questions & help")}</TextLink></div>;
}

function FinalCta() {
  const { L, t } = useI18n();
  return (
    <section className="container pb-14 sm:pb-20">
      <div className="hero-gradient relative overflow-hidden rounded-3xl px-6 py-12 text-center text-white sm:px-12 sm:py-16">
        <div className="relative mx-auto max-w-2xl">
          <h2 className="text-2xl font-bold leading-snug sm:text-4xl sm:leading-snug">{L("جاهز تبدأ؟ انشر طلبك ودع العروض تأتيك", "Ready? Post your request and let the offers come to you")}</h2>
          <p className="mt-4 text-sm leading-relaxed text-slate-300 sm:text-base">{L("دقائق لنشر الطلب، بدون رسوم، وبهوية مخفية حتى تقرر. وإن كنت تقدم خدمات أو تورّد بضائع، انضم لتنافس على الطلبات.", "Minutes to post, no fees, and your identity stays hidden until you decide. If you provide services or supply goods, join to compete for requests.")}</p>
          <div className="mt-8 flex flex-col justify-center gap-3 sm:flex-row"><RequestCta className="bg-teal text-white hover:bg-teal-600 dark:bg-teal dark:text-white dark:hover:bg-teal-600" /><CtaLink href="/providers/join" className="border-white/25 text-white hover:bg-white/10 hover:text-white">{t("nav.forProviders")}</CtaLink><CtaLink href="/suppliers/join" className="border-white/25 text-white hover:bg-white/10 hover:text-white">{t("nav.forSuppliers")}</CtaLink></div>
        </div>
      </div>
    </section>
  );
}

export default function Home() {
  const { t, L } = useI18n();
  const tree = trpc.catalog.tree.useQuery(undefined, { staleTime: 60_000 });
  const categories = (tree.data ?? []) as CategoryNode[];
  const steps = useMemo<Step[]>(() => [
    { title: L("انشر احتياجك", "Post your need"), description: L("صف الخدمة، أضف الموقع والموعد والميزانية إن رغبت، وأكمل الحقول الخاصة بالتصنيف.", "Describe the service, location, timing and optional budget, then complete category-specific fields.") },
    { title: L("استقبل مطابقة خاصة", "Get private matching"), description: L("يطابق النظام مقدمي الخدمات المؤهلين. يرى المشتري عددهم فقط؛ تظهر العروض بأسماء مستعارة.", "The server matches qualified providers. Buyers see counts only; offers appear under aliases.") },
    { title: L("قارن بعروض رسمية", "Compare formal offers"), description: L("عروض أسعار، أو مزاد عكسي، أو عروض مغلقة. قارن الإجمالي والمدة والضمان وفق القواعد.", "Use RFQs, a reverse auction or sealed bids. Compare totals, timelines and warranties under the stated rules.") },
    { title: L("اختر وكشف الهوية", "Choose & reveal identities"), description: L("تختار الأنسب لك، وليس الأرخص بالضرورة. تُكشف هوية الطرفين بينهما فقط بعد الترسية.", "Choose what fits, not necessarily the cheapest. Only the two awarded parties exchange identities.") },
    { title: L("تعاقد ونفّذ بخطوات واضحة", "Contract & deliver"), description: L("عقد أو أمر شراء LPO، ثم مراحل المشروع والتسليم والقبول وإثبات الدفع.", "Use a contract or LPO, then track milestones, delivery, acceptance and payment confirmation.") },
    { title: L("قيّم التجربة", "Review the experience"), description: L("قيّم المعاملة بعد اكتمالها؛ يبقى السجل والمستندات مرتبطة بالطلب.", "Review the completed transaction, with its history and documents linked to the request.") },
  ], [L]);
  return (
    <div>
      <section className="hero-gradient relative overflow-hidden text-white">
        <div className="container relative pb-24 pt-14 sm:pb-28 sm:pt-20 lg:pb-32 lg:pt-24">
          <div className="grid items-center gap-12 lg:grid-cols-[1.15fr_0.85fr] lg:gap-16">
            <div className="min-w-0">
              <div className="mb-5 inline-flex items-center gap-2 rounded-full border border-white/15 bg-white/5 px-3 py-1.5 text-xs text-slate-200"><span className="size-1.5 rounded-full bg-teal-300" aria-hidden />{L("منصة المناقصات العكسية للخدمات في الإمارات", "The reverse-tender marketplace for UAE services")}</div>
              <h1 className="max-w-3xl text-[2rem] font-bold leading-[1.5] tracking-normal sm:text-5xl lg:text-[3.4rem] lg:leading-[1.25] lg:rtl:leading-[1.45]">{t("app.tagline")}</h1>
              <p className="mt-6 max-w-2xl text-base leading-relaxed text-slate-300 sm:text-lg">{L("من إصلاحات المنزل إلى مشتريات شركتك وتوريد المواد: انشر احتياجك، واستقبل عروضاً قابلة للمقارنة من مزودين وموردين مؤهلين، بخصوصية تامة حتى تقرر.", "From home repairs to company procurement and material supply: post your need and receive comparable offers from qualified providers and suppliers, with full privacy until you decide.")}</p>
              <HeroSearch categories={categories} />
              <div className="mt-6 flex flex-col gap-3 sm:flex-row sm:items-center"><RequestCta className="bg-white text-navy hover:bg-slate-100 dark:bg-white dark:text-navy dark:hover:bg-slate-100" /><CtaLink href="/how-it-works" className="border-white/25 text-white hover:bg-white/10 hover:text-white">{t("nav.howItWorks")}</CtaLink></div>
            </div>
            <ComparisonVisual />
          </div>
        </div>
      </section>
      {tree.data && categories.length > 0 && <FactsStrip categories={categories} />}
      <div className="container">
        <section className="py-14 sm:py-20" id="catalog">
          <Heading eyebrow={L("الخدمات", "Services")} title={L("ما الذي تحتاجه اليوم؟", "What do you need today?")} description={L("من الخدمات المنزلية إلى المشتريات والخدمات المتخصصة للشركات.", "From home services to procurement and specialist business services.")} action={<TextLink href="/categories">{L("كتالوج الخدمات كاملاً", "Explore the full catalog")}</TextLink>} />
          {tree.isLoading && <SkeletonRows rows={6} />}
          {tree.isError && <ErrorState error={tree.error} onRetry={() => void tree.refetch()} />}
          {tree.data && categories.length > 0 && <CategoryTiles categories={categories} />}
          {tree.data && !categories.length && <EmptyState title={L("الكتالوج قيد التجهيز", "The catalog is being prepared")} />}
        </section>
      </div>
      <WhyLabbio />
      <CompetitionModes />
      <section className="border-y border-border bg-sand/30 py-14 sm:py-20 dark:bg-white/[0.02]">
        <div className="container"><Heading eyebrow={L("الخطوات", "The steps")} title={t("nav.howItWorks")} description={L("ست خطوات واضحة من نشر الطلب إلى تقييم التجربة.", "Six clear steps from posting your request to reviewing the experience.")} action={<TextLink href="/how-it-works">{t("a.learnMore")}</TextLink>} /><ProcessSteps steps={steps} /></div>
      </section>
      <RecentReviews />
      <AudienceCards />
      <ClarityStrip />
      <section className="container pb-14 sm:pb-20"><div className="mx-auto max-w-3xl"><Heading title={t("nav.faq")} description={L("أسئلة منشورة من مركز المساعدة.", "Published questions from the help center.")} /><FaqTeaser /><Note tone="privacy" className="mt-6"><Link href="/how-it-works" className="font-medium underline underline-offset-4">{L("تعرّف على الخصوصية وطرق المنافسة", "Understand privacy and competition modes")}</Link></Note></div></section>
      <FinalCta />
    </div>
  );
}
