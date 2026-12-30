"use client";

import { useId } from "react";
import { groupPlanForBar } from "@/lib/close-view";
import { formatEur } from "@/lib/format";
import type { CloseAccountRule, ClosePlan } from "@/lib/monthly-close";

type Props = {
  plan: ClosePlan;
  accounts: CloseAccountRule[];
  /** Texto editado por chave de linha (`goal:*`, `events`). */
  overrideText: Record<string, string>;
  invalidKeys?: ReadonlySet<string>;
  readOnly?: boolean;
  onOverride: (key: string, text: string) => void;
};

const isEditable = (key: string) => key === "events" || key.startsWith("goal:");
const toInput = (cents: number) => (cents / 100).toFixed(2).replace(".", ",");

export function ClosePlanView({ plan, accounts, overrideText, invalidKeys, readOnly = false, onOverride }: Props) {
  const baseId = useId();
  const groups = groupPlanForBar(plan, accounts);
  const total = plan.totalIncomeCents;
  const hasDeficit = plan.deficitCents > 0;
  const lines = plan.lines.filter((line) => line.kind !== "income" || accounts.some((a) => a.accountId === line.toAccountId && a.ownerMemberId === null));

  return (
    <section className="space-y-4" aria-label="Plano do fecho">
      <div className="dash-hero-card close-hero-card p-5">
        <p className="text-xs uppercase tracking-wide text-[var(--hero-muted)]">Rendimento do mês</p>
        <p className="dash-figure mt-1 text-3xl font-semibold tabular-nums">
          {formatEur(total / 100)}
        </p>

        <div
          className="mt-4 flex h-3 w-full overflow-hidden rounded-full bg-[var(--hero-track)]"
          role="img"
          aria-label={`Distribuição de ${formatEur(total / 100)}: ${groups.map((g) => `${g.label} ${formatEur(g.cents / 100)}`).join(", ")}`}
        >
          {groups.map((g) => (
            <span key={g.label} style={{ width: `${total > 0 ? (g.cents / total) * 100 : 0}%`, backgroundColor: g.color }} />
          ))}
        </div>
        <ul className="mt-3 grid grid-cols-1 gap-x-4 gap-y-1.5 text-sm sm:grid-cols-2">
          {groups.map((g) => (
            <li key={g.label} className="flex items-center justify-between gap-3">
              <span className="flex min-w-0 items-center gap-2">
                <span aria-hidden="true" className="inline-block h-2.5 w-2.5 flex-none rounded-full" style={{ backgroundColor: g.color }} />
                <span className="truncate">{g.label}</span>
              </span>
              <span className="dash-num tabular-nums">{formatEur(g.cents / 100)}</span>
            </li>
          ))}
        </ul>
      </div>

      {hasDeficit && (
        <div role="alert" className="rounded-2xl border p-3 text-sm font-medium" style={{ background: "var(--danger-soft)", borderColor: "var(--danger-border)", color: "var(--danger-text)" }}>
          Falta {formatEur(plan.deficitCents / 100)} para cumprir as regras do mês. Aumente os rendimentos ou reduza as afetações.
        </div>
      )}

      <ul className="space-y-2">
        {lines.map((line) => {
          const editable = !readOnly && isEditable(line.key);
          const adjusted = line.ruleCents !== null && line.finalCents !== line.ruleCents;
          const id = `${baseId}-${line.key}`;
          const invalid = invalidKeys?.has(line.key) ?? false;
          return (
            <li key={line.key} className="card flex flex-wrap items-center justify-between gap-3 p-3">
              <div className="min-w-0">
                {editable ? (
                  <label htmlFor={id} className="block truncate text-sm font-medium">
                    {line.label}
                  </label>
                ) : (
                  <p className="truncate text-sm font-medium">{line.label}</p>
                )}
                <p className="text-xs text-[var(--foreground-muted)]">
                  {line.kind === "card_credit" ? "Cartão: por receber no goal, sem saldo disponível" : line.kind === "income" ? "Subsídio: entrada direta na conta conjunta" : line.kind === "transfer" ? "Transferência para a conta conjunta" : line.key === "remainder" ? "O que sobra do mês" : `Regra: ${formatEur((line.ruleCents ?? 0) / 100)}`}
                  {adjusted && (
                    <span className="ml-2 rounded-full px-2 py-0.5 text-[11px] font-semibold" style={{ background: "var(--accent-soft)", color: "var(--accent-strong)" }}>
                      ajustado
                    </span>
                  )}
                </p>
              </div>
              {editable ? (
                <div className="flex items-center gap-1">
                  <input
                    id={id}
                    className="input w-28 text-right tabular-nums"
                    type="text"
                    inputMode="decimal"
                    aria-invalid={invalid}
                    value={overrideText[line.key] ?? toInput(line.finalCents)}
                    onChange={(event) => onOverride(line.key, event.target.value)}
                  />
                  <span aria-hidden="true">€</span>
                </div>
              ) : (
                <p className="dash-num text-sm font-semibold tabular-nums">{formatEur(line.finalCents / 100)}</p>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
