import { sumMoney } from "@shared/money";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { weekSummary } from "@shared/workSchedule";
import { Award, Ban, Check, ChevronDown, Clock, Columns3, Eye, FileText, LayoutGrid, List, MessageSquare, Paperclip, RotateCcw, ShieldCheck, Star, X } from "lucide-react";
import { useI18n } from "@/i18n";
import { fmtDate, fmtDateTime, fmtMoney, fmtNum } from "@/lib/format";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { EmptyState, Money, Note, Num, Section, SimpleSelect, Spinner, Tag } from "@/components/app/ui";
import { ResponseSpeed, responseText } from "@/components/app/ResponseSpeed";
import { TrackRecord, trackText } from "@/components/app/TrackRecord";
import { PaymentPlanView } from "@/components/app/PaymentPlan";
import { TRIGGER_LABEL, type PaymentPlan } from "@shared/paymentPlan";
import { trpc } from "@/lib/trpc";
import { DemoBadge, NotEnoughData, PriceRangeBar, SourceLine, bandText, basisText, kindText, useMarketStatus } from "@/components/market/MarketUi";
import { aliasText, evaluationLabel, pricingLabel, type Compare, type RequestFull } from "./_shared";

type Data = Extract<Compare, { sealed: false }>;
type Offer = Data["offers"][number];
type View = "cards" | "table" | "compare";
type SortKey = "price_asc" | "price_desc" | "fastest" | "rating" | "warranty" | "coverage" | "newest" | "value";
const VIEW_KEY = "labbio.offers.view";
const MAX_COMPARE = 4;

/** Transport and installation are charged on top of the item lines, so the card shows them on their own line. */
function offerFees(o: { transportFee?: string | null; installationFee?: string | null }) {
  return Number(sumMoney([o.transportFee || 0, o.installationFee || 0])); // shared/money: exact to the fils
}

export type OfferActions = {
  canDecide: boolean;
  openForChanges: boolean;
  eligible: (o: Offer) => boolean;
  blockReason: (o: Offer) => string;
  onDetails: (id: string) => void;
  onShortlist: (o: Offer) => void;
  onRevision: (id: string) => void;
  onMessage: (id: string) => void;
  onAward: (id: string) => void;
  onExclude: (o: Offer) => void;
  /** ask the provider to keep the offer valid for longer (optional: hidden when not passed) */
  onExtend?: (o: Offer) => void;
  pendingId: string | null;
};

const live = (o: Offer) => !o.excluded;
const editable = (o: Offer) => ["submitted", "revised", "shortlisted"].includes(o.status);

function useTimeLeft(deadline: Date | string | null | undefined) {
  const { L } = useI18n();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 60_000); return () => clearInterval(t); }, []);
  if (!deadline) return { text: "—", over: false };
  const ms = new Date(deadline).getTime() - now;
  if (ms <= 0) return { text: L("انتهى موعد العروض", "Offers deadline passed"), over: true };
  const d = Math.floor(ms / 86_400_000), h = Math.floor((ms % 86_400_000) / 3_600_000), m = Math.floor((ms % 3_600_000) / 60_000);
  const parts = d > 0 ? [`${fmtNum(d)} ${L("يوم", d === 1 ? "day" : "days")}`, `${fmtNum(h)} ${L("ساعة", h === 1 ? "hour" : "hours")}`] : h > 0 ? [`${fmtNum(h)} ${L("ساعة", h === 1 ? "hour" : "hours")}`, `${fmtNum(m)} ${L("دقيقة", "min")}`] : [`${fmtNum(m)} ${L("دقيقة", "min")}`];
  return { text: parts.join(L(" و", " ")), over: false };
}

/* ------------------------------------------------------------------ summary */

function Stat({ label, value, hint, tone }: { label: string; value: ReactNode; hint?: ReactNode; tone?: "teal" | "gold" | "muted" }) {
  return <div className="min-w-0 rounded-xl border border-border bg-card p-3 sm:p-4">
    <p className="truncate text-xs font-medium text-muted-foreground">{label}</p>
    <p className={cn("mt-1 truncate text-lg font-bold tabular-nums sm:text-xl", tone === "teal" && "text-teal-700 dark:text-teal-300", tone === "gold" && "text-[#7a5f0d] dark:text-gold")}>{value}</p>
    {hint && <p className="mt-0.5 truncate text-xs text-muted-foreground">{hint}</p>}
  </div>;
}

function OffersSummary({ data, request }: { data: Data; request: RequestFull }) {
  const { L, t } = useI18n();
  const s = data.summary;
  const left = useTimeLeft(s.deadline);
  const cur = s.currency;
  const budget = s.budget != null && Number(s.budget) > 0 ? Number(s.budget) : null;
  const vsBudget = budget && s.min != null ? Math.round(((budget - s.min) / budget) * 1000) / 10 : null;
  const open = request.status === "published";
  return <section aria-label={L("ملخص العروض", "Offers summary")} className="space-y-3">
    <div className="flex flex-wrap items-center gap-2 text-sm">
      <Tag tone={open ? "green" : "neutral"}>{open ? L("المنافسة مفتوحة", "Competition open") : t(`st.request.${request.status}`)}</Tag>
      <Tag>{t(`mode.${request.competitionMode}`)}</Tag>
      <span className="inline-flex items-center gap-1 text-muted-foreground"><Clock className="size-4" aria-hidden />{open ? <>{L("متبقٍ", "Time left")}: <strong className="text-foreground">{left.text}</strong></> : left.over ? left.text : <>{L("الموعد النهائي", "Deadline")}: <span className="num">{fmtDate(s.deadline, undefined)}</span></>}</span>
    </div>
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 sm:gap-3 xl:grid-cols-6">
      <Stat label={L("العروض المستلمة", "Offers received")} value={<Num>{s.count}</Num>} hint={s.excluded ? L(`${s.excluded} مستبعد من تقييمك`, `${s.excluded} excluded by you`) : L("عروض نشطة", "active offers")} />
      <Stat label={L("أقل سعر", "Lowest price")} tone="teal" value={s.min == null ? "—" : fmtMoney(s.min, cur)} hint={s.pricedOn === "complete" ? L("بين العروض المكتملة", "among complete offers") : L("لا توجد عروض مكتملة بعد", "no complete offers yet")} />
      <Stat label={L("متوسط الأسعار", "Average price")} value={s.avg == null ? "—" : fmtMoney(s.avg, cur)} hint={L("للعروض المقارَنة نفسها", "same offers as lowest")} />
      <Stat label={L("أعلى سعر", "Highest price")} value={s.max == null ? "—" : fmtMoney(s.max, cur)} />
      <Stat label={L("مطابقة للمواصفات", "Fully match the spec")} value={<><Num>{s.complete}</Num><span className="text-sm font-medium text-muted-foreground"> / <Num>{s.active}</Num></span></>} hint={L("تغطي كل البنود الإلزامية", "cover every mandatory item")} />
      <Stat label={L("الميزانية", "Budget")} tone="gold" value={budget ? fmtMoney(budget, cur) : L("لم تُحدد", "Not set")} hint={vsBudget == null ? L("ظاهرة لك فقط", "visible to you only") : vsBudget >= 0 ? L(`أقل سعر أدنى منها بـ ${fmtNum(vsBudget)}%`, `lowest is ${fmtNum(vsBudget)}% under`) : L(`أقل سعر أعلى منها بـ ${fmtNum(-vsBudget)}%`, `lowest is ${fmtNum(-vsBudget)}% over`)} />
    </div>
  </section>;
}

/* ------------------------------------------------------------------ badges */

