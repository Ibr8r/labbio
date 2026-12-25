import { useState } from "react";
import { AlertTriangle, Ban, ClipboardList, FolderInput, Gavel, Search, StickyNote, UserPlus } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { StaffNotes } from "./StaffNotes";
import { toast } from "sonner";
import { useI18n } from "@/i18n";
import { trpc } from "@/lib/trpc";
import { errMsg, fmtDateTime, fmtNum } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { DataTable, type Column } from "@/components/app/DataTable";
import { ErrorState, Money, Note, Num, PageHeader, Section, SimpleSelect, StatCard, StatusBadge, Tag, RefNo, Spinner } from "@/components/app/ui";
import { CategoryBrowser, type PickedCategory } from "@/components/app/CategoryBrowser";
import { CapGate, ReasonDialog, RequiredSearch, ServerPager, useCan, type PagedRow } from "./_shared";

type AdminReqRow = PagedRow<"requests">;

const STATUS_OPTS = ["all", "published", "pending_approval", "closed", "awarded", "partially_awarded", "in_progress", "completed", "cancelled", "expired", "draft"] as const;
const MODE_OPTS = ["all", "rfq", "auction", "sealed"] as const;

function RequestsContent() {
  const { t, L, locale } = useI18n();
  const canModerate = useCan("moderation.manage");
  const utils = trpc.useUtils();
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState<(typeof STATUS_OPTS)[number]>("all");
  const [mode, setMode] = useState<(typeof MODE_OPTS)[number]>("all");
  const [emirateCode, setEmirateCode] = useState("");
  const [zeroQuotesOnly, setZeroQuotesOnly] = useState(() => new URLSearchParams(window.location.search).get("zero") === "1");
  // ?q= opens the list already filtered (the admin number search links here)
  const [q, setQ] = useState(() => new URLSearchParams(window.location.search).get("q") ?? "");
  const [target, setTarget] = useState<AdminReqRow | null>(null);
  const [reason, setReason] = useState("");
  const [moveTarget, setMoveTarget] = useState<AdminReqRow | null>(null);
  const [inviteTarget, setInviteTarget] = useState<AdminReqRow | null>(null);
  const [notesTarget, setNotesTarget] = useState<AdminReqRow | null>(null);
  const [moveTo, setMoveTo] = useState<PickedCategory | null>(null);
  const [moveReason, setMoveReason] = useState("");
  const moveMut = trpc.admin.recategorizeRequest.useMutation({
    onSuccess: async (res) => {
      toast.success(L(`نُقل الطلب. أُبلغ ${res.newlyMatched} مزوداً جديداً مطابقاً، وأُبلغ صاحب الطلب.`, `Request moved. ${res.newlyMatched} newly matching providers and the buyer were told.`));
      setMoveTarget(null); setMoveTo(null); setMoveReason("");
      await utils.admin.requests.invalidate();
    },
    onError: (e) => toast.error(errMsg(e, t)),
  });

  const regions = trpc.catalog.regions.useQuery();
  const query = trpc.admin.requests.useQuery({
    page,
    pageSize: 25,
    status,
    mode,
    ...(emirateCode ? { emirateCode } : {}),
    zeroQuotesOnly,
    ...(q ? { q } : {}),
  });

  const cancelMut = trpc.admin.moderateRequest.useMutation({
    onSuccess: async () => {
      toast.success(L("تم إيقاف الطلب وتسجيل السبب في سجل التدقيق.", "Request cancelled and recorded in the audit log."));
      setTarget(null);
      setReason("");
      await Promise.all([utils.admin.requests.invalidate(), utils.admin.dashboard.invalidate(), utils.admin.operationsOverview.invalidate()]);
    },
    onError: (e) => toast.error(errMsg(e, t)),
  });

  const emirates = (regions.data ?? []).filter((r) => r.kind === "emirate");
  const regionLabel = (code: string | null) => {
    if (!code) return L("كل الإمارات", "All emirates");
    const found = emirates.find((r) => r.code === code);
    return found ? (locale === "ar" ? found.nameAr : found.nameEn) : code;
  };

  const columns: Column<AdminReqRow>[] = [
    {
      key: "request",
      header: L("الطلب", "Request"),
      searchValue: (r) => `${r.requestNo} ${r.auctionNo ?? ""} ${r.tenderNo ?? ""} ${r.buyerAccountNo ?? ""} ${r.buyerOrg?.orgNo ?? ""} ${r.title} ${r.buyerName ?? ""} ${r.buyerEmail ?? ""}`,
      cell: (r) => (
        <div className="min-w-52 max-w-sm">
          <p className="font-semibold text-navy dark:text-white">{r.title}</p>
          <p className="mt-0.5 text-xs text-muted-foreground">
            <RefNo no={r.requestNo} /> · {locale === "ar" ? r.categoryNameAr ?? "—" : r.categoryNameEn ?? "—"}
          </p>
          {(r.auctionNo || r.tenderNo) && <p className="mt-0.5 text-xs text-muted-foreground">
            {r.auctionNo && <>{L("المزاد:", "Auction:")} <RefNo no={r.auctionNo} /></>}{r.auctionNo && r.tenderNo ? " · " : ""}{r.tenderNo && <>{L("المناقصة:", "Tender:")} <RefNo no={r.tenderNo} /></>}
          </p>}
          <p className="mt-0.5 text-xs text-muted-foreground">
            {L("المشتري:", "Buyer:")} {r.buyerName ?? `#${r.buyerUserId}`}{r.buyerEmail ? ` (${r.buyerEmail})` : ""} · <RefNo no={r.buyerAccountNo} />
          </p>
          {r.buyerOrg && <p className="mt-0.5 text-xs text-muted-foreground">
            {L("باسم الشركة:", "For company:")} {locale === "ar" ? r.buyerOrg.nameAr : r.buyerOrg.nameEn} · <RefNo no={r.buyerOrg.orgNo} />
          </p>}
        </div>
      ),
    },
    {
      key: "status",
      header: t("a.status"),
      cell: (r) => (
        <div className="flex flex-wrap gap-1.5">
          <StatusBadge kind="request" status={r.status} />
          <Tag tone={r.competitionMode === "auction" ? "gold" : r.competitionMode === "sealed" ? "blue" : "neutral"}>{t(`mode.${r.competitionMode}`)}</Tag>
          {r.auctionStatus && <StatusBadge kind="auction" status={r.auctionStatus} />}
        </div>
      ),
    },
    {
      key: "area",
      header: L("المنطقة", "Area"),
      cell: (r) => <span>{regionLabel(r.emirateCode)}{r.city ? ` · ${r.city}` : ""}</span>,
    },
    {
      key: "supply",
      header: L("العروض / المطابقون", "Offers / matches"),
      sortValue: (r) => r.quotesCount,
      cell: (r) => (
        <div className="flex flex-wrap items-center gap-1.5">
          <Tag tone={r.status === "published" && r.quotesCount === 0 ? "red" : "teal"}>
            <Num>{r.quotesCount}</Num> {L("عروض", "offers")}
          </Tag>
          {r.status === "published" && (
            <Tag tone={r.matchingCount === 0 ? "amber" : "neutral"}>
              <Num>{r.matchingCount}</Num> {L("مزود مطابق", "matched")}
            </Tag>
          )}
        </div>
      ),
    },
    {
      key: "budget",
      header: t("m.budget"),
      cell: (r) => (r.budget != null ? <Money value={r.budget} currency={r.currency} /> : "—"),
    },
    {
      key: "deadline",
      header: L("آخر موعد", "Deadline"),
      cell: (r) => <span className="whitespace-nowrap text-xs">{fmtDateTime(r.quotesDeadline, locale)}</span>,
    },
    {
      key: "actions",
      header: t("a.actions"),
      cell: (r) => (
        <div className="flex flex-wrap gap-1.5">
          {canModerate && ["draft", "pending_approval", "published"].includes(r.status) && (
            <Button size="sm" variant="outline" onClick={() => { setMoveTarget(r); setMoveTo(null); setMoveReason(""); }}>
              <FolderInput className="size-3.5" aria-hidden />
              {L("تغيير التصنيف", "Change category")}
            </Button>
          )}
          {canModerate && r.status === "published" && (
            <Button size="sm" variant="outline" onClick={() => setInviteTarget(r)} data-testid="admin-invite-open">
              <UserPlus className="size-3.5" aria-hidden />
              {L("دعوة مزودين", "Invite providers")}
            </Button>
          )}
          <Button size="sm" variant="ghost" onClick={() => setNotesTarget(r)} aria-label={L("ملاحظات الفريق", "Staff notes")}>
            <StickyNote className="size-3.5" aria-hidden />
          </Button>
          {canModerate && r.status !== "cancelled" && r.status !== "completed" ? (
            <Button
              size="sm"
              variant="outline"
              className="text-destructive hover:text-destructive"
              onClick={() => {
                setTarget(r);
                setReason("");
              }}
            >
              <Ban className="size-3.5" aria-hidden />
              {L("إيقاف", "Cancel")}
            </Button>
          ) : (
            <span className="text-xs text-muted-foreground">—</span>
          )}
        </div>
      ),
    },
  ];

  const sum = query.data?.summary;

  return (
    <div className="space-y-6">
      <PageHeader
        title={t("nav.adminRequests")}
        subtitle={L("متابعة جميع الطلبات والمزادات المنشورة ورصد الطلبات بلا عروض أو بلا مزودين مطابقين للتدخل السريع.", "Monitor all requests and auctions, and spot published requests with zero offers or zero matched providers.")}
      />

      {sum && (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <StatCard label={L("إجمالي الطلبات", "Total requests")} value={<Num>{fmtNum(sum.totalAll)}</Num>} icon={<ClipboardList className="size-5" />} />
          <StatCard label={L("طلبات منشورة الآن", "Published now")} value={<Num>{fmtNum(sum.published)}</Num>} icon={<Search className="size-5" />} tone="teal" />
          <StatCard label={L("منشورة بلا عروض", "Published with 0 offers")} value={<Num>{fmtNum(sum.zeroQuotesPublished)}</Num>} icon={<AlertTriangle className="size-5" />} tone={sum.zeroQuotesPublished > 0 ? "gold" : "default"} />
          <StatCard label={L("منشورة بلا مزودين مطابقين", "Published with 0 matched providers")} value={<Num>{fmtNum(sum.zeroMatchesPublished)}</Num>} icon={<Gavel className="size-5" />} tone={sum.zeroMatchesPublished > 0 ? "danger" : "default"} />
        </div>
      )}

      <Section title={L("سجل الطلبات والمزادات", "Requests & auctions register")}>
        <div className="mb-4 flex flex-col gap-3">
          <div className="flex flex-wrap items-center gap-3">
            <RequiredSearch
              value={q}
              onSearch={(v) => {
                setQ(v);
                setPage(1);
              }}
              placeholder={L("ابحث برقم الطلب أو العنوان أو اسم المشتري", "Search by request no., title, or buyer")}
              busy={query.isFetching}
            />
            <label className="flex cursor-pointer items-center gap-2 rounded-lg border border-border bg-card px-3 py-2 text-sm">
              <Checkbox
                checked={zeroQuotesOnly}
                onCheckedChange={(v) => {
                  setZeroQuotesOnly(v === true);
                  setPage(1);
                }}
              />
              <span>{L("الطلبات المنشورة بلا عروض فقط", "Published with 0 offers only")}</span>
            </label>
          </div>
          <div className="grid gap-3 sm:grid-cols-3">
            <SimpleSelect
              value={status}
              onChange={(v) => {
                setStatus(v as (typeof STATUS_OPTS)[number]);
                setPage(1);
              }}
              options={STATUS_OPTS.map((s) => ({ value: s, label: s === "all" ? L("كل الحالات", "All statuses") : t(`st.request.${s}`) }))}
              ariaLabel={t("a.status")}
            />
            <SimpleSelect
              value={mode}
              onChange={(v) => {
                setMode(v as (typeof MODE_OPTS)[number]);
                setPage(1);
              }}
              options={MODE_OPTS.map((m) => ({ value: m, label: m === "all" ? L("كل أنواع المنافسة", "All competition modes") : t(`mode.${m}`) }))}
              ariaLabel={L("نوع المنافسة", "Competition mode")}
            />
            <SimpleSelect
              value={emirateCode}
              onChange={(v) => {
                setEmirateCode(v);
                setPage(1);
              }}
              options={[{ value: "", label: L("كل الإمارات", "All emirates") }, ...emirates.map((e) => ({ value: e.code, label: locale === "ar" ? e.nameAr : e.nameEn }))]}
              ariaLabel={L("الإمارة", "Emirate")}
            />
          </div>
        </div>

        {query.error ? (
          <ErrorState error={query.error} onRetry={() => void query.refetch()} />
        ) : (
          <>
            <DataTable mobileCards
              data={query.data?.items}
              columns={columns}
              rowKey={(r) => r.id}
              isLoading={query.isLoading}
              exportName="admin-requests"
              initialPageSize={25}
              pageSizeOptions={[25]}
              emptyTitle={L("لا توجد طلبات مطابقة للمرشحات", "No matching requests")}
            />
            {query.data && <ServerPager total={query.data.total} page={page} pageSize={25} onPage={setPage} busy={query.isFetching} />}
          </>
        )}
      </Section>

      {!canModerate && (
        <Note tone="info">
          {L("صلاحيتك تتيح المراقبة فقط؛ يلزم دور إشراف أو مدير منصة لإيقاف طلب مخالف.", "Your role allows read-only monitoring; moderation capability is required to cancel a request.")}
        </Note>
      )}

      {inviteTarget && <InviteProvidersDialog request={inviteTarget} onClose={() => setInviteTarget(null)} />}
      <Dialog open={Boolean(notesTarget)} onOpenChange={(v) => { if (!v) setNotesTarget(null); }}>
        <DialogContent className="max-h-[85dvh] overflow-y-auto sm:max-w-lg">
          <DialogHeader><DialogTitle>{L("ملاحظات الفريق على الطلب", "Staff notes on the request")}</DialogTitle><DialogDescription>{notesTarget ? `${notesTarget.requestNo} — ${notesTarget.title}` : ""}</DialogDescription></DialogHeader>
          {notesTarget && <StaffNotes entityType="request" entityId={notesTarget.id} />}
        </DialogContent>
      </Dialog>

      <ReasonDialog
        open={Boolean(moveTarget)}
        onOpenChange={(open) => { if (!open) setMoveTarget(null); }}
        title={L("نقل الطلب إلى تصنيف آخر", "Move the request to another category")}
        description={moveTarget ? `${moveTarget.requestNo} — ${moveTarget.title} · ${L("الحالي:", "Now:")} ${(locale === "ar" ? moveTarget.categoryNameAr : moveTarget.categoryNameEn) ?? "—"}` : undefined}
        reason={moveReason}
        setReason={setMoveReason}
        pending={moveMut.isPending}
        disabledReason={moveTo ? undefined : L("اختر التصنيف الجديد أولاً", "Choose the new category first")}
        confirmLabel={L("نقل الطلب", "Move request")}
        onConfirm={() => { if (moveTarget && moveTo) moveMut.mutate({ requestId: moveTarget.id, categoryId: moveTo.id, reason: moveReason.trim() }); }}
      >
        <div className="space-y-2">
          {moveTo && <p className="text-sm">{L("التصنيف الجديد:", "New category:")} <strong>{moveTo.breadcrumb.map((c) => (locale === "ar" ? c.nameAr : c.nameEn)).join(" › ")}</strong></p>}
          <div className="max-h-72 overflow-y-auto rounded-lg border border-border p-2"><CategoryBrowser onPick={setMoveTo} selected={moveTo ? new Set([moveTo.id]) : undefined} excludeRegulated /></div>
          <p className="text-xs text-muted-foreground">{L("تبقى العروض الحالية. يُبلَّغ المزودون المطابقون للتصنيف الجديد فقط إن لم يكونوا مطابقين من قبل، ويُبلَّغ صاحب الطلب بالسبب.", "Existing offers stay. Providers who match the new category are told only if they did not match before; the buyer is told the reason.")}</p>
        </div>
      </ReasonDialog>

      <ReasonDialog
        open={Boolean(target)}
        onOpenChange={(open) => {
          if (!open) setTarget(null);
        }}
        title={L("إيقاف الطلب من قبل الإدارة", "Cancel request (admin moderation)")}
        description={target ? `${target.requestNo} — ${target.title}` : undefined}
        reason={reason}
        setReason={setReason}
        destructive
        pending={cancelMut.isPending}
        confirmLabel={L("تأكيد إيقاف الطلب", "Confirm cancellation")}
        onConfirm={() => {
          if (!target) return;
          cancelMut.mutate({ requestId: target.id, action: "cancel", reason: reason.trim() });
        }}
      />
    </div>
  );
}

