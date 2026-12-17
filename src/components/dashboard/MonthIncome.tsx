import type { MonthSummary } from "@/lib/dashboard-month";
import { eurCents, figureClass, numClass, Panel, readableText, type DashboardAccountView } from "./shared";

const FALLBACK = ["#3D6BE0", "#E08418", "#5B5FD6", "#C0398A"];
const fmt = (cents: number) => eurCents(cents).replace(/\s?€$/, "");

export function MonthIncome({
  incomeByMember,
  accounts,
  title = "Entrou este mês",
  emptyText = "Ainda não há rendimentos com referência a este mês.",
}: {
  incomeByMember: MonthSummary["incomeByMember"];
  accounts: DashboardAccountView[];
  title?: string;
  emptyText?: string;
}) {
  const colorByMember = new Map(accounts.filter((a) => a.ownerMemberId).map((a) => [a.ownerMemberId as string, a.color]));
  const people = incomeByMember.map((m, i) => ({
    ...m,
    total: m.salaryCents + m.allowanceCents + m.otherCents,
    color: colorByMember.get(m.memberId) ?? FALLBACK[i % FALLBACK.length],
  }));
  const total = people.reduce((sum, p) => sum + p.total, 0);

  return (
    <Panel
      title={title}
      labelledBy="dash-entrou"
      aside={<span className={`text-xl font-bold ${figureClass}`}>{eurCents(total)}</span>}
    >
      {total > 0 ? (
        <>
          <div className="flex h-7 gap-0.5 overflow-hidden rounded-[10px]" role="img" aria-label="Divisão dos rendimentos por pessoa">
            {people
              .filter((p) => p.total > 0)
              .map((p) => (
                <div
                  key={p.memberId}
                  className="flex min-w-0 items-center overflow-hidden whitespace-nowrap pl-2.5 text-xs font-semibold"
                  style={{ width: `${((p.total / total) * 100).toFixed(1)}%`, background: p.color, color: readableText(p.color) }}
                >
                  {p.name}
                </div>
              ))}
          </div>
          <div className="grid grid-cols-2 gap-2.5 text-xs text-[var(--foreground-muted)]">
            {people.map((p) => (
              <div key={p.memberId}>
                <p className={`m-0 text-base font-bold text-[var(--foreground)] ${numClass}`}>{eurCents(p.total)}</p>
                <p className="m-0">{p.name}</p>
                <p className="m-0">
                  salário {fmt(p.salaryCents)} · subsídio {fmt(p.allowanceCents)}
                  {p.otherCents > 0 ? ` · outros ${fmt(p.otherCents)}` : ""}
                </p>
              </div>
            ))}
          </div>
        </>
      ) : (
        <p className="m-0 text-sm text-[var(--foreground-muted)]">{emptyText}</p>
      )}
    </Panel>
  );
}
