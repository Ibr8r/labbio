import { useEffect, useMemo, useState } from "react";
import { ArrowRight, BarChart3, ClipboardCheck, Database, Eye, Info, MapPin, RefreshCw, Tag as TagIcon } from "lucide-react";
import { toast } from "sonner";
import { useI18n } from "@/i18n";
import { trpc } from "@/lib/trpc";
import { errMsg, fmtNum } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { ErrorState, Note, Num, PageHeader, PageSkeleton, Section, SimpleSelect, StatCard, Tag } from "@/components/app/ui";
import { useProviderCatalog } from "../provider/_shared";
import { CapGate, compactTime, useCan } from "./_shared";
import { periodName } from "@shared/marketIndex";
import { MedianExplain, PriceRangeBar, SourceLine, TrendChart } from "@/components/market/MarketUi";

type Dataset = "live" | "demo";
type Series = "offer" | "award" | "confirmed" | "list";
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

/** UAE time, e.g. «26 ديسمبر 2026، 03:00 (توقيت الإمارات)» (P9). */
function uaeTime(v: string | Date | null | undefined, lang: string) {
  if (!v) return "—";
  const d = new Date(v);
  if (!Number.isFinite(d.getTime())) return "—";
  const date = new Intl.DateTimeFormat(lang === "ar" ? "ar-AE-u-nu-latn" : "en-GB", { timeZone: "Asia/Dubai", day: "numeric", month: "long", year: "numeric" }).format(d);
  const time = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Dubai", hour: "2-digit", minute: "2-digit", hour12: false }).format(d);
  return lang === "ar" ? `${date}، ${time} (توقيت الإمارات)` : `${date}, ${time} (UAE time)`;
}
export { periodName };
const SERIES: Record<Series, { label: [string, string]; explain: [string, string] }> = {
  award: { label: ["ترسيات بعد توقيع العقد", "Awards after signing"], explain: ["أسعار الترسية بعد توقيع العقد من الطرفين، لكل معاملة مرة واحدة.", "Award prices once both parties signed the contract, once per transaction."] },
  offer: { label: ["عروض بعد إغلاق الطلب", "Offers after closing"], explain: ["أسعار العروض المقدّمة على طلبات أُغلقت أمام العروض (لا مزادات ولا مناقصات ولا باقات بسعر ثابت).", "Offer prices on requests closed for offers (no auctions, tenders or fixed-price packages)."] },
  confirmed: { label: ["معاملات مؤكدة", "Confirmed transactions"], explain: ["عقد موقّع، وتنفيذ مقبول أو استلام، وقيمة مستحقة مفوترة بالكامل ومدفوعة بدفعات مؤكدة، بلا إلغاء أو نزاع أو مرتجع أو إشعار دائن.", "A signed contract, accepted work or receipt, the full value invoiced and paid with confirmed payments, with no cancellation, dispute, return or credit note."] },
  list: { label: ["أسعار القوائم", "List prices"], explain: ["أسعار معروضة في كتالوجات التجار والباقات، وليست معاملات فعلية. لقطة شهرية دون تاريخ مُصطنع، والجملة منفصلة عن التجزئة.", "Prices shown in merchant catalogues and packages, not actual transactions. A monthly snapshot with no invented history; wholesale apart from retail."] },
};

