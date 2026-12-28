/**
 * «تحليلات السوق» (reference image 1) and «تفاصيل مؤشر السعر» (reference image 4): one page for the four accounts,
 * its content by account (buyers: award and list prices, their own categories first; providers and merchants:
 * historical, aggregated, 60-day delay, no pricing advice). Every number comes from the server's read layer; with a flag
 * off the server refuses and this page says the feature is not available. Loaded only when opened (L5).
 */
import { useMemo, useState } from "react";
import { Input } from "@/components/ui/input";
import { Link, useLocation, useParams, useSearchParams } from "wouter";
import { ArrowRight, BarChart3, CalendarRange, ClipboardCheck, Info, Layers, MapPin, Search, ShieldAlert, Tag as TagIcon, TrendingUp } from "lucide-react";
import { CartesianGrid, Line, LineChart, XAxis, YAxis } from "recharts";
import { useI18n } from "@/i18n";
import { trpc } from "@/lib/trpc";
import { workspaceOf } from "@/lib/me";
import { useAccountKey } from "@/components/app/HeaderMenus";
import { ChartContainer, ChartTooltip, ChartTooltipContent, type ChartConfig } from "@/components/ui/chart";
import { EmptyState, ErrorState, Note, Num, PageHeader, PageSkeleton, Section, SimpleSelect, StatCard, Tag } from "@/components/app/ui";
import { useProviderCatalog } from "@/pages/provider/_shared";
import { periodName, periodSpan } from "@shared/marketIndex";
import {
  ConfidenceBadge, confidenceWhy, DemoBadge, IndicativeNote, MedianExplain, NotEnoughData, PriceRangeBar, SERIES_TEXT, SourceLine, SourceTabs, TrendChart,
  bandText, basisText, kindText, money, uaeDate, useMarketStatus, type Basis, type SeriesKey,
} from "@/components/market/MarketUi";

const ROOT: Record<string, string> = { buyer: "/app", company: "/company", provider: "/provider", supplier: "/supplier" };

function useBase() {
  const [path] = useLocation();
  const [search] = useSearchParams();
  const ws = workspaceOf(path);
  const org = search.get("org");
  return { root: ROOT[ws] ?? "/app", org, withOrg: (q: URLSearchParams) => { if (org) q.set("org", org); return q.toString(); } };
}

/** The page is there for direct links too; with the part off it explains instead of showing anything. */
function Unavailable() {
  const { L } = useI18n();
  return (
    <div className="mx-auto max-w-2xl" data-testid="mi-unavailable">
      <PageHeader title={L("تحليلات السوق", "Market analytics")} />
      <EmptyState icon={<ShieldAlert className="size-6" />} title={L("تحليلات السوق غير متاحة حالياً", "Market analytics is not available yet")}
        hint={L("ستتاح مؤشرات الأسعار بعد اكتمال المراجعة. لا تُعرض أي أرقام قبل ذلك.", "Price indicators will be available after the review is complete. No figures are shown before then.")} />
    </div>
  );
}

export default function MarketAnalyticsPage() {
  const account = useAccountKey();
  const status = useMarketStatus(account);
  const params = useParams<{ categoryId?: string }>();
  if (!account || status.isLoading) return <PageSkeleton />;
  if (status.error) return <ErrorState error={status.error} onRetry={() => void status.refetch()} />;
  if (!status.data?.analytics) return <Unavailable />;
  return params.categoryId ? <Detail account={account} categoryId={params.categoryId} /> : <Overview account={account} audience={status.data.audience} />;
}

const indexConfig = { index: { label: "Index", color: "var(--color-teal, #0f766e)" } } satisfies ChartConfig;

