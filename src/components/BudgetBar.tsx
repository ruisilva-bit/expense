import { budgetProgress } from "@/lib/budget-progress";
import { formatEur } from "@/lib/format";

const FILL_BY_LEVEL = {
  ok: "bg-emerald-600 dark:bg-emerald-400",
  warn: "bg-amber-500 dark:bg-amber-400",
  over: "bg-rose-600 dark:bg-rose-400",
} as const;

const TEXT_BY_LEVEL = {
  ok: "text-slate-600 dark:text-slate-300",
  warn: "text-amber-700 dark:text-amber-300",
  over: "text-rose-700 dark:text-rose-300",
} as const;

const STATUS_BY_LEVEL = { ok: "", warn: " · perto do limite", over: " · orçamento ultrapassado" } as const;

type BudgetBarProps = {
  /** Accessible name of the bar (e.g. "Orçamento de Alimentação"). */
  label: string;
  spent: number;
  budget: number;
  className?: string;
};

/** Spend against a monthly budget: accessible progress bar + "X € de Y €" text (warn >= 80 %, over >= 100 %). */
export function BudgetBar({ label, spent, budget, className = "" }: BudgetBarProps) {
  const { pct, level } = budgetProgress(spent, budget);
  const shown = Math.min(pct, 100);
  const text = `${formatEur(spent)} de ${formatEur(budget)}`;
  return (
    <div className={`space-y-1 ${className}`}>
      <div
        className="h-2 w-full overflow-hidden rounded-full bg-slate-300 dark:bg-slate-700/70"
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(shown)}
        aria-valuetext={`${text} (${Math.round(pct)}%)${STATUS_BY_LEVEL[level]}`}
      >
        <div className={`h-full rounded-full transition-all ${FILL_BY_LEVEL[level]}`} style={{ width: `${shown}%` }} />
      </div>
      <p className={`text-xs ${TEXT_BY_LEVEL[level]}`}>
        {text} ({Math.round(pct)}%){STATUS_BY_LEVEL[level]}
      </p>
    </div>
  );
}
