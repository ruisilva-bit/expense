"use client";

import { useId, useState } from "react";
import useSWR from "swr";
import { fetchClientJson, getClientAuthHeaders } from "@/lib/client-fetch";
import { formatEur } from "@/lib/format";
import type { IncomeHistory as IncomeHistoryData, IncomeHistoryPerson } from "@/lib/income-history";

const SERIES = [
  { key: "salaryCents", label: "Salário", color: "#3D6BE0" },
  { key: "allowanceCents", label: "Subsídio de alimentação", color: "#E08418" },
  { key: "otherCents", label: "Outros", color: "#7A8597" },
] as const;

const monthLabel = new Intl.DateTimeFormat("pt-PT", { month: "short", year: "numeric", timeZone: "UTC" });
const monthName = (month: string) => monthLabel.format(new Date(`${month}T00:00:00Z`));
const eur = (cents: number) => formatEur(cents / 100);

/** Histórico de rendimentos por pessoa (12 meses e por ano), no ecrã do fecho. */
export function IncomeHistory({ familyId, month }: { familyId: string; month: string }) {
  const headingId = useId();
  const { data, error } = useSWR(
    `close:income-history:${familyId}:${month}`,
    async () =>
      fetchClientJson<IncomeHistoryData>(
        `/api/monthly-close/income-history?familyId=${encodeURIComponent(familyId)}&month=${month}`,
        { method: "GET", headers: await getClientAuthHeaders() },
      ),
    { revalidateOnFocus: false, shouldRetryOnError: false },
  );

  const people = (data?.people ?? []).filter(
    (p) => p.memberId !== null || p.years.some((y) => y.totalCents > 0),
  );

  return (
    <section className="space-y-3" aria-labelledby={headingId}>
      <div>
        <h2 id={headingId} className="text-base font-semibold">Histórico de rendimentos</h2>
        <p className="text-sm text-slate-600">Quanto cada pessoa recebeu nos últimos 12 meses e em cada ano.</p>
      </div>
      <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-600" aria-label="Legenda">
        {SERIES.map((s) => (
          <li key={s.key} className="flex items-center gap-1.5">
            <span aria-hidden="true" className="inline-block h-2.5 w-2.5 rounded-full" style={{ backgroundColor: s.color }} />
            {s.label}
          </li>
        ))}
      </ul>
      {error && (
        <p role="alert" className="card p-3 text-sm" style={{ background: "var(--danger-soft)", color: "var(--danger-text)" }}>
          {error.message}
        </p>
      )}
      {!data && !error && <div className="skeleton-block h-40" />}
      {data && people.length === 0 && <p className="card p-4 text-sm text-slate-600">Ainda não há rendimentos registados.</p>}
      <div className="grid gap-3">
        {people.map((person) => (
          <PersonHistory key={person.memberId ?? "none"} person={person} />
        ))}
      </div>
    </section>
  );
}

function PersonHistory({ person }: { person: IncomeHistoryPerson }) {
  const baseId = useId();
  const [view, setView] = useState<"month" | "year">("month");
  const max = Math.max(1, ...person.months.map((m) => m.totalCents));
  const lastYear = person.years[0];
  const headingId = `${baseId}-name`;

  return (
    <section className="card space-y-3 p-4" aria-labelledby={headingId}>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 id={headingId} className="text-sm font-semibold">{person.name}</h3>
        {lastYear && (
          <p className="text-sm text-slate-600">
            {lastYear.year}: <span className="font-semibold tabular-nums text-slate-900">{eur(lastYear.totalCents)}</span>
          </p>
        )}
      </div>

      <div role="group" aria-label={`Vista do histórico de ${person.name}`} className="flex gap-2">
        {(["month", "year"] as const).map((v) => (
          <button
            key={v}
            type="button"
            className={`btn h-11 min-w-11 ${view === v ? "btn-primary" : "btn-ghost border border-slate-200"}`}
            aria-pressed={view === v}
            onClick={() => setView(v)}
          >
            {v === "month" ? "Por mês" : "Por ano"}
          </button>
        ))}
      </div>

      {view === "month" ? (
        <>
          <ol className="space-y-1.5" aria-hidden="true">
            {person.months.map((m) => (
              <li key={m.month} className="grid grid-cols-[4.75rem_1fr_6.5rem] items-center gap-2 text-xs">
                <span className="text-slate-600">{monthName(m.month)}</span>
                <span className="flex h-2.5 overflow-hidden rounded-full" style={{ background: "var(--surface-muted)" }}>
                  {SERIES.map((s) =>
                    m[s.key] > 0 ? (
                      <span key={s.key} style={{ width: `${(m[s.key] / max) * 100}%`, backgroundColor: s.color }} />
                    ) : null,
                  )}
                </span>
                <span className="text-right tabular-nums">{eur(m.totalCents)}</span>
              </li>
            ))}
          </ol>
          {/* sr-only on a wrapper: on the <table> itself the global `table { width: 100% }` wins. */}
          <div className="sr-only">
            <SplitTable caption={`Rendimentos de ${person.name} por mês`} firstHeader="Mês"
              rows={person.months.map((m) => ({ key: m.month, label: monthName(m.month), split: m }))} />
          </div>
        </>
      ) : (
        <div className="table-scroll">
          <SplitTable caption={`Rendimentos de ${person.name} por ano`} firstHeader="Ano" className="text-sm"
            rows={person.years.map((y) => ({ key: y.year, label: y.year, split: y }))} />
        </div>
      )}
    </section>
  );
}

type Split = { salaryCents: number; allowanceCents: number; otherCents: number; totalCents: number };

function SplitTable({
  caption,
  firstHeader,
  rows,
  className,
}: {
  caption: string;
  firstHeader: string;
  rows: { key: string; label: string; split: Split }[];
  className?: string;
}) {
  return (
    <table className={className}>
      <caption className="sr-only">{caption}</caption>
      <thead>
        <tr>
          <th scope="col" className="!px-2 !py-2">{firstHeader}</th>
          <th scope="col" className="!px-2 !py-2 text-right">Salário</th>
          <th scope="col" className="!px-2 !py-2 text-right">Subsídio</th>
          <th scope="col" className="!px-2 !py-2 text-right">Outros</th>
          <th scope="col" className="!px-2 !py-2 text-right">Total</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.key}>
            <th scope="row" className="!px-2 !py-2 !text-xs !normal-case !tracking-normal">{r.label}</th>
            <td className="!px-2 !py-2 text-right">{eur(r.split.salaryCents)}</td>
            <td className="!px-2 !py-2 text-right">{eur(r.split.allowanceCents)}</td>
            <td className="!px-2 !py-2 text-right">{eur(r.split.otherCents)}</td>
            <td className="!px-2 !py-2 text-right font-semibold">{eur(r.split.totalCents)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
