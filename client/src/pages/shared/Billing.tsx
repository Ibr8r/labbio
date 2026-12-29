import { useAccountKey } from "@/components/app/HeaderMenus";
import { useRef, useState, type ReactNode } from "react";
import { useUrlState } from "@/lib/listContext";
import { RelatedRecords } from "./RelatedRecords";
import { Link, useLocation } from "wouter";
import { toast } from "sonner";
import { ArrowRight, FileText, CreditCard, Check, X, RefreshCw, Plus } from "lucide-react";
import { BoardChip, BoardClear, BoardPager, BoardTabs, BoardToolbar, useBoardView, type BoardTab } from "@/components/app/ListBoard";
import { DEAL_PERIODS, INVOICE_GROUPS, type InvoiceGroup } from "@shared/dealGroups";
import { useDebounced } from "../buyer/_shared";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DataTable, type Column } from "@/components/app/DataTable";
import { PageHeader, Section, KV, StatusBadge, Money, Num, Note, EmptyState, ErrorState, PageSkeleton, Spinner, Field, SimpleSelect, SkeletonRows, Tag } from "@/components/app/ui";
import { trpc } from "@/lib/trpc";
import { useI18n } from "@/i18n";
import { fmtDate, fmtDateTime, fmtNum, errMsg } from "@/lib/format";
import { invoiceLineText } from "@shared/invoiceLine";
import { openPdf, pdfUrl } from "@/lib/upload";
import { useMe } from "@/lib/me";
import { amountWithin, decimalValid, positiveMoney, remainingMoney, reportableMoney, BackLink, BackLinks, PeriodField, QueryErrorRetry, useScopeBase, type Scope, type Outputs, type InvoiceData, useCanonicalArea } from "./common";

type InvoiceRow = Outputs["billing"]["list"]["items"][number];
type Payment = InvoiceData["payments"][number];
type Refund = InvoiceData["refunds"][number];
function useBillingLabels() {
  const { t, L } = useI18n();
  return {
    type: (v: string) => ({ invoice: L("فاتورة", "Invoice"), payment_claim: L("مطالبة دفع", "Payment claim"), receipt: L("إيصال", "Receipt"), credit_note: L("إشعار دائن", "Credit note") }[v] ?? L("مستند مالي", "Financial document")),
    method: (v: string) => ({ bank_transfer: L("تحويل بنكي", "Bank transfer"), cash: L("نقداً", "Cash"), cheque: L("شيك", "Cheque"), online_provider: L("دفع إلكتروني لدى المزود", "Online payment to provider") }[v] ?? L("طريقة دفع أخرى", "Other payment method")),
    refund: (v: string) => ({ pending: L("بانتظار تأكيد العميل", "Awaiting buyer confirmation"), processed: L("مؤكد من العميل", "Confirmed by buyer"), rejected: L("رفضه العميل", "Rejected by buyer") }[v] ?? L("غير معروف", "Unknown")),
    invoiceStatus: (v: string) => t(`st.invoice.${v}`),
  };
}
function BillingDialog({ title, description, children, onClose, onSubmit, pending, submitLabel }: { title: string; description?: string; children: ReactNode; onClose: () => void; onSubmit: () => void; pending: boolean; submitLabel?: string }) {
  const { t } = useI18n();
  return <Dialog open onOpenChange={v => { if (!v && !pending) onClose(); }}><DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg"><DialogHeader><DialogTitle>{title}</DialogTitle>{description && <DialogDescription>{description}</DialogDescription>}</DialogHeader><form className="space-y-4" onSubmit={e => { e.preventDefault(); onSubmit(); }}>{children}<div className="flex justify-end gap-2 border-t border-border pt-4"><Button type="button" variant="outline" disabled={pending} onClick={onClose}>{t("a.cancel")}</Button><Button type="submit" disabled={pending}>{pending && <Spinner />}{submitLabel ?? t("a.confirm")}</Button></div></form></DialogContent></Dialog>;
}

type InvoiceTab = InvoiceGroup | "all";
const INVOICE_STATUSES = ["draft", "issued", "pending", "partially_paid", "paid", "overdue", "failed", "refunded", "cancelled"];
const INVOICE_TYPES = ["invoice", "payment_claim", "credit_note", "receipt"] as const;

/**
 * Invoices, payment claims, credit notes and receipts in the «My requests» style: tabs with counts, one search,
 * «Filter», cards or table (remembered). Company pages pass their account and keep their own header.
 */
