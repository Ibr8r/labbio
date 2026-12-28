import { Fragment } from "react";
import { Link } from "wouter";
import { ArrowRight, Layers } from "lucide-react";
import { useI18n } from "@/i18n";
import { trpc } from "@/lib/trpc";
import { fmtRel } from "@/lib/format";
import { EmptyState, ErrorState, Num, SkeletonRows, Tag } from "@/components/app/ui";
import type { RouterOutputs } from "../buyer/_shared";
import { CONDITION, METHOD, NextAction, PHASE, Party, VARIANT, openHref, pick, stageText, useBases } from "./txLabels";
import { QueryErrorRetry } from "./common";

type Out = RouterOutputs["transaction"]["board"];
type Card = Out["columns"][number]["cards"][number];
type Filters = Omit<Exclude<Parameters<typeof trpc.transaction.board.useQuery>[0], symbol>, "perColumn">;

/**
 * «معاملاتي» as a board (Phase 4, §18.5): a column per phase of the cycle (and «on hold», «ended» when they hold
 * anything); a card is one part — an award with its contract and project — under the heading of its transaction, or the
 * transaction itself before any award. Read only: nothing here moves a state. A card's button is the same «next» action
 * as the table's, and it opens the page where the action is taken under its own rules.
 */
export function useTransactionsBoard(filters: Filters, enabled: boolean) {
  return trpc.transaction.board.useQuery({ ...filters, perColumn: 12 }, { enabled, retry: 1, placeholderData: (prev) => prev });
}

