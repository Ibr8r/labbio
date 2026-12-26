/**
 * The transaction hub's documents center and full timeline (phase 2). Both read the server's read-only views
 * (hub.documents, hub.timeline), which apply the permissions: a document or event this person may not see is never
 * sent. Every document opens where it already lives — its page, its PDF route or /api/files — so nothing is copied.
 */
import { useMemo, useState } from "react";
import { Link } from "wouter";
import type { LucideIcon } from "lucide-react";
import { Banknote, CheckCircle2, ClipboardCheck, Clock, Download, Eye, FileDiff, FileSignature, FileText, FolderOpen, Handshake, Hammer, Lock, MessageSquare, PackageCheck, PenLine, Receipt, RotateCcw, Scale, Search, ShieldCheck, Star, Undo2, Wrench, X, XCircle } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { EmptyState, Money, Num, SimpleSelect, SkeletonRows, Tag } from "@/components/app/ui";
import { trpc } from "@/lib/trpc";
import { useI18n } from "@/i18n";
import { fmtDate, fmtDateTime } from "@/lib/format";
import { fileUrl } from "@/lib/upload";
import { QueryErrorRetry } from "./common";

type L = (ar: string, en: string) => string;

/** The counts the hub's cards need from the documents view (one shared query; the section reuses its cache). */
export function useHubDocuments(projectId: string) {
  return trpc.hub.documents.useQuery({ id: projectId }, { staleTime: 30_000, retry: false });
}

const CATS = ["request", "offer_contract", "annex", "billing", "delivery", "proof", "messages", "disputes"] as const;
type Cat = (typeof CATS)[number];

function catLabel(c: Cat, L: L) {
  return ({
    request: L("الطلب ومرفقاته", "Request & attachments"),
    offer_contract: L("العرض والعقد", "Offer & contract"),
    annex: L("ملاحق العقد", "Contract annexes"),
    billing: L("الفواتير والمطالبات", "Invoices & claims"),
    delivery: L("التسليم والاستلام", "Delivery & receipt"),
    proof: L("صور وإثباتات الإنجاز", "Proof of work"),
    messages: L("مرفقات المحادثات", "Message attachments"),
    disputes: L("النزاعات", "Disputes"),
  } as Record<Cat, string>)[c];
}

const CAT_ICON: Record<Cat, LucideIcon> = { request: FileText, offer_contract: FileSignature, annex: FileDiff, billing: Receipt, delivery: PackageCheck, proof: Eye, messages: MessageSquare, disputes: Scale };

function kindLabel(kind: string, L: L) {
  const m: Record<string, string> = {
    request: L("الطلب الأصلي", "Original request"), contract: L("العقد", "Contract"), purchase_order: L("أمر الشراء", "Purchase order"), offer: L("العرض المعتمد", "Accepted offer"),
    change_order: L("ملحق عقد: أمر تغيير معتمد", "Contract annex: approved change order"),
    invoice: L("فاتورة ضريبية", "Tax invoice"), payment_claim: L("مطالبة دفع", "Payment claim"), credit_note: L("إشعار دائن", "Credit note"), receipt: L("إيصال", "Receipt"),
    service_receipt: L("محضر استلام خدمة", "Service receipt"), delivery_note: L("مذكرة تسليم", "Delivery note"), partial_delivery: L("تسليم جزئي", "Partial delivery"),
    dispute: L("ملف نزاع", "Dispute file"), file: L("ملف مرفوع", "Uploaded file"),
  };
  return m[kind] ?? kind;
}

