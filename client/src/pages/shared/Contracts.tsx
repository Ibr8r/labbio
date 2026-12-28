import { useAccountKey } from "@/components/app/HeaderMenus";
import { PaymentPlanView } from "@/components/app/PaymentPlan";
import type { PaymentPlan } from "@shared/paymentPlan";
import { useState } from "react";
import { useUrlState } from "@/lib/listContext";
import { RelatedRecords } from "./RelatedRecords";
import { Link, useLocation } from "wouter";
import { toast } from "sonner";
import { ArrowRight, FileText, PenLine, Star, X } from "lucide-react";
import { BoardChip, BoardClear, BoardPager, BoardTabs, BoardToolbar, useBoardView, type BoardTab } from "@/components/app/ListBoard";
import { CONTRACT_GROUPS, DEAL_PERIODS, type ContractGroup } from "@shared/dealGroups";
import { SIGNING_DEADLINE_DAYS, signingDeadline, signingOverdue } from "@shared/signingDeadline";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { DataTable, type Column } from "@/components/app/DataTable";
import { PageHeader, Section, KV, StatusBadge, Money, Num, Note, PrivacyNote, EmptyState, ErrorState, PageSkeleton, Spinner, Field, Tag, ConfirmDialog, SimpleSelect, SkeletonRows } from "@/components/app/ui";
import { trpc } from "@/lib/trpc";
import { useI18n } from "@/i18n";
import { fmtDate, fmtDateTime, errMsg } from "@/lib/format";
import { openPdf, pdfUrl } from "@/lib/upload";
import { orgName } from "@/lib/orgName";
import { useDebounced } from "../buyer/_shared";
import { BackLink, BackLinks, PeriodField, QueryErrorRetry, useScopeBase, type Scope, type Outputs, type ContractData, useCanonicalArea } from "./common";

type ContractRow = Outputs["contract"]["list"]["items"][number];
type Snapshot = {
  request?: { title?: string | null; description?: string | null; paymentTerms?: string | null; warrantyMonths?: number | null; siteVisitRequired?: boolean; buyerPrivateAddress?: unknown };
  quotation?: { pricingModel?: string; notes?: string | null; inclusions?: string | null; exclusions?: string | null; alternatives?: string | null; timelineDays?: number | null; paymentTerms?: string | null; paymentPlan?: PaymentPlan | null; taxSnapshot?: unknown };
  provider?: { displayName?: string; legalName?: string | null };
  items?: Array<{ description: string; quantity: string; unit?: string | null; unitPrice: string; taxRatePct: string; lineNet: string; taxAmount: string; lineTotal: string }>;
  termsDraft?: boolean;
  partial?: boolean;
};
function snapshotOf(c: { snapshot: unknown }): Snapshot { return (c.snapshot && typeof c.snapshot === "object" ? c.snapshot : {}) as Snapshot; }

type ContractTab = ContractGroup | "all";
const CONTRACT_STATUSES = ["draft", "issued", "signed_buyer", "signed_provider", "active", "completed", "cancelled", "disputed"];

