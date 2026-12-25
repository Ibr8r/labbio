/**
 * The transaction hub on the project page: what to do next, one button per part of the transaction with its real
 * count, and a short financial summary that opens into the full figures. Everything here reads existing data:
 * the next action comes from «بانتظارك» (pending.list) filtered to this project, the counts from project.get,
 * and the money from project.finance (computed on the server). Nothing is stored and no action is new: each
 * button opens the part of the page (or the page) where the existing action already lives.
 */
import { useState, type ReactNode } from "react";
import { Link } from "wouter";
import { Activity, AlertTriangle, ArrowRight, ArrowUpRight, BellRing, CheckCircle2, ChevronDown, FileSignature, FileText, Info, ListChecks, FileDiff, PackageCheck, PackageSearch, CalendarClock, Receipt, ShieldCheck, Star, Scale, MessageSquare, Layers, Wrench, type LucideIcon } from "lucide-react";
import { trpc } from "@/lib/trpc";
import { useI18n } from "@/i18n";
import { Money, Num, Tag } from "@/components/app/ui";
import { PENDING_KIND } from "./Pending";
import type { Outputs, ProjectData } from "./common";

type PendingItem = Outputs["pending"]["list"]["items"][number];

/** «بانتظارك» items of this project only (the same list and the same counter, filtered — no second task list). */
export function useProjectPending(projectId: string) {
  const q = trpc.pending.list.useQuery(undefined, { refetchInterval: 60_000 });
  return (q.data?.items ?? []).filter((i) => i.projectId === projectId);
}

/** The tab a «بانتظارك» path opens on this project page, or null when the item lives on another page. */
function tabOf(path: string, projectId: string): string | null {
  if (!path.startsWith(`projects/${projectId}`)) return null;
  return new URLSearchParams(path.split("?")[1] ?? "").get("tab") ?? "overview";
}

/**
 * The top of the transaction: title and status, the reference numbers (on a phone they fold into a small
 * expandable line), and the page's few header actions as compact buttons.
 */
export function TransactionHeader({ back, title, badge, refs, dates, actions }: {
  back: ReactNode; title: string; badge: ReactNode;
  refs: Array<{ label: string; value: string }>;
  dates: Array<{ label: string; value: string }>;
  actions?: ReactNode;
}) {
  const { L } = useI18n();
  const [open, setOpen] = useState(false);
  const line = <>{refs.map((r) => <span key={r.value} className="inline-flex items-center gap-1"><span className="text-muted-foreground/80">{r.label}</span><Num>{r.value}</Num></span>)}{dates.map((x) => <span key={x.label}>{x.label} {x.value}</span>)}</>;
  return <header className="space-y-1.5" data-testid="hub-header">
    {back}
    <div className="flex items-start gap-3">
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <h1 className="line-clamp-2 text-lg font-bold leading-snug sm:line-clamp-none sm:text-2xl">{title}</h1>
          {badge}
        </div>
        <p className="mt-1 hidden flex-wrap gap-x-4 gap-y-0.5 text-xs text-muted-foreground sm:flex" data-testid="hub-numbers">{line}</p>
        <div className="mt-1 sm:hidden">
          <button type="button" className="inline-flex items-center gap-1 text-xs text-muted-foreground" aria-expanded={open} onClick={() => setOpen((v) => !v)} data-testid="hub-numbers-toggle">
            <Num>{refs[refs.length - 1]?.value}</Num><span aria-hidden>·</span>{open ? L("إخفاء المراجع", "Hide references") : L("المراجع والتواريخ", "References & dates")}<ChevronDown className={`size-3.5 transition-transform ${open ? "rotate-180" : ""}`} aria-hidden />
          </button>
          {open && <p className="mt-1 flex flex-col gap-0.5 text-xs text-muted-foreground" data-testid="hub-numbers-mobile">{line}</p>}
        </div>
      </div>
      {actions && <div className="flex shrink-0 items-center gap-1.5">{actions}</div>}
    </div>
  </header>;
}

