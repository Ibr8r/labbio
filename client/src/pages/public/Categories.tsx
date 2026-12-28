import { useEffect, useMemo, useState } from "react";
import { Link, useLocation, useSearch } from "wouter";
import { useI18n } from "@/i18n";
import { trpc } from "@/lib/trpc";
import { CatIcon } from "@/components/app/CatIcon";
import { DataTable, type Column } from "@/components/app/DataTable";
import { EmptyState, ErrorState, Note, Num, PageHeader, PageSkeleton, Tag } from "@/components/app/ui";
import { CategoryCrumbs, CategorySearch, ServiceCount, TextLink, categoryServiceCount, type CategoryNode, type RouterOutputs } from "./_shared";

type FlatCategory = RouterOutputs["catalog"]["flat"][number];
type SearchResult = RouterOutputs["catalog"]["search"][number] & { breadcrumb: CategoryNode[] };

export default function Categories() {
  const { L, t, bi } = useI18n();
  const [, navigate] = useLocation();
  const searchString = useSearch();
  const fromUrl = useMemo(() => new URLSearchParams(searchString).get("q")?.slice(0, 80) ?? "", [searchString]);
  const [search, setSearch] = useState(fromUrl);
  useEffect(() => setSearch(fromUrl), [fromUrl]);
  useEffect(() => {
    const timer = window.setTimeout(() => {
      const next = search.trim();
      if (next === fromUrl) return;
      navigate(next ? `/categories?q=${encodeURIComponent(next)}` : "/categories", { replace: true });
    }, 300);
    return () => window.clearTimeout(timer);
  }, [search, fromUrl, navigate]);
  const q = fromUrl.trim();
  const tree = trpc.catalog.tree.useQuery(undefined, { staleTime: 60_000 });
  const flat = trpc.catalog.flat.useQuery(undefined, { staleTime: 60_000 });
  const results = trpc.catalog.search.useQuery({ q, limit: 30 }, { enabled: q.length >= 2 });
  const categories = (tree.data ?? []) as CategoryNode[];
  const counts = useMemo(() => {
    const rows = ((flat.data ?? []) as FlatCategory[]).filter((row) => row.isActive && !row.canonicalId); // links are the same service listed twice
    return { top: rows.filter((row) => row.level === 1).length, sub: rows.filter((row) => row.level === 2).length, services: rows.filter((row) => row.level === 3).length };
  }, [flat.data]);
  const columns = useMemo<Column<SearchResult>[]>(() => [
    { key: "name", header: L("التصنيف / الخدمة", "Category / service"), cell: (row) => <Link href={`/categories/${row.slug}`} className="font-semibold text-foreground hover:text-teal">{bi(row)}</Link>, sortValue: (row) => bi(row), searchValue: (row) => `${row.nameAr} ${row.nameEn}` },
    { key: "trail", header: L("المسار", "Catalog path"), cell: (row) => <div onClick={(event) => event.stopPropagation()} onKeyDown={(event) => event.stopPropagation()}><CategoryCrumbs items={row.breadcrumb} />{row.alsoIn.map((trail, i) => <p key={i} className="mt-1 text-xs text-muted-foreground">{L("مدرجة أيضاً ضمن: ", "Also listed under: ")}{trail.slice(0, -1).map(bi).join(" / ")}</p>)}</div>, searchValue: (row) => row.breadcrumb.map(bi).join(" / ") },
    { key: "level", header: L("المستوى", "Level"), cell: (row) => <Tag>{row.level === 1 ? L("رئيسي", "Top level") : row.level === 2 ? L("فرعي", "Subcategory") : L("خدمة", "Service")}</Tag>, sortValue: (row) => row.level, searchValue: (row) => row.level === 1 ? L("رئيسي", "Top level") : row.level === 2 ? L("فرعي", "Subcategory") : L("خدمة", "Service") },
  ], [L, bi]);
  return (
    <div className="container py-8 sm:py-12">
      <PageHeader title={t("nav.categories")} subtitle={L("كتالوج منظم للخدمات والتوريدات والمشتريات. ابحث بالاسم أو تصفّح التخصصات والخدمات.", "An organized catalog of services, supplies and procurement. Search by name or browse specialist areas and services.")} badge={<Tag tone="teal">{L("عربي / English", "Arabic / English")}</Tag>} />
      <div className="surface mb-7 p-4 sm:p-6"><CategorySearch value={search} onChange={setSearch} onSubmit={() => navigate(search.trim().length >= 2 ? `/categories?q=${encodeURIComponent(search.trim())}` : "/categories", { replace: true })} /></div>
      {flat.isLoading ? <div className="mb-8"><PageSkeleton /></div> : flat.isError ? <ErrorState className="mb-8" error={flat.error} onRetry={() => void flat.refetch()} /> : <div className="mb-8 grid grid-cols-3 gap-3 sm:max-w-2xl"><div className="surface p-4"><p className="num text-2xl font-bold text-foreground"><Num>{counts.top}</Num></p><p className="mt-1 text-xs text-muted-foreground">{L("تصنيف رئيسي", "Top categories")}</p></div><div className="surface p-4"><p className="num text-2xl font-bold text-foreground"><Num>{counts.sub}</Num></p><p className="mt-1 text-xs text-muted-foreground">{L("تصنيف فرعي", "Subcategories")}</p></div><div className="surface p-4"><p className="num text-2xl font-bold text-foreground"><Num>{counts.services}</Num></p><p className="mt-1 text-xs text-muted-foreground">{L("خدمة مسجلة", "Registered services")}</p></div></div>}
      {q ? (
        <section aria-label={L("نتائج البحث", "Search results")}>
          <div className="mb-5"><p className="kicker mb-2">{t("a.search")}</p><h2 className="text-xl font-bold text-foreground">“{q}”</h2></div>
          {q.length < 2 ? <Note>{L("أدخل حرفين على الأقل للبحث.", "Enter at least two characters to search.")}</Note> : results.isLoading ? <PageSkeleton /> : results.isError ? <ErrorState error={results.error} onRetry={() => void results.refetch()} /> : !results.data?.length ? <EmptyState title={t("dt.noMatch")} hint={L("جرّب كلمة أقصر، أو تصفّح التصنيفات لإيجاد الخدمة المناسبة.", "Try a shorter word or browse the categories to find the right service.")} action={<Link href="/categories" className="text-sm font-semibold text-teal">{L("مسح البحث", "Clear search")}</Link>} /> : <><Note className="mb-4">{L("تظهر الأقرب لكلمتك أولاً، مع مسار كل خدمة. يتسامح البحث مع الهمزات والتشكيل والأخطاء الإملائية البسيطة. حد العرض 30 نتيجة؛ حدّد كلمتك للوصول إلى نتيجة أدق.", "Closest matches appear first, with each service's path. Search ignores Arabic letter variants and diacritics and tolerates small typos. This view returns up to 30 results; narrow your wording for a more precise match.")}</Note><DataTable key={q} data={results.data as SearchResult[]} columns={columns} rowKey={(row) => row.id} onRowClick={(row) => navigate(`/categories/${row.slug}`)} exportName="labibid-catalog-results" initialPageSize={10} searchPlaceholder={L("تصفية النتائج المعروضة…", "Filter these displayed results…")} filters={[{ key: "level", label: L("كل المستويات", "All levels"), options: [{ value: "1", label: L("رئيسي", "Top level") }, { value: "2", label: L("فرعي", "Subcategory") }, { value: "3", label: L("خدمة", "Service") }], predicate: (row, value) => row.level === Number(value) }]} emptyTitle={t("dt.noMatch")} /></>}
        </section>
      ) : (
        <section aria-label={L("تصفح كل التصنيفات", "Browse all categories")}>
          {tree.isLoading && <PageSkeleton />}
          {tree.isError && <ErrorState error={tree.error} onRetry={() => void tree.refetch()} />}
          {!categories.length && tree.data && <EmptyState title={L("لا توجد تصنيفات متاحة حالياً", "No categories are available right now")} />}
          <div className="grid items-start gap-5 lg:grid-cols-2">
            {categories.map((category) => (
              <article key={category.id} className="surface p-5 sm:p-6">
                <div className="flex items-start gap-3"><span className="grid size-11 shrink-0 place-items-center rounded-xl bg-accent text-teal"><CatIcon name={category.icon} /></span><div className="min-w-0 flex-1"><h2 className="text-lg font-bold text-foreground"><Link href={`/categories/${category.slug}`} className="hover:text-teal">{bi(category)}</Link></h2><div className="mt-1 flex flex-wrap items-center gap-2"><ServiceCount count={categoryServiceCount(category)} />{category.isRegulated && <Tag tone="amber">{L("يتطلب مراجعة", "Review required")}</Tag>}</div></div><TextLink href={`/categories/${category.slug}`} className="mt-1 shrink-0">{t("a.view")}</TextLink></div>
                <div className="mt-5 divide-y divide-border border-t border-border">
                  {category.children.map((sub) => (
                    <div key={sub.id} className="py-4"><div className="flex flex-wrap items-center justify-between gap-2"><Link href={`/categories/${sub.slug}`} className="text-sm font-semibold text-foreground hover:text-teal">{bi(sub)}</Link><ServiceCount count={sub.children.length} /></div>{sub.children.length > 0 && <ul className="mt-2 space-y-1.5">{sub.children.slice(0, 3).map((service) => <li key={service.id}><Link href={`/categories/${service.slug}`} className="inline-flex items-center gap-2 text-xs text-muted-foreground hover:text-teal"><span className="size-1 shrink-0 rounded-full bg-teal/50" aria-hidden />{bi(service)}</Link></li>)}</ul>}{sub.children.length > 3 && <p className="mt-2 text-[11px] text-muted-foreground">{L("وأكثر ضمن هذا التصنيف الفرعي.", "More services within this subcategory.")}</p>}</div>
                  ))}
                  {!category.children.length && <p className="py-4 text-sm text-muted-foreground">{L("لا توجد تصنيفات فرعية منشورة.", "No published subcategories.")}</p>}
                </div>
              </article>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
