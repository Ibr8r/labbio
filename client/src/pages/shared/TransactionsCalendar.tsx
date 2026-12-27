import { useMemo, useState } from "react";
import { Link } from "wouter";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { useI18n } from "@/i18n";
import { trpc } from "@/lib/trpc";
import { fmtDate } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { EmptyState, ErrorState, SkeletonRows, Tag } from "@/components/app/ui";
import type { RouterOutputs } from "../buyer/_shared";
import { openHref, useBases, type L } from "./txLabels";
import { QueryErrorRetry } from "./common";

type Ev = RouterOutputs["transaction"]["calendar"]["events"][number];

const KIND: Record<Ev["kind"], { ar: string; en: string; tone: "blue" | "amber" | "red" | "green" | "gold" | "neutral" }> = {
  offers_deadline: { ar: "آخر موعد للعروض", en: "Offers deadline", tone: "blue" },
  final_offer_deadline: { ar: "آخر موعد للعرض النهائي", en: "Final offer deadline", tone: "blue" },
  prequal_deadline: { ar: "آخر موعد للتأهيل المسبق", en: "Prequalification deadline", tone: "blue" },
  auction_start: { ar: "بدء المزاد", en: "Auction starts", tone: "gold" },
  auction_end: { ar: "نهاية المزاد", en: "Auction ends", tone: "gold" },
  site_visit: { ar: "زيارة موقع", en: "Site visit", tone: "neutral" },
  milestone_due: { ar: "استحقاق مرحلة", en: "Milestone due", tone: "amber" },
  planned_end: { ar: "الانتهاء المخطط", en: "Planned end", tone: "neutral" },
  invoice_due: { ar: "استحقاق فاتورة", en: "Invoice due", tone: "red" },
  payment_stage_due: { ar: "استحقاق دفعة", en: "Payment due", tone: "red" },
  maintenance_visit: { ar: "زيارة صيانة", en: "Maintenance visit", tone: "green" },
  warranty_end: { ar: "نهاية الضمان", en: "Warranty ends", tone: "green" },
};
const kindText = (L: L, k: Ev["kind"]) => L(KIND[k].ar, KIND[k].en);

/** A phone lists at most this many dates per day; the rest are counted. */
const AGENDA_PER_DAY = 8;
// the same day key as the server's dayCounts: the local calendar date
const dayKey = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const startOfMonth = (d: Date) => new Date(d.getFullYear(), d.getMonth(), 1);

/**
 * «معاملاتي» as a calendar (Phase 4, §18.5): the dates of the account's transactions, from the data only — offers and
 * final-offer deadlines, auctions, booked site visits, milestones, planned ends, invoices and payments due, maintenance
 * visits, warranty ends. The server decides what this account may see (the same rules as the list); no amounts.
 * Six weeks around the month shown; a list of the days on a phone.
 */