function OfferBadges({ o, data }: { o: Offer; data: Data }) {
  const { L } = useI18n();
  const f = o.flags;
  const many = data.summary.active > 1;
  return <div className="flex flex-wrap gap-1.5">
    {many && f.cheapest && <Tag tone="teal">{L("الأقل سعراً", "Lowest price")}</Tag>}
    {many && f.fastest && <Tag tone="blue">{L("الأسرع تنفيذاً", "Fastest")}</Tag>}
    {many && f.longestWarranty && <Tag tone="green">{L("أطول ضمان", "Longest warranty")}</Tag>}
    {many && f.topRated && <Tag tone="gold">{L("الأعلى تقييماً", "Top rated")}</Tag>}
    {f.mostComplete && <Tag tone="green">{L("الأكثر مطابقة", "Best spec match")}</Tag>}
    {f.bestValue && <Tag tone="teal" title={L("أعلى درجة وفق أوزان معايير الطلب", "Highest score using the request's criteria weights")}>{L("أفضل قيمة وفق معاييرك", "Best value by your criteria")}</Tag>}
    {f.needsClarification && <Tag tone="amber">{L("بانتظار تأكيد بعد طلب تعديل", "Awaiting reconfirmation")}</Tag>}
    {!o.coverage.complete && <Tag tone="amber">{L("عرض جزئي", "Partial offer")}</Tag>}
    {o.coverage.complete && f.incomplete && <Tag tone="amber">{L("بيانات ناقصة", "Missing details")}</Tag>}
    {f.updated && <Tag tone="blue">{L("عرض محدّث", "Updated offer")}</Tag>}
    {o.expired && <Tag tone="red">{L("منتهي الصلاحية", "Expired")}</Tag>}
    {o.shortlisted && <Tag tone="gold"><Star className="size-3 fill-current" aria-hidden />{L("في المفضلة", "Shortlisted")}</Tag>}
  </div>;
}

function CoverageMeter({ o, compact }: { o: Offer; compact?: boolean }) {
  const { L } = useI18n();
  const pct = o.coverage.pct;
  return <div className="min-w-0" title={L("كل بند إلزامي مسعّر بكامل كميته = 1، بديل أو كمية أقل = 0.5، غير مسعّر = 0", "Each mandatory item priced at full quantity = 1, alternative or less quantity = 0.5, missing = 0")}>
    <div className="flex items-baseline justify-between gap-2"><span className={cn("font-semibold tabular-nums", compact ? "text-sm" : "text-base")}>{fmtNum(pct)}%</span>{!compact && <span className="text-xs text-muted-foreground">{L("مطابقة البنود", "Item match")}</span>}</div>
    <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-muted" role="meter" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label={L("نسبة مطابقة البنود", "Item match")}><div className={cn("h-full rounded-full", pct === 100 ? "bg-teal" : pct >= 50 ? "bg-amber-500" : "bg-red-500")} style={{ width: `${pct}%` }} /></div>
  </div>;
}

/* ------------------------------------------------------------------ card */

function Fact({ label, children }: { label: ReactNode; children: ReactNode }) {
  return <div className="min-w-0"><dt className="text-xs text-muted-foreground">{label}</dt><dd className="mt-0.5 break-words text-sm font-medium text-foreground">{children}</dd></div>;
}

function notGiven(L: (a: string, b: string) => string) { return <span className="font-normal text-muted-foreground">{L("غير محدد", "Not stated")}</span>; }

