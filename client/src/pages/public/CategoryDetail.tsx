import { useEffect } from "react";
import { Link, useParams } from "wouter";
import { AlertTriangle, FileText, ShieldCheck } from "lucide-react";
import { useI18n } from "@/i18n";
import { trpc } from "@/lib/trpc";
import { CatIcon } from "@/components/app/CatIcon";
import { Note, Num, PageHeader, PageSkeleton, ErrorState, EmptyState, Tag } from "@/components/app/ui";
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from "@/components/ui/accordion";
import { CategoryCrumbs, CategoryFields, RequestCta, ServiceCount, TextLink, categoryServiceCount, type CategoryNode } from "./_shared";

function ServiceTree({ nodes }: { nodes: CategoryNode[] }) {
  const { bi } = useI18n();
  return <ul className="space-y-2.5">{nodes.map((node) => { const children = node.children ?? []; return <li key={node.id}><div className="flex items-center gap-2"><span className="size-1.5 shrink-0 rounded-full bg-teal/60" aria-hidden /><Link href={`/categories/${node.slug}`} className="text-sm text-foreground hover:text-teal">{bi(node)}</Link></div>{children.length > 0 && <div className="mt-2 ms-3 border-s border-border ps-4"><ServiceTree nodes={children} /></div>}</li>; })}</ul>;
}