/** Market index (phase 2): staff-only view of the internal index, its exclusions, settings and build log. */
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
  // list prices are monthly snapshots only
  useEffect(() => { if (series === "list" && periodKind !== "month") { setPeriodKind("month"); setPeriod(""); } }, [series, periodKind]);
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
  const detail = (o.lastOk?.detail ?? null) as null | BuildDetail;
  const sc = detail?.counts?.[ds]?.[series] ?? null;

  return (
    <div className="space-y-6" data-testid="market-index">
      <PageHeader
        title={<span className="inline-flex items-center gap-2"><span className="grid size-10 place-items-center rounded-lg bg-teal/10 text-teal-600"><BarChart3 className="size-5" /></span>{L("مؤشر السوق", "Market index")}</span>}
        subtitle={L("مؤشر داخلي لموظفي الإدارة فقط. لا يُعرض أي رقم للمشترين أو الشركات أو المزوّدين أو التجار.", "An internal index for staff only. No figure is shown to buyers, companies, providers or merchants.")}
        actions={canManage ? <Button onClick={() => rebuild.mutate()} disabled={rebuild.isPending} data-testid="mi-rebuild"><RefreshCw className={`size-4 ${rebuild.isPending ? "animate-spin" : ""}`} />{L("بناء الآن", "Build now")}</Button> : undefined}
      />

      <div className="flex flex-wrap items-center gap-2 text-sm">
        {ds === "demo" ? <Tag tone="gold" className="text-sm" data-testid="mi-demo-badge">{L("بيانات تجريبية — ليست سوقاً حقيقية", "Demo data — not a real market")}</Tag> : <Tag tone="teal" className="text-sm">{L("بيانات حقيقية", "Real data")}</Tag>}
        <Tag tone="neutral">{o.userFlag ? L("النشر للمستخدمين: مفعّل", "Shown to users: on") : L("النشر للمستخدمين: معطّل", "Shown to users: off")}</Tag>
        <span className="text-muted-foreground">{L("آخر تحديث:", "Last update:")} {uaeTime(o.lastOk?.finishedAt, lang)}</span>
        <span className="text-muted-foreground" data-testid="mi-schedule">· {o.settings.buildEnabled
          ? L(`البناء اليومي بين ${o.schedule.windowStartHour}:00 و${o.schedule.windowEndHour}:00 بتوقيت الإمارات، مع إعادة المحاولة بعد ${o.schedule.retryMinutes} دقيقة عند الفشل. التشغيل التالي: ${uaeTime(o.schedule.next, lang)}`, `Daily build between ${o.schedule.windowStartHour}:00 and ${o.schedule.windowEndHour}:00 UAE time, retried after ${o.schedule.retryMinutes} minutes on failure. Next run: ${uaeTime(o.schedule.next, lang)}`)
          : L("البناء اليومي متوقف", "Daily build off")}</span>
      </div>

      {last?.status === "failed" && <Note tone="warn" title={L("فشل آخر بناء", "The last build failed")}>{L("بقيت نتائج آخر بناء سليم كما هي. السبب:", "The last good build is kept. Reason:")} <span dir="ltr" className="font-mono text-xs">{last.error}</span></Note>}

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard label={L("مجموعات مؤشرات تحقق حدود النشر", "Index groups meeting the thresholds")} value={fmtNum(counts.high + counts.medium)} icon={<ClipboardCheck className="size-4" />} tone="teal" hint={L(`عالية الموثوقية: ${counts.high}`, `High confidence: ${counts.high}`)} />
        <StatCard label={L("مجموعات مؤشرات غير كافية (مخفية)", "Index groups below the thresholds (hidden)")} value={fmtNum(counts.hidden)} icon={<Info className="size-4" />} />
        <StatCard label={L("معاملات مستخدمة في هذه السلسلة", "Transactions used in this series")} value={fmtNum(sc?.usedTx ?? 0)} icon={<Database className="size-4" />} hint={L(`من ${fmtNum(sc?.used ?? 0)} بنداً مستخدماً`, `from ${fmtNum(sc?.used ?? 0)} lines used`)} />
        <StatCard label={L("بنود مستبعدة في هذه السلسلة", "Lines left out in this series")} value={fmtNum(sc?.excluded ?? 0)} icon={<TagIcon className="size-4" />} hint={o.lastOk?.durationMs != null ? L(`مدة البناء ${fmtNum(o.lastOk.durationMs)} مللي ثانية`, `Build took ${fmtNum(o.lastOk.durationMs)} ms`) : undefined} />
      </div>

      <CountsEquation c={sc} />

      <Section title={L("مجموعات المؤشرات", "Index groups")} description={L("مجموعة المؤشر = تصنيف × نوع المعاملة × أساس التسعير × الوحدة × الإمارة × فئة المشتري × الفترة. الأسعار صافية قبل الضريبة وبعد خصم البند ودون النقل والتركيب، ومقرّبة. فئة المشتري: الكل، أو أفراد، أو شركات؛ وتُخفى فئة إن أمكن استنتاجها بطرح الأخرى من الكل.", "An index group = category × transaction kind × pricing basis × unit × emirate × buyer segment × period. Prices are net of VAT, after the line discount, without transport and installation, and rounded. Buyer segment: all, individuals or businesses; a segment is hidden if it could be worked out by subtracting the other from the total.")}>
        <div className="mb-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-6" data-testid="mi-filters">
          <Filter label={L("البيانات", "Data")}><SimpleSelect value={ds} onChange={(v) => setDataset(v as Dataset)} ariaLabel={L("البيانات", "Data")} options={[{ value: "live", label: L("حقيقية", "Real") }, { value: "demo", label: L("تجريبية", "Demo") }]} /></Filter>
          <Filter label={L("السلسلة", "Series")}><SimpleSelect value={series} onChange={(v) => setSeries(v as Series)} ariaLabel={L("السلسلة", "Series")} options={(["award", "confirmed", "offer", "list"] as const).map((k) => ({ value: k, label: L(SERIES[k].label[0], SERIES[k].label[1]) }))} /></Filter>
          <Filter label={L("نوع الفترة", "Period type")}><SimpleSelect value={periodKind} onChange={(v) => { setPeriodKind(v as PeriodKind); setPeriod(""); }} ariaLabel={L("نوع الفترة", "Period type")} options={series === "list" ? [{ value: "month", label: L("شهر", "Month") }] : [{ value: "month", label: L("شهر", "Month") }, { value: "quarter", label: L("ربع سنة", "Quarter") }, { value: "year", label: L("سنة", "Year") }]} /></Filter>
          <Filter label={L("الفترة", "Period")}><SimpleSelect value={period || "ANY"} onChange={(v) => setPeriod(v === "ANY" ? "" : v)} ariaLabel={L("الفترة", "Period")} options={[{ value: "ANY", label: L("كل الفترات", "All periods") }, ...(cells.data?.periods ?? []).map((p) => ({ value: p, label: periodName(p, lang) }))]} /></Filter>
          <Filter label={L("الإمارة", "Emirate")}><SimpleSelect value={emirate} onChange={setEmirate} ariaLabel={L("الإمارة", "Emirate")} options={[{ value: "ALL", label: L("جميع الإمارات", "All emirates") }, ...catalog.emirates.map((e) => ({ value: e.code, label: lang === "ar" ? e.nameAr : e.nameEn }))]} /></Filter>
          <Filter label={L("العرض", "Show")}><SimpleSelect value={shown} onChange={(v) => setShown(v as "all")} ariaLabel={L("العرض", "Show")} options={[{ value: "all", label: L("الكل", "All") }, { value: "shown", label: L("تحقق الحدود", "Meet thresholds") }, { value: "hidden", label: L("غير كافية", "Not enough") }]} /></Filter>
        </div>
        <p className="mb-4 text-xs text-muted-foreground" data-testid="mi-series-explain"><Info className="me-1 inline size-3.5" />{L(SERIES[series].explain[0], SERIES[series].explain[1])}{series === "list" ? L(` الحد الأدنى لهذه السلسلة: ${o.listThresholds.minN} صنفاً مؤهلاً مختلفاً من ${o.listThresholds.minProviders} مورّدين مستقلين، وحصة مورّد واحد لا تتجاوز ${Math.round(o.listThresholds.maxShare * 100)}%.`, ` Minimum for this series: ${o.listThresholds.minN} distinct eligible items from ${o.listThresholds.minProviders} independent suppliers, no supplier above ${Math.round(o.listThresholds.maxShare * 100)}%.`) : ""}</p>

        {cells.isError ? <ErrorState error={cells.error} onRetry={() => void cells.refetch()} /> : !cells.data ? <div className="h-40 animate-pulse rounded-md bg-muted" /> : cells.data.cells.length === 0 ? (
          <Note>{last ? L("لا توجد مجموعات مؤشرات بهذه المرشحات في آخر بناء.", "No index groups match these filters in the last build.") : L("لم يُبنَ المؤشر بعد. يبدأ البناء اليومي الساعة 3:00 فجراً بتوقيت الإمارات، أو اضغط «بناء الآن».", "The index has not been built yet. The daily build starts at 03:00 UAE time, or press «Build now».")}</Note>
        ) : (
          <div className="overflow-x-auto rounded-lg border border-border">
            <table className="w-full min-w-[860px] text-sm" data-testid="mi-cells">
              <thead className="bg-muted/50 text-xs text-muted-foreground">
                <tr>
                  <th className="px-3 py-2 text-start font-medium">{L("التصنيف", "Category")}</th>
                  <th className="px-3 py-2 text-start font-medium">{L("الأساس", "Basis")}</th>
                  <th className="px-3 py-2 text-start font-medium">{L("الإمارة · الفترة", "Emirate · period")}</th>
                  <th className="px-3 py-2 text-end font-medium">{series === "list" ? L("أصناف مختلفة", "Distinct items") : L("المعاملات", "Transactions")}</th>
                  <th className="px-3 py-2 text-end font-medium">{series === "list" ? L("مورّدون مستقلون", "Independent suppliers") : L("مزوّدون / مشترون مستقلون", "Independent providers / buyers")}</th>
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
                    <td className="px-3 py-2 text-xs">{c.emirateCode ? catalog.regionName(c.emirateCode) : L("جميع الإمارات", "All emirates")} · {periodName(c.period, lang)}</td>
                    <td className="px-3 py-2 text-end"><Num>{c.n}</Num></td>
                    <td className="px-3 py-2 text-end"><Num>{c.series === "list" ? c.providers : `${c.providers} / ${c.buyers}`}</Num></td>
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
        <Section title={L("لماذا استُبعدت بنود", "Why lines were left out")} description={L("من آخر بناء، لهذه البيانات وهذه السلسلة: لكل سبب عدد البنود.", "From the last build, for this data and this series: lines per reason.")}>
          <ReasonList data={detail?.excludedByDataset?.[ds]?.[series] ?? {}} labels={EXCLUDE_LABELS} testId="mi-excluded" />
        </Section>
        <Section title={L("لماذا لا تكفي مجموعات", "Why groups are not enough")} description={L(`الحد الأدنى المعتمد: ${o.settings.thresholds.minN} معاملة، ${o.settings.thresholds.minProviders} مزوّدين مستقلين، ${o.settings.thresholds.minBuyers} مشترين مستقلين، وحصة مزوّد واحد لا تتجاوز ${Math.round(o.settings.thresholds.maxShare * 100)}%.`, `Approved minimum: ${o.settings.thresholds.minN} transactions, ${o.settings.thresholds.minProviders} independent providers, ${o.settings.thresholds.minBuyers} independent buyers, no provider above ${Math.round(o.settings.thresholds.maxShare * 100)}%.`)}>
          <ReasonList data={ov.data?.hiddenByDataset?.[ds] ?? {}} labels={HIDDEN_LABELS} testId="mi-hidden" />
        </Section>
      </div>

      <ReleasePanel canManage={canManage} />
      <Methodology />
      <MonitoringPanel dataset={ds} />
      {detail?.demoInventory && <DemoInventory inv={detail.demoInventory} />}
      <Exclusions canManage={canManage} />
      <SettingsForm canManage={canManage} />
      <BuildLog />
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
  // list series: «unit|w<band>» is wholesale from a minimum quantity, «|<hash>» a package of one content
  const [base, ...tags] = u.split("|");
  const name = base.split("/").map((p) => (UNIT[p] ? UNIT[p][lang === "ar" ? 0 : 1] : p)).join("/");
  const w = tags.find((t) => /^w\d+$/.test(t));
  const pkg = tags.find((t) => !/^w\d+$/.test(t));
  const parts = [name];
  if (w) parts.push(lang === "ar" ? `جملة من ${w.slice(1)} ${name}` : `wholesale from ${w.slice(1)} ${name}`);
  else if (tags.length === 0 && u !== base) parts.push(lang === "ar" ? "تجزئة" : "retail");
  // the content signature only keeps different packages apart; it is not shown
  if (pkg) parts.push(lang === "ar" ? "باقة بسعر ثابت (محتوى ومواصفات واحدة)" : "fixed-price package (one content and spec)");
  return parts.join(" · ");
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
  package: ["طلب باقة بسعر ثابت (ليس منافسة)", "Fixed-price package order (not a competition)"], no_award: ["بلا ترسية", "No award"],
  not_completed: ["التنفيذ لم يُقبل أو الاستلام لم يتم", "Work not accepted or not received"], returns: ["عليه مرتجع", "Has a return"],
  financial_unverified: ["حسابات لا يمكن التحقق منها (أخطاء مالية مؤجلة P3/P17)", "Amounts cannot be verified (deferred money defects P3/P17)"],
  no_invoice: ["لا توجد فاتورة (عقد بلا فاتورة ليس مدفوعاً)", "No invoice (a contract with no invoice is never paid)"], not_fully_invoiced: ["القيمة المستحقة لم تُفوتر بالكامل", "Due value not fully invoiced"],
  payment_unconfirmed: ["دفعة غير مؤكدة", "Payment not confirmed"], not_fully_paid: ["لم تُدفع القيمة كاملة", "Not paid in full"],
  unavailable: ["إدراج ملغى أو منتهٍ أو غير متاح", "Listing cancelled, expired or unavailable"], no_price: ["إدراج بلا سعر", "Listing without a price"], duplicate: ["إدراج مكرر (يُحسب مرة)", "Duplicate listing (counted once)"],
};
type Counts = { read: number; excluded: number; eligible: number; outliers: number; used: number; eligibleTx: number; outlierTx: number; usedTx: number };
type BuildDetail = { counts?: Record<string, Record<string, Counts>>; excludedByDataset?: Record<string, Record<string, Record<string, number>>>; demoInventory?: Record<string, number> };

/** P12: read = eligible + excluded, eligible = used + outliers; in lines and in unique transactions. */
function CountsEquation({ c }: { c: Counts | null }) {
  const { L } = useI18n();
  if (!c) return null;
  const box = (label: string, v: number, tx?: number) => (
    <div className="rounded-lg border border-border px-3 py-2 text-center"><p className="text-xs text-muted-foreground">{label}</p><p className="num text-lg font-semibold">{fmtNum(v)}</p>{tx !== undefined && <p className="text-xs text-muted-foreground">{L(`${fmtNum(tx)} معاملة`, `${fmtNum(tx)} transactions`)}</p>}</div>
  );
  return (
    <Section title={L("معادلة الأعداد", "How the counts add up")} description={L("البنود المقروءة = المؤهلة + المستبعدة، والمؤهلة = المستخدمة + الشاذة. تُحسب المعاملة الواحدة مرة واحدة مهما تعددت بنودها، فلا تضخّم البنود الكثيرة العدد.", "Lines read = eligible + left out, and eligible = used + outliers. One transaction counts once however many lines it has, so many lines never inflate the count.")}>
      <div className="flex flex-wrap items-center gap-2 text-sm" data-testid="mi-counts">
        {box(L("مقروءة", "Read"), c.read)}<span>=</span>{box(L("مؤهلة", "Eligible"), c.eligible, c.eligibleTx)}<span>+</span>{box(L("مستبعدة", "Left out"), c.excluded)}
        <span className="mx-2 text-muted-foreground">·</span>
        {box(L("مؤهلة", "Eligible"), c.eligible, c.eligibleTx)}<span>=</span>{box(L("مستخدمة", "Used"), c.used, c.usedTx)}<span>+</span>{box(L("شاذة", "Outliers"), c.outliers, c.outlierTx)}
      </div>
    </Section>
  );
}

const MARKER_LABELS: Record<string, [string, string]> = {
  login_demo: ["حسابات أُنشئت بطريقة الدخول التجريبي", "Accounts created with the demo sign-in"], login_test: ["حسابات اختبار", "Test accounts"],
  openid_demo: ["معرّف إنشاء تجريبي (demo:)", "Demo creation id (demo:)"], openid_seed_demo: ["بيانات بذر تجريبية (seed-demo-)", "Demo seed data (seed-demo-)"], openid_seed_test: ["بيانات بذر اختبار (seed-test-)", "Test seed data (seed-test-)"],
};
function DemoInventory({ inv }: { inv: Record<string, number> }) {
  const { L } = useI18n();
  return (
    <Section title={L("حصر الحسابات التجريبية والاختبارية", "Demo and test accounts")} description={L("تُعرف بعلامات الإنشاء لا بنطاق البريد، وتذهب معاملاتها إلى البيانات التجريبية فقط ولا تدخل البيانات الحقيقية ولا توجيه الأسعار. الحساب الواحد قد يحمل أكثر من علامة.", "Recognised by creation markers, not the email domain. Their transactions go to the demo data only, never to the real data or the price guidance. One account can carry more than one marker.")}>
      <ul className="grid gap-2 text-sm sm:grid-cols-2 lg:grid-cols-3" data-testid="mi-demo-inventory">
        {Object.entries(inv).map(([k, v]) => <li key={k} className="flex items-center justify-between gap-3 rounded-md border border-border px-3 py-2"><span>{k === "total" ? L("إجمالي الحسابات المعلَّمة", "Marked accounts in total") : MARKER_LABELS[k] ? L(MARKER_LABELS[k][0], MARKER_LABELS[k][1]) : k}</span><Num className="font-semibold">{fmtNum(v)}</Num></li>)}
      </ul>
    </Section>
  );
}

/** Read-only manipulation monitoring: nothing here suspends an account, removes a transaction or changes a price. */
function MonitoringPanel({ dataset }: { dataset: Dataset }) {
  const { L, locale: lang } = useI18n();
  const catalog = useProviderCatalog();
  const q = trpc.market.monitoring.useQuery({ dataset });
  const seriesName = (k: string) => (SERIES[k as Series] ? L(SERIES[k as Series].label[0], SERIES[k as Series].label[1]) : k);
  const empty = <p className="text-sm text-muted-foreground">{L("لا شيء في آخر بناء.", "Nothing in the last build.")}</p>;
  return (
    <Section title={<span className="inline-flex items-center gap-2"><Eye className="size-4 text-teal-600" />{L("رقابة التلاعب (للقراءة فقط)", "Manipulation monitoring (read-only)")}</span>} description={L("مؤشرات للمراجعة البشرية فقط. لا يتم تعليق الحسابات أو حذف المعاملات أو تعديل الأسعار تلقائياً.", "Signals for human review only. No account is suspended, no transaction removed and no price changed automatically.")}>
      {q.isError ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : !q.data ? <div className="h-24 animate-pulse rounded-md bg-muted" /> : (
        <div className="grid gap-4 lg:grid-cols-2" data-testid="mi-monitoring">
          <div>
            <p className="mb-2 text-sm font-semibold">{L("أطراف قريبة من حد الحصة", "Parties close to the share cap")}</p>
            {!q.data.nearCap.length ? empty : <ul className="divide-y divide-border text-sm">{q.data.nearCap.map((x, i) => <li key={i} className="flex justify-between gap-3 py-1.5"><span>{x.partyName} · <span className="text-xs text-muted-foreground">{catalog.categoryName(x.categoryId)} · {seriesName(x.series)} · {periodName(x.period, lang)}</span></span><Num className={x.overCap ? "font-semibold text-red-600" : ""}>{Math.round(x.topShare * 100)}%</Num></li>)}</ul>}
          </div>
          <div>
            <p className="mb-2 text-sm font-semibold">{L("أطراف أسعارها شاذة مراراً", "Parties with repeated outlier prices")}</p>
            {!q.data.outlierProviders.length ? empty : <ul className="divide-y divide-border text-sm">{q.data.outlierProviders.map((x) => <li key={x.party} className="flex justify-between gap-3 py-1.5"><span>{x.partyName}</span><Num>{x.count}</Num></li>)}</ul>}
          </div>
          <div>
            <p className="mb-2 text-sm font-semibold">{L("تعامل ذاتي مرفوض (المشتري والمزوّد طرف واحد)", "Refused self-dealing (buyer and provider are one party)")}</p>
            {!q.data.selfDealing.count ? empty : <p className="text-sm"><Num className="font-semibold">{q.data.selfDealing.count}</Num> {L("بنداً استُبعد من المؤشر", "lines left out of the index")}</p>}
          </div>
          <div>
            <p className="mb-2 text-sm font-semibold">{L("قفزات حادة في الوسيط بين شهرين متتاليين (25% فأكثر)", "Sharp median jumps between consecutive months (25% or more)")}</p>
            {!q.data.medianJumps.length ? empty : <ul className="divide-y divide-border text-sm">{q.data.medianJumps.map((x, i) => <li key={i} className="flex justify-between gap-3 py-1.5"><span>{catalog.categoryName(x.categoryId)} · <span className="text-xs text-muted-foreground">{periodName(x.from, lang)} ← {periodName(x.to, lang)}</span></span><Num>{x.pct >= 0 ? "+" : ""}{x.pct.toFixed(1)}%</Num></li>)}</ul>}
          </div>
        </div>
      )}
    </Section>
  );
}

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


function CellDetail({ cell, onClose }: { cell: Cell; onClose: () => void }) {
  const { L, locale: lang } = useI18n();
  const catalog = useProviderCatalog();
  const q = trpc.market.detail.useQuery({ dataset: cell.dataset, series: cell.series, categoryId: cell.categoryId, kind: cell.kind, basis: cell.basis, unit: cell.unit, buyerType: cell.buyerType, periodKind: cell.periodKind, period: cell.period, emirateCode: cell.emirateCode });
  const c = (q.data?.cell ?? cell) as Cell;
  const trend = (q.data?.trend ?? []) as Cell[];
  const unit = c.basis === "lump" ? "" : ` / ${unitLabel(c.unit, lang)}`;
  const place = c.emirateCode ? catalog.regionName(c.emirateCode) : L("جميع الإمارات", "All emirates");

  return (
    <section className="space-y-4" data-testid="mi-detail">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="text-xs text-muted-foreground">{L("مؤشر السوق › تفاصيل مجموعة المؤشر", "Market index › Index group detail")}</p>
          <h2 className="mt-1 text-xl font-bold">{L("مؤشر الأسعار:", "Price index:")} {catalog.categoryName(c.categoryId)} — {place}</h2>
          <div className="mt-2 flex flex-wrap gap-2">
            {c.dataset === "demo" && <Tag tone="gold">{L("بيانات تجريبية", "Demo data")}</Tag>}
            <ConfidenceTag c={c} />
            <Tag tone="neutral">{basisLabel(c.basis, c.unit, L, lang)} · {kindLabel(c.kind, L)} · {periodName(c.period, lang)}</Tag>
            <Tag tone="neutral">{L(SERIES[c.series].label[0], SERIES[c.series].label[1])}</Tag>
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
                  <MedianExplain />
                  <p className="mt-2 text-xs text-muted-foreground">{L("المتوسط (بعد استبعاد 10% من كل طرف):", "Mean (10% trimmed at each end):")} <Num>{fmtNum(c.trimmedMean ?? 0)} AED</Num> — {L("ليس هو الوسيط.", "not the median.")}</p>
                </>
              )}
            </div>
          </div>
        </div>
        <div className="surface p-5">
          <p className="text-sm font-semibold">{L("النطاق السعري", "Price range")}</p>
          {c.p25 === null ? <p className="mt-6 text-sm text-muted-foreground">{L("لا تُعرض قيمة.", "No value shown.")}</p> : (
            <div className="mt-4">
              {/* P19: each value under its own position; the extended range only here, for staff */}
              <PriceRangeBar low={c.p25} median={c.p50!} high={c.p75!} ends={c.p05 !== null && c.p95 !== null && c.p95 > c.p05 ? { from: c.p05, to: c.p95 } : undefined} />
            </div>
          )}
        </div>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <div className="surface p-5">
          {/* P20: no chart under two published months; a sensible axis margin */}
          <TrendChart points={trend.map((t) => ({ period: t.period, median: t.p50 }))} change={q.data?.change ?? null} unitSuffix={unit} />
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
            <p className="text-lg font-bold"><Num>{c.n}</Num> {c.series === "list" ? L("صنفاً مختلفاً مؤهلاً", "distinct eligible items") : L("معاملة مؤهلة", "eligible transactions")}</p>
            <p className="text-xs text-muted-foreground">{L(`من ${c.providers} مزوّداً و${c.buyers} مشترياً مستقلين، وأكبر حصة لمزوّد واحد ${Math.round(c.topShare * 100)}%. الحسابات التابعة لمنشأة أو مالك واحد تُحسب طرفاً واحداً.`, `From ${c.providers} independent providers and ${c.buyers} independent buyers; the largest provider holds ${Math.round(c.topShare * 100)}%. Accounts of one establishment or owner count as one party.`)}</p>
          </div>
        </div>
        <div className="surface flex items-start gap-3 p-5">
          <div className="grid size-10 shrink-0 place-items-center rounded-lg bg-teal/10 text-teal-600"><Database className="size-5" /></div>
          <div>
            <p className="font-semibold">{L("مصدر البيانات", "Data source")}</p>
            <p className="text-xs text-muted-foreground">{L(SERIES[c.series].explain[0], SERIES[c.series].explain[1])} {L("آخر بناء:", "Last build:")} {uaeTime(c.builtAt, lang)}</p>
            {(c.series === "award" || c.series === "list") && c.p50 !== null && <SourceLine className="mt-2" series={c.series} period={c.period} basis={c.basis === "rental_period" ? "unit" : c.basis} unit={c.unit} builtAt={String(c.builtAt)} />}
          </div>
        </div>
      </div>
    </section>
  );
}

