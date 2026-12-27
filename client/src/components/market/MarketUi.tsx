/**
 * Market index — shared pieces for every account's screens (phase 3). They only show what the server's read layer
 * returns (medians, typical ranges, count bands): no number is calculated here except positions on a bar.
 * P19: each value sits under its own position on the range bar. P20: a single published month is a sentence, not a chart.
 * P22: one fixed «source of this price» line on every price card.
 */
import type { ReactNode } from "react";
import { ArrowDownRight, ArrowUpRight, Database, Info } from "lucide-react";
import { CartesianGrid, Line, LineChart, XAxis, YAxis } from "recharts";
import { useI18n } from "@/i18n";
import { trpc } from "@/lib/trpc";
import { fmtNum } from "@/lib/format";
import { ChartContainer, ChartTooltip, ChartTooltipContent, type ChartConfig } from "@/components/ui/chart";
import { Num, Tag } from "@/components/app/ui";
import { cn } from "@/lib/utils";
import { periodName, periodSpan, unitLabel, type NBand } from "@shared/marketIndex";

export type Basis = "unit" | "lump" | "rental_period";
export type SeriesKey = "award" | "list";

export const SERIES_TEXT: Record<SeriesKey, { label: [string, string]; explain: [string, string]; what: [string, string] }> = {
  award: {
    label: ["أسعار الترسيات", "Award prices"],
    explain: ["أسعار الترسية التاريخية بعد توقيع العقد من الطرفين، لكل معاملة مرة واحدة بوزن متساوٍ.", "Historical award prices after both parties signed the contract, each transaction once, with equal weight."],
    what: ["معاملة", "transactions"],
  },
  list: {
    label: ["أسعار القوائم المعلنة", "Published list prices"],
    explain: ["أسعار معلنة في كتالوجات التجار، مجمّعة، وليست معاملات فعلية. الجملة منفصلة عن التجزئة.", "Prices published in merchants' catalogues, aggregated; not actual transactions. Wholesale apart from retail."],
    what: ["صنفاً", "items"],
  },
};

/** The status of the market parts for the account in use (the server still checks every call). */
export function useMarketStatus(account: string | undefined) {
  return trpc.marketView.status.useQuery({ account: account ?? "buyer" }, { enabled: Boolean(account), staleTime: 60_000, retry: false });
}

export const money = (v: number) => fmtNum(v);
export function bandText(n: NBand, series: SeriesKey, L: (a: string, b: string) => string) {
  const [ar, en] = SERIES_TEXT[series].what;
  const range = n.to === null ? `${n.from}+` : `${n.from}–${n.to}`;
  return L(`${range} ${ar}`, `${range} ${en}`);
}
export function basisText(basis: Basis, unit: string | null, L: (a: string, b: string) => string, lang: string) {
  if (basis === "lump") return L("مبلغ مقطوع للبند", "Lump sum per line");
  return L(`لكل ${unitLabel(unit, lang)}`, `Per ${unitLabel(unit, lang)}`);
}
export const kindText = (k: string, L: (a: string, b: string) => string) =>
  k === "supply" ? L("توريد", "Supply") : k === "rental" ? L("تأجير", "Rental") : k === "maintenance" ? L("صيانة دورية", "Maintenance") : L("خدمة", "Service");

export function DemoBadge({ show }: { show?: boolean }) {
  const { t } = useI18n();
  return show ? <Tag tone="gold">{t("mi.demo")}</Tag> : null;
}
/** M-MI5: the badge says how it is decided (stats.ts confidence), in plain words and without the thresholds' values. */
export function confidenceWhy(c: "high" | "medium" | null | undefined, L: (ar: string, en: string) => string) {
  if (c === "high") return L("عالية: عدد المعاملات والمزوّدين والمشترين يبلغ ضعف حد النشر على الأقل، والأسعار متقاربة.", "High: transactions, providers and buyers are at least twice the publishing threshold, and prices are close together.");
  if (c === "medium") return L("متوسطة: البيانات تبلغ حد النشر، لكنها أقل من ضعفه أو الأسعار متباعدة.", "Medium: the data meets the publishing threshold, but not twice it, or prices are spread out.");
  return L("غير كافية: لم تبلغ البيانات حد النشر، فلا يُعرض رقم.", "Not enough: the data is below the publishing threshold, so no figure is shown.");
}
export function ConfidenceBadge({ c }: { c: "high" | "medium" | null | undefined }) {
  const { t, L } = useI18n();
  const why = confidenceWhy(c, L);
  const tag = c === "high" ? <Tag tone="green">{t("mi.confHigh")}</Tag> : c === "medium" ? <Tag tone="teal">{t("mi.confMedium")}</Tag> : <Tag tone="neutral">{t("mi.notEnough")}</Tag>;
  return <span title={why} aria-label={why} data-testid="mi-confidence" className="inline-flex cursor-help">{tag}</span>;
}

