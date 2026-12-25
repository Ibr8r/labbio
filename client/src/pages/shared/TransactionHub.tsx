/**
 * The transaction hub on the project page: what to do next, one button per part of the transaction with its real
 * count, and a short financial summary that opens into the full figures. Everything here reads existing data:
 * the next action comes from «بانتظارك» (pending.list) filtered to this project, the counts from project.get,
 * and the money from project.finance (computed on the server). Nothing is stored and no action is new: each
 * button opens the part of the page (or the page) where the existing action already lives.
 */
import { useState, type ReactNode } from "react";
import { Link } from "wouter";
import { ArrowRight, ChevronDown, FileSignature, FileText, ListChecks, FileDiff, PackageCheck, CalendarClock, Receipt, ShieldCheck, Star, Scale, MessageSquare, Layers, type LucideIcon } from "lucide-react";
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
  const tone = status.tone === "warn" ? "border-amber-300 bg-amber-50 dark:border-amber-400/30 dark:bg-amber-400/10" : status.tone === "success" ? "border-emerald-200 bg-emerald-50/60 dark:border-emerald-400/20 dark:bg-emerald-400/5" : "border-border bg-card";
  return <section className={`rounded-xl border p-4 ${items.length ? "border-amber-300 bg-amber-50/70 dark:border-amber-400/30 dark:bg-amber-400/10" : tone}`} data-testid="hub-next-action" aria-labelledby="hub-next-title">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 id="hub-next-title" className="text-sm font-semibold">{items.length ? L("الإجراء التالي", "Next action") : L("حالة المعاملة", "Transaction status")}</h2>
      {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
    </div>
    {items.length ? <ul className="mt-3 space-y-2">
      {items.map((i) => {
        const k = PENDING_KIND[i.kind];
        const I = k.icon;
        const tab = tabOf(i.path, projectId);
        const own = inPage?.[i.kind];
        const body = <>
          <span className="grid size-8 shrink-0 place-items-center rounded-full bg-amber-100 text-amber-800 dark:bg-amber-400/15 dark:text-amber-200"><I className="size-4" aria-hidden /></span>
          <span className="min-w-0 flex-1">
            <span className="block font-medium">{k.label(L, i)}</span>
            <span className="mt-0.5 flex flex-wrap gap-x-3 text-xs text-muted-foreground">
              {i.ref && <Num>{i.ref}</Num>}
              {i.meta?.amount != null && <Money value={String(i.meta.amount)} currency={String(i.meta.currency ?? "AED")} className="font-semibold text-foreground" />}
              {i.meta?.days != null && Number(i.meta.days) !== 0 && <span>{L("المدة", "Time")} <Num>{Number(i.meta.days) > 0 ? `+${i.meta.days}` : String(i.meta.days)}</Num> {L("يوم", "days")}</span>}
            </span>
          </span>
          <span className="flex shrink-0 items-center gap-1 text-sm font-medium text-primary">{own?.label ?? k.action(L)}<ArrowRight className="size-4 rtl:rotate-180" aria-hidden /></span>
        </>;
        const cls = "flex w-full items-center gap-3 rounded-lg bg-background/80 p-3 text-start transition-colors hover:bg-background focus-visible:bg-background";
        return <li key={i.key} data-testid={`hub-action-${i.kind}`}>
          {own ? <button type="button" className={cls} disabled={own.busy} onClick={own.run}>{body}</button>
            : tab ? <button type="button" className={cls} onClick={() => onTab(tab)}>{body}</button> : <Link href={i.href ?? `${base}/${i.path}`} className={cls}>{body}</Link>}
        </li>;
      })}
    </ul> : <p className="mt-2 text-sm" data-testid="execution-note">{status.text}</p>}
  </section>;
}

export type SmartCard = { key: string; icon: LucideIcon; label: string; value: ReactNode; onClick?: () => void; href?: string; attention?: boolean; hint?: string };

/** One button per part of the transaction; a part with nothing in it and nothing to do is left out. */
export function SmartButtons({ cards }: { cards: SmartCard[] }) {
  return <nav className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap" aria-label="Transaction" data-testid="hub-smart-buttons">
    {cards.map((c) => {
      const I = c.icon;
      const inner = <>
        <I className="size-4 shrink-0 text-muted-foreground" aria-hidden />
        <span className="flex min-w-0 flex-col items-start leading-tight [&>span]:max-w-full [&>span]:truncate">
          <span className="text-xs text-muted-foreground">{c.label}</span>
          <span className="text-sm font-semibold">{c.value}</span>
        </span>
        {c.attention && <span className="absolute end-1.5 top-1.5 size-2 rounded-full bg-amber-500" aria-hidden />}
      </>;
      const cls = "relative flex min-w-0 items-center gap-2 sm:min-w-[7.5rem] rounded-lg border border-border bg-card px-3 py-2 text-start transition-colors hover:border-primary/50 hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";
      return c.href
        ? <Link key={c.key} href={c.href} className={cls} title={c.hint} data-testid={`hub-card-${c.key}`}>{inner}</Link>
        : <button key={c.key} type="button" className={cls} title={c.hint} onClick={c.onClick} data-testid={`hub-card-${c.key}`}>{inner}</button>;
    })}
  </nav>;
}