/** Contracts and purchase orders in the «My requests» style: tabs with counts, one search, «Filter», cards or table (remembered). */
export function ContractsList({ scope, orgId, embedded }: { scope: Scope; orgId?: string; embedded?: boolean }) {
  const { t, L, locale } = useI18n();
  const base = useScopeBase(scope);
  const [, nav] = useLocation();
  const params = new URLSearchParams(window.location.search);
  const [tab, setTab] = useUrlState<ContractTab>("tab", () => { const v = params.get("tab"); return v && v in CONTRACT_GROUPS ? (v as ContractGroup) : "all"; });
  // an older dashboard link opens the list on one status (?status=active): kept as a removable chip
  const [status, setStatus] = useUrlState("status", () => { const v = params.get("status") ?? ""; return CONTRACT_STATUSES.includes(v) ? v : ""; });
  const [search, setSearch] = useUrlState("q", "");
  const qText = useDebounced(search);
  const [docType, setDocType] = useUrlState<"" | "contract" | "lpo">("doc", "", ["", "contract", "lpo"]);
  const [period, setPeriod] = useUrlState<"" | (typeof DEAL_PERIODS)[number]>("period", "", ["", ...DEAL_PERIODS]);
  const [page, setPage] = useUrlState("page", 1);
  const [view, setView] = useBoardView(`labbio-contracts-view-${scope}`, true, orgId || scope === "provider" ? "table" : "cards");
  const pageSize = view === "table" ? 25 : 24;
  const account = useAccountKey();
  const q = trpc.contract.list.useQuery({ page, pageSize, status: status || undefined, orgId, docType: docType || undefined, account, group: tab === "all" ? undefined : tab, q: qText.trim() || undefined, period: period || undefined }, { retry: 1, enabled: Boolean(orgId || account), placeholderData: (prev) => prev });
  const qError = q.data ? (q.error as Error | null) : null;
  const reset = () => setPage(1);
  const typeLabel = (type: string) => type === "purchase_order" || type === "lpo" ? L("أمر شراء محلي (LPO)", "Local purchase order (LPO)") : type === "rental_agreement" ? L("عقد إيجار", "Rental agreement") : L("عقد خدمات", "Service contract");
  const columns: Column<ContractRow>[] = [
    { key: "number", header: L("العقد / أمر الشراء", "Contract / PO"), cell: r => <span className="whitespace-nowrap font-semibold text-teal" dir="ltr">{r.contractNo}</span>, searchValue: r => r.contractNo, sortValue: r => r.contractNo },
    { key: "request", header: t("nav.requests"), cell: r => <div><p className="font-medium">{r.request?.title ?? "—"}</p><p className="mt-0.5 text-xs text-muted-foreground" dir="ltr">{r.request?.requestNo ?? "—"}</p></div>, searchValue: r => `${r.request?.title ?? ""} ${r.request?.requestNo ?? ""}` },
    { key: "type", header: L("نوع المستند", "Document type"), cell: r => typeLabel(r.type), searchValue: r => typeLabel(r.type), hideOnMobile: true },
    { key: "provider", header: L("مزود الخدمة", "Provider"), cell: r => snapshotOf(r).provider?.displayName ?? L("غير متاح", "Not available"), searchValue: r => snapshotOf(r).provider?.displayName ?? "" },
    { key: "total", header: L("القيمة الأساسية", "Base value"), cell: r => <Money value={r.total} currency={r.currency} />, csv: r => `${r.currency} ${r.total}`, sortValue: r => Number(r.total) },
    { key: "status", header: t("a.status"), cell: r => <StatusBadge kind="contract" status={r.status} />, searchValue: r => t(`st.contract.${r.status}`), sortValue: r => r.status },
    { key: "date", header: t("a.date"), cell: r => fmtDate(r.issuedAt, locale), sortValue: r => r.issuedAt.getTime(), hideOnMobile: true },
  ];
  // one search box: the list's own search runs on the server, so the table's page-only search is left out
  const tableColumns = columns.map(({ searchValue: _s, ...c }) => c);
  const groups = q.data?.groups;
  const total = q.data?.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const tabs: Array<BoardTab<ContractTab>> = [
    { key: "sign", label: L("بانتظار التوقيع", "Awaiting signature"), count: groups?.sign, tone: "amber" },
    { key: "active", label: L("سارية", "In force"), count: groups?.active },
    { key: "done", label: L("مكتملة", "Completed"), count: groups?.done },
    { key: "ended", label: L("ملغاة", "Cancelled"), count: groups?.ended, hideWhenEmpty: true },
    { key: "all", label: L("الكل", "All"), count: groups?.all },
  ];
  const activeFilters = [docType, period].filter(Boolean).length;
  const filterPanel = <div className="grid gap-3 sm:grid-cols-2">
    <Field label={L("نوع المستند", "Document type")}><SimpleSelect value={docType} onChange={(v) => { setDocType(v as typeof docType); reset(); }} ariaLabel={L("نوع المستند", "Document type")} options={[{ value: "", label: L("الكل", "All") }, { value: "contract", label: L("عقود", "Contracts") }, { value: "lpo", label: L("أوامر الشراء (LPO)", "Purchase orders (LPO)") }]} /></Field>
    <PeriodField value={period} onChange={(v) => { setPeriod(v); reset(); }} label={L("تاريخ الإصدار", "Issued")} />
    {activeFilters > 0 && <BoardClear onClick={() => { setDocType(""); setPeriod(""); reset(); }} />}
  </div>;
  const href = (r: ContractRow) => `${base}/contracts/${r.id}`;
  function nextStep(r: ContractRow): { label: string; to: string; primary?: boolean } {
    if (r.mySignatureDue) return { label: L("راجع ووقّع", "Review & sign"), to: href(r), primary: true };
    if (["issued", "signed_buyer", "signed_provider"].includes(r.status)) return { label: L("بانتظار توقيع الطرف الآخر", "Awaiting the other party"), to: href(r) };
    if (r.project && ["active", "disputed"].includes(r.status)) return { label: L("تابع المعاملة", "Follow the transaction"), to: `${base}/projects/${r.project.id}` };
    return { label: L("عرض المستند", "View document"), to: href(r) };
  }
  const list = q.isLoading ? <SkeletonRows rows={4} /> : !(q.data?.items.length)
    ? <EmptyState title={L("لا توجد عقود هنا", "No contracts here")} hint={search || activeFilters || status ? L("جرّب بحثاً آخر أو امسح التصفية.", "Try another search or clear the filters.") : L("تنشأ العقود بعد ترسية عرض.", "Contracts are created after an offer is awarded.")} />
    : <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3" data-testid="contract-cards">{q.data.items.map((r) => { const n = nextStep(r); const prov = snapshotOf(r).provider?.displayName; return <li key={r.id} className="surface flex flex-col gap-3 p-4" data-testid="contract-card">
      <div className="flex items-start justify-between gap-2"><Link href={href(r)} className="min-w-0 font-semibold leading-snug text-foreground hover:text-teal">{r.request?.title ?? typeLabel(r.type)}</Link><StatusBadge kind="contract" status={r.status} /></div>
      <div className="flex flex-wrap items-center gap-1.5 text-xs"><Tag>{typeLabel(r.type)}</Tag>{r.side === "buyer" && prov && <span className="text-muted-foreground">{prov}</span>}<span className="num ms-auto text-muted-foreground" dir="ltr">{r.contractNo}</span></div>
      <div className="space-y-1 text-sm"><Money value={r.total} currency={r.currency} className="font-semibold" /><p className="text-xs text-muted-foreground">{L("صدر في", "Issued")} {fmtDate(r.issuedAt, locale)}{r.project && <> · <span className="num" dir="ltr">{r.project.projectNo}</span></>}</p></div>
      <div className="mt-auto"><Button size="sm" variant={n.primary ? "default" : "outline"} className="w-full" asChild><Link href={n.to}>{n.label}<ArrowRight className="size-4 rtl:rotate-180" aria-hidden /></Link></Button></div>
    </li>; })}</ul>;
  return <div className="space-y-4" data-testid="contracts-board">
    {!embedded && <PageHeader title={t("nav.contracts")} subtitle={L("اتفاقيات المسودة بين العميل ومزود الخدمة. راجع النطاق والشروط قبل قبول التوقيع.","Draft agreements between the client and provider. Review the scope and terms before accepting a signature record.")} />}
    <BoardTabs tabs={tabs} value={tab} onChange={(k) => { setTab(k); reset(); }} label={L("تصنيف العقود", "Contract groups")} testid="contract" />
    <BoardToolbar search={search} onSearch={(v) => { setSearch(v); reset(); }} searchLabel={L("ابحث في العقود", "Search contracts")} placeholder={L("ابحث برقم العقد أو الطلب أو المشروع أو المزود…", "Search by contract, request, project or provider…")} testid="contract" filterPanel={filterPanel} activeFilters={activeFilters} allowTable view={view} onView={(v) => { setView(v); reset(); }} />
    {status && <BoardChip onRemove={() => { setStatus(""); reset(); }}>{t("a.status")}: {t(`st.contract.${status}`)}</BoardChip>}
    {q.error && !q.data ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : <>
      {qError && <QueryErrorRetry error={qError} retry={() => void q.refetch()} />}
      {view === "table" && <div className="hidden md:block"><DataTable data={q.data?.items} columns={tableColumns} rowKey={r => r.id} isLoading={q.isLoading} pageSizeOptions={[pageSize]} initialPageSize={pageSize} onRowClick={r => nav(href(r))} exportName="labibid-contracts" empty={L("تنشأ العقود بعد ترسية عرض.","Contracts are created after an offer is awarded.")} /></div>}
      <div className={view === "table" ? "md:hidden" : undefined}>{list}</div>
    </>}
    <BoardPager page={page} pages={pages} total={total} onPage={setPage} busy={q.isFetching} />
  </div>;
}

