import { useState, type FormEvent, type ReactNode } from "react";
import { Link, useLocation } from "wouter";
import { ArrowLeftRight, ArrowRight, Check, CheckCircle2, Sparkles } from "lucide-react";
import { useI18n } from "@/i18n";
import { trpc } from "@/lib/trpc";
import { providerBase, type Workspace } from "@/lib/me";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { useAccounts, useCurrentAccount, useSwitchAccount } from "./HeaderMenus";
import { Num, SkeletonRows, Tag } from "./ui";
import { PENDING_KIND } from "@/pages/shared/Pending";

/**
 * The parts every account's dashboard is built from, in this order:
 * greeting → what waits for you (top 3) → at most four figures → the account's own work.
 * A new account with nothing yet sees three clear steps in place of empty figures.
 */

export function DashHeader({ title, subtitle, actions, chip }: { title: ReactNode; subtitle?: ReactNode; actions?: ReactNode; chip?: ReactNode }) {
  return (
    <header className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between" data-testid="dash-header">
      <div className="min-w-0">
        <h1 className="flex flex-wrap items-center gap-2 text-2xl font-bold leading-tight">{title}{chip}</h1>
        {subtitle && <p className="mt-1 text-sm text-muted-foreground">{subtitle}</p>}
      </div>
      {actions && <div className="flex shrink-0 flex-wrap gap-2">{actions}</div>}
    </header>
  );
}

/** Greeting by the time of day, with the person's first name. */
export function useHello(name?: string | null) {
  const { L } = useI18n();
  const h = new Date().getHours();
  const first = (name ?? "").trim().split(/\s+/)[0];
  const word = h < 12 ? L("صباح الخير", "Good morning") : L("مساء الخير", "Good evening");
  return first ? `${word}${L("، ", ", ")}${first}` : word;
}

const pendingPage = (w: Workspace) => (w === "buyer" ? "/app/pending" : `/${w}/pending`);

/**
 * «بانتظارك» on the dashboard: the three most urgent items of this account, a link to the rest, and one line
 * with what waits in the person's other accounts, each one tap away.
 */
