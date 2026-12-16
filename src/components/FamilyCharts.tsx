"use client";

import type { CSSProperties } from "react";
import { Bar, BarChart, CartesianGrid, Legend, Tooltip, XAxis, YAxis } from "recharts";
import { SafeResponsiveContainer } from "@/components/SafeResponsiveContainer";
import { formatEur, formatEurAxis } from "@/lib/format";

/** T708: the only chart the dashboard still uses — grouped bars per period (Análise). */
export type GroupedSeries = { key: string; label: string; color: string };
export type GroupedDatum = { period: string } & Record<string, number | string>;

const asNumber = (value: unknown) => Number(value ?? 0);
const tooltipStyle: CSSProperties = {
  border: "1px solid var(--border-strong)",
  borderRadius: "var(--chart-tooltip-radius, 8px)",
  background: "var(--surface)",
  color: "var(--foreground)",
  boxShadow: "var(--shadow-md)",
};
const axisTick = { fill: "var(--foreground-soft)", fontSize: 11 };

export function GroupedBarChart({
  data,
  series,
  ariaLabel,
  emptyLabel,
}: {
  data: GroupedDatum[];
  series: GroupedSeries[];
  ariaLabel: string;
  emptyLabel: string;
}) {
  const hasValues = data.some((d) => series.some((s) => asNumber(d[s.key]) > 0));
  if (!hasValues || !series.length) {
    return (
      <div className="chart-plot flex min-h-40 items-center justify-center px-5 text-center text-sm text-[var(--foreground-muted)]">
        {emptyLabel}
      </div>
    );
  }
  return (
    <div className="chart-plot h-64 min-w-0 px-1 py-2" role="img" aria-label={ariaLabel}>
      <SafeResponsiveContainer minHeight={240}>
        <BarChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
          <CartesianGrid vertical={false} stroke="var(--border-strong)" strokeDasharray="2 7" />
          <XAxis dataKey="period" axisLine={false} tickLine={false} tick={axisTick} minTickGap={4} />
          <YAxis width={52} axisLine={false} tickLine={false} tick={axisTick} tickFormatter={(v) => formatEurAxis(asNumber(v))} />
          <Tooltip
            cursor={{ fill: "color-mix(in srgb, var(--foreground) 5%, transparent)" }}
            formatter={(value, name) => [formatEur(asNumber(value)), series.find((s) => s.key === name)?.label ?? String(name)]}
            contentStyle={tooltipStyle}
            labelStyle={{ color: "var(--foreground)", fontWeight: 700 }}
            itemStyle={{ color: "var(--foreground)" }}
          />
          <Legend
            formatter={(value) => series.find((s) => s.key === value)?.label ?? String(value)}
            wrapperStyle={{ fontSize: 12, color: "var(--foreground-soft)" }}
          />
          {series.map((s) => (
            <Bar key={s.key} dataKey={s.key} name={s.key} fill={s.color} radius={[4, 4, 0, 0]} maxBarSize={18} isAnimationActive={false} />
          ))}
        </BarChart>
      </SafeResponsiveContainer>
    </div>
  );
}