/** The two series as tabs, each with its own name and explanation; never «all» (owner decision: sources are not mixed). */
export function SourceTabs({ value, onChange }: { value: SeriesKey; onChange: (v: SeriesKey) => void }) {
  const { L } = useI18n();
  return (
    <div className="space-y-2">
      <div role="tablist" aria-label={L("مصدر الأسعار", "Price source")} className="flex flex-wrap gap-1 rounded-lg bg-muted p-1" data-testid="mi-source-tabs">
        {(Object.keys(SERIES_TEXT) as SeriesKey[]).map((k) => (
          <button key={k} type="button" role="tab" aria-selected={value === k} onClick={() => onChange(k)} data-testid={`mi-source-${k}`}
            className={cn("flex-1 rounded-md px-3 py-1.5 text-sm font-medium transition-colors sm:flex-none", value === k ? "bg-card text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground")}>
            {L(...SERIES_TEXT[k].label)}
          </button>
        ))}
      </div>
      <p className="text-xs text-muted-foreground" data-testid="mi-source-explain">{L(...SERIES_TEXT[value].explain)}</p>
    </div>
  );
}

/** «Not enough data»: a clear state with no number at all (owner decision). */
export function NotEnoughData({ hint, children }: { hint?: ReactNode; children?: ReactNode }) {
  const { t } = useI18n();
  return (
    <div className="rounded-xl border border-dashed border-border p-4 text-sm" data-testid="mi-not-enough">
      <p className="flex items-center gap-2 font-medium"><Info className="size-4 text-muted-foreground" aria-hidden />{t("mi.notEnough")}</p>
      <p className="mt-1 text-xs text-muted-foreground">{hint ?? t("mi.notEnoughHint")}</p>
      {children}
    </div>
  );
}

/**
 * P22: one line, the same on every price card: source · period (from–to) · basis and unit · currency · before VAT,
 * after discount, without transport and installation · last update.
 */
export function SourceLine({ series, period, basis, unit, builtAt, version, className }: { series: SeriesKey; period: string; basis: Basis; unit: string | null; builtAt?: string | null; version?: number | null; className?: string }) {
  const { L, t, locale: lang } = useI18n();
  const span = periodSpan(period);
  return (
    <p className={cn("flex items-start gap-1.5 text-[11px] leading-relaxed text-muted-foreground", className)} data-testid="mi-source-line">
      <Database className="mt-0.5 size-3.5 shrink-0" aria-hidden />
      <span>
        {L("المصدر:", "Source:")} {L(...SERIES_TEXT[series].label)} · {L("الفترة:", "Period:")} {periodName(period, lang)} (<span dir="ltr">{span.from} – {span.to}</span>) · {basisText(basis, unit, L, lang)} · {L("بالدرهم الإماراتي", "in AED")} · {t("mi.beforeTax")}، {L("بعد الخصم، ودون النقل والتركيب", "after discount, without transport and installation")}
        {builtAt && <> · {t("mi.lastUpdate")}: {uaeDate(builtAt, lang)}</>}{version ? <> · {L(`الإصدار ${version}`, `Release ${version}`)}</> : null}
      </span>
    </p>
  );
}
export function uaeDate(v: string | Date, lang: string) {
  const d = new Date(v);
  if (!Number.isFinite(d.getTime())) return "—";
  return new Intl.DateTimeFormat(lang === "ar" ? "ar-AE-u-nu-latn" : "en-GB", { timeZone: "Asia/Dubai", day: "numeric", month: "long", year: "numeric" }).format(d);
}

/** How the median is explained to people (P21): simple and exact. */
export function MedianExplain() {
  const { L } = useI18n();
  return <p className="mt-1 text-xs text-muted-foreground">{L("نصف المعاملات المؤهلة كانت بسعر أقل منه ونصفها بسعر أعلى. كل معاملة تُحسب مرة واحدة بوزن متساوٍ، والرقم مقرّب للعرض فقط.", "Half of the eligible transactions were below it and half above. Each transaction counts once with equal weight; the figure is rounded for display only.")}</p>;
}