export function PendingPreview({ ws, title, only }: { ws: Workspace; title?: string; only?: (kind: string) => boolean }) {
  const { L } = useI18n();
  const cur = useCurrentAccount(ws);
  const q = trpc.pending.list.useQuery(undefined, { refetchInterval: 60_000 });
  const base = (side: "buyer" | "provider") => (side === "buyer" ? (ws === "company" ? "/company" : "/app") : providerBase());
  const inAccount = (q.data?.items ?? []).filter((i) => i.account === cur?.key);
  const mine = inAccount.filter((i) => !only || only(i.kind));
  const rest = inAccount.length - mine.length;
  // the same kind of step many times («3 contracts to sign») is one line with its count; it opens the full list
  const groups: Array<{ first: (typeof mine)[number]; count: number }> = [];
  for (const i of mine) {
    const g = groups.find((x) => x.first.kind === i.kind);
    if (g) g.count += 1;
    else groups.push({ first: i, count: 1 });
  }
  const top = groups.slice(0, 3);
  return (
    <section className="surface overflow-hidden" data-testid="dash-pending" aria-labelledby="dash-pending-h">
      <div className="flex items-center justify-between gap-3 border-b border-border px-4 py-3">
        <h2 id="dash-pending-h" className="flex items-center gap-2 font-semibold">
          {title ?? L("بانتظارك", "Waiting for you")}
          {mine.length > 0 && <span className="num rounded-full bg-[var(--st-warn-bg)] px-2 text-xs font-bold leading-6 text-[var(--st-warn-fg)]">{mine.length}</span>}
        </h2>
        {groups.length > 3 && <Link href={pendingPage(ws)} className="text-sm font-medium text-primary hover:underline">{L("عرض الكل", "View all")} (<Num>{mine.length}</Num>)</Link>}
      </div>
      {q.isLoading ? <div className="p-4"><SkeletonRows rows={2} /></div> : !top.length ? (
        <p className="flex items-center gap-2 px-4 py-4 text-sm text-muted-foreground" data-testid="dash-pending-empty">
          <CheckCircle2 className="size-5 text-[var(--st-done-dot)]" aria-hidden />{L("لا شيء بانتظارك هنا الآن.", "Nothing waiting for you here right now.")}
        </p>
      ) : (
        <ul className="divide-y divide-border">
          {top.map(({ first: i, count }) => {
            const k = PENDING_KIND[i.kind];
            const I = k.icon;
            return (
              <li key={i.key}>
                <Link href={count > 1 ? pendingPage(ws) : i.href ?? `${base(i.side)}/${i.path}`} data-testid={count > 1 ? "dash-pending-group" : undefined} className="flex items-center gap-3 px-4 py-3 transition-colors hover:bg-muted/50 focus-visible:bg-muted/50">
                  <span className={cn("grid size-8 shrink-0 place-items-center rounded-full", i.priority === "high" ? "bg-[var(--st-warn-bg)] text-[var(--st-warn-fg)]" : "bg-muted text-muted-foreground")}><I className="size-4" aria-hidden /></span>
                  <span className="min-w-0 flex-1">
                    <span className="flex flex-wrap items-center gap-2 text-sm font-medium">{k.label(L, i)}{count > 1 && <span className="num rounded-full bg-muted px-2 text-xs leading-5">×<Num>{count}</Num></span>}{i.priority === "high" && <Tag tone="urgent">{L("عاجل", "Urgent")}</Tag>}</span>
                    <span className="block truncate text-xs text-muted-foreground">{count > 1 ? L(`${i.title} و${count - 1} غيره`, `${i.title} and ${count - 1} more`) : <>{i.title}{i.ref && i.ref !== i.title ? <> · <Num>{i.ref}</Num></> : null}</>}</span>
                  </span>
                  <span className="hidden shrink-0 items-center gap-1 text-sm font-medium text-primary sm:flex">{k.action(L, i)}<ArrowRight className="size-4 rtl:rotate-180" aria-hidden /></span>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
      {rest > 0 && <Link href={pendingPage(ws)} className="flex items-center justify-between gap-2 border-t border-border px-4 py-2.5 text-sm font-medium text-primary hover:bg-muted/50" data-testid="dash-pending-rest"><span>{L("وأمور أخرى بانتظارك", "And more waiting for you")} (<Num>{rest}</Num>)</span><ArrowRight className="size-4 rtl:rotate-180" aria-hidden /></Link>}
      <OtherAccountsLine ws={ws} byAccount={q.data?.byAccount ?? {}} />
    </section>
  );
}

/** One line under «بانتظارك»: what waits in the other accounts, with a switch button for each. */
function OtherAccountsLine({ ws, byAccount }: { ws: Workspace; byAccount: Record<string, number> }) {
  const { L } = useI18n();
  const cur = useCurrentAccount(ws);
  const accounts = useAccounts();
  const { go, pending } = useSwitchAccount();
  const others = accounts.filter((a) => a.key !== cur?.key && (byAccount[a.key] ?? 0) > 0);
  if (!others.length) return null;
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-border bg-muted/30 px-4 py-2.5 text-sm" data-testid="dash-other-accounts">
      <span className="text-muted-foreground">{L("وبانتظارك أيضاً في:", "Also waiting in:")}</span>
      {others.map((a) => (
        <button key={a.key} type="button" disabled={pending} onClick={() => void go(a, ws, pendingPage(a.ws))}
          className="inline-flex min-h-8 items-center gap-1.5 rounded-full border border-border bg-card px-3 font-medium transition-colors hover:border-primary/50 hover:text-primary disabled:opacity-60">
          <ArrowLeftRight className="size-3.5" aria-hidden />
          <span className="max-w-[14rem] truncate">{a.title}</span>
          <span className="num rounded-full bg-[var(--st-warn-bg)] px-1.5 text-xs font-bold leading-5 text-[var(--st-warn-fg)]">{byAccount[a.key]}</span>
        </button>
      ))}
    </div>
  );
}

/** Up to four figures, two per row on phones. */
export function Kpis({ children }: { children: ReactNode }) {
  return <div className="grid grid-cols-2 gap-3 xl:grid-cols-4" data-testid="dash-kpis">{children}</div>;
}

export type StartStep = { title: string; hint: string; href: string; cta: string; done?: boolean };

/** A new account: three numbered steps instead of a page of zeros. Disappears once there is activity. */
export function StartSteps({ title, subtitle, steps }: { title: string; subtitle?: string; steps: StartStep[] }) {
  const { L } = useI18n();
  const next = steps.findIndex((s) => !s.done);
  return (
    <section className="surface p-5" data-testid="dash-start" aria-labelledby="dash-start-h">
      <h2 id="dash-start-h" className="text-lg font-semibold">{title}</h2>
      {subtitle && <p className="mt-1 text-sm text-muted-foreground">{subtitle}</p>}
      <ol className="mt-4 grid gap-3 md:grid-cols-3">
        {steps.map((s, i) => {
          const isNext = i === next;
          return (
            <li key={s.title} className={cn("flex flex-col rounded-xl border p-4", isNext ? "border-primary/60 bg-accent/40" : "border-border")}>
              <span className={cn("grid size-8 place-items-center rounded-full text-sm font-bold", s.done ? "bg-[var(--st-done-bg)] text-[var(--st-done-fg)]" : isNext ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground")} aria-hidden>
                {s.done ? <Check className="size-4" /> : <Num>{i + 1}</Num>}
              </span>
              <h3 className="mt-3 font-semibold">{s.title}{s.done && <span className="sr-only"> — {L("تم", "done")}</span>}</h3>
              <p className="mt-1 flex-1 text-sm leading-6 text-muted-foreground">{s.hint}</p>
              {!s.done && <Button asChild size="sm" variant={isNext ? "default" : "outline"} className="mt-3 self-start"><Link href={s.href}>{s.cta}</Link></Button>}
            </li>
          );
        })}
      </ol>
    </section>
  );
}

/** "What do you need?" — typing here opens the smart request with the text already written. */
export function SmartBox({ hrefFor, title, placeholder }: { hrefFor: (text: string) => string; title?: string; placeholder?: string }) {
  const { L } = useI18n();
  const [, nav] = useLocation();
  const [text, setText] = useState("");
  const submit = (e: FormEvent) => { e.preventDefault(); nav(hrefFor(text)); };
  return (
    <form onSubmit={submit} className="surface p-4" data-testid="dash-smartbox">
      <label htmlFor="dash-smart" className="flex items-center gap-2 font-semibold"><Sparkles className="size-4 text-teal" aria-hidden />{title ?? L("ماذا تحتاج؟", "What do you need?")}</label>
      <div className="mt-3 flex flex-col gap-2 sm:flex-row">
        <input id="dash-smart" value={text} onChange={(e) => setText(e.target.value)} maxLength={2000}
          placeholder={placeholder ?? L("مثال: صيانة مكيفين في شقة بدبي هذا الأسبوع", "e.g. service two AC units in a Dubai flat this week")}
          className="h-11 min-w-0 flex-1 rounded-lg border border-input bg-background px-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring" />
        <Button type="submit" className="h-11">{L("ابدأ الطلب", "Start request")}<ArrowRight className="size-4 rtl:rotate-180" aria-hidden /></Button>
      </div>
      <p className="mt-2 text-xs text-muted-foreground">{L("نفهم طلبك ونسألك فقط عمّا ينقص.", "We understand it and only ask what is missing.")}</p>
    </form>
  );
}

/** A short list card (latest requests, orders…) with a link to the full page. */
export function ListCard({ title, href, linkLabel, children, testId }: { title: ReactNode; href?: string; linkLabel?: string; children: ReactNode; testId?: string }) {
  const { L } = useI18n();
  return (
    <section className="surface overflow-hidden" data-testid={testId}>
      <div className="flex items-center justify-between gap-3 border-b border-border px-4 py-3">
        <h2 className="font-semibold">{title}</h2>
        {href && <Link href={href} className="inline-flex items-center gap-1 text-sm font-medium text-primary hover:underline">{linkLabel ?? L("عرض الكل", "View all")}<ArrowRight className="size-4 rtl:rotate-180" aria-hidden /></Link>}
      </div>
      {children}
    </section>
  );
}

/** The platform's legal points in one short line; the full text opens on request (it used to fill every dashboard). */
export function LegalLine() {
  const { L, t } = useI18n();
  const [open, setOpen] = useState(false);
  return (
    <p className="text-xs leading-relaxed text-muted-foreground" data-testid="legal-line">
      {t("flags.free")}{" "}
      {open ? <>{t("m.noFunds")} {t("m.noTaxInvoice")} </> : null}
      <button type="button" className="font-medium text-primary hover:underline" onClick={() => setOpen((v) => !v)} aria-expanded={open}>{open ? L("أقل", "Less") : L("اعرف أكثر", "Learn more")}</button>
    </p>
  );
}