/** A compact header action: icon only on a phone (named for screen readers), icon and text from sm up. */
export function HeaderAction({ href, icon: I, label }: { href: string; icon: LucideIcon; label: string }) {
  return <Link href={href} title={label} aria-label={label} className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-border bg-card px-2.5 text-sm font-medium transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
    <I className="size-4" aria-hidden /><span className="hidden sm:inline">{label}</span>
  </Link>;
}

export function TransactionNextAction({ projectId, base, items, onTab, status, actions, inPage }: {
  projectId: string; base: string; items: PendingItem[]; onTab: (tab: string) => void;
  /** what the transaction is doing when nothing waits for this person */
  status: { tone: "info" | "success" | "warn"; text: string };
  /** buttons for actions that are available but not a waiting task (start work, issue an invoice) */
  actions?: ReactNode;
  /** items this page can carry out itself (the existing mutation), with the button's label */
  inPage?: Partial<Record<PendingItem["kind"], { label: string; run: () => void; busy?: boolean }>>;
}) {
  const { L } = useI18n();
  const waiting = items.length > 0;
  const tone = waiting ? "border-amber-300 bg-amber-50/80 dark:border-amber-400/30 dark:bg-amber-400/10"
    : status.tone === "warn" ? "border-amber-300 bg-amber-50 dark:border-amber-400/30 dark:bg-amber-400/10"
    : status.tone === "success" ? "border-emerald-200 bg-emerald-50/70 dark:border-emerald-400/20 dark:bg-emerald-400/5"
    : "border-border bg-card";
  const Icon = waiting ? BellRing : status.tone === "success" ? CheckCircle2 : status.tone === "warn" ? AlertTriangle : Activity;
  const iconTone = waiting || status.tone === "warn" ? "bg-amber-100 text-amber-800 dark:bg-amber-400/15 dark:text-amber-200" : status.tone === "success" ? "bg-emerald-100 text-emerald-700 dark:bg-emerald-400/15 dark:text-emerald-300" : "bg-primary/10 text-primary";
  return <section className={`flex flex-col rounded-xl border p-3 sm:p-4 ${tone}`} data-testid="hub-next-action" aria-labelledby="hub-next-title">
    <div className="flex items-start gap-3">
      <span className={`grid size-9 shrink-0 place-items-center rounded-lg ${iconTone}`}><Icon className="size-5" aria-hidden /></span>
      <div className="min-w-0 flex-1">
        <h2 id="hub-next-title" className="text-sm font-semibold">{waiting ? L("الإجراء التالي", "Next action") : L("حالة المعاملة", "Transaction status")}{waiting && <span className="ms-2 rounded-full bg-amber-500 px-2 py-0.5 text-xs font-bold text-white"><Num>{items.length}</Num></span>}</h2>
        {!waiting && <p className="mt-0.5 text-sm text-muted-foreground" data-testid="execution-note">{status.text}</p>}
      </div>
      {actions && <div className="hidden shrink-0 flex-wrap gap-2 sm:flex">{actions}</div>}
    </div>
    {waiting && <ul className="mt-3 space-y-2">
      {items.map((i) => {
        const k = PENDING_KIND[i.kind];
        const I = k.icon;
        const tab = tabOf(i.path, projectId);
        const own = inPage?.[i.kind];
        const body = <>
          <I className="size-4 shrink-0 text-amber-700 dark:text-amber-300" aria-hidden />
          <span className="min-w-0 flex-1">
            <span className="block text-sm font-medium">{k.label(L, i)}</span>
            <span className="mt-0.5 flex flex-wrap gap-x-3 text-xs text-muted-foreground">
              {i.ref && <Num>{i.ref}</Num>}
              {i.meta?.amount != null && <Money value={String(i.meta.amount)} currency={String(i.meta.currency ?? "AED")} className="font-semibold text-foreground" />}
              {i.meta?.days != null && Number(i.meta.days) !== 0 && <span>{L("المدة", "Time")} <Num>{Number(i.meta.days) > 0 ? `+${i.meta.days}` : String(i.meta.days)}</Num> {L("يوم", "days")}</span>}
            </span>
          </span>
          <span className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-primary px-3 py-1.5 text-sm font-semibold text-primary-foreground">{own?.label ?? k.action(L)}<ArrowRight className="size-4 rtl:rotate-180" aria-hidden /></span>
        </>;
        const cls = "flex w-full items-center gap-3 rounded-lg bg-background/90 p-2.5 text-start transition-colors hover:bg-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60";
        return <li key={i.key} data-testid={`hub-action-${i.kind}`}>
          {own ? <button type="button" className={cls} disabled={own.busy} onClick={own.run}>{body}</button>
            : tab ? <button type="button" className={cls} onClick={() => onTab(tab)}>{body}</button> : <Link href={i.href ?? `${base}/${i.path}`} className={cls}>{body}</Link>}
        </li>;
      })}
    </ul>}
    {actions && <div className="mt-3 flex flex-wrap gap-2 sm:hidden">{actions}</div>}
  </section>;
}

