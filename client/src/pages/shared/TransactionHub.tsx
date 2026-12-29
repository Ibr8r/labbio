/**
 * The transaction hub on the project page: what to do next, one button per part of the transaction with its real
 * count, and a short financial summary that opens into the full figures. Everything here reads existing data:
 * the next action comes from «بانتظارك» (pending.list) filtered to this project, the counts from project.get,
 * and the money from project.finance (computed on the server). Nothing is stored and no action is new: each
 * button opens the part of the page (or the page) where the existing action already lives.
 */
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Link } from "wouter";
import { Wallet, Activity, AlertTriangle, Building2, Clock, CreditCard, Download, FolderOpen, Handshake, Hammer, PenLine, UserRound, Zap, ArrowRight, ArrowUpRight, CheckCircle2, ChevronDown, FileSignature, FileText, Info, LayoutDashboard, ListChecks, FileDiff, PackageCheck, PackageSearch, CalendarClock, Receipt, ShieldCheck, Star, Scale, MessageSquare, Layers, Wrench, History, ClipboardCheck, RotateCcw, type LucideIcon } from "lucide-react";
import { trpc } from "@/lib/trpc";
import { useI18n } from "@/i18n";
import { Money, Num, Tag, type StatusKind } from "@/components/app/ui";
import { fmtDate, fmtDateTime } from "@/lib/format";
import { hubSection, type HubSection } from "./hubSections";
import { PENDING_KIND } from "./Pending";
import { keepCurrentInView } from "./TransactionStageBar";
import type { Outputs, ProjectData } from "./common";
import type { ProjectProgress } from "@shared/projectProgress";

type PendingItem = Outputs["pending"]["list"]["items"][number];

/** «بانتظارك» items of this project only (the same list and the same counter, filtered — no second task list). */
export function useProjectPending(projectId: string) {
  const q = trpc.pending.list.useQuery(undefined, { refetchInterval: 60_000 });
  return (q.data?.items ?? []).filter((i) => i.projectId === projectId);
}

/** The tab a «بانتظارك» path opens on this project page, or null when the item lives on another page. */
function tabOf(path: string, projectId: string): HubSection | null {
  if (!path.startsWith(`projects/${projectId}`)) return null;
  return hubSection(new URLSearchParams(path.split("?")[1] ?? "").get("tab")) ?? "overview";
}

/**
 * The top of the transaction: title and status, the reference numbers (on a phone they fold into a small
 * expandable line), and the page's few header actions as compact buttons.
 */
export function TransactionHeader({ back, title, badge, refs, parties, dates, actions }: {
  back: ReactNode; title: string; badge: ReactNode;
  refs: Array<{ label: string; value: string }>;
  /** the two sides of the transaction, as the page already names them */
  parties: Array<{ label: string; value: string; icon: LucideIcon }>;
  dates?: Array<{ label: string; value: string }>;
  actions?: ReactNode;
}) {
  const { L } = useI18n();
  const [open, setOpen] = useState(false);
  const items = [
    ...refs.map((r) => <span key={r.label} className="inline-flex items-center gap-1"><span>{r.label}:</span><Num className="font-medium text-foreground">{r.value}</Num></span>),
    ...parties.map((x) => { const I = x.icon; return <span key={x.label} className="inline-flex min-w-0 items-center gap-1"><I className="size-4 shrink-0" aria-hidden /><span>{x.label}:</span><span className="truncate font-medium text-foreground">{x.value}</span></span>; }),
  ];
  return <header className="space-y-1.5" data-testid="hub-header">
    {back}
    <div className="flex items-start gap-3">
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <h1 className="line-clamp-2 text-xl font-bold leading-snug sm:line-clamp-none sm:text-2xl"><span dir="auto">{title}</span></h1>
          {badge}
        </div>
        <p className="mt-1.5 hidden flex-wrap items-center gap-y-1 text-sm text-muted-foreground sm:flex [&>span+span]:ms-3 [&>span+span]:border-s [&>span+span]:border-border [&>span+span]:ps-3" data-testid="hub-numbers">{items}</p>
        <div className="mt-1 sm:hidden">
          <button type="button" className="inline-flex items-center gap-1 text-xs text-muted-foreground" aria-expanded={open} onClick={() => setOpen((v) => !v)} data-testid="hub-numbers-toggle">
            <Num>{refs[0]?.value}</Num><span aria-hidden>·</span>{open ? L("إخفاء التفاصيل", "Hide details") : L("الأطراف والمراجع", "Parties & references")}<ChevronDown className={`size-3.5 transition-transform ${open ? "rotate-180" : ""}`} aria-hidden />
          </button>
          {open && <div className="mt-1.5 flex flex-col gap-1 text-xs text-muted-foreground" data-testid="hub-numbers-mobile">{items}{dates?.map((x) => <span key={x.label}>{x.label}: <span className="text-foreground">{x.value}</span></span>)}</div>}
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
  projectId: string; base: string; items: PendingItem[]; onTab: (tab: HubSection) => void;
  /** what the transaction is doing when nothing waits for this person */
  status: { tone: "info" | "success" | "warn"; text: string };
  /** buttons for actions that are available but not a waiting task (start work, issue an invoice) */
  actions?: ReactNode;
  /** items this page can carry out itself (the existing mutation), with the button's label */
  inPage?: Partial<Record<PendingItem["kind"], { label: string; run: () => void; busy?: boolean }>>;
}) {
  const { L } = useI18n();
  const waiting = items.length > 0;
  // the box keeps the page's teal; it turns amber only when something waits for this person or needs care
  const box = waiting || status.tone === "warn" ? "bg-amber-50 dark:bg-amber-400/10" : status.tone === "success" ? "bg-emerald-50/80 dark:bg-emerald-400/10" : "bg-primary/5 dark:bg-primary/10";
  const iconTone = waiting || status.tone === "warn" ? "text-amber-600 dark:text-amber-300" : status.tone === "success" ? "text-emerald-600 dark:text-emerald-300" : "text-primary";
  const Icon = status.tone === "success" && !waiting ? CheckCircle2 : status.tone === "warn" && !waiting ? AlertTriangle : Zap;
  // the available actions as the page's main buttons (filled teal, as in the rest of LabiBid)
  const acts = actions && <div className="flex shrink-0 flex-wrap gap-2 [&_button]:h-10 [&_button]:rounded-lg [&_button]:px-4 [&_button]:font-semibold">{actions}</div>;
  return <section className="surface overflow-hidden" data-testid="hub-next-action" aria-labelledby="hub-next-title">
    <div className={`p-4 sm:p-5 ${box}`}>
    <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
      <div className="min-w-0 flex-1">
        <h2 id="hub-next-title" className="flex items-center gap-2 text-base font-bold"><Icon className={`size-5 ${iconTone}`} aria-hidden />{waiting || actions ? L("الإجراء التالي", "Next action") : L("حالة المعاملة", "Transaction status")}{waiting && <span className="rounded-full bg-amber-500 px-2 py-0.5 text-xs font-bold text-white"><Num>{items.length}</Num></span>}</h2>
        {!waiting && <p className="mt-1 text-sm text-muted-foreground" data-testid="execution-note">{status.text}</p>}
      </div>
      {acts}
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
          <span className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-primary px-3 py-1.5 text-sm font-semibold text-primary-foreground">{own?.label ?? k.action(L, i)}<ArrowRight className="size-4 rtl:rotate-180" aria-hidden /></span>
        </>;
        const cls = "flex w-full items-center gap-3 rounded-lg bg-background p-2.5 text-start transition-colors hover:bg-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60";
        return <li key={i.key} data-testid={`hub-action-${i.kind}`}>
          {own ? <button type="button" className={cls} disabled={own.busy} onClick={own.run}>{body}</button>
            : tab ? <button type="button" className={cls} onClick={() => onTab(tab)}>{body}</button> : <Link href={i.href ?? `${base}/${i.path}`} className={cls}>{body}</Link>}
        </li>;
      })}
    </ul>}
    </div>
  </section>;
}