function OfferCard({ o, data, a, selected, onSelect, selectDisabled }: { o: Offer; data: Data; a: OfferActions; selected: boolean; onSelect: (v: boolean) => void; selectDisabled: boolean }) {
  const { L, t, locale } = useI18n();
  const [open, setOpen] = useState(false);
  const missing = data.items.filter((i) => o.coverage.missingItemIds.includes(i.id));
  const partial = data.items.filter((i) => o.coverage.partialItemIds.includes(i.id));
  const minT = data.summary.min;
  const diff = minT != null && o.total > minT ? o.total - minT : 0;
  const eligible = a.eligible(o);
  return <article data-testid="offer-card" aria-label={aliasText(o.alias, L)} className={cn("surface flex min-w-0 flex-col overflow-hidden transition-shadow", selected && "ring-2 ring-teal", o.excluded && "opacity-70")}>
    <header className="flex items-start justify-between gap-3 border-b border-border p-4">
      <div className="flex min-w-0 items-center gap-3">
        <span aria-hidden className="grid size-10 shrink-0 place-items-center rounded-full bg-teal/10 text-base font-bold text-teal-700 dark:text-teal-300">{o.alias}</span>
        <div className="min-w-0">
          <h3 className="truncate text-sm font-semibold text-foreground">{aliasText(o.alias, L)}</h3>
          <p className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
            {o.verification === "verified" && <span className="inline-flex items-center gap-1 text-teal-700 dark:text-teal-300"><ShieldCheck className="size-3.5" aria-hidden />{L("موثّق", "Verified")}</span>}
            <span>{o.reviewCount > 0 ? <>★ <Num>{o.rating}</Num> (<Num>{o.reviewCount}</Num>)</> : L("لا تقييمات بعد", "No reviews yet")}</span>
            <span>{t(`st.quote.${o.status}`)}</span>
            <ResponseSpeed speed={o.response} />
          </p>
          <TrackRecord track={o.track} className="mt-1" />
          <WorkHours availability={o.availability} />
        </div>
      </div>
      <label className="flex shrink-0 cursor-pointer items-center gap-1.5 rounded-md px-1.5 py-1 text-xs text-muted-foreground hover:bg-muted" title={selectDisabled && !selected ? L(`حتى ${MAX_COMPARE} عروض للمقارنة`, `Up to ${MAX_COMPARE} offers`) : undefined}>
        <Checkbox checked={selected} disabled={selectDisabled && !selected} onCheckedChange={(v) => onSelect(Boolean(v))} aria-label={L(`إضافة ${aliasText(o.alias, L)} للمقارنة`, `Compare ${aliasText(o.alias, L)}`)} />{L("قارن", "Compare")}
      </label>
    </header>
    <div className="space-y-4 p-4">
      <OfferBadges o={o} data={data} />
      <div>
        <p className="text-xs text-muted-foreground">{o.isAuctionBid ? L("آخر مزايدة", "Latest bid") : L("السعر النهائي", "Final price")} {o.taxInclusive ? L("(شامل الضريبة)", "(tax inclusive)") : ""}</p>
        <p className="mt-0.5 text-2xl font-bold tracking-tight text-foreground sm:text-3xl"><Money value={o.total} currency={o.currency} /></p>
        <p className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
          <span>{L("البنود", "Items")}: <Money value={o.subtotal} currency={o.currency} /></span>
          {offerFees(o) > 0 && <span>{L("رسوم النقل والتركيب", "Transport & installation")}: <Money value={String(offerFees(o))} currency={o.currency} /></span>}
          <span>{L("الضريبة", "VAT")}: {Number(o.taxTotal) > 0 ? <Money value={o.taxTotal} currency={o.currency} /> : L("لا تنطبق", "n/a")}</span>
          {diff > 0 && <span>+{fmtMoney(diff, o.currency)} ({fmtNum(Math.round((diff / minT!) * 1000) / 10)}%) {L("عن الأقل", "over lowest")}</span>}
        </p>
      </div>
      <dl className="grid grid-cols-2 gap-x-4 gap-y-3">
        <Fact label={L("مدة التنفيذ", "Timeline")}>{o.timelineDays == null ? notGiven(L) : <><Num>{o.timelineDays}</Num> {L("يوم", "days")}</>}</Fact>
        <Fact label={L("الضمان", "Warranty")}>{o.warrantyMonths == null ? notGiven(L) : o.warrantyMonths === 0 ? L("بدون ضمان", "None") : <><Num>{o.warrantyMonths}</Num> {L("شهر", "months")}</>}</Fact>
        <Fact label={L("مطابقة البنود", "Item match")}><CoverageMeter o={o} compact /></Fact>
        <Fact label={L("صالح حتى", "Valid until")}>{o.validUntil ? <span className={cn("num", o.expired && "text-destructive")}>{fmtDate(o.validUntil, locale)}</span> : notGiven(L)}{o.extensionRequestedAt ? <span className="block text-xs font-normal text-muted-foreground" data-testid="extension-asked">{L("طلبتَ التمديد", "Extension asked")} · {fmtDate(o.extensionRequestedAt, locale)}</span> : null}</Fact>
        <Fact label={L("شروط الدفع", "Payment terms")}>{o.paymentTerms || notGiven(L)}</Fact>
        <div className="col-span-2" data-testid="offer-plan"><Fact label={<span className="inline-flex flex-wrap items-center gap-1.5">{L("خطة الدفعات", "Payment schedule")}{o.paymentPlanDiffers && <Tag tone="amber">{L("تختلف عن خطتك", "Differs from your plan")}</Tag>}</span>}><PaymentPlanView plan={o.paymentPlan as PaymentPlan | null} total={String(o.total)} currency={o.currency} /></Fact></div>
        <Fact label={L("المرفقات", "Attachments")}><span className="inline-flex items-center gap-1"><Paperclip className="size-3.5" aria-hidden /><Num>{o.attachmentsCount}</Num></span></Fact>
      </dl>
      {open && <div className="space-y-3 border-t border-border pt-3 text-sm">
        <Fact label={L("يشمل", "Includes")}><span className="whitespace-pre-line font-normal">{o.inclusions || "—"}</span></Fact>
        <Fact label={L("لا يشمل", "Excludes")}><span className="whitespace-pre-line font-normal">{o.exclusions || L("لم تُذكر استثناءات", "No exclusions stated")}</span></Fact>
        {o.alternatives && <Fact label={L("بدائل مقترحة", "Alternatives offered")}><span className="whitespace-pre-line font-normal">{o.alternatives}</span></Fact>}
        {(missing.length > 0 || partial.length > 0) && <Fact label={L("بنود غير مغطاة بالكامل", "Items not fully covered")}><ul className="list-disc space-y-0.5 ps-5 font-normal">{missing.map((i) => <li key={i.id}>{i.description} — <span className="text-destructive">{L("غير مسعّر", "not priced")}</span></li>)}{partial.map((i) => <li key={i.id}>{i.description} — {L("بديل أو كمية أقل", "alternative or less quantity")}</li>)}</ul></Fact>}
        <dl className="grid grid-cols-2 gap-3"><Fact label={L("نموذج التسعير", "Pricing model")}>{pricingLabel(o.pricingModel, L)}</Fact><Fact label={L("درجة القيمة", "Value score")}><Num>{o.valueScore.toFixed(1)}</Num> / 100</Fact><Fact label={L("قُدّم في", "Submitted")}><span className="num">{fmtDateTime(o.submittedAt, locale)}</span></Fact><Fact label={L("آخر تحديث", "Last update")}><span className="num">{fmtDateTime(o.updatedAt, locale)}</span></Fact><Fact label={L("الخبرة", "Experience")}>{o.experienceYears == null ? "—" : <><Num>{o.experienceYears}</Num> {L("سنة", "yrs")}</>} · <Num>{o.completedCount}</Num> {L("مكتمل", "done")}</Fact></dl>
        {o.excluded && <Note tone="warn" title={L("مستبعد من تقييمك", "Excluded from your evaluation")}>{o.excluded.reason}</Note>}
      </div>}
      <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} className="inline-flex items-center gap-1 text-sm font-medium text-teal-700 hover:underline dark:text-teal-300"><ChevronDown className={cn("size-4 transition-transform", open && "rotate-180")} aria-hidden />{open ? L("إخفاء التفاصيل", "Hide details") : L("المزيد: المشمول والاستثناءات والبنود", "More: inclusions, exclusions and items")}</button>
    </div>
    <footer className="mt-auto space-y-2 border-t border-border bg-muted/30 p-3">
      <div className="flex flex-wrap gap-1.5">
        <Button size="sm" variant="outline" onClick={() => a.onDetails(o.id)}><Eye className="size-4" aria-hidden />{L("التفاصيل", "Details")}</Button>
        <Button size="sm" variant="ghost" aria-pressed={o.shortlisted} disabled={!a.canDecide || !a.openForChanges || !editable(o) || Boolean(o.excluded) || a.pendingId === o.id} onClick={() => a.onShortlist(o)}>{a.pendingId === o.id ? <Spinner /> : <Star className={cn("size-4", o.shortlisted && "fill-amber-400 text-amber-500")} aria-hidden />}{o.shortlisted ? L("إزالة من المفضلة", "Unshortlist") : L("مفضلة", "Shortlist")}</Button>
        <Button size="sm" variant="ghost" onClick={() => a.onMessage(o.id)}><MessageSquare className="size-4" aria-hidden />{L("طلب توضيح", "Ask")}</Button>
        <Button size="sm" variant="ghost" disabled={!a.canDecide || !a.openForChanges || !editable(o) || Boolean(o.excluded)} onClick={() => a.onRevision(o.id)}><RotateCcw className="size-4" aria-hidden />{L("طلب تعديل", "Request revision")}</Button>
        <Button size="sm" variant="ghost" disabled={!a.canDecide || !a.openForChanges || !editable(o)} onClick={() => a.onExclude(o)}>{o.excluded ? <><RotateCcw className="size-4" aria-hidden />{L("إعادة النظر", "Reconsider")}</> : <><Ban className="size-4" aria-hidden />{L("استبعاد", "Exclude")}</>}</Button>
      </div>
      {a.onExtend && a.canDecide && o.canAskExtension && <Button size="sm" variant="outline" className="w-full" onClick={() => a.onExtend!(o)} data-testid="ask-extension"><Clock className="size-4" aria-hidden />{o.expired ? L("اطلب من المزود تجديد صلاحية العرض", "Ask the provider to renew this offer") : L("اطلب تمديد صلاحية العرض", "Ask to extend the offer's validity")}</Button>}
      <Button className="w-full" disabled={!eligible} title={eligible ? undefined : a.blockReason(o)} onClick={() => a.onAward(o.id)}><Award className="size-4" aria-hidden />{L("اختيار هذا العرض والترسية", "Choose & award this offer")}</Button>
      {!eligible && a.canDecide && <p className="text-xs text-muted-foreground">{a.blockReason(o)}</p>}
    </footer>
  </article>;
}

/* ------------------------------------------------------------------ table */

