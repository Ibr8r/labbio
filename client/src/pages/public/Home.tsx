import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Link, useLocation } from "wouter";
import { toast } from "sonner";
import { ArrowUpRight, BadgeCheck, Building2, Check, EyeOff, LayoutGrid, Lock, Package, PlusCircle, Search, ShieldCheck, Star, Timer, Wallet, Wrench, type LucideIcon } from "lucide-react";
import { useI18n } from "@/i18n";
import { trpc } from "@/lib/trpc";
import { errMsg, fmtDate } from "@/lib/format";
import { cn } from "@/lib/utils";
import { CatIcon } from "@/components/app/CatIcon";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { EmptyState, ErrorState, Note, Num, SkeletonRows, Spinner } from "@/components/app/ui";
import { SmartRequestBox } from "@/components/smart/SmartRequestBox";
import { useDebounced } from "@/pages/buyer/_shared";
import { FaqAccordion, Heading, ServiceCount, TextLink, categoryServiceCount, type CategoryNode } from "./_shared";

/* ------------------------------------------------------------------ hero */

function Hero() {
  const { L } = useI18n();
  const promises = [L("مسودة قبل التسجيل", "Draft before signing up"), L("هويتك مخفية حتى الترسية", "Identity hidden until award"), L("حرية الاختيار", "Free to choose")];
  return (
    <section className="hero-gradient relative overflow-hidden text-white">
      <div className="container relative pb-24 pt-9 sm:pb-28 sm:pt-14 lg:pb-32 lg:pt-16">
        <div className="mx-auto max-w-3xl text-center">
          <p className="inline-flex items-center gap-2 rounded-full border border-turquoise/25 bg-white/5 px-3 py-1.5 text-xs text-slate-200 sm:text-sm"><span className="size-1.5 rounded-full bg-turquoise" aria-hidden />{L("خدمات وتوريدات في الإمارات السبع", "Services and supplies across the seven emirates")}</p>
          <h1 className="mt-4 text-[2.1rem] font-extrabold leading-[1.35] sm:text-5xl sm:leading-[1.3] lg:text-[3.5rem]">
            <span className="text-white">{L("طلب واحد.", "One request.")}</span> <span className="block text-turquoise sm:inline">{L("عروض متعددة.", "Many offers.")}</span>
          </h1>
          <p className="mx-auto mt-3 max-w-2xl text-base leading-relaxed text-slate-300 sm:mt-4 sm:text-lg">{L("صف احتياجك، وقارن السعر والمدة والضمان. القرار لك.", "Describe what you need, then compare price, timeline and warranty. You decide.")}</p>
        </div>
        <div className="mx-auto mt-6 max-w-3xl sm:mt-8">
          <SmartRequestBox askWho />
          <ul className="mt-4 flex flex-wrap justify-center gap-x-5 gap-y-2 text-xs text-slate-200 sm:text-sm">
            {promises.map((p) => <li key={p} className="inline-flex items-center gap-1.5"><Check className="size-4 text-turquoise" aria-hidden />{p}</li>)}
          </ul>
        </div>
      </div>
    </section>
  );
}

