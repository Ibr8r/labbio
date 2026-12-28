import { useCallback, useState } from "react";
import { useActingProvider } from "@/components/app/HeaderMenus";
import { useLocation } from "wouter";
import { toast } from "sonner";
import Decimal from "decimal.js";
import { Gavel, Clock3, ShieldCheck, Users, TrendingDown } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { DataTable, type Column } from "@/components/app/DataTable";
import { PageHeader, Section, KV, StatusBadge, Money, Num, Note, PrivacyNote, EmptyState, ErrorState, PageSkeleton, Spinner, Field, ConfirmDialog, StatCard, Tag, Countdown } from "@/components/app/ui";
import { trpc } from "@/lib/trpc";
import { useI18n } from "@/i18n";
import { fmtDateTime, errMsg } from "@/lib/format";
import { useMe } from "@/lib/me";
import { useScopeBase, type Outputs } from "./common";

type State = Outputs["auction"]["state"];
type BuyerState = Extract<State, { role: "buyer" }>;
type ProviderState = Extract<State, { role: "provider" }>;
type BidRow = BuyerState["bids"][number];
type History = ProviderState["myHistory"][number];

export function AuctionRoom({ requestId }: { requestId: string }) {
  const { t, L, locale } = useI18n();
  const [, nav] = useLocation();
  const base = useScopeBase();
  const q = trpc.auction.state.useQuery({ requestId }, { refetchInterval: query => query.state.data?.status === "running" ? 3_000 : 20_000, retry: 1 });
  const qError = q.data ? (q.error as Error | null) : null;
  const onClockDone = useCallback(() => { void q.refetch(); }, [q.refetch]);
  if (q.isLoading) return <PageSkeleton />;
  if (q.error?.data?.code === "NOT_FOUND") return <EmptyState title={L("لا يوجد مزاد لهذا الطلب","No auction for this request")} hint={L("يتوفر غرفة المزاد فقط إذا أنشأت المنصة مزاداً لهذا الطلب.","An auction room is available only when the platform has created an auction for this request.")} />;
  if (q.error) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  if (!q.data) return <EmptyState title={L("لا يوجد مزاد","No auction")} />;
  const s = q.data;
  const offset = s.serverNow.getTime() - Date.now();
  const running = s.status === "running";
  const scheduled = s.status === "scheduled";
  const closed = s.status === "closed";
  const ended = closed || s.serverNow >= s.endAt;
  const historyLabel = (status: string) => ({ active: L("سارية","Active"), invalid: L("لم تعد سارية / استُبدلت","Invalid / superseded"), withdrawn: L("مسحوبة بموافقة المنصة","Withdrawn with platform approval") }[status] ?? L("حالة غير معروفة","Unknown status"));
  const rules = <Section title={L("قواعد المزايدة","Auction rules")} description={L("القواعد المعلنة والمحفوظة. لا تُعدّل هذه الصفحة شروط المزاد.","Rules announced and stored on the platform. This page does not change auction terms.")}><KV items={[
    { k: L("قيمة التخفيض المطلوب","Required decrement"), v: s.decrementType === "amount" ? <Money value={s.decrementValue} currency={s.currency} /> : <Num>{s.decrementValue}%</Num> },
    // F2: bids are announced before VAT; the auction sets no VAT rate and none is assumed at award
    { k: L("أساس الأسعار","Price basis"), v: L("قبل ضريبة القيمة المضافة. لا يحدد المزاد نسبة ضريبة ولا تُضاف تلقائياً عند الترسية؛ تُطبّق إن انطبقت على المزوّد وفق أهليته.","Before VAT. The auction sets no VAT rate and none is added automatically at award; it applies only if it applies to the provider.") },
    { k: L("الحد الأدنى للمزايدة","Minimum bid"), v: s.minBid != null ? <Money value={s.minBid} currency={s.currency} /> : L("لا يوجد حد أدنى","No minimum set") },
    { k: L("الحد الأعلى للمزايدة","Maximum bid"), v: s.maxBid != null ? <Money value={s.maxBid} currency={s.currency} /> : L("لا يوجد حد أعلى","No maximum set") },
    { k: L("قاعدة منع القنص","Anti-sniping"), v: s.antiSnipe ? L("نافذة ","Window: ") : L("غير مفعّلة في قواعد المزاد","Not enabled in the auction rules") },
    ...(s.antiSnipe ? [{ k: L("نافذة التمديد (ثوانٍ)","Extension window (seconds)"), v: <Num>{s.antiSnipe.windowSec}</Num> }, { k: L("مدة التمديد (ثوانٍ)","Extension duration (seconds)"), v: <Num>{s.antiSnipe.extendSec}</Num> }] : []),
    { k: L("التمديدات المستخدمة / الحد","Extensions used / cap"), v: <Num>{s.extensionsUsed} / {s.maxExtensions}</Num> },
    ...(s.role === "provider" ? [{ k: L("إظهار أفضل سعر للآخرين","Show best competing price"), v: s.showBestPrice ? L("مفعّل وفق القواعد","Enabled by auction rules") : L("محجوب وفق القواعد","Hidden by auction rules") }] : []),
  ]} />{s.rulesText && <div className="mt-4 border-t border-border pt-4"><h3 className="mb-2 text-sm font-semibold">{L("النص الإضافي المعلن","Additional published rules")}</h3><p className="whitespace-pre-wrap text-sm text-muted-foreground">{s.rulesText}</p></div>}<Note tone="info" className="mt-4">{L("تنخفض المنافسة نحو أقل عرض ساري. التساوي يحسم وفق ترتيب المنصة وأسبقية الإرسال. لكل مزود تخفيض مقارنةً بأفضل عرض ساري له.","Competition moves toward the lowest active offer. Ties follow Platform ranking and submission order. Each provider improves against their own best active bid.")}</Note></Section>;
  return <div className="space-y-5"><PageHeader title={L("غرفة المزاد المباشر","Live reverse-auction room")} subtitle={L("العروض السرية مرتّبة ومخفية الهوية. لا ترسية أو قبول آلي عند الإغلاق.","Ranked, anonymous offers. Closing does not award or accept anything automatically.")} badge={<StatusBadge kind="auction" status={s.status} />} actions={<Tag>{L("مرجع الطلب","Request reference")} · <Num>{requestId}</Num></Tag>} />
    {qError && <Note tone="warn">{errMsg(q.error, t)} <Button size="sm" variant="link" onClick={() => void q.refetch()}>{L("إعادة المحاولة","Retry")}</Button></Note>}
    <div className="grid gap-3 sm:grid-cols-2"><div className="surface p-4 sm:p-5"><p className="flex items-center gap-2 text-sm font-medium text-muted-foreground"><Clock3 className="size-4" />{scheduled ? L("حتى بدء المزاد","Until auction starts") : L("حتى نهاية المزاد","Until auction ends")}</p><p className="mt-2 text-3xl font-bold"><Countdown to={scheduled ? s.startAt : s.endAt} serverOffsetMs={offset} onDone={onClockDone} className="num" /></p><p className="mt-2 text-xs text-muted-foreground">{L("الوقت المعروض حسب المنصة. التقديم والغلاق يُحسمان.","The displayed time follows the platform. Submission and closure are decided by the platform.")}</p><p className="mt-2 text-xs text-muted-foreground">{L("التحديث: ","Refresh: ")}{running ? L("كل 3 ثوانٍ أثناء التشغيل","Every 3 seconds while running") : L("كل 20 ثانية","Every 20 seconds")}</p></div><StatCard icon={<Users className="size-5" />} label={L("مشاركون بعرض ساري","Participants with active bids")} value={<Num>{s.participants}</Num>} hint={L("عدد مقدمي الخدمة الذين لديهم عرض ساري فقط.","Only providers with an active bid are counted.")} /></div>
    <Note tone="privacy" title={L("خصوصية المزاد","Auction privacy")}>{L("يرى المشتري معرفات بديلة للعروض. يرى المزود ترتيبه وعروضه فقط، وأفضل سعر المنافسين فقط إذا سمحت القواعد بإظهاره. لا تُعرض أسماء أو وسائل اتصال.","The buyer sees aliases for offers. A provider sees only their rank, own bids and — only when permitted by rules — the best competing price. Names and contact details are not exposed.")}</Note>
    {ended && <Note tone="warn" title={L("انتهى تقديم المزايدات","Bidding has ended")}>{L("انتهى تقديم المزايدات — يقرر المشتري؛ لا تتم ترسية تلقائية.","Bidding ended — the buyer decides; nothing is awarded automatically.")}</Note>}
    {closed && <Note tone="info">{L("قد يتخذ المشتري قراره من الطلبات أو العروض وفق النطاق والمرفقات والشروط المعلنة. لا يتغير وضع الطلب لمجرد انتهاء المؤقت.","The buyer may decide from the request or offers based on the scope, attachments and published terms. The request status does not change merely because the timer ends.")}</Note>}
    {s.status === "cancelled" && <Note tone="warn">{L("أُلغي هذا المزاد. لا يمكن تقديم مزايدة جديدة أو طلب سحب من هذه الحالة.","This auction was cancelled. New bids cannot be submitted and withdrawal is not available from this state.")}</Note>}
    {s.role === "buyer" ? <BuyerBids s={s} locale={locale} historyLabel={historyLabel} /> : <ProviderBids requestId={requestId} s={s} historyLabel={historyLabel} />}
    {rules}
  </div>;
}

