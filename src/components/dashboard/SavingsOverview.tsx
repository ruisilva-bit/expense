import Link from "next/link";
import { eurCents, numClass, useShowMore, type SavingsGoal } from "./shared";

export function SavingsOverview({ totalCents, goals }: { totalCents: number; goals: SavingsGoal[] }) {
  const { visible, toggle } = useShowMore(goals, 5);
  return (
    <section
      aria-labelledby="dash-poupancas"
      className="flex flex-col gap-3.5 rounded-[20px] border border-[var(--border)] bg-[var(--surface)] p-4 text-[var(--foreground)]"
    >
      <div>
        <h2 id="dash-poupancas" className="m-0 text-xs font-normal text-[var(--foreground-muted)]">
          Poupanças
        </h2>
        <p className={`m-0 mt-0.5 text-[28px] font-bold ${numClass}`}>{eurCents(totalCents)}</p>
      </div>
      {goals.length > 0 && totalCents > 0 && (
        <div className="flex h-3.5 gap-0.5 overflow-hidden rounded-full" role="img" aria-label="Divisão das poupanças">
          {goals.map((g) => (
            <div key={g.id} style={{ width: `${((g.cents / totalCents) * 100).toFixed(1)}%`, background: g.color }} />
          ))}
        </div>
      )}
      {goals.length > 0 ? (
        <ul className="m-0 grid list-none grid-cols-[repeat(auto-fill,minmax(min(100%,12rem),1fr))] gap-x-5 gap-y-2 p-0">
          {visible.map((g) => (
            <li key={g.id} className="flex min-w-0 items-center gap-2 text-xs">
              <span className="h-2.5 w-2.5 flex-none rounded-full" style={{ background: g.color }} aria-hidden="true" />
              <span className="min-w-0 flex-1 truncate text-[var(--foreground-soft)]">{g.name}</span>
              <span className={`font-semibold ${numClass}`}>{eurCents(g.cents)}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="m-0 text-sm text-[var(--foreground-muted)]">Ainda não há valores em poupanças.</p>
      )}
      {toggle}
      <Link href="/goals" className="mt-auto flex min-h-11 items-center text-[13px] font-semibold text-[var(--accent-strong)]">
        Ver poupanças
      </Link>
    </section>
  );
}
