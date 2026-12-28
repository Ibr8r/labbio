import { useState, type ReactNode } from "react";
import { ChevronLeft, ChevronRight, LayoutGrid, Rows3, Search, SlidersHorizontal, X } from "lucide-react";
import { useI18n } from "@/i18n";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Num, Tag } from "@/components/app/ui";

/**
 * The pieces of a «My requests»-style list, shared by the requests, contracts and invoices lists:
 * tabs with counts, one search box with a «Filter» button and a cards/table switch, and a pager.
 */

export type BoardTab<K extends string> = { key: K; label: string; count?: number; tone?: "amber"; hideWhenEmpty?: boolean };

export function BoardTabs<K extends string>({ tabs, value, onChange, label, testid }: { tabs: Array<BoardTab<K>>; value: K; onChange: (k: K) => void; label: string; testid: string }) {
  const shown = tabs.filter((x) => !x.hideWhenEmpty || x.key === value || (x.count ?? 0) > 0);
  return <div className="scroll-x -mx-1 px-1 pb-1" role="tablist" aria-label={label}>
    <div className="flex w-max gap-1.5">{shown.map((x) => <button key={x.key} type="button" role="tab" aria-selected={value === x.key} data-testid={`${testid}-tab-${x.key}`} onClick={() => onChange(x.key)} className={`inline-flex items-center gap-1.5 rounded-full border px-3.5 py-1.5 text-sm font-medium transition-colors ${value === x.key ? "border-teal bg-teal text-white" : "border-border bg-background text-foreground hover:border-teal/50"}`}>
      {x.label}{x.count !== undefined && <span className={`num rounded-full px-1.5 text-xs ${value === x.key ? "bg-white/20" : x.tone === "amber" && x.count > 0 ? "bg-amber-500 text-white" : "bg-muted text-muted-foreground"}`}>{x.count}</span>}
    </button>)}</div>
  </div>;
}

export type BoardView = "cards" | "table";

/** The cards/table choice, remembered per list on this device. Phones always get cards. */
export function useBoardView(storageKey: string, allowTable: boolean, defaultView: BoardView = "table"): [BoardView, (v: BoardView) => void] {
  const [view, setView] = useState<BoardView>(() => {
    if (!allowTable) return "cards";
    const saved = localStorage.getItem(storageKey);
    return saved === "cards" || saved === "table" ? saved : defaultView;
  });
  return [view, (v) => { setView(v); localStorage.setItem(storageKey, v); }];
}

export function BoardToolbar({ search, onSearch, searchLabel, placeholder, testid, filterPanel, activeFilters, view, onView, allowTable }: {
  search: string; onSearch: (v: string) => void; searchLabel: string; placeholder: string; testid: string;
  filterPanel?: ReactNode; activeFilters?: number; view?: BoardView; onView?: (v: BoardView) => void; allowTable?: boolean;
}) {
  const { L } = useI18n();
  return <div className="flex flex-wrap items-center gap-2">
    <div className="relative min-w-0 flex-1 sm:max-w-sm"><Search className="pointer-events-none absolute inset-y-0 start-3 my-auto size-4 text-muted-foreground" aria-hidden /><Input aria-label={searchLabel} placeholder={placeholder} value={search} onChange={(e) => onSearch(e.target.value)} className="ps-9" maxLength={120} data-testid={`${testid}-search`} /></div>
    {filterPanel && <Popover><PopoverTrigger asChild><Button variant="outline" data-testid={`${testid}-filter`}><SlidersHorizontal className="size-4" aria-hidden />{L("تصفية", "Filter")}{(activeFilters ?? 0) > 0 && <span className="num rounded-full bg-teal px-1.5 text-xs text-white">{activeFilters}</span>}</Button></PopoverTrigger><PopoverContent align="end" className="w-[min(92vw,30rem)]">{filterPanel}</PopoverContent></Popover>}
    {allowTable && view && onView && <div className="hidden items-center rounded-lg border border-border p-0.5 md:flex" role="group" aria-label={L("طريقة العرض", "View")}>
      <Button size="sm" variant={view === "cards" ? "secondary" : "ghost"} aria-pressed={view === "cards"} data-testid={`${testid}-view-cards`} onClick={() => onView("cards")}><LayoutGrid className="size-4" aria-hidden />{L("بطاقات", "Cards")}</Button>
      <Button size="sm" variant={view === "table" ? "secondary" : "ghost"} aria-pressed={view === "table"} data-testid={`${testid}-view-table`} onClick={() => onView("table")}><Rows3 className="size-4" aria-hidden />{L("جدول", "Table")}</Button>
    </div>}
  </div>;
}

/** A removable filter chip (e.g. an older dashboard link's ?status=). */
export function BoardChip({ children, onRemove }: { children: ReactNode; onRemove: () => void }) {
  const { L } = useI18n();
  return <div><Tag tone="teal">{children}<button type="button" className="ms-1" aria-label={L("إزالة", "Remove")} onClick={onRemove}><X className="size-3.5" aria-hidden /></button></Tag></div>;
}

export function BoardClear({ onClick }: { onClick: () => void }) {
  const { L } = useI18n();
  return <Button variant="ghost" size="sm" className="justify-self-start sm:col-span-2" onClick={onClick}><X className="size-4" aria-hidden />{L("مسح التصفية", "Clear filters")}</Button>;
}

export function BoardPager({ page, pages, total, onPage, busy }: { page: number; pages: number; total: number; onPage: (p: number) => void; busy?: boolean }) {
  const { t } = useI18n();
  if (pages <= 1) return null;
  return <div className="flex items-center justify-between gap-3 text-sm text-muted-foreground"><span><Num>{total}</Num> {t("a.results")}</span><div className="flex items-center gap-2"><Button size="icon" variant="outline" className="size-8" onClick={() => onPage(Math.max(1, page - 1))} disabled={page <= 1 || busy} aria-label={t("a.prev")}><ChevronLeft className="size-4 rtl:rotate-180" aria-hidden /></Button><span className="num">{page} / {pages}</span><Button size="icon" variant="outline" className="size-8" onClick={() => onPage(Math.min(pages, page + 1))} disabled={page >= pages || busy} aria-label={t("a.next")}><ChevronRight className="size-4 rtl:rotate-180" aria-hidden /></Button></div></div>;
}
