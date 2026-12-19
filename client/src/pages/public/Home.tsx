import { useMemo, useState } from "react";
import { Link, useLocation } from "wouter";
import { ShieldCheck, Star } from "lucide-react";
import { useI18n } from "@/i18n";
import { trpc } from "@/lib/trpc";
import { fmtDate } from "@/lib/format";
import { EmptyState, ErrorState, Note, Num, SkeletonRows } from "@/components/app/ui";
import { CategoryGrid, CategorySearch, CtaLink, FaqAccordion, Heading, HonestyPanel, ProcessSteps, RequestCta, TextLink, type CategoryNode, type Step } from "./_shared";

function ComparisonVisual() {
  const { L } = useI18n();
  const aliases = [L("المزود أ", "Provider A"), L("المزود ب", "Provider B"), L("المزود ج", "Provider C")];
  return (
    <div className="relative mx-auto w-full max-w-md lg:ms-4" aria-label={L("مقارنة توضيحية لعروض مجهولة الهوية", "Illustrative comparison of anonymous offers")}>
      <div className="pointer-events-none absolute -inset-8 rounded-[2rem] bg-teal/10 blur-3xl" aria-hidden />
      <div className="pointer-events-none absolute -bottom-5 -end-5 size-32 rounded-full border border-gold/30" aria-hidden />
      <div className="relative rounded-2xl border border-white/10 bg-white/[0.06] p-4 shadow-2xl backdrop-blur-sm sm:p-5">
        <div className="mb-4 flex items-center justify-between gap-3"><p className="text-sm font-semibold text-white">{L("قارن ما يهمك", "Compare what matters")}</p><span className="rounded-full bg-white/5 px-2.5 py-1 text-[10px] text-slate-300">{L("مقارنة توضيحية", "Illustrative comparison")}</span></div>
        <div className="mb-2 grid grid-cols-3 gap-2">{aliases.map((alias, index) => <div key={alias} className="rounded-t-lg bg-white/[0.04] px-2 py-3 text-center"><div className="mx-auto mb-2 grid size-8 place-items-center rounded-full border border-teal/30 bg-teal/10 text-xs font-bold text-teal-100"><Num>{index + 1}</Num></div><p className="truncate text-[11px] text-slate-200">{alias}</p></div>)}</div>
        <div className="space-y-2">
          {[L("السعر الإجمالي", "Total offer"), L("المدة والضمان", "Timeline & warranty"), L("النطاق والتفاصيل", "Scope & details")].map((label, row) => (
            <div key={label} className="rounded-lg border border-white/5 bg-navy-900/40 px-3 py-3"><p className="mb-2 text-[11px] text-slate-300">{label}</p><div className="grid grid-cols-3 gap-2">{[0, 1, 2].map((column) => <span key={column} className="h-1.5 rounded-full bg-gradient-to-r from-teal/30 to-teal/70" style={{ opacity: 0.55 + row * 0.15 }} aria-hidden />)}</div></div>
          ))}
        </div>
        <div className="mt-4 flex items-center justify-between gap-3 border-t border-white/10 pt-4"><div><ShieldCheck className="mb-1 size-4 text-teal-300" aria-hidden /><p className="text-xs font-medium text-white">{L("هوية مخفية حتى الترسية", "Identity hidden until award")}</p><p className="mt-1 text-[10px] text-slate-400">{L("قرار المشتري، لا ترسية آلية", "Buyer decides; no automatic award")}</p></div><span className="grid size-10 shrink-0 place-items-center rounded-full border-2 border-teal bg-teal/10" aria-hidden><span className="size-2 rounded-full bg-teal" /></span></div>
      </div>
    </div>
  );
}