type Marker = { key: string; label: string; value: number };
/**
 * The range bar (P19): the typical range (25th–75th percentile) and the median, each value written under its own
 * position. `ends` (staff only) adds the extended range as the bar's edges, labelled at the edges themselves.
 * `markers` puts the buyer's own offers on the same scale.
 */
export function PriceRangeBar({ low, median, high, ends, markers = [], testId = "mi-range" }: { low: number; median: number; high: number; ends?: { from: number; to: number }; markers?: Marker[]; testId?: string }) {
  const { L, t } = useI18n();
  const values = [low, high, ...markers.map((m) => m.value), ...(ends ? [ends.from, ends.to] : [])];
  const pad = ends ? 0 : Math.max((high - low) * 0.35, high * 0.05, 1);
  const from = ends ? ends.from : Math.max(0, Math.min(...values) - pad);
  const to = ends ? ends.to : Math.max(...values) + pad;
  const span = to - from || 1;
  const pct = (v: number) => Math.min(100, Math.max(0, ((v - from) / span) * 100));
  // a label never leaves the bar: centred on its point, pulled in near the edges
  const labelStyle = (v: number) => { const p = pct(v); return { left: `${p}%`, transform: `translateX(${p < 12 ? "0" : p > 88 ? "-100%" : "-50%"})` }; };
  return (
    <div className="px-1" data-testid={testId}>
      <div className="relative h-5 text-[11px]" dir="ltr">
        <span className="absolute top-0 whitespace-nowrap font-semibold text-teal-700 dark:text-teal-300" style={labelStyle(median)} data-testid="mi-label-median"><Num>{money(median)}</Num></span>
      </div>
      <div className="relative h-2 rounded-full bg-muted" dir="ltr">
        {ends && <div className="absolute inset-y-0 rounded-full bg-teal/15" style={{ left: "0%", right: "0%" }} />}
        <div className="absolute inset-y-0 rounded-full bg-teal/50" style={{ left: `${pct(low)}%`, right: `${100 - pct(high)}%` }} />
        <div className="absolute -top-1.5 size-5 -translate-x-1/2 rounded-full border-4 border-teal bg-background" style={{ left: `${pct(median)}%` }} aria-hidden />
        {markers.map((m) => (
          <div key={m.key} className="absolute -top-3 -translate-x-1/2" style={{ left: `${pct(m.value)}%` }} data-testid="mi-offer-marker">
            <div className="mx-auto h-8 w-0.5 bg-navy dark:bg-white" />
          </div>
        ))}
      </div>
      <div className="relative mt-1 h-5 text-[11px]" dir="ltr">
        <span className="absolute whitespace-nowrap" style={labelStyle(low)} data-testid="mi-label-low"><Num>{money(low)}</Num></span>
        <span className="absolute whitespace-nowrap" style={labelStyle(high)} data-testid="mi-label-high"><Num>{money(high)}</Num></span>
      </div>
      {ends && (
        <div className="mt-0.5 flex justify-between text-[11px] text-muted-foreground" dir="ltr" data-testid="mi-label-ends">
          <Num>{money(ends.from)}</Num><Num>{money(ends.to)}</Num>
        </div>
      )}
      {markers.length > 0 && (
        <div className="relative mt-1 h-5 text-[11px]" dir="ltr">
          {markers.map((m) => <span key={m.key} className="absolute whitespace-nowrap font-semibold" style={labelStyle(m.value)}>{m.label}</span>)}
        </div>
      )}
      <ul className="mt-2 space-y-1 text-xs text-muted-foreground" data-testid="mi-range-legend">
        <li className="flex flex-wrap items-center gap-2"><span className="inline-block h-2 w-5 rounded-full bg-teal/50" aria-hidden />{t("mi.typical")} {L("(المئين 25–75: نصف المعاملات):", "(25th–75th percentile: half of the transactions):")} <Num>{money(low)} – {money(high)} AED</Num></li>
        <li className="flex flex-wrap items-center gap-2"><span className="inline-block size-3 rounded-full border-2 border-teal" aria-hidden />{t("mi.median")}: <Num>{money(median)} AED</Num></li>
        {ends && <li className="flex flex-wrap items-center gap-2"><span className="inline-block h-2 w-5 rounded-full bg-teal/15" aria-hidden />{L("النطاق الممتد (المئين 5–95، للإدارة فقط):", "Extended range (5th–95th percentile, staff only):")} <Num>{money(ends.from)} – {money(ends.to)} AED</Num></li>}
        {markers.length > 0 && <li className="flex flex-wrap items-center gap-2"><span className="inline-block h-3 w-0.5 bg-navy dark:bg-white" aria-hidden />{L("عروضك أنت على هذا الطلب (لا يراها أحد غيرك)", "Your own offers on this request (no one else sees them)")}</li>}
      </ul>
    </div>
  );
}