export function InvoicesList({ scope, account: accountProp, embedded }: { scope: Scope; account?: string; embedded?: boolean }) {
  const { t, L, locale } = useI18n();
  const base = useScopeBase(scope);
  const [, nav] = useLocation();
  const params = new URLSearchParams(window.location.search);
  const [tab, setTab] = useUrlState<InvoiceTab>("tab", () => { const v = params.get("tab"); return v && v in INVOICE_GROUPS ? (v as InvoiceGroup) : "all"; });
  // an older dashboard link opens the list on one status (?status=overdue): kept as a removable chip
  const [status, setStatus] = useUrlState("status", () => { const v = params.get("status") ?? ""; return INVOICE_STATUSES.includes(v) ? v : ""; });
  const [search, setSearch] = useUrlState("q", "");
  const qText = useDebounced(search);
  const [type, setType] = useUrlState<"" | (typeof INVOICE_TYPES)[number]>("type", "", ["", ...INVOICE_TYPES]);
  const [period, setPeriod] = useUrlState<"" | (typeof DEAL_PERIODS)[number]>("period", "", ["", ...DEAL_PERIODS]);
  const [page, setPage] = useUrlState("page", 1);
  const company = Boolean(accountProp);
  const [view, setView] = useBoardView(`labbio-invoices-view-${company ? "company" : scope}`, true, company || scope === "provider" ? "table" : "cards");
  const pageSize = view === "table" ? 25 : 24;
  const current = useAccountKey();
  const account = accountProp ?? current;
  const q = trpc.billing.list.useQuery({ page, pageSize, status: status || undefined, side: scope, account, group: tab === "all" ? undefined : tab, q: qText.trim() || undefined, type: type || undefined, period: period || undefined }, { retry: 1, enabled: Boolean(account), placeholderData: (prev) => prev });
  const qError = q.data ? (q.error as Error | null) : null;
  const labels = useBillingLabels();
  const reset = () => setPage(1);
  const columns: Column<InvoiceRow>[] = [
    { key: "no", header: L("الفاتورة / المطالبة","Invoice / claim"), cell: r => <div className={r.status === "overdue" ? "whitespace-nowrap font-semibold text-destructive" : "whitespace-nowrap font-semibold text-teal"} dir="ltr">{r.invoiceNo}</div>, searchValue: r => r.invoiceNo, sortValue: r => r.invoiceNo },
    { key: "type", header: L("النوع","Type"), cell: r => labels.type(r.type), searchValue: r => labels.type(r.type), hideOnMobile: true },
    { key: "project", header: L("المشروع","Project"), cell: r => r.projectId ? <Link href={`${base}/projects/${r.projectId}`} className="text-teal" dir="ltr" onClick={e => e.stopPropagation()}>{r.projectNo ?? L("عرض المشروع","View project")}</Link> : "—", searchValue: r => r.projectNo ?? "" },
    { key: "total", header: t("m.total"), cell: r => <Money value={r.total} currency={r.currency} />, sortValue: r => Number(r.total), csv: r => `${r.currency} ${r.total}` },
    { key: "paid", header: L("المدفوع المؤكد","Confirmed paid"), cell: r => <Money value={r.amountPaid} currency={r.currency} />, sortValue: r => Number(r.amountPaid), csv: r => `${r.currency} ${r.amountPaid}` },
    { key: "status", header: t("a.status"), cell: r => <div className={r.status === "overdue" ? "rounded-lg bg-destructive/5 p-1" : undefined}><StatusBadge kind="invoice" status={r.status} /></div>, searchValue: r => labels.invoiceStatus(r.status), sortValue: r => r.status },
    { key: "due", header: L("الاستحقاق","Due"), cell: r => fmtDate(r.dueDate, locale), sortValue: r => r.dueDate?.getTime(), hideOnMobile: true },
    { key: "issued", header: L("الإصدار","Issued"), cell: r => fmtDate(r.issuedAt, locale), sortValue: r => r.issuedAt?.getTime(), hideOnMobile: true },
  ];
  // one search box: the list's own search runs on the server, so the table's page-only search is left out
  const tableColumns = columns.map(({ searchValue: _s, ...c }) => c);
  const groups = q.data?.groups;
  const total = q.data?.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const tabs: Array<BoardTab<InvoiceTab>> = [
    { key: "overdue", label: L("متأخرة", "Overdue"), count: groups?.overdue, tone: "amber" },
    { key: "due", label: L("مستحقة", "Due"), count: groups?.due },
    { key: "paid", label: L("مدفوعة", "Paid"), count: groups?.paid },
    { key: "drafts", label: L("مسودات", "Drafts"), count: groups?.drafts, hideWhenEmpty: true },
    { key: "ended", label: L("ملغاة أو مستردة", "Cancelled or refunded"), count: groups?.ended, hideWhenEmpty: true },
    { key: "all", label: L("الكل", "All"), count: groups?.all },
  ];
  const activeFilters = [type, period].filter(Boolean).length;
  const filterPanel = <div className="grid gap-3 sm:grid-cols-2">
    <Field label={L("نوع المستند", "Document type")}><SimpleSelect value={type} onChange={(v) => { setType(v as typeof type); reset(); }} ariaLabel={L("نوع المستند", "Document type")} options={[{ value: "", label: L("الكل", "All") }, ...INVOICE_TYPES.map((x) => ({ value: x, label: labels.type(x) }))]} /></Field>
    <PeriodField value={period} onChange={(v) => { setPeriod(v); reset(); }} label={L("تاريخ الإصدار", "Issued")} />
    {activeFilters > 0 && <BoardClear onClick={() => { setType(""); setPeriod(""); reset(); }} />}
  </div>;
  const href = (r: InvoiceRow) => `${base}/invoices/${r.id}`;
  function nextStep(r: InvoiceRow): { label: string; primary?: boolean } {
    const open = ["issued", "pending", "partially_paid", "overdue"].includes(r.status) && (r.type === "invoice" || r.type === "payment_claim");
    if (r.side === "buyer" && open) return { label: L("سجّل دفعة", "Record a payment"), primary: true };
    if (r.side === "provider" && r.status === "draft") return { label: L("أكمل وأصدر", "Finish & issue"), primary: true };
    if (r.side === "provider" && open) return { label: L("تابع الدفع", "Follow the payment") };
    return { label: L("عرض المستند", "View document") };
  }
  const emptyHint = search || activeFilters || status ? L("جرّب بحثاً آخر أو امسح التصفية.", "Try another search or clear the filters.") : tab === "overdue" ? L("لا شيء متأخر الآن.", "Nothing is overdue now.") : L("ستظهر الفواتير بعد إصدارها من صفحة المشروع.","Invoices appear here after they are issued from a project.");
  const list = q.isLoading ? <SkeletonRows rows={4} /> : !(q.data?.items.length)
    ? <EmptyState title={L("لا توجد مستندات هنا", "No documents here")} hint={emptyHint} />
    : <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3" data-testid="invoice-cards">{q.data.items.map((r) => { const n = nextStep(r); const overdue = r.status === "overdue"; return <li key={r.id} className={`surface flex flex-col gap-3 p-4 ${overdue ? "border-destructive/40" : ""}`} data-testid="invoice-card">
      <div className="flex items-start justify-between gap-2"><Link href={href(r)} className={`num min-w-0 font-semibold leading-snug hover:underline ${overdue ? "text-destructive" : "text-foreground"}`} dir="ltr">{r.invoiceNo}</Link><StatusBadge kind="invoice" status={r.status} /></div>
      <div className="flex flex-wrap items-center gap-1.5 text-xs"><Tag>{labels.type(r.type)}</Tag>{r.projectId && <Link href={`${base}/projects/${r.projectId}`} className="num ms-auto text-teal" dir="ltr">{r.projectNo ?? L("عرض المشروع", "View project")}</Link>}</div>
      <div className="space-y-1 text-sm"><p className="flex flex-wrap items-baseline gap-x-2"><Money value={r.total} currency={r.currency} className="font-semibold" />{Number(r.amountPaid) > 0 && <span className="text-xs text-muted-foreground">{L("المدفوع المؤكد", "Confirmed paid")} <Money value={r.amountPaid} currency={r.currency} /></span>}</p>
        <p className={`text-xs ${overdue ? "font-medium text-destructive" : "text-muted-foreground"}`}>{r.dueDate ? <>{L("الاستحقاق", "Due")} {fmtDate(r.dueDate, locale)}</> : <>{L("الإصدار", "Issued")} {fmtDate(r.issuedAt ?? r.createdAt, locale)}</>}</p></div>
      <div className="mt-auto"><Button size="sm" variant={n.primary ? "default" : "outline"} className="w-full" asChild><Link href={href(r)}>{n.label}<ArrowRight className="size-4 rtl:rotate-180" aria-hidden /></Link></Button></div>
    </li>; })}</ul>;
  const board = <div className="space-y-4" data-testid="invoices-board">
    <BoardTabs tabs={tabs} value={tab} onChange={(k) => { setTab(k); reset(); }} label={L("تصنيف الفواتير", "Invoice groups")} testid="invoice" />
    <BoardToolbar search={search} onSearch={(v) => { setSearch(v); reset(); }} searchLabel={L("ابحث في الفواتير", "Search invoices")} placeholder={L("ابحث برقم المستند أو المشروع أو الطلب…", "Search by document, project or request…")} testid="invoice" filterPanel={filterPanel} activeFilters={activeFilters} allowTable view={view} onView={(v) => { setView(v); reset(); }} />
    {status && <BoardChip onRemove={() => { setStatus(""); reset(); }}>{t("a.status")}: {labels.invoiceStatus(status)}</BoardChip>}
    {q.error && !q.data ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : <>
      {qError && <QueryErrorRetry error={qError} retry={() => void q.refetch()} />}
      {view === "table" && <div className="hidden md:block"><DataTable data={q.data?.items} columns={tableColumns} rowKey={r => r.id} isLoading={q.isLoading} exportName={company ? "company-invoices" : "labibid-invoices"} pageSizeOptions={[pageSize]} initialPageSize={pageSize} onRowClick={r => nav(href(r))} empty={L("ستظهر الفواتير بعد إصدارها من صفحة المشروع.","Invoices appear here after they are issued from a project.")} /></div>}
      <div className={view === "table" ? "md:hidden" : undefined}>{list}</div>
    </>}
    <BoardPager page={page} pages={pages} total={total} onPage={setPage} busy={q.isFetching} />
  </div>;
  if (embedded) return board;
  return <div className="space-y-5"><PageHeader title={t("nav.invoices")} subtitle={L("الفواتير والمطالبات الصادرة عن المزود والمدفوعات المبلّغ عنها أو المؤكدة بين الطرفين.","Invoices and payment claims issued by the provider, with payments reported or confirmed between the parties.")} actions={<Button asChild variant="outline"><Link href={`${base}/projects`}><Plus className="size-4" />{scope === "provider" ? L("إنشاء فاتورة من مشروع","Create from project") : L("عرض المشاريع","View projects")}</Link></Button>} /><Note tone="warn" title={t("m.noFunds")}>{L("تسجّل هذه الصفحة سجلات الاتفاق والتأكيد؛ لا تنفّذ تحويلاً بنكياً ولا تحتجز المال.","This page records agreement and confirmation only. It does not transfer money or hold funds.")}</Note>{board}</div>;
}