export default function CategoryDetail() {
  const { slug = "" } = useParams<{ slug: string }>();
  const { t, L, bi, locale } = useI18n();
  const category = trpc.catalog.get.useQuery({ slugOrId: slug }, { retry: false, enabled: Boolean(slug) });
  const data = category.data;
  const name = data ? bi(data) : "";
  useEffect(() => {
    document.title = data ? `${name} | labbio` : `${locale === "ar" ? "الصفحة غير موجودة" : "Page not found"} | labbio`;
    return () => { document.title = locale === "ar" ? "labbio — اطلب ما تحتاجه، ودع المحترفين يتنافسون لخدمتك" : "labbio — Tell us what you need. Let professionals compete for your business."; };
  }, [data, name, locale]);
  if (!slug || (!category.isLoading && !category.isError && data === null)) {
    return <div className="container py-12"><EmptyState title={t("e.notFoundTitle")} hint={L("لم نجد هذا التصنيف أو لم يعد منشوراً. تصفّح الكتالوج لاختيار خدمة أخرى.", "This category was not found or is no longer published. Browse the catalog to choose another service.")} action={<Link href="/categories" className="font-semibold text-teal">{t("nav.categories")}</Link>} /></div>;
  }
  if (category.isLoading) return <div className="container py-10"><PageSkeleton /></div>;
  if (category.isError) return <div className="container py-10"><ErrorState error={category.error} onRetry={() => void category.refetch()} /></div>;
  if (!data) return null;
  const description = locale === "ar" ? data.descriptionAr : data.descriptionEn;
  const regulatedReason = (locale === "ar" ? data.regulatedReason : data.regulatedReason) || L("هذا التصنيف غير متاح للتعاقد حتى تكتمل المراجعة الخاصة به.", "This category is not open for contracting until its review is complete.");
  const inactiveReason = L("هذا التصنيف غير مفعّل حالياً ولا يمكن نشر طلب فيه.", "This category is not currently active; requests cannot be posted here.");
  const disabledReason = data.isRegulated ? regulatedReason : !data.isActive ? inactiveReason : undefined;
  const providerCount = Number.isFinite(data.providerCount) ? data.providerCount : 0;
  const children = (data.children ?? []) as CategoryNode[];
  const hasFileFields = data.fields.some((field) => field.type === "file");
  return (
    <div className="container py-7 sm:py-12">
      <CategoryCrumbs items={data.breadcrumb as CategoryNode[]} currentId={data.id} />
      <PageHeader title={<span className="inline-flex items-center gap-3"><span className="grid size-12 shrink-0 place-items-center rounded-xl bg-accent text-teal"><CatIcon name={data.icon} className="size-6" /></span><span>{name}</span></span>} subtitle={description || L("اختر التفاصيل الخاصة باحتياجك، وقارن العروض على أساس واضح.", "Specify your requirements and compare offers against a clear scope.")} badge={providerCount > 0 ? <Tag tone="teal"><ShieldCheck className="size-3.5" aria-hidden /><Num>{providerCount}</Num> {L("مزود موثق", "verified provider(s)")}</Tag> : undefined} />
      <div className="mb-7 rounded-xl border border-border bg-card px-4 py-3 text-sm text-muted-foreground"><span className="font-medium text-foreground">{providerCount > 0 ? L("المزودون المتخصصون في هذا النطاق:", "Specialists in this area:") : L("حالة المزودين في هذا النطاق:", "Provider availability in this area:")}</span>{" "}{providerCount > 0 ? <><Num>{providerCount}</Num> {L("مزود موثق ونشط ضمن هذا التصنيف وتصنيفاته الفرعية.", "verified, active provider(s) within this category and its subcategories.")}</> : L("لا يوجد مقدمو خدمات موثقون بعد في هذا النطاق.", "No verified providers yet in this area.")}</div>
      {data.isRegulated && <Note tone="warn" className="mb-7" title={L("التصنيف غير مفتوح للتعاقد حتى المراجعة", "Not open for contracting until reviewed")}><p>{regulatedReason}</p><p className="mt-2">{L("لا يمكن نشر طلب تعاقد في هذا التصنيف الآن؛ يمكنك تصفح المعلومات فقط.", "You cannot post a contracting request in this category yet. Catalog information is available for browsing only.")}</p></Note>}
      {!data.isRegulated && !data.isActive && <Note tone="warn" className="mb-7" title={L("التصنيف غير مفعّل", "Category inactive")}>{inactiveReason}</Note>}
      {data.requiresLicense && <Note className="mb-7" icon={<FileText className="size-4" aria-hidden />}><span>{L("يجب أن يحمل مقدمو الخدمات الترخيص اللازم لنشاطهم وتخصصهم.", "Providers must hold the applicable license for their business and specialty.")}</span></Note>}
      <div className="grid items-start gap-7 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="min-w-0 space-y-7">
          <section className="surface p-5 sm:p-6"><div className="mb-4 flex flex-wrap items-center justify-between gap-2"><h2 className="text-xl font-bold text-foreground">{L("خدمات ضمن هذا التصنيف", "Services in this category")}</h2><ServiceCount count={categoryServiceCount({ ...data, children } as CategoryNode)} /></div>
            {children.length ? <Accordion type="multiple" defaultValue={children[0] ? [children[0].id] : []}>{children.map((child) => <AccordionItem key={child.id} value={child.id} className="border-border"><AccordionTrigger className="text-start text-sm font-semibold text-foreground hover:no-underline sm:text-base"><span className="flex flex-wrap items-center gap-2">{bi(child)}<ServiceCount count={child.children.length} />{child.requiresLicense && <Tag tone="neutral">{L("يتطلب ترخيصاً", "License required")}</Tag>}</span></AccordionTrigger><AccordionContent className="ps-1"><ServiceTree nodes={child.children} /><TextLink href={`/categories/${child.slug}`} className="mt-4">{L("تفاصيل هذا التصنيف الفرعي", "View this subcategory")}</TextLink></AccordionContent></AccordionItem>)}</Accordion> : <EmptyState title={L("هذا تصنيف خدمي", "This is a service category")} hint={L("لا توجد تصنيفات فرعية منشورة. تفاصيل الطلب والحقول الخاصة بالخدمة موضحة أدناه.", "No published subcategories. Request details and category-specific fields are shown below.")} />}
          </section>
          <section className="surface p-5 sm:p-6" aria-label={L("معلومات التحقق المطلوبة للطلب", "Information required for a request")}><h2 className="mb-1 text-xl font-bold text-foreground">{L("ما سنطلبه عند نشر طلبك", "What we will ask for")}</h2><p className="mb-5 text-sm leading-relaxed text-muted-foreground">{L("حقول ديناميكية خاصة بهذه الخدمة، مع توضيح ما هو مطلوب وما هو اختياري.", "Dynamic fields specific to this service, with required and optional answers clearly marked.")}</p><CategoryFields fields={data.fields} />
          {hasFileFields && <Note tone="legal" className="mt-4"><AlertTriangle className="size-4" aria-hidden /><span>{L("تُحفظ الملفات في تخزين خاص. فحص البرمجيات الخبيثة غير مهيأ في هذا الإصدار؛ تظهر حالة الفحص بصراحة.", "Files are stored privately. Malware scanning is not configured in this release; scan status is shown honestly.")}</span></Note>}
          </section>
        </div>
        <aside className="surface p-5 sm:p-6 lg:sticky lg:top-24">
          <div className="mb-4 grid size-11 place-items-center rounded-xl bg-accent text-teal"><ShieldCheck className="size-5" aria-hidden /></div>
          <h2 className="text-lg font-bold text-foreground">{L("اطلب في التصنيف الصحيح", "Choose the right category")}</h2>
          <p className="mt-2 mb-5 text-sm leading-relaxed text-muted-foreground">{L("حدّد النطاق والموقع والموعد. يصل طلبك إلى مقدمي الخدمات المؤهلين، دون كشف وسائل الاتصال الخاصة بك.", "Set your scope, location and timing. Eligible providers can access your request without seeing your private contact details.")}</p>
          <RequestCta categoryId={data.id} disabledReason={disabledReason} />
          <div className="mt-6 space-y-3 border-t border-border pt-5"><p className="flex items-start gap-2 text-xs leading-relaxed text-muted-foreground"><ShieldCheck className="mt-0.5 size-4 shrink-0 text-teal" aria-hidden />{t("p.anonymous")}</p><p className="flex items-start gap-2 text-xs leading-relaxed text-muted-foreground"><ShieldCheck className="mt-0.5 size-4 shrink-0 text-teal" aria-hidden />{t("p.notCheapest")}</p><p className="text-xs leading-relaxed text-muted-foreground">{t("flags.free")}</p></div>
          <TextLink href="/how-it-works" className="mt-5">{t("nav.howItWorks")}</TextLink>
        </aside>
      </div>
    </div>
  );
}
