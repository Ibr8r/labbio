import { Link, useLocation } from "wouter";
import { FileDiff, Wallet, Star, Undo2, AlertTriangle, ListChecks, ArrowLeftRight, ShieldCheck, ArrowRight, BadgeCheck, CalendarClock, CheckCircle2, ClipboardCheck, FileSignature, Gavel, Hammer, PackageCheck, Receipt, RefreshCcw, Siren, Trophy, Wrench, type LucideIcon, SearchX, MessageCircleQuestion, Landmark, Scale, Users, FileWarning } from "lucide-react";
import { useI18n } from "@/i18n";
import { PENDING_TEXT } from "@shared/pendingText";
import { trpc } from "@/lib/trpc";
import { providerBase, workspaceOf } from "@/lib/me";
import { useAccounts, useCurrentAccount, useSwitchAccount } from "@/components/app/HeaderMenus";
import { fmtDate, fmtDateTime, fmtRel } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { EmptyState, ErrorState, Money, Num, PageHeader, SkeletonRows, Tag } from "@/components/app/ui";
import type { RouterOutputs } from "../buyer/_shared";

type Item = RouterOutputs["pending"]["list"]["items"][number];
type L = (ar: string, en: string) => string;

const PENDING_ICON: Record<Item["kind"], LucideIcon> = {
  sign_contract: FileSignature,
  decide_offers: Gavel,
  award_remaining: Gavel,
  accept_delivery: PackageCheck,
  accept_milestone: ListChecks,
  redo_milestone: Undo2,
  submit_delivery: PackageCheck,
  approve_plan: Wrench,
  confirm_visit: ClipboardCheck,
  pay_invoice: Receipt,
  final_offer: Trophy,
  warranty_claim: ShieldCheck,
  confirm_warranty_fix: ShieldCheck,
  extend_quote: CalendarClock,
  reconfirm_quote: RefreshCcw,
  start_work: Hammer,
  visit_due: CalendarClock,
  callout: Siren,
  plan_declined: AlertTriangle,
  no_offers: SearchX,
  propose_plan: Wrench,
  answer_questions: MessageCircleQuestion,
  tender_applications: Users,
  tender_bonds: Landmark,
  tender_coi: ShieldCheck,
  tender_score: Scale,
  tender_addendum: FileWarning,
  tender_bond_due: Landmark,
  approve_request: ShieldCheck,
  invoice_period: BadgeCheck,
  approve_change: FileDiff,
  confirm_payment: Wallet,
  leave_review: Star,
  decide_return: Undo2,
  claim_stage: BadgeCheck,
};
/** The words live in shared/pendingText.ts, used by the phone app too. */
type Kind = { icon: LucideIcon; label: (L: L, i: Item) => string; action: (L: L, i?: Item) => string };
const words: Record<Item["kind"], Omit<Kind, "icon">> = PENDING_TEXT; // a kind without words does not compile
export const PENDING_KIND = Object.fromEntries((Object.keys(PENDING_ICON) as Item["kind"][]).map((k) => [k, { icon: PENDING_ICON[k], ...words[k] }])) as Record<Item["kind"], Kind>;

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