export type SmartCard = {
  /** the section this entry opens; one entry, one section */
  key: HubSection; group: "deal" | "work" | "money" | "record";
  icon: LucideIcon; label: string;
  /** the real count or state beside the name; left out when there is nothing to count */
  value?: ReactNode;
  attention?: boolean;
};

/**
 * The transaction's parts in five big tiles, and under the chosen one its own sections: one press opens a section
 * whole, below, and exactly one tile and one section are ever selected. The row of sections stays on top on scroll.
 */
export function HubNav({ cards, active, onOpen }: { cards: SmartCard[]; active: HubSection; onOpen: (section: HubSection) => void }) {
  const { L } = useI18n();
  const row = useRef<HTMLDivElement>(null);
  useEffect(() => keepCurrentInView(row.current), [active]);
  const tiles: Array<{ key: string; icon: LucideIcon; label: string; tone: string; list: SmartCard[] }> = [
    { key: "home", icon: LayoutDashboard, label: L("نظرة عامة", "Overview"), tone: "bg-primary/10 text-primary dark:bg-primary/25 dark:text-teal-200", list: cards.filter((c) => c.key === "overview") },
    { key: "deal", icon: Handshake, label: L("الاتفاق", "Agreement"), tone: "bg-indigo-100 text-indigo-700 dark:bg-indigo-400/15 dark:text-indigo-300", list: cards.filter((c) => c.group === "deal" && c.key !== "overview") },
    { key: "work", icon: Hammer, label: L("التنفيذ", "Work"), tone: "bg-amber-100 text-amber-800 dark:bg-amber-400/15 dark:text-amber-300", list: cards.filter((c) => c.group === "work") },
    { key: "money", icon: Wallet, label: L("المالية", "Money"), tone: "bg-emerald-100 text-emerald-700 dark:bg-emerald-400/15 dark:text-emerald-300", list: cards.filter((c) => c.group === "money") },
    { key: "record", icon: FolderOpen, label: L("الملفات والتواصل", "Files & contact"), tone: "bg-sky-100 text-sky-700 dark:bg-sky-400/15 dark:text-sky-300", list: cards.filter((c) => c.group === "record") },
  ];
  const current = tiles.find((x) => x.list.some((c) => c.key === active)) ?? tiles[0];
  return <nav aria-label={L("أقسام المشروع", "Project sections")} data-testid="hub-smart-buttons" className="contents">
    <div className="grid grid-cols-5 gap-1.5 sm:gap-3">
      {tiles.map((x) => {
        const I = x.icon;
        const on = x.key === current.key;
        const waits = x.list.filter((c) => c.attention);
        return <button key={x.key} type="button" aria-pressed={on} data-testid={`hub-group-${x.key}`} data-sections={x.list.map((c) => c.key).join(" ")}
          // the part that waits for this person opens first
          onClick={() => { if (!on) onOpen((waits[0] ?? x.list[0]).key); }}
          className={`relative flex flex-col items-center gap-2 rounded-2xl border-2 bg-card px-1 py-3 text-center transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:flex-row sm:gap-3 sm:p-4 sm:text-start ${on ? "border-primary" : "border-transparent shadow-xs hover:border-primary/30"}`}>
          <span className={`grid size-11 shrink-0 place-items-center rounded-xl sm:size-12 ${x.tone}`}><I className="size-6" aria-hidden /></span>
          <span className="min-w-0"><span className="block text-xs font-bold leading-tight sm:text-base">{x.label}</span>
            <span className="mt-0.5 hidden truncate text-xs text-muted-foreground lg:block">{waits.length ? L("يحتاج انتباهك", "Needs your attention") : x.key === "home" ? L("الملخص", "Summary") : <><Num>{x.list.length}</Num> {L("أقسام", "sections")}</>}</span></span>
          {waits.length > 0 && <span className="absolute end-2 top-2 size-2.5 rounded-full bg-amber-500" role="img" aria-label={L("يحتاج انتباهك", "Needs your attention")} />}
        </button>;
      })}
    </div>
    {current.list.length > 1 && <div ref={row} className="no-scrollbar sticky top-14 z-20 -mx-1 flex gap-2 overflow-x-auto bg-background/95 px-1 py-2 backdrop-blur">
      {current.list.map((c) => {
        const I = c.icon;
        const on = c.key === active;
        return <button key={c.key} type="button" onClick={() => onOpen(c.key)} aria-current={on ? "page" : undefined} data-testid={`hub-card-${c.key}`}
          className={`flex shrink-0 items-center gap-2 whitespace-nowrap rounded-full border px-4 py-2 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${on ? "border-primary bg-primary text-primary-foreground" : "border-border bg-card hover:border-primary/50"}`}>
          <I className="size-4 shrink-0" aria-hidden /><span>{c.label}</span>
          {c.value != null && <span className={`max-w-28 truncate text-xs ${on ? "text-primary-foreground/85" : "text-muted-foreground"}`}>{c.value}</span>}
          {c.attention && <span className="size-2 shrink-0 rounded-full bg-amber-500" role="img" aria-label={L("يحتاج انتباهك", "Needs your attention")} />}
        </button>;
      })}
    </div>}
  </nav>;
}

