import { useEffect, useMemo, useState } from "react";
import { ArrowDownRight, ArrowRight, ArrowUpRight, BarChart3, ClipboardCheck, Database, Info, MapPin, RefreshCw, Tag as TagIcon, TrendingUp } from "lucide-react";
import { CartesianGrid, Line, LineChart, XAxis, YAxis } from "recharts";
import { toast } from "sonner";
import { useI18n } from "@/i18n";
import { trpc } from "@/lib/trpc";
import { errMsg, fmtDateTime, fmtNum } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { ChartContainer, ChartTooltip, ChartTooltipContent, type ChartConfig } from "@/components/ui/chart";
import { ErrorState, Note, Num, PageHeader, PageSkeleton, Section, SimpleSelect, StatCard, Tag } from "@/components/app/ui";
import { useProviderCatalog } from "../provider/_shared";
import { CapGate, compactTime, useCan } from "./_shared";

type Dataset = "live" | "demo";
type Series = "offer" | "award";
type PeriodKind = "month" | "quarter" | "year";
type Cell = {
  id: string; dataset: Dataset; series: Series; categoryId: string; kind: "service" | "supply" | "rental" | "maintenance"; basis: "unit" | "lump" | "rental_period"; unit: string | null;
  emirateCode: string | null; buyerType: "all" | "individual" | "business"; periodKind: PeriodKind; period: string;
  n: number; providers: number; buyers: number; topShare: number; p05: number | null; p25: number | null; p50: number | null; p75: number | null; p95: number | null;
  trimmedMean: number | null; cv: number | null; confidence: "high" | "medium" | "hidden"; suppressedReason: string | null; builtAt: string | Date;
};

const UNIT: Record<string, [string, string]> = {
  m2: ["م²", "m²"], m: ["متر", "m"], m3: ["م³", "m³"], kg: ["كجم", "kg"], l: ["لتر", "L"], piece: ["قطعة", "piece"], hour: ["ساعة", "hour"], day: ["يوم", "day"],
  week: ["أسبوع", "week"], month: ["شهر", "month"], visit: ["زيارة", "visit"], trip: ["رحلة", "trip"], set: ["مجموعة", "set"],
};

/** Market index (phase 1): staff-only view of the internal index, its exclusions, settings and build log. */
export default function MarketIndex() {
  return <CapGate cap="reports.view"><MarketIndexPage /></CapGate>;
}