function OffersTable({ offers, data, a, selected, toggle }: { offers: Offer[]; data: Data; a: OfferActions; selected: string[]; toggle: (id: string, v: boolean) => void }) {
  const { L, locale } = useI18n();
  const th = "p-3 text-start text-xs font-semibold text-muted-foreground";
  return <div className="scroll-x relative w-full max-w-full min-w-0 rounded-xl border border-border bg-card" data-testid="offers-table">
    <table className="w-full min-w-[56rem] text-sm">
      <thead className="bg-muted/50"><tr><th className={th}><span className="sr-only">{L("مقارنة", "Compare")}</span></th><th className={th}>{L("العرض", "Offer")}</th><th className={cn(th, "text-end")}>{L("السعر النهائي", "Final price")}</th><th className={th}>{L("المدة", "Timeline")}</th><th className={th}>{L("الضمان", "Warranty")}</th><th className={th}>{L("التقييم", "Rating")}</th><th className={cn(th, "w-28")}>{L("مطابقة البنود", "Item match")}</th><th className={th}>{L("صالح حتى", "Valid until")}</th><th className={th}>{L("ملاحظات", "Notes")}</th><th className={th}><span className="sr-only">{L("إجراءات", "Actions")}</span></th></tr></thead>
      <tbody>{offers.map((o) => <tr key={o.id} className={cn("border-t border-border align-middle", o.excluded && "opacity-60")}>
        <td className="p-3"><Checkbox checked={selected.includes(o.id)} disabled={!selected.includes(o.id) && selected.length >= MAX_COMPARE} onCheckedChange={(v) => toggle(o.id, Boolean(v))} aria-label={L(`إضافة ${aliasText(o.alias, L)} للمقارنة`, `Compare ${aliasText(o.alias, L)}`)} /></td>
        <td className="p-3"><button type="button" className="font-semibold text-foreground hover:text-teal" onClick={() => a.onDetails(o.id)}>{aliasText(o.alias, L)}</button>{o.verification === "verified" && <ShieldCheck className="ms-1 inline size-3.5 text-teal" aria-label={L("موثّق", "Verified")} />}</td>
        <td className="p-3 text-end font-semibold"><Money value={o.total} currency={o.currency} /><p className="text-xs font-normal text-muted-foreground">{L("ضريبة", "VAT")} <Money value={o.taxTotal} currency={o.currency} /></p></td>
        <td className="p-3">{o.timelineDays == null ? "—" : <><Num>{o.timelineDays}</Num> {L("يوم", "d")}</>}</td>
        <td className="p-3">{o.warrantyMonths == null ? "—" : <><Num>{o.warrantyMonths}</Num> {L("شهر", "mo")}</>}</td>
        <td className="p-3">{o.reviewCount ? <>★ <Num>{o.rating}</Num></> : "—"}</td>
        <td className="p-3"><CoverageMeter o={o} compact /></td>
        <td className={cn("num p-3", o.expired && "text-destructive")}>{fmtDate(o.validUntil, locale)}</td>
        <td className="max-w-64 p-3"><OfferBadges o={o} data={data} /></td>
        <td className="p-3"><div className="flex justify-end gap-1"><Button size="sm" variant="ghost" onClick={() => a.onMessage(o.id)} aria-label={L("طلب توضيح", "Ask")}><MessageSquare className="size-4" aria-hidden /></Button><Button size="sm" disabled={!a.eligible(o)} title={a.eligible(o) ? undefined : a.blockReason(o)} onClick={() => a.onAward(o.id)}><Award className="size-4" aria-hidden />{L("ترسية", "Award")}</Button></div></td>
      </tr>)}</tbody>
    </table>
  </div>;
}

/* ------------------------------------------------------------------ comparison */

type Row = { key: string; label: string; values: Array<{ node: ReactNode; raw: string; best?: boolean }> };

function bestOf(nums: Array<number | null>, pick: "min" | "max"): number | null {
  const v = nums.filter((n): n is number => n != null);
  if (v.length < 2) return null;
  const b = pick === "min" ? Math.min(...v) : Math.max(...v);
  return v.every((x) => x === b) ? null : b;
}

