import { useMemo, useState } from "react";
import { Link } from "wouter";
import { BarChart3, ClipboardList, FileText, PiggyBank, TrendingDown, TrendingUp, Wallet } from "lucide-react";
import { monthOf, monthRange, monthsEnding } from "@shared/spendMonth";
import { useI18n } from "@/i18n";
import { trpc } from "@/lib/trpc";
import { fmtDate } from "@/lib/format";
import { DataTable, type Column } from "@/components/app/DataTable";
import { EmptyState, ErrorState, Money, Note, Num, PageSkeleton, Section, SimpleSelect, StatCard } from "@/components/app/ui";
import { CompanyHeader, useOrg } from "./_shared";
import type { RouterOutputs } from "@/pages/buyer/_shared";

type Report = RouterOutputs["spend"]["monthly"];
type Bucket = Report["byCategory"][number];
type AwardRow = Report["awards"][number];

function monthLabel(key: string, locale: string, short = false) {
  const mid = new Date(monthRange(key).start.getTime() + 10 * 86400_000);
  return new Intl.DateTimeFormat(locale === "ar" ? "ar-AE-u-nu-latn" : "en-GB", { month: short ? "short" : "long", year: short ? "2-digit" : "numeric", timeZone: "Asia/Dubai" }).format(mid);
}