function BuyerBids({ s, locale, historyLabel }: { s: BuyerState; locale: "ar" | "en"; historyLabel: (status: string) => string }) {
  const { t, L } = useI18n();
  const columns: Column<BidRow>[] = [
    { key: "rank", header: L("الترتيب","Rank"), cell: r => <Num>{r.rank}</Num>, sortValue: r => r.rank },
    { key: "provider", header: L("مقدم الخدمة","Provider"), cell: r => L(`مقدم خدمة ${r.alias}`, `Provider ${r.alias}`), searchValue: r => L(`مقدم خدمة ${r.alias}`, `Provider ${r.alias}`) },
    { key: "amount", header: L("المبلغ (قبل الضريبة)","Amount (before VAT)"), cell: r => <Money value={r.amount} currency={s.currency} />, sortValue: r => Number(r.amount), csv: r => `${s.currency} ${r.amount}` },
    { key: "time", header: L("وقت المزايدة","Bid time"), cell: r => fmtDateTime(r.at, locale), sortValue: r => r.at.getTime() },
  ];
  return <Section title={L("العروض السارية المرتّبة","Ranked active offers")} description={L("ترتيب المنصة للأقل سعر. لا يمكن ترسية العروض من هذه الشاشة.","Platform ranking by lowest price. Offers cannot be awarded from this screen.")}><DataTable data={s.bids} columns={columns} rowKey={r => `${r.alias}-${r.rank}`} exportName="labibid-auction-ranked-offers" empty={L("لم تُسجل مزايدات سارية بعد.","No active bids recorded yet.")} pageSizeOptions={[25]} initialPageSize={25} />{s.withdrawn.length > 0 && <Note tone="info" className="mt-3" data-testid="buyer-withdrawn">{L("خارج الترتيب بعد سحب معتمد من المنصة: ","Out of the ranking after a withdrawal approved by the platform: ")}{s.withdrawn.map(w => L(`مقدم خدمة ${w.alias}`, `Provider ${w.alias}`)).join("، ")}</Note>}<p className="mt-3 text-xs text-muted-foreground">{L("المعاينة محدودة بالعروض السارية التي تعيدها المنصة. لا تُعرض المزايدات المستبدلة في هذا الملخص.","This summary contains only active offers returned by the platform; superseded bids are not shown.")}</p></Section>;
}