function ReportPaymentDialog({ invoice, onClose }: { invoice: InvoiceData; onClose: () => void }) {
  const { t, L } = useI18n();
  const labels = useBillingLabels();
  const utils = trpc.useUtils();
  const outstanding = reportableMoney(invoice);
  const [amount, setAmount] = useState(outstanding);
  const [method, setMethod] = useState("bank_transfer");
  const [reference, setReference] = useState("");
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  // A new report gets a fresh key once; retries of the same attempt must reuse it.
  const key = useRef(crypto.randomUUID());
  const m = trpc.billing.reportPayment.useMutation({
    onSuccess: r => {
      if (!r.id) { const message = L("أبلغت المنصة عن سجل مكرر دون إرجاع معرّف الدفعة. راجع الصفحة بعد التحديث قبل إعادة المحاولة؛ قد تكون الدفعة محفوظة.","The platform reported a duplicate without returning a payment ID. Refresh and check this invoice before retrying; the payment may already exist."); setError(message); toast.error(message); void utils.billing.get.invalidate({ id: invoice.id }); return; }
      toast.success(r.duplicate ? L("الدفعة محفوظة بالفعل","Payment already recorded") : L("أُبلغ عن الدفعة؛ يلزم تأكيد المزود","Payment reported; provider confirmation is required"));
      void utils.billing.invalidate(); onClose();
    },
    onError: e => { setError(errMsg(e, t)); toast.error(errMsg(e, t)); },
  });
  const closed = ["cancelled", "paid", "refunded"].includes(invoice.status);
  return <BillingDialog title={L("الإبلاغ عن دفعة","Report a payment")} description={invoice.invoiceNo} pending={m.isPending} onClose={onClose} onSubmit={() => {
    setError("");
    if (!amountWithin(amount, outstanding) || !decimalValid(amount)) return setError(L("أدخل مبلغاً موجباً لا يتجاوز المتبقي، بصيغة عددية بدقة اثنين كحد أقصى.","Enter a positive amount no greater than the outstanding balance, with at most two decimal places."));
    m.mutate({ invoiceId: invoice.id, amount, method: method as "bank_transfer" | "cash" | "cheque" | "online_provider", reference: reference.trim() || undefined, note: note.trim() || undefined, idempotencyKey: key.current });
  }}>{closed && <Note tone="warn">{L("لا يمكن الإبلاغ عن دفعة على فاتورة مدفوعة أو ملغاة أو مستردة.","A payment cannot be reported against a paid, cancelled or refunded invoice.")}</Note>}<Note tone="warn">{L("لبيبد لا تحتفظ بالأموال ولا تعالج المدفوعات؛ يجب على المزود تأكيد الاستلام.","LabiBid does not hold funds or process payments; the provider must confirm receipt.")}</Note><KV items={[{ k: L("المتبقي","Remaining"), v: <Money value={outstanding} currency={invoice.currency} /> }]} /><Field label={L("المبلغ المدفوع","Amount paid")} required htmlFor="payment-amount" hint={L("اضبط الدقة إلى منزلتين عشريتين قبل الإرسال.","Use at most two decimal places before submitting.")}><Input id="payment-amount" dir="ltr" inputMode="decimal" value={amount} maxLength={24} onChange={e => setAmount(e.target.value)} disabled={m.isPending || closed} /></Field><Field label={L("طريقة الدفع","Payment method")} htmlFor="payment-method"><SimpleSelect id="payment-method" value={method} onChange={setMethod} disabled={m.isPending || closed} options={["bank_transfer", "cash", "cheque", "online_provider"].map(v => ({ value: v, label: labels.method(v) }))} /></Field><Field label={L("مرجع التحويل / الشيك / الدفعة","Transfer / cheque / payment reference")} htmlFor="payment-reference"><Input id="payment-reference" value={reference} maxLength={120} onChange={e => setReference(e.target.value)} disabled={m.isPending || closed} /></Field><Field label={L("ملاحظة","Note")} htmlFor="payment-note"><Textarea id="payment-note" value={note} maxLength={400} onChange={e => setNote(e.target.value)} disabled={m.isPending || closed} /></Field>{error && <p role="alert" className="text-sm text-destructive">{error}</p>}</BillingDialog>;
}