/**
 * Phase 3: the fixed release users read (never the daily build), and which parts are on. Publishing freezes the last
 * good build; it shows nothing to anyone while the flags stay off.
 */
function ReleasePanel({ canManage }: { canManage: boolean }) {
  const { L, locale: lang } = useI18n();
  const ov = trpc.market.overview.useQuery();
  const utils = trpc.useUtils();
  const [reason, setReason] = useState("");
  const pub = trpc.market.publishRelease.useMutation({
    onSuccess: (r) => { toast.success(L(`نُشر الإصدار ${r.version} وسُجّل في سجل التدقيق`, `Release ${r.version} published and written to the audit log`)); setReason(""); void utils.market.invalidate(); },
    onError: (e) => toast.error(errMsg(e)),
  });
  const o = ov.data;
  if (!o) return null;
  const rel = o.release;
  const PART: Record<string, [string, string]> = { analytics: ["صفحة تحليلات السوق", "Market analytics page"], price_card: ["الأسعار المعتادة عند إنشاء الطلب", "Usual prices when creating a request"], offer_context: ["سياق السوق في مقارنة العروض", "Market context in the offer comparison"], ask: ["إجابات «اسأل لبيبد» عن الأسعار", "Ask LabiBid price answers"] };
  return (
    <Section title={L("إصدار النشر للمستخدمين", "Release for users")} description={L(`يقرأ المستخدمون إصداراً ثابتاً من بيانات «${o.usersDataset === "demo" ? "تجريبية" : "حقيقية"}» لا يتغير يومياً، وفيه الوسيط والنطاق المعتاد ونطاق العدد فقط (لا المئين 5 و95 ولا العدد الدقيق ولا فئات المشترين ولا الباقات). كل جزء معطّل حتى موافقة المالك النهائية بعد المراجعة القانونية والأمنية.`, `Users read a fixed release of the «${o.usersDataset}» data that does not change daily, holding only the median, the typical range and a count range (no 5th/95th percentile, exact count, buyer segments or packages). Every part stays off until the owner's final approval after the legal and security review.`)}>
      <div className="grid gap-4 lg:grid-cols-2" data-testid="mi-release">
        <div className="space-y-2 text-sm">
          {rel ? <p>{L(`الإصدار الحالي: ${rel.version} — ${rel.cells} مجموعة منشورة — من بناء ${uaeTime(rel.builtAt, lang)} — نُشر ${uaeTime(rel.publishedAt, lang)}`, `Current release: ${rel.version} — ${rel.cells} published groups — from the build of ${uaeTime(rel.builtAt, lang)} — published ${uaeTime(rel.publishedAt, lang)}`)}</p>
            : <p className="text-muted-foreground" data-testid="mi-no-release">{L("لم يُنشر أي إصدار بعد؛ لا يرى المستخدمون أي رقم حتى لو فُعّل جزء.", "No release yet; users see no figure even if a part were on.")}</p>}
          <ul className="space-y-1" data-testid="mi-parts">
            {(["buyer", "supply"] as const).map((aud) => Object.entries(o.parts[aud]).map(([k, on]) => (
              <li key={`${aud}-${k}`} className="flex items-center justify-between gap-2 rounded-md border border-border px-2 py-1 text-xs">
                <span>{aud === "buyer" ? L("المشترون", "Buyers") : L("المزودون والتجار", "Providers and merchants")} · {PART[k] ? L(PART[k][0], PART[k][1]) : k}</span>
                {on ? <Tag tone="amber">{L("مفعّل", "On")}</Tag> : <Tag tone="neutral">{L("معطّل", "Off")}</Tag>}
              </li>
            )))}
          </ul>
        </div>
        {canManage && (
          <div className="space-y-2">
            <Textarea value={reason} onChange={(e) => setReason(e.target.value)} placeholder={L("سبب النشر (إلزامي، 5 أحرف على الأقل)", "Reason (required, at least 5 characters)")} aria-label={L("سبب النشر", "Reason")} data-testid="mi-release-reason" />
            <Button onClick={() => pub.mutate({ reason })} disabled={pub.isPending || reason.trim().length < 5 || !o.lastOk} data-testid="mi-release-publish">{L("نشر إصدار من آخر بناء سليم", "Publish a release from the last good build")}</Button>
            <p className="text-[11px] text-muted-foreground">{L("النشر لا يفعّل أي جزء. التأخير يُطبَّق عند القراءة: 30 يوماً للمشترين و60 للمزودين والتجار من نهاية الفترة.", "Publishing turns nothing on. The delay applies on reading: 30 days for buyers and 60 for providers and merchants from the end of the period.")}</p>
          </div>
        )}
      </div>
    </Section>
  );
}

