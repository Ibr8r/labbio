import { useEffect } from "react";
import { Link, useParams } from "wouter";
import { FileText, ShieldAlert } from "lucide-react";
import { useI18n } from "@/i18n";
import { trpc } from "@/lib/trpc";
import { fmtDate } from "@/lib/format";
import { ErrorState, Note, Num, PageHeader, PageSkeleton, Tag } from "@/components/app/ui";
import { NotFoundView, SafeArticle, TextLink } from "./_shared";

export default function CmsPage() {
  const { slug = "" } = useParams<{ slug: string }>();
  const { L, locale } = useI18n();
  const page = trpc.cms.page.useQuery({ slug }, { retry: false, enabled: Boolean(slug) });
  const pages = trpc.cms.pages.useQuery(undefined, { staleTime: 5 * 60_000 });
  const data = page.data;
  const title = data ? locale === "ar" ? data.titleAr : data.titleEn : "";
  useEffect(() => {
    document.title = data ? `${title} | LabiBid` : `${locale === "ar" ? "الصفحة غير موجودة" : "Page not found"} | LabiBid`;
    return () => { document.title = locale === "ar" ? "لبيبد — اطلب ما تحتاجه، ودع المحترفين يتنافسون لخدمتك" : "LabiBid — Tell us what you need. Let professionals compete for your business."; };
  }, [data, title, locale]);
  if (!slug || (!page.isLoading && !page.isError && data === null)) return <div className="container"><NotFoundView /></div>;
  if (page.isLoading) return <div className="container py-10"><PageSkeleton /></div>;
  if (page.isError) return <div className="container py-10"><ErrorState error={page.error} onRetry={() => void page.refetch()} /></div>;
  if (!data) return <div className="container"><NotFoundView /></div>;
  const kind = data.kind === "help" ? L("دليل استخدام", "Usage guide") : data.kind === "policy" ? L("سياسة منصة", "Platform policy") : data.kind === "legal" ? L("نص قانوني", "Legal text") : data.kind === "faq" ? L("أسئلة وأجوبة", "Questions & answers") : L("معلومات المنصة", "Platform information");
  const body = locale === "ar" ? data.bodyAr : data.bodyEn;
  return (
    <div className="container py-8 sm:py-12">
      <div className="mx-auto max-w-4xl">
        <TextLink href="/help" className="mb-5">{L("مركز المساعدة", "Help center")}</TextLink>
        <PageHeader title={title} subtitle={<span>{kind} <span aria-hidden>·</span> {L("آخر تحديث:", "Last updated:")} <Num>{fmtDate(data.updatedAt, locale)}</Num></span>} badge={<Tag tone="teal"><FileText className="size-3.5" aria-hidden />{kind}</Tag>} />
        {data.needsLegalReview && <Note tone="warn" className="mb-7" icon={<ShieldAlert className="size-4" aria-hidden />} title={L("مسودة نص قانوني — تحتاج مراجعة متخصصة", "Draft legal text — needs professional review")}><p>{L("هذه الصفحة مبدئية ولا تمثل اعتماداً قانونياً أو امتثالاً مكتملاً. لا يُعتمد عليها كبديل للمشورة القانونية المتخصصة.", "This initial page is not legal approval or completed compliance. It is not a substitute for professional legal advice.")}</p></Note>}
        <article className="surface p-5 text-base sm:p-9"><SafeArticle body={body} className="text-sm sm:text-base" />{data.needsLegalReview && <div className="mt-8 border-t border-border pt-5 text-xs text-muted-foreground">{L("النص القانوني المبدئي يحتاج مراجعة متخصصة قبل النشر النهائي.", "Initial legal text needs professional review before final publication.")}</div>}</article>
        {(data.kind === "legal" || data.kind === "policy") && (pages.data?.length ?? 0) > 0 && <nav aria-label={L("السياسات والنصوص القانونية", "Policies and legal texts")} className="surface mt-7 p-5 sm:p-6" data-testid="policy-index">
          <h2 className="mb-1 text-base font-semibold">{L("السياسات والنصوص القانونية", "Policies and legal texts")}</h2>
          <p className="mb-4 text-xs text-muted-foreground">{L("الصفحات الموسومة «مسودة» نصوص مبدئية لم تُعتمد قانونياً بعد.", "Pages marked “Draft” are initial texts that have not been legally approved yet.")}</p>
          {(["legal", "policy"] as const).map((k) => { const group = pages.data!.filter((p) => p.kind === k).sort((a, b) => a.sortOrder - b.sortOrder); return group.length ? <div key={k} className="mb-4 last:mb-0">
            <p className="mb-2 text-xs font-semibold text-muted-foreground">{k === "legal" ? L("نصوص قانونية", "Legal texts") : L("سياسات المنصة", "Platform policies")}</p>
            <ul className="grid gap-2 sm:grid-cols-2">{group.map((p) => <li key={p.slug}>{p.slug === data.slug ? <span aria-current="page" className="flex items-center justify-between gap-2 rounded-lg border border-teal bg-teal/5 px-3 py-2 text-sm font-semibold">{locale === "ar" ? p.titleAr : p.titleEn}{p.needsLegalReview && <Tag tone="amber">{L("مسودة", "Draft")}</Tag>}</span> : <Link href={`/page/${p.slug}`} className="flex items-center justify-between gap-2 rounded-lg border border-border px-3 py-2 text-sm hover:border-teal hover:text-teal">{locale === "ar" ? p.titleAr : p.titleEn}{p.needsLegalReview && <Tag tone="amber">{L("مسودة", "Draft")}</Tag>}</Link>}</li>)}</ul>
          </div> : null; })}
        </nav>}
        <div className="mt-7 flex flex-wrap gap-6 border-t border-border pt-6"><TextLink href="/help">{L("المساعدة والسياسات", "Help & policies")}</TextLink><TextLink href="/categories">{L("كتالوج الخدمات", "Services catalog")}</TextLink><TextLink href="/">{L("العودة للرئيسية", "Back to home")}</TextLink></div>
      </div>
    </div>
  );
}
