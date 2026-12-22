import { useState } from "react";
import { LossReasonTags } from "../buyer/LossReasons";
import { Link, useLocation, useSearch } from "wouter";
import { ChevronLeft, ChevronRight, Eye } from "lucide-react";
import { useI18n } from "@/i18n";
import { useMe, providerBase } from "@/lib/me";
import { trpc } from "@/lib/trpc";
import { fmtDate, fmtDateTime } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { DataTable, type Column } from "@/components/app/DataTable";
import { EmptyState, ErrorState, Money, Note, Num, PageHeader, PrivacyNote, Section, SimpleSelect, StatusBadge } from "@/components/app/ui";
import { QuoteDetailSheet, QUOTE_STATUSES, type QuoteRow } from "./_shared";

export default function Quotes() {
  const { t, L, locale } = useI18n();
  const [, nav] = useLocation();
  const me = useMe();
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState("");
  const search = useSearch();
  const [selectedId, setSelectedId] = useState<string | null>(() => new URLSearchParams(search).get("quote"));
  const q = trpc.quote.mine.useQuery({ page, pageSize: 100, ...(status ? { status } : {}) }, { enabled: Boolean(me.data?.provider) });
  const rows = q.data?.items ?? [];
  const total = q.data?.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / 100));
  const selectedRow = rows.find((r) => r.id === selectedId);
  const columns: Column<QuoteRow>[] = [
    {
      key: "request", header: L("الطلب", "Request"),
      searchValue: (r) => `${r.requestNo} ${r.requestTitle} ${r.quoteNo}`,
      sortValue: (r) => r.requestTitle,
      cell: (r) => <div className="min-w-52 max-w-md"><p className="font-semibold">{r.requestTitle}</p><p className="mt-1 text-xs text-muted-foreground"><Num>{r.requestNo}</Num> · <Num>{r.quoteNo}</Num></p></div>,
    },
    { key: "status", header: t("a.status"), cell: (r) => <div className="space-y-1"><StatusBadge kind="quote" status={r.status} />{r.lossReasons.length > 0 && <div className="max-w-56"><p className="text-xs text-muted-foreground">{L("سبب عدم الاختيار:", "Why not chosen:")}</p><LossReasonTags codes={r.lossReasons} className="mt-1" /></div>}{r.position && <p data-testid="offer-position" className="max-w-56 text-xs text-muted-foreground" title={L("ترتيب عرضك بين العروض، دون أسعار أو أسماء الآخرين (يظهر من 3 عروض)", "Your offer's rank among the offers, without others' prices or names (from 3 offers)")}>{positionText(r.position, L)}</p>}</div>, searchValue: (r) => t(`st.quote.${r.status}`) },
    { key: "total", header: t("m.total"), cell: (r) => <Money value={r.grandTotal} currency={r.currency} className="font-semibold" />, sortValue: (r) => Number(r.grandTotal) },
    { key: "submitted", header: L("تاريخ التقديم", "Submitted"), cell: (r) => fmtDateTime(r.submittedAt, locale), sortValue: (r) => r.submittedAt ? new Date(r.submittedAt).getTime() : null },
    { key: "valid", header: L("صالح حتى", "Valid until"), cell: (r) => fmtDate(r.validUntil, locale), sortValue: (r) => r.validUntil ? new Date(r.validUntil).getTime() : null },
    {
      key: "actions", header: t("a.actions"),
      cell: (r) => <div className="flex flex-wrap items-center gap-1"><Button variant="ghost" size="sm" onClick={(e) => { e.stopPropagation(); setSelectedId(r.id); }}><Eye className="size-4" aria-hidden />{t("a.details")}</Button>{r.status === "accepted" && <><Button variant="link" size="sm" asChild onClick={(e) => e.stopPropagation()}><Link href={`${providerBase()}/contracts`}>{t("nav.contracts")}</Link></Button><Button variant="link" size="sm" asChild onClick={(e) => e.stopPropagation()}><Link href={`${providerBase()}/projects`}>{t("nav.projects")}</Link></Button></>}</div>,
    },
  ];

  return (
    <div className="space-y-6">
      <PageHeader title={t("nav.quotes")} subtitle={L("راجع مسوداتك، تابع قرارات العميل، وافتح تفاصيل كل عرض وإصداراته.", "Review your drafts, follow buyer decisions and inspect each offer and its revisions.")} />
      <PrivacyNote>{L("لا تعرض هذه القائمة هوية المشتري قبل الترسية. الأسعار والمرفقات الخاصة تبقى وفق صلاحيات الطلب، وكل عرض مرتبط بطلب محدد.", "This list does not reveal buyer identity before award. Prices and private attachments follow request permissions, and every offer belongs to a specific request.")}</PrivacyNote>
      <Section title={L("عروضي المسجّلة", "My recorded offers")} description={q.data ? <><Num>{total}</Num> {L("عرض", "offers")}</> : undefined}>
        <div className="mb-4 max-w-sm"><SimpleSelect value={status} onChange={(v) => { setStatus(v); setPage(1); }} options={QUOTE_STATUSES.map((v) => ({ value: v, label: t(`st.quote.${v}`) }))} placeholder={L("كل الحالات", "All statuses")} ariaLabel={L("تصفية حالة العرض", "Filter offer status")} /></div>
        {q.error ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : <DataTable key={`${page}:${status}`} data={rows} columns={columns} rowKey={(r) => r.id} isLoading={q.isLoading} onRetry={() => void q.refetch()} onRowClick={(r) => setSelectedId(r.id)} initialPageSize={100} pageSizeOptions={[25, 50, 100]} searchPlaceholder={L("ابحث في العروض المحمّلة", "Search loaded offers")} exportName="provider-quotes" emptyTitle={L("لم تُسجّل أي عروض بعد", "No offers recorded yet")} empty={L("ابدأ من الفرص المتاحة وقدّم عرضاً مطابقاً لشروط الطلب. لا نعرض عروضاً أو مبالغ افتراضية.", "Start with an available opportunity and submit an offer matching the request terms. No invented offers or amounts are shown.")} footer={total > 100 ? <div className="flex flex-wrap items-center justify-between gap-3"><p className="text-xs text-muted-foreground">{L("البحث والتصدير يشمّلان الصفحة المحمّلة.", "Search and export cover the loaded page.")}</p><div className="flex gap-2"><Button variant="outline" size="sm" disabled={page <= 1} onClick={() => setPage((p) => p - 1)} aria-label={t("a.prev")}><ChevronLeft className="size-4 rtl:rotate-180" aria-hidden />{t("a.prev")}</Button><span className="num py-2 text-sm">{page} / {pages}</span><Button variant="outline" size="sm" disabled={page >= pages} onClick={() => setPage((p) => p + 1)} aria-label={t("a.next")}>{t("a.next")}<ChevronRight className="size-4 rtl:rotate-180" aria-hidden /></Button></div></div> : undefined} />}
      </Section>
      {selectedId && !selectedRow && !q.isLoading && <EmptyState title={L("العرض غير موجود في الصفحة المحمّلة", "Offer not in the loaded page")} hint={L("اختر العرض من الجدول، أو غيّر المرشحات والصفحة للوصول إليه.", "Select an offer from the table, or change filters and the page to find it.")} />}
      <Note tone="legal">{t("m.noFunds")} {t("m.noTaxInvoice")}</Note>
      <QuoteDetailSheet quote={selectedRow ?? (selectedId ? { id: selectedId, requestId: "" } : null)} open={Boolean(selectedId)} onOpenChange={(open) => { if (!open) { setSelectedId(null); nav(`${providerBase()}/quotes`, { replace: true }); } }} />
    </div>
  );
}

/** «سعرك الأعلى من 5 عروض · مدتك الأقصر» / «ترتيب سعرك 2 من 5 (1 = الأرخص)». */
function positionText(p: { offers: number; priceRank: number; timelineRank: number | null; timelineOf: number }, L: (a: string, e: string) => string): string {
  const price = p.priceRank === 1 ? L(`سعرك الأقل من ${p.offers} عروض`, `Lowest price of ${p.offers}`)
    : p.priceRank === p.offers ? L(`سعرك الأعلى من ${p.offers} عروض`, `Highest price of ${p.offers}`)
    : L(`ترتيب سعرك ${p.priceRank} من ${p.offers} (1 = الأرخص)`, `Price rank ${p.priceRank} of ${p.offers} (1 = cheapest)`);
  if (p.timelineRank == null) return price;
  const time = p.timelineRank === 1 ? L("مدتك الأقصر", "shortest timeline")
    : p.timelineRank === p.timelineOf ? L("مدتك الأطول", "longest timeline")
    : L(`ترتيب مدتك ${p.timelineRank} من ${p.timelineOf} (1 = الأقصر)`, `timeline rank ${p.timelineRank} of ${p.timelineOf} (1 = shortest)`);
  return `${price} · ${time}`;
}