const previewable = (mime?: string | null) => Boolean(mime && (mime.startsWith("image/") || mime === "application/pdf"));
const sizeText = (n?: number | null) => (n == null ? "" : n >= 1_048_576 ? `${(n / 1_048_576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

/** The documents center the «Documents» card opens: search, category filter, preview and download (by permission). */
export function DocumentsCenter({ projectId, base }: { projectId: string; base: string }) {
  const { L, locale } = useI18n();
  const q = useHubDocuments(projectId);
  const [text, setText] = useState("");
  const [cat, setCat] = useState<"" | Cat>("");
  const [preview, setPreview] = useState<{ title: string; src: string; image: boolean } | null>(null);
  const docs = q.data?.documents ?? [];
  const counts = useMemo(() => { const c = new Map<Cat, number>(); for (const x of docs) c.set(x.category as Cat, (c.get(x.category as Cat) ?? 0) + 1); return c; }, [docs]);
  const needle = text.trim().toLowerCase();
  const shown = docs.filter((x) => (!cat || x.category === cat) && (!needle || [x.title, x.ref ?? "", kindLabel(x.kind, L), catLabel(x.category as Cat, L)].some((v) => v.toLowerCase().includes(needle))));
  return <section className="surface p-3 sm:p-4" data-testid="hub-documents">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="flex items-center gap-2 text-base font-bold"><FolderOpen className="size-5 text-primary" aria-hidden />{L("مركز المستندات", "Documents center")}{q.data && <span className="text-sm font-normal text-muted-foreground">(<Num>{docs.length}</Num>)</span>}</h2>
    </div>
    <div className="mt-3 flex flex-col gap-2 sm:flex-row">
      <div className="relative flex-1"><Search className="pointer-events-none absolute start-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden /><Input value={text} onChange={(e) => setText(e.target.value)} placeholder={L("ابحث بالاسم أو الرقم", "Search by name or number")} className="ps-8" aria-label={L("بحث في المستندات", "Search documents")} data-testid="hub-docs-search" /></div>
      <div className="sm:w-60"><SimpleSelect value={cat} onChange={(v) => setCat(v as "" | Cat)} ariaLabel={L("التصنيف", "Category")} placeholder={L("كل التصنيفات", "All categories")} options={[{ value: "", label: `${L("كل التصنيفات", "All categories")} (${docs.length})` }, ...CATS.filter((c) => counts.get(c)).map((c) => ({ value: c, label: `${catLabel(c, L)} (${counts.get(c)})` }))]} /></div>
    </div>
    {q.data?.restricted.invoices && <p className="mt-2 flex items-center gap-1.5 text-xs text-muted-foreground" data-testid="hub-docs-restricted"><Lock className="size-3.5" aria-hidden />{L("الفواتير ومطالبات الدفع لا تظهر لدورك في الشركة.", "Invoices and payment claims are not shown for your company role.")}</p>}
    {q.isLoading ? <div className="mt-3"><SkeletonRows rows={4} /></div> : q.error ? <QueryErrorRetry error={q.error} retry={() => void q.refetch()} /> : !shown.length ? <EmptyState title={docs.length ? L("لا توجد نتائج مطابقة", "No matching documents") : L("لا توجد مستندات بعد", "No documents yet")} /> :
      <ul className="mt-2 divide-y divide-border" data-testid="hub-docs-list">
        {shown.map((x) => {
          const I = CAT_ICON[x.category as Cat] ?? FileText;
          const file = x.fileId ? fileUrl(x.fileId) : null;
          return <li key={x.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2.5" data-testid="hub-doc" data-category={x.category}>
            <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-primary/10 text-primary"><I className="size-[18px]" aria-hidden /></span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-medium">{x.kind === "file" ? x.title : kindLabel(x.kind, L)}</span>
              <span className="flex flex-wrap gap-x-3 text-xs text-muted-foreground">
                <span>{catLabel(x.category as Cat, L)}</span>
                {x.ref && <span dir="ltr" className="num">{x.ref}</span>}
                {x.at && <span>{fmtDate(x.at, locale)}</span>}
                {x.size != null && <span dir="ltr">{sizeText(x.size)}</span>}
              </span>
            </span>
            <span className="flex shrink-0 items-center gap-1">
              {x.href && <Link href={`${base}/${x.href}`} className="rounded-lg px-2.5 py-1.5 text-sm font-medium text-primary hover:bg-primary/10">{L("فتح", "Open")}</Link>}
              {x.pdf && <button type="button" className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-sm font-medium text-primary hover:bg-primary/10" onClick={() => setPreview({ title: x.ref ?? x.title, src: x.pdf!, image: false })} aria-label={`${L("معاينة", "Preview")} ${x.ref ?? ""}`}><Eye className="size-4" aria-hidden /><span className="hidden sm:inline">{L("معاينة", "Preview")}</span></button>}
              {x.pdf && <a href={x.pdf} download className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-sm font-medium text-primary hover:bg-primary/10" aria-label={`PDF ${x.ref ?? ""}`}><Download className="size-4" aria-hidden />PDF</a>}
              {file && previewable(x.mime) && <button type="button" className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-sm font-medium text-primary hover:bg-primary/10" onClick={() => setPreview({ title: x.title, src: file, image: Boolean(x.mime?.startsWith("image/")) })}><Eye className="size-4" aria-hidden /><span className="hidden sm:inline">{L("معاينة", "Preview")}</span></button>}
              {file && <a href={file} target="_blank" rel="noopener" className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-sm font-medium text-primary hover:bg-primary/10" aria-label={`${L("تنزيل", "Download")} ${x.title}`}><Download className="size-4" aria-hidden /><span className="hidden sm:inline">{L("تنزيل", "Download")}</span></a>}
            </span>
          </li>;
        })}
      </ul>}
    <Dialog open={Boolean(preview)} onOpenChange={(o) => !o && setPreview(null)}>
      <DialogContent className="sm:max-w-4xl">
        <DialogHeader><DialogTitle dir="auto">{preview?.title}</DialogTitle><DialogDescription>{L("معاينة المستند بصلاحيتك الحالية.", "Document preview, opened with your current access.")}</DialogDescription></DialogHeader>
        {preview && (preview.image ? <img src={preview.src} alt={preview.title} className="max-h-[70vh] w-full rounded-lg object-contain" /> : <iframe src={preview.src} title={preview.title} className="h-[70vh] w-full rounded-lg border border-border" data-testid="hub-doc-preview" />)}
      </DialogContent>
    </Dialog>
  </section>;
}

type EventKind = string;
function eventView(kind: EventKind, L: L): { icon: LucideIcon; text: string; tone?: "green" | "red" | "amber" } {
  const m: Record<string, { icon: LucideIcon; text: string; tone?: "green" | "red" | "amber" }> = {
    request_published: { icon: FileText, text: L("نُشر الطلب", "Request published") },
    award: { icon: Handshake, text: L("ترسية العرض", "Offer awarded"), tone: "green" },
    contract_issued: { icon: FileSignature, text: L("صدر العقد", "Contract issued") },
    signed_buyer: { icon: PenLine, text: L("وقّع العميل العقد", "Client signed the contract") },
    signed_provider: { icon: PenLine, text: L("وقّع المزوّد العقد", "Provider signed the contract") },
    milestone_completed: { icon: Hammer, text: L("أبلغ المزوّد باكتمال مرحلة", "Provider reported a milestone complete") },
    milestone_accepted: { icon: CheckCircle2, text: L("قُبلت مرحلة", "Milestone accepted"), tone: "green" },
    milestone_rejected: { icon: XCircle, text: L("رُفضت مرحلة وأُعيدت للعمل", "Milestone rejected and sent back"), tone: "red" },
    delivery_rejected: { icon: XCircle, text: L("رُفض إيصال التسليم", "Delivery receipt rejected"), tone: "red" },
    change_requested: { icon: FileDiff, text: L("طُلب أمر تغيير", "Change order requested") },
    change_approved: { icon: CheckCircle2, text: L("اعتُمد أمر التغيير", "Change order approved"), tone: "green" },
    delivery_submitted: { icon: PackageCheck, text: L("قُدّم مستند تسليم", "Delivery document submitted") },
    delivery_accepted: { icon: CheckCircle2, text: L("قُبل مستند التسليم", "Delivery document accepted"), tone: "green" },
    invoice_issued: { icon: Receipt, text: L("صدرت فاتورة ضريبية", "Tax invoice issued") },
    claim_issued: { icon: Receipt, text: L("صدرت مطالبة دفع", "Payment claim issued") },
    credit_issued: { icon: Undo2, text: L("صدر إشعار دائن", "Credit note issued") },
    payment_reported: { icon: Banknote, text: L("سُجّلت دفعة", "Payment recorded"), tone: "amber" },
    payment_confirmed: { icon: CheckCircle2, text: L("أُكّد استلام الدفعة", "Payment receipt confirmed"), tone: "green" },
    payment_rejected: { icon: XCircle, text: L("رُفض تأكيد الدفعة", "Payment not confirmed"), tone: "red" },
    refund_requested: { icon: RotateCcw, text: L("طُلب استرداد", "Refund requested") },
    review: { icon: Star, text: L("أُضيف تقييم", "Review added") },
    dispute_opened: { icon: Scale, text: L("فُتح نزاع", "Dispute opened"), tone: "red" },
    dispute_resolved: { icon: Scale, text: L("حُسم النزاع", "Dispute resolved") },
    warranty_opened: { icon: ShieldCheck, text: L("فُتحت مطالبة ضمان", "Warranty claim opened"), tone: "amber" },
    warranty_fixed: { icon: ShieldCheck, text: L("أبلغ المزوّد بإصلاح الضمان", "Provider reported the warranty fix") },
    warranty_closed: { icon: ShieldCheck, text: L("أُغلقت مطالبة الضمان", "Warranty claim closed") },
    maintenance_proposed: { icon: Wrench, text: L("اقتُرح عقد صيانة", "Maintenance contract proposed") },
    maintenance_active: { icon: Wrench, text: L("بدأ عقد الصيانة", "Maintenance contract started"), tone: "green" },
    visit_done: { icon: Wrench, text: L("نُفذت زيارة صيانة", "Maintenance visit done") },
    visit_confirmed: { icon: CheckCircle2, text: L("أكّد العميل زيارة الصيانة", "Client confirmed the maintenance visit"), tone: "green" },
    return_requested: { icon: RotateCcw, text: L("طُلب إرجاع بضائع", "Goods return requested"), tone: "amber" },
    return_approved: { icon: CheckCircle2, text: L("وُوفق على الإرجاع", "Return approved") },
    return_rejected: { icon: XCircle, text: L("رُفض الإرجاع", "Return rejected"), tone: "red" },
    return_received: { icon: PackageCheck, text: L("استُلمت البضائع المرتجعة", "Returned goods received") },
    approval_requested: { icon: ClipboardCheck, text: L("أُرسل للموافقة الداخلية", "Sent for internal approval"), tone: "amber" },
    approval_approved: { icon: CheckCircle2, text: L("وافق معتمد داخلي", "Internal approver approved"), tone: "green" },
    approval_rejected: { icon: XCircle, text: L("رفض معتمد داخلي", "Internal approver rejected"), tone: "red" },
  };
  return m[kind] ?? { icon: Clock, text: kind };
}

/** Status words beside an event (the record's state now), from the enums the records already use. */
function statusWord(s: string, L: L) {
  const m: Record<string, string> = {
    pending: L("قيد الانتظار", "Pending"), approved: L("معتمد", "Approved"), rejected: L("مرفوض", "Rejected"), cancelled: L("ملغى", "Cancelled"),
    reported: L("بانتظار التأكيد", "Awaiting confirmation"), pending_confirmation: L("بانتظار التأكيد", "Awaiting confirmation"), confirmed: L("مؤكدة", "Confirmed"), failed: L("لم تُؤكَّد", "Not confirmed"), refunded: L("مستردة", "Refunded"),
    issued: L("صادرة", "Issued"), sent: L("مرسلة", "Sent"), overdue: L("متأخرة", "Overdue"), paid: L("مدفوعة", "Paid"), partially_paid: L("مدفوعة جزئياً", "Partly paid"), void: L("ملغاة", "Void"),
    submitted: L("مقدَّم", "Submitted"), accepted: L("مقبول", "Accepted"), completed: L("مكتمل", "Completed"), in_progress: L("قيد التنفيذ", "In progress"),
    open: L("مفتوح", "Open"), under_review: L("قيد المراجعة", "Under review"), awaiting_response: L("بانتظار الرد", "Awaiting response"), escalated: L("مصعّد", "Escalated"), resolved_buyer: L("حُسم للعميل", "Resolved for client"), resolved_provider: L("حُسم للمزوّد", "Resolved for provider"), resolved_split: L("حُسم بالتقاسم", "Resolved split"),
    fixed: L("أُصلح", "Fixed"), closed: L("مغلق", "Closed"), declined: L("مرفوض", "Declined"), requested: L("مطلوب", "Requested"), received: L("مستلَم", "Received"),
    proposed: L("مقترح", "Proposed"), active: L("ساري", "Active"), ended: L("منتهٍ", "Ended"), processed: L("نُفّذ", "Processed"), done: L("منفذة", "Done"), scheduled: L("مجدولة", "Scheduled"), missed: L("فائتة", "Missed"),
    signed_buyer: L("وقّعه العميل", "Signed by client"), signed_provider: L("وقّعه المزوّد", "Signed by provider"), draft: L("مسودة", "Draft"), disputed: L("عليه نزاع", "Disputed"),
  };
  return m[s] ?? s;
}

const FILTERS = [
  { key: "", ar: "كل الأحداث", en: "All events" },
  { key: "contract", ar: "العقد والتنفيذ", en: "Contract & work", kinds: ["award", "contract_issued", "signed_buyer", "signed_provider", "milestone_completed", "milestone_accepted", "milestone_rejected", "change_requested", "change_approved", "delivery_submitted", "delivery_rejected", "delivery_accepted", "request_published"] },
  { key: "money", ar: "الفواتير والدفعات", en: "Invoices & payments", kinds: ["invoice_issued", "claim_issued", "credit_issued", "payment_reported", "payment_confirmed", "payment_rejected", "refund_requested"] },
  { key: "after", ar: "الضمان والصيانة والمرتجعات", en: "Warranty, maintenance & returns", kinds: ["warranty_opened", "warranty_fixed", "warranty_closed", "maintenance_proposed", "maintenance_active", "visit_done", "visit_confirmed", "return_requested", "return_approved", "return_rejected", "return_received"] },
  { key: "approvals", ar: "الموافقات الداخلية", en: "Internal approvals", kinds: ["approval_requested", "approval_approved", "approval_rejected"] },
  { key: "disputes", ar: "النزاعات والتقييمات", en: "Disputes & reviews", kinds: ["dispute_opened", "dispute_resolved", "review"] },
] as const;

/** The full timeline (loaded only when its section is opened): date and time, action, status, actor and document. */
export function TransactionTimeline({ projectId, base, only }: { projectId: string; base: string; only?: "approvals" }) {
  const { L, locale } = useI18n();
  const q = trpc.hub.timeline.useQuery({ id: projectId }, { staleTime: 30_000, retry: false });
  const [filter, setFilter] = useState<string>(only ?? "");
  const all = q.data?.events ?? [];
  const kinds = FILTERS.find((f) => f.key === filter);
  const events = kinds && "kinds" in kinds ? all.filter((e) => (kinds.kinds as readonly string[]).includes(e.kind)) : all;
  const available = FILTERS.filter((f) => !("kinds" in f) || all.some((e) => (f.kinds as readonly string[]).includes(e.kind)));
  const actorText = (a: { side: string; name: string | null }) => a.side === "system" ? L("المنصة", "Platform") : `${a.side === "buyer" ? L("العميل", "Client") : L("المزوّد", "Provider")}${a.name ? `: ${a.name}` : ""}`;
  return <section className="surface p-3 sm:p-4" data-testid={only ? "hub-approvals" : "hub-timeline"}>
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="flex items-center gap-2 text-base font-bold">{only ? <ClipboardCheck className="size-5 text-primary" aria-hidden /> : <Clock className="size-5 text-primary" aria-hidden />}{only ? L("الموافقات الداخلية", "Internal approvals") : L("الخط الزمني للمعاملة", "Transaction timeline")}{q.data && <span className="text-sm font-normal text-muted-foreground">(<Num>{events.length}</Num>)</span>}</h2>
      {only && <Link href="/company/approvals" className="text-sm font-medium text-primary hover:underline">{L("صفحة الموافقات", "Approvals page")}</Link>}
    </div>
    {!only && available.length > 2 && <div className="mt-3 flex gap-1.5 overflow-x-auto pb-1" role="tablist" aria-label={L("تصفية الأحداث", "Filter events")}>
      {available.map((f) => <button key={f.key} type="button" role="tab" aria-selected={filter === f.key} onClick={() => setFilter(f.key)} className={`shrink-0 rounded-full border px-3 py-1 text-xs font-medium ${filter === f.key ? "border-primary bg-primary text-primary-foreground" : "border-border bg-card hover:border-primary/60"}`} data-testid={`hub-tl-filter-${f.key || "all"}`}>{L(f.ar, f.en)}</button>)}
    </div>}
    {q.data?.restricted.invoices && !only && <p className="mt-2 flex items-center gap-1.5 text-xs text-muted-foreground"><Lock className="size-3.5" aria-hidden />{L("أحداث الفواتير والدفعات لا تظهر لدورك في الشركة.", "Invoice and payment events are not shown for your company role.")}</p>}
    {q.isLoading ? <div className="mt-3"><SkeletonRows rows={5} /></div> : q.error ? <QueryErrorRetry error={q.error} retry={() => void q.refetch()} /> : !events.length ? <EmptyState title={only ? L("لا توجد موافقات داخلية على هذه المعاملة", "No internal approvals on this transaction") : L("لا توجد أحداث", "No events")} /> :
      <ol className="relative mt-3 space-y-0 border-s-2 border-border ps-4" data-testid="hub-tl-list">
        {events.map((e) => {
          const v = eventView(e.kind, L);
          const I = v.icon;
          const tone = v.tone === "green" ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-400/15 dark:text-emerald-200" : v.tone === "red" ? "bg-red-100 text-red-800 dark:bg-red-400/15 dark:text-red-200" : v.tone === "amber" ? "bg-amber-100 text-amber-800 dark:bg-amber-400/15 dark:text-amber-200" : "bg-primary/10 text-primary";
          return <li key={e.id} className="relative pb-4 last:pb-0" data-testid="hub-tl-event" data-kind={e.kind}>
            <span className={`absolute -start-[1.6rem] top-0 grid size-6 place-items-center rounded-full ring-4 ring-card ${tone}`}><I className="size-3.5" aria-hidden /></span>
            <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1">
              <div className="min-w-0">
                <p className="text-sm font-semibold leading-snug">{v.text}{e.ref && <> · <span dir="ltr" className="num">{e.ref}</span></>}</p>
                <p className="text-xs text-muted-foreground">{fmtDateTime(e.at, locale)} · {actorText(e.actor)}</p>
                {e.detail && <p className="text-xs text-muted-foreground" dir="auto">{e.detail.startsWith("LAB-") ? <span dir="ltr">{e.detail}</span> : approvalEntity(e.detail, L) ?? e.detail}</p>}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {e.amount != null && Number(e.amount) !== 0 && <Money value={e.amount} currency={e.currency ?? "AED"} />}
                {e.status && <Tag tone="neutral">{statusWord(e.status, L)}</Tag>}
                {e.href && <Link href={`${base}/${e.href}`} className="text-xs font-medium text-primary hover:underline">{L("عرض", "View")}</Link>}
                {e.pdf && <a href={e.pdf} target="_blank" rel="noopener" className="inline-flex items-center gap-0.5 text-xs font-medium text-primary hover:underline"><Download className="size-3.5" aria-hidden />PDF</a>}
              </div>
            </div>
          </li>;
        })}
      </ol>}
    {filter && !only && <button type="button" className="mt-2 inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-primary" onClick={() => setFilter("")}><X className="size-3.5" aria-hidden />{L("إلغاء التصفية", "Clear filter")}</button>}
  </section>;
}

function approvalEntity(t: string, L: L) {
  return ({ service_request: L("طلب الشراء", "Purchase request"), award: L("الترسية", "Award"), change_order: L("أمر تغيير", "Change order"), purchase_order: L("أمر شراء", "Purchase order") } as Record<string, string>)[t];
}
