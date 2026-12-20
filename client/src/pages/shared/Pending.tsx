import { Link, useLocation } from "wouter";
import { AlertTriangle, ArrowRight, BadgeCheck, CalendarClock, CheckCircle2, ClipboardCheck, FileSignature, Gavel, Hammer, PackageCheck, Receipt, RefreshCcw, Siren, Trophy, Wrench, type LucideIcon } from "lucide-react";
import { useI18n } from "@/i18n";
import { trpc } from "@/lib/trpc";
import { providerBase } from "@/lib/me";
import { fmtDate, fmtDateTime, fmtRel } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { EmptyState, ErrorState, Money, Num, PageHeader, SkeletonRows, Tag } from "@/components/app/ui";
import type { RouterOutputs } from "../buyer/_shared";

type Item = RouterOutputs["pending"]["list"]["items"][number];
type L = (ar: string, en: string) => string;

const KIND: Record<Item["kind"], { icon: LucideIcon; label: (L: L, i: Item) => string; action: (L: L) => string }> = {
  sign_contract: { icon: FileSignature, label: (L) => L("عقد بانتظار توقيعك", "Contract awaiting your signature"), action: (L) => L("مراجعة وتوقيع", "Review & sign") },
  decide_offers: { icon: Gavel, label: (L, i) => L(`انتهى استقبال العروض — بانتظار قرارك (${i.meta?.offers ?? ""})`, `Offers closed — awaiting your decision (${i.meta?.offers ?? ""})`), action: (L) => L("مقارنة وترسية", "Compare & award") },
  accept_delivery: { icon: PackageCheck, label: (L) => L("سلّم المزود العمل — راجع واقبل", "Work delivered — review and accept"), action: (L) => L("مراجعة التسليم", "Review delivery") },
  approve_plan: { icon: Wrench, label: (L) => L("خطة صيانة بانتظار موافقتك", "Maintenance plan awaiting approval"), action: (L) => L("مراجعة الخطة", "Review plan") },
  confirm_visit: { icon: ClipboardCheck, label: (L, i) => L(`زيارة الصيانة #${i.meta?.seq ?? ""} تمت — أكّدها`, `Maintenance visit #${i.meta?.seq ?? ""} done — confirm it`), action: (L) => L("تأكيد", "Confirm") },
  pay_invoice: { icon: Receipt, label: (L, i) => i.meta?.overdue ? L("فاتورة متأخرة", "Overdue invoice") : L("فاتورة بانتظار الدفع", "Invoice to pay"), action: (L) => L("عرض الفاتورة", "View invoice") },
  final_offer: { icon: Trophy, label: (L) => L("دعوة لتقديم عرض نهائي", "Invited to give a final offer"), action: (L) => L("تقديم العرض النهائي", "Give final offer") },
  reconfirm_quote: { icon: RefreshCcw, label: (L) => L("تغيّر الطلب — أعد تأكيد عرضك", "Request changed — reconfirm your offer"), action: (L) => L("مراجعة العرض", "Review offer") },
  start_work: { icon: Hammer, label: (L) => L("العقد ساري — ابدأ العمل", "Contract active — start work"), action: (L) => L("فتح المشروع", "Open project") },
  visit_due: { icon: CalendarClock, label: (L, i) => i.meta?.returned ? L(`أعاد العميل الزيارة #${i.meta?.seq ?? ""}`, `Client sent visit #${i.meta?.seq ?? ""} back`) : i.meta?.missed ? L(`زيارة الصيانة #${i.meta?.seq ?? ""} فائتة`, `Maintenance visit #${i.meta?.seq ?? ""} missed`) : L(`زيارة صيانة #${i.meta?.seq ?? ""} قريبة`, `Maintenance visit #${i.meta?.seq ?? ""} coming up`), action: (L) => L("تسجيل الزيارة", "Record visit") },
  callout: { icon: Siren, label: (L, i) => i.meta?.missed ? L("فات موعد الاستجابة لطلب طارئ", "Emergency call-out response missed") : L("طلب صيانة طارئ", "Emergency call-out"), action: (L) => L("الاستجابة", "Respond") },
  plan_declined: { icon: AlertTriangle, label: (L) => L("رفض العميل خطة الصيانة — عدّلها", "Client declined the maintenance plan — adjust it"), action: (L) => L("اقتراح من جديد", "Propose again") },
  invoice_period: { icon: BadgeCheck, label: (L, i) => L(`فترة الصيانة #${i.meta?.period ?? ""} جاهزة للفوترة`, `Maintenance period #${i.meta?.period ?? ""} ready to invoice`), action: (L) => L("إصدار الفاتورة", "Issue invoice") },
};