const trendConfig = { median: { label: "Median", color: "var(--color-teal, #0f766e)" } } satisfies ChartConfig;
/**
 * The trend (P20): with fewer than two published months there is no chart, only a sentence; months without a
 * published value stay empty; the axis keeps a sensible margin so a small change does not look like a swing.
 */
export function TrendChart({ points, change, unitSuffix = "" }: { points: Array<{ period: string; median: number | null }>; change: { pct: number } | null; unitSuffix?: string }) {
  const { L, locale: lang } = useI18n();
  const shown = points.filter((p) => p.median !== null) as Array<{ period: string; median: number }>;
  const head = (
    <div className="flex items-center justify-between gap-2">
      <p className="text-sm font-semibold">{L("اتجاه السعر الوسيط", "Median price trend")}{points.length > 0 && <span className="ms-1 font-normal text-muted-foreground">({periodName(points[0].period, lang)} – {periodName(points[points.length - 1].period, lang)})</span>}</p>
      {change === null ? <span className="text-xs text-muted-foreground" data-testid="mi-no-change">{L("لا يتوفر اتجاه بعد", "No trend yet")}</span> : (
        // neutral colour: a fall is good for a buyer and not for a provider (decision 15)
        <span className="inline-flex items-center gap-1 rounded-md bg-muted px-2 py-0.5 text-xs font-medium" data-testid="mi-change">{change.pct >= 0 ? <ArrowUpRight className="size-3.5" aria-hidden /> : <ArrowDownRight className="size-3.5" aria-hidden />}<Num>{change.pct >= 0 ? "+" : ""}{change.pct.toFixed(1)}%</Num></span>
      )}
    </div>
  );
  if (shown.length < 2) {
    return (
      <div>
        {head}
        <p className="mt-4 text-sm text-muted-foreground" data-testid="mi-single-point">
          {shown.length === 1
            ? L(`شهر واحد منشور: ${periodName(shown[0].period, lang)} — الوسيط ${money(shown[0].median)} درهم${unitSuffix}. يظهر الاتجاه بعد شهرين متتاليين منشورين.`, `One published month: ${periodName(shown[0].period, lang)} — median AED ${money(shown[0].median)}${unitSuffix}. The trend appears after two consecutive published months.`)
            : L("لا توجد أشهر منشورة بعد. الأشهر التي لا تحقق حدود النشر تبقى فارغة ولا تُقدَّر.", "No published months yet. Months below the thresholds stay empty and are never estimated.")}
        </p>
      </div>
    );
  }
  const min = Math.min(...shown.map((p) => p.median)), max = Math.max(...shown.map((p) => p.median));
  const margin = Math.max((max - min) * 0.5, max * 0.1, 1);
  return (
    <div>
      {head}
      <ChartContainer config={trendConfig} className="mt-3 aspect-auto h-52 w-full" data-testid="mi-trend">
        <LineChart data={points.map((p) => ({ period: periodName(p.period, lang), median: p.median }))} margin={{ left: 8, right: 8, top: 8 }}>
          <CartesianGrid vertical={false} />
          <XAxis dataKey="period" tickLine={false} axisLine={false} reversed={lang === "ar"} tick={{ fontSize: 11 }} />
          <YAxis tickLine={false} axisLine={false} width={52} orientation={lang === "ar" ? "right" : "left"} domain={[Math.max(0, Math.floor(min - margin)), Math.ceil(max + margin)]} tick={{ fontSize: 11 }} />
          <ChartTooltip content={<ChartTooltipContent />} />
          <Line dataKey="median" type="monotone" stroke="var(--color-median)" strokeWidth={2} dot connectNulls={false} />
        </LineChart>
      </ChartContainer>
    </div>
  );
}

/** «Indicative» and «before VAT», the same words everywhere (dictionary). */
export function IndicativeNote({ className, taxSaid = false }: { className?: string; /** M-MI4: a SourceLine on the page already says «before VAT» */ taxSaid?: boolean }) {
  const { t } = useI18n();
  return <p className={cn("text-[11px] text-muted-foreground", className)}>{t("mi.indicative")}{!taxSaid && <> · {t("mi.beforeTax")}</>}</p>;
}
