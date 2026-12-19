import { useState } from "react";
import { FileText, Plus } from "lucide-react";
import { useI18n } from "@/i18n";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { DataTable, type Column } from "@/components/app/DataTable";
import { ErrorState, Note, Num, PageHeader, Section, Tag } from "@/components/app/ui";
import { BooleanTag, CapGate, cmsKindLabel, compactTime, type CmsPageRow, type FaqRow } from "./_shared";
import { CmsPageEditor } from "./CmsPageEditor";
import { CmsFaqDelete, CmsFaqEditor } from "./CmsFaqEditor";

function LegalStatus({ needsReview }: { needsReview: boolean }) {
  const { t, L } = useI18n();
  return <Tag tone={needsReview ? "amber" : "neutral"}>{needsReview ? t("legal.draft") : L("لا يحتاج مراجعة وفق العلامة", "No review flag")}</Tag>;
}

function CmsContent() {
  const { t, L } = useI18n();
  const [tab, setTab] = useState("pages");
  const pages = trpc.admin.cmsPages.useQuery();
  const faq = trpc.admin.faq.useQuery();
  const [editPage, setEditPage] = useState<CmsPageRow | null>(null);
  const [editFaq, setEditFaq] = useState<FaqRow | null>(null);
  const [createFaq, setCreateFaq] = useState(false);
  const [deleteFaq, setDeleteFaq] = useState<FaqRow | null>(null);
  const pageColumns : Column<CmsPageRow>[] = [
    { key: "slug", header: L("المسار", "Slug"), cell: (r: CmsPageRow) => <Num className="text-teal">{r.slug}</Num>, searchValue: (r: CmsPageRow) => r.slug, sortValue: (r: CmsPageRow) => r.slug },
    { key: "kind", header: L("النوع", "Kind"), cell: (r: CmsPageRow) => cmsKindLabel(r.kind, L), searchValue: (r: CmsPageRow) => r.kind },
    { key: "titleAr", header: L("العنوان بالعربية", "Arabic title"), cell: (r: CmsPageRow) => r.titleAr, searchValue: (r: CmsPageRow) => `${r.titleAr} ${r.bodyAr}`, csv: (r: CmsPageRow) => r.titleAr, sortValue: (r: CmsPageRow) => r.titleAr },
    { key: "titleEn", header: L("العنوان بالإنجليزية", "English title"), cell: (r: CmsPageRow) => r.titleEn, searchValue: (r: CmsPageRow) => `${r.titleEn} ${r.bodyEn}`, csv: (r: CmsPageRow) => r.titleEn, sortValue: (r: CmsPageRow) => r.titleEn },
    { key: "published", header: L("منشور", "Published"), cell: (r: CmsPageRow) => <BooleanTag value={r.isPublished} />, searchValue: (r: CmsPageRow) => r.isPublished ? "published" : "draft", csv: (r: CmsPageRow) => r.isPublished },
    { key: "legal", header: L("المراجعة القانونية", "Legal review"), cell: (r: CmsPageRow) => <LegalStatus needsReview={r.needsLegalReview} />, searchValue: (r: CmsPageRow) => r.needsLegalReview ? "needs review" : "reviewed flag" },
    { key: "sort", header: L("الترتيب", "Order"), cell: (r: CmsPageRow) => <Num>{r.sortOrder}</Num>, csv: (r: CmsPageRow) => r.sortOrder, sortValue: (r: CmsPageRow) => r.sortOrder },
    { key: "updated", header: L("آخر تحديث", "Updated"), cell: (r: CmsPageRow) => compactTime(r.updatedAt), csv: (r: CmsPageRow) => new Date(r.updatedAt).toISOString(), sortValue: (r: CmsPageRow) => new Date(r.updatedAt).getTime() },
    { key: "actions", header: t("a.actions"), cell: (r: CmsPageRow) => <Button size="sm" variant="outline" onClick={(event) => { event.stopPropagation(); setEditPage(r); }}>{t("a.edit")}</Button> },
  ];
  const faqColumns : Column<FaqRow>[] = [
    { key: "questionAr", header: L("السؤال بالعربية", "Arabic question"), cell: (r: FaqRow) => <span className="block min-w-72 whitespace-pre-wrap">{r.questionAr}</span>, searchValue: (r: FaqRow) => `${r.questionAr} ${r.answerAr}`, csv: (r: FaqRow) => r.questionAr, sortValue: (r: FaqRow) => r.questionAr },
    { key: "questionEn", header: L("السؤال بالإنجليزية", "English question"), cell: (r: FaqRow) => <span className="block min-w-72 whitespace-pre-wrap">{r.questionEn}</span>, searchValue: (r: FaqRow) => `${r.questionEn} ${r.answerEn}`, csv: (r: FaqRow) => r.questionEn, sortValue: (r: FaqRow) => r.questionEn },
    { key: "published", header: L("منشور", "Published"), cell: (r: FaqRow) => <BooleanTag value={r.isPublished} />, searchValue: (r: FaqRow) => r.isPublished ? "published" : "draft", csv: (r: FaqRow) => r.isPublished },
    { key: "sort", header: L("الترتيب", "Order"), cell: (r: FaqRow) => <Num>{r.sortOrder}</Num>, csv: (r: FaqRow) => r.sortOrder, sortValue: (r: FaqRow) => r.sortOrder },
    { key: "actions", header: t("a.actions"), cell: (r: FaqRow) => <div className="flex min-w-max gap-1"><Button size="sm" variant="outline" onClick={() => setEditFaq(r)}>{t("a.edit")}</Button><Button size="sm" variant="destructive" onClick={() => setDeleteFaq(r)}>{t("a.delete")}</Button></div> },
  ];
  return <div className="space-y-6">
    <PageHeader title={t("nav.cms")} subtitle={L("إدارة المحتوى العام بالعربية والإنجليزية مع معاينة آمنة وحالة مراجعة قانونية واضحة.","Manage bilingual public content with safe previews and an explicit legal-review status.")} badge={<FileText className="size-5 text-teal" />} />
    <Note tone="warn" title={t("legal.draft")}><p>{L("النصوص القانونية والسياسات مسودات ما لم تتم مراجعة مختص مؤهل. إزالة علامة المراجعة في النظام لا تثبت إتمام المراجعة.","Legal texts and policies remain drafts until a qualified professional reviews them. Clearing a system review flag does not prove that review occurred.")}</p></Note>
    <Section title={L("حدود تحرير الصفحات", "Page editing limits")}><p className="text-sm text-muted-foreground">{L("يمكن تعديل الصفحات الحالية، لكن admin.saveCmsPage لا يدعم إنشاء صفحة جديدة أو تغيير النوع أو ترتيب العرض. تلك الحقول محفوظة للقراءة فقط هنا. إضافة الأسئلة الشائعة مدعومة بالكامل.","Existing pages can be edited, but admin.saveCmsPage supports neither creating a new page nor changing kind or display order. Those fields are read-only here. FAQ creation is fully supported.")}</p></Section>
    <Tabs value={tab} onValueChange={setTab}><TabsList className="w-full sm:w-fit"><TabsTrigger value="pages" className="flex-1">{t("nav.cms")} <Num className="ms-1">{pages.data?.length ?? 0}</Num></TabsTrigger><TabsTrigger value="faq" className="flex-1">{t("nav.faq")} <Num className="ms-1">{faq.data?.length ?? 0}</Num></TabsTrigger></TabsList>
      <TabsContent value="pages" className="space-y-3 pt-3"><DataTable data={pages.data} columns={pageColumns} rowKey={(r) => r.id} isLoading={pages.isLoading} error={pages.error} onRetry={() => void pages.refetch()} onRowClick={(r) => setEditPage(r)} exportName="cms-pages" initialPageSize={10} empty={L("لا توجد صفحات محتوى. لا يوفر الخادم الحالي إنشاء صفحات جديدة من الإدارة.","No content pages exist. The current API does not support creating new pages from the console.")} /><p className="text-xs text-muted-foreground">{L("جميع الصفحات التي أعادها الخادم معروضة. اضغط صفاً أو زر التعديل لفتح المحرر.","All pages returned by the server are available. Select a row or Edit to open the editor.")}</p></TabsContent>
      <TabsContent value="faq" className="space-y-3 pt-3"><div className="flex justify-end"><Button onClick={() => setCreateFaq(true)}><Plus className="size-4" />{L("سؤال جديد", "New FAQ entry")}</Button></div><DataTable data={faq.data} columns={faqColumns} rowKey={(r) => r.id} isLoading={faq.isLoading} error={faq.error} onRetry={() => void faq.refetch()} exportName="faq-entries" initialPageSize={10} empty={L("لا توجد أسئلة شائعة. أضف أول سؤال.","No FAQ entries yet. Add the first question.")} /><p className="text-xs text-muted-foreground">{L("الحذف عملية حقيقية. الواجهة الحالية لا تقبل سبباً للتدقيق عند حذف الأسئلة.","Deletion is a real operation. The current API does not accept an audit reason when deleting an FAQ entry.")}</p></TabsContent>
    </Tabs>
    {pages.error && <ErrorState error={pages.error} onRetry={() => void pages.refetch()} />}
    {faq.error && <ErrorState error={faq.error} onRetry={() => void faq.refetch()} />}
    {editPage && <CmsPageEditor key={editPage.id} page={editPage} allowed onClose={() => setEditPage(null)} />}
    {createFaq && <CmsFaqEditor key="new-faq" faq={null} allowed onClose={() => setCreateFaq(false)} />}
    {editFaq && <CmsFaqEditor key={editFaq.id} faq={editFaq} allowed onClose={() => setEditFaq(null)} />}
    {deleteFaq && <CmsFaqDelete key={deleteFaq.id} faq={deleteFaq} allowed onClose={() => setDeleteFaq(null)} />}
  </div>;
}

export default function Cms() {
  return <CapGate cap="settings.manage"><CmsContent /></CapGate>;
}