function RecentReviews() {
  const { L, t, locale } = useI18n();
  const reviews = trpc.cms.recentReviews.useQuery(undefined, { staleTime: 60_000 });
  if (reviews.isError) return <div className="container py-10"><ErrorState error={reviews.error} onRetry={() => void reviews.refetch()} /></div>;
  if (!reviews.data?.length) return null;
  return (
    <section className="py-14 sm:py-20">
      <div className="container"><Heading title={L("تجارب من مشاريع مكتملة", "Experiences from completed projects")} description={L("تقييمات منشورة فقط، مرتبطة بمشاريع مكتملة. لا تُعرض أسماء أصحابها.", "Only published reviews linked to completed projects. Reviewers' names are not shown.")} />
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

function FaqTeaser() {
  const { L } = useI18n();
  const faq = trpc.cms.faq.useQuery(undefined, { staleTime: 60_000 });
  if (faq.isError) return <ErrorState error={faq.error} onRetry={() => void faq.refetch()} />;
  if (!faq.data?.length) return null;
  return <div><FaqAccordion entries={faq.data} limit={5} /><TextLink href="/help" className="mt-5">{L("كل الأسئلة والمساعدة", "All questions & help")}</TextLink></div>;
}

export default function Home() {
  const { t, L } = useI18n();
  const [, navigate] = useLocation();
  const [search, setSearch] = useState("");
  const tree = trpc.catalog.tree.useQuery(undefined, { staleTime: 60_000 });
  const categories = (tree.data ?? []) as CategoryNode[];
  const steps = useMemo<Step[]>(() => [
    { title: L("انشر احتياجك", "Post your need"), description: L("صف الخدمة، أضف الموقع والموعد والميزانية إن رغبت، وأكمل الحقول الخاصة بالتصنيف.", "Describe the service, location, timing and optional budget, then complete category-specific fields.") },
    { title: L("استقبل مطابقة خاصة", "Get private matching"), description: L("يطابق النظام مقدمو الخدمات المؤهلين. يرى المشتري عددهم فقط؛ تظهر العروض بأسماء مستعارة.", "The server matches qualified providers. Buyers see counts only; offers appear under aliases.") },
    { title: L("قارن بعروض رسمية", "Compare formal offers"), description: L("عروض أسعار، أو مزاد عكسي، أو عروض مغلقة. قارن الإجمالي والمدة والضمان وفق القواعد.", "Use RFQs, a reverse auction or sealed bids. Compare totals, timelines and warranties under the stated rules.") },
    { title: L("اختر وكشف الهوية", "Choose & reveal identities"), description: L("تختار الأنسب لك، وليس الأرخص بالضرورة. تُكشف هوية الطرفين بينهما فقط بعد الترسية.", "Choose what fits, not necessarily the cheapest. Only the two awarded parties exchange identities.") },
    { title: L("تعاقد ونفّذ بخطوات واضحة", "Contract & deliver"), description: L("عقد أو أمر شراء LPO، ثم مراحل المشروع والتسليم والقبول وإثبات الدفع.", "Use a contract or LPO, then track milestones, delivery, acceptance and payment confirmation.") },
    { title: L("قيّم التجربة", "Review the experience"), description: L("قيّم المعاملة بعد اكتمالها؛ يبقى السجل والمستندات مرتبطة بالطلب.", "Review the completed transaction, with its history and documents linked to the request.") },
  ], [L]);
  function submitSearch() { if (search.trim().length >= 2) navigate(`/categories?q=${encodeURIComponent(search.trim())}`); }
  return (
    <div>
      <section className="hero-gradient relative overflow-hidden text-white">
        <div className="container relative py-14 sm:py-20 lg:py-24">
          <div className="grid items-center gap-12 lg:grid-cols-[1.15fr_0.85fr] lg:gap-16">
            <div className="min-w-0">
              <div className="mb-5 inline-flex items-center gap-2 rounded-full border border-white/15 bg-white/5 px-3 py-1.5 text-xs text-slate-200"><span className="size-1.5 rounded-full bg-teal-300" aria-hidden />{L("للأفراد والشركات ومقدمي الخدمات", "For individuals, businesses & providers")}</div>
              <h1 className="max-w-3xl text-[2rem] font-bold leading-[1.5] tracking-normal sm:text-5xl lg:text-[3.65rem] lg:leading-[1.22] lg:rtl:leading-[1.45]">{t("app.tagline")}</h1>
              <p className="mt-6 max-w-2xl text-base leading-relaxed text-slate-300 sm:text-lg">{L("من إصلاحات المنزل إلى مشتريات شركتك: ابدأ باحتياجك، واستقبل عروضاً قابلة للمقارنة. تحكّم في القرار، بخصوصية من البداية.", "From home repairs to company procurement: start with your need and receive comparable offers. Stay in control of the decision, with privacy from the start.")}</p>
              <div className="mt-8 flex flex-col gap-3 sm:flex-row"><RequestCta className="bg-teal text-white hover:bg-teal-600 dark:bg-teal dark:text-white dark:hover:bg-teal-600" /><CtaLink href="/how-it-works" className="border-white/25 text-white hover:bg-white/10 hover:text-white">{t("nav.howItWorks")}</CtaLink></div>
              <p className="mt-5 flex items-center gap-2 text-xs text-slate-400"><ShieldCheck className="size-4 shrink-0 text-teal-300" aria-hidden />{t("flags.free")}</p>
            </div>
            <ComparisonVisual />
          </div>
        </div>
      </section>
      <div className="container">
        <section className="pb-14 sm:pb-20" id="catalog">
          <Heading title={L("ما الذي تحتاجه اليوم؟", "What do you need today?")} description={L("استكشف التصنيفات من الخدمات المنزلية إلى المشتريات والخدمات المتخصصة.", "Explore categories from home services to procurement and specialist services.")} action={<TextLink href="/categories">{L("كتالوج الخدمات كاملاً", "Explore the full catalog")}</TextLink>} />
          <div className="surface mb-6 p-4 sm:p-5"><CategorySearch value={search} onChange={setSearch} onSubmit={submitSearch} /></div>
          {tree.isLoading && <SkeletonRows rows={6} />}
          {tree.isError && <ErrorState error={tree.error} onRetry={() => void tree.refetch()} />}
          {tree.data && <CategoryGrid categories={categories} />}
          {tree.data && !categories.length && <EmptyState title={L("الكتالوج قيد التجهيز", "The catalog is being prepared")} />}
        </section>
      </div>
      <RecentReviews />
      <div className="container">
        <section className="border-t border-border py-14 sm:py-20"><Heading title={t("nav.howItWorks")} description={L("ست خطوات واضحة من نشر الطلب إلى تقييم التجربة.", "Six clear steps from posting your request to reviewing the experience.")} action={<TextLink href="/how-it-works">{t("a.learnMore")}</TextLink>} /><ProcessSteps steps={steps} /></section>
        <HonestyPanel />
      </div>
      <section className="container">
        <div className="grid gap-5 lg:grid-cols-2">
          <div className="rounded-2xl border border-border bg-sand/70 p-6 sm:p-8 dark:bg-white/[0.03]"><p className="kicker mb-3 text-teal">{t("nav.forBusiness")}</p><h2 className="text-2xl font-bold text-foreground">{L("مشتريات أوضح. قرارات قابلة للتتبع.", "Clearer procurement. Traceable decisions.")}</h2><p className="my-4 max-w-xl text-sm leading-relaxed text-muted-foreground">{L("صلاحيات للفريق، سياسات موافقة بحسب المبلغ، فروع ومراكز تكلفة، وعقود أوامر شراء LPO.", "Team roles, amount-based approval policies, branches and cost centers, contracts and LPOs.")}</p><CtaLink href="/business" className="border-navy/20 text-navy hover:bg-navy/5 dark:border-border dark:text-foreground">{t("nav.forBusiness")}</CtaLink></div>
          <div className="rounded-2xl border border-teal/25 bg-accent/45 p-6 sm:p-8"><p className="kicker mb-3 text-teal">{t("nav.forProviders")}</p><h2 className="text-2xl font-bold text-foreground">{L("فرص تناسب تخصصك", "Opportunities that fit your expertise")}</h2><p className="my-4 max-w-xl text-sm leading-relaxed text-muted-foreground">{L("أنشئ ملفك، وثّق نشاطك، وقدّم عروضاً على الطلبات التي تتوافق مع تخصصاتك ومناطق خدمتك.", "Create your profile, verify your business and submit offers for requests matching your expertise and service areas.")}</p><CtaLink href="/providers/join" className="border-teal/30 bg-card text-teal hover:bg-card/80">{t("nav.forProviders")}</CtaLink></div>
        </div>
        <section className="py-14 sm:py-20"><div className="mx-auto max-w-3xl"><Heading title={t("nav.faq")} description={L("أسئلة منشورة من مركز المساعدة.", "Published questions from the help center.")} /><FaqTeaser /><Note tone="privacy" className="mt-6"><Link href="/how-it-works" className="font-medium underline underline-offset-4">{L("تعرّف على الخصوصية وطرق المنافسة", "Understand privacy and competition modes")}</Link></Note></div></section>
      </section>
    </div>
  );
}
