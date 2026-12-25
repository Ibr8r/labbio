import { useState } from "react";
import { Table2, BarChart3 } from "lucide-react";
import { useI18n } from "@/i18n";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import { ErrorState, Num, Section } from "@/components/app/ui";

type Key = "users" | "requests" | "offers" | "awards" | "tickets";

/**
 * Twelve weeks of activity as small multiples: one bar chart per measure, each on its own scale
 * (the measures differ by orders of magnitude, so they never share an axis). One series per chart,
 * so no legend; every bar has a hover/focus readout and the same numbers are in the table view.
 */
export function WeeklyTrends() {
  const { L, locale } = useI18n();
  const q = trpc.adminTools.trends.useQuery({ weeks: 12 });
  const [table, setTable] = useState(false);
  const names: Record<Key, string> = {
    users: L("حسابات جديدة", "New accounts"),
    requests: L("طلبات منشورة", "Requests posted"),
    offers: L("عروض", "Offers"),
    awards: L("ترسيات", "Awards"),
    tickets: L("تذاكر دعم", "Support tickets"),
  };
  const keys = Object.keys(names) as Key[];
  const fmtWeek = (iso: string) => new Date(`${iso}T00:00:00Z`).toLocaleDateString(locale === "ar" ? "ar-AE" : "en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
  const d = q.data;
  return (
    <Section
      id="weekly-trends"
      title={L("الاتجاه الأسبوعي", "Weekly trend")}
      description={L("آخر 12 أسبوعاً، كل أسبوع يبدأ يوم الاثنين. كل مخطط بمقياسه الخاص.", "The last 12 weeks, each starting on Monday. Each chart has its own scale.")}
      actions={<Button variant="outline" size="sm" onClick={() => setTable((v) => !v)} data-testid="trends-toggle">{table ? <><BarChart3 className="size-4" />{L("المخططات", "Charts")}</> : <><Table2 className="size-4" />{L("جدول", "Table")}</>}</Button>}
    >
      {q.isError ? <ErrorState error={q.error} onRetry={() => q.refetch()} /> : !d ? <div className="h-40 animate-pulse rounded-md bg-muted" /> : table ? (
        <div className="overflow-x-auto" data-testid="trends-table">
          <table className="w-full min-w-[34rem] text-sm">
            <thead><tr className="border-b text-muted-foreground"><th className="py-2 text-start font-medium">{L("الأسبوع", "Week")}</th>{keys.map((k) => <th key={k} className="py-2 text-end font-medium">{names[k]}</th>)}</tr></thead>
            <tbody>{d.weeks.map((w, i) => <tr key={w} className="border-b last:border-0"><td className="py-1.5">{fmtWeek(w)}</td>{keys.map((k) => <td key={k} className="py-1.5 text-end"><Num>{d[k][i]}</Num></td>)}</tr>)}</tbody>
          </table>
        </div>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-5" data-testid="weekly-trends">
          {keys.map((k) => <Mini key={k} name={names[k]} values={d[k]} weeks={d.weeks} fmtWeek={fmtWeek} L={L} />)}
        </div>
      )}
    </Section>
  );
}

function Mini({ name, values, weeks, fmtWeek, L }: { name: string; values: number[]; weeks: string[]; fmtWeek: (w: string) => string; L: (a: string, e: string) => string }) {
  const [hover, setHover] = useState<number | null>(null);
  const max = Math.max(1, ...values);
  const last = values.length - 1;
  const shown = hover ?? last;
  const prev = values[last - 1] ?? 0;
  const change = values[last] - prev;
  return (
    <figure className="min-w-0 rounded-lg border bg-card p-3" data-testid={`trend-${name}`}>
      <figcaption className="flex items-baseline justify-between gap-2">
        <span className="truncate text-sm font-medium text-foreground">{name}</span>
        <span className="text-xs text-muted-foreground">{hover == null ? L("هذا الأسبوع", "This week") : fmtWeek(weeks[shown])}</span>
      </figcaption>
      <div className="mt-1 flex items-baseline gap-2">
        <Num className="text-2xl font-semibold text-foreground">{values[shown]}</Num>
        {hover == null && <span className="text-xs text-muted-foreground">{change === 0 ? L("مثل الأسبوع السابق", "Same as last week") : <>{change > 0 ? "+" : "−"}<Num>{Math.abs(change)}</Num> {L("عن الأسبوع السابق", "vs last week")}</>}</span>}
      </div>
      {/* bars grow from the baseline; 2px gap between bars; the whole column is the hover target */}
      <div className="mt-3 flex h-20 items-end gap-0.5" dir="ltr" role="list" aria-label={name} onPointerLeave={() => setHover(null)}>
        {values.map((v, i) => (
          <button
            type="button" role="listitem" key={weeks[i]}
            className="group flex h-full min-w-0 flex-1 items-end focus:outline-none"
            aria-label={`${fmtWeek(weeks[i])}: ${v}`}
            onPointerEnter={() => setHover(i)} onFocus={() => setHover(i)} onBlur={() => setHover(null)}
          >
            <span
              className={`block w-full rounded-t-[4px] transition-opacity ${i === shown ? "bg-teal" : "bg-teal/45 group-hover:bg-teal/70"}`}
              style={{ height: `${v ? Math.max(4, (v / max) * 100) : 0}%` }}
            />
          </button>
        ))}
      </div>
      <div className="mt-1 h-px bg-border" />
      <div className="mt-1 flex justify-between text-[11px] text-muted-foreground" dir="ltr"><span>{fmtWeek(weeks[0])}</span><span>{fmtWeek(weeks[last])}</span></div>
    </figure>
  );
}