function ConfirmPaymentDialog({ payment, onClose }: { payment: Payment; onClose: () => void }) {
  const { t, L } = useI18n();
  const utils = trpc.useUtils();
  // no answer is preselected: saying money arrived must be a choice (RC-2)
  const [accept, setAccept] = useState<boolean | null>(null);
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const m = trpc.billing.confirmPayment.useMutation({ onSuccess: () => { toast.success(L("حُفظ قرار الدفعة","Payment decision saved")); void utils.billing.invalidate(); void utils.pending.invalidate(); void utils.project.invalidate(); onClose(); }, onError: e => toast.error(errMsg(e, t)) });
  return <BillingDialog title={L("تأكيد الدفعة","Confirm payment")} description={payment.paymentNo} pending={m.isPending} onClose={onClose} onSubmit={() => { if (accept === null) return setError(L("اختر أولاً: هل استلمت الدفعة أم لا؟","Choose first: did you receive the payment or not?")); setError(""); m.mutate({ paymentId: payment.id, accept, note: note.trim() || undefined }); }}><KV items={[{ k: L("المبلغ المبلّغ عنه","Reported amount"), v: <Money value={payment.amount} currency={payment.currency} /> }, { k: L("الطريقة","Method"), v: useBillingLabels().method(payment.method) }, { k: L("المرجع","Reference"), v: payment.reference ?? "—" }, { k: L("ملاحظة المُبلّغ","Reporter's note"), v: payment.note ?? "—" }]} /><Note tone="warn">{L("أكّد فقط إذا وصل المال فعلاً إلى المزود. لا يمكن للطرف الذي أبلغ عن الدفعة تأكيدها بنفسه.","Confirm only after the provider actually received the money. The party that reported the payment cannot confirm it.")}</Note><Field label={L("القرار","Decision")} htmlFor="payment-decision" required error={error || null}><SimpleSelect id="payment-decision" placeholder={L("اختر القرار","Choose a decision")} value={accept === null ? "" : accept ? "accept" : "reject"} onChange={v => { setAccept(v === "accept"); setError(""); }} disabled={m.isPending} options={[{ value: "accept", label: L("تأكيد استلام الدفعة","Confirm payment receipt") }, { value: "reject", label: L("لم أستلم هذه الدفعة","Payment not received") }]} /></Field><Field label={L("ملاحظة القرار","Decision note")} htmlFor="payment-confirm-note"><Textarea id="payment-confirm-note" value={note} maxLength={400} onChange={e => setNote(e.target.value)} disabled={m.isPending} /></Field></BillingDialog>;
}

