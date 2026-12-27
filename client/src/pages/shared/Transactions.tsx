import { Fragment, useState } from "react";
import { Link, useLocation } from "wouter";
import { ArrowRight, ChevronDown, Layers, Lock } from "lucide-react";
import { useI18n } from "@/i18n";
import { trpc } from "@/lib/trpc";
import { providerBase, workspaceOf } from "@/lib/me";
import { fmtDate, fmtRel } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { useUrlState } from "@/lib/listContext";
import { useAccountKey } from "@/components/app/HeaderMenus";
import { BoardClear, BoardPager, BoardTabs, BoardToolbar, type BoardTab } from "@/components/app/ListBoard";
import { EmptyState, ErrorState, Field, Money, Num, PageHeader, SimpleSelect, SkeletonRows, Tag } from "@/components/app/ui";
import { TX_PHASE_KEYS, type TxPhase } from "@shared/txPhases";
import { useDebounced, type RouterOutputs } from "../buyer/_shared";
import { PENDING_KIND } from "./Pending";
import { PeriodField, QueryErrorRetry } from "./common";

/**
 * «معاملاتي» (WF-2): every transaction of the account in use, once, at the stage the engine gives it (server/services/
 * transactionStage.ts). Filtering, counts, paging and permissions are the server's; this page only shows a page of rows.
 * The same component serves the individual buyer, the company, the provider and the merchant: the server decides what
 * each may see (parts, counterparty, value), the page only words it for the side it is on.
 */

type Out = RouterOutputs["transaction"]["list"];
type Row = Out["items"][number];
type Part = Row["parts"][number];
type Tab = "active" | "waiting" | "held" | "closed" | "all";
type L = (ar: string, en: string) => string;

const STAGE: Record<string, [string, string]> = {
  draft: ["مسودة", "Draft"], approval: ["الموافقة الداخلية", "Internal approval"], competition: ["استقبال العروض", "Receiving offers"],
  evaluation: ["التقييم والترسية", "Evaluation & award"], contract: ["التعاقد", "Contracting"], preparation: ["التجهيز", "Preparation"],
  execution: ["التنفيذ", "Execution"], delivery: ["التسليم والاستلام", "Delivery & acceptance"], settlement: ["التسوية المالية", "Settlement"],
  closed: ["مقفلة", "Closed"], aftercare: ["الضمان وما بعد الإقفال", "Warranty & aftercare"],
  held: ["موقوفة (نزاع)", "Held (dispute)"], cancelled: ["ملغاة", "Cancelled"], no_award: ["انتهت دون ترسية", "Ended without award"],
  not_awarded: ["لم تُرسَ عليك", "Not awarded to you"], multi: ["متعددة المراحل", "Multiple stages"],
  // the type-specific names of a shared stage (STEP_VARIANTS)
  prepare_shipment: ["تجهيز الشحنة", "Preparing the shipment"], dispatch: ["الشحن والتوصيل", "Dispatch & delivery"],
  rental_period: ["فترة الإيجار", "Rental period"], plan_approval: ["اعتماد خطة الصيانة", "Maintenance plan approval"], visits: ["الزيارات الدورية", "Scheduled visits"],
};
const PHASE: Record<TxPhase | "multi", [string, string]> = {
  sourcing: ["المشتريات والمنافسات", "Sourcing & competition"], contracting: ["التعاقد", "Contracting"], preparation: ["التجهيز", "Preparation"],
  execution: ["التنفيذ", "Execution"], delivery: ["التسليم والاستلام", "Delivery & acceptance"], settlement: ["التسوية والإقفال", "Settlement & closing"],
  multi: ["متعددة المراحل", "Multiple stages"],
};
const VARIANT: Record<string, [string, string]> = { service: ["خدمة", "Service"], supply: ["توريد", "Supply"], rental: ["إيجار", "Rental"], recurring: ["خدمة دورية", "Recurring service"] };
const METHOD: Record<string, [string, string]> = { rfq: ["طلب عروض", "Request for quotes"], sealed: ["عروض مغلقة", "Sealed offers"], auction: ["مزاد عكسي", "Reverse auction"], tender: ["مناقصة", "Tender"] };
const CONDITION: Record<string, [string, string]> = {
  dispute: ["نزاع على جزء", "Dispute on a part"], change: ["أمر تغيير معلّق", "Change order pending"], return: ["إرجاع مفتوح", "Open return"],
  payment: ["دفعة بانتظار التأكيد", "Payment awaiting confirmation"], credit: ["رصيد دائن مستحق", "Credit owed"], unawarded: ["بنود لم تُرسَ بعد", "Lines not yet awarded"],
};
const BUCKET_TONE = { active: "blue", held: "red", done: "green" } as const;