/** The three ways in; each opens the request flow with its type preset. */
function StartCards() {
  const { L } = useI18n();
  const cards: Array<{ href: string; icon: LucideIcon; title: string; body: string }> = [
    { href: "/request?kind=service", icon: Wrench, title: L("طلب خدمة", "Request a service"), body: L("صيانة، تشطيبات وتقنية", "Maintenance, finishing and tech") },
    { href: "/request?kind=supply", icon: Package, title: L("طلب توريد", "Request supplies"), body: L("منتجات ومعدات بالجملة", "Products and equipment in bulk") },
    { href: "/request?kind=procurement", icon: Building2, title: L("مشتريات الشركات", "Company procurement"), body: L("مناقصات وموافقات الفريق", "Tenders and team approvals") },
  ];
  return (
    <section className="container relative z-10 -mt-16 sm:-mt-20" aria-label={L("ابدأ من هنا", "Start here")}>
      <ul className="grid gap-3 sm:grid-cols-3 sm:gap-4">
        {cards.map((c) => (
          <li key={c.href}>
            <Link href={c.href} className="group flex h-full items-center gap-3.5 rounded-2xl border border-border/70 bg-white p-4 shadow-[0_12px_32px_-20px_rgba(11,30,53,0.35)] transition-all hover:-translate-y-0.5 hover:border-teal-brand/40 hover:shadow-[0_16px_36px_-20px_rgba(11,30,53,0.45)] dark:bg-card sm:p-5">
              <span className="grid size-12 shrink-0 place-items-center rounded-xl bg-accent text-teal-brand transition-colors group-hover:bg-teal group-hover:text-white"><c.icon className="size-6" aria-hidden /></span>
              <span className="min-w-0 flex-1">
                <span className="block text-base font-bold text-foreground">{c.title}</span>
                <span className="mt-0.5 block text-sm text-muted-foreground">{c.body}</span>
              </span>
              <ArrowUpRight className="size-4 shrink-0 text-muted-foreground transition-colors group-hover:text-teal rtl:-scale-x-100" aria-hidden />
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

/* ------------------------------------------------------------------ catalog */

/** A dedicated catalog search (separate from the request box): instant suggestions from the real catalog. */
function CatalogSearch() {
  const { L, bi } = useI18n();
  const [, navigate] = useLocation();
  const id = useId();
  const [q, setQ] = useState("");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const dq = useDebounced(q.trim(), 200);
  const res = trpc.catalog.search.useQuery({ q: dq, limit: 7 }, { enabled: dq.length >= 2, staleTime: 60_000 });
  const items = dq.length >= 2 ? res.data ?? [] : [];
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const close = (e: MouseEvent) => { if (box.current && !box.current.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, []);
  useEffect(() => setActive(-1), [dq]);
  const go = (slug: string) => { setOpen(false); navigate(`/categories/${slug}`); };
  return (
    <div ref={box} className="relative max-w-xl">
      <form role="search" onSubmit={(e) => { e.preventDefault(); if (active >= 0 && items[active]) go(items[active].slug); else if (q.trim().length >= 2) navigate(`/categories?q=${encodeURIComponent(q.trim())}`); }}>
        <label htmlFor={`${id}-q`} className="sr-only">{L("ابحث في كتالوج الخدمات", "Search the service catalog")}</label>
        <Search className="pointer-events-none absolute start-3.5 top-3.5 size-5 text-muted-foreground" aria-hidden />
        <Input
          id={`${id}-q`}
          type="search"
          role="combobox"
          aria-expanded={open && items.length > 0}
          aria-controls={`${id}-list`}
          aria-autocomplete="list"
          aria-activedescendant={active >= 0 ? `${id}-o${active}` : undefined}
          value={q}
          onChange={(e) => { setQ(e.target.value); setOpen(true); }}
          onFocus={() => setOpen(true)}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") { e.preventDefault(); setOpen(true); setActive((a) => Math.min(items.length - 1, a + 1)); }
            if (e.key === "ArrowUp") { e.preventDefault(); setActive((a) => Math.max(-1, a - 1)); }
            if (e.key === "Escape") setOpen(false);
          }}
          maxLength={80}
          autoComplete="off"
          placeholder={L("ابحث في الكتالوج: سباكة، تكييف، لابتوب…", "Search the catalog: plumbing, AC, laptops…")}
          className="h-12 rounded-xl bg-card ps-11 text-base"
        />
      </form>
      {open && dq.length >= 2 && (
        <div className="absolute inset-x-0 top-full z-30 mt-1.5 overflow-hidden rounded-xl border border-border bg-popover shadow-lg">
          {res.isFetching && !items.length && <p className="flex items-center gap-2 px-4 py-3 text-sm text-muted-foreground"><Spinner />{L("جارٍ البحث…", "Searching…")}</p>}
          {!res.isFetching && !items.length && <p className="px-4 py-3 text-sm text-muted-foreground">{L("لا توجد خدمة بهذا الاسم. جرّب كلمة أخرى، أو اقترحها علينا.", "No service by that name. Try another word, or suggest it to us.")}</p>}
          <ul id={`${id}-list`} role="listbox" aria-label={L("اقتراحات", "Suggestions")}>
            {items.map((c, i) => (
              <li key={c.id} id={`${id}-o${i}`} role="option" aria-selected={i === active}>
                <button type="button" onMouseEnter={() => setActive(i)} onClick={() => go(c.slug)} className={cn("flex w-full items-center gap-3 px-4 py-2.5 text-start", i === active && "bg-accent")}>
                  <CatIcon name={c.icon} className="size-4 shrink-0 text-teal-brand" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium text-foreground">{bi(c)}</span>
                    <span className="block truncate text-[11px] text-muted-foreground">{c.breadcrumb.slice(0, -1).map((b) => bi(b)).join(" › ")}</span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

/** Suggesting a service the catalog lacks goes to the support team as a ticket (signed-in people). */
function SuggestService() {
  const { L } = useI18n();
  const me = trpc.auth.me.useQuery(undefined, { retry: false, staleTime: 60_000 });
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [details, setDetails] = useState("");
  const create = trpc.support.create.useMutation();
  async function send() {
    try {
      await create.mutateAsync({ subject: L(`اقتراح خدمة: ${name.trim()}`, `Service suggestion: ${name.trim()}`).slice(0, 300), category: "catalog_suggestion", message: details.trim().length >= 10 ? details.trim() : `${name.trim()} — ${details.trim() || L("خدمة غير موجودة في الكتالوج", "A service missing from the catalog")}`, priority: "low" });
      toast.success(L("شكراً، وصل اقتراحك لفريق الكتالوج.", "Thanks, your suggestion reached the catalog team."));
      setOpen(false); setName(""); setDetails("");
    } catch (e) { toast.error(errMsg(e)); }
  }
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className="inline-flex items-center gap-1.5 text-sm font-medium text-teal hover:underline"><PlusCircle className="size-4" aria-hidden />{L("اقترح خدمة غير مدرجة", "Suggest an unlisted service")}</button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{L("اقترح خدمة غير مدرجة", "Suggest an unlisted service")}</DialogTitle>
            <DialogDescription>{L("يراجع فريق الكتالوج الاقتراحات ويضيف ما يناسب. يمكنك أيضاً أن تصف احتياجك في صندوق الطلب الآن.", "The catalog team reviews suggestions. You can also describe your need in the request box right away.")}</DialogDescription>
          </DialogHeader>
          {me.data ? (
            <div className="space-y-3">
              <Input value={name} onChange={(e) => setName(e.target.value.slice(0, 120))} placeholder={L("اسم الخدمة", "Service name")} aria-label={L("اسم الخدمة", "Service name")} />
              <textarea value={details} onChange={(e) => setDetails(e.target.value.slice(0, 1000))} rows={3} placeholder={L("وصف مختصر (اختياري)", "Short description (optional)")} aria-label={L("الوصف", "Description")} className="w-full rounded-md border border-input bg-card px-3 py-2 text-sm" dir="auto" />
              <div className="flex justify-end gap-2"><Button variant="outline" onClick={() => setOpen(false)}>{L("إلغاء", "Cancel")}</Button><Button onClick={() => void send()} disabled={name.trim().length < 3 || create.isPending}>{create.isPending && <Spinner />}{L("إرسال الاقتراح", "Send suggestion")}</Button></div>
            </div>
          ) : (
            <div className="flex flex-wrap gap-2"><Button asChild><Link href={`/login?next=${encodeURIComponent("/#catalog")}`}>{L("سجّل الدخول لإرسال اقتراح", "Sign in to send a suggestion")}</Link></Button><Button asChild variant="outline"><Link href="/request">{L("صف احتياجك بدلاً من ذلك", "Describe your need instead")}</Link></Button></div>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}

function CategoryTiles({ categories }: { categories: CategoryNode[] }) {
  const { L, bi } = useI18n();
  const top = useMemo(() => [...categories].sort((a, b) => categoryServiceCount(b) - categoryServiceCount(a)).slice(0, 7), [categories]);
  return (
    <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
      {top.map((category) => (
        <li key={category.id}>
          <Link href={`/categories/${category.slug}`} className="group surface flex h-full flex-col gap-2.5 p-3.5 transition-all hover:-translate-y-0.5 hover:border-teal-brand/50 hover:shadow-[0_12px_28px_-20px_rgba(11,30,53,0.4)] sm:p-5">
            <span className="grid size-10 place-items-center rounded-xl bg-accent text-teal-brand sm:size-11"><CatIcon name={category.icon} className="size-5" /></span>
            <span className="min-w-0"><span className="block text-sm font-semibold leading-snug text-foreground group-hover:text-teal">{bi(category)}</span><span className="mt-1.5 block"><ServiceCount count={categoryServiceCount(category)} /></span></span>
            <span className="mt-auto inline-flex items-center gap-1 text-xs font-medium text-teal">{L("التفاصيل", "Details")}<ArrowUpRight className="size-3.5 rtl:-scale-x-100" aria-hidden /></span>
          </Link>
        </li>
      ))}
      <li>
        <Link href="/categories" className="group flex h-full flex-col justify-between gap-3 rounded-xl border border-dashed border-teal/40 bg-accent/40 p-3.5 transition-colors hover:border-teal hover:bg-accent sm:p-5">
          <span className="grid size-11 place-items-center rounded-xl bg-teal text-white"><LayoutGrid className="size-5" aria-hidden /></span>
          <span className="flex items-center justify-between gap-2 text-sm font-semibold text-teal"><span>{L("كل التصنيفات", "All categories")} <span className="font-normal text-muted-foreground">(<Num>{categories.length}</Num>)</span></span><ArrowUpRight className="size-4 shrink-0 rtl:-scale-x-100" aria-hidden /></span>
        </Link>
      </li>
    </ul>
  );
}

/* ------------------------------------------------------------------ comparison */



/* ------------------------------------------------------------------ how + trust */

function HowItWorks() {
  const { L } = useI18n();
  const steps = [
    { n: "01", title: L("انشر طلبك", "Post your request"), body: L("صف احتياجك بكلماتك؛ نقترح التصنيف ونسأل فقط عمّا ينقص.", "Describe it in your own words; we suggest the category and only ask what's missing.") },
    { n: "02", title: L("استقبل العروض", "Receive offers"), body: L("يصل طلبك للمزودين الموثّقين المطابقين، وتصلك عروضهم بأسماء مستعارة.", "Matching verified providers get it; their offers arrive under aliases.") },
    { n: "03", title: L("قارن واختر", "Compare and choose"), body: L("السعر والمدة والضمان والتقييم جنباً إلى جنب. تختار الأنسب، لا الأرخص بالضرورة.", "Price, timeline, warranty and rating side by side. Choose the best fit, not necessarily the cheapest.") },
    { n: "04", title: L("تابع التنفيذ", "Follow delivery"), body: L("عقد أو أمر شراء، مراحل وتسليم وقبول، ثم تقييم التجربة.", "Contract or LPO, milestones, delivery and acceptance, then a review.") },
  ];
  return (
    <section className="border-y border-border bg-white py-10 dark:bg-card sm:py-16" aria-labelledby="how-h">
      <div className="container">
        <Heading eyebrow={L("الخطوات", "The steps")} title={<span id="how-h">{L("كيف تعمل المنصة", "How it works")}</span>} action={<TextLink href="/how-it-works">{L("التفاصيل الكاملة", "Full details")}</TextLink>} />
        <ol className="-mx-4 flex snap-x snap-mandatory gap-3 overflow-x-auto px-4 pb-2 sm:mx-0 sm:grid sm:grid-cols-2 sm:gap-4 sm:overflow-visible sm:px-0 sm:pb-0 lg:grid-cols-4" data-testid="home-steps">
          {steps.map((s) => (
            <li key={s.n} className="relative w-[78%] shrink-0 snap-start rounded-2xl border border-border bg-background p-5 sm:w-auto">
              <span className="text-2xl font-extrabold text-teal dark:text-turquoise sm:text-3xl" aria-hidden>{s.n}</span>
              <h3 className="mt-2 text-base font-bold text-foreground sm:mt-3">{s.title}</h3>
              <p className="mt-1.5 text-sm leading-relaxed text-muted-foreground">{s.body}</p>
            </li>
          ))}
        </ol>
      </div>
    </section>
  );
}


/** One line of the promises that matter most; the full explanation is on /how-it-works#trust. */
function TrustStrip() {
  const { L } = useI18n();
  const items: Array<{ icon: LucideIcon; text: string }> = [
    { icon: EyeOff, text: L("اسمك ورقمك مخفيان حتى الترسية", "Your name and number stay hidden until award") },
    { icon: BadgeCheck, text: L("القرار لك، ولا إلزام بالأرخص", "You decide; no obligation to take the cheapest") },
    { icon: ShieldCheck, text: L("مزودون موثّقون برخصهم", "Providers verified by licence") },
    { icon: Wallet, text: L("لا نحتفظ بأموالك", "We never hold your money") },
  ];
  return (
    <section className="py-10 sm:py-14" aria-labelledby="trust-strip-h" data-testid="trust-strip">
      <div className="container">
        <div className="mb-4 flex flex-wrap items-end justify-between gap-2"><h2 id="trust-strip-h" className="text-xl font-bold text-foreground sm:text-2xl">{L("واضح من البداية", "Clear from the start")}</h2><TextLink href="/how-it-works#trust">{L("كيف نحمي خصوصيتك وكم تدفع", "How we protect you and what it costs")}</TextLink></div>
        <ul className="grid grid-cols-2 gap-2.5 lg:grid-cols-4">
          {items.map((it) => (
            <li key={it.text} className="flex items-center gap-2.5 rounded-xl border border-border bg-card p-3 text-sm leading-snug text-foreground sm:p-4">
              <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-accent text-teal-brand"><it.icon className="size-4" aria-hidden /></span>{it.text}
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}

function RecentReviews() {
  const { L, t, locale } = useI18n();
  const reviews = trpc.cms.recentReviews.useQuery(undefined, { staleTime: 60_000 });
  if (reviews.isError) return <div className="container py-10"><ErrorState error={reviews.error} onRetry={() => void reviews.refetch()} /></div>;
  if (!reviews.data?.length) return null; // real, published reviews only; nothing shown otherwise
  return (
    <section className="pb-14 sm:pb-20">
      <div className="container"><Heading eyebrow={L("تجارب حقيقية", "Real experiences")} title={L("تقييمات من مشاريع مكتملة", "Reviews from completed projects")} description={L("تقييمات منشورة فقط، مرتبطة بمشاريع مكتملة، دون أسماء أصحابها.", "Only published reviews linked to completed projects, without reviewers' names.")} />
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


function FaqTeaser() {
  const { L } = useI18n();
  const faq = trpc.cms.faq.useQuery(undefined, { staleTime: 60_000 });
  if (faq.isError) return <ErrorState error={faq.error} onRetry={() => void faq.refetch()} />;
  if (!faq.data?.length) return null;
  return <div><FaqAccordion entries={faq.data} limit={4} /><TextLink href="/help" className="mt-5">{L("كل الأسئلة والمساعدة", "All questions & help")}</TextLink></div>;
}

export default function Home() {
  const { L, t } = useI18n();
  const tree = trpc.catalog.tree.useQuery(undefined, { staleTime: 60_000 });
  const categories = (tree.data ?? []) as CategoryNode[];
  return (
    <div>
      <Hero />
      <StartCards />
      <div className="container">
        <section className="py-10 sm:py-16" id="catalog" aria-labelledby="catalog-h">
          <Heading eyebrow={L("الكتالوج", "Catalog")} title={<span id="catalog-h">{L("تصفّح الخدمات", "Browse services")}</span>} description={L("كل التصنيفات من الكتالوج الفعلي، مع عدد الخدمات في كل منها.", "Every category from the live catalog, with the number of services in each.")} />
          <div className="mb-6 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between"><div className="w-full max-w-xl"><CatalogSearch /></div><SuggestService /></div>
          {tree.isLoading && <SkeletonRows rows={4} />}
          {tree.isError && <ErrorState error={tree.error} onRetry={() => void tree.refetch()} />}
          {tree.data && categories.length > 0 && <CategoryTiles categories={categories} />}
          {tree.data && !categories.length && <EmptyState title={L("الكتالوج قيد التجهيز", "The catalog is being prepared")} />}
        </section>
      </div>
      <HowItWorks />
      <TrustStrip />
      <RecentReviews />
      <section className="container py-10 sm:py-14"><div className="mx-auto max-w-3xl"><Heading title={t("nav.faq")} description={L("أسئلة منشورة من مركز المساعدة.", "Published questions from the help center.")} /><FaqTeaser /><Note tone="privacy" className="mt-6"><span className="inline-flex items-center gap-1.5"><Lock className="size-3.5" aria-hidden /><Link href="/how-it-works" className="font-medium underline underline-offset-4">{L("تعرّف على الخصوصية وطرق المنافسة", "Understand privacy and competition modes")}</Link></span></Note></div></section>
      <section className="container pb-16 sm:pb-20">
        <div className="hero-gradient relative overflow-hidden rounded-3xl px-6 py-10 text-center text-white sm:px-12 sm:py-14">
          <h2 className="text-2xl font-bold sm:text-3xl">{L("جاهز؟ صف احتياجك الآن", "Ready? Describe what you need")}</h2>
          <p className="mx-auto mt-3 max-w-xl text-sm text-slate-300 sm:text-base">{L("المسودة تبقى على جهازك حتى تقرر النشر.", "The draft stays on your device until you decide to publish.")}</p>
          <div className="mt-6 flex flex-col justify-center gap-3 sm:flex-row">
            <Button asChild size="lg" className="bg-white text-navy hover:bg-slate-100"><Link href="/request"><Timer className="size-4" aria-hidden />{L("ابدأ طلبك", "Start your request")}</Link></Button>
            <Button asChild size="lg" variant="outline" className="border-white/30 bg-transparent text-white hover:bg-white/10 hover:text-white"><Link href="/providers/join">{t("nav.forProviders")}</Link></Button>
          </div>
          <p className="mt-5 flex flex-wrap justify-center gap-x-5 gap-y-2 text-sm text-slate-300" data-testid="home-paths">
            <Link href="/suppliers/join" className="underline-offset-4 hover:text-white hover:underline">{L("انضم كمورد أو تاجر", "Join as a supplier")}</Link>
            <Link href="/business" className="underline-offset-4 hover:text-white hover:underline">{L("للشركات: مناقصات وموافقات", "For business: tenders and approvals")}</Link>
            <Link href="/how-it-works" className="underline-offset-4 hover:text-white hover:underline">{L("كيف تعمل المنصة", "How it works")}</Link>
          </p>
        </div>
      </section>
    </div>
  );
}
