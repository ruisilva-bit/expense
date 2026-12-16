/**
 * Income history per person for the monthly close screen (and GET /api/monthly-close/income-history).
 * Pure (no I/O). Money in integer cents; months are `YYYY-MM-01`.
 *
 * - Only incomes count (`type = income`, not a transfer, amount ≠ 0) — see isIncomeRow.
 * - Each income belongs to incomeMonthOf: reference_month, else the month of its date (day ≥ 20 → next month).
 * - Split by incomeKind: "Salário" / "Subsídio de alimentação" / everything else.
 */
import { addMonths, incomeKind, incomeMonthOf, isIncomeRow, monthOf, toCents, type DashboardTxRow } from "./dashboard-month";

export type IncomeSplit = { salaryCents: number; allowanceCents: number; otherCents: number; totalCents: number };
export type IncomeHistoryPerson = {
  memberId: string | null;
  name: string;
  months: Array<{ month: string } & IncomeSplit>;
  years: Array<{ year: string } & IncomeSplit>;
};
export type IncomeHistory = {
  /** Last month of the window (inclusive). */
  month: string;
  /** The `monthsCount` months ending at `month`, oldest first. */
  months: string[];
  /** Years with any income, plus the year of `month`, newest first. */
  years: string[];
  people: IncomeHistoryPerson[];
};

const emptySplit = (): IncomeSplit => ({ salaryCents: 0, allowanceCents: 0, otherCents: 0, totalCents: 0 });

function addTo(split: IncomeSplit, kind: ReturnType<typeof incomeKind>, cents: number) {
  if (kind === "salary") split.salaryCents += cents;
  else if (kind === "allowance") split.allowanceCents += cents;
  else split.otherCents += cents;
  split.totalCents += cents;
}

/**
 * `people` are listed first, in the given order, even without incomes. Any other member found in the
 * rows gets its own entry (by `member_name`); incomes without a member go to "Sem membro".
 */
export function buildIncomeHistory(
  rows: DashboardTxRow[],
  people: ReadonlyArray<{ memberId: string; name: string }>,
  month: string,
  monthsCount = 12,
): IncomeHistory {
  const last = monthOf(month);
  const months = Array.from({ length: monthsCount }, (_, i) => addMonths(last, i - (monthsCount - 1)));
  const monthSet = new Set(months);
  const yearSet = new Set<string>([last.slice(0, 4)]);

  type Acc = { memberId: string | null; name: string; months: Map<string, IncomeSplit>; years: Map<string, IncomeSplit> };
  const byKey = new Map<string, Acc>();
  const ensure = (memberId: string | null, name: string) => {
    const key = memberId ?? "";
    let acc = byKey.get(key);
    if (!acc) {
      acc = { memberId, name, months: new Map(), years: new Map() };
      byKey.set(key, acc);
    }
    return acc;
  };
  for (const p of people) ensure(p.memberId, p.name);

  for (const r of rows) {
    if (!isIncomeRow(r)) continue;
    const incomeMonth = incomeMonthOf(r);
    const cents = toCents(r.amount);
    if (!incomeMonth || cents === null) continue;
    const acc = ensure(r.assigned_to, r.assigned_to ? (r.member_name ?? "Membro") : "Sem membro");
    const kind = incomeKind(r.category_name);
    const year = incomeMonth.slice(0, 4);
    yearSet.add(year);
    if (monthSet.has(incomeMonth)) {
      const split = acc.months.get(incomeMonth) ?? emptySplit();
      addTo(split, kind, cents);
      acc.months.set(incomeMonth, split);
    }
    const ySplit = acc.years.get(year) ?? emptySplit();
    addTo(ySplit, kind, cents);
    acc.years.set(year, ySplit);
  }

  const years = Array.from(yearSet).sort().reverse();
  return {
    month: last,
    months,
    years,
    people: Array.from(byKey.values()).map((acc) => ({
      memberId: acc.memberId,
      name: acc.name,
      months: months.map((m) => ({ month: m, ...(acc.months.get(m) ?? emptySplit()) })),
      years: years.map((y) => ({ year: y, ...(acc.years.get(y) ?? emptySplit()) })),
    })),
  };
}
