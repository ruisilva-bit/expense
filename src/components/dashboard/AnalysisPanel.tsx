"use client";

import { useState } from "react";
import useSWR from "swr";
import { GroupedBarChart, type GroupedDatum, type GroupedSeries } from "@/components/FamilyCharts";
import { fetchClientJson, getClientAuthHeaders } from "@/lib/client-fetch";
import { monthShort, Panel, type AnalysisPoint, type DashboardAccountView } from "./shared";

type Mode = "month" | "year";
const FALLBACK = ["#3D6BE0", "#E08418", "#5B5FD6", "#C0398A"];

const fetchYears = async (familyId: string) => {
  const headers = await getClientAuthHeaders();
  return fetchClientJson<{ analysis: { points: AnalysisPoint[] } }>(
    `/api/dashboard?${new URLSearchParams({ familyId, analysis: "year" }).toString()}`,
    { method: "GET", headers }
  );
};

export function AnalysisPanel({
  familyId,
  monthPoints,
  accounts,
  members,
  monthCaption = "Últimos 12 meses.",
}: {
  familyId: string;
  monthPoints: AnalysisPoint[];
  accounts: DashboardAccountView[];
  members: { id: string; name: string }[];
  /** What the monthly points cover (the last 12 months, or the 12 months of a year). */
  monthCaption?: string;
}) {
  const [mode, setMode] = useState<Mode>("month");
  const years = useSWR(mode === "year" ? `dashboard-years:${familyId}` : null, () => fetchYears(familyId));
  const points = mode === "month" ? monthPoints : (years.data?.analysis.points ?? []);
  const label = (period: string) => (mode === "month" ? `${monthShort(period)} ${period.slice(2, 4)}` : period);

  const spendSeries: GroupedSeries[] = accounts.map((a) => ({ key: a.accountId, label: a.name, color: a.color }));
  const colorByMember = new Map(accounts.filter((a) => a.ownerMemberId).map((a) => [a.ownerMemberId as string, a.color]));
  const memberIds = Array.from(new Set(points.flatMap((p) => Object.keys(p.income))));
  const incomeSeries: GroupedSeries[] = memberIds.map((id, i) => ({
    key: id || "none",
    label: members.find((m) => m.id === id)?.name ?? "Sem membro",
    color: colorByMember.get(id) ?? FALLBACK[i % FALLBACK.length],
  }));

  const toData = (pick: (p: AnalysisPoint) => Record<string, number>): GroupedDatum[] =>
    points.map((p) => {
      const datum: GroupedDatum = { period: label(p.period) };
      for (const [key, cents] of Object.entries(pick(p))) datum[key || "none"] = cents / 100;
      return datum;
    });

  return (
    <Panel
      title="Análise"
      labelledBy="dash-analise"
      aside={
        <div role="group" aria-label="Período da análise" className="dash-seg flex gap-1 rounded-full bg-[var(--surface-muted)] p-1">
          {(
            [
              ["month", "Por mês"],
              ["year", "Por ano"],
            ] as const
          ).map(([id, text]) => (
            <button
              key={id}
              type="button"
              aria-pressed={mode === id}
              onClick={() => setMode(id)}
              className={`min-h-11 rounded-full px-3 text-xs font-semibold ${
                mode === id ? "bg-[#1B1F2A] text-white" : "text-[var(--foreground-soft)]"
              }`}
            >
              {text}
            </button>
          ))}
        </div>
      }
    >
      <p className="m-0 text-xs text-[var(--foreground-muted)]">
        {mode === "month" ? monthCaption : "Todos os anos com movimentos."} Gastos pela data; rendimentos pelo mês de referência.
      </p>
      {mode === "year" && years.error && (
        <p className="m-0 text-sm text-[var(--danger-text)]">Não foi possível carregar a análise por ano.</p>
      )}
      {mode === "year" && !years.data && !years.error ? (
        <div className="skeleton-block h-64" />
      ) : (
        <div className="grid gap-4 xl:grid-cols-2 xl:gap-6">
          <div className="flex min-w-0 flex-col gap-3">
            <h3 className="m-0 text-[13px] font-semibold">Gastos por conta</h3>
            <p className="m-0 -mt-1 text-[11px] text-[var(--foreground-muted)]">
              Não inclui despesas pagas com poupanças (como no valor fixo).
            </p>
            <GroupedBarChart
              data={toData((p) => p.spend)}
              series={spendSeries}
              ariaLabel="Gráfico de barras dos gastos por conta"
              emptyLabel="Sem gastos neste período."
            />
          </div>
          <div className="flex min-w-0 flex-col gap-3">
            <h3 className="m-0 text-[13px] font-semibold">Rendimentos por pessoa</h3>
            <GroupedBarChart
              data={toData((p) => p.income)}
              series={incomeSeries}
              ariaLabel="Gráfico de barras dos rendimentos por pessoa"
              emptyLabel="Sem rendimentos neste período."
            />
          </div>
        </div>
      )}
    </Panel>
  );
}