function SignDialog({ contract, onClose }: { contract: ContractData; onClose: () => void }) {
  const { t, L } = useI18n();
  const utils = trpc.useUtils();
  const [name, setName] = useState("");
  const [read, setRead] = useState(false);
  const [error, setError] = useState("");
  const m = trpc.contract.sign.useMutation({ onSuccess: () => { toast.success(L("حُفظ سجل قبول التوقيع","Signature acceptance record saved")); void utils.contract.invalidate(); void utils.project.invalidate(); onClose(); }, onError: e => { setError(errMsg(e, t)); toast.error(errMsg(e, t)); } });
  return <ConfirmDialog open onOpenChange={v => { if (!v && !m.isPending) onClose(); }} title={L("التوقيع الإلكتروني للعقد", "Electronic contract signature")} description={contract.contractNo} pending={m.isPending} confirmDisabled={!read || name.trim().length < 2} confirmLabel={t("a.sign")} onConfirm={() => { setError(""); if (!read || name.trim().length < 2) return setError(t("e.fields")); m.mutate({ id: contract.id, confirmRead: true, typedName: name.trim() }); }}><Note tone="legal">{L("لبيبد ليست طرفاً في هذا العقد ولا تقدّم استشارة قانونية. هذا العقد نموذج تعاقدي يلزم فحصه من مختص قانوني قبل اعتماده.","LabiBid is not a party to this contract and does not provide legal advice. This is a contract template that should be reviewed by a qualified legal professional before adoption.")}</Note><Note tone="info">{L("سيحفظ النظام اسمك المكتوب ووقت التوقيع وبصمة تشفيرية لنسخة العقد وسجل التدقيق. هذه آلية توقيع إلكتروني داخل المنصة وليست شهادة توقيع رقمي مؤهلة أو تكاملاً مع مزود ثقة معتمد.","The system will save your typed name, signing time, a cryptographic hash of the contract version and an audit record. This is an in-platform electronic signature process, not a qualified digital-signature certificate or trusted-provider integration.")}</Note><Field label={L("الاسم القانوني كما سيظهر في سجل التوقيع","Legal name shown in the signature record")} required htmlFor="sign-name" error={name && name.trim().length < 2 ? L("اكتب حرفين على الأقل.","Enter at least two characters.") : null}><Input id="sign-name" value={name} maxLength={200} onChange={e => setName(e.target.value)} disabled={m.isPending} autoComplete="name" /></Field><div className="flex items-start gap-2"><Checkbox id="confirm-read" checked={read} disabled={m.isPending} onCheckedChange={v => setRead(v === true)} /><label htmlFor="confirm-read" className="text-sm leading-relaxed">{L("قرأت العقد وبنوده وقيمته، ووافقت عليها، وأؤكد أن هذا الاسم يمثل قبولي الإلكتروني للتوقيع.","I have read the contract, its terms and value, agree to them, and confirm that this name represents my electronic acceptance and signature.")}</label></div>{!read && <p className="text-xs text-muted-foreground">{L("يجب تأكيد قراءة العقد والموافقة قبل تفعيل التوقيع.","Confirm reading and agreement before the signature can be submitted.")}</p>}{error && <p role="alert" className="text-sm text-destructive">{error}</p>}</ConfirmDialog>;
}