function ProviderBids({ requestId, s, historyLabel }: { requestId: string; s: ProviderState; historyLabel: (status: string) => string }) {
  const { t, L, locale } = useI18n();
  const me = useMe();
  const utils = trpc.useUtils();
  const [amount, setAmount] = useState("");
  const [attempt, setAttempt] = useState<{ amount: string; key: string } | null>(null);
  const [error, setError] = useState("");
  const running = s.status === "running";
  const profile = useActingProvider();
  const providerReason = me.isLoading ? L("جارٍ التحقق من ملف مقدم الخدمة.","Checking the provider profile.") : !profile ? L("أنشئ ملف مقدم خدمة أولاً.","Create a provider profile first.") : profile.status !== "active" ? L("حساب مقدم الخدمة موقوف.","The provider account is suspended.") : profile.verificationStatus !== "verified" ? L("يلزم التحقق من حساب مقدم الخدمة قبل المزايدة.","Provider verification is required before bidding.") : !running ? s.status === "scheduled" ? L("لم يبدأ المزاد بعد.","The auction has not started.") : s.status === "cancelled" ? L("أُلغي المزاد.","The auction was cancelled.") : L("انتهى تقديم المزايدات؛ يقرر المشتري ولا ترسية تلقائية.","Bidding has ended; the buyer decides and nothing is awarded automatically.") : undefined;
  const bid = trpc.auction.bid.useMutation({ onSuccess: () => { toast.success(L("تم تأكيد المزايدة. حدّثنا ترتيبك وعروضك.","Bid confirmed. Your rank and bid history have been refreshed.")); void utils.auction.state.invalidate({ requestId }); void utils.quote.invalidate(); setAttempt(null); setAmount(""); setError(""); }, onError: e => { const mapped = bidServerError(e, L); setError(mapped); toast.error(mapped); } });
  function validate(value: string): string | undefined {
    if (!/^\d+(\.\d+)?$/.test(value) || value.length > 24) return L("أدخل مبلغاً عددياً موجباً بدون إشارات أو صيغة علمية، وبطول لا يزيد عن 24 محرفاً.","Enter a positive decimal amount without signs or scientific notation, up to 24 characters.");
    const n = new Decimal(value);
    if (!n.isFinite() || n.lte(0)) return L("يجب أن تكون المزايدة أكبر من صفر.","The bid must be greater than zero.");
    if (s.minBid != null && n.lt(new Decimal(s.minBid))) return L("المبلغ أقل من الحد الأدنى للمزايدة.","The amount is below the auction's minimum bid.");
    if (s.maxBid != null && n.gt(new Decimal(s.maxBid))) return L("المبلغ أعلى من الحد الأعلى للمزايدة.","The amount is above the auction's maximum bid.");
    if (s.myBest != null) {
      const prev = new Decimal(s.myBest);
      if (n.eq(prev)) return L("هذا هو مبلغ مزايدتك الحالية. أدخل مبلغاً أقل منه بالحد الأدنى المعلن على الأقل.","This is already your current bid. Enter an amount lower by at least the published minimum decrement.");
      if (n.gt(prev)) return L("لا يمكن رفع مزايدتك. يجب تخفيضها عن أفضل عرض ساري لديك.","Your bid cannot be raised. It must be lower than your own best active bid.");
      const step = s.decrementType === "percent" ? prev.times(new Decimal(s.decrementValue).div(100)) : new Decimal(s.decrementValue);
      if (prev.minus(n).lt(step.minus(new Decimal("0.000001")))) return L("التخفيض أقل من الحد المطلوب عن أفضل عرض لديك.","The decrement is below the required improvement against your own best bid.");
    }
    return undefined;
  }
  const fieldError = amount ? validate(amount) : null;
  const historyColumns: Column<History>[] = [
    { key: "amount", header: L("المبلغ (قبل الضريبة)","Amount (before VAT)"), cell: r => <Money value={r.amount} currency={s.currency} />, sortValue: r => Number(r.amount), csv: r => `${s.currency} ${r.amount}` },
    { key: "status", header: t("a.status"), cell: r => <Tag tone={r.status === "active" ? "green" : r.status === "withdrawn" ? "red" : "neutral"}>{historyLabel(r.status)}</Tag>, searchValue: r => historyLabel(r.status) },
    { key: "seq", header: L("التسلسل","Sequence"), cell: r => <Num>{r.seq}</Num>, sortValue: r => r.seq },
    { key: "time", header: L("الوقت","Time"), cell: r => fmtDateTime(r.at, locale), sortValue: r => r.at.getTime() },
  ];
  return <div className="space-y-5"><div className="grid gap-3 sm:grid-cols-3"><StatCard label={L("ترتيبي","My rank")} value={s.myRank != null ? <Num>#{s.myRank}</Num> : s.outOfRanking ? <span data-testid="out-of-ranking">{L("خارج الترتيب (سُحبت مزايدتك)","Out of the ranking (bid withdrawn)")}</span> : L("لا عرض ساري","No active bid")} /><StatCard label={L("أفضل مزايدتي","My best bid")} value={s.myBest == null ? L("لا عرض ساري","No active bid") : <Money value={s.myBest} currency={s.currency} />} /><StatCard label={L("أفضل سعر منافس","Best competing price")} value={s.showBestPrice && s.bestPrice != null ? <Money value={s.bestPrice} currency={s.currency} /> : L("محجوب وفق القواعد","Hidden by rules")} hint={!s.showBestPrice ? L("أظهرت المنصة منع نشر أفضل سعر منافس وفق قواعد المزاد.","The platform has not authorized publication of the best competing price.") : undefined} /></div>
    <Section title={L("تقديم مزايدة","Place a bid")} description={providerReason}>{providerReason && <p className="mb-3 text-sm text-muted-foreground">{providerReason}</p>}<Note tone="warn" className="mb-4">{L("المزايدة المؤكدة لا تُرفع ولا تُسحب تلقائياً. السحب يتم بطلب موثّق يراجعه موظف مخوّل لدى المنصة.","A confirmed bid cannot be raised or withdrawn automatically. Withdrawal goes through a documented request reviewed by an authorised platform staff member.")}</Note><form className="space-y-4" onSubmit={e => { e.preventDefault(); setError(""); const invalid = validate(amount.trim()); if (invalid || providerReason || attempt) { if (invalid) setError(invalid); return; } setAmount(amount.trim()); setAttempt({ amount: amount.trim(), key: crypto.randomUUID() }); }}><div className="grid items-end gap-4 sm:grid-cols-[minmax(0,1fr)_auto]"><Field label={L("المبلغ الإجمالي للمزايدة","Total bid amount")} required htmlFor="auction-bid" error={fieldError} hint={<>{L("التخفيض المطلوب عن أفضل عرض لديك: ","Required improvement against your best bid: ")}{s.myBest == null ? L("لا تخفيض مقارنةً بعرض سابق قبل مزايدتك الأولى؛ تنطبق الحدود المعلنة.","No previous-bid decrement applies to your first bid; published limits apply.") : s.decrementType === "amount" ? <Money value={s.decrementValue} currency={s.currency} /> : <Num>{s.decrementValue}%</Num>}</>}><Input id="auction-bid" dir="ltr" inputMode="decimal" value={amount} onChange={e => { setAmount(e.target.value); setError(""); }} maxLength={24} disabled={bid.isPending || !!attempt || !!providerReason} placeholder={L("مبلغ المزايدة","Bid amount")} /></Field><Button type="submit" disabled={!!providerReason || !amount.trim() || !!fieldError || !!attempt || bid.isPending}>{bid.isPending && <Spinner />}<TrendingDown className="size-4" />{L("مراجعة وتأكيد المزايدة","Review and confirm bid")}</Button></div>{error && !attempt && <p role="alert" className="text-sm text-destructive">{error}</p>}<Note tone="info">{L("تتحقق المنصة من أهلية مقدم الخدمة للمنافسة: التصنيف والمنطقة والإثبات والموافقة والدعوة وموعد الطلب. لا تعيد حالة المزاد وحدها هذه الأهلية، وقد ترفض المنصة مزايدتك رغم فتح المزاد.","The platform checks provider eligibility: category, service area, verification, account approval, invitation and request deadlines. Auction status alone does not expose all these checks, so the platform may reject a bid even while the auction is running.")}</Note></form></Section>
    <Section title={L("سجل مزايداتي","My bid history")}><DataTable data={s.myHistory} columns={historyColumns} rowKey={r => String(r.seq)} exportName="labibid-my-auction-bids" empty={L("لم تُسجل مزايدات لك بعد.","You have no recorded bids yet.")} /></Section><WithdrawalPanel requestId={requestId} s={s} />
    {attempt && <ConfirmDialog open onOpenChange={v => { if (!v && !bid.isPending) { setAttempt(null); setError(""); } }} title={L("تأكيد المزايدة","Confirm bid")} description={<span>{L("مزايدة بمبلغ ","Bid ")}<Money value={attempt.amount} currency={s.currency} />{L(" — لا يمكن رفعها أو سحبها"," — cannot be raised or withdrawn")}</span>} pending={bid.isPending} confirmLabel={L("تأكيد المزايدة","Confirm bid")} destructive onConfirm={() => { const latest = utils.auction.state.getData({ requestId }); if (!latest || latest.role !== "provider" || latest.status !== "running") { setError(L("تغيرت حالة المزاد أو البيانات. ألغِ المحاولة وأعد فتحها للتحقق من أحدث الحالة.","The auction state or data has changed. Cancel this attempt and reopen it to check the latest state.")); return; } const validation = validate(attempt.amount); if (validation) return setError(validation); setError(""); bid.mutate({ requestId, amount: attempt.amount, idempotencyKey: attempt.key, confirm: true }); }}><Note tone="warn">{L("راجع المبلغ النهائي. لا يمكن رفع مزايدة مؤكدة. إعادة المحاولة لنفس هذه المحاولة تستخدم مفتاح عدم التكرار نفسه.","Review the final total. A confirmed bid cannot be raised. Retrying this attempt reuses the same idempotency key.")}</Note><p className="text-xs text-muted-foreground">{L("مفتاح عدم التكرار لهذه المحاولة: ","Idempotency key for this attempt: ")}<span dir="ltr">{attempt.key}</span></p>{error && <p role="alert" className="text-sm text-destructive">{error}</p>}</ConfirmDialog>}
  </div>;
}

/** Bid withdrawal: a documented request reviewed by authorised staff (platform rules in the terms). */
function WithdrawalPanel({ requestId, s }: { requestId: string; s: ProviderState }) {
  const { t, L, locale } = useI18n();
  const utils = trpc.useUtils();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");
  const m = trpc.auction.requestWithdrawal.useMutation({ onSuccess: () => { toast.success(L("أُرسل طلب السحب للمراجعة. تبقى مزايدتك في الترتيب حتى يصدر القرار.","Withdrawal request sent for review. Your bid stays in the ranking until the decision.")); setOpen(false); setReason(""); setError(""); void utils.auction.state.invalidate({ requestId }); }, onError: e => setError(errMsg(e, t)) });
  const w = s.withdrawal;
  const pending = w?.status === "requested";
  const exceptional = s.withdrawalPhase === "after_close";
  const min = exceptional ? 30 : 10;
  const canAsk = Boolean(s.activeBidId) && !pending && (s.withdrawalPhase === "running" || exceptional);
  const statusNote = w && <Note tone={w.status === "approved" ? "info" : w.status === "rejected" ? "warn" : "info"} title={w.status === "requested" ? L("طلب السحب بانتظار المراجعة","Withdrawal request under review") : w.status === "approved" ? L("اعتُمد سحب مزايدتك","Your bid withdrawal was approved") : L("رُفض طلب السحب","Withdrawal request rejected")}>
    <p data-testid="withdrawal-status">{w.status === "requested" ? L("تبقى مزايدتك سارية في الترتيب حتى يصدر القرار.","Your bid stays in the ranking until the decision.") : w.status === "approved" ? (s.outOfRanking ? (s.withdrawalPhase === "running" ? L("أنت خارج الترتيب ولم تُستعد مزايداتك السابقة. يمكنك تقديم مزايدة جديدة ما دام المزاد مفتوحاً.","You are out of the ranking and your earlier bids were not restored. You may place a new bid while the auction is open.") : L("أنت خارج الترتيب ولم تُستعد مزايداتك السابقة.","You are out of the ranking and your earlier bids were not restored.")) : L("قدّمت مزايدة جديدة بعد السحب وعدت إلى الترتيب بها.","You placed a new bid after the withdrawal and are back in the ranking with it.")) : L("تبقى مزايدتك سارية في الترتيب.","Your bid stays in the ranking.")}</p>
    <p className="mt-1 text-xs text-muted-foreground">{L("سببك: ","Your reason: ")}{w.reason} · {fmtDateTime(w.at, locale)}{w.note ? <> · {L("ملاحظة المراجع: ","Reviewer's note: ")}{w.note}</> : null}</p>
  </Note>;
  const why = s.withdrawalPhase === "awarded" ? L("رُسي الطلب: لم يعد السحب ممكناً. يستطيع العميل إلغاء الترسية قبل توقيع العقد، وبعده يُتبع مسار النزاع.","The request was awarded: withdrawal is no longer possible. The client may cancel the award before the contract is signed; after that, a dispute applies.") : s.withdrawalPhase === "cancelled" ? L("أُلغي المزاد.","The auction was cancelled.") : !s.activeBidId ? L("لا توجد لديك مزايدة سارية لسحبها.","You have no active bid to withdraw.") : pending ? L("لديك طلب بانتظار المراجعة.","You have a request under review.") : undefined;
  return <Section title={L("سحب المزايدة","Bid withdrawal")} description={L("يراجع الطلب موظف مخوّل. عند الموافقة تخرج من الترتيب ولا تُستعاد مزايداتك السابقة، ويُعاد احتساب الترتيب ويُبلَّغ العميل. يُحفظ الطلب وسببه والقرار في السجل دون حذف.","An authorised staff member reviews the request. If approved you leave the ranking, your earlier bids are not restored, the ranking is recomputed and the client is told. The request, its reason and the decision stay on record.")}>
    <div className="space-y-3">{statusNote}
      {exceptional && canAsk && <Note tone="warn">{L("انتهى المزاد ولم تتم الترسية: السحب الآن استثنائي ويحتاج سبباً مبرراً، ويراعي المراجع مدة صلاحية عرضك وحقوق الأطراف المتضررة.","The auction has closed without an award: a withdrawal is now an exception that needs a justified reason; the reviewer weighs your offer's validity and the rights of affected parties.")}</Note>}
      <Button variant="outline" data-testid="request-withdrawal" disabled={!canAsk} title={why} onClick={() => { setOpen(true); setError(""); }}>{exceptional ? L("طلب سحب استثنائي","Request an exceptional withdrawal") : L("طلب سحب مزايدتي","Request to withdraw my bid")}</Button>
      {why && !w && <p className="text-xs text-muted-foreground">{why}</p>}
    </div>
    {open && <ConfirmDialog open onOpenChange={v => { if (!v && !m.isPending) setOpen(false); }} title={exceptional ? L("طلب سحب استثنائي بعد الإغلاق","Exceptional withdrawal after the close") : L("طلب سحب المزايدة","Request bid withdrawal")} description={<span>{L("مزايدتك السارية: ","Your active bid: ")}{s.myBest != null ? <Money value={s.myBest} currency={s.currency} /> : "—"}</span>} pending={m.isPending} confirmLabel={L("إرسال الطلب","Send request")} destructive confirmDisabled={reason.trim().length < min} onConfirm={() => { if (reason.trim().length < min) return setError(L(`اكتب السبب (${min} حرفاً على الأقل).`, `Write the reason (at least ${min} characters).`)); m.mutate({ bidId: s.activeBidId!, reason: reason.trim() }); }}>
      <Field label={L("سبب السحب","Reason for withdrawal")} htmlFor="w-reason" required hint={L(`${min} حرفاً على الأقل. يراه موظف المنصة ويُحفظ في السجل.`, `At least ${min} characters. Seen by platform staff and kept on record.`)}><Textarea id="w-reason" value={reason} maxLength={500} onChange={e => setReason(e.target.value)} disabled={m.isPending} /></Field>
      {error && <p className="text-sm text-destructive" role="alert">{error}</p>}
    </ConfirmDialog>}
  </Section>;
}

function bidServerError(e: unknown, L: (ar: string, en: string) => string) {
  const raw = errMsg(e);
  const known: Record<string, string> = {
    NOT_STARTED: L("لم يبدأ المزاد بعد.","The auction has not started."),
    CLOSED: L("انتهى تقديم المزايدات.","Bidding has ended."),
    CANCELLED: L("أُلغي المزاد.","The auction was cancelled."),
    BELOW_MIN_DECREMENT: L("يجب تخفيض مزايدتك عن أفضل عرض لديك بالحد الأدنى المعلن.","Your bid must improve your own best bid by the published minimum decrement."),
    ABOVE_MAX_BID: L("المزايدة أعلى من الحد الأعلى المعلن.","The bid is above the published maximum."),
    BELOW_MIN_BID: L("المزايدة أقل من الحد الأدنى المعلن أو المبلغ غير صالح.","The bid is below the published minimum or the amount is invalid."),
    SAME_AS_CURRENT: L("هذا هو مبلغ مزايدتك الحالية. أدخل مبلغاً أقل منه بالحد الأدنى المعلن على الأقل.","This is already your current bid. Enter an amount lower by at least the published minimum decrement."),
    SAME_PROVIDER_HIGHER: L("لا يمكن رفع مزايدتك؛ يجب أن تكون أقل من مزايدتك الحالية.","Your bid cannot be raised; it must be lower than your current bid."),
  };
  const code = Object.keys(known).find(k => raw.includes(k));
  return code ? known[code] : raw;
}
