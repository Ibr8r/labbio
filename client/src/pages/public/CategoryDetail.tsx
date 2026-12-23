import { useEffect } from "react";
import { Link, useParams } from "wouter";
import { AlertTriangle, FileText, MapPin, ShieldCheck } from "lucide-react";
import { findPlace, servicePagePath } from "@shared/places";
import { cn } from "@/lib/utils";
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
  const { slug = "", place: placeKey } = useParams<{ slug: string; place?: string }>();
  const { t, L, bi, locale } = useI18n();
  // /categories/<service>/<emirate>: the same service page, for one emirate
  const badPlace = Boolean(placeKey) && !findPlace(placeKey);
  const category = trpc.catalog.get.useQuery({ slugOrId: slug, ...(placeKey ? { emirate: placeKey } : {}) }, { retry: false, enabled: Boolean(slug) && !badPlace });
  const data = category.data;
  const place = data?.place ?? null;
  const placeName = place ? bi(place) : "";
  const name = data ? bi(data) : "";
  const heading = place ? L(`${name} في ${placeName}`, `${name} in ${placeName}`) : name;
  useEffect(() => {
    document.title = data ? `${heading} | LabiBid` : `${locale === "ar" ? "الصفحة غير موجودة" : "Page not found"} | LabiBid`;
    return () => { document.title = locale === "ar" ? "لبيبد — اطلب ما تحتاجه، ودع المحترفين يتنافسون لخدمتك" : "LabiBid — Tell us what you need. Let professionals compete for your business."; };
  }, [data, heading, locale]);
  if (!slug || badPlace || (!category.isLoading && !category.isError && data === null)) {
    return <div className="container py-12"><EmptyState title={t("e.notFoundTitle")} hint={L("لم نجد هذا التصنيف أو لم يعد منشوراً. تصفّح الكتالوج لاختيار خدمة أخرى.", "This category was not found or is no longer published. Browse the catalog to choose another service.")} action={<Link href="/categories" className="font-semibold text-teal">{t("nav.categories")}</Link>} /></div>;
  }
  if (category.isLoading) return <div className="container py-10"><PageSkeleton /></div>;
  if (category.isError) return <div className="container py-10"><ErrorState error={category.error} onRetry={() => void category.refetch()} /></div>;
  if (!data) return null;
  const description = locale === "ar" ? data.descriptionAr : data.descriptionEn;
  const regulatedReason = (locale === "ar" ? data.regulatedReason : data.regulatedReason) || L("هذا التصنيف غير متاح للتعاقد حتى تكتمل المراجعة الخاصة به.", "This category is not open for contracting until its review is complete.");
  const inactiveReason = L("هذا التصنيف غير مفعّل حالياً ولا يمكن نشر طلب فيه.", "This category is not currently active; requests cannot be posted here.");
  const disabledReason = data.isRegulated ? regulatedReason : !data.isActive ? inactiveReason : undefined;
  const providerCount = place ? place.providerCount : Number.isFinite(data.providerCount) ? data.providerCount : 0;
  const children = (data.children ?? []) as CategoryNode[];
  const hasFileFields = data.fields.some((field) => field.type === "file");
  return (
    <div className="container py-7 sm:py-12">
      <CategoryCrumbs items={data.breadcrumb as CategoryNode[]} currentId={data.id} />
      <PageHeader title={<span className="inline-flex items-center gap-3"><span className="grid size-12 shrink-0 place-items-center rounded-xl bg-accent text-teal"><CatIcon name={data.icon} className="size-6" /></span><span>{heading}</span></span>} subtitle={description || L("اختر التفاصيل الخاصة باحتياجك، وقارن العروض على أساس واضح.", "Specify your requirements and compare offers against a clear scope.")} badge={providerCount > 0 ? <Tag tone="teal"><ShieldCheck className="size-3.5" aria-hidden /><Num>{providerCount}</Num> {L("مزود موثق", "verified provider(s)")}</Tag> : undefined} />
      <div className="mb-7 rounded-xl border border-border bg-card px-4 py-3 text-sm text-muted-foreground"><span className="font-medium text-foreground">{providerCount > 0 ? L("المزودون المتخصصون في هذا النطاق:", "Specialists in this area:") : L("حالة المزودين في هذا النطاق:", "Provider availability in this area:")}</span>{" "}{place
        ? (providerCount > 0 ? <><Num>{providerCount}</Num> {L(`مزود موثق ونشط يخدم ${placeName} ضمن هذا التصنيف وتصنيفاته الفرعية.`, `verified, active provider(s) serving ${placeName} within this category and its subcategories.`)}</> : L(`لا يوجد بعد مزود موثق يخدم ${placeName} في هذا النطاق. انشر طلبك وسنعرضه على المزودين المطابقين حين ينضمون.`, `No verified provider serves ${placeName} in this area yet. Post your request and it reaches matching providers as they join.`))
        : providerCount > 0 ? <><Num>{providerCount}</Num> {L("مزود موثق ونشط ضمن هذا التصنيف وتصنيفاته الفرعية.", "verified, active provider(s) within this category and its subcategories.")}</> : L("لا يوجد مقدمو خدمات موثقون بعد في هذا النطاق.", "No verified providers yet in this area.")}
        {place && place.requestCount > 0 && <span className="mt-1 block" data-testid="place-requests"><Num>{place.requestCount}</Num> {L(`طلب نُشر في ${placeName} ضمن هذه الخدمة على المنصة.`, `request(s) posted in ${placeName} for this service on the platform.`)}</span>}</div>
      {data.isRegulated && <Note tone="warn" className="mb-7" title={L("التصنيف غير مفتوح للتعاقد حتى المراجعة", "Not open for contracting until reviewed")}><p>{regulatedReason}</p><p className="mt-2">{L("لا يمكن نشر طلب تعاقد في هذا التصنيف الآن؛ يمكنك تصفح المعلومات فقط.", "You cannot post a contracting request in this category yet. Catalog information is available for browsing only.")}</p></Note>}
      {!data.isRegulated && !data.isActive && <Note tone="warn" className="mb-7" title={L("التصنيف غير مفعّل", "Category inactive")}>{inactiveReason}</Note>}
      {data.requiresLicense && <Note className="mb-7" icon={<FileText className="size-4" aria-hidden />}><span>{L("يجب أن يحمل مقدمو الخدمات الترخيص اللازم لنشاطهم وتخصصهم.", "Providers must hold the applicable license for their business and specialty.")}</span></Note>}
      <div className="grid items-start gap-7 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="min-w-0 space-y-7">
          <section className="surface p-5 sm:p-6" data-testid="service-emirates" aria-label={L("هذه الخدمة حسب الإمارة", "This service by emirate")}>
            <h2 className="mb-1 flex items-center gap-2 text-xl font-bold text-foreground"><MapPin className="size-5 text-teal" aria-hidden />{L("حسب الإمارة", "By emirate")}</h2>
            <p className="mb-4 text-sm text-muted-foreground">{L("اختر إمارتك لترى المزودين الموثقين الذين يخدمونها.", "Pick your emirate to see the verified providers who serve it.")}</p>
            <div className="flex flex-wrap gap-2">
              <Link href={servicePagePath(data.slug)} className={cn("inline-flex min-h-9 items-center rounded-full border px-3 text-sm", !place ? "border-teal bg-accent font-semibold text-teal" : "border-border text-foreground hover:border-teal")} aria-current={!place ? "page" : undefined}>{L("كل الإمارات", "All emirates")}</Link>
              {(data.emirates ?? []).map((e) => <Link key={e.code} href={servicePagePath(data.slug, e.slug)} className={cn("inline-flex min-h-9 items-center gap-1.5 rounded-full border px-3 text-sm", place?.code === e.code ? "border-teal bg-accent font-semibold text-teal" : "border-border text-foreground hover:border-teal")} aria-current={place?.code === e.code ? "page" : undefined}>{bi(e)}{e.providerCount > 0 && <span className="text-xs text-muted-foreground">(<Num>{e.providerCount}</Num>)</span>}</Link>)}
            </div>
          </section>
          <section className="surface p-5 sm:p-6"><div className="mb-4 flex flex-wrap items-center justify-between gap-2"><h2 className="text-xl font-bold text-foreground">{L("خدمات ضمن هذا التصنيف", "Services in this category")}</h2><ServiceCount count={categoryServiceCount({ ...data, children } as CategoryNode)} /></div>
            {children.length ? <Accordion type="multiple" defaultValue={children[0] ? [children[0].id] : []}>{children.map((child) => <AccordionItem key={child.id} value={child.id} className="border-border"><AccordionTrigger className="text-start text-sm font-semibold text-foreground hover:no-underline sm:text-base"><span className="flex flex-wrap items-center gap-2">{bi(child)}<ServiceCount count={child.children.length} />{child.requiresLicense && <Tag tone="neutral">{L("يتطلب ترخيصاً", "License required")}</Tag>}</span></AccordionTrigger><AccordionContent className="ps-1"><ServiceTree nodes={child.children} /><TextLink href={`/categories/${child.slug}`} className="mt-4">{L("تفاصيل هذا التصنيف الفرعي", "View this subcategory")}</TextLink></AccordionContent></AccordionItem>)}</Accordion> : <EmptyState title={L("هذا تصنيف خدمي", "This is a service category")} hint={L("لا توجد تصنيفات فرعية منشورة. تفاصيل الطلب والحقول الخاصة بالخدمة موضحة أدناه.", "No published subcategories. Request details and category-specific fields are shown below.")} />}
          </section>
          <section className="surface p-5 sm:p-6" aria-label={L("معلومات التحقق المطلوبة للطلب", "Information required for a request")}><h2 className="mb-1 text-xl font-bold text-foreground">{L("ما سنطلبه عند نشر طلبك", "What we will ask for")}</h2><p className="mb-5 text-sm leading-relaxed text-muted-foreground">{L("حقول ديناميكية خاصة بهذه الخدمة، مع توضيح ما هو مطلوب وما هو اختياري.", "Dynamic fields specific to this service, with required and optional answers clearly marked.")}</p><CategoryFields fields={data.fields} />
          {hasFileFields && <Note tone="legal" className="mt-4"><AlertTriangle className="size-4" aria-hidden /><span>{L("تُحفظ الملفات في تخزين خاص. فحص البرمجيات الخبيثة غير مهيأ في هذا الإصدار؛ تظهر حالة الفحص بصراحة.", "Files are stored privately. Malware scanning is not configured in this release; scan status is shown honestly.")}</span></Note>}
          </section>
          {(data.publicProviders ?? []).length > 0 && <section className="surface p-5 sm:p-6" data-testid="public-providers"><h2 className="mb-1 text-xl font-bold text-foreground">{place ? L(`مزودون موثّقون في ${placeName}`, `Verified providers in ${placeName}`) : L("مزودون موثّقون", "Verified providers")}</h2><p className="mb-4 text-sm text-muted-foreground">{L("مزودون اختاروا نشر صفحة تعريف. انشر طلبك لتصلك عروض كل المطابقين بأسماء مستعارة.", "Providers who chose to publish a page. Post your request to get offers from every match under aliases.")}</p><ul className="grid gap-3 sm:grid-cols-2">{data.publicProviders.map((pp) => <li key={pp.id}><Link href={`/providers/${pp.id}`} className="block rounded-xl border border-border p-3 hover:border-teal"><span className="flex items-center gap-1.5 font-semibold text-foreground"><ShieldCheck className="size-4 text-teal" aria-hidden />{locale === "ar" ? pp.nameAr : pp.nameEn}</span>{pp.headline && <span className="mt-1 block truncate text-sm text-muted-foreground">{pp.headline}</span>}<span className="mt-1 block text-xs text-muted-foreground"><Num>{pp.completedCount}</Num> {L("مشروع مكتمل", "completed")}{pp.rating != null && <> · ★ <Num>{pp.rating}</Num></>}</span></Link></li>)}</ul></section>}
          {place && (data.nearby ?? []).length > 0 && <section className="surface p-5 sm:p-6" data-testid="nearby-services"><h2 className="mb-4 text-xl font-bold text-foreground">{L(`خدمات قريبة في ${placeName}`, `Related services in ${placeName}`)}</h2><ul className="grid gap-2 sm:grid-cols-2">{(data.nearby ?? []).map((c) => <li key={c.id}><Link href={servicePagePath(c.slug, place.slug)} className="flex items-center gap-2 rounded-lg border border-border px-3 py-2 text-sm text-foreground hover:border-teal"><CatIcon name={c.icon} className="size-4 text-teal" />{L(`${bi(c)} في ${placeName}`, `${bi(c)} in ${placeName}`)}</Link></li>)}</ul></section>}
        </div>
        <aside className="surface p-5 sm:p-6 lg:sticky lg:top-24">
          <div className="mb-4 grid size-11 place-items-center rounded-xl bg-accent text-teal"><ShieldCheck className="size-5" aria-hidden /></div>
          <h2 className="text-lg font-bold text-foreground">{L("اطلب في التصنيف الصحيح", "Choose the right category")}</h2>
          <p className="mt-2 mb-5 text-sm leading-relaxed text-muted-foreground">{L("حدّد النطاق والموقع والموعد. يصل طلبك إلى مقدمي الخدمات المؤهلين، دون كشف وسائل الاتصال الخاصة بك.", "Set your scope, location and timing. Eligible providers can access your request without seeing your private contact details.")}</p>
          <RequestCta categoryId={data.id} emirate={place?.code} label={place ? L(`اطلب في ${placeName}`, `Request in ${placeName}`) : undefined} disabledReason={disabledReason} />
          <div className="mt-6 space-y-3 border-t border-border pt-5"><p className="flex items-start gap-2 text-xs leading-relaxed text-muted-foreground"><ShieldCheck className="mt-0.5 size-4 shrink-0 text-teal" aria-hidden />{t("p.anonymous")}</p><p className="flex items-start gap-2 text-xs leading-relaxed text-muted-foreground"><ShieldCheck className="mt-0.5 size-4 shrink-0 text-teal" aria-hidden />{t("p.notCheapest")}</p><p className="text-xs leading-relaxed text-muted-foreground">{t("flags.free")}</p></div>
          <TextLink href="/how-it-works" className="mt-5">{t("nav.howItWorks")}</TextLink>
        </aside>
      </div>
    </div>
  );
}
