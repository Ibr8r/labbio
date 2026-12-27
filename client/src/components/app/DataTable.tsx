import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ArrowDown, ArrowUp, ArrowUpDown, ChevronLeft, ChevronRight, Download, Search } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { useI18n } from "@/i18n";
import { downloadText, toCsv } from "@/lib/format";
import { EmptyState, ErrorState, SkeletonRows, SimpleSelect } from "./ui";

export type Column<T> = {
  key: string;
  header: ReactNode;
  cell: (row: T) => ReactNode;
  /** sortable when provided */
  sortValue?: (row: T) => string | number | boolean | null | undefined;
  /** free-text search over these values */
  searchValue?: (row: T) => string | number | boolean | null | undefined;
  /** CSV value (defaults to searchValue or "") */
  csv?: (row: T) => string | number | boolean | null | undefined;
  className?: string;
  headerClassName?: string;
  hideOnMobile?: boolean;
};

export type FilterDef<T> = {
  key: string;
  label: string;
  options: Array<{ value: string; label: string }>;
  predicate: (row: T, value: string) => boolean;
};

export function DataTable<T>({
  data,
  columns,
  rowKey,
  isLoading,
  error,
  onRetry,
  filters = [],
  searchPlaceholder,
  empty,
  emptyTitle,
  exportName,
  pageSizeOptions = [10, 25, 50],
  initialPageSize = 10,
  onRowClick,
  toolbar,
  dense,
  className,
  footer,
  mobileCards: mobileCardsProp,
  bare,
}: {
  data: T[] | undefined;
  /** below the md breakpoint, show each row as a card (label: value) instead of a wide table; on by default past three columns */
  mobileCards?: boolean;
  /** a short list: no search box, filters or export row */
  bare?: boolean;
  columns: Column<T>[];
  rowKey: (row: T) => string;
  isLoading?: boolean;
  error?: unknown;
  onRetry?: () => void;
  filters?: FilterDef<T>[];
  searchPlaceholder?: string;
  empty?: ReactNode;
  emptyTitle?: string;
  exportName?: string;
  pageSizeOptions?: number[];
  initialPageSize?: number;
  onRowClick?: (row: T) => void;
  toolbar?: ReactNode;
  dense?: boolean;
  className?: string;
  footer?: ReactNode;
}) {
  const { t, L } = useI18n();
  const [q, setQ] = useState("");
  const [sort, setSort] = useState<{ key: string; dir: "asc" | "desc" } | null>(null);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(initialPageSize);
  const [fvals, setFvals] = useState<Record<string, string>>({});

  const rows = useMemo(() => {
    let out = [...(data ?? [])];
    const term = q.trim().toLowerCase();
    if (term) {
      out = out.filter((r) =>
        columns.some((c) => {
          if (!c.searchValue) return false;
          try {
            return String(c.searchValue(r) ?? "").toLowerCase().includes(term);
          } catch {
            return false;
          }
        }),
      );
    }
    for (const f of filters) {
      const v = fvals[f.key];
      if (v) out = out.filter((r) => f.predicate(r, v));
    }
    if (sort) {
      const col = columns.find((c) => c.key === sort.key);
      if (col?.sortValue) {
        const sv = col.sortValue;
        out.sort((a, b) => {
          const x = sv(a);
          const y = sv(b);
          if (x == null && y == null) return 0;
          if (x == null) return 1;
          if (y == null) return -1;
          const cmp = typeof x === "number" && typeof y === "number" ? x - y : typeof x === "boolean" && typeof y === "boolean" ? Number(x) - Number(y) : String(x).localeCompare(String(y), "ar");
          return sort.dir === "asc" ? cmp : -cmp;
        });
      }
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, q, fvals, sort, columns, filters]);

  const pages = Math.max(1, Math.ceil(rows.length / pageSize));
  const cur = Math.min(page, pages);
  const slice = rows.slice((cur - 1) * pageSize, cur * pageSize);

  function toggleSort(key: string) {
    setPage(1);
    setSort((s) => (s?.key !== key ? { key, dir: "asc" } : s.dir === "asc" ? { key, dir: "desc" } : null));
  }

  // Export: a column's own csv value when it has one; otherwise the text the cell shows on screen (searchValue if empty).
  // Those cells are rendered once, hidden, inside this table (so every provider and translation applies), and read back.
  const [exporting, setExporting] = useState(false);
  const exportRef = useRef<HTMLTableSectionElement>(null);
  // U1: on a phone a table of more than three columns reads as cards (each row a card), unless the page says otherwise
  const mobileCards = mobileCardsProp ?? columns.filter((c) => !c.hideOnMobile).length > 3;
  const textCols = columns.filter((c) => c.key !== "actions");
  function exportCsv() {
    if (textCols.every((c) => c.csv)) return finishExport(null);
    setExporting(true);
  }
  function finishExport(rendered: HTMLTableSectionElement | null) {
    const shown = (ri: number, ci: number) => (rendered?.rows[ri]?.cells[ci]?.innerText ?? rendered?.rows[ri]?.cells[ci]?.textContent ?? "").replace(/\s+/g, " ").trim();
    const values = rows.map((r, ri) =>
      textCols.map((c, ci) => {
        if (c.csv) return c.csv(r);
        const text = rendered ? shown(ri, ci) : "";
        return text || (c.searchValue ? c.searchValue(r) : "");
      }),
    );
    // a column with nothing in any row (icons only) is left out of the file
    const keep = textCols.map((_, ci) => values.some((row) => String(row[ci] ?? "").trim() !== ""));
    const headers = textCols.filter((_, ci) => keep[ci]).map((c) => (typeof c.header === "string" ? c.header : c.key));
    const body = values.map((row) => row.filter((_, ci) => keep[ci]));
    downloadText(`${exportName ?? "export"}-${new Date().toISOString().slice(0, 10)}.csv`, toCsv(headers, body));
    toast.success(t("dt.exported"));
  }
  useEffect(() => {
    if (!exporting) return;
    finishExport(exportRef.current);
    setExporting(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [exporting]);

  if (error) return <ErrorState error={error} onRetry={onRetry} />;

  const hasControls = !bare && Boolean(columns.some((c) => c.searchValue)) || filters.length > 0 || exportName || toolbar;

  return (
    <div className={cn("space-y-3", className)}>
      {hasControls && (
        <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">
          {columns.some((c) => c.searchValue) && (
            <div className="relative min-w-0 flex-1 sm:max-w-xs">
              <Search className="pointer-events-none absolute inset-y-0 start-3 my-auto size-4 text-muted-foreground" aria-hidden />
              <Input
                value={q}
                onChange={(e) => {
                  setQ(e.target.value);
                  setPage(1);
                }}
                placeholder={searchPlaceholder ?? t("dt.searchPlaceholder")}
                className="ps-9"
                aria-label={t("a.search")}
              />
            </div>
          )}
          {filters.map((f) => (
            <SimpleSelect
              key={f.key}
              value={fvals[f.key] ?? ""}
              onChange={(v) => {
                setFvals((s) => ({ ...s, [f.key]: v }));
                setPage(1);
              }}
              ariaLabel={f.label}
              className="sm:w-44"
              options={[{ value: "", label: f.label }, ...f.options]}
            />
          ))}
          <div className="flex items-center gap-2 sm:ms-auto">
            {toolbar}
            {exportName && (
              <Button variant="outline" size="sm" onClick={exportCsv} disabled={!rows.length} aria-label={t("a.export")}>
                <Download className="size-4" aria-hidden /> <span className="hidden sm:inline">{t("a.export")}</span>
              </Button>
            )}
          </div>
        </div>
      )}

      <div className="surface overflow-hidden">
        <div className="scroll-x" tabIndex={0} role="region" aria-label={L("جدول البيانات", "Data table")}>
          {isLoading ? (
            <div className="p-5">
              <SkeletonRows rows={6} />
            </div>
          ) : rows.length === 0 ? (
            <EmptyState title={(data ?? []).length ? t("dt.noMatch") : emptyTitle ?? t("a.noData")} hint={(data ?? []).length ? undefined : empty} className="border-0 bg-transparent" />
          ) : (
            <>
            {mobileCards && (
              <ul className="divide-y divide-border md:hidden" data-testid="dt-cards">
                {slice.map((r) => (
                  <li
                    key={rowKey(r)}
                    onClick={onRowClick ? () => onRowClick(r) : undefined}
                    tabIndex={onRowClick ? 0 : undefined}
                    onKeyDown={onRowClick ? (e) => e.key === "Enter" && onRowClick(r) : undefined}
                    className={cn("space-y-2 p-4 text-sm", onRowClick && "cursor-pointer active:bg-muted/40")}
                  >
                    {columns.map((c, i) => (
                      <div key={c.key} className={i === 0 ? "font-medium" : "grid grid-cols-[7rem_1fr] items-start gap-2"}>
                        {i > 0 && <span className="text-xs text-muted-foreground">{c.header}</span>}
                        <div className="min-w-0 break-words">{c.cell(r)}</div>
                      </div>
                    ))}
                  </li>
                ))}
              </ul>
            )}
            <table className={cn("w-full min-w-[40rem] border-collapse text-sm", mobileCards && "hidden md:table")}>
              <thead className="bg-muted/60 text-start">
                <tr>
                  {columns.map((c) => (
                    <th
                      key={c.key}
                      scope="col"
                      className={cn("px-4 py-3 text-start text-xs font-semibold uppercase tracking-wide text-muted-foreground whitespace-nowrap", c.hideOnMobile && "hidden md:table-cell", c.headerClassName)}
                      aria-sort={sort?.key === c.key ? (sort.dir === "asc" ? "ascending" : "descending") : undefined}
                    >
                      {c.sortValue ? (
                        <button type="button" className="relative inline-flex items-center gap-1 before:absolute before:-inset-x-1 before:-inset-y-2 before:content-[''] hover:text-foreground" onClick={() => toggleSort(c.key)}>
                          {c.header}
                          {sort?.key === c.key ? sort.dir === "asc" ? <ArrowUp className="size-3.5" aria-hidden /> : <ArrowDown className="size-3.5" aria-hidden /> : <ArrowUpDown className="size-3.5 opacity-60" aria-hidden />}
                        </button>
                      ) : (
                        c.header
                      )}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {slice.map((r) => (
                  <tr
                    key={rowKey(r)}
                    onClick={onRowClick ? () => onRowClick(r) : undefined}
                    tabIndex={onRowClick ? 0 : undefined}
                    onKeyDown={onRowClick ? (e) => e.key === "Enter" && onRowClick(r) : undefined}
                    className={cn("border-t border-border align-middle", onRowClick && "cursor-pointer hover:bg-muted/40 focus-visible:bg-muted/40")}
                  >
                    {columns.map((c) => (
                      <td key={c.key} className={cn(dense ? "px-4 py-2" : "px-4 py-3.5", "text-foreground", c.hideOnMobile && "hidden md:table-cell", c.className)}>
                        {c.cell(r)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
            </>
          )}
        </div>
      </div>

      {rows.length > pageSizeOptions[0] && (
        <div className="flex flex-wrap items-center justify-between gap-3 text-sm text-muted-foreground">
          <div className="flex items-center gap-2">
            <span>
              {t("a.showing")} <span className="num">{rows.length ? (cur - 1) * pageSize + 1 : 0}–{Math.min(cur * pageSize, rows.length)}</span> {t("a.of")} <span className="num">{rows.length}</span>
            </span>
            <SimpleSelect
              value={String(pageSize)}
              onChange={(v) => {
                setPageSize(Number(v));
                setPage(1);
              }}
              options={pageSizeOptions.map((n) => ({ value: String(n), label: `${n} / ${t("a.page")}` }))}
              className="h-8 w-28"
              ariaLabel={t("dt.perPage")}
            />
          </div>
          <div className="flex items-center gap-1">
            <Button variant="outline" size="icon" className="size-8" disabled={cur <= 1} onClick={() => setPage(cur - 1)} aria-label={t("a.prev")}>
              <ChevronLeft className="size-4 rtl:rotate-180" />
            </Button>
            <span className="num px-2">{cur} / {pages}</span>
            <Button variant="outline" size="icon" className="size-8" disabled={cur >= pages} onClick={() => setPage(cur + 1)} aria-label={t("a.next")}>
              <ChevronRight className="size-4 rtl:rotate-180" />
            </Button>
          </div>
        </div>
      )}
      {footer}
      {exporting && (
        <table aria-hidden="true" data-testid="dt-export" style={{ position: "absolute", left: -99999, top: 0, width: 1200 }}>
          <tbody ref={exportRef}>
            {rows.map((r) => (
              <tr key={rowKey(r)}>{textCols.map((c) => <td key={c.key}>{c.csv ? null : c.cell(r)}</td>)}</tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