function RefundDialog({ payment, onClose }: { payment: Payment; onClose: () => void }) {
  const { t, L } = useI18n();
  const utils = trpc.useUtils();
  const [amount, setAmount] = useState(payment.amount);
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");
  const m = trpc.billing.requestRefund.useMutation({ onSuccess: () => { toast.success(L("سُجّل طلب الاسترداد؛ يلزم أن يؤكد العميل استلام المبلغ","Refund requested; the buyer must confirm receiving the money")); void utils.project.invalidate(); void utils.pending.invalidate(); void utils.billing.invalidate(); onClose(); }, onError: e => { setError(errMsg(e, t)); toast.error(errMsg(e, t)); } });
  return <BillingDialog title={L("طلب استرداد دفعة مؤكدة","Request refund of confirmed payment")} description={payment.paymentNo} pending={m.isPending} onClose={onClose} onSubmit={() => { if (!amountWithin(amount, payment.amount) || !decimalValid(amount)) return setError(L("أدخل مبلغاً موجباً لا يتجاوز قيمة الدفعة.","Enter a positive amount no greater than the payment amount.")); if (reason.trim().length < 5) return setError(L("اكتب سبباً من 5 أحرف على الأقل.","Enter a reason of at least 5 characters.")); m.mutate({ paymentId: payment.id, amount, reason: reason.trim() }); }}><Note tone="warn">{L("تحذير: المنصة حالياً تعلّم الدفعة والفاتورة كاملتين كمستردتين حتى عند طلب استرداد جزئي. راجع المعالجة الداخلية قبل تنفيذ استرداد جزئي.","Warning: the current API marks the entire payment and invoice as refunded even for a partial refund request. Review the internal workflow before using a partial refund.")}</Note><Note tone="warn">{L("لا تحتفظ لبيبد بالأموال. يُنفّذ الاسترداد الفعلي بين الطرفين خارج المنصة.","LabiBid holds no funds. The actual refund takes place between the parties off-platform.")}</Note><Field label={L("مبلغ الاسترداد","Refund amount")} required htmlFor="refund-amount" hint={<>{L("قيمة الدفعة: ", "Payment amount: ")}<Money value={payment.amount} currency={payment.currency} /></>}><Input id="refund-amount" dir="ltr" inputMode="decimal" value={amount} maxLength={24} onChange={e => setAmount(e.target.value)} disabled={m.isPending} /></Field><Field label={L("سبب الاسترداد","Refund reason")} required htmlFor="refund-reason"><Textarea id="refund-reason" value={reason} maxLength={400} onChange={e => setReason(e.target.value)} disabled={m.isPending} /></Field>{error && <p role="alert" className="text-sm text-destructive">{error}</p>}</BillingDialog>;
}

function ConfirmRefundDialog({ refund, onClose }: { refund: Refund; onClose: () => void }) {
  const { t, L } = useI18n();
  const utils = trpc.useUtils();
  const [accept, setAccept] = useState(true);
  const [note, setNote] = useState("");
  const m = trpc.billing.confirmRefund.useMutation({ onSuccess: () => { toast.success(L("حُفظ قرار الاسترداد","Refund decision saved")); void utils.project.invalidate(); void utils.pending.invalidate(); void utils.billing.invalidate(); onClose(); }, onError: e => toast.error(errMsg(e, t)) });
  return <BillingDialog title={L("تأكيد استلام المبلغ المسترد","Confirm refund received")} description={refund.reason} pending={m.isPending} onClose={onClose} onSubmit={() => m.mutate({ refundId: refund.id, accept, note: note.trim() || undefined })}><Note tone="warn">{L("أكّد فقط بعد استلام المبلغ من المزود فعلياً خارج لبيبد. عند التأكيد تتحول الدفعة إلى «مستردة» ويُحدَّث رصيد الفاتورة.","Confirm only after you have actually received the money from the provider off-platform. On confirmation the payment becomes refunded and the invoice balance is recalculated.")}</Note><SimpleSelect id="refund-decision" value={accept ? "yes" : "no"} onChange={v => setAccept(v === "yes")} options={[{ value: "yes", label: L("استلمت المبلغ","I received the refund") }, { value: "no", label: L("رفض الطلب","Reject the request") }]} /><Field label={L("ملاحظة (اختياري)","Note (optional)")} htmlFor="refund-note"><Textarea id="refund-note" value={note} maxLength={400} onChange={e => setNote(e.target.value)} /></Field></BillingDialog>;
}