function CompareView({ offers, data, a, onRemove }: { offers: Offer[]; data: Data; a: OfferActions; onRemove: (id: string) => void }) {
  const { L, locale } = useI18n();
  const [diffOnly, setDiffOnly] = useState(false);
  const cur = offers[0]?.currency ?? data.summary.currency;
  const minTotal = Math.min(...offers.map((o) => o.total));
  const mixed = offers.some((o) => o.coverage.complete) && offers.some((o) => !o.coverage.complete);
  const bTotal = bestOf(offers.map((o) => o.coverage.complete || !offers.some((x) => x.coverage.complete) ? o.total : null), "min");
  const bTax = bestOf(offers.map((o) => Number(o.taxTotal)), "min");
  const bTl = bestOf(offers.map((o) => o.timelineDays), "min");
  const bWar = bestOf(offers.map((o) => o.warrantyMonths), "max");
  const bTrack = bestOf(offers.map((o) => o.track.completionPct), "max");
  const bRate = bestOf(offers.map((o) => (o.reviewCount ? o.rating : null)), "max");
  const bCov = bestOf(offers.map((o) => o.coverage.pct), "max");
  const bVal = bestOf(offers.map((o) => o.valueScore), "max");
  const txt = (v: string | null | undefined) => v?.trim() || "—";
  const planRaw = (p: PaymentPlan | null) => (p?.stages?.length ? p.stages.map((x) => `${x.label} ${Number(x.pct)}% (${L(TRIGGER_LABEL[x.trigger].ar, TRIGGER_LABEL[x.trigger].en)})`).join(" / ") : L("دفعة واحدة", "Single payment"));
  const rows: Row[] = [
    { key: "total", label: L("السعر النهائي", "Final price"), values: offers.map((o) => ({ node: <span className="text-base font-bold"><Money value={o.total} currency={o.currency} /></span>, raw: String(o.total), best: o.total === bTotal })) },
    { key: "diff", label: L("الفرق عن الأقل", "Difference from lowest"), values: offers.map((o) => { const d = o.total - minTotal; return { node: d === 0 ? L("الأقل", "Lowest") : <>+{fmtMoney(d, o.currency)} <span className="text-muted-foreground">({fmtNum(Math.round((d / minTotal) * 1000) / 10)}%)</span></>, raw: String(d) }; }) },
    { key: "subtotal", label: L("البنود", "Items"), values: offers.map((o) => ({ node: <Money value={o.subtotal} currency={o.currency} />, raw: o.subtotal })) },
    { key: "fees", label: L("رسوم النقل والتركيب", "Transport & installation"), values: offers.map((o) => ({ node: offerFees(o) > 0 ? <Money value={String(offerFees(o))} currency={o.currency} /> : "—", raw: String(offerFees(o)) })) },
    { key: "tax", label: L("الضريبة", "VAT"), values: offers.map((o) => ({ node: <Money value={o.taxTotal} currency={o.currency} />, raw: o.taxTotal, best: Number(o.taxTotal) === bTax })) },
    { key: "timeline", label: L("مدة التنفيذ", "Timeline"), values: offers.map((o) => ({ node: o.timelineDays == null ? "—" : <><Num>{o.timelineDays}</Num> {L("يوم", "days")}</>, raw: String(o.timelineDays), best: o.timelineDays === bTl })) },
    { key: "warranty", label: L("الضمان", "Warranty"), values: offers.map((o) => ({ node: o.warrantyMonths == null ? "—" : <><Num>{o.warrantyMonths}</Num> {L("شهر", "months")}</>, raw: String(o.warrantyMonths), best: o.warrantyMonths === bWar })) },
    { key: "coverage", label: L("مطابقة البنود والمواصفات", "Item & spec match"), values: offers.map((o) => ({ node: <CoverageMeter o={o} compact />, raw: String(o.coverage.pct), best: o.coverage.pct === bCov })) },
    { key: "rating", label: L("التقييم والخبرة", "Rating & experience"), values: offers.map((o) => ({ node: <>{o.reviewCount ? <>★ <Num>{o.rating}</Num> (<Num>{o.reviewCount}</Num>)</> : L("لا تقييمات", "No reviews")}<br /><span className="text-xs text-muted-foreground"><Num>{o.experienceYears ?? "—"}</Num> {L("سنة خبرة", "yrs")} · <Num>{o.completedCount}</Num> {L("مكتمل", "done")}</span></>, raw: `${o.rating}-${o.experienceYears}-${o.completedCount}`, best: o.reviewCount > 0 && o.rating === bRate })) },
    { key: "track", label: L("سجل التنفيذ على لبيبد", "LabiBid track record"), values: offers.map((o) => ({ node: <span className="text-xs">{trackText(o.track, L)}</span>, raw: trackText(o.track, L), best: o.track.completionPct != null && o.track.completionPct === bTrack })) },
    { key: "speed", label: L("سرعة الاستجابة", "Responsiveness"), values: offers.map((o) => ({ node: <span className="text-xs">{responseText(o.response, L, locale)}</span>, raw: responseText(o.response, L, locale) })) },
    { key: "value", label: L("درجة القيمة (أوزانك)", "Value score (your weights)"), values: offers.map((o) => ({ node: <><Num>{o.valueScore.toFixed(1)}</Num> / 100</>, raw: String(o.valueScore), best: o.valueScore === bVal })) },
    { key: "plan", label: L("خطة الدفعات", "Payment schedule"), values: offers.map((o) => ({ node: <div className="space-y-1">{o.paymentPlanDiffers && <Tag tone="amber">{L("تختلف عن خطتك", "Differs from your plan")}</Tag>}<PaymentPlanView plan={o.paymentPlan as PaymentPlan | null} total={String(o.total)} currency={o.currency} /></div>, raw: planRaw(o.paymentPlan as PaymentPlan | null) })) },
    { key: "payment", label: L("شروط الدفع", "Payment terms"), values: offers.map((o) => ({ node: txt(o.paymentTerms), raw: txt(o.paymentTerms) })) },
    { key: "inclusions", label: L("البنود المشمولة", "Included"), values: offers.map((o) => ({ node: <span className="whitespace-pre-line">{txt(o.inclusions)}</span>, raw: txt(o.inclusions) })) },
    { key: "exclusions", label: L("البنود المستثناة", "Excluded"), values: offers.map((o) => ({ node: <span className="whitespace-pre-line">{txt(o.exclusions)}</span>, raw: txt(o.exclusions) })) },
    { key: "attachments", label: L("المرفقات", "Attachments"), values: offers.map((o) => ({ node: <Num>{o.attachmentsCount}</Num>, raw: String(o.attachmentsCount) })) },
    { key: "valid", label: L("صلاحية العرض", "Valid until"), values: offers.map((o) => ({ node: <span className={cn("num", o.expired && "text-destructive")}>{fmtDate(o.validUntil, locale)}</span>, raw: String(o.validUntil) })) },
  ];
  const shown = diffOnly ? rows.filter((r) => new Set(r.values.map((v) => v.raw)).size > 1) : rows;
  const boq = data.items.length > 1 || offers.some((o) => o.lines.length > 1);
  const cell = "min-w-44 p-3 align-top";
  const head = "sticky start-0 z-10 w-36 min-w-32 bg-card p-3 text-start text-xs font-semibold text-muted-foreground";
  return <div className="space-y-4" data-testid="compare-view">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <p className="text-sm text-muted-foreground">{L("العوامل في الصفوف والعروض في الأعمدة. علامة ✓ تعني الأفضل في الصف (وليس توصية).", "Factors in rows, offers in columns. ✓ marks the best in a row (not a recommendation).")}</p>
      <label className="flex items-center gap-2 text-sm"><Switch checked={diffOnly} onCheckedChange={setDiffOnly} aria-label={L("إظهار الاختلافات فقط", "Differences only")} />{L("إظهار الاختلافات فقط", "Differences only")}</label>
    </div>
    {mixed && <Note tone="warn" title={L("مقارنة عرض جزئي بعرض شامل", "Partial vs complete offers")}>{L("بعض العروض لا تغطي كل البنود؛ فرق السعر وحده لا يعكس القيمة. راجع البنود أدناه، ويُستبعد العرض الجزئي من «الأفضل سعراً».", "Some offers do not cover every item, so price alone is misleading. Check the items below; partial offers are not marked best on price.")}</Note>}
    <div className="scroll-x rounded-xl border border-border bg-card">
      <table className="w-full text-sm">
        <thead className="bg-muted/50"><tr><th className={cn(head, "bg-muted")}>{L("العامل", "Factor")}</th>{offers.map((o) => <th key={o.id} className={cn(cell, "text-start")}><div className="flex items-start justify-between gap-2"><div><p className="font-semibold text-foreground">{aliasText(o.alias, L)}</p><div className="mt-1"><OfferBadges o={o} data={data} /></div></div><Button size="icon" variant="ghost" className="size-7 shrink-0" onClick={() => onRemove(o.id)} aria-label={L("إزالة من المقارنة", "Remove from comparison")}><X className="size-4" aria-hidden /></Button></div></th>)}</tr></thead>
        <tbody>{shown.map((r) => <tr key={r.key} className="border-t border-border"><th scope="row" className={head}>{r.label}</th>{r.values.map((v, i) => <td key={offers[i].id} className={cn(cell, v.best && "bg-teal/5")}>{v.best && <span className="mb-1 inline-flex items-center gap-1 rounded bg-teal/10 px-1.5 text-xs font-semibold text-teal-700 dark:text-teal-300"><Check className="size-3" aria-hidden />{L("الأفضل", "Best")}</span>}<div>{v.node}</div></td>)}</tr>)}
          <tr className="border-t border-border"><th scope="row" className={head}>{L("القرار", "Decision")}</th>{offers.map((o) => <td key={o.id} className={cell}><Button size="sm" className="w-full" disabled={!a.eligible(o)} title={a.eligible(o) ? undefined : a.blockReason(o)} onClick={() => a.onAward(o.id)}><Award className="size-4" aria-hidden />{L("ترسية", "Award")}</Button></td>)}</tr>
        </tbody>
      </table>
    </div>
    {boq && <section aria-label={L("مقارنة بنداً ببند", "Item-by-item comparison")}>
      <h3 className="mb-2 text-sm font-semibold">{L("مقارنة بنداً ببند", "Item-by-item comparison")}</h3>
      <div className="scroll-x rounded-xl border border-border bg-card" data-testid="boq-compare">
        <table className="w-full text-sm">
          <thead className="bg-muted/50"><tr><th className={cn(head, "bg-muted")}>{L("البند المطلوب", "Requested item")}</th>{offers.map((o) => <th key={o.id} className={cn(cell, "text-start")}>{aliasText(o.alias, L)}</th>)}</tr></thead>
          <tbody>{data.items.map((it) => {
            const perOffer = offers.map((o) => { const main = o.lines.filter((l) => l.requestItemId === it.id && !l.isAlternative); const alt = o.lines.filter((l) => l.requestItemId === it.id && l.isAlternative); return { main, alt, unit: main[0] ? Number(main[0].unitPrice) : null }; });
            const bUnit = bestOf(perOffer.map((p) => p.unit), "min");
            return <tr key={it.id} className="border-t border-border"><th scope="row" className={head}><span className="font-medium text-foreground">{it.description}</span><br /><span className="font-normal"><Num>{fmtNum(Number(it.quantity))}</Num> {it.unit}{!it.isMandatory && ` · ${L("اختياري", "optional")}`}</span></th>{perOffer.map((p, i) => <td key={offers[i].id} className={cn(cell, p.unit != null && p.unit === bUnit && "bg-teal/5")}>
              {p.main.length ? p.main.map((l, k) => <div key={k}>{p.unit === bUnit && k === 0 && <span className="mb-1 inline-flex items-center gap-1 rounded bg-teal/10 px-1.5 text-xs font-semibold text-teal-700 dark:text-teal-300"><Check className="size-3" aria-hidden />{L("أقل سعر وحدة", "Lowest unit price")}</span>}<p><Money value={l.unitPrice} currency={cur} /> × <Num>{fmtNum(Number(l.quantity))}</Num> {l.unit}</p><p className="text-xs text-muted-foreground">= <Money value={l.lineTotal} currency={cur} />{Number(l.quantity) < Number(it.quantity) && <span className="ms-1 text-amber-700">· {L("كمية أقل", "less qty")}</span>}</p></div>) : <span className="text-destructive">{L("غير مسعّر", "Not priced")}</span>}
              {p.alt.map((l, k) => <p key={`a${k}`} className="mt-1 text-xs"><Tag tone="blue">{L("بديل", "Alternative")}</Tag> {l.description}: <Money value={l.unitPrice} currency={cur} /></p>)}
            </td>)}</tr>;
          })}</tbody>
        </table>
      </div>
    </section>}
  </div>;
}