/** Builds the smart buttons of a project from what project.get already returns (real counts only). */
export function smartCards({ d, base, items, onTab, can, L }: {
  d: ProjectData; base: string; items: PendingItem[]; onTab: (tab: string) => void; L: (ar: string, en: string) => string;
  /** an action is available on this part, so its button stays even when it holds nothing yet */
  can: { change: boolean; delivery: boolean; invoice: boolean; review: boolean; warrantyTab: boolean; paymentsTab: boolean };
}): SmartCard[] {
  const waits = (...kinds: string[]) => items.some((i) => kinds.includes(i.kind));
  const accepted = d.milestones.filter((m) => m.status === "accepted").length;
  const openChanges = d.changeOrders.filter((c) => ["pending", "buyer_approved", "provider_approved"].includes(c.status)).length;
  const stages = d.paymentStages ?? [];
  const contractLabel: Record<string, string> = { draft: L("مسودة", "Draft"), issued: L("بانتظار التوقيع", "Awaiting signatures"), signed_buyer: L("وقّعه العميل", "Signed by client"), signed_provider: L("وقّعه المزوّد", "Signed by provider"), active: L("ساري", "Active"), completed: L("مكتمل", "Completed"), cancelled: L("ملغى", "Cancelled"), disputed: L("عليه نزاع", "Disputed") };
  const cards: Array<SmartCard | false> = [
    { key: "request", icon: FileText, label: L("الطلب", "Request"), value: <Num>{d.request.requestNo}</Num>, href: `${base}/requests/${d.request.id}` },
    { key: "contract", icon: FileSignature, label: d.contract.type === "purchase_order" || d.contract.type === "lpo" ? L("أمر الشراء", "Purchase order") : L("العقد", "Contract"), value: contractLabel[d.contract.status] ?? d.contract.status, href: `${base}/contracts/${d.contract.id}`, attention: waits("sign_contract") },
    d.milestones.length > 0 && { key: "milestones", icon: ListChecks, label: L("المراحل", "Milestones"), value: <Num>{accepted}/{d.milestones.length}</Num>, onClick: () => onTab("milestones"), attention: waits("accept_milestone") },
    (d.changeOrders.length > 0 || can.change) && { key: "changes", icon: FileDiff, label: L("أوامر التغيير", "Change orders"), value: <><Num>{d.changeOrders.length}</Num>{openChanges > 0 && <span className="ms-1 text-xs font-normal text-amber-700 dark:text-amber-300">({L("مفتوح", "open")} <Num>{openChanges}</Num>)</span>}</>, onClick: () => onTab("delivery"), attention: waits("approve_change") },
    (d.deliveryReceipts.length > 0 || can.delivery) && { key: "deliveries", icon: PackageCheck, label: L("التسليمات", "Deliveries"), value: <Num>{d.deliveryReceipts.length}</Num>, onClick: () => onTab("delivery"), attention: waits("accept_delivery") },
    can.paymentsTab && stages.length > 0 && { key: "stages", icon: CalendarClock, label: L("خطة الدفعات", "Payment schedule"), value: <Num>{stages.filter((x) => x.state === "paid").length}/{stages.length}</Num>, onClick: () => onTab("payments"), attention: waits("claim_stage") || stages.some((x) => x.state === "due") },
    (d.invoices.length > 0 || can.invoice) && { key: "invoices", icon: Receipt, label: L("الفواتير والمطالبات", "Invoices & claims"), value: <Num>{d.invoices.length}</Num>, onClick: () => onTab("billing"), attention: waits("pay_invoice", "confirm_payment") },
    can.warrantyTab && { key: "warranty", icon: ShieldCheck, label: L("الضمان", "Warranty"), value: d.warrantyClaims.length ? <><Num>{d.warrantyClaims.length}</Num> {L("مطالبة", "claims")}</> : d.warranty.active ? L("ساري", "Active") : d.warranty.months ? L("انتهى", "Ended") : L("لا ضمان", "None"), onClick: () => onTab("warranty"), attention: waits("warranty_claim", "confirm_warranty_fix") },
    (d.reviews.length > 0 || can.review) && { key: "reviews", icon: Star, label: L("التقييمات", "Reviews"), value: <Num>{d.reviews.length}</Num>, onClick: () => onTab("billing"), attention: waits("leave_review") },
    d.disputes.length > 0 && { key: "disputes", icon: Scale, label: L("النزاعات", "Disputes"), value: <Num>{d.disputes.length}</Num>, onClick: () => onTab("overview") },
    d.siblings.length > 1 && { key: "parts", icon: Layers, label: L("أجزاء الطلب", "Parts of the request"), value: <><Num>{d.siblings.findIndex((x) => x.current) + 1}</Num> / <Num>{d.siblings.length}</Num></>, onClick: () => onTab("overview") },
    { key: "messages", icon: MessageSquare, label: L("المحادثات", "Conversations"), value: <Num>{d.conversationIds.length}</Num>, onClick: () => onTab("discussion") },
  ];
  return cards.filter((c): c is SmartCard => Boolean(c));
}