/** Things that need the signed-in user's action, for both sides; the current workspace's side comes first. */
export default function Pending() {
  const { L, locale } = useI18n();
  const [path] = useLocation();
  const q = trpc.pending.list.useQuery(undefined, { refetchInterval: 60_000 });
  const current: "buyer" | "provider" = path.startsWith("/app") ? "buyer" : "provider";
  const base = (side: Item["side"]) => (side === "buyer" ? "/app" : providerBase());
  const items = q.data?.items ?? [];
  const groups = ([current, current === "buyer" ? "provider" : "buyer"] as const).map((side) => ({ side, rows: items.filter((i) => i.side === side) })).filter((g) => g.rows.length);
  return <div className="space-y-6">
    <PageHeader title={L("بانتظارك", "Waiting for you")} subtitle={L("كل ما يحتاج إجراءً منك في مكان واحد، الأهم أولاً.", "Everything that needs your action in one place, most urgent first.")} />
    {q.isLoading ? <SkeletonRows rows={4} /> : q.error ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : !items.length
      ? <EmptyState icon={<CheckCircle2 className="size-7" aria-hidden />} title={L("لا شيء بانتظارك", "Nothing waiting for you")} hint={L("سنعرض هنا العقود والعروض والزيارات والفواتير التي تحتاج قرارك.", "Contracts, offers, visits and invoices that need your decision will show up here.")} />
      : groups.map((g) => <section key={g.side} className="space-y-2">
        {groups.length > 1 && <h2 className="text-sm font-semibold text-muted-foreground">{g.side === "buyer" ? L("كعميل", "As a client") : L("كمزود", "As a provider")} · <Num>{g.rows.length}</Num></h2>}
        <ul className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-card">
          {g.rows.map((i) => {
            const k = KIND[i.kind];
            const I = k.icon;
            const href = `${base(i.side)}/${i.path}`;
            const late = i.dueAt && new Date(i.dueAt).getTime() < Date.now();
            return <li key={i.key}>
              <Link href={href} className="flex items-start gap-3 p-4 transition-colors hover:bg-muted/50 focus-visible:bg-muted/50 sm:items-center">
                <span className={`mt-0.5 grid size-9 shrink-0 place-items-center rounded-full sm:mt-0 ${i.priority === "high" ? "bg-amber-100 text-amber-800 dark:bg-amber-400/15 dark:text-amber-200" : "bg-muted text-muted-foreground"}`}><I className="size-4.5" aria-hidden /></span>
                <span className="min-w-0 flex-1">
                  <span className="flex flex-wrap items-center gap-2">
                    <span className="font-medium">{k.label(L, i)}</span>
                    {i.priority === "high" && <Tag tone="amber">{L("عاجل", "Urgent")}</Tag>}
                  </span>
                  <span className="mt-0.5 block truncate text-sm text-muted-foreground">{i.title}{i.ref && i.ref !== i.title ? <> · <Num>{i.ref}</Num></> : null}</span>
                  <span className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
                    {i.dueAt && <span className={late ? "font-medium text-destructive" : undefined}>{late ? L("كان موعده", "Was due") : L("الموعد", "Due")} {i.kind === "final_offer" || i.kind === "callout" ? fmtDateTime(i.dueAt, locale) : fmtDate(i.dueAt, locale)} ({fmtRel(i.dueAt, locale)})</span>}
                    {i.meta?.amount != null && <Money value={String(i.meta.amount)} currency={String(i.meta.currency ?? "AED")} className="font-semibold text-foreground" />}
                  </span>
                </span>
                <span className="hidden shrink-0 items-center gap-1 text-sm font-medium text-primary sm:flex">{k.action(L)}<ArrowRight className="size-4 rtl:rotate-180" aria-hidden /></span>
              </Link>
            </li>;
          })}
        </ul>
      </section>)}
    {items.length > 0 && <div className="flex justify-end"><Button variant="ghost" size="sm" onClick={() => void q.refetch()} disabled={q.isFetching}>{L("تحديث", "Refresh")}</Button></div>}
  </div>;
}