/** P21: how the figures are calculated, stated once and exactly. */
function Methodology() {
  const { L } = useI18n();
  return (
    <Section title={L("طريقة الحساب", "How the figures are calculated")}>
      <ul className="list-disc space-y-1.5 ps-5 text-sm text-muted-foreground" data-testid="mi-methodology">
        <li>{L("كل معاملة مؤهلة ومتجانسة تُحسب مرة واحدة بوزن متساوٍ داخل مجموعة المؤشر، مهما كانت قيمتها أو كميتها.", "Each eligible, comparable transaction counts once with equal weight in its index group, whatever its value or quantity.")}</li>
        <li>{L("البنود المتعددة في المعاملة نفسها وضمن المجموعة نفسها تُدمج في قيمة واحدة: سعر الوحدة الصافي المرجّح بالكمية؛ والمبالغ المقطوعة تُجمع.", "Several lines of one transaction in the same group become one value: the quantity-weighted net unit price; lump sums are added up.")}</li>
        <li>{L("السعر الصافي = قبل الضريبة وبعد خصم البند، ودون رسوم النقل والتركيب.", "Net price = before VAT, after the line discount, without transport and installation fees.")}</li>
        <li>{L("الوسيط والمئينات بالاستيفاء الخطي بين القيم المرتبة (الطريقة 7 المعيارية)، والمتوسط بعد استبعاد 10% من كل طرف.", "Median and percentiles by linear interpolation between ordered values (standard type 7); the mean trims 10% at each end.")}</li>
        <li>{L("القيم تُحفظ بدقة الفلس، والتقريب للعرض فقط وليس أثناء الحساب.", "Values are kept to the fils; rounding happens for display only, never during the calculation.")}</li>
      </ul>
    </Section>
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

function BuildLog() {
  const { L, locale: lang } = useI18n();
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
                  <td className="px-3 py-2">{uaeTime(b.startedAt, lang)}</td>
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