export type SmartCard = {
  key: string; icon: LucideIcon; label: string; value: ReactNode;
  /** a short second line under the value (e.g. how many are still open) */
  sub?: ReactNode;
  /** the value is a word or a reference rather than a count: shown smaller */
  text?: boolean;
  /** the page section this card opens; the card shows as selected while that section is open */
  tab?: string;
  href?: string; attention?: boolean; hint?: string;
};

/**
 * The transaction's parts as cards — the page's own navigation: a card opens its section below (in place of the
 * old tab bar, so nothing is listed twice) or the document's page. Real counts only.
 */
export function SmartButtons({ cards, active, onTab }: { cards: SmartCard[]; active?: string; onTab: (tab: string) => void }) {
  return <nav className="grid grid-cols-2 gap-2 min-[360px]:grid-cols-3 sm:grid-cols-4 sm:gap-3 lg:grid-cols-4 2xl:grid-cols-5" aria-label="Transaction" data-testid="hub-smart-buttons">
    {cards.map((c) => {
      const I = c.icon;
      const selected = Boolean(c.tab && c.tab === active);
      const inner = <>
        <span className="flex w-full items-start justify-between gap-1">
          <span className={`grid size-8 shrink-0 place-items-center rounded-lg sm:size-9 ${c.attention ? "bg-amber-100 text-amber-800 dark:bg-amber-400/15 dark:text-amber-200" : selected ? "bg-primary text-primary-foreground" : "bg-primary/10 text-primary"}`}><I className="size-4 sm:size-[18px]" aria-hidden /></span>
          {c.attention && <span className="mt-0.5 size-2.5 shrink-0 rounded-full bg-amber-500 ring-2 ring-card" aria-label="!" />}
          {c.href && !c.attention && <ArrowUpRight className="size-3.5 shrink-0 text-muted-foreground rtl:-scale-x-100" aria-hidden />}
        </span>
        <span className={`mt-2 block w-full ${c.text ? "text-xs font-semibold leading-snug sm:text-sm [overflow-wrap:break-word]" : "text-xl font-bold leading-none sm:text-2xl"}`}>{c.value}</span>
        {c.sub && <span className="mt-0.5 block text-[11px] leading-tight text-amber-700 dark:text-amber-300">{c.sub}</span>}
        <span className="mt-1 line-clamp-2 block text-xs leading-tight text-muted-foreground">{c.label}</span>
      </>;
      const cls = `relative flex min-h-[6.25rem] min-w-0 flex-col items-start rounded-xl border p-2.5 text-start transition-all sm:p-3 hover:border-primary/60 hover:shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${selected ? "border-primary bg-primary/5 shadow-sm ring-1 ring-primary dark:bg-primary/10" : "border-border bg-card"}`;
      return c.href
        ? <Link key={c.key} href={c.href} className={cls} title={c.hint ?? c.label} data-testid={`hub-card-${c.key}`}>{inner}</Link>
        : <button key={c.key} type="button" className={cls} title={c.hint ?? c.label} aria-current={selected ? "true" : undefined} onClick={() => c.tab && onTab(c.tab)} data-testid={`hub-card-${c.key}`}>{inner}</button>;
    })}
  </nav>;
}

/** A LAB reference that wraps after its year (LAB-REQ-2026- / 000041) instead of anywhere. */
function RefNo({ value }: { value: string }) {
  const at = value.lastIndexOf("-");
  return <span dir="ltr" className="num inline-block">{at > 0 ? <>{value.slice(0, at + 1)}<wbr />{value.slice(at + 1)}</> : value}</span>;
}