export function InvoiceDetail({ id, scope }: { id: string; scope: Scope }) {
  const { t, L, locale } = useI18n();
  const base = useScopeBase(scope);
  const me = useMe();
  const q = trpc.billing.get.useQuery({ id });
  useCanonicalArea(q.data);
  const qError = q.data ? (q.error as Error | null) : null;
  const [reportOpen, setReportOpen] = useState(false);
  const [paymentDecision, setPaymentDecision] = useState<Payment | null>(null);
  const [refundPayment, setRefundPayment] = useState<Payment | null>(null);
  const [refundDecision, setRefundDecision] = useState<Refund | null>(null);
  const labels = useBillingLabels();
  if (q.isLoading) return <PageSkeleton />;
  if (q.error) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  if (!q.data) return <EmptyState title={t("e.notFoundTitle")} hint={t("e.notFound")} />;
  const inv = q.data;
  // what is due takes credit notes into account (B8); the invoice's own amounts never change
  const balance = inv.balance?.balanceDue ?? remainingMoney(inv.total, inv.amountPaid);
  const isCredit = inv.type === "credit_note";
  const closed = ["cancelled", "paid", "refunded"].includes(inv.status);
  const reportDisabled = inv.side !== "buyer" ? L("يبلّغ العميل عن الدفع في هذا المسار.","The client reports payments in this workflow.") : closed ? L("لا يمكن الإبلاغ عن دفعة على فاتورة مدفوعة أو ملغاة أو مستردة.","A payment cannot be reported on a paid, cancelled or refunded invoice.") : !positiveMoney(balance) ? L("لا يوجد مبلغ متبقٍ للإبلاغ عنه.","There is no outstanding amount to report.") : !positiveMoney(reportableMoney(inv)) ? L("أبلغت عن المبلغ كاملاً، وهو بانتظار تأكيد المزود.","The full amount is already reported and awaits the provider's confirmation.") : undefined;
  const columns: Column<Payment>[] = [
    { key: "no", header: L("الدفعة","Payment"), cell: r => <span className="font-semibold text-teal" dir="ltr">{r.paymentNo}</span>, searchValue: r => r.paymentNo, sortValue: r => r.paymentNo },
    { key: "amount", header: L("المبلغ","Amount"), cell: r => <Money value={r.amount} currency={r.currency} />, sortValue: r => Number(r.amount), csv: r => `${r.currency} ${r.amount}` },
    { key: "status", header: t("a.status"), cell: r => <StatusBadge kind="payment" status={r.status} />, searchValue: r => t(`st.payment.${r.status}`), sortValue: r => r.status },
    { key: "method", header: L("الطريقة","Method"), cell: r => labels.method(r.method), searchValue: r => labels.method(r.method) },
    { key: "reference", header: L("المرجع","Reference"), cell: r => r.reference ?? "—", searchValue: r => r.reference ?? "" },
    { key: "note", header: L("ملاحظة","Note"), cell: r => r.note ?? "—", searchValue: r => r.note ?? "", hideOnMobile: true },
    { key: "date", header: L("تاريخ الدفع","Payment date"), cell: r => fmtDateTime(r.paidAt ?? r.createdAt, locale), sortValue: r => r.paidAt?.getTime() },
    { key: "actions", header: t("a.actions"), cell: r => <div className="flex flex-wrap gap-2">{inv.side === "provider" && r.status === "reported" && r.reportedByUserId !== me.data?.user.id && <Button size="sm" variant="outline" onClick={e => { e.stopPropagation(); setPaymentDecision(r); }}>{L("تأكيد / رفض","Confirm / reject")}</Button>}{inv.side === "provider" && r.status === "confirmed" && <Button size="sm" variant="outline" onClick={e => { e.stopPropagation(); setRefundPayment(r); }}><RefreshCw className="size-3.5" />{L("طلب استرداد","Request refund")}</Button>}{inv.side === "buyer" && r.reportedByUserId !== me.data?.user.id && r.status === "reported" ? <span className="text-xs text-muted-foreground">{L("ينتظر تأكيد المزود","Awaiting provider confirmation")}</span> : null}</div> },
  ];
  const payNo = (pid: string) => inv.payments.find(p => p.id === pid)?.paymentNo ?? pid;
  const refundColumns: Column<Refund>[] = [
    { key: "payment", header: L("الدفعة","Payment"), cell: r => <span className="font-semibold text-teal" dir="ltr">{payNo(r.paymentId)}</span>, searchValue: r => payNo(r.paymentId), sortValue: r => payNo(r.paymentId) },
    { key: "amount", header: L("المبلغ","Amount"), cell: r => <Money value={r.amount} currency={inv.currency} />, sortValue: r => Number(r.amount), csv: r => `${inv.currency} ${r.amount}` },
    { key: "status", header: t("a.status"), cell: r => <StatusBadge kind="refund" status={r.status} />, searchValue: r => labels.refund(r.status), sortValue: r => r.status },
    { key: "reason", header: L("السبب","Reason"), cell: r => r.reason, searchValue: r => r.reason },
    { key: "date", header: L("التاريخ","Date"), cell: r => fmtDateTime(r.createdAt, locale), sortValue: r => r.createdAt.getTime() },
    { key: "actions", header: t("a.actions"), cell: r => <div className="flex flex-wrap gap-2">{inv.side === "buyer" && r.status === "pending" && inv.payments.find(p => p.id === r.paymentId)?.status === "confirmed" && <Button size="sm" variant="outline" onClick={e => { e.stopPropagation(); setRefundDecision(r); }}>{L("تأكيد / رفض","Confirm / reject")}</Button>}</div> },
  ];
  return <div className="space-y-5"><PageHeader back={<div className="space-y-2"><BackLinks base={base} list={{ href: `${base}/invoices`, label: t("nav.invoices") }} project={inv.project} />{inv.project?.id && <RelatedRecords projectId={inv.project.id} current="invoice" />}</div>} title={inv.invoiceNo} subtitle={inv.project?.projectNo ?? labels.type(inv.type)} badge={<StatusBadge kind="invoice" status={inv.status} />} actions={<><Button variant="outline" onClick={() => void openPdf(pdfUrl("invoice", id, locale))}><FileText className="size-4" />{t("a.print")}</Button>{inv.side !== "provider" && !isCredit && <Button disabled={!!reportDisabled} title={reportDisabled} onClick={() => setReportOpen(true)}><CreditCard className="size-4" />{L("الإبلاغ عن دفعة","Report a payment")}</Button>}</>} />{qError && <QueryErrorRetry error={qError} retry={() => void q.refetch()} />}{reportDisabled && inv.side === "buyer" && <p className="text-sm text-muted-foreground">{reportDisabled}</p>}{inv.status === "overdue" && <Note tone="warn" title={t("st.invoice.overdue")}>{L("الفاتورة متأخرة وفق حالتها. تنسيق السداد يتم مباشرة بين الطرفين.","The platform marks this invoice overdue. Payment is arranged directly between the parties.")}</Note>}
    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4"><div className="surface p-4"><p className="text-xs text-muted-foreground">{t("m.subtotal")}</p><p className="mt-2 text-xl font-bold"><Money value={inv.subtotal} currency={inv.currency} /></p></div><div className="surface p-4"><p className="text-xs text-muted-foreground">{t("m.tax")}</p><p className="mt-2 text-xl font-bold"><Money value={inv.taxTotal} currency={inv.currency} /></p></div><div className="surface p-4"><p className="text-xs text-muted-foreground">{t("m.total")}</p><p className="mt-2 text-xl font-bold"><Money value={inv.total} currency={inv.currency} /></p></div><div className="surface p-4"><p className="text-xs text-muted-foreground">{L("المدفوع المؤكد","Confirmed paid")}</p><p className="mt-2 text-xl font-bold"><Money value={inv.amountPaid} currency={inv.currency} /></p></div></div>
    {isCredit && inv.creditFor && <Note tone="info" data-testid="credit-for">{L("إشعار دائن يخفض الفاتورة ","A credit note that reduces invoice ")}<Link className="font-semibold text-teal" href={`${base}/invoices/${inv.creditFor.id}`}><span dir="ltr">{inv.creditFor.invoiceNo}</span></Link>{L(". لا يُدفع؛ الفاتورة الأصلية تبقى كما صدرت ويُخصم منها هذا المبلغ.",". It is not paid; the original invoice stays as issued and this amount is deducted from what is due.")}</Note>}
    {!isCredit && inv.creditNotes.length > 0 && inv.balance && <Section title={L("الإشعارات الدائنة","Credit notes")} description={L("مرتجعات معتمدة تخفض المستحق دون تعديل هذه الفاتورة.","Approved returns that reduce what is due without editing this invoice.")}><div data-testid="invoice-credits" className="space-y-3">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <div className="surface p-3"><p className="text-xs text-muted-foreground">{L("إجمالي الإشعارات الدائنة","Total credited")}</p><p className="mt-1 font-bold"><Money value={inv.balance.credited} currency={inv.currency} /></p></div>
        <div className="surface p-3"><p className="text-xs text-muted-foreground">{L("الصافي بعد الخصم","Net after credits")}</p><p className="mt-1 font-bold"><Money value={inv.balance.netTotal} currency={inv.currency} /></p></div>
        <div className="surface p-3"><p className="text-xs text-muted-foreground">{L("المتبقي للدفع","Balance due")}</p><p className="mt-1 font-bold" data-testid="balance-due"><Money value={inv.balance.balanceDue} currency={inv.currency} /></p></div>
        <div className="surface p-3"><p className="text-xs text-muted-foreground">{L("مستحق للعميل (رد مرة واحدة)","Owed to the client (refund once)")}</p><p className="mt-1 font-bold"><Money value={inv.balance.creditOwed} currency={inv.currency} /></p></div>
      </div>
      <ul className="divide-y divide-border rounded-lg border border-border">{inv.creditNotes.map(c => <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 p-3 text-sm"><Link className="font-semibold text-teal" href={`${base}/invoices/${c.id}`}><span dir="ltr">{c.invoiceNo}</span></Link><span className="text-muted-foreground">{c.issuedAt ? fmtDateTime(c.issuedAt, locale) : "—"}</span><span>{L("قبل الضريبة","Before tax")} <Money value={c.subtotal} currency={inv.currency} /> · {L("الضريبة","Tax")} <Money value={c.taxTotal} currency={inv.currency} /> · <b><Money value={c.total} currency={inv.currency} /></b></span></li>)}</ul>
      {Number(inv.balance.creditOwed) > 0 && <Note tone="warn">{L("دفع العميل أكثر من الصافي. يُرد الفرق مرة واحدة عبر «طلب استرداد» على دفعة مؤكدة، ويؤكد العميل الاستلام.","The client paid more than the net. The difference is returned once through “Request refund” on a confirmed payment, and the client confirms receipt.")}</Note>}
    </div></Section>}
    <Section title={L("بيانات المستند","Document details")}><KV items={[{ k: L("النوع","Type"), v: labels.type(inv.type) }, { k: L("المشروع","Project"), v: inv.project ? <Link className="text-teal" href={`${base}/projects/${inv.project.id}`}><span dir="ltr">{inv.project.projectNo}</span></Link> : "—" }, { k: L("العقد","Contract"), v: inv.contractId ? <Link className="text-teal" href={`${base}/contracts/${inv.contractId}`}>{L("عرض العقد","View contract")}</Link> : "—" }, { k: L("الطلب","Request"), v: inv.requestId ? <Link className="text-teal" href={`${base}/requests/${inv.requestId}`}>{L("عرض الطلب","View request")}</Link> : "—" }, { k: L("مزود الخدمة","Provider"), v: inv.providerName ?? L("مزود الخدمة","Service provider") }, { k: L("تاريخ الإصدار","Issued at"), v: fmtDateTime(inv.issuedAt, locale) }, { k: L("تاريخ الاستحقاق","Due date"), v: fmtDate(inv.dueDate, locale) }, { k: L("المتبقي","Remaining"), v: <Money value={balance} currency={inv.currency} /> }, { k: L("ملاحظات الفاتورة","Invoice notes"), v: inv.notes ?? "—" }, { k: L("مرجع خارجي","External reference"), v: inv.externalRef ?? "—" }]} /><Note tone="warn" className="mt-4">{L("لا توجد قناة دفع إلكتروني أو حساب ضمان لدى لبيبد في هذه النسخة. استخدم الطريقة المتّفق عليها مباشرة مع المزود، ثم سجّل مرجع الدفع هنا.","No online payment or escrow account is configured in this version. Use the method agreed directly with the provider, then record the reference here.")}</Note></Section>
    <Section title={L("البنود","Line items")}><div className="scroll-x"><table className="w-full min-w-[34rem] text-sm"><thead className="text-xs text-muted-foreground"><tr><th className="p-3 text-start">{t("d.description")}</th><th className="p-3 text-start">{L("الكمية","Quantity")}</th><th className="p-3 text-start">{L("سعر الوحدة","Unit price")}</th><th className="p-3 text-start">{L("الضريبة %","Tax %")}</th><th className="p-3 text-start">{t("m.total")}</th></tr></thead><tbody>{inv.items.map(item => <tr key={item.id} className="border-t border-border"><td className="p-3">{invoiceLineText(item.description, locale)}</td><td className="p-3"><Num>{fmtNum(item.quantity)}</Num></td><td className="p-3"><Money value={item.unitPrice} currency={inv.currency} /></td><td className="p-3"><Num>{fmtNum(item.taxRatePct)}%</Num></td><td className="p-3"><Money value={item.lineTotal} currency={inv.currency} /></td></tr>)}</tbody></table></div>{!inv.items.length && <EmptyState title={t("a.noData")} />}<Note tone="legal" className="mt-4">{t("m.taxNote")} {t("m.noTaxInvoice")}</Note><Note tone="info" className="mt-3">{L("إجمالي خصم مستقل غير متاح للفاتورة حالياً؛ تظهر الخصومات المسجلة في بنود العرض/العقد. لا يحسب العميل خصماً رسمياً.","A separate invoice discount total is not currently available. Recorded offer/contract discounts remain in their line items. The client does not calculate an official discount.")}</Note></Section>
    <Section title={L("سجل المدفوعات","Payment history")}><DataTable data={inv.payments} columns={columns} rowKey={r => r.id} exportName={`invoice-${inv.invoiceNo}-payments`} empty={L("لم تُبلَّغ عن مدفوعات لهذه الفاتورة بعد.","No payments have been reported for this invoice yet.")} /></Section><Section title={L("طلبات الاسترداد","Refund requests")} description={L("الاسترداد يتم بين الطرفين خارج لبيبد؛ يسجّل لبيبد الطلب وتأكيد العميل فقط.","Refunds happen between the parties off-platform; LabiBid records the request and the buyer's confirmation only.")}><DataTable data={inv.refunds} columns={refundColumns} rowKey={r => r.id} exportName={`invoice-${inv.invoiceNo}-refunds`} empty={L("لا طلبات استرداد لهذه الفاتورة.","No refund requests for this invoice.")} /></Section><Note tone="warn">{L("لا يتوفر مستند إيصال دفع منفصل حالياً. خدمة الإيصالات الحالية تنشئ مستندات التسليم فقط؛ لذلك لا يظهر زر تنزيل دفعة مالية هنا.","A separate payment receipt document is not available. The current receipt service generates delivery documents only, so a payment receipt download button is intentionally omitted.")}</Note>
    {reportOpen && <ReportPaymentDialog invoice={inv} onClose={() => setReportOpen(false)} />}{paymentDecision && <ConfirmPaymentDialog payment={paymentDecision} onClose={() => setPaymentDecision(null)} />}{refundPayment && <RefundDialog payment={refundPayment} onClose={() => setRefundPayment(null)} />}{refundDecision && <ConfirmRefundDialog refund={refundDecision} onClose={() => setRefundDecision(null)} />}
  </div>;
}