/* ------------------------------------------------------------------ board */

/* ------------------------------------------------------------------ best fit (personal buyers) */

/**
 * «الأنسب لك»: for a person (not a company), the offer with the highest value score is set apart with the plain
 * facts behind it, so choosing does not need the comparison table. Facts only; the person decides.
 */
export function bestFitReasons(o: Offer, data: Data, L: (a: string, b: string) => string): string[] {
  const out: string[] = [];
  const minT = data.summary.min;
  if (o.flags.cheapest) out.push(L("الأقل سعراً بين العروض", "The lowest price of the offers"));
  if (o.reviewCount > 0 && o.rating != null) out.push(L(`تقييمه ${fmtNum(o.rating)} من 5 (عدد التقييمات: ${fmtNum(o.reviewCount)})`, `Rated ${fmtNum(o.rating)} of 5 in ${fmtNum(o.reviewCount)} reviews`));
  if (o.verification === "verified") out.push(L("مزوّد موثّق", "Verified provider"));
  if (o.timelineDays != null) out.push(o.flags.fastest && data.summary.active > 1 ? L(`الأسرع تنفيذاً (مدة التنفيذ بالأيام: ${fmtNum(o.timelineDays)})`, `Fastest: done in ${fmtNum(o.timelineDays)} days`) : L(`مدة التنفيذ بالأيام: ${fmtNum(o.timelineDays)}`, `Done in ${fmtNum(o.timelineDays)} days`));
  if (o.warrantyMonths) out.push(L(`مدة الضمان بالأشهر: ${fmtNum(o.warrantyMonths)}`, `${fmtNum(o.warrantyMonths)}-month warranty`));
  if (o.coverage.complete) out.push(L("يغطي كل بنود طلبك", "Covers every line of your request"));
  if (o.completedCount > 0) out.push(L(`المشاريع المنجزة على المنصة: ${fmtNum(o.completedCount)}`, `${fmtNum(o.completedCount)} projects completed here`));
  return out.slice(0, 5);
}

function BestFit({ data, a }: { data: Data; a: OfferActions }) {
  const { L } = useI18n();
  const o = data.offers.find((x) => x.id === data.bestValueId && !x.excluded && !x.expired);
  if (!o || data.summary.active < 2) return null;
  const eligible = a.eligible(o);
  const min = data.summary.min;
  const above = min != null && o.total > min ? Math.round(((o.total - min) / min) * 1000) / 10 : null;
  return <section data-testid="best-fit" className="surface border-teal/40 bg-teal/5 p-4" aria-label={L("الأنسب لك", "Best fit for you")}>
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div className="min-w-0">
        <p className="flex items-center gap-2 text-sm font-semibold text-teal-700 dark:text-teal-300"><Award className="size-4" aria-hidden />{L("الأنسب لك", "Best fit for you")}</p>
        <p className="mt-1 text-base font-semibold">{aliasText(o.alias, L)} · <Money value={o.total} currency={o.currency} /></p>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="outline" onClick={() => a.onDetails(o.id)} data-testid="best-fit-details"><Eye className="size-4" aria-hidden />{L("التفاصيل", "Details")}</Button>
        {a.canDecide && <Button size="sm" disabled={!eligible} title={eligible ? undefined : a.blockReason(o)} onClick={() => a.onAward(o.id)} data-testid="best-fit-award"><Check className="size-4" aria-hidden />{L("اختر هذا العرض", "Choose this offer")}</Button>}
      </div>
    </div>
    <ul className="mt-3 grid gap-1 text-sm sm:grid-cols-2">{bestFitReasons(o, data, L).map((t) => <li key={t} className="flex items-start gap-1.5"><Check className="mt-0.5 size-3.5 shrink-0 text-teal-700 dark:text-teal-300" aria-hidden />{t}</li>)}</ul>
    {above != null && <p className="mt-2 text-sm font-medium" data-testid="best-fit-above">{L(`ليس الأقل سعراً: أعلى من أقل عرض بنسبة ${fmtNum(above)}%`, `Not the lowest price: ${fmtNum(above)}% above the lowest offer`)}{!o.warrantyMonths && L("، ولم يذكر مدة ضمان", ", and it states no warranty")}</p>}
    <p className="mt-2 text-xs text-muted-foreground">{L("نال أعلى مجموع نقاط في المقارنة: السعر والمدة والتقييم والتوثيق والضمان. هذه حقائق من العروض نفسها، والقرار لك: قد يناسبك عرض آخر.", "It has the highest combined score for price, timeline, rating, verification and warranty. These are facts from the offers; the choice is yours, and another offer may suit you better.")}</p>
  </section>;
}