/**
 * Counts for the cards whose section loads its own data (maintenance, materials): the same queries the sections
 * use (shared cache, so opening the section costs nothing more). Called before the page's early returns.
 */
export function useHubExtras(projectId: string, opts: { maintenance: boolean; materials: boolean }) {
  const m = trpc.maintenance.forProject.useQuery({ projectId }, { enabled: opts.maintenance });
  const src = trpc.sourcing.forProject.useQuery({ projectId }, { enabled: opts.materials });
  return { maintenance: opts.maintenance ? m.data : undefined, materials: opts.materials ? src.data : undefined };
}

/** Builds the smart cards of a project from what project.get already returns (real counts only). */
export function smartCards({ d, base, items, can, L, extras, show }: {
  d: ProjectData; base: string; items: PendingItem[]; L: (ar: string, en: string) => string;
  /** an action is available on this part, so its card stays even when it holds nothing yet */
  can: { change: boolean; delivery: boolean; invoice: boolean; review: boolean; warrantyTab: boolean; paymentsTab: boolean };
  extras: ReturnType<typeof useHubExtras>;
  /** sections this account has (the old tabs): maintenance for buyers/companies/providers, materials for the provider */
  show: { maintenance: boolean; materials: boolean };
}): SmartCard[] {
  const waits = (...kinds: string[]) => items.some((i) => kinds.includes(i.kind));
  const accepted = d.milestones.filter((m) => m.status === "accepted").length;
  const openChanges = d.changeOrders.filter((c) => ["pending", "buyer_approved", "provider_approved"].includes(c.status)).length;
  const stages = d.paymentStages ?? [];
  const contractLabel: Record<string, string> = { draft: L("مسودة", "Draft"), issued: L("بانتظار التوقيع", "Awaiting signatures"), signed_buyer: L("وقّعه العميل", "Signed by client"), signed_provider: L("وقّعه المزوّد", "Signed by provider"), active: L("ساري", "Active"), completed: L("مكتمل", "Completed"), cancelled: L("ملغى", "Cancelled"), disputed: L("عليه نزاع", "Disputed") };
  const other = d.side === "buyer" ? d.provider?.displayName : d.buyerUser?.name;
  const mt = extras.maintenance;
  const mtValue = mt?.plan ? <Num>{mt.visits.length}</Num> : mt?.canPropose ? L("أضف عقداً", "Add a plan") : L("لا يوجد", "None");
  const planLabel: Record<string, string> = { proposed: L("بانتظار الموافقة", "Awaiting approval"), active: L("ساري", "Active"), declined: L("مرفوض", "Declined"), ended: L("منتهٍ", "Ended"), cancelled: L("ملغى", "Cancelled") };
  const cards: Array<SmartCard | false> = [
    { key: "overview", icon: Info, label: L("تفاصيل الاتفاق والأطراف", "Agreement & parties"), value: other ?? L("عرض", "View"), text: true, tab: "overview", attention: d.disputes.some((x) => ["open", "under_review", "awaiting_response", "escalated"].includes(x.status)) },
    { key: "request", icon: FileText, label: L("الطلب الأصلي", "Original request"), value: <RefNo value={d.request.requestNo} />, text: true, href: `${base}/requests/${d.request.id}` },
    { key: "contract", icon: FileSignature, label: d.contract.type === "purchase_order" || d.contract.type === "lpo" ? L("أمر الشراء", "Purchase order") : L("العقد", "Contract"), value: contractLabel[d.contract.status] ?? d.contract.status, text: true, href: `${base}/contracts/${d.contract.id}`, attention: waits("sign_contract") },
    d.milestones.length > 0 && { key: "milestones", icon: ListChecks, label: L("المراحل المقبولة", "Milestones accepted"), value: <Num>{accepted}/{d.milestones.length}</Num>, tab: "milestones", attention: waits("accept_milestone") },
    (d.changeOrders.length > 0 || can.change) && { key: "changes", icon: FileDiff, label: L("أوامر التغيير", "Change orders"), value: <Num>{d.changeOrders.length}</Num>, sub: openChanges > 0 ? <>{L("مفتوح", "open")} <Num>{openChanges}</Num></> : undefined, tab: "delivery", attention: waits("approve_change") },
    (d.deliveryReceipts.length > 0 || can.delivery) && { key: "deliveries", icon: PackageCheck, label: L("التسليمات", "Deliveries"), value: <Num>{d.deliveryReceipts.length}</Num>, tab: "delivery", attention: waits("accept_delivery") },
    can.paymentsTab && stages.length > 0 && { key: "stages", icon: CalendarClock, label: L("دفعات مسددة من الخطة", "Payment stages paid"), value: <Num>{stages.filter((x) => x.state === "paid").length}/{stages.length}</Num>, tab: "payments", attention: waits("claim_stage") || stages.some((x) => x.state === "due") },
    (d.invoices.length > 0 || can.invoice) && { key: "invoices", icon: Receipt, label: L("الفواتير والمطالبات", "Invoices & claims"), value: <Num>{d.invoices.length}</Num>, tab: "billing", attention: waits("pay_invoice", "confirm_payment") },
    (d.reviews.length > 0 || can.review) && { key: "reviews", icon: Star, label: L("التقييمات", "Reviews"), value: <Num>{d.reviews.length}</Num>, tab: "billing", attention: waits("leave_review") },
    can.warrantyTab && { key: "warranty", icon: ShieldCheck, label: L("الضمان", "Warranty"), value: d.warrantyClaims.length ? <Num>{d.warrantyClaims.length}</Num> : d.warranty.active ? L("ساري", "Active") : d.warranty.months ? L("انتهى", "Ended") : L("لا ضمان", "None"), text: !d.warrantyClaims.length, sub: d.warrantyClaims.length ? L("مطالبات", "claims") : undefined, tab: "warranty", attention: waits("warranty_claim", "confirm_warranty_fix") },
    show.maintenance && { key: "maintenance", icon: Wrench, label: L("عقد الصيانة", "Maintenance"), value: mtValue, text: !mt?.plan, sub: mt?.plan ? <>{L("زيارات", "visits")} · {planLabel[mt.plan.status] ?? mt.plan.status}</> : undefined, tab: "maintenance" },
    show.materials && { key: "materials", icon: PackageSearch, label: L("المواد والتوريد", "Materials & sourcing"), value: extras.materials ? <Num>{extras.materials.requests.length}</Num> : "—", sub: extras.materials && Number(extras.materials.materialsCommitted) > 0 ? <Money value={extras.materials.materialsCommitted} currency={extras.materials.currency} /> : undefined, tab: "materials" },
    d.disputes.length > 0 && { key: "disputes", icon: Scale, label: L("النزاعات", "Disputes"), value: <Num>{d.disputes.length}</Num>, tab: "overview" },
    d.siblings.length > 1 && { key: "parts", icon: Layers, label: L("أجزاء الطلب", "Parts of the request"), value: <><Num>{d.siblings.findIndex((x) => x.current) + 1}</Num>/<Num>{d.siblings.length}</Num></>, tab: "overview" },
    { key: "messages", icon: MessageSquare, label: L("المحادثات", "Conversations"), value: <Num>{d.conversationIds.length}</Num>, tab: "discussion" },
  ];
  return cards.filter((c): c is SmartCard => Boolean(c));
}

