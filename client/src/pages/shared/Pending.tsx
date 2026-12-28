import { Link, useLocation } from "wouter";
import { FileDiff, Wallet, Star, Undo2, AlertTriangle, ListChecks, ArrowLeftRight, ShieldCheck, ArrowRight, BadgeCheck, CalendarClock, CheckCircle2, ClipboardCheck, FileSignature, Gavel, Hammer, PackageCheck, Receipt, RefreshCcw, Siren, Trophy, Wrench, type LucideIcon, SearchX, MessageCircleQuestion, Landmark, Scale, Users, FileWarning } from "lucide-react";
import { useI18n } from "@/i18n";
import { trpc } from "@/lib/trpc";
import { providerBase, workspaceOf } from "@/lib/me";
import { useAccounts, useCurrentAccount, useSwitchAccount } from "@/components/app/HeaderMenus";
import { fmtDate, fmtDateTime, fmtRel } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { EmptyState, ErrorState, Money, Num, PageHeader, SkeletonRows, Tag } from "@/components/app/ui";
import type { RouterOutputs } from "../buyer/_shared";

type Item = RouterOutputs["pending"]["list"]["items"][number];
type L = (ar: string, en: string) => string;

export const PENDING_KIND: Record<Item["kind"], { icon: LucideIcon; label: (L: L, i: Item) => string; action: (L: L, i?: Item) => string }> = {
  sign_contract: { icon: FileSignature, label: (L) => L("عقد بانتظار توقيعك", "Contract awaiting your signature"), action: (L) => L("مراجعة وتوقيع", "Review & sign") },
  decide_offers: { icon: Gavel, label: (L, i) => L(`انتهى استقبال العروض — بانتظار قرارك (${i.meta?.offers ?? ""})`, `Offers closed — awaiting your decision (${i.meta?.offers ?? ""})`), action: (L) => L("مقارنة وترسية", "Compare & award") },
  award_remaining: { icon: Gavel, label: (L, i) => L(`بنود لم تُرسَ بعد (${i.meta?.items ?? ""}) — رسِّها أو أنهِها دون ترسية`, `Items not awarded yet (${i.meta?.items ?? ""}) — award or end them`), action: (L) => L("قرار البنود الباقية", "Decide the remaining items") },
  accept_delivery: { icon: PackageCheck, label: (L) => L("سلّم المزود العمل — راجع واقبل", "Work delivered — review and accept"), action: (L) => L("مراجعة التسليم", "Review delivery") },
  accept_milestone: { icon: ListChecks, label: (L, i) => L(`أنجز المزود مرحلة من العمل — راجعها واقبلها (${i.meta?.count ?? ""})`, `The provider finished a milestone — review and accept it (${i.meta?.count ?? ""})`), action: (L) => L("مراجعة المرحلة", "Review milestone") },
  redo_milestone: { icon: Undo2, label: (L, i) => L(`أعاد العميل مرحلة لاستكمال العمل (${i.meta?.count ?? ""})`, `The client sent a milestone back for more work (${i.meta?.count ?? ""})`), action: (L) => L("عرض السبب", "See the reason") },
  submit_delivery: { icon: PackageCheck, label: (L) => L("قُبلت كل المراحل — قدّم مستند التسليم", "All milestones accepted — submit the delivery document"), action: (L) => L("تقديم التسليم", "Submit delivery") },
  approve_plan: { icon: Wrench, label: (L) => L("خطة صيانة بانتظار موافقتك", "Maintenance plan awaiting approval"), action: (L) => L("مراجعة الخطة", "Review plan") },
  confirm_visit: { icon: ClipboardCheck, label: (L, i) => L(`زيارة الصيانة #${i.meta?.seq ?? ""} تمت — أكّدها`, `Maintenance visit #${i.meta?.seq ?? ""} done — confirm it`), action: (L) => L("تأكيد", "Confirm") },
  // a payment claim (LAB-PAY) is not a tax invoice (LAB-INV): each is named for what it is
  pay_invoice: { icon: Receipt, label: (L, i) => i.meta?.docType === "payment_claim" ? (i.meta?.overdue ? L("مطالبة دفع متأخرة", "Overdue payment claim") : L("مطالبة دفع بانتظار السداد", "Payment claim to pay")) : i.meta?.overdue ? L("فاتورة متأخرة", "Overdue invoice") : L("فاتورة بانتظار الدفع", "Invoice to pay"), action: (L, i) => i?.meta?.docType === "payment_claim" ? L("عرض المطالبة", "View claim") : L("عرض الفاتورة", "View invoice") },
  final_offer: { icon: Trophy, label: (L) => L("دعوة لتقديم عرض نهائي", "Invited to give a final offer"), action: (L) => L("تقديم العرض النهائي", "Give final offer") },
  warranty_claim: { icon: ShieldCheck, label: (L, i) => i.meta?.status === "accepted" ? L("طلب ضمان قبلته ينتظر المعالجة", "A warranty claim you accepted awaits the fix") : L("العميل أبلغ عن مشكلة ضمن الضمان", "The client reported a problem under warranty"), action: (L) => L("فتح طلب الضمان", "Open warranty claim") },
  confirm_warranty_fix: { icon: ShieldCheck, label: (L) => L("المزوّد عالج مشكلة الضمان — أكّد من فضلك", "The provider fixed a warranty problem — please confirm"), action: (L) => L("تأكيد المعالجة", "Confirm the fix") },
  extend_quote: { icon: CalendarClock, label: (L) => L("المشتري يطلب تمديد صلاحية عرضك", "The buyer asks you to extend your offer"), action: (L) => L("تمديد العرض", "Extend offer") },
  reconfirm_quote: { icon: RefreshCcw, label: (L) => L("تغيّر الطلب — أعد تأكيد عرضك", "Request changed — reconfirm your offer"), action: (L) => L("مراجعة العرض", "Review offer") },
  start_work: { icon: Hammer, label: (L) => L("العقد ساري — ابدأ العمل", "Contract active — start work"), action: (L) => L("فتح المشروع", "Open project") },
  visit_due: { icon: CalendarClock, label: (L, i) => i.meta?.returned ? L(`أعاد العميل الزيارة #${i.meta?.seq ?? ""}`, `Client sent visit #${i.meta?.seq ?? ""} back`) : i.meta?.missed ? L(`زيارة الصيانة #${i.meta?.seq ?? ""} فائتة`, `Maintenance visit #${i.meta?.seq ?? ""} missed`) : L(`زيارة صيانة #${i.meta?.seq ?? ""} قريبة`, `Maintenance visit #${i.meta?.seq ?? ""} coming up`), action: (L) => L("تسجيل الزيارة", "Record visit") },
  callout: { icon: Siren, label: (L, i) => i.meta?.missed ? L("فات موعد الاستجابة لطلب طارئ", "Emergency call-out response missed") : L("طلب صيانة طارئ", "Emergency call-out"), action: (L) => L("الاستجابة", "Respond") },
  plan_declined: { icon: AlertTriangle, label: (L) => L("رفض العميل خطة الصيانة — عدّلها", "Client declined the maintenance plan — adjust it"), action: (L) => L("اقتراح من جديد", "Propose again") },
  no_offers: { icon: SearchX, label: (L) => L("طلبك لم يصله عرض بعد — وسّعه", "No offers yet — widen your request"), action: (L) => L("تحسين الطلب", "Improve request") },
  propose_plan: { icon: Wrench, label: (L) => L("خدمة دورية — اقترح خطة الصيانة (الزيارات والمدة والفوترة)", "Recurring service — propose the maintenance plan (visits, term, billing)"), action: (L) => L("اقتراح الخطة", "Propose plan") },
  answer_questions: { icon: MessageCircleQuestion, label: (L, i) => L(`أسئلة المزوّدين بانتظار جوابك (${i.meta?.count ?? ""})`, `Provider questions awaiting your answer (${i.meta?.count ?? ""})`), action: (L) => L("الإجابة", "Answer") },
  tender_applications: { icon: Users, label: (L, i) => L(`طلبات تأهيل بانتظار قرارك في المناقصة (${i.meta?.count ?? ""})`, `Tender applications awaiting your decision (${i.meta?.count ?? ""})`), action: (L) => L("مراجعة الطلبات", "Review applications") },
  tender_bonds: { icon: Landmark, label: (L, i) => L(`ضمانات عطاء بانتظار المراجعة (${i.meta?.count ?? ""})`, `Bid bonds awaiting review (${i.meta?.count ?? ""})`), action: (L) => L("مراجعة الضمانات", "Review bonds") },
  tender_coi: { icon: ShieldCheck, label: (L) => L("لجنة المناقصة: قدّم إقرار تضارب المصالح", "Tender committee: submit your conflict-of-interest declaration"), action: (L) => L("تقديم الإقرار", "Declare") },
  tender_score: { icon: Scale, label: (L, i) => L(`عروض بانتظار تقييمك الفني (${i.meta?.count ?? ""})`, `Offers awaiting your technical score (${i.meta?.count ?? ""})`), action: (L) => L("التقييم", "Score") },
  tender_addendum: { icon: FileWarning, label: (L, i) => L(`ملحق مناقصة يحتاج إقرارك بالاطلاع (${i.meta?.count ?? ""})`, `Tender addendum needs your acknowledgement (${i.meta?.count ?? ""})`), action: (L) => L("الاطلاع والإقرار", "Acknowledge") },
  tender_bond_due: { icon: Landmark, label: (L) => L("المناقصة تتطلب ضمان عطاء قبل إرسال العرض", "The tender needs a bid bond before you submit"), action: (L) => L("تسجيل الضمان", "Record bond") },
  approve_request: { icon: ShieldCheck, label: (L) => L("طلب بانتظار موافقتك", "Request awaiting your approval"), action: (L) => L("مراجعة والموافقة", "Review & approve") },
  invoice_period: { icon: BadgeCheck, label: (L, i) => L(`فترة الصيانة #${i.meta?.period ?? ""} جاهزة للفوترة`, `Maintenance period #${i.meta?.period ?? ""} ready to invoice`), action: (L) => L("إصدار الفاتورة", "Issue invoice") },
  approve_change: { icon: FileDiff, label: (L) => L("أمر تغيير بانتظار موافقتك", "A change order awaits your approval"), action: (L) => L("مراجعة التغيير", "Review change") },
  confirm_payment: { icon: Wallet, label: (L) => L("دفعة أبلغ عنها الطرف الآخر — أكّد استلامها", "A payment was reported — confirm it"), action: (L) => L("تأكيد الدفعة", "Confirm payment") },
  leave_review: { icon: Star, label: (L) => L("اكتمل العمل — شاركنا تقييمك", "Work completed — leave your review"), action: (L) => L("التقييم", "Review") },
  decide_return: { icon: Undo2, label: (L) => L("طلب إرجاع بانتظار قرارك", "A return request awaits your decision"), action: (L) => L("مراجعة الإرجاع", "Review return") },
  claim_stage: { icon: BadgeCheck, label: (L, i) => L(`الدفعة ${i.meta?.seq ?? ""} «${i.meta?.label ?? ""}» مستحقة: أصدر مطالبتها`, `Payment stage ${i.meta?.seq ?? ""} "${i.meta?.label ?? ""}" is due: claim it`), action: (L) => L("إصدار المطالبة", "Issue claim") },
};

