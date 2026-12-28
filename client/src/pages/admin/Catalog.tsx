import { useState } from "react";
import { useLocation, useParams } from "wouter";
import { ArrowDown, ArrowUp, Library, Plus } from "lucide-react";
import { toast } from "sonner";
import { Switch } from "@/components/ui/switch";
import { errMsg } from "@/lib/format";
import { MatchingRules } from "./CatalogMatchingRules";
import { useI18n } from "@/i18n";
import { trpc } from "@/lib/trpc";
import { DataTable, type Column } from "@/components/app/DataTable";
import { CatIcon } from "@/components/app/CatIcon";
import { Button } from "@/components/ui/button";
import { ErrorState, Note, Num, PageHeader, PageSkeleton, Section, SimpleSelect, Tag } from "@/components/app/ui";
import { BooleanTag, CapGate, RequiredSearch, type CategoryRow } from "./_shared";
import { CategoryEditor } from "./CatalogEditor";
import { CategoryMergeDialog } from "./CatalogMergeDialog";
import { ArchiveCategoryDialog, CategoryGroupsSection, CategorySuggestionsSection } from "./CatalogTaxonomy";

function CatalogContent() {
  const { t, L } = useI18n();
  const [, nav] = useLocation();
  const params = useParams<{ id?: string }>();
  const [q, setQ] = useState("");
  const [parent, setParent] = useState("");
  const [createOpen, setCreateOpen] = useState(false);
  const [mergeCategory, setMergeCategory] = useState<CategoryRow | null>(null);
  const [archiveCategory, setArchiveCategory] = useState<CategoryRow | null>(null);
  const query = trpc.admin.catalog.useQuery({ q: q || undefined, parentId: parent || undefined });
  const deep = trpc.catalog.get.useQuery({ slugOrId: params.id ?? "" }, { enabled: Boolean(params.id) });
  const parents = trpc.catalog.flat.useQuery();
  const categoryRow = query.data?.find((row) => row.id === params.id);
  const detailCategory = deep.data;
  const editing = (categoryRow ?? (detailCategory ? {
    id: detailCategory.id, parentId: detailCategory.parentId, level: detailCategory.level,
    path: detailCategory.path, slug: detailCategory.slug, nameAr: detailCategory.nameAr,
    nameEn: detailCategory.nameEn, descriptionAr: detailCategory.descriptionAr,
    descriptionEn: detailCategory.descriptionEn, icon: detailCategory.icon,
    requiresLicense: detailCategory.requiresLicense, isRegulated: detailCategory.isRegulated,
    regulatedReason: detailCategory.regulatedReason, isActive: detailCategory.isActive,
    sortOrder: detailCategory.sortOrder, childCount: detailCategory.children.length,
  } : undefined)) as CategoryRow | undefined;
  const utils = trpc.useUtils();
  const refresh = () => Promise.all([utils.admin.catalog.invalidate(), utils.catalog.invalidate()]);
  const reorder = trpc.admin.reorderCategory.useMutation({ onSuccess: () => void refresh(), onError: (e) => toast.error(errMsg(e, t)) });
  const toggle = trpc.admin.setCategoryActive.useMutation({ onSuccess: (_r, v) => { void refresh(); toast.success(v.isActive ? L("فُعّل التصنيف", "Category enabled") : L("عُطّل التصنيف. الطلبات والمختصون المرتبطون به محفوظون.", "Category disabled. Linked requests and specialists are kept.")); }, onError: (e) => toast.error(errMsg(e, t)) });
  const closeEditor = () => nav("/admin/catalog");
  const columns : Column<CategoryRow>[] = [
    { key: "nameAr", header: L("الاسم بالعربية", "Arabic name"), cell: (r: CategoryRow) => <span>{r.nameAr}</span>, csv: (r: CategoryRow) => r.nameAr, sortValue: (r: CategoryRow) => r.nameAr },
    { key: "nameEn", header: L("الاسم بالإنجليزية", "English name"), cell: (r: CategoryRow) => <span>{r.nameEn}</span>, csv: (r: CategoryRow) => r.nameEn, sortValue: (r: CategoryRow) => r.nameEn },
    { key: "path", header: L("المسار", "Path"), cell: (r: CategoryRow) => <Num className="text-xs text-teal">{r.path}</Num>, csv: (r: CategoryRow) => r.path, sortValue: (r: CategoryRow) => r.path },
    { key: "slug", header: L("معرّف الرابط", "URL slug"), cell: (r: CategoryRow) => <code dir="ltr" className="text-xs">{r.slug}</code>, csv: (r: CategoryRow) => r.slug, sortValue: (r: CategoryRow) => r.slug },
    { key: "level", header: L("المستوى", "Level"), cell: (r: CategoryRow) => <Num>{r.level}</Num>, csv: (r: CategoryRow) => r.level, sortValue: (r: CategoryRow) => r.level },
    { key: "active", header: L("مفعّل", "Active"), cell: (r: CategoryRow) => <span onClick={(e) => e.stopPropagation()} className="inline-flex items-center gap-2"><Switch checked={r.isActive} disabled={toggle.isPending} aria-label={`${L("تفعيل", "Enable")}: ${L(r.nameAr, r.nameEn)}`} onCheckedChange={(v) => toggle.mutate({ id: r.id, isActive: v })} /><BooleanTag value={r.isActive} />{r.archivedAt ? <Tag tone="amber">{L("مؤرشف", "Archived")}</Tag> : null}</span>, csv: (r: CategoryRow) => (r.archivedAt ? "archived" : r.isActive), sortValue: (r: CategoryRow) => r.isActive ? 1 : 0 },
    { key: "usage", header: L("الاستخدام", "Usage"), cell: (r: CategoryRow) => <div className="min-w-36 space-y-0.5 whitespace-normal text-xs"><p><Num>{r.providerCount}</Num> {L("مختص", "specialists")}</p>{r.productCount ? <p><Num>{r.productCount}</Num> {L("منتج", "products")}</p> : null}<p className={r.openRequestCount ? "font-semibold text-teal-700 dark:text-teal-300" : "text-muted-foreground"}><Num>{r.requestCount}</Num> {L("طلب", "requests")}{r.openRequestCount ? <> (<Num>{r.openRequestCount}</Num> {L("جارٍ", "open")})</> : null}</p>{r.childCount ? <p className="text-muted-foreground"><Num>{r.childCount}</Num> {L("فرعي", "sub-categories")}</p> : null}</div>, csv: (r: CategoryRow) => `${r.providerCount}/${r.requestCount}/${r.productCount}`, sortValue: (r: CategoryRow) => r.providerCount + r.requestCount },
    { key: "license", header: L("يحتاج ترخيصاً", "Requires licence"), cell: (r: CategoryRow) => <BooleanTag value={r.requiresLicense} />, csv: (r: CategoryRow) => r.requiresLicense },
    { key: "regulated", header: L("منظّم", "Regulated"), cell: (r: CategoryRow) => <BooleanTag value={r.isRegulated} />, csv: (r: CategoryRow) => r.isRegulated },
    { key: "sort", header: L("الترتيب", "Order"), cell: (r: CategoryRow) => <span onClick={(e) => e.stopPropagation()} className="inline-flex items-center gap-1"><Button size="icon" variant="ghost" className="size-7" disabled={reorder.isPending} aria-label={`${L("تحريك للأعلى", "Move up")}: ${L(r.nameAr, r.nameEn)}`} onClick={() => reorder.mutate({ id: r.id, direction: "up" })}><ArrowUp className="size-3.5" aria-hidden /></Button><Num className="w-6 text-center text-xs">{r.sortOrder}</Num><Button size="icon" variant="ghost" className="size-7" disabled={reorder.isPending} aria-label={`${L("تحريك للأسفل", "Move down")}: ${L(r.nameAr, r.nameEn)}`} onClick={() => reorder.mutate({ id: r.id, direction: "down" })}><ArrowDown className="size-3.5" aria-hidden /></Button></span>, csv: (r: CategoryRow) => r.sortOrder, sortValue: (r: CategoryRow) => r.sortOrder },
    { key: "icon", header: L("الأيقونة", "Icon"), cell: (r: CategoryRow) => <span className="flex items-center gap-2"><CatIcon name={r.icon} className="size-4 text-teal" /><span className="text-xs" dir="ltr">{r.icon ?? "—"}</span></span>, csv: (r: CategoryRow) => r.icon ?? "" },
    { key: "actions", header: t("a.actions"), cell: (r: CategoryRow) => <div className="flex min-w-max flex-wrap gap-1"><Button size="sm" variant="outline" onClick={(event) => { event.stopPropagation(); nav(`/admin/catalog/${r.id}`); }}>{t("a.edit")}</Button><Button size="sm" variant="destructive" disabled={!r.isActive} title={!r.isActive ? L("المصدر موقوف بالفعل؛ اختر مصدراً نشطاً.","The source is already inactive; choose an active source.") : undefined} onClick={(event) => { event.stopPropagation(); if (r.isActive) setMergeCategory(r); }}>{L("دمج","Merge")}</Button><Button size="sm" variant="outline" onClick={(event) => { event.stopPropagation(); setArchiveCategory(r); }}>{r.archivedAt ? L("إعادة من الأرشيف", "Restore") : L("أرشفة", "Archive")}</Button></div> },
  ];
  const parentOptions = [{ value: "", label: L("كل التصنيفات", "All categories") }, ...(parents.data ?? []).map((row) => ({ value: row.id, label: `${row.level} · ${L(row.nameAr, row.nameEn)}` }))];
  const levelOptions = ["1", "2", "3"].map((value) => ({ value, label: `${L("المستوى", "Level")} ${value}` }));
  const boolOptions = [{ value: "true", label: t("a.yes") }, { value: "false", label: t("a.no") }];
  const filters = [
    { key: "level", label: L("المستوى", "Level"), options: levelOptions, predicate: (row: CategoryRow, value: string) => String(row.level) === value },
    { key: "active", label: L("مفعّل", "Active"), options: boolOptions, predicate: (row: CategoryRow, value: string) => String(row.isActive) === value },
    { key: "regulated", label: L("منظّم", "Regulated"), options: boolOptions, predicate: (row: CategoryRow, value: string) => String(row.isRegulated) === value },
    { key: "archived", label: L("مؤرشف", "Archived"), options: boolOptions, predicate: (row: CategoryRow, value: string) => String(Boolean(row.archivedAt)) === value },
  ];
  if (params.id) return <div className="space-y-6"><PageHeader title={L("تعديل التصنيف","Edit category")} subtitle={<Num>{params.id}</Num>} back={<Button asChild variant="outline"><a href="/admin/catalog">{t("a.back")}</a></Button>} />{query.error ? <ErrorState error={query.error} onRetry={() => void query.refetch()} /> : deep.error ? <ErrorState error={deep.error} onRetry={() => void deep.refetch()} /> : query.isLoading || deep.isLoading ? <PageSkeleton /> : editing ? <CategoryEditor key={editing.id} category={editing} onClose={closeEditor} allowed /> : <ErrorState title={L("لم يُعثر على التصنيف","Category not found")} onRetry={() => { void query.refetch(); void deep.refetch(); }} />}</div>;
  return <div className="space-y-6">
    <PageHeader title={t("nav.catalog")} subtitle={L("إدارة التصنيفات: أقسام ثم فئات فرعية ثم تخصصات، بأسماء ومرادفات عربية وإنجليزية، مع مجموعات العرض والأرشفة واقتراحات المستخدمين.","Manage categories: sections, subcategories and specialties, with Arabic and English names and synonyms, display groups, archiving and user suggestions.")} badge={<Library className="size-5 text-teal" />} actions={<Button disabled={query.isFetching} onClick={() => setCreateOpen(true)}><Plus className="size-4" />{L("تصنيف جديد","New category")}</Button>} />
    <Note tone="warn" title={L("تغييرات مباشرة على الكتالوج العام","Live changes to the public catalog")}><p>{L("الحفظ والدمج يعدّلان بيانات حقيقية ويبطل الخادم مخزّنه المؤقت. المسارات (slugs) أجزاء من الروابط؛ تغييرها يؤثر على الروابط. الدمج لا يملك تراجعاً بضغطة واحدة.","Saving and merging change real data and invalidate the server cache. Slugs are URL segments, so changes affect links. Merge has no one-click undo.")}</p></Note>
    <Section title={L("البحث والتصفية","Search and filtering")}><div className="flex flex-wrap items-center gap-3"><RequiredSearch value={q} busy={query.isFetching} onSearch={setQ} placeholder={L("اسم عربي أو إنجليزي أو slug","Arabic/English name or slug")} /><SimpleSelect value={parent} onChange={setParent} options={parentOptions} ariaLabel={L("التصنيف الأب المباشر","Direct parent category")} className="sm:w-64" disabled={parents.isLoading} /></div><p className="mt-3 text-xs text-muted-foreground">{L("البحث والأصل المباشر يُنفّذان على الخادم؛ مرشحات المستوى والتفعيل والتنظيم تطبّق على النتائج المعروضة.","Search and direct parent filtering run on the server. Level, active, and regulated filters apply to the returned results.")}</p></Section>
    {parents.error && <ErrorState error={parents.error} onRetry={() => void parents.refetch()} />}
    <DataTable data={query.data} columns={columns} rowKey={(row) => row.id} isLoading={query.isLoading} error={query.error} onRetry={() => void query.refetch()} filters={filters} onRowClick={(row) => nav(`/admin/catalog/${row.id}`)} exportName="catalog-returned-rows" initialPageSize={20} empty={L("لا توجد تصنيفات مطابقة. جرّب مسح البحث أو تغيير الأصل والمرشحات.","No matching categories. Try clearing search or changing the parent and filters.")} toolbar={<span className="text-xs text-muted-foreground">{L("اضغط صفاً للتعديل. التصدير للنتائج المعروضة.","Select a row to edit. Export covers the returned rows.")}</span>} footer={<p className="mt-3 text-xs text-muted-foreground">{L("تعرض القائمة حتى 500 تصنيف.","The list shows up to 500 categories.")} {query.data && <>{L("الصفوف المعروضة:","Returned rows:")} <Num>{query.data.length}</Num></>}</p>} />
    {createOpen && <CategoryEditor key={`new-${parent}`} category={null} parentId={parent || null} onClose={() => setCreateOpen(false)} allowed />}
    {mergeCategory && <CategoryMergeDialog key={mergeCategory.id} category={mergeCategory} onClose={() => setMergeCategory(null)} allowed />}
    {archiveCategory && <ArchiveCategoryDialog key={archiveCategory.id} category={archiveCategory} onClose={() => setArchiveCategory(null)} />}
    <CategoryGroupsSection />
    <CategorySuggestionsSection />
    <MatchingRules />
    <Note tone="info"><p>{L("تعديل تصنيف موجود يحافظ على أصله الحالي لمنع انتقال غير متوقع للشجرة. لإعادة التنظيم استخدم الدمج أو أصل خادم مخصصاً بعد المراجعة.","Editing an existing category preserves its current parent to prevent an unexpected tree move. For restructuring, use merge or a reviewed server-side migration.")}</p></Note>
  </div>;
}

export default function Catalog() {
  return <CapGate cap="catalog.manage"><CatalogContent /></CapGate>;
}