/** The transaction's face: its name and parties over the money, like a bank card (always light text on navy). */
export function HubHero({ children }: { children: ReactNode }) {
  return <section className="dark rounded-3xl bg-linear-to-br from-[#0f1f3a] via-[#14394a] to-[#1f6b65] p-4 text-foreground shadow-md sm:p-7" data-testid="hub-hero"><div className="text-foreground [--border:rgb(255_255_255/0.22)] [--foreground:#fff] [--muted-foreground:rgb(255_255_255/0.76)]">{children}</div></section>;
}

/** The money at a glance, whatever section is open (the same project.finance figures as the full summary). */
export function FinanceStrip({ projectId, onOpen }: { projectId: string; onOpen: () => void }) {
  const { L } = useI18n();
  const q = trpc.project.finance.useQuery({ id: projectId });
  const f = q.data;
  if (q.isLoading) return <div className="mt-6 h-20 animate-pulse rounded-xl bg-white/10" aria-busy="true" />;
  if (!f) return null;
  const late = !f.restricted && Number(f.overdue) > 0;
  const owes = !f.restricted && Number(f.owed) > 0;
  const m = (v: string) => <Money value={v} currency={f.currency} />;
  const cells: Array<[string, string]> = f.restricted ? [] : [
    [owes ? L("قيمة العقد الحالية", "Current contract value") : L("مستحق الآن", "Owed now"), owes ? f.current : f.owed],
    [L("مدفوع ومؤكد", "Paid & confirmed"), f.paid],
    [L("المتبقي", "Remaining"), f.remaining],
  ];
  return <button type="button" onClick={onOpen} data-testid="hub-finance-strip"
    className="mt-6 flex w-full flex-col gap-4 rounded-xl text-start focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white sm:flex-row sm:items-end sm:justify-between">
    <span className="block"><span className={`block text-sm ${late ? "font-semibold text-amber-300" : "text-white/75"}`}>{!owes ? L("قيمة العقد الحالية", "Current contract value") : late ? L("مستحق الآن، ومنه متأخر", "Owed now, part overdue") : L("مستحق الآن", "Owed now")}</span>
      <span className="mt-1 block text-3xl font-bold leading-tight text-white sm:text-4xl">{m(owes ? f.owed : f.current)}</span></span>
    {cells.length > 0 && <span className="grid grid-cols-3 gap-3 sm:flex sm:gap-9">{cells.map(([k, v]) => <span key={k} className="block"><span className="block text-xs text-white/70">{k}</span><span className="mt-1 block text-sm font-semibold text-white sm:text-lg">{m(v)}</span></span>)}</span>}
  </button>;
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
export function smartCards({ d, items, can, L, statusText, extras, show, hub }: {
  d: ProjectData; items: PendingItem[]; L: (ar: string, en: string) => string;
  /** W9: the one status dictionary (useStatusText) */
  statusText: (kind: StatusKind, status: string) => string;
  /** an action is available on this part, so its card stays even when it holds nothing yet */
  can: { change: boolean; delivery: boolean; invoice: boolean; review: boolean; warrantyTab: boolean; paymentsTab: boolean };
  extras: ReturnType<typeof useHubExtras>;
  /** sections this account has: maintenance for buyers/companies/providers, materials for the provider */
  show: { maintenance: boolean; materials: boolean };
  /** the documents center's count and the counts project.get does not carry (hub.documents; loads with the page) */
  hub?: { documents: number; returns: number; approvals: number | null; pendingApprovals: number; supplierOrder: boolean };
}): SmartCard[] {
  const waits = (...kinds: string[]) => items.some((i) => kinds.includes(i.kind));
  const accepted = d.milestones.filter((m) => m.status === "accepted").length;
  const stages = d.paymentStages ?? [];
  // W9: names come from the one status dictionary (st.contract.*, st.plan.*)
  const contractLabel = (st: string) => statusText("contract", st);
  const isPo = d.contract.type === "purchase_order" || d.contract.type === "lpo";
  const mt = extras.maintenance;
  const planLabel = (st: string) => statusText("plan", st);
  const openDisputes = d.disputes.some((x) => ["open", "under_review", "awaiting_response", "escalated"].includes(x.status));
  const billingDocs = d.invoices.filter((x) => x.type !== "credit_note");
  const cards: Array<SmartCard | false> = [
    { key: "overview", group: "deal", icon: LayoutDashboard, label: L("نظرة عامة", "Overview") },
    { key: "request", group: "deal", icon: FileText, label: L("الطلب الأصلي", "Original request") },
    { key: "offer", group: "deal", icon: Handshake, label: L("العرض المعتمد", "Accepted offer") },
    { key: "contract", group: "deal", icon: PenLine, label: isPo ? L("أمر الشراء", "Purchase order") : L("العقد", "Contract"), value: contractLabel(d.contract.status), attention: waits("sign_contract") },
    d.siblings.length > 1 && { key: "parts", group: "deal", icon: Layers, label: L("أجزاء الطلب", "Parts of the request"), value: <Num>{d.siblings.findIndex((x) => x.current) + 1}/{d.siblings.length}</Num> },
    { key: "milestones", group: "work", icon: ListChecks, label: L("مراحل التنفيذ", "Milestones"), value: <Num>{d.milestones.length ? `${accepted}/${d.milestones.length}` : 0}</Num>, attention: waits("accept_milestone", "redo_milestone") },
    { key: "deliveries", group: "work", icon: PackageCheck, label: L("التسليمات", "Deliveries"), value: d.progressSplit?.deliveryState === "rejected" ? L("مرفوض", "Rejected") : <Num>{d.deliveryReceipts.length}</Num>, attention: waits("accept_delivery", "submit_delivery") || d.progressSplit?.deliveryState === "rejected" },
    { key: "changes", group: "work", icon: FileDiff, label: L("أوامر التغيير", "Change orders"), value: <Num>{d.changeOrders.length}</Num>, attention: waits("approve_change") },
    show.materials && { key: "materials", group: "work", icon: PackageSearch, label: L("المواد والتوريد", "Materials & sourcing"), value: extras.materials ? <Num>{extras.materials.requests.length}</Num> : undefined },
    // goods returns: the buyer can ask for one on a merchant's order (it stays at zero), the merchant decides on it here
    Boolean(hub?.supplierOrder) && { key: "returns", group: "work", icon: RotateCcw, label: L("المرتجعات", "Returns"), value: <Num>{hub!.returns}</Num> },
    can.warrantyTab && { key: "warranty", group: "work", icon: ShieldCheck, label: L("الضمان", "Warranty"), value: d.warrantyClaims.length ? <Num>{d.warrantyClaims.length}</Num> : d.warranty.active ? L("ساري", "Active") : d.warranty.months ? L("انتهى", "Ended") : L("لا ضمان", "None"), attention: waits("warranty_claim", "confirm_warranty_fix") },
    show.maintenance && { key: "maintenance", group: "work", icon: Wrench, label: L("عقد الصيانة", "Maintenance"), value: mt?.plan ? planLabel(mt.plan.status) : undefined },
    // a company role without invoice.view sees no count
    { key: "invoices", group: "money", icon: Receipt, label: L("الفواتير والمطالبات", "Invoices & claims"), value: d.invoicesRestricted ? undefined : <Num>{billingDocs.length}</Num>, attention: !d.invoicesRestricted && waits("pay_invoice", "confirm_payment") },
    { key: "stages", group: "money", icon: CalendarClock, label: L("خطة الدفعات", "Payment plan"), value: can.paymentsTab && stages.length ? <Num>{stages.filter((x) => x.state === "paid").length}/{stages.length}</Num> : L("لا توجد", "None"), attention: can.paymentsTab && (waits("claim_stage") || stages.some((x) => x.state === "due")) },
    { key: "documents", group: "record", icon: FolderOpen, label: L("المستندات", "Documents"), value: hub ? <Num>{hub.documents}</Num> : undefined },
    { key: "messages", group: "record", icon: MessageSquare, label: L("المحادثات", "Conversations"), value: <Num>{d.conversationIds.length}</Num> },
    { key: "disputes", group: "record", icon: Scale, label: L("النزاعات", "Disputes"), value: <Num>{d.disputes.length}</Num>, attention: openDisputes },
    (d.reviews.length > 0 || can.review || d.status === "completed") && { key: "reviews", group: "record", icon: Star, label: L("التقييمات", "Reviews"), value: <Num>{d.reviews.length}</Num>, attention: waits("leave_review") },
    // a company's own approvals of this transaction (its members only; the provider never gets this entry)
    hub != null && hub.approvals != null && (hub.approvals > 0 || hub.pendingApprovals > 0) && { key: "approvals", group: "record", icon: ClipboardCheck, label: L("الموافقات الداخلية", "Internal approvals"), value: <Num>{hub.approvals}</Num>, attention: hub.pendingApprovals > 0 },
    { key: "timeline", group: "record", icon: History, label: L("الخط الزمني", "Timeline") },
  ];
  return cards.filter((c): c is SmartCard => Boolean(c));
}

/** when a change order became approved: the later of the two approvals */
const approvedAt = (c: { buyerApprovedAt: Date | string | null; providerApprovedAt: Date | string | null }) => {
  const t = [c.buyerApprovedAt, c.providerApprovedAt].filter(Boolean).map((x) => new Date(x!).getTime());
  return t.length ? new Date(Math.max(...t)) : null;
};

type Doc = { key: string; icon: LucideIcon; title: string; no: string; date?: Date | string | null; href?: string; pdf?: string };

/** The documents this page already holds, each opened where it already lives (no copies, no new storage). */
export function projectDocuments(d: ProjectData, base: string, L: (ar: string, en: string) => string): Doc[] {
  const invType: Record<string, string> = { invoice: L("فاتورة", "Invoice"), payment_claim: L("مطالبة دفعة", "Payment claim"), receipt: L("إيصال", "Receipt"), credit_note: L("إشعار دائن", "Credit note") };
  const recType: Record<string, string> = { service_receipt: L("محضر استلام خدمة", "Service receipt"), delivery_note: L("مذكرة تسليم", "Delivery note"), partial_delivery: L("تسليم جزئي", "Partial delivery") };
  const docs: Doc[] = [
    { key: "request", icon: FileText, title: L("الطلب الأصلي", "Original request"), no: d.request.requestNo, href: `${base}/requests/${d.request.id}` },
    { key: "contract", icon: FileSignature, title: d.contract.type === "purchase_order" || d.contract.type === "lpo" ? L("أمر الشراء", "Purchase order") : L("العقد والعرض المعتمد", "Contract & accepted offer"), no: d.contract.contractNo, date: d.contract.providerSignedAt ?? d.contract.buyerSignedAt, href: `${base}/contracts/${d.contract.id}`, pdf: `/api/pdf/contract/${d.contract.id}` },
    ...d.changeOrders.filter((c) => c.status === "approved").map((c) => ({ key: `co-${c.id}`, icon: FileDiff, title: L("ملحق عقد: أمر تغيير معتمد", "Contract annex: approved change order"), no: `#${c.changeNo}`, date: approvedAt(c), href: `${base}/contracts/${d.contract.id}` })),
    ...d.invoices.map((x) => ({ key: `inv-${x.id}`, icon: Receipt, title: invType[x.type] ?? x.type, no: x.invoiceNo, date: x.issuedAt ?? x.createdAt, href: `${base}/invoices/${x.id}`, pdf: `/api/pdf/invoice/${x.id}` })),
    ...d.deliveryReceipts.map((x) => ({ key: `rec-${x.id}`, icon: PackageCheck, title: recType[x.type] ?? x.type, no: x.receiptNo, date: x.createdAt, pdf: `/api/pdf/receipt/${x.id}` })),
  ];
  return docs;
}

/** The documents section the «Documents» card opens. */
export function DocumentsList({ d, base }: { d: ProjectData; base: string }) {
  const { L, locale } = useI18n();
  const docs = projectDocuments(d, base, L);
  return <section className="surface p-3 sm:p-4" data-testid="hub-documents">
    <h2 className="mb-2 flex items-center gap-2 text-base font-bold"><FolderOpen className="size-5 text-primary" aria-hidden />{L("مستندات المعاملة", "Transaction documents")}</h2>
    <ul className="divide-y divide-border">
      {docs.map((x) => { const I = x.icon; return <li key={x.key} className="flex items-center gap-3 py-2.5">
        <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-primary/10 text-primary"><I className="size-[18px]" aria-hidden /></span>
        <span className="min-w-0 flex-1"><span className="block text-sm font-medium">{x.title}</span><span className="flex flex-wrap gap-x-3 text-xs text-muted-foreground">{x.no && <Num>{x.no}</Num>}{x.date && <span>{fmtDate(x.date, locale)}</span>}</span></span>
        {x.href && <Link href={x.href} className="rounded-lg px-2.5 py-1.5 text-sm font-medium text-primary hover:bg-primary/10">{L("فتح", "Open")}</Link>}
        {x.pdf && <a href={x.pdf} target="_blank" rel="noopener" className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-sm font-medium text-primary hover:bg-primary/10" aria-label={`PDF ${x.no}`}><Download className="size-4" aria-hidden />PDF</a>}
      </li>; })}
    </ul>
  </section>;
}

type Act = { key: string; icon: LucideIcon; text: string; at: Date };

/** Recent activity, from the dates the project already carries (nothing here is guessed or stored again). */
export function RecentActivity({ d, onTimeline }: { d: ProjectData; onTimeline?: () => void }) {
  const { L, locale } = useI18n();
  const [all, setAll] = useState(false);
  const ev: Array<Act | null> = [];
  const add = (key: string, icon: LucideIcon, text: string, at: Date | string | null | undefined) => { if (at) ev.push({ key, icon, text, at: new Date(at) }); };
  add("award", Handshake, L("تم اعتماد العرض وترسية المعاملة", "Offer accepted and awarded"), d.createdAt);
  add("sb", PenLine, L("وقّع العميل العقد", "Client signed the contract"), d.contract.buyerSignedAt);
  add("sp", PenLine, L("وقّع المزوّد العقد", "Provider signed the contract"), d.contract.providerSignedAt);
  for (const m of d.milestones) { add(`mc-${m.id}`, Hammer, `${L("أُنجزت مرحلة", "Milestone completed")}: ${m.title}`, m.completedAt); add(`ma-${m.id}`, CheckCircle2, `${L("قُبلت مرحلة", "Milestone accepted")}: ${m.title}`, m.acceptedAt); }
  for (const c of d.changeOrders) { add(`co-${c.id}`, FileDiff, `${L("طُلب أمر تغيير", "Change order requested")} #${c.changeNo}`, c.createdAt); if (c.status === "approved") add(`coa-${c.id}`, CheckCircle2, `${L("اعتُمد أمر التغيير", "Change order approved")} #${c.changeNo}`, approvedAt(c)); }
  for (const r of d.deliveryReceipts) { add(`dr-${r.id}`, PackageCheck, L("قُدّم مستند تسليم", "Delivery document submitted"), r.createdAt); add(`dra-${r.id}`, CheckCircle2, L("قُبل مستند التسليم", "Delivery document accepted"), r.acceptedAt); }
  for (const x of d.invoices) add(`inv-${x.id}`, Receipt, `${x.type === "payment_claim" ? L("صدرت مطالبة دفع", "Payment claim issued") : x.type === "credit_note" ? L("صدر إشعار دائن", "Credit note issued") : L("صدرت فاتورة", "Invoice issued")} ${x.invoiceNo}`, x.issuedAt ?? x.createdAt);
  for (const x of d.reviews) add(`rv-${x.id}`, Star, L("أُضيف تقييم", "Review added"), x.createdAt);
  for (const x of d.disputes) add(`ds-${x.id}`, Scale, `${L("فُتح نزاع", "Dispute opened")} ${x.disputeNo}`, x.createdAt);
  const list = (ev.filter(Boolean) as Act[]).sort((a, b) => b.at.getTime() - a.at.getTime());
  const shown = all ? list : list.slice(0, 4);
  return <section className="surface p-3 sm:p-4" data-testid="hub-activity">
    <h2 className="flex items-center gap-2 text-base font-bold"><Clock className="size-5 text-primary" aria-hidden />{L("آخر النشاطات", "Recent activity")}</h2>
    <ul className="mt-2 divide-y divide-border">
      {shown.map((x) => { const I = x.icon; return <li key={x.key} className="flex items-center gap-3 py-2.5">
        <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-primary/10 text-primary"><I className="size-[18px]" aria-hidden /></span>
        <span className="min-w-0 flex-1"><span className="block text-sm font-semibold leading-snug">{x.text}</span><span className="text-xs text-muted-foreground">{fmtDateTime(x.at, locale)}</span></span>
      </li>; })}
    </ul>
    {onTimeline && <button type="button" className="mt-1 me-4 inline-flex items-center gap-1 text-sm font-medium text-primary" onClick={onTimeline} data-testid="hub-activity-timeline"><History className="size-4" aria-hidden />{L("الخط الزمني الكامل", "Full timeline")}</button>}
    {list.length > 4 && <button type="button" className="mt-1 inline-flex items-center gap-1 text-sm font-medium text-primary" aria-expanded={all} onClick={() => setAll((v) => !v)} data-testid="hub-activity-more">{all ? L("عرض أقل", "Show less") : <>{L("عرض الكل", "Show all")} (<Num>{list.length}</Num>)</>}<ChevronDown className={`size-4 transition-transform ${all ? "rotate-180" : ""}`} aria-hidden /></button>}
  </section>;
}

/** Short summary first (value, paid, owed now, left, the two progress bars); the full figures open below it. */
/** E2E-M2: the delivery state in words; a rejected delivery says it waits for the provider's correction. */
export function deliveryStateText(L: (ar: string, en: string) => string, p: ProjectProgress) {
  return p.deliveryState === "rejected" ? L("مرفوض — بانتظار التصحيح", "Rejected — awaiting correction")
    : p.deliveryState === "submitted" ? L("سُلِّم — بانتظار قبول العميل", "Handed over — awaiting the client's acceptance")
    : p.deliveryState === "accepted" ? L("مقبول", "Accepted")
    : p.deliveryState === "partial" ? L("تسليم جزئي", "Partial delivery")
    : L("لم يُسلَّم بعد", "Not handed over yet");
}

/** E2E-M2: execution, delivery, acceptance and settlement as four bars, never one mixed number. */
function ProgressBars({ progress, settlement }: { progress: ProjectProgress; settlement?: number | null }) {
  const { L } = useI18n();
  const Row = ({ label, value, tone, note, warn, testId }: { label: string; value: number; tone: string; note?: string; warn?: boolean; testId: string }) => <div data-testid={testId}>
    <div className="flex justify-between gap-2 text-xs text-muted-foreground"><span>{label}{note && <span className={`ms-1 ${warn ? "font-semibold text-destructive" : ""}`}>· {note}</span>}</span><Num>{value}%</Num></div>
    <div className="mt-1 h-2 overflow-hidden rounded-full bg-muted" role="progressbar" aria-label={label} aria-valuenow={value} aria-valuemin={0} aria-valuemax={100}><div className={`h-full rounded-full ${tone}`} style={{ width: `${value}%` }} /></div>
  </div>;
  const rejected = progress.deliveryState === "rejected";
  return <div className="space-y-2" data-testid="hub-progress">
    <Row testId="progress-execution" label={L("التنفيذ", "Execution")} value={progress.execution} tone="bg-sky-500" />
    <Row testId="progress-delivery" label={L("التسليم", "Delivery")} value={progress.delivery} tone={rejected ? "bg-destructive" : "bg-indigo-500"} note={deliveryStateText(L, progress)} warn={rejected} />
    <Row testId="progress-acceptance" label={L("الاستلام والقبول", "Receipt and acceptance")} value={progress.acceptance} tone="bg-teal-600" />
    {settlement != null && <Row testId="progress-settlement" label={L("التسوية المالية", "Financial settlement")} value={settlement} tone="bg-emerald-500" />}
  </div>;
}

export function TransactionFinance({ projectId, progress }: { projectId: string; progress: ProjectProgress }) {
  const { L } = useI18n();
  const [open, setOpen] = useState(true);
  const q = trpc.project.finance.useQuery({ id: projectId });
  const f = q.data;
  if (q.isLoading) return <section className="surface h-40 animate-pulse p-4" aria-busy="true" />;
  if (!f) return null;
  const cur = f.currency;
  const m = (v: string) => <Money value={v} currency={cur} />;
  const valueParts = <p className="mt-0.5 text-xs text-muted-foreground">{L("الأصلية", "Original")} {m(f.original)}{Number(f.approvedChanges) !== 0 && <> · {L("التغييرات المعتمدة", "Approved changes")} {Number(f.approvedChanges) > 0 ? "+" : ""}{m(f.approvedChanges)}</>}</p>;
  if (f.restricted) return <section className="surface p-3 sm:p-4" data-testid="hub-finance">
    <h2 className="flex items-center gap-2 text-base font-bold"><Wallet className="size-5 text-primary" aria-hidden />{L("الملخص المالي", "Financial summary")}</h2>
    <p className="mt-2 text-xs text-muted-foreground">{L("قيمة العقد الحالية", "Current contract value")}</p>
    <p className="text-xl font-bold">{m(f.current)}</p>{valueParts}
    <p className="mt-3 text-xs text-muted-foreground" data-testid="hub-finance-restricted">{L("تفاصيل المطالبات والمدفوعات غير متاحة لدورك في الشركة.", "Claims and payments are not available for your role in the company.")}</p>
    <div className="mt-3"><ProgressBars progress={progress} /></div>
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
    [L("المستحق تعاقدياً حتى الآن", "Earned under the contract so far"), m(f.earned), f.earnedBasis === "schedule" ? L("الدفعات المتفق عليها التي حان موعدها.", "Agreed payment stages whose moment has come.") : f.earnedBasis === "maintenance" ? L("فترات الصيانة التي بدأت.", "Maintenance periods that have started.") : f.earnedBasis === "acceptance" ? L("قيمة العقد الحالية بعد قبول التسليم.", "The current contract value after the delivery was accepted.") : L("حصة المراحل المقبولة من قيمة العقد؛ التسليم المرفوض لا يُحتسب.", "The accepted milestones' share of the contract value; a rejected delivery does not count.")],
    [L("قابل للفوترة الآن", "Billable now"), <span data-testid="hub-finance-billable">{m(f.billableNow)}</span>, L("يرفض الخادم أي فاتورة تتجاوز هذا المبلغ.", "The server refuses any invoice above this amount.")],
    ...(Number(f.billedAhead) > 0 ? [[L("فوتر قبل استحقاقه", "Billed ahead of what is earned"), m(f.billedAhead), L("فواتير سابقة تبقى كما صدرت ولا تُعدَّل تلقائياً.", "Earlier invoices stay as issued and are not changed automatically.")] as [string, ReactNode, string]] : []),
    ...(f.disputeOpen ? [[L("مستحق غير متنازع عليه", "Owed, not disputed"), m(f.undisputedOwed)] as [string, ReactNode], [L("مبلغ متنازع عليه", "Disputed amount"), <span data-testid="hub-finance-disputed" className="font-semibold text-amber-700 dark:text-amber-300">{m(f.disputedOwed)}</span>, L("يبقى معلقاً حتى تسوية النزاع؛ الفواتير الصادرة لا تُلغى.", "Held until the dispute is settled; issued invoices are not cancelled.")] as [string, ReactNode, string]] : []),
    [L("المبلغ المتبقي", "Remaining"), m(f.remaining), L("قيمة العقد الحالية ناقص الإشعارات الدائنة والمدفوع المؤكد.", "Current value less credit notes and confirmed payments.")],
    ...(Number(f.creditOwed) > 0 ? [[L("رصيد مدفوع زيادة للعميل", "Overpaid credit owed to the client"), m(f.creditOwed)] as [string, ReactNode]] : []),
  ];
  // V9: rows that add up — items after their discounts + fees before VAT + VAT = offer total (shared/money offerBreakdown)
  const ob = f.offer?.breakdown;
  const offer = ob && ([
    [L("البنود بعد الخصم (قبل الضريبة)", "Items after discount (before VAT)"), ob.itemsNet],
    ...(ob.transportNet != null || ob.installationNet != null
      ? [[L("رسوم النقل (قبل الضريبة)", "Transport fee (before VAT)"), ob.transportNet], [L("رسوم التركيب (قبل الضريبة)", "Installation fee (before VAT)"), ob.installationNet]]
      : [[L("رسوم النقل والتركيب (قبل الضريبة)", "Transport and installation (before VAT)"), ob.feesNet]]),
    [L("الضريبة", "VAT"), ob.tax],
  ] as Array<[string, string | null]>).filter(([, v]) => v != null && Number(v) !== 0) as Array<[string, string]>;
  return <section className="surface p-3 sm:p-4" data-testid="hub-finance">
    <div className="flex items-center justify-between gap-2">
      <h2 className="flex items-center gap-2 text-base font-bold"><Wallet className="size-5 text-primary" aria-hidden />{L("الملخص المالي", "Financial summary")}</h2>
      {late && <Tag tone="urgent">{L("يوجد مبلغ متأخر", "Amount overdue")}</Tag>}
    </div>
    <div>
      <div>
        {/* the current value, paid, owed and remaining stand in the strip above every section */}
        {valueParts}
        {(late || Number(f.awaitingConfirmation) > 0) && <p className="mt-1 flex flex-wrap gap-x-4 text-xs">
          {late && <span className="text-destructive">{L("المتأخر", "Overdue")} {m(f.overdue)}</span>}
          {Number(f.awaitingConfirmation) > 0 && <span className="text-amber-700 dark:text-amber-300">{L("مدفوعات بانتظار التأكيد", "Payments awaiting confirmation")} {m(f.awaitingConfirmation)}</span>}
        </p>}
        <div className="mt-3"><ProgressBars progress={progress} settlement={f.collectionPct} /></div>
        <button type="button" className="mt-2 inline-flex items-center gap-1 text-sm font-medium text-primary" aria-expanded={open} onClick={() => setOpen((v) => !v)} data-testid="hub-finance-toggle">
          {open ? L("إخفاء التفاصيل المالية", "Hide financial details") : L("التفاصيل المالية", "Financial details")}<ChevronDown className={`size-4 transition-transform ${open ? "rotate-180" : ""}`} aria-hidden />
        </button>
      </div>
    {open && <div className="mt-3 grid gap-4" data-testid="hub-finance-details">
      <dl className="divide-y divide-border rounded-lg border border-border text-sm">
        {rows.map(([k, v, hint]) => <div key={k} className="flex items-start justify-between gap-3 px-3 py-2"><dt className="text-muted-foreground">{k}{hint && <span className="block text-xs">{hint}</span>}</dt><dd className="shrink-0 font-medium">{v}</dd></div>)}
      </dl>
      {f.contractMoney?.taxBasis === "undetermined" && <p className="text-xs text-muted-foreground" data-testid="hub-finance-vat-undetermined">{L("قيمة هذا العقد هي العطاء الفائز قبل ضريبة القيمة المضافة. لم يحدد المزاد نسبة ضريبة، ولا تُضاف تلقائياً.", "This contract's value is the winning bid before VAT. The auction set no VAT rate, and none is added automatically.")}</p>}
      {offer && offer.length > 0 && <div className="space-y-2">
        <p className="text-xs text-muted-foreground">{L("تفصيل العرض المعتمد كما كتبه المزوّد", "The accepted offer's breakdown, as the provider wrote it")} · <Num>{f.offer!.quoteNo}</Num></p>
        <dl className="divide-y divide-border rounded-lg border border-border text-sm">
          {offer.map(([k, v]) => <div key={k} className="flex justify-between gap-3 px-3 py-2"><dt className="text-muted-foreground">{k}</dt><dd className="font-medium">{m(v)}</dd></div>)}
          <div className="flex justify-between gap-3 px-3 py-2 font-semibold"><dt>{L("إجمالي العرض", "Offer total")}</dt><dd>{m(ob!.total)}</dd></div>
          {Number(ob!.discount) > 0 && <p className="px-3 py-2 text-xs text-muted-foreground">{L("يشمل خصم البنود", "Includes item discounts of")} {m(ob!.discount)}</p>}
          {!ob!.matchesStored && <p className="px-3 py-2 text-xs text-muted-foreground">{L("حُفظ هذا العرض قبل تصحيح احتساب ضريبة الرسوم؛ قيمة العقد الموقعة لا تتغير.", "This offer was saved before the fee VAT correction; the signed contract value does not change.")}</p>}
        </dl>
      </div>}
    </div>}
    </div>
  </section>;
}


/** The parties as the contract names them: a company client by its company name (the person who bought is its representative). */
export function partyNames(d: ProjectData, locale: string) {
  const org = d.buyerOrg;
  const orgName = org ? (locale === "ar" ? org.nameAr || org.name : org.nameEn || org.name) : null;
  return { client: orgName ?? d.buyerUser?.name ?? null, representative: org ? d.buyerUser?.name ?? null : null, provider: d.provider?.displayName ?? null };
}

/**
 * A section that is short on a phone: its title, a one-line summary and a button to open it. From the small-tablet
 * width up it is always open, as before. Nothing inside is removed; it is only folded.
 */
export function MobileCollapse({ title, summary, actions, children, testId, defaultOpen = false }: { title: ReactNode; summary?: ReactNode; actions?: ReactNode; children: ReactNode; testId?: string; defaultOpen?: boolean }) {
  const { L } = useI18n();
  const [open, setOpen] = useState(defaultOpen);
  return <section className="surface p-4 sm:p-5" data-testid={testId} data-open={open ? "1" : "0"}>
    <div className="flex items-center justify-between gap-2">
      <h2 className="min-w-0 text-base font-semibold">
        <button type="button" className="flex w-full items-center gap-2 text-start sm:pointer-events-none" aria-expanded={open} onClick={() => setOpen((o) => !o)} data-testid={testId ? `${testId}-toggle` : undefined}>
          <span>{title}</span><ChevronDown className={`size-4 shrink-0 text-muted-foreground transition-transform sm:hidden ${open ? "rotate-180" : ""}`} aria-hidden /><span className="sr-only sm:hidden">{open ? L("إخفاء", "Hide") : L("عرض", "Show")}</span>
        </button>
      </h2>
      {actions && <div className="shrink-0">{actions}</div>}
    </div>
    {!open && summary && <p className="mt-1 truncate text-xs text-muted-foreground sm:hidden">{summary}</p>}
    <div className={`mt-3 ${open ? "" : "hidden sm:block"}`}>{children}</div>
  </section>;
}