/** What needs the signed-in user's action in the account in use; other accounts are listed with their counts, one tap away. */
export default function Pending() {
  const { L, locale } = useI18n();
  const [path] = useLocation();
  const ws = workspaceOf(path);
  const cur = useCurrentAccount(ws);
  const accounts = useAccounts();
  const { go, pending: switching } = useSwitchAccount();
  const q = trpc.pending.list.useQuery(undefined, { refetchInterval: 60_000 });
  const base = (side: Item["side"]) => (side === "buyer" ? (ws === "company" ? "/company" : "/app") : providerBase());
  const all = q.data?.items ?? [];
  const items = cur ? all.filter((i) => i.account === cur.key) : [];
  const groups = items.length ? [{ side: "mine", rows: items }] : [];
  const byAccount = q.data?.byAccount ?? {};
  const others = accounts.filter((a) => a.key !== cur?.key && (byAccount[a.key] ?? 0) > 0);
  const pendingPage = (w: string) => (w === "buyer" ? "/app/pending" : `/${w}/pending`);
  return <div className="space-y-6">
    <PageHeader title={L("بانتظارك", "Waiting for you")} subtitle={L("كل ما يحتاج إجراءً منك في مكان واحد، الأهم أولاً.", "Everything that needs your action in one place, most urgent first.")} />
    {q.isLoading ? <SkeletonRows rows={4} /> : q.error ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : !items.length
      ? <EmptyState icon={<CheckCircle2 className="size-7" aria-hidden />} title={others.length ? L("لا شيء بانتظارك في هذا الحساب", "Nothing waiting in this account") : L("لا شيء بانتظارك", "Nothing waiting for you")} hint={L("سنعرض هنا العقود والعروض والزيارات والفواتير والموافقات التي تحتاج قرارك.", "Contracts, offers, visits, invoices and approvals that need your decision will show up here.")} />
      : groups.map((g) => <section key={g.side} className="space-y-2">
        {cur && <h2 className="text-sm font-semibold text-muted-foreground">{cur.title} · <Num>{g.rows.length}</Num></h2>}
        <ul className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-card">
          {g.rows.map((i) => {
            const k = PENDING_KIND[i.kind];
            const I = k.icon;
            const href = i.href ?? `${base(i.side)}/${i.path}`;
            const late = i.dueAt && new Date(i.dueAt).getTime() < Date.now();
            return <li key={i.key}>
              <Link href={href} className="flex items-start gap-3 p-4 transition-colors hover:bg-muted/50 focus-visible:bg-muted/50 sm:items-center">
                <span className={`mt-0.5 grid size-9 shrink-0 place-items-center rounded-full sm:mt-0 ${i.priority === "high" ? "bg-amber-100 text-amber-800 dark:bg-amber-400/15 dark:text-amber-200" : "bg-muted text-muted-foreground"}`}><I className="size-4.5" aria-hidden /></span>
                <span className="min-w-0 flex-1">
                  <span className="flex flex-wrap items-center gap-2">
                    <span className="font-medium">{k.label(L, i)}</span>
                    {i.priority === "high" && <Tag tone="urgent">{L("عاجل", "Urgent")}</Tag>}
                  </span>
                  <span className="mt-0.5 block truncate text-sm text-muted-foreground">{i.title}{i.ref && i.ref !== i.title ? <> · <Num>{i.ref}</Num></> : null}</span>
                  <span className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
                    {i.dueAt && <span className={late ? "font-medium text-destructive" : undefined}>{late ? L("كان موعده", "Was due") : L("الموعد", "Due")} {i.kind === "final_offer" || i.kind === "callout" ? fmtDateTime(i.dueAt, locale) : fmtDate(i.dueAt, locale)} ({fmtRel(i.dueAt, locale)})</span>}
                    {i.meta?.amount != null && <Money value={String(i.meta.amount)} currency={String(i.meta.currency ?? "AED")} className="font-semibold text-foreground" />}
                  </span>
                </span>
                <span className="hidden shrink-0 items-center gap-1 text-sm font-medium text-primary sm:flex">{k.action(L, i)}<ArrowRight className="size-4 rtl:rotate-180" aria-hidden /></span>
              </Link>
            </li>;
          })}
        </ul>
      </section>)}
    {others.length > 0 && <section className="space-y-2" data-testid="pending-other-accounts">
      <h2 className="text-sm font-semibold text-muted-foreground">{L("بانتظارك في حساباتك الأخرى", "Waiting in your other accounts")}</h2>
      <ul className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-card">
        {others.map((a) => <li key={a.key}>
          <button type="button" disabled={switching} onClick={() => void go(a, ws, pendingPage(a.ws))} className="flex w-full items-center gap-3 p-4 text-start transition-colors hover:bg-muted/50 disabled:opacity-60" data-testid={`pending-account-${a.key}`}>
            <span className="grid size-9 shrink-0 place-items-center rounded-full bg-muted text-muted-foreground"><ArrowLeftRight className="size-4" aria-hidden /></span>
            <span className="min-w-0 flex-1"><span className="block truncate font-medium">{a.title}</span><span className="block truncate text-xs text-muted-foreground">{a.kind}</span></span>
            <span className="num rounded-full bg-amber-400 px-2 text-xs font-bold leading-6 text-slate-950">{byAccount[a.key]}</span>
            <span className="hidden text-sm font-medium text-primary sm:inline">{L("انتقل", "Switch")}</span>
          </button>
        </li>)}
      </ul>
    </section>}
    {items.length > 0 && <div className="flex justify-end"><Button variant="ghost" size="sm" onClick={() => void q.refetch()} disabled={q.isFetching}>{L("تحديث", "Refresh")}</Button></div>}
  </div>;
}