function CancelAwardDialog({ contract, onClose }: { contract: ContractData; onClose: () => void }) {
  const { t, L } = useI18n();
  const utils = trpc.useUtils();
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");
  const m = trpc.award.cancel.useMutation({ onSuccess: () => { toast.success(L("أُلغي العقد والترسية","Contract and award cancelled")); void utils.contract.invalidate(); void utils.project.invalidate(); void utils.award.invalidate(); onClose(); }, onError: e => { setError(errMsg(e, t)); toast.error(errMsg(e, t)); } });
  return <ConfirmDialog open onOpenChange={v => { if (!v && !m.isPending) onClose(); }} title={L("إلغاء العقد والترسية", "Cancel contract and award")} description={contract.contractNo} destructive pending={m.isPending} confirmDisabled={reason.trim().length < 5} confirmLabel={L("إلغاء الترسية","Cancel award")} onConfirm={() => { if (reason.trim().length < 5) return setError(L("اكتب سبباً من 5 أحرف على الأقل.","Enter a reason of at least 5 characters.")); m.mutate({ id: contract.awardId, reason: reason.trim() }); }}><Note tone="warn">{L("يُغيّر هذا الإجراء الترسية والعقد والمشروع إلى ملغى ويعيد كميات البنود. متاح قبل بدء التنفيذ: قبل أي توقيع، أو بعد انتهاء مهلة التوقيع إذا لم يوقّع الطرفان.","This changes the award, contract and project to cancelled and restores item quantities. It is available before work starts: before any signature, or after the signing deadline when both parties have not signed.")}</Note><Field label={L("سبب الإلغاء (إلزامي للتدقيق)","Cancellation reason (required for audit)")} required htmlFor="cancel-award-reason"><Textarea id="cancel-award-reason" value={reason} maxLength={400} onChange={e => setReason(e.target.value)} disabled={m.isPending} /></Field>{error && <p role="alert" className="text-sm text-destructive">{error}</p>}</ConfirmDialog>;
}