export function TransactionsCalendar({ account }: { account: string | null }) {
  const { L, locale } = useI18n();
  const { base } = useBases();
  const [month, setMonth] = useState(() => startOfMonth(new Date()));
  // the grid starts on the week's first day (Saturday in Arabic, Monday in English) and shows six weeks
  const firstDay = locale === "ar" ? 6 : 1;
  const gridStart = useMemo(() => { const d = new Date(month); d.setDate(1 - ((d.getDay() - firstDay + 7) % 7)); return d; }, [month, firstDay]);
  const gridEnd = useMemo(() => { const d = new Date(gridStart); d.setDate(d.getDate() + 42); return d; }, [gridStart]);
  const q = trpc.transaction.calendar.useQuery({ account: account!, from: gridStart, to: gridEnd, tzOffset: gridStart.getTimezoneOffset() }, { enabled: Boolean(account), retry: 1, placeholderData: (prev) => prev });
  const events = q.data?.events ?? [];
  const byDay = useMemo(() => { const m = new Map<string, Ev[]>(); for (const e of events) { const k = dayKey(new Date(e.at)); const l = m.get(k); if (l) l.push(e); else m.set(k, [e]); } return m; }, [events]);
  const today = dayKey(new Date());
  const days = Array.from({ length: 42 }, (_, i) => { const d = new Date(gridStart); d.setDate(d.getDate() + i); return d; });
  const weekdays = days.slice(0, 7).map((d) => new Intl.DateTimeFormat(locale === "ar" ? "ar-AE" : "en-GB", { weekday: "short" }).format(d));
  const monthTitle = new Intl.DateTimeFormat(locale === "ar" ? "ar-AE" : "en-GB", { month: "long", year: "numeric" }).format(month);
  const move = (n: number) => setMonth((m) => new Date(m.getFullYear(), m.getMonth() + n, 1));
  const href = (e: Ev) => e.kind === "invoice_due" && e.refId ? `${base}/invoices/${e.refId}`
    : e.projectId ? `${base}/projects/${e.projectId}${e.kind === "payment_stage_due" ? "?tab=payments" : e.kind === "invoice_due" ? "?tab=billing" : ""}`
    : openHref({ viewer: e.viewer, requestId: e.requestId, groupCode: e.groupCode, parts: [] }, base);
  const line = (e: Ev, compact: boolean) => <Link key={`${e.kind}-${e.refId ?? e.projectId ?? e.requestId}-${e.at}`} href={href(e)} className={compact ? "block truncate rounded px-1 py-0.5 text-[11px] hover:bg-muted" : "flex items-start justify-between gap-2 rounded-md px-2 py-2 text-sm hover:bg-muted"} title={`${kindText(L, e.kind)} — ${e.title}`} data-testid="tx-cal-event" data-kind={e.kind}>
    {compact ? <><span className={e.overdue ? "font-semibold text-destructive" : "font-medium"}>{kindText(L, e.kind)}</span> <span className="num text-muted-foreground" dir="ltr">{e.projectNo ?? e.requestNo}</span></>
      : <><span className="min-w-0"><span className="block font-medium">{kindText(L, e.kind)}{e.label && <span className="font-normal text-muted-foreground"> · {e.label}</span>}</span><span className="block truncate text-xs text-muted-foreground"><span className="num" dir="ltr">{e.ref ?? e.projectNo ?? e.requestNo}</span> · {e.title}</span></span>
        <span className="flex shrink-0 flex-col items-end gap-1 text-xs text-muted-foreground">{fmtDate(e.at, locale, e.kind === "auction_start" || e.kind === "auction_end" || e.kind === "site_visit")}{e.overdue && <Tag tone="red">{L("متأخر", "Overdue")}</Tag>}</span></>}
  </Link>;

  return <div className="space-y-3" data-testid="tx-calendar">
    <div className="flex items-center justify-between gap-2">
      <div className="flex items-center gap-1">
        <Button variant="outline" size="sm" className="h-8 px-2" onClick={() => move(-1)} aria-label={L("الشهر السابق", "Previous month")}><ChevronRight className="size-4 ltr:rotate-180" aria-hidden /></Button>
        <Button variant="outline" size="sm" className="h-8 px-2" onClick={() => move(1)} aria-label={L("الشهر التالي", "Next month")}><ChevronLeft className="size-4 ltr:rotate-180" aria-hidden /></Button>
        <Button variant="ghost" size="sm" className="h-8" onClick={() => setMonth(startOfMonth(new Date()))}>{L("اليوم", "Today")}</Button>
      </div>
      <h3 className="text-base font-semibold" data-testid="tx-cal-month">{monthTitle}</h3>
    </div>
    {q.isLoading ? <SkeletonRows rows={5} /> : q.error && !q.data ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : <>
      {q.error && <QueryErrorRetry error={q.error as unknown as Error} retry={() => void q.refetch()} />}
      {/* the month grid on wide screens */}
      <div className="surface hidden overflow-hidden md:block">
        <div className="grid grid-cols-7 border-b border-border bg-muted/60 text-center text-xs font-semibold text-muted-foreground">{weekdays.map((w, i) => <div key={i} className="py-2">{w}</div>)}</div>
        <div className="grid grid-cols-7">{days.map((d, i) => {
          const list = byDay.get(dayKey(d)) ?? [];
          const n = q.data?.dayCounts[dayKey(d)] ?? list.length;
          const out = d.getMonth() !== month.getMonth();
          return <div key={i} className={`min-h-[6.5rem] border-b border-border p-1 ltr:border-r rtl:border-l ${out ? "bg-muted/25 text-muted-foreground" : ""}`} data-testid="tx-cal-day">
            <div className={`mb-0.5 text-xs ${dayKey(d) === today ? "inline-grid size-5 place-items-center rounded-full bg-teal font-semibold text-white" : ""}`}>{d.getDate()}</div>
            {list.slice(0, 3).map((e) => line(e, true))}
            {n > Math.min(3, list.length) && <p className="px-1 text-[11px] text-muted-foreground" data-testid="tx-cal-more">{L(`+${n - Math.min(3, list.length)} أخرى`, `+${n - Math.min(3, list.length)} more`)}</p>}
          </div>;
        })}</div>
      </div>
      {/* the days with dates, as a list, on a phone (and below the grid for the dates hidden behind «+n») */}
      {!events.length ? <EmptyState title={L("لا مواعيد في هذه الفترة", "No dates in this period")} hint={L("تظهر هنا مواعيد معاملاتك: المهل، المزادات، الزيارات، المراحل، الاستحقاقات، ونهاية الضمان.", "Your transactions' dates show here: deadlines, auctions, visits, milestones, amounts due and warranty ends.")} />
        : <div className="surface divide-y divide-border md:hidden" data-testid="tx-cal-agenda">
          {[...byDay.entries()].map(([k, list]) => <section key={k} className="p-2">
            <h4 className="px-2 pb-1 text-xs font-semibold text-muted-foreground">{new Intl.DateTimeFormat(locale === "ar" ? "ar-AE" : "en-GB", { weekday: "long", day: "numeric", month: "long" }).format(new Date(list[0].at))}</h4>
            {list.slice(0, AGENDA_PER_DAY).map((e) => line(e, false))}
            {(q.data?.dayCounts[k] ?? list.length) > Math.min(AGENDA_PER_DAY, list.length) && <p className="px-2 py-1 text-xs text-muted-foreground">{L(`+${(q.data?.dayCounts[k] ?? list.length) - Math.min(AGENDA_PER_DAY, list.length)} مواعيد أخرى في هذا اليوم`, `+${(q.data?.dayCounts[k] ?? list.length) - Math.min(AGENDA_PER_DAY, list.length)} more dates this day`)}</p>}
          </section>)}
        </div>}
      {q.data?.truncated && <p className="text-xs font-medium text-[var(--st-warn-fg)]" data-testid="tx-cal-truncated">{L(`تُعرض أقرب ${q.data.events.length} من ${q.data.total} موعداً في هذه الفترة. لعرض الباقي ابحث في جدول المعاملات.`, `Showing the first ${q.data.events.length} of ${q.data.total} dates in this period. Search the transactions table for the rest.`)}</p>}
      <p className="text-xs text-muted-foreground">{L("المواعيد من بيانات معاملاتك نفسها، ولا تُعرض المبالغ هنا.", "The dates come from your transactions' own records; no amounts are shown here.")}</p>
    </>}
  </div>;
}