const stageText = (L: L, stage: string, labels?: Partial<Record<string, string>>) => { const k = labels?.[stage] ?? stage; const x = STAGE[k] ?? STAGE[stage]; return x ? L(x[0], x[1]) : stage; };
const pick = (L: L, m: Record<string, [string, string]>, k: string) => (m[k] ? L(m[k][0], m[k][1]) : k);

function useBases() {
  const [path] = useLocation();
  const ws = workspaceOf(path);
  const base = ws === "company" ? "/company" : ws === "provider" ? "/provider" : ws === "supplier" ? "/supplier" : "/app";
  const sideBase = (side: "buyer" | "provider") => (side === "buyer" ? (ws === "company" ? "/company" : "/app") : providerBase());
  return { base, sideBase, isBuyerSide: ws === "buyer" || ws === "company" };
}

/** Where the row opens: the request for its buyer side, the provider's own part (or its opportunity), a member's share (or the group). */
function openHref(r: Row, base: string) {
  if (r.viewer === "buyer") return `${base}/requests/${r.requestId}`;
  if (r.parts.length === 1) return `${base}/projects/${r.parts[0].projectId}`;
  if (r.viewer === "provider") return `${base}/opportunities/${r.requestId}`;
  return r.groupCode ? `/group/${r.groupCode}` : `${base}/requests/${r.requestId}`;
}

function Party({ name }: { name: Part["counterparty"] }) {
  const { locale } = useI18n();
  if (!name) return null;
  return <>{typeof name === "string" ? name : locale === "ar" ? name.ar : name.en}</>;
}

/** The value as the viewer may see it: a real amount (zero included), not awarded yet, withheld, or incomplete data. */
function Value({ v, state }: { v: { amount: string; currency: string } | null | undefined; state: Row["valueState"] }) {
  const { L } = useI18n();
  if (state === "ok" && v) return <Money value={v.amount} currency={v.currency} className="font-medium" />;
  if (state === "restricted") return <span className="inline-flex items-center gap-1 text-xs text-muted-foreground" title={L("لا تملك صلاحية عرض القيم المالية", "You may not view the amounts")}><Lock className="size-3" aria-hidden />{L("غير متاحة", "Restricted")}</span>;
  if (state === "unknown") return <span className="text-xs text-muted-foreground" title={L("البيانات المالية غير مكتملة", "Financial data incomplete")}>{L("غير مكتملة", "Incomplete")}</span>;
  return <span className="text-xs text-muted-foreground">—</span>;
}

function StageCell({ r }: { r: Pick<Row, "stage" | "summary"> & { labels?: Partial<Record<string, string>> } }) {
  const { L } = useI18n();
  if (r.stage !== "multi") return <span className="font-medium">{stageText(L, r.stage, r.labels)}</span>;
  const dist = Object.entries(r.summary).filter(([, n]) => (n ?? 0) > 0);
  return <div><span className="inline-flex items-center gap-1 font-medium"><Layers className="size-3.5 text-teal" aria-hidden />{STAGE.multi && L(STAGE.multi[0], STAGE.multi[1])}</span>
    <p className="mt-0.5 text-xs text-muted-foreground">{dist.map(([k, n]) => `${stageText(L, k)} ${n}`).join(" · ")}</p></div>;
}

function Conditions({ r }: { r: Pick<Row, "flags" | "unawardedItems"> }) {
  const { L } = useI18n();
  const f = r.flags;
  const on: Array<[string, "red" | "amber" | "blue"]> = [];
  if (f.disputeOnPart) on.push(["dispute", "red"]);
  if (f.changeOrderPending) on.push(["change", "amber"]);
  if (f.returnOpen) on.push(["return", "amber"]);
  if (f.awaitingConfirmation) on.push(["payment", "amber"]);
  if (f.creditOwed) on.push(["credit", "blue"]);
  if (r.unawardedItems > 0) on.push(["unawarded", "blue"]);
  return <>{on.map(([k, tone]) => <Tag key={k} tone={tone}>{pick(L, CONDITION, k)}{k === "unawarded" && <Num>{r.unawardedItems}</Num>}</Tag>)}</>;
}