/** Save the provider of this agreement as a favourite: only providers you have contracted with can be favourites or be invited by name. */
function FavoriteButton({ contractId, providerUserId }: { contractId: string; providerUserId: number }) {
  const { L, t } = useI18n();
  const utils = trpc.useUtils();
  const q = trpc.favorites.isFavorite.useQuery({ providerUserId });
  const done = () => { void utils.favorites.invalidate(); };
  const add = trpc.favorites.add.useMutation({ onSuccess: () => { toast.success(L("أُضيف المزود إلى المفضلة. يمكنك دعوته مباشرة في طلباتك القادمة.", "Provider added to favourites. You can invite them directly in your next requests.")); done(); }, onError: e => toast.error(errMsg(e, t)) });
  const remove = trpc.favorites.remove.useMutation({ onSuccess: () => { toast.success(L("أُزيل من المفضلة", "Removed from favourites")); done(); }, onError: e => toast.error(errMsg(e, t)) });
  const fav = q.data?.favorite ?? false;
  return <Button variant="outline" data-testid="favorite-provider" aria-pressed={fav} disabled={q.isLoading || add.isPending || remove.isPending} onClick={() => fav ? remove.mutate({ providerUserId }) : add.mutate({ contractId })}><Star className={fav ? "size-4 fill-amber-400 text-amber-500" : "size-4"} aria-hidden />{fav ? L("في المفضلة", "In favourites") : L("أضف للمفضلة", "Add to favourites")}</Button>;
}

