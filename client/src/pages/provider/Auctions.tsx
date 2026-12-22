import { useMemo, useState } from "react";
import { useActingProvider } from "@/components/app/HeaderMenus";
import { useQueries } from "@tanstack/react-query";
import { Link, useLocation, useSearch } from "wouter";
import { ChevronLeft, ChevronRight, Gavel, RefreshCw, ShieldCheck } from "lucide-react";
import { useI18n } from "@/i18n";
import { useMe, providerBase } from "@/lib/me";
import { trpc } from "@/lib/trpc";
import { errMsg, fmtDateTime, fmtNum } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { DataTable, type Column } from "@/components/app/DataTable";
import { AuctionRoom } from "@/pages/shared/DealsViews";
import { AuctionRulesNote, DeadlineCountdown, useProviderCatalog, type RequestRow } from "./_shared";
import { ErrorState, Note, Num, PageHeader, PrivacyNote, Section, Spinner, StatusBadge, Tag } from "@/components/app/ui";

export default function Auctions() {
  const { t, L, dir, locale } = useI18n();
  const [, nav] = useLocation();
  const me = useMe();
  const utils = trpc.useUtils();
  const provider = useActingProvider();
  const catalog = useProviderCatalog();
  const [page, setPage] = useState(1);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const requestedId = new URLSearchParams(useSearch()).get("request") ?? "";
  const roomId = selectedId ?? requestedId;
  const q = trpc.request.opportunities.useQuery({ mode: "auction", page, pageSize: 100 }, { enabled: Boolean(provider) });
  const rows = q.data?.items ?? [];
  const total = q.data?.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / 100));
  const states = useQueries({
    queries: rows.slice(0, 10).map((row) => ({
      queryKey: ["provider-auction-state", row.id],
      queryFn: () => utils.auction.state.fetch({ requestId: row.id }),
      enabled: Boolean(provider),
      refetchInterval: 10_000,
      staleTime: 1_000,
      retry: false,
    })),
  });
  const activeRowIds = useMemo(() => new Set(rows.slice(0, 10).map((row) => row.id)), [rows]);
  const statesById = useMemo(
    () => new Map(rows.slice(0, 10).map((row, index) => [row.id, states[index]])),
    [rows, states],
  );
  const roomView = trpc.request.providerView.useQuery({ id: roomId }, { enabled: Boolean(roomId) && Boolean(provider), retry: false });
  const roomTitle = rows.find((r) => r.id === roomId)?.title ?? roomView.data?.title ?? L("غرفة المزاد", "Auction room");
  const verified = provider?.verificationStatus === "verified";
  const openRoom = (id: string) => setSelectedId(id);
  const closeRoom = () => { setSelectedId(null); if (requestedId) nav(`${providerBase()}/auctions`, { replace: true }); };

  const columns: Column<RequestRow>[] = [
    { key: "title", header: L("المزاد", "Auction"), sortValue: (r) => r.title, searchValue: (r) => `${r.title} ${r.requestNo}`, cell: (r) => <div className="min-w-56 max-w-md"><Link href={`${providerBase()}/opportunities/${r.id}`} onClick={(e) => e.stopPropagation()} className="font-semibold text-navy hover:text-teal dark:text-white">{r.title}</Link><p className="mt-1 text-xs text-muted-foreground"><Num>{r.requestNo}</Num></p></div> },
    { key: "area", header: L("الإمارة", "Emirate"), searchValue: (r) => catalog.regionName(r.emirateCode), cell: (r) => catalog.regionName(r.emirateCode) },
    {
      key: "status", header: t("a.status"),
      searchValue: (r) => { const state = statesById.get(r.id); return state?.data ? t(`st.auction.${state.data.status}`) : ""; },
      cell: (row) => {
        const state = statesById.get(row.id);
        if (!activeRowIds.has(row.id)) return <Tag>{L("الدخول لعرض الحالة", "Enter room for state")}</Tag>;
        if (!state || state.isLoading) return <span className="inline-flex items-center gap-2 text-sm"><Spinner />{t("a.loading")}</span>;
        if (state.error) return <div className="max-w-44"><span title={errMsg(state.error, t)}><Tag tone="red" className="max-w-full truncate">{L("تعذر تحميل الحالة", "State unavailable")}</Tag></span><Button variant="ghost" size="sm" className="mt-1 px-0 text-xs" onClick={() => void state.refetch()}><RefreshCw className="size-3" aria-hidden />{t("a.retry")}</Button></div>;
        return <StatusBadge kind="auction" status={state.data?.status} />;
      },
    },
    {
      key: "start", header: L("يبدأ", "Starts"), cell: (row) => { const state = statesById.get(row.id)?.data; return state ? fmtDateTime(state.startAt, locale) : "—"; },
    },
    {
      key: "end", header: L("ينتهي / المتبقي", "Ends / remaining"), cell: (row) => {
        const state = statesById.get(row.id)?.data;
        if (!state) return "—";
        return <div className="min-w-32"><DeadlineCountdown to={state.endAt} active={state.status === "running"} serverOffsetMs={new Date(state.serverNow).getTime() - Date.now()} /><p className="mt-1 text-xs text-muted-foreground">{fmtDateTime(state.endAt, locale)}</p></div>;
      },
    },
    {
      key: "myBid", header: L("مزايدتي وترتيبي", "My bid / rank"), cell: (row) => {
        const state = statesById.get(row.id)?.data;
        if (!state) return "—";
        return <div className="space-y-1"><p className="num whitespace-nowrap" dir="ltr">{state.myBest == null ? L("لا توجد مزايدة سارية", "No active bid") : <>{state.currency} {fmtNum(state.myBest, 2)}</>}</p><p className="text-xs text-muted-foreground">{state.myRank == null ? L("لم تُرتب بعد", "Not ranked") : <>{L("الترتيب", "Rank")} <Num>#{state.myRank}</Num></>} · <Num>{state.participants}</Num> {L("مشارك", "participants")}</p></div>;
      },
    },
    { key: "action", header: t("a.actions"), cell: (r) => <Button variant="outline" size="sm" onClick={(e) => { e.stopPropagation(); openRoom(r.id); }}><Gavel className="size-4" aria-hidden />{L("غرفة المزاد", "Auction room")}</Button> },
  ];

  return (
    <div className="space-y-6">
      <PageHeader title={t("nav.auctions")} subtitle={L("تابع المزايدات المطابقة لتخصصك، وحدّث عرضك بفارق لا يقل عن الحد الأدنى المعلن.", "Follow auctions matched to your specialization and improve your offer by at least the announced minimum decrement.")} actions={<Button asChild variant="outline"><Link href={`${providerBase()}/opportunities?mode=auction`}>{t("nav.opportunities")}</Link></Button>} />
      <PrivacyNote>{L("المنافسون يظهرون بأسماء مستعارات في غرفة المزاد. لا تعرض المنصة هوياتهم أو أسعارهم التفصيلية خارج القواعد المعلنة.", "Competitors use aliases in the auction room. Their identities and detailed prices are not exposed beyond the announced rules.")}</PrivacyNote>
      {!verified && <Note tone="warn" title={t("pv.verifiedOnly")}><Button asChild variant="outline" size="sm"><Link href={`${providerBase()}/verification`}><ShieldCheck className="size-4" aria-hidden />{t("nav.verification")}</Link></Button></Note>}
      <Section title={L("قبل أن تدخل المزاد", "Before you enter")}>
        <AuctionRulesNote auction={null} />
        <Note tone="legal" className="mt-3">{L("الحالة والوقت المتبقي للصفوف الأولى يُحدَّثان تلقائياً. افتح غرفة أي مزاد لرؤية حالته الحية؛ قد تختلف بيانات الصفوف المؤجلة عن غرفة المزاد.", "Status and countdowns refresh automatically for the first listed rows. Open any auction room for its live state; deferred row data may differ from the live room.")}</Note>
      </Section>
      {catalog.error && <ErrorState error={catalog.error} onRetry={catalog.retry} />}
      {q.error ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : <Section title={L("المزادات المتاحة", "Available auctions")}>
        <DataTable data={rows} columns={columns} rowKey={(r) => r.id} isLoading={q.isLoading || catalog.isLoading} onRowClick={(r) => openRoom(r.id)} initialPageSize={100} pageSizeOptions={[10, 25, 100]} searchPlaceholder={L("ابحث في المزادات المحمّلة", "Search loaded auctions")} exportName="provider-auctions" emptyTitle={L("لا توجد مزادات مطابقة", "No matching auctions")} empty={L("ستظهر هنا المزادات المطابقة لتخصصاتك ومناطق خدمتك. يُراجع موعد البدء والإغلاق من الحالة الحية.", "Auctions matching your specializations and service areas will appear here. Start and close times are checked against the live state.")} footer={total > 100 ? <div className="flex flex-wrap items-center justify-between gap-3"><p className="text-xs text-muted-foreground">{L("الحالة التلقائية للصفوف العشرة الأولى فقط؛ كل غرفة تحمّل حالتها الحية.", "Automatic state loads only for the first ten rows; every room loads its live state.")}</p><div className="flex gap-2"><Button variant="outline" size="sm" disabled={page <= 1} onClick={() => setPage((p) => p - 1)} aria-label={t("a.prev")}><ChevronLeft className="size-4 rtl:rotate-180" aria-hidden />{t("a.prev")}</Button><span className="num py-2 text-sm">{page} / {pages}</span><Button variant="outline" size="sm" disabled={page >= pages} onClick={() => setPage((p) => p + 1)} aria-label={t("a.next")}>{t("a.next")}<ChevronRight className="size-4 rtl:rotate-180" aria-hidden /></Button></div></div> : undefined} />
      </Section>}
      <Sheet open={Boolean(roomId)} onOpenChange={(open) => { if (!open) closeRoom(); }}>
        <SheetContent side={dir === "rtl" ? "left" : "right"} className="w-full overflow-y-auto sm:max-w-5xl">
          <SheetHeader className="px-5 pb-2 pt-6 text-start sm:px-6"><SheetTitle className="pe-6">{roomTitle}</SheetTitle><SheetDescription>{roomView.data?.requestNo ?? L("مزاد عكسي مباشر", "Live reverse auction")}</SheetDescription></SheetHeader>
          <div className="px-4 pb-6 sm:px-6">{roomId && <AuctionRoom requestId={roomId} />}</div>
        </SheetContent>
      </Sheet>
    </div>
  );
}