function NextAction({ next, sideBase, compact }: { next: Row["next"]; sideBase: (s: "buyer" | "provider") => string; compact?: boolean }) {
  const { L } = useI18n();
  if (!next) return <span className="text-xs text-muted-foreground">—</span>;
  const k = PENDING_KIND[next.kind as keyof typeof PENDING_KIND];
  const href = next.href ?? `${sideBase(next.side)}/${next.path}`;
  return <Button size="sm" variant={next.priority === "high" ? "default" : "outline"} className={compact ? "h-7 px-2 text-xs" : "w-full"} asChild>
    <Link href={href} onClick={(e) => e.stopPropagation()}>{k ? k.action(L) : L("متابعة", "Continue")}{next.count > 1 && <span className="num rounded-full bg-white/25 px-1.5 text-[11px]">{next.count}</span>}</Link>
  </Button>;
}

export default function Transactions() {
  const { L, locale } = useI18n();
  const account = useAccountKey();
  const { base, sideBase, isBuyerSide } = useBases();
  const params = new URLSearchParams(window.location.search);
  const [tab, setTab] = useUrlState<Tab>("tab", () => { const v = params.get("tab"); return v === "waiting" || v === "held" || v === "closed" || v === "all" ? v : "active"; });
  const [phase, setPhase] = useUrlState<TxPhase | "multi" | "">("phase", "", [...TX_PHASE_KEYS, "multi", ""]);
  const [search, setSearch] = useUrlState("q", "");
  const qText = useDebounced(search);
  const [variant, setVariant] = useUrlState("type", "", ["", ...Object.keys(VARIANT)]);
  const [method, setMethod] = useUrlState("method", "", ["", ...Object.keys(METHOD)]);
  const [condition, setCondition] = useUrlState("cond", "", ["", ...Object.keys(CONDITION)]);
  const [period, setPeriod] = useUrlState<"" | "30" | "90" | "365">("period", "", ["", "30", "90", "365"]);
  const [action, setAction] = useUrlState("action", "");
  const [page, setPage] = useUrlState("page", 1);
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const pageSize = 20;
  const reset = () => setPage(1);
  const q = trpc.transaction.list.useQuery({
    account: account!, tab, page, pageSize, q: qText.trim() || undefined, phase: phase || undefined,
    variant: (variant || undefined) as never, method: (method || undefined) as never, condition: (condition || undefined) as never,
    period: period || undefined, action: action || undefined,
  }, { enabled: Boolean(account), retry: 1, placeholderData: (prev) => prev });
  const d = q.data;
  const total = d?.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const tabs: Array<BoardTab<Tab>> = [
    { key: "active", label: L("النشطة", "Active"), count: d?.tabs.active },
    { key: "waiting", label: L("بانتظاري", "Waiting for me"), count: d?.tabs.waiting, tone: "amber" },
    { key: "held", label: L("الموقوفة", "On hold"), count: d?.tabs.held },
    { key: "closed", label: L("المقفلة", "Closed"), count: d?.tabs.closed },
    { key: "all", label: L("الكل", "All"), count: d?.tabs.all },
  ];
  const opt = (m: Record<string, [string, string]>) => [{ value: "", label: L("الكل", "All") }, ...Object.keys(m).map((k) => ({ value: k, label: pick(L, m, k) }))];
  const activeFilters = [variant, method, condition, period, action].filter(Boolean).length;
  const filterPanel = <div className="grid gap-3 sm:grid-cols-2">
    <Field label={L("نوع المعاملة", "Type")}><SimpleSelect value={variant} onChange={(v) => { setVariant(v); reset(); }} ariaLabel={L("نوع المعاملة", "Type")} options={opt(VARIANT)} /></Field>
    <Field label={L("طريقة المنافسة", "Competition method")}><SimpleSelect value={method} onChange={(v) => { setMethod(v); reset(); }} ariaLabel={L("طريقة المنافسة", "Competition method")} options={opt(METHOD)} /></Field>
    <Field label={L("الحالة", "Condition")}><SimpleSelect value={condition} onChange={(v) => { setCondition(v); reset(); }} ariaLabel={L("الحالة", "Condition")} options={opt(isBuyerSide ? CONDITION : Object.fromEntries(Object.entries(CONDITION).filter(([k]) => k !== "unawarded")))} /></Field>
    <Field label={L("الإجراء المطلوب منك", "Action waiting for you")}><SimpleSelect value={action} onChange={(v) => { setAction(v); reset(); }} ariaLabel={L("الإجراء المطلوب منك", "Action waiting for you")} options={[{ value: "", label: L("الكل", "All") }, ...(d?.actionKinds ?? []).map((k) => ({ value: k, label: PENDING_KIND[k as keyof typeof PENDING_KIND]?.action(L) ?? k }))]} /></Field>
    <PeriodField value={period} onChange={(v) => { setPeriod(v); reset(); }} label={L("تاريخ الإنشاء", "Created")} />
    {activeFilters > 0 && <BoardClear onClick={() => { setVariant(""); setMethod(""); setCondition(""); setPeriod(""); setAction(""); reset(); }} />}
  </div>;
  const party = isBuyerSide ? L("مزود الخدمة", "Provider") : L("العميل", "Client");
  const typeLine = (r: Row) => `${pick(L, VARIANT, r.variant)} · ${pick(L, METHOD, r.method)}${r.isGroup ? ` · ${L("طلب جماعي", "Group request")}` : ""}`;

  const partRow = (p: Part) => <tr key={p.projectId} className="border-t border-border/60 bg-muted/25 text-[13px]" data-testid="tx-part">
    <td className="px-2.5 py-2" />
    <td className="px-2.5 py-2 whitespace-nowrap"><Link href={`${base}/projects/${p.projectId}`} className="num font-medium text-teal hover:underline" dir="ltr">{p.projectNo}</Link>{p.contractNo && <p className="num text-xs text-muted-foreground" dir="ltr">{p.contractNo}</p>}<p className="text-xs text-muted-foreground">{fmtRel(p.updatedAt, locale)}</p></td>
    <td className="px-2.5 py-2 text-muted-foreground">{L("جزء من المعاملة", "Part of the transaction")}{p.counterparty && <span className="block truncate text-xs 2xl:hidden"><Party name={p.counterparty} /></span>}</td>
    <td className="px-2.5 py-2"><StageCell r={{ stage: p.stage, summary: {}, labels: p.labels }} /></td>
    <td className="px-2.5 py-2"><div className="flex flex-wrap gap-1"><Conditions r={{ flags: { disputeOnPart: p.flags.disputeOpen ? 1 : 0, changeOrderPending: p.flags.changeOrderPending ? 1 : 0, returnOpen: p.flags.returnOpen ? 1 : 0, awaitingConfirmation: p.flags.awaitingConfirmation ? 1 : 0, creditOwed: p.flags.creditOwed ? 1 : 0 }, unawardedItems: 0 }} /></div></td>
    <td className="hidden px-2.5 py-2 2xl:table-cell"><Party name={p.counterparty} /></td>
    <td className="px-2.5 py-2"><Value v={p.finance ? { amount: p.finance.current, currency: p.finance.currency } : null} state={p.valueState} /></td>
    <td className="px-2.5 py-2"><NextAction next={p.next} sideBase={sideBase} compact /></td>
    <td className="px-2.5 py-2" />
  </tr>;

  const table = <div className="surface hidden overflow-x-auto md:block" data-testid="tx-table">
    <table className="w-full min-w-[52rem] border-collapse text-sm">
      <thead className="bg-muted/60 text-start text-xs font-semibold text-muted-foreground"><tr>
        <th className="w-8 px-2.5 py-2.5" /><th className="px-2.5 py-2.5 text-start">{L("المرجع", "Ref.")}</th><th className="px-2.5 py-2.5 text-start">{L("المعاملة", "Transaction")}</th>
        <th className="px-2.5 py-2.5 text-start">{L("المرحلة الحالية", "Current stage")}</th><th className="px-2.5 py-2.5 text-start">{L("الحالة", "Condition")}</th>
        <th className="hidden px-2.5 py-2.5 text-start 2xl:table-cell">{party}</th><th className="px-2.5 py-2.5 text-start">{L("القيمة", "Value")}</th>
        <th className="px-2.5 py-2.5 text-start">{L("الإجراء التالي", "Next action")}</th><th className="px-2.5 py-2.5" />
      </tr></thead>
      <tbody>{d?.items.map((r) => { const expandable = r.parts.length > 0; const isOpen = open[r.requestId]; return <Fragment key={r.requestId}>
        <tr className="border-t border-border align-top hover:bg-muted/30" data-testid="tx-row">
          <td className="px-2.5 py-2.5">{expandable && <button type="button" className="rounded p-0.5 text-muted-foreground hover:bg-muted" aria-expanded={Boolean(isOpen)} aria-label={L("عرض الأجزاء", "Show parts")} data-testid="tx-expand" onClick={() => setOpen((o) => ({ ...o, [r.requestId]: !o[r.requestId] }))}><ChevronDown className={`size-4 transition-transform ${isOpen ? "" : "ltr:-rotate-90 rtl:rotate-90"}`} aria-hidden /></button>}</td>
          <td className="whitespace-nowrap px-2.5 py-2.5"><Link href={openHref(r, base)} className="num font-semibold text-teal hover:underline" dir="ltr">{r.requestNo}</Link><p className="mt-0.5 text-xs text-muted-foreground" title={`${L("آخر نشاط", "Last activity")}: ${fmtDate(r.lastActivity, locale, true)}`}>{fmtRel(r.lastActivity, locale)}{r.parts.length > 1 && ` · ${L(`${r.parts.length} أجزاء`, `${r.parts.length} parts`)}`}</p></td>
          <td className="min-w-[13rem] max-w-[22rem] px-2.5 py-2.5"><Link href={openHref(r, base)} className="line-clamp-2 font-medium text-foreground hover:text-teal">{r.title}</Link><p className="mt-0.5 text-xs text-muted-foreground">{typeLine(r)}</p>{r.counterparties.length > 0 && <p className="mt-0.5 truncate text-xs text-muted-foreground 2xl:hidden">{party}: {r.counterparties.map((c, i) => <Fragment key={i}>{i > 0 && "، "}<Party name={c} /></Fragment>)}</p>}</td>
          <td className="px-2.5 py-2.5"><StageCell r={r} /></td>
          <td className="px-2.5 py-2.5"><div className="flex flex-wrap gap-1"><Tag tone={BUCKET_TONE[r.bucket]}>{r.bucket === "active" ? L("نشطة", "Active") : r.bucket === "held" ? L("موقوفة", "On hold") : L("مقفلة", "Closed")}</Tag><Conditions r={r} /></div></td>
          <td className="hidden max-w-[12rem] px-2.5 py-2.5 2xl:table-cell">{r.counterparties.length ? r.counterparties.map((c, i) => <p key={i} className="truncate"><Party name={c} /></p>) : <span className="text-xs text-muted-foreground">—</span>}</td>
          <td className="px-2.5 py-2.5"><Value v={r.value} state={r.valueState} /></td>
          <td className="px-2.5 py-2.5"><NextAction next={r.next} sideBase={sideBase} compact /></td>
          <td className="px-2.5 py-2.5"><Button size="sm" variant="ghost" className="h-7 px-2" asChild><Link href={openHref(r, base)} aria-label={L("فتح", "Open")}><ArrowRight className="size-4 rtl:rotate-180" aria-hidden /></Link></Button></td>
        </tr>
        {isOpen && r.parts.map(partRow)}
      </Fragment>; })}</tbody>
    </table>
  </div>;

  const cards = <ul className="grid gap-2.5 md:hidden" data-testid="tx-cards">{d?.items.map((r) => { const isOpen = open[r.requestId]; return <li key={r.requestId} className="surface p-3.5" data-testid="tx-card">
    <div className="flex items-start justify-between gap-2"><Link href={openHref(r, base)} className="min-w-0 font-semibold leading-snug text-foreground">{r.title}</Link><Tag tone={BUCKET_TONE[r.bucket]}>{r.bucket === "active" ? L("نشطة", "Active") : r.bucket === "held" ? L("موقوفة", "On hold") : L("مقفلة", "Closed")}</Tag></div>
    <p className="mt-1 text-xs text-muted-foreground"><span className="num" dir="ltr">{r.requestNo}</span> · {typeLine(r)}</p>
    <div className="mt-2 flex items-start justify-between gap-3 text-sm"><StageCell r={r} /><Value v={r.value} state={r.valueState} /></div>
    {(r.counterparties.length > 0 || r.unawardedItems > 0 || r.flags.disputeOnPart + r.flags.changeOrderPending + r.flags.returnOpen + r.flags.awaitingConfirmation + r.flags.creditOwed > 0) && <div className="mt-2 flex flex-wrap items-center gap-1 text-xs">{r.counterparties.length > 0 && <span className="text-muted-foreground">{party}: {r.counterparties.map((c, i) => <Fragment key={i}>{i > 0 && "، "}<Party name={c} /></Fragment>)}</span>}<Conditions r={r} /></div>}
    <div className="mt-2.5 flex items-center gap-2"><div className="flex-1"><NextAction next={r.next} sideBase={sideBase} /></div><span className="shrink-0 text-xs text-muted-foreground">{fmtRel(r.lastActivity, locale)}</span></div>
    {r.parts.length > 1 && <>
      <button type="button" className="mt-2 inline-flex items-center gap-1 text-xs font-medium text-teal" aria-expanded={Boolean(isOpen)} data-testid="tx-expand" onClick={() => setOpen((o) => ({ ...o, [r.requestId]: !o[r.requestId] }))}><ChevronDown className={`size-3.5 transition-transform ${isOpen ? "rotate-180" : ""}`} aria-hidden />{L(`الأجزاء (${r.parts.length})`, `Parts (${r.parts.length})`)}</button>
      {isOpen && <ul className="mt-1.5 divide-y divide-border rounded-md border border-border text-xs">{r.parts.map((p) => <li key={p.projectId} className="flex items-center justify-between gap-2 px-2.5 py-2" data-testid="tx-part"><Link href={`${base}/projects/${p.projectId}`} className="min-w-0"><span className="num font-medium text-teal" dir="ltr">{p.projectNo}</span> <span className="text-muted-foreground"><Party name={p.counterparty} /></span></Link><span className="shrink-0">{stageText(L, p.stage, p.labels)}</span></li>)}</ul>}
    </>}
  </li>; })}</ul>;

  return <div className="space-y-3.5" data-testid="tx-board">
    <PageHeader title={L("معاملاتي", "My transactions")} subtitle={L("كل معاملة مرة واحدة، من الطلب حتى الإقفال، مع المرحلة الحالية والإجراء التالي.", "Each transaction once, from request to closing, with its current stage and next action.")} />
    <BoardTabs tabs={tabs} value={tab} onChange={(k) => { setTab(k); reset(); }} label={L("تصنيف المعاملات", "Transaction groups")} testid="tx" />
    <div className="scroll-x -mx-1 px-1" role="group" aria-label={L("المرحلة", "Stage")}><div className="flex w-max gap-1">{[...TX_PHASE_KEYS, "multi" as const].map((ph) => { const n = d?.phases[ph] ?? 0; const on = phase === ph; if (!n && !on && ph === "multi") return null; return <button key={ph} type="button" aria-pressed={on} data-testid={`tx-phase-${ph}`} onClick={() => { setPhase(on ? "" : ph); reset(); }} className={`inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-xs font-medium transition-colors ${on ? "border-teal bg-teal/10 text-teal" : "border-border text-muted-foreground hover:text-foreground"}`}>{pick(L, PHASE, ph)}<span className="num">{n}</span></button>; })}</div></div>
    <BoardToolbar search={search} onSearch={(v) => { setSearch(v); reset(); }} searchLabel={L("ابحث في المعاملات", "Search transactions")} placeholder={L("رقم الطلب أو العقد أو المشروع أو الاسم…", "Request, contract or project no., or name…")} testid="tx" filterPanel={filterPanel} activeFilters={activeFilters} />
    {!account ? <SkeletonRows rows={4} /> : q.error && !d ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : q.isLoading ? <SkeletonRows rows={5} /> : !d?.items.length
      ? <EmptyState title={L("لا توجد معاملات هنا", "No transactions here")} hint={search || activeFilters || phase ? L("جرّب بحثاً آخر أو امسح التصفية.", "Try another search or clear the filters.") : isBuyerSide ? L("تبدأ المعاملة عند إنشاء طلب.", "A transaction starts when you create a request.") : L("تظهر المعاملة هنا عند تقديم عرض.", "A transaction appears here once you send an offer.")} />
      : <>{q.error && <QueryErrorRetry error={q.error as unknown as Error} retry={() => void q.refetch()} />}{table}{cards}</>}
    <BoardPager page={page} pages={pages} total={total} onPage={setPage} busy={q.isFetching} />
  </div>;
}