/** Monthly spend for a buyer company: awarded, invoiced, paid, savings, and where the money went. */
export default function CompanyReports() {
  const { L, locale } = useI18n();
  const { orgId } = useOrg();
  const current = monthOf(new Date());
  const [month, setMonth] = useState(current);
  const options = useMemo(() => monthsEnding(current, 12).reverse().map((m) => ({ value: m, label: monthLabel(m, locale) })), [current, locale]);
  const q = trpc.spend.monthly.useQuery({ orgId, month }, { enabled: Boolean(orgId), retry: false });
  const header = <CompanyHeader title={L("تقرير الإنفاق الشهري", "Monthly spend report")} subtitle={L("ما رُسّي وفُوتر ودُفع خلال الشهر بتوقيت الإمارات، وأين ذهب الإنفاق، وكم وفّرت المنافسة.", "What was awarded, invoiced and paid in the month (UAE time), where it went, and what competition saved.")} actions={<div className="w-52"><SimpleSelect ariaLabel={L("الشهر", "Month")} value={month} onChange={setMonth} options={options} /></div>} />;
  if (!orgId) return <>{header}<EmptyState title={L("اختر شركة", "Choose an organization")} /></>;
  if (q.isLoading) return <>{header}<PageSkeleton /></>;
  if (q.error) {
    if (q.error.data?.code === "FORBIDDEN") return <>{header}<Note tone="info">{L("دورك في هذه الشركة (موظف) لا يتيح عرض التقارير المالية. يمكن لمالك الشركة أو مديرها تغيير دورك.", "Your role in this organization (employee) does not include financial reports. The owner or a manager can change your role.")}</Note></>;
    return <>{header}<ErrorState error={q.error} onRetry={() => void q.refetch()} /></>;
  }
  const r = q.data!;
  const t = r.totals;
  const up = t.awardedChangePct != null && t.awardedChangePct > 0;
  const max = Math.max(1, ...r.trend.map((m) => Math.max(m.awarded, m.invoiced, m.paid)));
  const awardCols: Column<AwardRow>[] = [
    { key: "req", header: L("الطلب", "Request"), cell: (a) => <Link href={`/company/requests/${a.requestId}`} className="font-medium hover:text-teal">{a.title}<span className="block text-xs text-muted-foreground"><Num>{a.requestNo}</Num></span><span className="mt-1 block text-xs sm:hidden">{locale === "ar" ? a.providerAr : a.providerEn} · <Money value={String(a.amount)} /></span></Link>, csv: (a) => `${a.requestNo} ${a.title}`, searchValue: (a) => `${a.requestNo} ${a.title}` },
    { key: "provider", header: L("المزود", "Provider"), cell: (a) => (locale === "ar" ? a.providerAr : a.providerEn), csv: (a) => (locale === "ar" ? a.providerAr : a.providerEn) },
    { key: "cat", header: L("الخدمة", "Service"), cell: (a) => (locale === "ar" ? a.categoryAr : a.categoryEn) ?? "—", csv: (a) => (locale === "ar" ? a.categoryAr : a.categoryEn) ?? "", hideOnMobile: true },
    { key: "branch", header: L("الفرع", "Branch"), cell: (a) => a.branch ?? "—", csv: (a) => a.branch ?? "", hideOnMobile: true },
    { key: "cc", header: L("مركز التكلفة", "Cost center"), cell: (a) => a.costCenter ?? "—", csv: (a) => a.costCenter ?? "", hideOnMobile: true },
    { key: "ref", header: L("المرجع الداخلي", "Internal ref."), cell: (a) => a.internalRef ? <span className="num" dir="ltr">{a.internalRef}</span> : "—", csv: (a) => a.internalRef ?? "", hideOnMobile: true },
    { key: "date", header: L("تاريخ الترسية", "Awarded on"), cell: (a) => <span className="whitespace-nowrap">{fmtDate(a.date, locale)}</span>, csv: (a) => new Date(a.date).toISOString().slice(0, 10), sortValue: (a) => new Date(a.date).getTime(), hideOnMobile: true },
    { key: "amount", header: L("المبلغ", "Amount"), cell: (a) => <Money value={String(a.amount)} />, csv: (a) => a.amount, sortValue: (a) => a.amount },
  ];
  const empty = t.awards === 0 && t.invoiced === 0 && t.paid === 0;
  return <div className="space-y-6" data-testid="spend-report">
    {header}
    <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
      <StatCard label={L("المُرسّى هذا الشهر", "Awarded this month")} value={<span data-testid="spend-awarded"><Money value={String(t.awarded)} /></span>} hint={<>{<Num>{t.awards}</Num>} {L("ترسية", "awards")}{t.awardedChangePct != null && <> · <span className={up ? "text-amber-700 dark:text-amber-300" : "text-teal-700 dark:text-teal-300"}>{up ? <TrendingUp className="inline size-3.5" aria-hidden /> : <TrendingDown className="inline size-3.5" aria-hidden />} <Num>{`${Math.abs(t.awardedChangePct)}%`}</Num> {L("عن الشهر السابق", "vs last month")}</span></>}</>} icon={<BarChart3 className="size-5" aria-hidden />} tone="teal" />
      <StatCard label={L("المُفوتر", "Invoiced")} value={<Money value={String(t.invoiced)} />} hint={L("فواتير ومطالبات صادرة خلال الشهر", "Invoices and claims issued in the month")} icon={<FileText className="size-5" aria-hidden />} />
      <StatCard label={L("المدفوع (مؤكد)", "Paid (confirmed)")} value={<Money value={String(t.paid)} />} hint={L("دفعات أكّدها الطرف الآخر، دون المستردة", "Confirmed by the other party, excluding refunded")} icon={<Wallet className="size-5" aria-hidden />} />
      <StatCard label={L("مستحق غير مدفوع الآن", "Outstanding now")} value={<Money value={String(t.outstanding)} />} hint={t.overdueInvoices ? <span className="text-destructive"><Num>{t.overdueInvoices}</Num> {L("فاتورة متأخرة", "overdue")}</span> : L("كل الفواتير المفتوحة حتى اليوم", "All open invoices as of today")} icon={<ClipboardList className="size-5" aria-hidden />} tone={t.overdueInvoices ? "danger" : "default"} />
    </div>

    {empty ? <EmptyState title={L(`لا إنفاق مسجّل في ${monthLabel(month, locale)}`, `No spend recorded in ${monthLabel(month, locale)}`)} hint={<>{t.requestsPosted ? L(`نُشر ${t.requestsPosted} طلب هذا الشهر ولم تُرسَ بعد.`, `${t.requestsPosted} request(s) posted this month, not awarded yet.`) : L("اختر شهراً آخر أو انشر طلباً.", "Pick another month or post a request.")}</>} /> : <>
      <Section title={L("ما وفّرته المنافسة", "What competition saved")} description={L("محسوب من ترسيات هذا الشهر فقط، مقارنة بالميزانية المعلنة وبمتوسط العروض المستلمة.", "From this month's awards only, against the stated budget and the average of the offers received.")}>
        <dl className="grid gap-4 sm:grid-cols-3" data-testid="spend-savings">
          <div><dt className="flex items-center gap-1.5 text-sm text-muted-foreground"><PiggyBank className="size-4" aria-hidden />{L("أقل من الميزانية", "Under budget")}</dt><dd className="mt-1 text-xl font-bold"><Money value={String(r.savings.savedVsBudget)} /></dd><dd className="text-xs text-muted-foreground"><Num>{r.savings.withBudget}</Num> {L("طلب بميزانية معلنة", "with a stated budget")}</dd></div>
          <div><dt className="text-sm text-muted-foreground">{L("أقل من متوسط العروض", "Under the average offer")}</dt><dd className="mt-1 text-xl font-bold"><Money value={String(r.savings.savedVsAverage)} /></dd><dd className="text-xs text-muted-foreground"><Num>{r.savings.withCompetition}</Num> {L("طلب بعرضين أو أكثر", "with 2+ offers")}</dd></div>
          <div><dt className="text-sm text-muted-foreground">{L("متوسط العروض لكل طلب", "Offers per request")}</dt><dd className="mt-1 text-xl font-bold"><Num>{r.savings.offersPerRequest}</Num></dd><dd className="text-xs text-muted-foreground"><Num>{t.requestsPosted}</Num> {L("طلب نُشر هذا الشهر", "requests posted this month")}</dd></div>
        </dl>
      </Section>
      <div className="grid gap-6 lg:grid-cols-2">
        <Section title={L("حسب الخدمة", "By service")}><BucketList items={r.byCategory} /></Section>
        <Section title={L("حسب المزود", "By provider")} description={L("أسماء المزودين المُرسّى عليهم فقط، بعد كشف الهوية.", "Awarded providers only, after identities are revealed.")}><BucketList items={r.byProvider} /></Section>
        <Section title={L("حسب الفرع", "By branch")}><BucketList items={r.byBranch} /></Section>
        <Section title={L("حسب مركز التكلفة", "By cost center")}><BucketList items={r.byCostCenter} /></Section>
        <Section title={L("حسب مقدّم الطلب", "By requester")}><BucketList items={r.byRequester} /></Section>
      </div>
      <Section title={L("ترسيات الشهر", "This month's awards")}><DataTable data={r.awards} columns={awardCols} rowKey={(a) => a.awardNo} exportName={`spend-awards-${month}`} /></Section>
    </>}

    <Section title={L("آخر 12 شهراً", "Last 12 months")} description={L("المُرسّى والمُفوتر والمدفوع لكل شهر (درهم).", "Awarded, invoiced and paid per month (AED).")}>
      <div className="space-y-2" data-testid="spend-trend">{r.trend.map((m) => <button type="button" key={m.month} onClick={() => setMonth(m.month)} className={`grid w-full grid-cols-[4.5rem_1fr] items-center gap-3 rounded-md px-1 py-0.5 text-start text-xs hover:bg-muted/50 ${m.month === month ? "bg-muted" : ""}`} aria-label={monthLabel(m.month, locale)}>
        <span className="text-muted-foreground">{monthLabel(m.month, locale, true)}</span>
        <span className="space-y-0.5">{[{ v: m.awarded, c: "bg-teal" }, { v: m.invoiced, c: "bg-navy/60 dark:bg-white/50" }, { v: m.paid, c: "bg-gold" }].map((x, i) => <span key={i} className="flex items-center gap-2"><span className={`block h-1.5 rounded ${x.c}`} style={{ width: `${Math.max(x.v ? 2 : 0, (x.v / max) * 85)}%` }} />{x.v > 0 && i === 0 && <Money value={String(x.v)} className="text-[11px]" />}</span>)}</span>
      </button>)}</div>
      <p className="mt-3 flex flex-wrap gap-4 text-xs text-muted-foreground"><span className="flex items-center gap-1.5"><span className="size-2 rounded bg-teal" />{L("مُرسّى", "Awarded")}</span><span className="flex items-center gap-1.5"><span className="size-2 rounded bg-navy/60 dark:bg-white/50" />{L("مُفوتر", "Invoiced")}</span><span className="flex items-center gap-1.5"><span className="size-2 rounded bg-gold" />{L("مدفوع", "Paid")}</span></p>
    </Section>
    {r.otherCurrencyAwards > 0 && <Note tone="info">{L(`${r.otherCurrencyAwards} ترسية بعملة غير الدرهم لم تُجمع مع الأرقام أعلاه.`, `${r.otherCurrencyAwards} award(s) in another currency are not added to the figures above.`)}</Note>}
    <Note tone="legal">{L("التقرير من سجلات المنصة: الترسيات والفواتير والدفعات المؤكدة. labbio لا تحتفظ بالأموال ولا تصدر فواتير ضريبية.", "Built from platform records: awards, invoices and confirmed payments. labbio holds no funds and issues no tax invoices.")}</Note>
  </div>;
}

function BucketList({ items }: { items: Bucket[] }) {
  const { locale } = useI18n();
  return <ul className="space-y-3" data-testid="spend-bucket">{items.map((b) => <li key={b.key} className="text-sm">
    <div className="flex items-baseline justify-between gap-3"><span className="min-w-0 truncate font-medium">{locale === "ar" ? b.nameAr : b.nameEn}</span><span className="shrink-0 whitespace-nowrap"><Money value={String(b.amount)} /> <span className="text-xs text-muted-foreground">· <Num>{`${b.share}%`}</Num></span></span></div>
    <div className="mt-1 h-1.5 rounded bg-muted"><div className="h-1.5 rounded bg-teal" style={{ width: `${b.share}%` }} /></div>
  </li>)}</ul>;
}
