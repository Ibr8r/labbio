/**
 * The drawn line of the median trend (recharts). Loaded on demand by TrendChart in MarketUi, so the chart
 * library stays out of the first download of every page (E2E-P1).
 */
import { CartesianGrid, Line, LineChart, XAxis, YAxis } from "recharts";
import { ChartContainer, ChartTooltip, ChartTooltipContent, type ChartConfig } from "@/components/ui/chart";

const trendConfig = { median: { label: "Median", color: "var(--color-teal, #0f766e)" } } satisfies ChartConfig;

export default function TrendLine({ data, rtl, domain }: { data: Array<{ period: string; median: number | null }>; rtl: boolean; domain: [number, number] }) {
  return (
    <ChartContainer config={trendConfig} className="mt-3 aspect-auto h-52 w-full" data-testid="mi-trend">
      <LineChart data={data} margin={{ left: 8, right: 8, top: 8 }}>
        <CartesianGrid vertical={false} />
        <XAxis dataKey="period" tickLine={false} axisLine={false} reversed={rtl} tick={{ fontSize: 11 }} />
        <YAxis tickLine={false} axisLine={false} width={52} orientation={rtl ? "right" : "left"} domain={domain} tick={{ fontSize: 11 }} />
        <ChartTooltip content={<ChartTooltipContent />} />
        <Line dataKey="median" type="monotone" stroke="var(--color-median)" strokeWidth={2} dot connectNulls={false} />
      </LineChart>
    </ChartContainer>
  );
}