export function OffersBoard({ data, request, actions }: { data: Data; request: RequestFull; actions: OfferActions }) {
  const { L } = useI18n();
  const [view, setView] = useState<View>(() => { try { const v = localStorage.getItem(VIEW_KEY); return v === "table" || v === "compare" ? v : "cards"; } catch { return "cards"; } });
  const [sort, setSort] = useState<SortKey>("price_asc");
  const [completeOnly, setCompleteOnly] = useState(false);
  const [shortOnly, setShortOnly] = useState(false);
  const [showExcluded, setShowExcluded] = useState(false);
  const [minP, setMinP] = useState("");
  const [maxP, setMaxP] = useState("");
  const [maxDays, setMaxDays] = useState("");
  const [selected, setSelected] = useState<string[]>([]);
  useEffect(() => { try { localStorage.setItem(VIEW_KEY, view); } catch { /* storage unavailable */ } }, [view]);
  // keep the selection to offers that still exist
  useEffect(() => { setSelected((s) => s.filter((id) => data.offers.some((o) => o.id === id))); }, [data.offers]);
  const toggle = (id: string, v: boolean) => setSelected((s) => (v ? (s.includes(id) || s.length >= MAX_COMPARE ? s : [...s, id]) : s.filter((x) => x !== id)));

  const list = useMemo(() => {
    const num = (s: string) => (s.trim() && /^\d+(\.\d+)?$/.test(s.trim()) ? Number(s) : null);
    const lo = num(minP), hi = num(maxP), days = num(maxDays);
    const inf = (v: number | null) => v ?? Number.POSITIVE_INFINITY;
    const by: Record<SortKey, (a: Offer, b: Offer) => number> = {
      price_asc: (a, b) => a.total - b.total, price_desc: (a, b) => b.total - a.total,
      fastest: (a, b) => inf(a.timelineDays) - inf(b.timelineDays), rating: (a, b) => (b.reviewCount ? b.rating ?? 0 : -1) - (a.reviewCount ? a.rating ?? 0 : -1),
      warranty: (a, b) => (b.warrantyMonths ?? -1) - (a.warrantyMonths ?? -1), coverage: (a, b) => b.coverage.pct - a.coverage.pct,
      newest: (a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime(), value: (a, b) => b.valueScore - a.valueScore,
    };
    return data.offers
      .filter((o) => (showExcluded ? true : live(o)))
      .filter((o) => (completeOnly ? o.coverage.complete : true))
      .filter((o) => (shortOnly ? o.shortlisted : true))
      .filter((o) => (lo == null || o.total >= lo) && (hi == null || o.total <= hi))
      .filter((o) => days == null || (o.timelineDays != null && o.timelineDays <= days))
      // excluded offers always go last; complete offers ahead of partial ones when sorting by price
      .sort((a, b) => Number(Boolean(a.excluded)) - Number(Boolean(b.excluded)) || (sort.startsWith("price") ? Number(!a.coverage.complete) - Number(!b.coverage.complete) : 0) || by[sort](a, b));
  }, [data.offers, sort, completeOnly, shortOnly, showExcluded, minP, maxP, maxDays]);

  const compareOffers = (selected.length >= 2 ? selected.map((id) => data.offers.find((o) => o.id === id)).filter((o): o is Offer => Boolean(o)) : list.filter(live).slice(0, MAX_COMPARE));
  const filtersOn = completeOnly || shortOnly || showExcluded || minP || maxP || maxDays;
  const totalWeight = data.weights.reduce((s, w) => s + w.weight, 0);
  const sortOptions = [
    { value: "price_asc", label: L("السعر: الأقل أولاً", "Price: low to high") }, { value: "price_desc", label: L("السعر: الأعلى أولاً", "Price: high to low") },
    { value: "fastest", label: L("الأسرع تنفيذاً", "Fastest") }, { value: "rating", label: L("الأعلى تقييماً", "Top rated") },
    { value: "warranty", label: L("الأفضل ضماناً", "Best warranty") }, { value: "coverage", label: L("الأكثر مطابقة", "Best match") },
    { value: "value", label: L("أفضل قيمة وفق معاييرك", "Best value (your weights)") }, { value: "newest", label: L("الأحدث", "Newest") },
  ];
  const ViewBtn = ({ v, icon, label }: { v: View; icon: ReactNode; label: string }) => <Button size="sm" variant={view === v ? "default" : "ghost"} aria-pressed={view === v} onClick={() => setView(v)} className="flex-1 sm:flex-none">{icon}<span>{label}</span></Button>;

  return <div className="min-w-0 max-w-full space-y-5" data-testid="offers-board">
    <OffersSummary data={data} request={request} />
    <MarketContext request={request} />
    {!request.buyerOrgId && <BestFit data={data} a={actions} />}
    <Section className="!p-3 sm:!p-4">
      <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <div role="group" aria-label={L("طريقة العرض", "View")} className="flex gap-1 rounded-lg bg-muted p-1" data-testid="offers-view">
          <ViewBtn v="cards" icon={<LayoutGrid className="size-4" aria-hidden />} label={L("بطاقات", "Cards")} />
          <ViewBtn v="table" icon={<List className="size-4" aria-hidden />} label={L("جدول", "Table")} />
          <ViewBtn v="compare" icon={<Columns3 className="size-4" aria-hidden />} label={L("مقارنة", "Compare")} />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="w-full sm:w-56"><SimpleSelect value={sort} onChange={(v) => setSort(v as SortKey)} options={sortOptions} ariaLabel={L("ترتيب العروض", "Sort offers")} /></div>
        </div>
      </div>
      <details className="group mt-3" open={Boolean(filtersOn)}>
        <summary className="cursor-pointer select-none text-sm font-medium text-teal-700 dark:text-teal-300">{L("الفلاتر", "Filters")}{filtersOn ? ` · ${L("مفعّلة", "on")}` : ""}</summary>
        <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <label className="flex items-center gap-2 text-sm"><Switch checked={completeOnly} onCheckedChange={setCompleteOnly} />{L("العروض المكتملة فقط", "Complete offers only")}</label>
          <label className="flex items-center gap-2 text-sm"><Switch checked={shortOnly} onCheckedChange={setShortOnly} />{L("المفضلة فقط", "Shortlisted only")}</label>
          <label className="flex items-center gap-2 text-sm"><Switch checked={showExcluded} onCheckedChange={setShowExcluded} />{L("إظهار المستبعدة", "Show excluded")}</label>
          <div className="flex items-center gap-2 text-sm"><span className="shrink-0">{L("مدة حتى", "Max days")}</span><Input inputMode="numeric" dir="ltr" value={maxDays} onChange={(e) => setMaxDays(e.target.value.replace(/[^\d]/g, ""))} className="h-8 w-20" aria-label={L("أقصى مدة تنفيذ بالأيام", "Maximum timeline in days")} /></div>
          <div className="flex items-center gap-2 text-sm sm:col-span-2"><span className="shrink-0">{L("نطاق السعر", "Price range")}</span><Input inputMode="decimal" dir="ltr" placeholder={L("من", "min")} value={minP} onChange={(e) => setMinP(e.target.value.replace(/[^\d.]/g, ""))} className="h-8 w-28" aria-label={L("أقل سعر", "Minimum price")} /><span>–</span><Input inputMode="decimal" dir="ltr" placeholder={L("إلى", "max")} value={maxP} onChange={(e) => setMaxP(e.target.value.replace(/[^\d.]/g, ""))} className="h-8 w-28" aria-label={L("أعلى سعر", "Maximum price")} /></div>
          {filtersOn && <Button size="sm" variant="ghost" className="justify-self-start" onClick={() => { setCompleteOnly(false); setShortOnly(false); setShowExcluded(false); setMinP(""); setMaxP(""); setMaxDays(""); }}><X className="size-4" aria-hidden />{L("مسح الفلاتر", "Clear filters")}</Button>}
        </div>
      </details>
      {totalWeight > 0 && <p className="mt-3 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground"><span>{L("معايير التقييم في طلبك:", "Your evaluation criteria:")}</span>{data.weights.map((w) => <Tag key={w.key}>{evaluationLabel(w.key, L)} <Num>{Math.round((w.weight / totalWeight) * 100)}%</Num></Tag>)}<span>{L("— الأرخص ليس الأفضل تلقائياً.", "— the cheapest is not automatically the best.")}</span></p>}
    </Section>

    {list.length === 0 ? <EmptyState title={L("لا توجد عروض تطابق الفلاتر", "No offers match the filters")} hint={L("غيّر الفلاتر أو امسحها لعرض كل العروض.", "Change or clear the filters to see every offer.")} /> :
      view === "cards" ? <div className="grid grid-cols-1 gap-4 md:grid-cols-2 2xl:grid-cols-3">{list.map((o) => <OfferCard key={o.id} o={o} data={data} a={actions} selected={selected.includes(o.id)} onSelect={(v) => toggle(o.id, v)} selectDisabled={selected.length >= MAX_COMPARE} />)}</div> :
      view === "table" ? <OffersTable offers={list} data={data} a={actions} selected={selected} toggle={toggle} /> :
      compareOffers.length < 2 ? <EmptyState title={L("تحتاج عرضين على الأقل للمقارنة", "You need at least two offers to compare")} hint={L("ستظهر المقارنة هنا عند وصول عرض ثانٍ.", "The comparison appears here once a second offer arrives.")} /> :
      <>{selected.length < 2 && <Note>{L(`تُعرض أول ${compareOffers.length} عروض حسب الترتيب الحالي. اختر من 2 إلى ${MAX_COMPARE} عروض بخانة «قارن» لمقارنة عروض بعينها.`, `Showing the first ${compareOffers.length} offers in the current order. Tick “Compare” on 2–${MAX_COMPARE} offers to choose.`)}</Note>}<CompareView offers={compareOffers} data={data} a={actions} onRemove={(id) => toggle(id, false)} /></>}

    {selected.length > 0 && view !== "compare" && <div className="sticky bottom-20 z-30 mx-auto flex w-full max-w-xl items-center justify-between gap-3 rounded-xl border border-border bg-card/95 p-3 shadow-lg backdrop-blur lg:bottom-4" data-testid="compare-bar" role="region" aria-label={L("شريط المقارنة", "Comparison bar")}>
      <p className="text-sm"><Num>{selected.length}</Num> / <Num>{MAX_COMPARE}</Num> {L("للمقارنة", "selected")}</p>
      <div className="flex gap-2"><Button size="sm" variant="ghost" onClick={() => setSelected([])}>{L("مسح", "Clear")}</Button><Button size="sm" disabled={selected.length < 2} onClick={() => { setView("compare"); window.scrollTo({ top: 0, behavior: "smooth" }); }}><Columns3 className="size-4" aria-hidden />{L("قارن الآن", "Compare now")}</Button></div>
    </div>}
    <p className="flex items-start gap-2 text-xs text-muted-foreground"><FileText className="mt-0.5 size-3.5 shrink-0" aria-hidden />{L("الأرقام محسوبة من العروض الفعلية. الشارات حقائق من البيانات وليست توصية، والقرار لك وحدك.", "Figures are computed from the actual offers. Badges are facts from the data, not recommendations; the decision is yours.")}</p>
  </div>;
}

/**
 * «سياق السوق» (reference image 2): the published market range for this request's category with the buyer's OWN offers on
 * it. Side information only: the offer cards, order and actions stay as they are. The server returns it only to the
 * request's owner in the account in use, never during a live auction or while prices are sealed; hidden when the part is off.
 */
function MarketContext({ request }: { request: RequestFull }) {
  const { L, locale: lang } = useI18n();
  const account = request.buyerOrgId ? `company:${request.buyerOrgId}` : "buyer";
  const status = useMarketStatus(account);
  const q = trpc.marketView.offerContext.useQuery({ account, requestId: request.id }, { enabled: !!status.data?.offer_context, retry: false, staleTime: 120_000 });
  if (!status.data?.offer_context || !q.data) return null;
  const c = q.data;
  if (c.state === "live_auction" || c.state === "sealed" || c.state === "no_offers") return null;
  return (
    <Section title={<span className="flex flex-wrap items-center gap-2">{L("سياق السوق", "Market context")}<DemoBadge show={"demo" in c ? c.demo : false} /></span>}
      description={L("موقع عروضك من الأسعار المنشورة لهذا التصنيف. معلومة إضافية فقط؛ لا تغيّر ترتيب العروض ولا تلزمك باختيار الأرخص.", "Where your offers sit against the published prices for this category. Extra information only; it does not reorder offers or oblige you to choose the cheapest.")}>
      <div data-testid="market-context">
        {c.state === "no_comparable" ? <NotEnoughData hint={L("هذا الطلب لا يُقارن بسعر السوق (طلب جماعي أو باقة أو طلب معلومات، أو بنود بأسس تسعير مختلفة).", "This request is not compared with market prices (group, package or information request, or lines on different pricing bases).")} />
          : c.state === "not_enough" ? <NotEnoughData />
          : (
            <>
              <PriceRangeBar low={c.cell.typicalLow} median={c.cell.median} high={c.cell.typicalHigh}
                markers={c.offers.filter((o) => o.value !== null).map((o) => ({ key: o.id, label: aliasText(o.alias, L).replace(/^.*?(\S+)$/, "$1"), value: o.value! }))} testId="market-context-range" />
              <ul className="mt-3 grid gap-1 text-xs sm:grid-cols-2" data-testid="market-context-offers">
                {c.offers.map((o) => (
                  <li key={o.id} className="flex items-center justify-between gap-2 rounded-md bg-muted/50 px-2 py-1">
                    <span>{aliasText(o.alias, L)}</span>
                    {o.value === null ? <span className="text-muted-foreground">{L("غير قابل للمقارنة", "Not comparable")}</span>
                      : <span><Num>{fmtNum(o.value)}</Num> · {o.value < c.cell.typicalLow ? L("أقل من النطاق المعتاد", "Below the typical range") : o.value > c.cell.typicalHigh ? L("أعلى من النطاق المعتاد", "Above the typical range") : L("ضمن النطاق المعتاد", "Within the typical range")}</span>}
                  </li>
                ))}
              </ul>
              {c.fellBack && <p className="mt-2 text-[11px] text-muted-foreground">{L("لا تكفي بيانات إمارة الطلب، فهذا نطاق جميع الإمارات.", "Not enough data for the request's emirate, so this is the all-emirates range.")}</p>}
              <p className="mt-2 text-[11px] text-muted-foreground">{L("قيم عروضك هنا لكل وحدة، صافية من الضريبة وبعد الخصم ودون النقل والتركيب، لتُقارن بالأساس نفسه. السعر الأقل من النطاق ليس بالضرورة أفضل: راجع النطاق والضمان والمدة.", "Your offers here are per unit, net of VAT, after discount and without transport and installation, to compare on the same basis. A price below the range is not necessarily better: check scope, warranty and timeline.")}</p>
              <SourceLine className="mt-2" series="award" period={c.cell.period} basis={c.cell.basis as "unit" | "lump"} unit={c.cell.unit} builtAt={c.release?.builtAt} version={c.release?.version} />
              <p className="mt-1 text-[11px] text-muted-foreground">{L(`${bandText(c.cell.transactions, "award", L)} · ${kindText(c.cell.kind, L)} · ${basisText(c.cell.basis as "unit" | "lump", c.cell.unit, L, lang)}`, `${bandText(c.cell.transactions, "award", L)} · ${kindText(c.cell.kind, L)} · ${basisText(c.cell.basis as "unit" | "lump", c.cell.unit, L, lang)}`)}</p>
            </>
          )}
      </div>
    </Section>
  );
}

/** Stated working days and hours, and a day off running now (from the provider's «ساعات العمل والإجازات»). */
function WorkHours({ availability }: { availability: { week: Array<{ day: number; open: string; close: string }>; offUntil: string | null; workingNow: boolean } | null | undefined }) {
  const { L, locale } = useI18n();
  if (!availability) return null;
  const week = weekSummary({ week: availability.week, off: [] }, locale);
  return <p data-testid="offer-hours" className="mt-1 flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
    <Clock className="size-3.5" aria-hidden />
    {availability.offUntil ? <span className="text-amber-700 dark:text-amber-300">{L(`في إجازة حتى ${fmtDate(availability.offUntil, locale)}`, `On leave until ${fmtDate(availability.offUntil, locale)}`)}</span> : week ? <span className={availability.workingNow ? "text-teal-700 dark:text-teal-300" : undefined}>{availability.workingNow ? L("يعمل الآن", "Working now") : L("خارج ساعات العمل الآن", "Outside working hours now")}</span> : null}
    {week && <span>{week}</span>}
  </p>;
}