export function ContractDetail({ id, scope }: { id: string; scope: Scope }) {
  const { t, L, locale } = useI18n();
  const base = useScopeBase(scope);
  const q = trpc.contract.get.useQuery({ id });
  useCanonicalArea(q.data);
  const qError = q.data ? (q.error as Error | null) : null;
  const [signOpen, setSignOpen] = useState(false);
  const [cancelOpen, setCancelOpen] = useState(false);
  if (q.isLoading) return <PageSkeleton />;
  if (q.error) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  if (!q.data) return <EmptyState title={t("e.notFoundTitle")} hint={t("e.notFound")} />;
  const c = q.data;
  const snap = snapshotOf(c);
  const items = snap.items ?? [];
  const signed = c.side === "buyer" ? c.buyerSignedAt : c.providerSignedAt;
  // R2: the server's answer (state, my side's signature and the company role that may sign)
  const canSign = Boolean(c.canSign);
  const signReason = !signed && !canSign && ["issued", "signed_buyer", "signed_provider"].includes(c.status) ? L("دورك في الشركة لا يسمح بتوقيع العقود.","Your company role cannot sign contracts.") : signed ? L("وقّعت هذا العقد بالفعل.","You already signed this contract.") : !["issued", "signed_buyer", "signed_provider"].includes(c.status) ? L("العقد لم يعد بانتظار التوقيع.","The contract is no longer awaiting signatures.") : undefined;
  // MWV-B2: both parties sign within the deadline; after it, an award that only one side signed can be cancelled
  const oneSigned = Boolean(c.buyerSignedAt) !== Boolean(c.providerSignedAt);
  const bothSigned = Boolean(c.buyerSignedAt && c.providerSignedAt);
  const overdue = signingOverdue(c);
  const deadline = signingDeadline(c.issuedAt);
  const canCancel = c.side === "buyer" && c.project?.status === "awaiting_confirmation" && !!c.award && ((c.status === "issued" && !c.buyerSignedAt && !c.providerSignedAt) || (oneSigned && overdue && ["signed_buyer", "signed_provider"].includes(c.status)));
  const cancelReason = c.side !== "buyer" ? L("يلغي العميل أو فريق الدعم فقط الترسية غير الموقعة.","Only the client or staff can cancel an unsigned award.") : bothSigned ? L("وقّع الطرفان العقد، فلا يُلغى من هنا. استخدم الدعم أو النزاع.","Both parties signed; it cannot be cancelled here. Use support or a dispute.") : oneSigned && !overdue ? L(`وقّع أحد الطرفين، وللطرف الآخر حتى ${fmtDateTime(deadline, locale)} ليوقّع، وإلا تُلغى الترسية تلقائياً.`,`One party signed; the other has until ${fmtDateTime(deadline, locale)} to sign, or the award lapses automatically.`) : c.project?.status !== "awaiting_confirmation" ? L("بدأ التنفيذ؛ استخدم الدعم أو النزاع.","Work has started; use support or a dispute.") : L("يتطلب الإلغاء ترسية نشطة وعقداً صادراً قبل التوقيع.","Cancellation requires an active award and an issued, unsigned contract.");
  const typeLabel = c.type === "purchase_order" || c.type === "lpo" ? L("أمر شراء محلي (LPO)", "Local purchase order (LPO)") : c.type === "rental_agreement" ? L("عقد إيجار", "Rental agreement") : L("عقد خدمات", "Service contract");
  const changeLabel = (s: string) => ({ pending: L("بانتظار الموافقة","Awaiting approval"), buyer_approved: L("وافق العميل","Client approved"), provider_approved: L("وافق المزود","Provider approved"), approved: L("معتمد","Approved"), rejected: L("مرفوض","Rejected"), cancelled: t("st.invoice.cancelled") }[s] ?? L("غير معروف","Unknown"));
  return <div className="space-y-5"><PageHeader back={<div className="space-y-2"><BackLinks base={base} list={{ href: `${base}/contracts`, label: t("nav.contracts") }} project={c.project} /><RelatedRecords requestId={c.requestId} current="contract" currentId={c.id} /></div>} title={c.contractNo} subtitle={c.requestNo} badge={<StatusBadge kind="contract" status={c.status} />} actions={<><Button variant="outline" onClick={() => void openPdf(pdfUrl("contract", id, locale))}><FileText className="size-4" />{t("a.print")}</Button><Button disabled={!canSign} title={signReason} onClick={() => setSignOpen(true)}><PenLine className="size-4" />{t("a.sign")}</Button>{c.side === "buyer" && ["issued", "signed_buyer", "signed_provider", "active", "completed"].includes(c.status) && <FavoriteButton contractId={c.id} providerUserId={c.providerUserId} />}{c.side === "buyer" && <Button variant="outline" disabled={!canCancel} title={cancelReason} onClick={() => setCancelOpen(true)}><X className="size-4" />{L("إلغاء", "Cancel")}</Button>}</>} />{qError && <QueryErrorRetry error={qError} retry={() => void q.refetch()} />}<div className="grid gap-3 sm:grid-cols-3"><div className="surface p-4"><p className="text-xs text-muted-foreground">{L("إجمالي العقد بعد التغييرات المعتمدة","Contract total including approved changes")}</p><p className="mt-1 text-2xl font-bold"><Money value={c.total} currency={c.currency} /></p></div><div className="surface p-4"><p className="text-xs text-muted-foreground">{L("نوع المستند","Document type")}</p><p className="mt-2 font-semibold">{typeLabel}</p></div><div className="surface p-4"><p className="text-xs text-muted-foreground">{L("توقيع الطرفين","Party signatures")}</p><div className="mt-2 flex flex-wrap gap-2"><Tag tone={c.buyerSignedAt ? "green" : "neutral"}>{L("العميل","Client")} · {c.buyerSignedAt ? L("موقّع","Signed") : L("بانتظار التوقيع","Awaiting signature")}</Tag><Tag tone={c.providerSignedAt ? "green" : "neutral"}>{L("المزود","Provider")} · {c.providerSignedAt ? L("موقّع","Signed") : L("بانتظار التوقيع","Awaiting signature")}</Tag></div>{!bothSigned && ["issued", "signed_buyer", "signed_provider"].includes(c.status) && <p className={`mt-2 text-xs ${overdue ? "text-destructive" : "text-muted-foreground"}`}>{overdue ? L(`انتهت مهلة التوقيع (${SIGNING_DEADLINE_DAYS} أيام) في ${fmtDateTime(deadline, locale)}`,`The ${SIGNING_DEADLINE_DAYS}-day signing deadline passed on ${fmtDateTime(deadline, locale)}`) : L(`آخر موعد للتوقيع: ${fmtDateTime(deadline, locale)}. إن لم يوقّع الطرفان حتى ذلك الوقت تُلغى الترسية تلقائياً.`,`Sign by ${fmtDateTime(deadline, locale)}. If both parties have not signed by then, the award lapses automatically.`)}</p>}</div></div>{!canSign && <p className="text-sm text-muted-foreground">{signReason}</p>}{c.side === "buyer" && !canCancel && <p className="text-sm text-muted-foreground">{cancelReason}</p>}<Note tone="legal" title={t("legal.draft")}>{L("لبيبد ليست طرفاً في العقد، ولا تُصدر فواتير ضريبية ولا تحتفظ بالأموال. يُوصى بمراجعة قانونية مستقلة قبل توقيع المسودة.","LabiBid is not a party to the contract, issues no tax invoices and holds no funds. Independent legal review is recommended before signing this draft.")}</Note>
    <Tabs defaultValue="overview"><TabsList className="max-w-full overflow-x-auto"><TabsTrigger value="overview">{L("الاتفاق والأطراف","Agreement & parties")}</TabsTrigger><TabsTrigger value="scope">{L("نطاق العمل","Scope")}</TabsTrigger><TabsTrigger value="changes">{L("التغييرات","Changes")}</TabsTrigger><TabsTrigger value="signatures">{L("سجل التوقيع","Signature record")}</TabsTrigger></TabsList><TabsContent value="overview"><Section title={L("الطرفان والشروط","Parties & terms")}><KV items={[{ k: L("الطلب","Request"), v: <Link className="text-teal" href={`${base}/requests/${c.requestId}`}><span dir="ltr">{c.requestNo}</span>{snap.request?.title ? <> · {snap.request.title}</> : null}</Link> }, { k: L("العميل","Client"), v: c.parties.buyer?.name ?? L("العميل المعتمد للطلب","Client on the awarded request") }, { k: L("الشركة العميلة","Client organization"), v: c.parties.buyerOrg ? orgName(c.parties.buyerOrg, locale) : L("عميل فرد","Individual client") }, ...(c.parties.buyerOrg?.taxRegNo ? [{ k: L("الرقم الضريبي للعميل","Client TRN"), v: <span dir="ltr">{c.parties.buyerOrg.taxRegNo}</span> }] : []), { k: L("مزود الخدمة","Provider"), v: c.parties.providerOrg ? orgName(c.parties.providerOrg, locale) : (c.parties.provider as { displayName?: string | null } | null | undefined)?.displayName ?? L("مزود الخدمة","Service provider") }, ...(c.parties.providerOrg?.taxRegNo ? [{ k: L("الرقم الضريبي للمزود","Provider TRN"), v: <span dir="ltr">{c.parties.providerOrg.taxRegNo}</span> }] : []), { k: L("الاسم القانوني للمزود","Provider legal name"), v: "legalName" in (c.parties.provider ?? {}) ? (c.parties.provider as { legalName?: string | null }).legalName : null }, { k: L("رقم الرخصة","Licence number"), v: "licenseNo" in (c.parties.provider ?? {}) ? (c.parties.provider as { licenseNo?: string | null }).licenseNo : null }, { k: c.type === "purchase_order" || c.type === "lpo" ? L("مرجع أمر الشراء / LPO","PO / LPO reference") : L("رقم العقد","Contract number"), v: <span dir="ltr">{c.contractNo}</span> }, { k: L("تاريخ الإصدار","Issued at"), v: fmtDateTime(c.issuedAt, locale) }, { k: L("قيمة الاتفاقية الأساسية","Original agreement value"), v: <Money value={c.award?.amount} currency={c.currency} /> }, { k: L("المرجع","Reference"), v: <span dir="ltr">{c.award?.awardNo ?? c.awardId}</span> }]} /><div className="mt-4"><PrivacyNote>{L("الأسماء هنا ضرورية لبيان أطراف الاتفاقية بعد الترسية. لا نعرض بيانات اتصال خاصة أو عنوان العميل في هذه الصفحة.","These names identify the parties of this post-award agreement. Private contact details and the client's address are not shown on this page.")}</PrivacyNote></div></Section><Section className="mt-5" title={L("شروط العقد المسجّلة","Recorded contract terms")}>{snap.termsDraft && <Note tone="legal" className="mb-4">{L("هذه مسودة شروط متولدة للاتفاق؛ يلزم فحصها قانونياً قبل اعتمادها. قبول التوقيع في المنصة لا يغني عن المراجعة.","These are generated draft agreement terms and require legal review before adoption. Accepting the signature record does not replace that review.")}</Note>}<div className="space-y-4 text-sm">{snap.request?.description && <div><h3 className="mb-1 font-semibold">{t("d.description")}</h3><p className="whitespace-pre-wrap text-muted-foreground">{snap.request.description}</p></div>}{[{ k: L("شروط الدفع","Payment terms"), v: snap.quotation?.paymentTerms ?? snap.request?.paymentTerms }, { k: L("خطة الدفعات المتفق عليها","Agreed payment schedule"), v: snap.quotation?.paymentPlan === undefined ? null : <PaymentPlanView plan={snap.quotation?.paymentPlan ?? null} total={c.total} currency={c.currency} /> }, { k: L("الضمان (أشهر)","Warranty (months)"), v: snap.request?.warrantyMonths }, { k: L("مدة التنفيذ (أيام)","Execution period (days)"), v: snap.quotation?.timelineDays }, { k: L("يشمل","Includes"), v: snap.quotation?.inclusions }, { k: L("لا يشمل","Excludes"), v: snap.quotation?.exclusions }, { k: L("بدائل","Alternatives"), v: snap.quotation?.alternatives }, { k: L("ملاحظات","Notes"), v: snap.quotation?.notes }].map((row, i) => row.v != null && row.v !== "" ? <div key={i}><h3 className="mb-1 font-semibold">{row.k}</h3><div className="whitespace-pre-wrap text-muted-foreground">{typeof row.v === "object" ? row.v : String(row.v)}</div></div> : null)}</div></Section></TabsContent>
    <TabsContent value="scope"><Section title={L("البنود المتفق عليها في العقد","Contract line items")} description={snap.partial ? L("هذه الترسية جزئية للبنود المختارة.","This is a partial award for the selected items.") : undefined}><div className="scroll-x"><table className="w-full min-w-[34rem] text-sm"><thead className="text-start text-xs text-muted-foreground"><tr><th className="p-3 text-start">{t("d.description")}</th><th className="p-3 text-start">{L("الكمية","Quantity")}</th><th className="p-3 text-start">{L("سعر الوحدة","Unit price")}</th><th className="p-3 text-start">{L("الضريبة %","Tax %")}</th><th className="p-3 text-start">{t("m.total")}</th></tr></thead><tbody>{items.map((it, i) => <tr key={i} className="border-t border-border"><td className="p-3">{it.description}</td><td className="p-3"><Num>{it.quantity}</Num> {it.unit}</td><td className="p-3"><Money value={it.unitPrice} currency={c.currency} /></td><td className="p-3"><Num>{it.taxRatePct}%</Num></td><td className="p-3"><Money value={it.lineTotal} currency={c.currency} /></td></tr>)}</tbody></table></div>{!items.length && <EmptyState title={t("a.noData")} />}<div className="mt-4 border-t border-border pt-4 text-end"><p className="text-sm text-muted-foreground">{L("الإجمالي المحسوب مع التغييرات المعتمدة","Calculated total including approved changes")}</p><p className="mt-1 text-xl font-bold"><Money value={c.total} currency={c.currency} /></p></div></Section></TabsContent>
    <TabsContent value="changes"><DataTable data={c.changeOrders} columns={[{ key: "no", header: "#", cell: r => <Num>{r.changeNo}</Num>, sortValue: r => r.changeNo }, { key: "description", header: t("d.description"), cell: r => r.description, searchValue: r => r.description }, { key: "price", header: L("تغيير القيمة (شامل الضريبة)","Price change (incl. VAT)"), cell: r => <Money value={r.priceDelta} currency={c.currency} /> }, { key: "days", header: L("أيام","Days"), cell: r => <Num>{r.timeDeltaDays}</Num> }, { key: "status", header: t("a.status"), cell: r => <Tag>{changeLabel(r.status)}</Tag>, searchValue: r => changeLabel(r.status) }]} rowKey={r => r.id} empty={L("لا توجد أوامر تغيير.","No change orders.")} exportName="contract-change-orders" /></TabsContent>
    <TabsContent value="signatures"><Section title={L("سجل قبول التوقيع","Signature acceptance record")}><div className="space-y-4">{[{ party: L("العميل","Client"), side: "buyer" as const, at: c.buyerSignedAt, name: c.parties.buyer?.name, id: c.buyerSignedBy }, { party: L("المزود","Provider"), side: "provider" as const, at: c.providerSignedAt, name: (c.parties.provider as { displayName?: string | null } | null | undefined)?.displayName, id: c.providerSignedBy }].map((s, i) => <div key={i} className="rounded-lg border border-border p-4"><div className="flex flex-wrap justify-between gap-2"><h3 className="font-semibold">{s.party}</h3><Tag tone={s.at ? "green" : "neutral"}>{s.at ? L("موقّع","Signed") : L("بانتظار التوقيع","Awaiting signature")}</Tag></div><KV className="mt-3" items={[{ k: L("اسم الطرف","Party name"), v: s.name ?? "—" }, { k: L("وقت التوقيع","Signed time"), v: fmtDateTime(s.at, locale) }, { k: L("المعرّف المحفوظ","Stored actor ID"), v: s.id == null ? "—" : <Num>{s.id}</Num> }, { k: L("الاسم المكتوب للتوقيع","Typed signing name"), v: c.signatures?.find(x => x.side === s.side)?.typedName ?? "—" }, { k: L("طريقة التوقيع","Signature method"), v: c.signatures?.find(x => x.side === s.side)?.method ?? "—" }, { k: L("بصمة نسخة العقد","Contract version hash"), v: c.signatures?.find(x => x.side === s.side)?.documentHash ? <span dir="ltr" className="break-all font-mono text-xs">{c.signatures.find(x => x.side === s.side)?.documentHash}</span> : "—" }]} />{s.at && <p className="mt-3 text-xs text-muted-foreground">{L("يُحفظ الاسم المكتوب وبصمة نسخة العقد ووقت التوقيع في سجل إلكتروني قابل للمراجعة.","The typed name, contract-version hash and signing time are retained in a reviewable electronic record.")}</p>}</div>)}</div></Section><Note tone="warn" className="mt-4">{L("هذه آلية توقيع إلكتروني داخل المنصة مع بصمة تشفيرية وسجل تدقيق، وليست شهادة توقيع رقمي مؤهلة أو تكاملاً مع مزود ثقة أو طابع زمني موثوق.","This is an in-platform electronic signature with a cryptographic hash and audit trail, not a qualified digital-signature certificate or trusted-provider/timestamp integration.")}</Note></TabsContent></Tabs>
    {signOpen && <SignDialog contract={c} onClose={() => setSignOpen(false)} />}{cancelOpen && <CancelAwardDialog contract={c} onClose={() => setCancelOpen(false)} />}
  </div>;
}