/** Short summary first (value, paid, owed now, left, the two progress bars); the full figures open below it. */
export function TransactionFinance({ projectId, progress }: { projectId: string; progress: number }) {
  const { L } = useI18n();
  const [open, setOpen] = useState(false);
  const q = trpc.project.finance.useQuery({ id: projectId });
  const f = q.data;
  if (q.isLoading) return <section className="surface h-28 animate-pulse p-4" aria-busy="true" />;
  if (!f) return null;
  const cur = f.currency;
  const m = (v: string) => <Money value={v} currency={cur} />;
  const Bar = ({ label, value, tone }: { label: string; value: number; tone: string }) => <div>
    <div className="flex justify-between text-xs text-muted-foreground"><span>{label}</span><Num>{value}%</Num></div>
    <div className="mt-1 h-2 overflow-hidden rounded-full bg-muted" role="progressbar" aria-label={label} aria-valuenow={value} aria-valuemin={0} aria-valuemax={100}><div className={`h-full rounded-full ${tone}`} style={{ width: `${value}%` }} /></div>
  </div>;
  const valueParts = <p className="mt-0.5 text-xs text-muted-foreground">{L("الأصلية", "Original")} {m(f.original)}{Number(f.approvedChanges) !== 0 && <> · {L("التغييرات المعتمدة", "Approved changes")} {Number(f.approvedChanges) > 0 ? "+" : ""}{m(f.approvedChanges)}</>}</p>;
  if (f.restricted) return <section className="surface p-4" data-testid="hub-finance">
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
  return <section className="surface p-4" data-testid="hub-finance">
    <div className="flex items-center justify-between gap-2">
      <h2 className="text-sm font-semibold">{L("الملخص المالي", "Financial summary")}</h2>
      {late && <Tag tone="urgent">{L("يوجد مبلغ متأخر", "Amount overdue")}</Tag>}
    </div>
    <div className="mt-3 grid grid-cols-2 gap-3 lg:grid-cols-4">
      <div className="col-span-2 lg:col-span-1"><p className="text-xs text-muted-foreground">{L("قيمة العقد الحالية", "Current contract value")}</p><p className="text-xl font-bold" data-testid="hub-finance-current">{m(f.current)}</p>{valueParts}</div>
      <div><p className="text-xs text-muted-foreground">{L("مدفوع ومؤكد", "Paid & confirmed")}</p><p className="text-lg font-semibold">{m(f.paid)}</p>{Number(f.awaitingConfirmation) > 0 && <p className="text-xs text-amber-700 dark:text-amber-300">{L("بانتظار التأكيد", "Awaiting confirmation")} {m(f.awaitingConfirmation)}</p>}</div>
      <div><p className="text-xs text-muted-foreground">{L("مستحق الآن", "Owed now")}</p><p className={`text-lg font-semibold ${late ? "text-destructive" : ""}`}>{m(f.owed)}</p>{late && <p className="text-xs text-destructive">{L("منها متأخر", "of which overdue")} {m(f.overdue)}</p>}</div>
      <div className="col-span-2 lg:col-span-1"><p className="text-xs text-muted-foreground">{L("المتبقي", "Remaining")}</p><p className="text-lg font-semibold">{m(f.remaining)}</p></div>
    </div>
    <div className="mt-4 grid gap-3 sm:grid-cols-2">
      <Bar label={L("نسبة التحصيل", "Collected")} value={f.collectionPct} tone="bg-emerald-500" />
      <Bar label={L("تقدّم التنفيذ", "Work progress")} value={progress} tone="bg-sky-500" />
    </div>
    <button type="button" className="mt-3 inline-flex items-center gap-1 text-sm font-medium text-primary" aria-expanded={open} onClick={() => setOpen((v) => !v)} data-testid="hub-finance-toggle">
      {open ? L("إخفاء التفاصيل المالية", "Hide financial details") : L("التفاصيل المالية", "Financial details")}<ChevronDown className={`size-4 transition-transform ${open ? "rotate-180" : ""}`} aria-hidden />
    </button>
    {open && <div className="mt-3 grid gap-4 lg:grid-cols-2" data-testid="hub-finance-details">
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
  </section>;
}
