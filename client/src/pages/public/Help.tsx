import { Link } from "wouter";
import { ArrowUpRight, FileText, HelpCircle, MessageSquare } from "lucide-react";
import { useI18n } from "@/i18n";
import { trpc } from "@/lib/trpc";
import { signInMethodsText, useSignInMethods } from "@/lib/signInMethods";
import { EmptyState, ErrorState, Note, PageHeader, SkeletonRows, Tag } from "@/components/app/ui";
import { FaqAccordion, SessionLink } from "./_shared";

export default function Help() {
  const { t, L, locale } = useI18n();
  const faq = trpc.cms.faq.useQuery(undefined, { staleTime: 60_000 });
  const pages = trpc.cms.pages.useQuery(undefined, { staleTime: 60_000 });
  const methods = useSignInMethods();
  const policyPages = (pages.data ?? []).filter((page) => page.kind === "help" || page.kind === "policy");
  return (
    <div className="container py-8 sm:py-12">
      <PageHeader title={L("كيف يمكننا مساعدتك؟", "How can we help?")} subtitle={L("إجابات واضحة، ودليل للسياسات، ومسار دعم متصل بحسابك وطلباتك.", "Clear answers, policy guidance and support connected to your account and requests.")} badge={<Tag tone="teal">{t("nav.help")}</Tag>} actions={<SessionLink next="/app/support" size="lg"><MessageSquare className="size-4" aria-hidden />{t("nav.support")}</SessionLink>} />
      <div className="mb-12 grid items-start gap-7 lg:grid-cols-[minmax(0,1fr)_18rem] lg:gap-10">
        <section aria-label={t("nav.faq")}>
          <div className="mb-5 flex items-center gap-3"><HelpCircle className="size-5 text-teal" aria-hidden /><h2 className="text-xl font-bold text-foreground sm:text-2xl">{t("nav.faq")}</h2></div>
          {faq.isLoading && <SkeletonRows rows={6} />}
          {faq.isError && <ErrorState error={faq.error} onRetry={() => void faq.refetch()} />}
          {faq.data && !faq.data.length && <EmptyState title={L("لا توجد أسئلة منشورة بعد", "No published questions yet")} hint={L("يمكنك فتح تذكرة دعم أو قراءة السياسات بجانب هذه الصفحة.", "Open a support ticket or read the policies alongside this page.")} />}
          {faq.data && faq.data.length > 0 && <FaqAccordion entries={faq.data} />}
        </section>
        <aside className="surface p-6 lg:sticky lg:top-24"><div className="mb-4 grid size-10 place-items-center rounded-xl bg-accent text-teal"><MessageSquare className="size-5" aria-hidden /></div><h2 className="text-lg font-bold text-foreground">{L("تحتاج توضيحاً لطلبك؟", "Need help with a request?")}</h2><p className="mt-2 mb-5 text-sm leading-relaxed text-muted-foreground">{L("افتح تذكرة دعم من حسابك. يمكنك ربطها بالطلب أو المشروع ذي الصلة، ومتابعة المحادثة في سجل واحد.", "Open a support ticket from your account. Link it to the relevant request or project and follow the conversation in one place.")}</p><SessionLink next="/app/support" className="w-full"><MessageSquare className="size-4" aria-hidden />{t("nav.support")}</SessionLink><p className="mt-3 text-xs text-muted-foreground">{L("سجّل الدخول أولاً إن لم يكن لديك حساب جارٍ. لا تشارك كلمات المرور في التذاكر.", "Sign in first if you do not have an active account. Never share passwords in tickets.")}</p><Link href="/how-it-works" className="mt-5 inline-flex items-center gap-1.5 text-sm font-semibold text-teal">{t("nav.howItWorks")}<ArrowUpRight className="size-4 rtl:rotate-180" aria-hidden /></Link></aside>
      </div>
      <section aria-label={L("دليل المساعدة والسياسات", "Help and policy guides")}>
        <div className="mb-5"><p className="kicker mb-2">{L("دليل المنصة", "Platform guides")}</p><h2 className="text-2xl font-bold text-foreground">{L("مساعدة وسياسات واضحة", "Clear guidance & policies")}</h2><p className="mt-2 text-sm text-muted-foreground">{L("اقرأ التفاصيل بحسب الموضوع. النصوص القانونية الأولية تحتاج مراجعة متخصصة قبل اعتمادها.", "Read the details by topic. Initial legal texts need professional review before adoption.")}</p></div>
        {pages.isLoading && <SkeletonRows rows={4} />}
        {pages.isError && <ErrorState error={pages.error} onRetry={() => void pages.refetch()} />}
        {pages.data && !policyPages.length && <EmptyState title={L("لا توجد أدلة منشورة بعد", "No published guides yet")} />}
        <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">{policyPages.map((page) => <Link key={page.slug} href={`/page/${page.slug}`} className="group surface flex items-start gap-3 p-5 hover:border-teal/40 hover:bg-accent/20"><FileText className="mt-0.5 size-5 shrink-0 text-teal" aria-hidden /><div className="min-w-0 flex-1"><h3 className="text-sm font-semibold text-foreground group-hover:text-teal">{locale === "ar" ? page.titleAr : page.titleEn}</h3><div className="mt-2 flex flex-wrap items-center gap-2"><span className="text-xs text-muted-foreground">{page.kind === "help" ? L("دليل استخدام", "Usage guide") : L("سياسة منصة", "Platform policy")}</span>{page.needsLegalReview && <Tag tone="amber" className="whitespace-normal text-start">{t("legal.draft")}</Tag>}</div></div><ArrowUpRight className="mt-0.5 size-4 shrink-0 text-muted-foreground rtl:rotate-180" aria-hidden /></Link>)}</div>
      </section>
      <Note className="mt-8" tone="legal">{L("هذه المنصة وسيط رقمي ولا تقدم مشورة قانونية أو تحكماً قضائياً. تظهر الميزات غير المهيأة بحالتها الحقيقية.", "This is a digital intermediary, not a legal adviser or court. Features that are not set up show their actual status.")} {signInMethodsText(L, methods)}</Note>
    </div>
  );
}