export function TransactionsBoard({ q, enabled, onColumn }: { q: ReturnType<typeof useTransactionsBoard>; enabled: boolean; onColumn: (col: string) => void }) {
  const { L, locale } = useI18n();
  const { base, sideBase, isBuyerSide } = useBases();
  const d: Out | undefined = q.data;
  if (!enabled || q.isLoading) return <SkeletonRows rows={5} />;
  if (q.error && !d) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const columns = (d?.columns ?? []).filter((c) => c.count > 0 || !["held", "ended"].includes(c.key));
  if (!columns.some((c) => c.count > 0)) return <EmptyState title={L("لا توجد معاملات هنا", "No transactions here")} hint={L("جرّب تبويباً آخر أو امسح التصفية.", "Try another tab or clear the filters.")} />;

  const href = (c: Card) => (c.projectId ? `${base}/projects/${c.projectId}` : openHref({ viewer: c.viewer, requestId: c.requestId, groupCode: c.groupCode, parts: [] }, base));
  const card = (c: Card) => {
    const flags = (Object.entries(c.flags) as Array<[keyof Card["flags"], boolean]>).filter(([, on]) => on);
    return <li key={c.key} className="rounded-md border border-border bg-background p-2.5 text-[13px] shadow-sm" data-testid="tx-board-card" data-kind={c.kind}>
      <div className="flex items-start justify-between gap-2">
        <Link href={href(c)} className="min-w-0 font-medium text-foreground hover:text-teal">
          {c.kind === "part" ? <span className="num text-teal" dir="ltr">{c.projectNo}</span>
            : c.kind === "remaining" ? <span className="inline-flex items-center gap-1"><Layers className="size-3.5 text-teal" aria-hidden />{L("بنود ما زالت في المنافسة", "Lines still in competition")}</span>
            : <span className="line-clamp-2">{c.title}</span>}
        </Link>
        <span className="shrink-0 text-[11px] text-muted-foreground">{fmtRel(c.lastActivity, locale)}</span>
      </div>
      <p className="mt-1 text-xs font-medium">{stageText(L, c.stage, c.labels)}{c.kind === "remaining" && c.items > 0 && <> · <Num>{c.items}</Num> {L("بند", "lines")}</>}</p>
      {c.counterparty && <p className="mt-0.5 truncate text-xs text-muted-foreground"><Party name={c.counterparty} /></p>}
      {c.contractNo && <p className="num mt-0.5 text-[11px] text-muted-foreground" dir="ltr">{c.contractNo}</p>}
      {flags.length > 0 && <div className="mt-1.5 flex flex-wrap gap-1">{flags.map(([k]) => <Tag key={k} tone={k === "dispute" ? "red" : k === "credit" ? "blue" : "amber"}>{pick(L, CONDITION, k)}</Tag>)}</div>}
      {c.next && <div className="mt-2"><NextAction next={c.next} sideBase={sideBase} compact /></div>}
    </li>;
  };

  return <>
    {q.error && <QueryErrorRetry error={q.error as unknown as Error} retry={() => void q.refetch()} />}
    <p className="text-xs text-muted-foreground">{L("عرض للمتابعة فقط: نقل البطاقات لا يغيّر شيئاً. ينفَّذ الإجراء من زره في البطاقة، في صفحته وبصلاحياته.", "For following only: cards cannot be moved to change anything. An action runs from its button on the card, on its own page and under its own permissions.")}</p>
    <div className="scroll-x -mx-1 snap-x snap-mandatory px-1 pb-2" data-testid="tx-board">
      <div className="flex w-max gap-3">
        {columns.map((col) => {
          // the cards of one transaction stay together under its heading (the mother is never a card of its own)
          const groups: Array<{ requestId: string; head: Card; cards: Card[] }> = [];
          for (const c of col.cards) { const g = groups.at(-1); if (g && g.requestId === c.requestId) g.cards.push(c); else groups.push({ requestId: c.requestId, head: c, cards: [c] }); }
          return <section key={col.key} className="surface flex w-[17.5rem] shrink-0 snap-start flex-col p-2.5" aria-label={pick(L, PHASE, col.key)} data-testid={`tx-col-${col.key}`}>
            <header className="mb-2 flex items-center justify-between gap-2 px-0.5">
              <h3 className="text-sm font-semibold">{pick(L, PHASE, col.key)}</h3>
              <span className="num rounded-full bg-muted px-2 text-xs font-medium text-muted-foreground" data-testid="tx-col-count">{col.count}</span>
            </header>
            {!groups.length ? <p className="px-1 py-6 text-center text-xs text-muted-foreground">{L("لا شيء هنا", "Nothing here")}</p>
              : <div className="space-y-2.5">{groups.map((g) => <Fragment key={`${g.requestId}-${g.cards[0].key}`}>
                <div className="space-y-1.5" data-testid="tx-board-group">
                  {g.head.kind !== "transaction" && <Link href={openHref({ viewer: g.head.viewer, requestId: g.head.requestId, groupCode: g.head.groupCode, parts: [] }, base)} className="block px-0.5 text-xs text-muted-foreground hover:text-foreground" data-testid="tx-board-mother">
                    <span className="num font-medium" dir="ltr">{g.head.requestNo}</span> · <span className="line-clamp-1 inline">{g.head.title}</span>
                    {g.head.partCount > 1 && <span> · {L(`${g.head.partCount} أجزاء`, `${g.head.partCount} parts`)}</span>}
                  </Link>}
                  {g.head.kind === "transaction" && <p className="px-0.5 text-[11px] text-muted-foreground"><span className="num" dir="ltr">{g.head.requestNo}</span> · {pick(L, VARIANT, g.head.variant)} · {pick(L, METHOD, g.head.method)}</p>}
                  <ul className="space-y-1.5">{g.cards.map(card)}</ul>
                </div>
              </Fragment>)}</div>}
            {col.count > col.cards.length && <button type="button" onClick={() => onColumn(col.key)} className="mt-2 inline-flex items-center justify-center gap-1 rounded-md px-2 py-1.5 text-xs font-medium text-teal hover:bg-muted" data-testid="tx-col-more">
              {L(`عرض الكل (${col.count}) في الجدول`, `Show all ${col.count} in the table`)}<ArrowRight className="size-3.5 rtl:rotate-180" aria-hidden />
            </button>}
          </section>;
        })}
      </div>
    </div>
    {!isBuyerSide && <p className="text-xs text-muted-foreground">{L("تظهر هنا أجزاؤك فقط: ما رُسّي عليك وعروضك المقدَّمة.", "Only your own parts show here: what was awarded to you and the offers you sent.")}</p>}
  </>;
}