function Overview({ account, audience }: { account: string; audience: "buyer" | "supply" }) {
  const { L, locale: lang } = useI18n();
  const catalog = useProviderCatalog();
  const { root, withOrg } = useBase();
  const [series, setSeries] = useState<SeriesKey>("award");
  const [periodKind, setPeriodKind] = useState<"quarter" | "year">("quarter");
  const [period, setPeriod] = useState<string>("");
  const [emirate, setEmirate] = useState<string>("");
  const q = trpc.marketView.overview.useQuery({ account, series, periodKind, period: period || undefined, emirateCode: emirate || null }, { staleTime: 300_000, retry: false });
  const data = q.data;
  const mine = useMemo(() => new Set(data?.mine ?? []), [data?.mine]);
  // M-MI3: a text search on the category name (Arabic or English) inside the published rows; nothing new is fetched
  const [search, setSearch] = useState("");
  const allRows = useMemo(() => [...(data?.rows ?? [])].sort((a, b) => Number(mine.has(b.categoryId)) - Number(mine.has(a.categoryId))), [data?.rows, mine]);
  const rows = useMemo(() => {
    const term = search.trim().toLowerCase();
    return term ? allRows.filter((r) => catalog.categoryName(r.categoryId).toLowerCase().includes(term)) : allRows;
  }, [allRows, search, catalog]);
  const detailHref = (r: (typeof rows)[number]) => `${root}/market/${r.categoryId}?${withOrg(new URLSearchParams({ series: r.series, kind: r.kind, basis: r.basis, unit: r.unit ?? "", periodKind: data?.periodKind ?? "quarter", ...(emirate ? { emirate } : {}) }))}`;

  return (
    <div className="space-y-5" data-testid="mi-analytics">
      <PageHeader
        title={L("تحليلات السوق", "Market analytics")}
        subtitle={audience === "buyer"
          ? L("أسعار مجمّعة من معاملات المنصة لتقدير الميزانية ومقارنة العروض. استرشادية، ولا تلزمك باختيار الأرخص.", "Aggregated prices from the platform's transactions, to plan a budget and compare offers. Indicative; you need not choose the cheapest.")
          : L("مؤشرات تاريخية ومجمّعة عن السوق. لا تتضمن توصيات تسعير ولا أي معلومة عن عروض المنافسين.", "Historical, aggregated market indicators. No pricing advice and no information about competitors' offers.")}
        badge={<div className="flex flex-wrap gap-2"><DemoBadge show={data?.demo} />{data?.release && <Tag tone="neutral">{L("آخر تحديث:", "Last update:")} {uaeDate(data.release.publishedAt, lang)}</Tag>}</div>}
      />
      <Note icon={<Info className="size-4" />} data-testid="mi-delay-note">
        {L(`تظهر كل فترة بعد ${data?.delayDays ?? (audience === "buyer" ? 30 : 60)} يوماً من نهايتها، ومن إصدار منشور ثابت لا يتغير يومياً. لا يُعرض أي سعر فردي ولا هوية أي طرف، والعدد يُعرض نطاقاً.`, `Each period appears ${data?.delayDays ?? (audience === "buyer" ? 30 : 60)} days after it ends, from a fixed published release that does not change daily. No individual price or party is shown, and counts are ranges.`)}
      </Note>

      <Section>
        <div className="grid gap-4 lg:grid-cols-[1fr_auto] lg:items-start">
          <SourceTabs value={series} onChange={(v) => { setSeries(v); setPeriod(""); }} />
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3 lg:w-[34rem]">
            <SimpleSelect ariaLabel={L("الإمارة", "Emirate")} value={emirate} onChange={(v) => { setEmirate(v); setPeriod(""); }} options={[{ value: "", label: L("جميع الإمارات", "All emirates") }, ...catalog.regionOptions()]} />
            {series === "list"
              ? <SimpleSelect ariaLabel={L("نوع الفترة", "Period type")} value="month" onChange={() => undefined} options={[{ value: "month", label: L("لقطة شهرية", "Monthly snapshot") }]} disabled />
              : <SimpleSelect ariaLabel={L("نوع الفترة", "Period type")} value={periodKind} onChange={(v) => { setPeriodKind(v as "quarter" | "year"); setPeriod(""); }} options={[{ value: "quarter", label: L("ربع سنة", "Quarter") }, { value: "year", label: L("سنة", "Year") }]} />}
            <SimpleSelect ariaLabel={L("الفترة", "Period")} value={period || data?.period || ""} onChange={setPeriod} disabled={!data?.periods.length}
              options={(data?.periods ?? []).map((p) => ({ value: p, label: periodName(p, lang) }))} placeholder={L("لا توجد فترات", "No periods")} />
          </div>
        </div>
      </Section>

      {q.isLoading ? <PageSkeleton /> : q.error ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : !data?.period ? (
        <NotEnoughData hint={L("لا توجد فترة منشورة لهذا المصدر بعد (أو لم تنقضِ مدة التأخير). لا تُعرض أي أرقام.", "No published period for this source yet (or the delay has not passed). No figures are shown.")} />
      ) : (
        <>
          <div className="grid gap-4 sm:grid-cols-3">
            <StatCard label={L("تصنيفات بأسعار منشورة", "Categories with published prices")} value={<Num>{data.categories}</Num>} icon={<Layers className="size-4" />} tone="teal" hint={emirate ? catalog.regionName(emirate) : L("جميع الإمارات", "All emirates")} />
            <StatCard label={L("تغيّر المؤشر النسبي (آخر شهر)", "Relative index change (last month)")} icon={<TrendingUp className="size-4" />}
              value={data.indexChange === null ? <span className="text-base font-medium text-muted-foreground" data-testid="mi-no-index-change">{L("لا يتوفر بعد", "Not yet")}</span> : <Num>{data.indexChange >= 0 ? "+" : ""}{data.indexChange.toFixed(1)}%</Num>}
              hint={L("متوسط متساوي الأوزان لتغير الوسيط في التصنيفات المنشورة في الشهرين", "Equal-weight mean of the median change across categories published in both months")} />
            <StatCard label={L("الفترة المعروضة", "Period shown")} icon={<CalendarRange className="size-4" />} value={<span className="text-lg">{periodName(data.period, lang)}</span>}
              hint={<span dir="ltr">{periodSpan(data.period).from} – {periodSpan(data.period).to}</span>} />
          </div>

          <Section title={L("المؤشر النسبي لجميع التصنيفات (الأساس 100)", "Relative index, all categories (base 100)")} description={L("جمع أسعار تصنيفات مختلفة بالدرهم لا معنى له، فيُعرض اتجاه نسبي من الأسعار المنشورة فقط، ويتوقف عند أي شهر لا يكفي فيه 3 تصنيفات.", "Adding up prices of different categories in AED is meaningless, so a relative trend from published prices only is shown; it stops at any month with fewer than 3 categories.")}>
            {data.index.length < 2 ? <NotEnoughData hint={L("لا يتوفر مؤشر نسبي بعد: يلزم شهران متتاليان فيهما 3 تصنيفات منشورة على الأقل.", "No relative index yet: it needs two consecutive months with at least 3 published categories.")} /> : (
              <ChartContainer config={indexConfig} className="aspect-auto h-56 w-full" data-testid="mi-index-chart">
                <LineChart data={data.index.map((p) => ({ period: periodName(p.period, lang), index: p.index }))} margin={{ left: 8, right: 8, top: 8 }}>
                  <CartesianGrid vertical={false} />
                  <XAxis dataKey="period" tickLine={false} axisLine={false} reversed={lang === "ar"} tick={{ fontSize: 11 }} />
                  <YAxis tickLine={false} axisLine={false} width={44} orientation={lang === "ar" ? "right" : "left"} domain={[(min: number) => Math.floor(Math.min(min, 90)), (max: number) => Math.ceil(Math.max(max, 110))]} tick={{ fontSize: 11 }} />
                  <ChartTooltip content={<ChartTooltipContent />} />
                  <Line dataKey="index" type="monotone" stroke="var(--color-index)" strokeWidth={2} dot />
                </LineChart>
              </ChartContainer>
            )}
          </Section>

          <Section title={audience === "buyer" ? L("التصنيفات ذات الأسعار المنشورة", "Categories with published prices") : L("التصنيفات في السوق", "Categories in the market")}
            description={L("مرتبة حسب نطاق عدد المعاملات، وتصنيفاتك أولاً. اضغط تصنيفاً لتفاصيله.", "Ordered by the range of transactions, your categories first. Open one for its detail.")}>
            {allRows.length > 0 && (
              <div className="relative mb-3 max-w-sm">
                <Search className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
                <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder={L("ابحث عن تصنيف…", "Search a category…")} aria-label={L("ابحث عن تصنيف", "Search a category")} className="ps-9" data-testid="mi-search" />
              </div>
            )}
            {allRows.length > 0 && rows.length === 0 ? <p className="py-6 text-center text-sm text-muted-foreground" data-testid="mi-search-empty">{L("لا تصنيف يطابق البحث.", "No category matches the search.")}</p> : rows.length === 0 ? <NotEnoughData /> : (
              <div className="scroll-x">
                <table className="w-full min-w-[640px] text-sm" data-testid="mi-table">
                  <thead className="bg-muted/50 text-xs text-muted-foreground"><tr>
                    <th className="px-3 py-2 text-start font-medium">{L("التصنيف", "Category")}</th>
                    <th className="px-3 py-2 text-start font-medium">{L("أساس التسعير", "Pricing basis")}</th>
                    <th className="px-3 py-2 text-end font-medium">{L("الوسيط (AED)", "Median (AED)")}</th>
                    <th className="px-3 py-2 text-end font-medium">{L("النطاق المعتاد", "Typical range")}</th>
                    <th className="px-3 py-2 text-end font-medium">{L("العدد", "Count")}</th>
                    <th className="px-3 py-2 text-end font-medium">{L("التغير", "Change")}</th>
                  </tr></thead>
                  <tbody className="divide-y divide-border">
                    {rows.map((r) => (
                      <tr key={`${r.categoryId}|${r.kind}|${r.basis}|${r.unit}`} className="hover:bg-muted/40" data-testid="mi-row">
                        <td className="px-3 py-2"><Link href={detailHref(r)} className="font-medium text-teal-700 hover:underline dark:text-teal-300">{catalog.categoryName(r.categoryId)}</Link>{mine.has(r.categoryId) && <Tag tone="teal" className="ms-2">{L("من تصنيفاتك", "Yours")}</Tag>}</td>
                        <td className="px-3 py-2 text-xs">{basisText(r.basis as Basis, r.unit, L, lang)} · {kindText(r.kind, L)}</td>
                        <td className="px-3 py-2 text-end"><Num className="font-semibold">{money(r.median)}</Num></td>
                        <td className="px-3 py-2 text-end"><Num>{money(r.typicalLow)} – {money(r.typicalHigh)}</Num></td>
                        <td className="px-3 py-2 text-end text-xs">{bandText(r.transactions, r.series, L)}</td>
                        <td className="px-3 py-2 text-end text-xs">{r.change ? <Num>{r.change.pct >= 0 ? "+" : ""}{r.change.pct.toFixed(1)}%</Num> : <span className="text-muted-foreground">—</span>}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <IndicativeNote className="mt-3" />
            <p className="mt-1 text-[11px] text-muted-foreground">{L(SERIES_TEXT[series].explain[0], SERIES_TEXT[series].explain[1])} {L("بالدرهم، بعد الخصم، ودون النقل والتركيب.", "In AED, after discount, without transport and installation.")}</p>
          </Section>
        </>
      )}
    </div>
  );
}

function Detail({ account, categoryId }: { account: string; categoryId: string }) {
  const { L, locale: lang } = useI18n();
  const catalog = useProviderCatalog();
  const { root, withOrg } = useBase();
  const [search] = useSearchParams();
  const series = (search.get("series") === "list" ? "list" : "award") as SeriesKey;
  const kind = (search.get("kind") ?? "service") as "service" | "supply" | "rental" | "maintenance";
  const basis = (search.get("basis") ?? "unit") as Basis;
  const unit = search.get("unit") || null;
  const [periodKind, setPeriodKind] = useState<"quarter" | "year">(search.get("periodKind") === "year" ? "year" : "quarter");
  const [emirate, setEmirate] = useState<string>(search.get("emirate") ?? "");
  const [period, setPeriod] = useState("");
  const q = trpc.marketView.detail.useQuery({ account, series, categoryId, kind, basis, unit, periodKind, period: period || undefined, emirateCode: emirate || null }, { staleTime: 300_000, retry: false });
  const d = q.data;
  const back = `${root}/market${withOrg(new URLSearchParams()) ? `?${withOrg(new URLSearchParams())}` : ""}`;
  const place = emirate ? catalog.regionName(emirate) : L("جميع الإمارات", "All emirates");
  const unitSuffix = basis === "lump" ? "" : ` ${basisText(basis, unit, L, lang)}`;

  return (
    <div className="space-y-5" data-testid="mi-detail-page">
      <nav className="text-xs text-muted-foreground" aria-label={L("مسار التنقل", "Breadcrumb")} data-testid="mi-breadcrumb">
        <Link href={back} className="hover:underline">{L("تحليلات السوق", "Market analytics")}</Link> › <span>{L("مؤشر الأسعار", "Price index")}</span> › <span className="text-foreground">{L("تفاصيل المؤشر", "Index detail")}</span>
      </nav>
      <PageHeader
        title={<>{L("مؤشر الأسعار:", "Price index:")} {catalog.categoryName(categoryId)} — {place}</>}
        badge={<div className="flex flex-wrap gap-2"><DemoBadge show={d?.demo} /><ConfidenceBadge c={d?.cell?.confidence} /><Tag tone="neutral">{basisText(basis, unit, L, lang)} · {kindText(kind, L)}</Tag><Tag tone="neutral">{L(...SERIES_TEXT[series].label)}</Tag></div>}
        actions={<Link href={back} className="inline-flex items-center gap-1 text-sm text-teal-700 hover:underline dark:text-teal-300">{L("رجوع", "Back")}<ArrowRight className="size-4 rtl:rotate-180" /></Link>}
      />
      <Section className="!p-3 sm:!p-4">
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
          <SimpleSelect ariaLabel={L("الإمارة", "Emirate")} value={emirate} onChange={(v) => { setEmirate(v); setPeriod(""); }} options={[{ value: "", label: L("جميع الإمارات", "All emirates") }, ...catalog.regionOptions()]} />
          {series === "list" ? <SimpleSelect ariaLabel={L("نوع الفترة", "Period type")} value="month" onChange={() => undefined} options={[{ value: "month", label: L("لقطة شهرية", "Monthly snapshot") }]} disabled />
            : <SimpleSelect ariaLabel={L("نوع الفترة", "Period type")} value={periodKind} onChange={(v) => { setPeriodKind(v as "quarter" | "year"); setPeriod(""); }} options={[{ value: "quarter", label: L("ربع سنة", "Quarter") }, { value: "year", label: L("سنة", "Year") }]} />}
          <SimpleSelect ariaLabel={L("الفترة", "Period")} value={period || d?.period || ""} onChange={setPeriod} disabled={!d?.periods.length} options={(d?.periods ?? []).map((p) => ({ value: p, label: periodName(p, lang) }))} placeholder={L("لا توجد فترات", "No periods")} />
        </div>
      </Section>

      {q.isLoading ? <PageSkeleton /> : q.error ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : (
        <>
          <div className="grid gap-4 lg:grid-cols-2">
            <div className="surface p-5" data-testid="mi-median-card">
              <div className="flex items-start gap-3">
                <div className="grid size-10 shrink-0 place-items-center rounded-lg bg-teal/10 text-teal-600"><TagIcon className="size-5" aria-hidden /></div>
                <div className="min-w-0">
                  <p className="text-sm font-semibold">{L("السعر الوسيط", "Median price")}</p>
                  {!d?.cell ? <NotEnoughData /> : (
                    <>
                      <p className="num mt-1 text-3xl font-bold" dir="ltr">{money(d.cell.median)} AED<span className="text-base font-medium text-muted-foreground">{basis === "lump" ? "" : ` / ${basisText(basis, unit, L, lang).replace(/^(لكل|Per) /, "")}`}</span></p>
                      <MedianExplain />
                      <p className="mt-1 text-[11px] text-muted-foreground" data-testid="mi-confidence-why">{L("موثوقية البيانات", "Data reliability")} — {confidenceWhy(d.cell.confidence, L)}</p>
                    </>
                  )}
                </div>
              </div>
            </div>
            <div className="surface p-5">
              <p className="mb-2 text-sm font-semibold">{L("النطاق السعري المعتاد", "Typical price range")}</p>
              {!d?.cell ? <NotEnoughData /> : <PriceRangeBar low={d.cell.typicalLow} median={d.cell.median} high={d.cell.typicalHigh} />}
            </div>
          </div>

          <div className="grid gap-4 lg:grid-cols-2">
            <div className="surface p-5"><TrendChart points={d?.trend ?? []} change={d?.change ?? null} unitSuffix={unitSuffix} /></div>
            <div className="surface p-5">
              <p className="flex items-center gap-2 text-sm font-semibold"><MapPin className="size-4 text-teal-600" aria-hidden />{L("مقارنة حسب الإمارة", "By emirate")}</p>
              {!d?.emirates.length ? <p className="mt-4 text-sm text-muted-foreground">{L("لا توجد فترة منشورة.", "No published period.")}</p> : (
                <table className="mt-3 w-full text-sm" data-testid="mi-emirates">
                  <thead className="bg-muted/50 text-xs text-muted-foreground"><tr><th className="px-3 py-2 text-start font-medium">{L("الإمارة", "Emirate")}</th><th className="px-3 py-2 text-end font-medium">{L("الوسيط (AED)", "Median (AED)")}</th><th className="px-3 py-2 text-end font-medium">{L("العدد", "Count")}</th></tr></thead>
                  <tbody className="divide-y divide-border">
                    {d.emirates.map((e) => (
                      <tr key={e.emirateCode} className={e.emirateCode === emirate ? "bg-teal/5" : ""}>
                        <td className="px-3 py-2">{catalog.regionName(e.emirateCode)}</td>
                        <td className="px-3 py-2 text-end">{e.cell ? <Num>{money(e.cell.median)}</Num> : <span className="text-xs text-muted-foreground">{L("غير كافٍ", "Not enough")}</span>}</td>
                        <td className="px-3 py-2 text-end text-xs">{e.cell ? bandText(e.cell.transactions, series, L) : "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
              <p className="mt-2 text-[11px] text-muted-foreground">{L("كل إمارة لها حد نشر خاص بها؛ وما لا يبلغه يظهر «غير كافٍ» دون أي رقم.", "Each emirate has its own threshold; one below it reads «not enough» with no figure.")}</p>
            </div>
          </div>

          <div className="grid gap-4 lg:grid-cols-2">
            <div className="surface flex items-start gap-3 p-5">
              <div className="grid size-10 shrink-0 place-items-center rounded-lg bg-teal/10 text-teal-600"><ClipboardCheck className="size-5" aria-hidden /></div>
              <div>
                <p className="text-lg font-bold" data-testid="mi-band">{d?.cell ? bandText(d.cell.transactions, series, L) : L("لا يتوفر", "Not available")}</p>
                <p className="text-xs text-muted-foreground">{L("يُعرض العدد نطاقاً لا رقماً دقيقاً، ولا تُعرض أسماء المزودين أو المشترين أو أسعارهم الفردية. الحسابات التابعة لمنشأة أو مالك واحد تُحسب طرفاً واحداً.", "The count is a range, not an exact number; no provider or buyer names or individual prices are shown. Accounts of one establishment or owner count as one party.")}</p>
              </div>
            </div>
            <div className="surface flex items-start gap-3 p-5">
              <div className="grid size-10 shrink-0 place-items-center rounded-lg bg-teal/10 text-teal-600"><BarChart3 className="size-5" aria-hidden /></div>
              <div className="min-w-0">
                <p className="font-semibold">{L("مصدر البيانات", "Data source")}</p>
                <p className="text-xs text-muted-foreground">{L(...SERIES_TEXT[series].explain)}</p>
                {d?.cell && d.period && <SourceLine className="mt-2" series={series} period={d.period} basis={basis} unit={unit} builtAt={d.release?.builtAt} version={d.release?.version} />}
              </div>
            </div>
          </div>
          <IndicativeNote taxSaid={Boolean(d?.cell && d.period)} />
        </>
      )}
    </div>
  );
}