function MarketIndexPage() {
  const { L, locale: lang } = useI18n();
  const catalog = useProviderCatalog();
  const canManage = useCan("settings.manage");
  const ov = trpc.market.overview.useQuery();
  const [dataset, setDataset] = useState<Dataset | null>(null);
  const [series, setSeries] = useState<Series>("award");
  const [periodKind, setPeriodKind] = useState<PeriodKind>("quarter");
  const [period, setPeriod] = useState<string>("");
  const [emirate, setEmirate] = useState<string>("ALL");
  const [shown, setShown] = useState<"all" | "shown" | "hidden">("all");
  const [picked, setPicked] = useState<Cell | null>(null);

  // the demo database holds demo data only: start there, and keep the two datasets apart everywhere
  useEffect(() => { if (ov.data && dataset === null) setDataset(ov.data.demoDatabase ? "demo" : "live"); }, [ov.data, dataset]);
  const ds = dataset ?? "live";
  const cells = trpc.market.cells.useQuery({ dataset: ds, series, periodKind, period: period || undefined, emirateCode: emirate === "ALL" ? null : emirate, shown, limit: 300 }, { enabled: dataset !== null });
  useEffect(() => { setPicked(null); }, [ds, series, periodKind, period, emirate]);
  useEffect(() => { if (cells.data?.periods.length && period && !cells.data.periods.includes(period)) setPeriod(""); }, [cells.data, period]);

  const utils = trpc.useUtils();
  const rebuild = trpc.market.rebuild.useMutation({
    onSuccess: (r) => {
      if (r.status === "ok") toast.success(L(`اكتمل البناء: ${r.cellsBuilt} خلية، منها ${r.cellsPublished} تحقق حدود النشر`, `Build finished: ${r.cellsBuilt} cells, ${r.cellsPublished} meet the publication thresholds`));
      else if (r.status === "skipped") toast.info(L("يوجد بناء قيد التشغيل الآن؛ لا يُسمح ببناءين في الوقت نفسه", "A build is already running; two builds never run at the same time"));
      else toast.error(L("فشل البناء، وبقيت آخر نتائج سليمة كما هي", "The build failed; the last good results are kept"));
      void utils.market.invalidate();
    },
    onError: (e) => toast.error(errMsg(e)),
  });

  if (ov.isLoading) return <PageSkeleton />;
  if (ov.error) return <ErrorState error={ov.error} onRetry={() => void ov.refetch()} />;
  const o = ov.data!;
  const last = o.lastBuild;
  const counts = o.byDataset[ds];
  const detail = (last?.detail ?? null) as null | { excluded?: Record<string, number>; hidden?: Record<string, number>; eligibleByDataset?: Record<string, number> };
  const excludedTotal = Object.values(detail?.excluded ?? {}).reduce((a, b) => a + b, 0);
  const time = (v: string | Date | null | undefined) => fmtDateTime(v ?? null, lang);

  return (
    <div className="space-y-6" data-testid="market-index">
      <PageHeader
        title={<span className="inline-flex items-center gap-2"><span className="grid size-10 place-items-center rounded-lg bg-teal/10 text-teal-600"><BarChart3 className="size-5" /></span>{L("مؤشر السوق", "Market index")}</span>}
        subtitle={L("المرحلة الأولى: مؤشر داخلي لموظفي الإدارة فقط. لا يُعرض أي رقم للمشترين أو الشركات أو المزوّدين أو التجار.", "Phase 1: an internal index for staff only. No figure is shown to buyers, companies, providers or merchants.")}
        actions={canManage ? <Button onClick={() => rebuild.mutate()} disabled={rebuild.isPending} data-testid="mi-rebuild"><RefreshCw className={`size-4 ${rebuild.isPending ? "animate-spin" : ""}`} />{L("بناء الآن", "Build now")}</Button> : undefined}
      />

      <div className="flex flex-wrap items-center gap-2 text-sm">
        {ds === "demo" ? <Tag tone="gold" className="text-sm" data-testid="mi-demo-badge">{L("بيانات تجريبية — ليست سوقاً حقيقية", "Demo data — not a real market")}</Tag> : <Tag tone="teal" className="text-sm">{L("بيانات حقيقية", "Real data")}</Tag>}
        <Tag tone="neutral">{o.userFlag ? L("النشر للمستخدمين: مفعّل", "Shown to users: on") : L("النشر للمستخدمين: معطّل", "Shown to users: off")}</Tag>
        <span className="text-muted-foreground">{L("آخر تحديث:", "Last update:")} <Num>{time(o.lastOk?.finishedAt)}</Num></span>
        <span className="text-muted-foreground">· {L(`البناء اليومي ${o.settings.buildEnabled ? "مفعّل" : "متوقف"} الساعة ${o.buildHourUae}:00 بتوقيت الإمارات`, `Daily build ${o.settings.buildEnabled ? "on" : "off"} at ${o.buildHourUae}:00 UAE time`)}</span>
      </div>

      {last?.status === "failed" && <Note tone="warn" title={L("فشل آخر بناء", "The last build failed")}>{L("بقيت نتائج آخر بناء سليم كما هي. السبب:", "The last good build is kept. Reason:")} <span dir="ltr" className="font-mono text-xs">{last.error}</span></Note>}

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard label={L("خلايا تحقق حدود النشر", "Cells meeting the thresholds")} value={fmtNum(counts.high + counts.medium)} icon={<ClipboardCheck className="size-4" />} tone="teal" hint={L(`عالية الموثوقية: ${counts.high}`, `High confidence: ${counts.high}`)} />
        <StatCard label={L("خلايا غير كافية (مخفية)", "Cells below the thresholds (hidden)")} value={fmtNum(counts.hidden)} icon={<Info className="size-4" />} />
        <StatCard label={L("بنود مؤهلة في آخر بناء", "Eligible lines in the last build")} value={fmtNum(detail?.eligibleByDataset?.[ds] ?? 0)} icon={<Database className="size-4" />} hint={L(`من ${fmtNum(last?.linesRead ?? 0)} بنداً مقروءاً`, `of ${fmtNum(last?.linesRead ?? 0)} lines read`)} />
        <StatCard label={L("بنود مستبعدة", "Lines left out")} value={fmtNum(excludedTotal)} icon={<TagIcon className="size-4" />} hint={last?.durationMs != null ? L(`مدة البناء ${fmtNum(last.durationMs)} مللي ثانية`, `Build took ${fmtNum(last.durationMs)} ms`) : undefined} />
      </div>

      <Section title={L("الخلايا", "Cells")} description={L("الخلية = تصنيف × نوع المعاملة × أساس التسعير × الوحدة × الإمارة × الفترة. الأسعار صافية قبل الضريبة وبعد خصم البند ودون النقل والتركيب، ومقرّبة.", "A cell = category × transaction kind × pricing basis × unit × emirate × period. Prices are net of VAT, after the line discount, without transport and installation, and rounded.")}>
        <div className="mb-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-6" data-testid="mi-filters">
          <Filter label={L("البيانات", "Data")}><SimpleSelect value={ds} onChange={(v) => setDataset(v as Dataset)} ariaLabel={L("البيانات", "Data")} options={[{ value: "live", label: L("حقيقية", "Real") }, { value: "demo", label: L("تجريبية", "Demo") }]} /></Filter>
          <Filter label={L("السلسلة", "Series")}><SimpleSelect value={series} onChange={(v) => setSeries(v as Series)} ariaLabel={L("السلسلة", "Series")} options={[{ value: "award", label: L("ترسيات بعد توقيع العقد", "Awards after signing") }, { value: "offer", label: L("عروض بعد إغلاق الطلب", "Offers after closing") }]} /></Filter>
          <Filter label={L("نوع الفترة", "Period type")}><SimpleSelect value={periodKind} onChange={(v) => { setPeriodKind(v as PeriodKind); setPeriod(""); }} ariaLabel={L("نوع الفترة", "Period type")} options={[{ value: "month", label: L("شهر", "Month") }, { value: "quarter", label: L("ربع سنة", "Quarter") }, { value: "year", label: L("سنة", "Year") }]} /></Filter>
          <Filter label={L("الفترة", "Period")}><SimpleSelect value={period || "ANY"} onChange={(v) => setPeriod(v === "ANY" ? "" : v)} ariaLabel={L("الفترة", "Period")} options={[{ value: "ANY", label: L("كل الفترات", "All periods") }, ...(cells.data?.periods ?? []).map((p) => ({ value: p, label: p }))]} /></Filter>
          <Filter label={L("الإمارة", "Emirate")}><SimpleSelect value={emirate} onChange={setEmirate} ariaLabel={L("الإمارة", "Emirate")} options={[{ value: "ALL", label: L("جميع الإمارات", "All emirates") }, ...catalog.emirates.map((e) => ({ value: e.code, label: lang === "ar" ? e.nameAr : e.nameEn }))]} /></Filter>
          <Filter label={L("العرض", "Show")}><SimpleSelect value={shown} onChange={(v) => setShown(v as "all")} ariaLabel={L("العرض", "Show")} options={[{ value: "all", label: L("الكل", "All") }, { value: "shown", label: L("تحقق الحدود", "Meet thresholds") }, { value: "hidden", label: L("غير كافية", "Not enough") }]} /></Filter>
        </div>

        {cells.isError ? <ErrorState error={cells.error} onRetry={() => void cells.refetch()} /> : !cells.data ? <div className="h-40 animate-pulse rounded-md bg-muted" /> : cells.data.cells.length === 0 ? (
          <Note>{last ? L("لا توجد خلايا بهذه المرشحات في آخر بناء.", "No cells match these filters in the last build.") : L("لم يُبنَ المؤشر بعد. يبدأ البناء اليومي الساعة 3:00 فجراً بتوقيت الإمارات، أو اضغط «بناء الآن».", "The index has not been built yet. The daily build starts at 03:00 UAE time, or press «Build now».")}</Note>
        ) : (
          <div className="overflow-x-auto rounded-lg border border-border">
            <table className="w-full min-w-[860px] text-sm" data-testid="mi-cells">
              <thead className="bg-muted/50 text-xs text-muted-foreground">
                <tr>
                  <th className="px-3 py-2 text-start font-medium">{L("التصنيف", "Category")}</th>
                  <th className="px-3 py-2 text-start font-medium">{L("الأساس", "Basis")}</th>
                  <th className="px-3 py-2 text-start font-medium">{L("الإمارة · الفترة", "Emirate · period")}</th>
                  <th className="px-3 py-2 text-end font-medium">{L("المعاملات", "Transactions")}</th>
                  <th className="px-3 py-2 text-end font-medium">{L("مزوّدون / مشترون مستقلون", "Independent providers / buyers")}</th>
                  <th className="px-3 py-2 text-end font-medium">{L("أكبر حصة", "Top share")}</th>
                  <th className="px-3 py-2 text-end font-medium">{L("السعر الوسيط", "Median price")}</th>
                  <th className="px-3 py-2 text-start font-medium">{L("الحالة", "State")}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {cells.data.cells.map((c) => (
                  <tr key={c.id} className={`cursor-pointer hover:bg-muted/40 ${picked?.id === c.id ? "bg-teal/5" : ""}`} onClick={() => setPicked(c as Cell)} data-testid="mi-cell" data-confidence={c.confidence}>
                    <td className="px-3 py-2"><span className="font-medium">{catalog.categoryName(c.categoryId)}</span><span className="block text-xs text-muted-foreground">{kindLabel(c.kind, L)}{c.buyerType !== "all" ? ` · ${c.buyerType === "business" ? L("شركات", "Businesses") : L("أفراد", "Individuals")}` : ""}</span></td>
                    <td className="px-3 py-2 text-xs">{basisLabel(c.basis, c.unit, L, lang)}</td>
                    <td className="px-3 py-2 text-xs">{c.emirateCode ? catalog.regionName(c.emirateCode) : L("جميع الإمارات", "All emirates")} · <Num>{c.period}</Num></td>
                    <td className="px-3 py-2 text-end"><Num>{c.n}</Num></td>
                    <td className="px-3 py-2 text-end"><Num>{c.providers} / {c.buyers}</Num></td>
                    <td className="px-3 py-2 text-end"><Num>{Math.round(c.topShare * 100)}%</Num></td>
                    <td className="px-3 py-2 text-end">{c.p50 === null ? <span className="text-xs text-muted-foreground">{L("لا تُعرض قيمة", "No value shown")}</span> : <Num>{fmtNum(c.p50)} AED</Num>}</td>
                    <td className="px-3 py-2"><ConfidenceTag c={c as Cell} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Section>

      {picked && <CellDetail cell={picked} onClose={() => setPicked(null)} />}

      <div className="grid gap-6 lg:grid-cols-2">
        <Section title={L("لماذا استُبعدت بنود", "Why lines were left out")} description={L("من آخر بناء، لكل سبب عدد البنود.", "From the last build: lines per reason.")}>
          <ReasonList data={detail?.excluded ?? {}} labels={EXCLUDE_LABELS} testId="mi-excluded" />
        </Section>
        <Section title={L("لماذا لا تكفي خلايا", "Why cells are not enough")} description={L(`الحد الأدنى المعتمد: ${o.settings.thresholds.minN} معاملة، ${o.settings.thresholds.minProviders} مزوّدين مستقلين، ${o.settings.thresholds.minBuyers} مشترين مستقلين، وحصة مزوّد واحد لا تتجاوز ${Math.round(o.settings.thresholds.maxShare * 100)}%.`, `Approved minimum: ${o.settings.thresholds.minN} transactions, ${o.settings.thresholds.minProviders} independent providers, ${o.settings.thresholds.minBuyers} independent buyers, no provider above ${Math.round(o.settings.thresholds.maxShare * 100)}%.`)}>
          <ReasonList data={ov.data?.hiddenByDataset?.[ds] ?? {}} labels={HIDDEN_LABELS} testId="mi-hidden" />
        </Section>
      </div>

      <Exclusions canManage={canManage} />
      <SettingsForm canManage={canManage} />
      <BuildLog time={time} />
    </div>
  );
}

function Filter({ label, children }: { label: string; children: React.ReactNode }) {
  return <label className="block text-xs font-medium text-muted-foreground"><span className="mb-1 block">{label}</span>{children}</label>;
}

function kindLabel(k: Cell["kind"], L: (a: string, b: string) => string) {
  return k === "supply" ? L("توريد", "Supply") : k === "rental" ? L("إيجار", "Rental") : k === "maintenance" ? L("صيانة دورية", "Maintenance") : L("خدمة", "Service");
}
function unitLabel(u: string | null, lang: string) {
  if (!u) return "";
  return u.split("/").map((p) => (UNIT[p] ? UNIT[p][lang === "ar" ? 0 : 1] : p)).join("/");
}
function basisLabel(b: Cell["basis"], unit: string | null, L: (a: string, b: string) => string, lang: string) {
  if (b === "lump") return L("مبلغ مقطوع للبند", "Lump sum per line");
  if (b === "rental_period") return L(`لكل ${unitLabel(unit, lang)}`, `Per ${unitLabel(unit, lang)}`);
  return L(`لكل ${unitLabel(unit, lang)}`, `Per ${unitLabel(unit, lang)}`);
}

function ConfidenceTag({ c }: { c: Pick<Cell, "confidence" | "suppressedReason"> }) {
  const { L } = useI18n();
  if (c.confidence === "high") return <Tag tone="green">{L("موثوقية عالية", "High confidence")}</Tag>;
  if (c.confidence === "medium") return <Tag tone="teal">{L("بيانات كافية", "Enough data")}</Tag>;
  const [ar, en] = HIDDEN_LABELS[c.suppressedReason ?? ""] ?? ["غير كافية", "Not enough"];
  return <Tag tone="neutral" title={L(ar, en)}>{L(`غير كافية: ${ar}`, `Not enough: ${en}`)}</Tag>;
}

const HIDDEN_LABELS: Record<string, [string, string]> = {
  min_n: ["عدد المعاملات أقل من الحد", "Fewer transactions than the minimum"],
  min_providers: ["المزوّدون المستقلون أقل من الحد", "Fewer independent providers than the minimum"],
  min_buyers: ["المشترون المستقلون أقل من الحد", "Fewer independent buyers than the minimum"],
  dominance: ["حصة مزوّد واحد تتجاوز الحد", "One provider's share is above the limit"],
  complementary: ["إخفاء مكمّل لمنع الاستنتاج بالطرح", "Hidden so another cell cannot be worked out by subtraction"],
};
const EXCLUDE_LABELS: Record<string, [string, string]> = {
  currency: ["عملة غير الدرهم", "Currency other than AED"], no_category: ["بلا تصنيف", "No category"], no_emirate: ["بلا إمارة", "No emirate"],
  rfi: ["طلب معلومات (بلا أسعار)", "Request for information (no prices)"], group_request: ["طلب جماعي (يُعرض منفصلاً لاحقاً)", "Group request (shown separately later)"],
  not_signed: ["العقد غير موقّع بعد", "Contract not signed yet"], cancelled: ["ملغى", "Cancelled"], disputed: ["عليه نزاع", "Disputed"], credit_note: ["عليه إشعار دائن أو مرتجع", "Has a credit note or return"],
  request_open: ["الطلب ما زال مفتوحاً", "Request still open"], auction_or_tender: ["مزاد أو مناقصة (عروض)", "Auction or tender (offers)"], offer_status: ["عرض مسودة أو مسحوب", "Draft or withdrawn offer"],
  offer_excluded: ["عرض مستبعد", "Excluded offer"], alternative: ["بند بديل", "Alternative line"], suspended_account: ["حساب موقوف", "Suspended account"],
  same_party: ["المشتري والمزوّد طرف واحد", "Buyer and provider are one party"], manual: ["استبعاد يدوي موثّق", "Documented manual exclusion"],
  category_not_eligible: ["تصنيف غير مؤهل في الإعدادات", "Category not eligible in settings"], unit_unknown: ["وحدة غير معروفة", "Unknown unit"],
  rental_period_unknown: ["مدة إيجار غير معروفة", "Unknown rental period"], non_positive: ["سعر أو كمية غير صالحة", "Invalid price or quantity"], outlier: ["قيمة شاذة", "Outlier"],
};

function ReasonList({ data, labels, testId }: { data: Record<string, number>; labels: Record<string, [string, string]>; testId: string }) {
  const { L } = useI18n();
  const items = Object.entries(data).sort((a, b) => b[1] - a[1]);
  if (!items.length) return <p className="text-sm text-muted-foreground" data-testid={testId}>{L("لا شيء في آخر بناء.", "Nothing in the last build.")}</p>;
  return (
    <ul className="divide-y divide-border text-sm" data-testid={testId}>
      {items.map(([k, v]) => <li key={k} className="flex items-center justify-between gap-3 py-2"><span>{labels[k] ? L(labels[k][0], labels[k][1]) : k}</span><Num className="font-semibold">{fmtNum(v)}</Num></li>)}
    </ul>
  );
}

/* ---------------------------------------------------------------- one cell (reference design: «تفاصيل المؤشر») */

const chartConfig = { p50: { label: "Median", color: "var(--color-teal, #0f766e)" } } satisfies ChartConfig;

function CellDetail({ cell, onClose }: { cell: Cell; onClose: () => void }) {
  const { L, locale: lang } = useI18n();
  const catalog = useProviderCatalog();
  const q = trpc.market.detail.useQuery({ dataset: cell.dataset, series: cell.series, categoryId: cell.categoryId, kind: cell.kind, basis: cell.basis, unit: cell.unit, buyerType: cell.buyerType, periodKind: cell.periodKind, period: cell.period, emirateCode: cell.emirateCode });
  const c = (q.data?.cell ?? cell) as Cell;
  const trend = (q.data?.trend ?? []) as Cell[];
  const shown = trend.filter((t) => t.p50 !== null);
  const change = shown.length >= 2 ? (shown[shown.length - 1].p50! / shown[shown.length - 2].p50! - 1) : null;
  const unit = c.basis === "lump" ? "" : ` / ${unitLabel(c.unit, lang)}`;
  const place = c.emirateCode ? catalog.regionName(c.emirateCode) : L("جميع الإمارات", "All emirates");
  const span = c.p05 !== null && c.p95 !== null && c.p95 > c.p05 ? c.p95 - c.p05 : null;
  const pos = (v: number | null) => (span && v !== null ? `${Math.min(100, Math.max(0, ((v - c.p05!) / span) * 100))}%` : "50%");

  return (
    <section className="space-y-4" data-testid="mi-detail">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="text-xs text-muted-foreground">{L("مؤشر السوق › تفاصيل المؤشر", "Market index › Index detail")}</p>
          <h2 className="mt-1 text-xl font-bold">{L("مؤشر الأسعار:", "Price index:")} {catalog.categoryName(c.categoryId)} — {place}</h2>
          <div className="mt-2 flex flex-wrap gap-2">
            {c.dataset === "demo" && <Tag tone="gold">{L("بيانات تجريبية", "Demo data")}</Tag>}
            <ConfidenceTag c={c} />
            <Tag tone="neutral">{basisLabel(c.basis, c.unit, L, lang)} · {kindLabel(c.kind, L)} · <Num>{c.period}</Num></Tag>
          </div>
        </div>
        <Button variant="outline" onClick={onClose}>{L("إغلاق", "Close")}<ArrowRight className="size-4 rtl:rotate-180" /></Button>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <div className="surface p-5">
          <div className="flex items-start gap-3">
            <div className="grid size-10 shrink-0 place-items-center rounded-lg bg-teal/10 text-teal-600"><TagIcon className="size-5" /></div>
            <div className="min-w-0">
              <p className="text-sm font-semibold">{L("السعر الوسيط", "Median price")}</p>
              {c.p50 === null ? <p className="mt-2 text-sm text-muted-foreground" data-testid="mi-no-value">{L("لا تتوفر بيانات كافية؛ لا تُعرض أي قيمة سعرية.", "Not enough data; no price is shown.")}</p> : (
                <>
                  <p className="num mt-1 text-3xl font-bold" dir="ltr">{fmtNum(c.p50)} AED<span className="text-base font-medium text-muted-foreground">{unit}</span></p>
                  <p className="mt-1 text-xs text-muted-foreground">{L("السعر الذي تقع عنده 50% من المعاملات دونه و50% فوقه.", "Half of the transactions are below this price and half above it.")}</p>
                  <p className="mt-2 text-xs text-muted-foreground">{L("المتوسط (بعد استبعاد 10% من كل طرف):", "Mean (10% trimmed at each end):")} <Num>{fmtNum(c.trimmedMean ?? 0)} AED</Num> — {L("ليس هو الوسيط.", "not the median.")}</p>
                </>
              )}
            </div>
          </div>
        </div>
        <div className="surface p-5">
          <p className="text-sm font-semibold">{L("النطاق السعري المعتاد", "Typical price range")}</p>
          <p className="text-xs text-muted-foreground">{L("من المئين 25 إلى المئين 75: النطاق الذي تتركز فيه أسعار التنفيذ.", "From the 25th to the 75th percentile: where execution prices cluster.")}</p>
          {c.p25 === null ? <p className="mt-6 text-sm text-muted-foreground">{L("لا تُعرض قيمة.", "No value shown.")}</p> : (
            <div className="mt-8 px-2" data-testid="mi-range">
              <div className="relative h-2 rounded-full bg-muted">
                <div className="absolute inset-y-0 rounded-full bg-teal/40" style={{ insetInlineStart: pos(c.p25), insetInlineEnd: `calc(100% - ${pos(c.p75)})` }} />
                <div className="absolute -top-1.5 size-5 -translate-x-1/2 rounded-full border-4 border-teal bg-background rtl:translate-x-1/2" style={{ insetInlineStart: pos(c.p50) }} />
              </div>
              <div className="mt-3 flex justify-between text-xs"><Num>{fmtNum(c.p25)} AED</Num><Num className="font-semibold text-teal-600">{fmtNum(c.p50!)}</Num><Num>{fmtNum(c.p75!)} AED</Num></div>
              <p className="mt-2 text-xs text-muted-foreground">{L("أقل وأعلى سعر معروضان كالمئين 5 و95 لا كقيم حرفية:", "Low and high are shown as the 5th and 95th percentiles, not literal values:")} <Num>{fmtNum(c.p05 ?? 0)} – {fmtNum(c.p95 ?? 0)} AED</Num></p>
            </div>
          )}
        </div>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <div className="surface p-5">
          <div className="flex items-center justify-between gap-2">
            <p className="flex items-center gap-2 text-sm font-semibold"><TrendingUp className="size-4 text-teal-600" />{L("اتجاه الأسعار (آخر 6 أشهر)", "Price trend (last 6 months)")}</p>
            {change !== null && <span className="inline-flex items-center gap-1 rounded-md bg-muted px-2 py-0.5 text-xs font-medium text-foreground" data-testid="mi-change">{change >= 0 ? <ArrowUpRight className="size-3.5" /> : <ArrowDownRight className="size-3.5" />}<Num>{change >= 0 ? "+" : ""}{(change * 100).toFixed(1)}%</Num></span>}
          </div>
          {shown.length === 0 ? <p className="mt-6 text-sm text-muted-foreground">{L("لا توجد أشهر تحقق حدود النشر؛ الأشهر الناقصة تظهر فراغاً ولا تُقدَّر.", "No month meets the thresholds; missing months stay empty and are never estimated.")}</p> : (
            <ChartContainer config={chartConfig} className="mt-3 aspect-auto h-56 w-full" data-testid="mi-trend">
              <LineChart data={trend.map((t) => ({ period: t.period, p50: t.p50 }))} margin={{ left: 8, right: 8, top: 8 }}>
                <CartesianGrid vertical={false} />
                <XAxis dataKey="period" tickLine={false} axisLine={false} reversed={lang === "ar"} />
                <YAxis tickLine={false} axisLine={false} width={48} orientation={lang === "ar" ? "right" : "left"} domain={["auto", "auto"]} />
                <ChartTooltip content={<ChartTooltipContent />} />
                <Line dataKey="p50" type="monotone" stroke="var(--color-p50)" strokeWidth={2} dot connectNulls={false} />
              </LineChart>
            </ChartContainer>
          )}
        </div>
        <div className="surface p-5">
          <p className="flex items-center gap-2 text-sm font-semibold"><MapPin className="size-4 text-teal-600" />{L("مقارنة حسب الإمارة", "By emirate")}</p>
          {!q.data?.emirates.length ? <p className="mt-4 text-sm text-muted-foreground">{L("لا توجد خلايا للإمارات في هذه الفترة.", "No emirate cells in this period.")}</p> : (
            <table className="mt-3 w-full text-sm" data-testid="mi-emirates">
              <thead className="bg-muted/50 text-xs text-muted-foreground"><tr><th className="px-3 py-2 text-start font-medium">{L("الإمارة", "Emirate")}</th><th className="px-3 py-2 text-end font-medium">{L("السعر الوسيط (AED)", "Median (AED)")}</th><th className="px-3 py-2 text-end font-medium">{L("عدد المعاملات", "Transactions")}</th></tr></thead>
              <tbody className="divide-y divide-border">
                {(q.data.emirates as Cell[]).map((e) => (
                  <tr key={e.id} className={e.emirateCode === c.emirateCode ? "bg-teal/5" : ""}>
                    <td className="px-3 py-2">{catalog.regionName(e.emirateCode)}</td>
                    <td className="px-3 py-2 text-end">{e.p50 === null ? <span className="text-xs text-muted-foreground">{L("غير كافٍ", "Not enough")}</span> : <Num>{fmtNum(e.p50)}</Num>}</td>
                    <td className="px-3 py-2 text-end"><Num>{e.n}</Num></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <div className="surface flex items-start gap-3 p-5">
          <div className="grid size-10 shrink-0 place-items-center rounded-lg bg-teal/10 text-teal-600"><ClipboardCheck className="size-5" /></div>
          <div>
            <p className="text-lg font-bold"><Num>{c.n}</Num> {L("معاملة مؤهلة", "eligible transactions")}</p>
            <p className="text-xs text-muted-foreground">{L(`من ${c.providers} مزوّداً و${c.buyers} مشترياً مستقلين، وأكبر حصة لمزوّد واحد ${Math.round(c.topShare * 100)}%. الحسابات التابعة لمنشأة أو مالك واحد تُحسب طرفاً واحداً.`, `From ${c.providers} independent providers and ${c.buyers} independent buyers; the largest provider holds ${Math.round(c.topShare * 100)}%. Accounts of one establishment or owner count as one party.`)}</p>
          </div>
        </div>
        <div className="surface flex items-start gap-3 p-5">
          <div className="grid size-10 shrink-0 place-items-center rounded-lg bg-teal/10 text-teal-600"><Database className="size-5" /></div>
          <div>
            <p className="font-semibold">{L("مصدر البيانات", "Data source")}</p>
            <p className="text-xs text-muted-foreground">{c.series === "award" ? L("ترسيات تمت عبر منصة لبيبد بعد توقيع العقد، بعد تطبيق معايير الأهلية وجودة البيانات.", "Awards made on LabiBid after the contract was signed, after the eligibility and data-quality rules.") : L("عروض مقدّمة على طلبات أُغلقت أمام العروض (لا مزادات ولا مناقصات)، بعد تطبيق معايير الأهلية.", "Offers on requests closed for offers (no auctions or tenders), after the eligibility rules.")} {L("آخر بناء:", "Last build:")} <Num>{fmtDateTime(c.builtAt, lang)}</Num></p>
          </div>
        </div>
      </div>
    </section>
  );
}

/* ---------------------------------------------------------------- exclusions */

function Exclusions({ canManage }: { canManage: boolean }) {
  const { L } = useI18n();
  const utils = trpc.useUtils();
  const list = trpc.market.exclusions.useQuery();
  const [refType, setRefType] = useState<"award" | "quotation">("award");
  const [ref, setRef] = useState("");
  const [reason, setReason] = useState("");
  const set = trpc.market.setExcluded.useMutation({
    onSuccess: (_r, v) => { toast.success(v.excluded ? L("سُجّل الاستبعاد في سجل التدقيق، ويسري من البناء التالي", "Exclusion recorded in the audit log; it applies from the next build") : L("أُعيدت المعاملة، وتسري من البناء التالي", "Transaction restored; applies from the next build")); setRef(""); setReason(""); void utils.market.exclusions.invalidate(); },
    onError: (e) => toast.error(errMsg(e)),
  });
  return (
    <Section title={L("الاستبعاد اليدوي الموثّق", "Documented manual exclusions")} description={L("لاستبعاد معاملة غير موثوقة من المؤشر، مع سبب إلزامي يُسجَّل في سجل التدقيق. لا تُدخَل أسعار مرجعية يدوية.", "Leave an unreliable transaction out of the index, with a required reason written to the audit log. No manual reference prices are entered.")}>
      {canManage && (
        <div className="mb-4 grid gap-3 rounded-lg border border-border p-3 md:grid-cols-[180px_1fr]" data-testid="mi-exclude-form">
          <SimpleSelect value={refType} onChange={(v) => setRefType(v as "award")} ariaLabel={L("النوع", "Type")} options={[{ value: "award", label: L("ترسية", "Award") }, { value: "quotation", label: L("عرض", "Offer") }]} />
          <Input value={ref} onChange={(e) => setRef(e.target.value)} placeholder={L("رقم المستند (LAB-AWD-… أو LAB-QTN-…) أو المعرّف", "Document number (LAB-AWD-… or LAB-QTN-…) or id")} dir="ltr" />
          <Textarea className="md:col-span-2" value={reason} onChange={(e) => setReason(e.target.value)} placeholder={L("السبب (5 أحرف على الأقل)", "Reason (at least 5 characters)")} rows={2} />
          <div className="flex gap-2 md:col-span-2">
            <Button disabled={set.isPending || ref.trim().length < 3 || reason.trim().length < 5} onClick={() => set.mutate({ refType, ref: ref.trim(), excluded: true, reason: reason.trim() })}>{L("استبعاد", "Exclude")}</Button>
            <Button variant="outline" disabled={set.isPending || ref.trim().length < 3 || reason.trim().length < 5} onClick={() => set.mutate({ refType, ref: ref.trim(), excluded: false, reason: reason.trim() })}>{L("إعادة", "Restore")}</Button>
          </div>
        </div>
      )}
      {list.isError ? <ErrorState error={list.error} onRetry={() => void list.refetch()} /> : !list.data?.length ? <p className="text-sm text-muted-foreground">{L("لا توجد معاملات مستبعدة يدوياً.", "No manually excluded transactions.")}</p> : (
        <ul className="divide-y divide-border text-sm" data-testid="mi-exclusions">
          {list.data.map((e) => <li key={`${e.refType}:${e.refId}`} className="py-2"><span className="font-medium">{e.refType === "award" ? L("ترسية", "Award") : L("عرض", "Offer")}</span> <span dir="ltr" className="font-mono text-xs">{e.refId}</span><span className="block text-xs text-muted-foreground">{e.reason} · {e.by ?? "—"} · {compactTime(e.at)}</span></li>)}
        </ul>
      )}
    </Section>
  );
}

/* ---------------------------------------------------------------- settings */

function SettingsForm({ canManage }: { canManage: boolean }) {
  const { L, locale: lang } = useI18n();
  const utils = trpc.useUtils();
  const catalog = useProviderCatalog();
  const ov = trpc.market.overview.useQuery();
  const o = ov.data;
  const [form, setForm] = useState<null | { buildEnabled: boolean; minN: number; minProviders: number; minBuyers: number; maxSharePct: number; lookbackMonths: number; categories: "all" | string[] }>(null);
  const [reason, setReason] = useState("");
  const [catPick, setCatPick] = useState("");
  useEffect(() => {
    if (o && !form) setForm({ buildEnabled: o.settings.buildEnabled, minN: o.settings.thresholds.minN, minProviders: o.settings.thresholds.minProviders, minBuyers: o.settings.thresholds.minBuyers, maxSharePct: Math.round(o.settings.thresholds.maxShare * 100), lookbackMonths: o.settings.lookbackMonths, categories: o.settings.categories });
  }, [o, form]);
  const save = trpc.market.saveSettings.useMutation({ onSuccess: () => { toast.success(L("حُفظت الإعدادات وسُجّلت في سجل التدقيق", "Settings saved and written to the audit log")); setReason(""); void utils.market.invalidate(); }, onError: (e) => toast.error(errMsg(e)) });
  const catOptions = useMemo(() => catalog.categories.filter((c) => c.level <= 2).slice(0, 600).map((c) => ({ value: c.id, label: lang === "ar" ? c.nameAr : c.nameEn })), [catalog.categories, lang]);
  if (!o || !form) return null;
  const f = o.floor;
  const below = form.minN < f.minN || form.minProviders < f.minProviders || form.minBuyers < f.minBuyers || form.maxSharePct > f.maxShare * 100;
  const num = (k: "minN" | "minProviders" | "minBuyers" | "maxSharePct" | "lookbackMonths", label: string, min: number, max: number) => (
    <label className="block text-xs font-medium text-muted-foreground"><span className="mb-1 block">{label}</span>
      <Input type="number" inputMode="numeric" min={min} max={max} value={form[k]} disabled={!canManage} onChange={(e) => setForm({ ...form, [k]: Number(e.target.value) })} dir="ltr" />
    </label>
  );
  return (
    <Section title={L("إعدادات المؤشر", "Index settings")} description={L(`الحدود قابلة للرفع فقط؛ لا تُخفض عن القيم المعتمدة (${f.minN} معاملة، ${f.minProviders} مزوّدين، ${f.minBuyers} مشترين، حصة ${Math.round(f.maxShare * 100)}%) دون مراجعة وموافقة المالك.`, `Thresholds can only be raised; they never go below the approved values (${f.minN} transactions, ${f.minProviders} providers, ${f.minBuyers} buyers, share ${Math.round(f.maxShare * 100)}%) without review and the owner's approval.`)}>
      <div className="space-y-4" data-testid="mi-settings">
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={form.buildEnabled} disabled={!canManage} onChange={(e) => setForm({ ...form, buildEnabled: e.target.checked })} />{L(`البناء الداخلي اليومي الساعة ${o.buildHourUae}:00 بتوقيت الإمارات`, `Internal daily build at ${o.buildHourUae}:00 UAE time`)}</label>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
          {num("minN", L("أقل عدد معاملات", "Minimum transactions"), f.minN, 100000)}
          {num("minProviders", L("أقل عدد مزوّدين مستقلين", "Minimum independent providers"), f.minProviders, 10000)}
          {num("minBuyers", L("أقل عدد مشترين مستقلين", "Minimum independent buyers"), f.minBuyers, 10000)}
          {num("maxSharePct", L("أعلى حصة لمزوّد واحد (%)", "Largest share of one provider (%)"), 1, f.maxShare * 100)}
          {num("lookbackMonths", L("فترة البيانات (أشهر)", "Data window (months)"), 3, 60)}
        </div>
        <div className="space-y-2">
          <p className="text-xs font-medium text-muted-foreground">{L("التصنيفات المؤهلة", "Eligible categories")}</p>
          <div className="flex flex-wrap items-center gap-3 text-sm">
            <label className="flex items-center gap-2"><input type="radio" checked={form.categories === "all"} disabled={!canManage} onChange={() => setForm({ ...form, categories: "all" })} />{L("كل التصنيفات (مع الحماية)", "All categories (with the protections)")}</label>
            <label className="flex items-center gap-2"><input type="radio" checked={form.categories !== "all"} disabled={!canManage} onChange={() => setForm({ ...form, categories: form.categories === "all" ? [] : form.categories })} />{L("قائمة محددة", "A chosen list")}</label>
          </div>
          {form.categories !== "all" && (
            <div className="space-y-2">
              {canManage && <div className="flex max-w-xl gap-2"><div className="flex-1"><SimpleSelect value={catPick} onChange={setCatPick} placeholder={L("اختر تصنيفاً", "Pick a category")} ariaLabel={L("تصنيف", "Category")} options={catOptions} /></div><Button variant="outline" disabled={!catPick} onClick={() => { if (form.categories !== "all" && !form.categories.includes(catPick)) setForm({ ...form, categories: [...form.categories, catPick] }); setCatPick(""); }}>{L("إضافة", "Add")}</Button></div>}
              <div className="flex flex-wrap gap-2">{form.categories.map((id) => <Tag key={id} tone="teal">{catalog.categoryName(id)}{canManage && <button type="button" className="ms-1" aria-label={L("إزالة", "Remove")} onClick={() => setForm({ ...form, categories: (form.categories as string[]).filter((x) => x !== id) })}>×</button>}</Tag>)}</div>
            </div>
          )}
        </div>
        {canManage ? (
          <>
            <Textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={2} placeholder={L("سبب التعديل (يُسجَّل في سجل التدقيق)", "Reason for the change (written to the audit log)")} />
            {below && <Note tone="warn">{L("لا يمكن خفض الحدود عن القيم المعتمدة من هذه الصفحة.", "Thresholds cannot go below the approved values from this page.")}</Note>}
            <Button disabled={save.isPending || below || reason.trim().length < 5 || (form.categories !== "all" && form.categories.length === 0)} onClick={() => save.mutate({ reason: reason.trim(), settings: { buildEnabled: form.buildEnabled, lookbackMonths: form.lookbackMonths, categories: form.categories, thresholds: { minN: form.minN, minProviders: form.minProviders, minBuyers: form.minBuyers, maxShare: form.maxSharePct / 100 } } })} data-testid="mi-save-settings">{L("حفظ الإعدادات", "Save settings")}</Button>
          </>
        ) : <Note>{L("تعديل الإعدادات متاح لمن يملك صلاحية إدارة الإعدادات فقط.", "Only staff who can manage settings can change these.")}</Note>}
      </div>
    </Section>
  );
}

/* ---------------------------------------------------------------- build log */

function BuildLog({ time }: { time: (v: string | Date | null | undefined) => string }) {
  const { L } = useI18n();
  const q = trpc.market.builds.useQuery();
  return (
    <Section title={L("سجل البناء", "Build log")} description={L("كل بناء: متى بدأ، كيف (مجدول أو يدوي)، المدة، النتيجة. لا يعمل بناءان في الوقت نفسه، وعند الفشل تبقى آخر نتائج سليمة.", "Every build: when, how (scheduled or manual), how long, the result. Two builds never run at once; on failure the last good results stay.")}>
      {q.isError ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : !q.data?.length ? <p className="text-sm text-muted-foreground">{L("لا توجد عمليات بناء بعد.", "No builds yet.")}</p> : (
        <div className="overflow-x-auto rounded-lg border border-border">
          <table className="w-full min-w-[720px] text-sm" data-testid="mi-builds">
            <thead className="bg-muted/50 text-xs text-muted-foreground"><tr>
              <th className="px-3 py-2 text-start font-medium">{L("البدء", "Started")}</th><th className="px-3 py-2 text-start font-medium">{L("النوع", "Trigger")}</th>
              <th className="px-3 py-2 text-start font-medium">{L("النتيجة", "Result")}</th><th className="px-3 py-2 text-end font-medium">{L("المدة", "Duration")}</th>
              <th className="px-3 py-2 text-end font-medium">{L("بنود مقروءة / مؤهلة", "Lines read / eligible")}</th><th className="px-3 py-2 text-end font-medium">{L("خلايا / تحقق الحدود", "Cells / meeting thresholds")}</th>
            </tr></thead>
            <tbody className="divide-y divide-border">
              {q.data.map((b) => (
                <tr key={b.id}>
                  <td className="px-3 py-2"><Num>{time(b.startedAt)}</Num></td>
                  <td className="px-3 py-2">{b.trigger === "schedule" ? L("مجدول", "Scheduled") : L("يدوي", "Manual")}</td>
                  <td className="px-3 py-2">{b.status === "ok" ? <Tag tone="green">{L("نجح", "OK")}</Tag> : b.status === "running" ? <Tag tone="blue">{L("قيد التشغيل", "Running")}</Tag> : <Tag tone="red" title={b.error ?? ""}>{L("فشل", "Failed")}</Tag>}</td>
                  <td className="px-3 py-2 text-end"><Num>{b.durationMs != null ? `${fmtNum(b.durationMs)} ms` : "—"}</Num></td>
                  <td className="px-3 py-2 text-end"><Num>{fmtNum(b.linesRead)} / {fmtNum(b.linesEligible)}</Num></td>
                  <td className="px-3 py-2 text-end"><Num>{fmtNum(b.cellsBuilt)} / {fmtNum(b.cellsPublished)}</Num></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Section>
  );
}