/** Short summary first (value, paid, owed now, left, the two progress bars); the full figures open below it. */
export function TransactionFinance({ projectId, progress }: { projectId: string; progress: number }) {
  const { L } = useI18n();
  const [open, setOpen] = useState(false);
  const q = trpc.project.finance.useQuery({ id: projectId });
  const f = q.data;
  if (q.isLoading) return <section className="surface h-40 animate-pulse p-4" aria-busy="true" />;
  if (!f) return null;
  const cur = f.currency;
  const m = (v: string) => <Money value={v} currency={cur} />;
  const Bar = ({ label, value, tone }: { label: string; value: number; tone: string }) => <div>
    <div className="flex justify-between text-xs text-muted-foreground"><span>{label}</span><Num>{value}%</Num></div>
    <div className="mt-1 h-2 overflow-hidden rounded-full bg-muted" role="progressbar" aria-label={label} aria-valuenow={value} aria-valuemin={0} aria-valuemax={100}><div className={`h-full rounded-full ${tone}`} style={{ width: `${value}%` }} /></div>
  </div>;
  const valueParts = <p className="mt-0.5 text-xs text-muted-foreground">{L("الأصلية", "Original")} {m(f.original)}{Number(f.approvedChanges) !== 0 && <> · {L("التغييرات المعتمدة", "Approved changes")} {Number(f.approvedChanges) > 0 ? "+" : ""}{m(f.approvedChanges)}</>}</p>;
  if (f.restricted) return <section className="surface p-3 sm:p-4" data-testid="hub-finance">
    <h2 className="text-sm font-semibold">{L("الملخص المالي", "Financial summary")}</h2>
    <p className="mt-2 text-xs text-muted-foreground">{L("قيمة العقد الحالية", "Current contract value")}</p>
    <p className="text-xl font-bold">{m(f.current)}</p>{valueParts}
    <p className="mt-3 text-xs text-muted-foreground" data-testid="hub-finance-restricted">{L("تفاصيل المطالبات والمدفوعات غير متاحة لدورك في الشركة.", "Claims and payments are not available for your role in the company.")}</p>
    <div className="mt-3"><Bar label={L("تقدّم التنفيذ", "Work progress")} value={progress} tone="bg-sky-500" /></div>
  </section>;
  const late = Number(f.overdue) > 0;
  const rows: Array<[string, ReactNode, string?]> = [
    [L("قيمة العقد الأصلية", "Original contract value"), m(f.original)],
    [L("التغييرات المالية المعتمدة", "Approved financial changes"), m(f.approvedChanges)],
    [L("إجمالي قيمة العقد الحالية", "Current contract value"), m(f.current)],
    [L("إجمالي المطالبات الصادرة", "Total claims issued"), m(f.claimed), L("الفواتير ومطالبات الدفع الصادرة وغير الملغاة؛ كلتاهما من قيمة العقد نفسها فلا تُحسب مرتين.", "Issued, not cancelled invoices and payment claims; both draw on the same contract value, so nothing is counted twice.")],
    ...(Number(f.credited) > 0 ? [[L("الإشعارات الدائنة", "Credit notes"), <>−{m(f.credited)}</>] as [string, ReactNode]] : []),
    [L("المدفوعات المؤكدة", "Confirmed payments"), m(f.paid), Number(f.refunded) > 0 ? L("بعد خصم المبالغ المستردة.", "After refunds.") : undefined],
    ...(Number(f.refunded) > 0 ? [[L("المبالغ المستردة", "Refunded"), m(f.refunded)] as [string, ReactNode]] : []),
    [L("مدفوعات بانتظار التأكيد", "Payments awaiting confirmation"), m(f.awaitingConfirmation), L("أبلغ عنها أحد الطرفين ولم يؤكدها الآخر بعد؛ لا تُحسب مدفوعة.", "Reported by one party and not yet confirmed by the other; not counted as paid.")],
    [L("المستحق حالياً (غير متأخر)", "Due now (not late)"), m(f.due)],
    [L("المتأخر", "Overdue"), <span className={late ? "font-semibold text-destructive" : undefined}>{m(f.overdue)}</span>],
    [L("الدفعات المستقبلية (لم تُطالَب بعد)", "Future payments (not claimed yet)"), m(f.upcoming)],
    [L("المبلغ المتبقي", "Remaining"), m(f.remaining), L("قيمة العقد الحالية ناقص الإشعارات الدائنة والمدفوع المؤكد.", "Current value less credit notes and confirmed payments.")],
    ...(Number(f.creditOwed) > 0 ? [[L("رصيد مدفوع زيادة للعميل", "Overpaid credit owed to the client"), m(f.creditOwed)] as [string, ReactNode]] : []),
  ];
  const offer = f.offer && [
    [L("قبل الخصم والرسوم", "Items subtotal"), f.offer.subtotal],
    [L("الخصم", "Discount"), f.offer.discountTotal],
    [L("رسوم النقل", "Transport fee"), f.offer.transportFee],
    [L("رسوم التركيب", "Installation fee"), f.offer.installationFee],
    [L("الضريبة", "Tax"), f.offer.taxTotal],
  ].filter(([, v]) => v != null && Number(v) !== 0) as Array<[string, string]>;
  return <section className="surface p-3 sm:p-4" data-testid="hub-finance">
    <div className="flex items-center justify-between gap-2">
      <h2 className="text-sm font-semibold">{L("الملخص المالي", "Financial summary")}</h2>
      {late && <Tag tone="urgent">{L("يوجد مبلغ متأخر", "Amount overdue")}</Tag>}
    </div>
    <div>
      <div>
        <p className="mt-2 text-xs text-muted-foreground">{L("قيمة العقد الحالية", "Current contract value")}</p>
        <p className="text-2xl font-bold leading-tight" data-testid="hub-finance-current">{m(f.current)}</p>{valueParts}
        <div className="mt-3 grid grid-cols-3 divide-x divide-border rounded-lg border border-border rtl:divide-x-reverse">
          <div className="p-2"><p className="text-[11px] text-muted-foreground">{L("مدفوع ومؤكد", "Paid & confirmed")}</p><p className="text-sm font-semibold">{m(f.paid)}</p>{Number(f.awaitingConfirmation) > 0 && <p className="text-[11px] text-amber-700 dark:text-amber-300">{L("بانتظار التأكيد", "Awaiting confirmation")} {m(f.awaitingConfirmation)}</p>}</div>
          <div className="p-2"><p className="text-[11px] text-muted-foreground">{L("مستحق الآن", "Owed now")}</p><p className={`text-sm font-semibold ${late ? "text-destructive" : ""}`}>{m(f.owed)}</p>{late && <p className="text-[11px] text-destructive">{L("منها متأخر", "of which overdue")} {m(f.overdue)}</p>}</div>
          <div className="p-2"><p className="text-[11px] text-muted-foreground">{L("المتبقي", "Remaining")}</p><p className="text-sm font-semibold">{m(f.remaining)}</p></div>
        </div>
        <div className="mt-3 space-y-2">
          <Bar label={L("نسبة التحصيل", "Collected")} value={f.collectionPct} tone="bg-emerald-500" />
          <Bar label={L("تقدّم التنفيذ", "Work progress")} value={progress} tone="bg-sky-500" />
        </div>
        <button type="button" className="mt-2 inline-flex items-center gap-1 text-sm font-medium text-primary" aria-expanded={open} onClick={() => setOpen((v) => !v)} data-testid="hub-finance-toggle">
          {open ? L("إخفاء التفاصيل المالية", "Hide financial details") : L("التفاصيل المالية", "Financial details")}<ChevronDown className={`size-4 transition-transform ${open ? "rotate-180" : ""}`} aria-hidden />
        </button>
      </div>
    {open && <div className="mt-3 grid gap-4" data-testid="hub-finance-details">
      <dl className="divide-y divide-border rounded-lg border border-border text-sm">
        {rows.map(([k, v, hint]) => <div key={k} className="flex items-start justify-between gap-3 px-3 py-2"><dt className="text-muted-foreground">{k}{hint && <span className="block text-xs">{hint}</span>}</dt><dd className="shrink-0 font-medium">{v}</dd></div>)}
      </dl>
      {offer && offer.length > 0 && <div className="space-y-2">
        <p className="text-xs text-muted-foreground">{L("تفصيل العرض المعتمد كما كتبه المزوّد", "The accepted offer's breakdown, as the provider wrote it")} · <Num>{f.offer!.quoteNo}</Num></p>
        <dl className="divide-y divide-border rounded-lg border border-border text-sm">
          {offer.map(([k, v]) => <div key={k} className="flex justify-between gap-3 px-3 py-2"><dt className="text-muted-foreground">{k}</dt><dd className="font-medium">{k === L("الخصم", "Discount") ? "−" : ""}{m(v)}</dd></div>)}
          <div className="flex justify-between gap-3 px-3 py-2 font-semibold"><dt>{L("إجمالي العرض", "Offer total")}</dt><dd>{m(f.offer!.grandTotal)}</dd></div>
        </dl>
      </div>}
    </div>}
    </div>
  </section>;
}