export default function AdminRequests() {
  return (
    <CapGate cap="reports.view">
      <RequestsContent />
    </CapGate>
  );
}

/** Staff pick providers (in the request's category first, or by name/number) and invite them; each is told once. */
function InviteProvidersDialog({ request, onClose }: { request: AdminReqRow; onClose: () => void }) {
  const { t, L } = useI18n();
  const [q, setQ] = useState("");
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [reason, setReason] = useState("");
  const cand = trpc.adminTools.inviteCandidates.useQuery({ requestId: request.id, ...(q.trim().length >= 2 ? { q: q.trim() } : {}) });
  const invite = trpc.adminTools.inviteProviders.useMutation({
    onSuccess: (r) => { toast.success(L(`أُرسلت ${r.invited} دعوة${r.skipped ? `، وتُرك ${r.skipped} مدعوّ من قبل` : ""}.`, `${r.invited} invited${r.skipped ? `, ${r.skipped} already invited` : ""}.`)); onClose(); },
    onError: (e) => toast.error(errMsg(e, t)),
  });
  const toggle = (id: number) => setPicked((p) => { const n = new Set(p); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  return (
    <ReasonDialog
      open onOpenChange={(v) => { if (!v) onClose(); }}
      title={L("دعوة مزودين إلى الطلب", "Invite providers to the request")}
      description={`${request.requestNo} — ${request.title}`}
      reason={reason} setReason={setReason}
      pending={invite.isPending}
      disabledReason={picked.size ? undefined : L("اختر مزوداً واحداً على الأقل", "Choose at least one provider")}
      confirmLabel={L(`دعوة (${picked.size})`, `Invite (${picked.size})`)}
      onConfirm={() => invite.mutate({ requestId: request.id, providerUserIds: [...picked], reason: reason.trim() })}
    >
      <div className="space-y-2" data-testid="admin-invite-dialog">
        <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder={L("ابحث باسم المزود أو رقمه، أو اترك فارغاً لمزودي نفس التصنيف", "Search by provider name or number, or leave empty for providers in this category")} />
        <div className="max-h-64 overflow-y-auto rounded-lg border border-border">
          {cand.isLoading ? <div className="p-3"><Spinner /></div> : cand.error ? <ErrorState error={cand.error} onRetry={() => void cand.refetch()} /> : (
            <ul className="divide-y">
              {(cand.data?.candidates ?? []).map((p) => (
                <li key={p.userId}>
                  <label className="flex cursor-pointer items-center gap-3 px-3 py-2 text-sm">
                    <Checkbox checked={picked.has(p.userId) || p.invited} disabled={p.invited} onCheckedChange={() => toggle(p.userId)} />
                    <span className="min-w-0 flex-1"><span className="block truncate font-medium">{p.name}</span><span className="text-xs text-muted-foreground">{p.providerNo ?? ""}{p.inCategory ? ` · ${L("في نفس التصنيف", "Same category")}` : ""}{p.invited ? ` · ${L("مدعوّ", "Invited")}` : ""}</span></span>
                    <StatusBadge kind="verif" status={p.verificationStatus} />
                  </label>
                </li>
              ))}
              {!cand.data?.candidates.length && <li className="p-3 text-sm text-muted-foreground">{L("لا مزودين مطابقين.", "No matching providers.")}</li>}
            </ul>
          )}
        </div>
      </div>
    </ReasonDialog>
  );
}
