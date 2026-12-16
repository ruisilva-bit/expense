/**
 * The dashboard over a period of whole months (one month, or the 12 months of a calendar year).
 * Pure (no I/O, no "server-only"): shared by /api/dashboard?period=year and the tests. Same rules as
 * dashboard-month.ts: budget spending by date (savings-paid apart), income by reference month, money
 * in integer cents, months `YYYY-MM-01`. The fixed budget of a period is the monthly fixed amount
 * times the number of months (a year: fixed x 12).
 */
import {
  addMonths,
  categorySlices,
  fixedCentsOf,
  incomeByMemberOf,
  incomeLoadEnd,
  isBudgetSpendingRow,
  isSavingsPaidRow,
  isSpendingRow,
  monthEndOf,
  toCents,
  type DashboardAccountKey,
  type DashboardTxRow,
  type MonthSummary,
} from "./dashboard-month";
import type { CloseAccountRule } from "./monthly-close";

export type DashboardPeriod = "month" | "year";

/** A calendar year as `YYYY`. */
export const isYear = (value: string | null | undefined): value is string => Boolean(value && /^\d{4}$/.test(value));

/** The 12 months (`YYYY-MM-01`) of `year`. */
export const yearMonths = (year: string): string[] => Array.from({ length: 12 }, (_, i) => addMonths(`${year}-01-01`, i));

/**
 * Rows to load for `year`: from December before (incomes dated late in December belong to January)
 * to the end of January after (a close of December confirmed late dates its incomes in January).
 * Trim to `periodEnd` with keepUpToMonthEnd (incomes past it are placed by incomeMonthOf).
 */
export function yearLoadRange(year: string) {
  return { from: addMonths(`${year}-01-01`, -1), to: incomeLoadEnd(`${year}-12-01`), periodEnd: monthEndOf(`${year}-12-01`) };
}

const sumCents = (rows: DashboardTxRow[]) => rows.reduce((sum, r) => sum + (toCents(r.amount) ?? 0), 0);

function periodSpendingRows(rows: DashboardTxRow[], ids: Set<string>, months: Set<string>) {
  return rows.filter(
    (r) => r.date !== null && months.has(r.date.slice(0, 7)) && r.bank_account_id !== null && ids.has(r.bank_account_id) && isSpendingRow(r)
  );
}

const scopeIds = (accounts: CloseAccountRule[], scope: DashboardAccountKey) =>
  scope === "all" ? new Set(accounts.map((a) => a.accountId)) : new Set([scope]);

/** summarizeMonth over several months: fixed = monthly fixed x months; one month gives the same result. */
export function summarizePeriod(
  rows: DashboardTxRow[],
  accounts: CloseAccountRule[],
  months: string[],
  scope: DashboardAccountKey,
): MonthSummary {
  const monthKeys = new Set(months.map((m) => m.slice(0, 7)));
  const n = monthKeys.size;
  const allSpending = periodSpendingRows(rows, scopeIds(accounts, scope), monthKeys);
  const fixedCents = fixedCentsOf(accounts, scope) * n;
  const budgetRows = allSpending.filter((r) => !isSavingsPaidRow(r));
  const savingsRows = allSpending.filter(isSavingsPaidRow);
  const spentCents = sumCents(budgetRows);

  const perAccount =
    scope === "all"
      ? accounts.map((a) => {
          const spent = sumCents(budgetRows.filter((r) => r.bank_account_id === a.accountId));
          const fixed = a.fixedCents * n;
          return { accountId: a.accountId, name: a.name, fixedCents: fixed, spentCents: spent, availableCents: fixed - spent };
        })
      : [];

  return {
    spentCents,
    fixedCents,
    availableCents: fixedCents - spentCents,
    savingsPaidCents: sumCents(savingsRows),
    byCategory: categorySlices(budgetRows),
    savingsByCategory: categorySlices(savingsRows),
    incomeByMember: incomeByMemberOf(rows, months),
    perAccount,
  };
}

/** The calendar year `year` (`YYYY`): spending dated in the year vs fixed x 12, income by reference month. */
export const summarizeYear = (rows: DashboardTxRow[], accounts: CloseAccountRule[], year: string, scope: DashboardAccountKey) =>
  summarizePeriod(rows, accounts, yearMonths(year), scope);

/** Budget spending (savings-paid excluded) per month of the scope, each with the monthly fixed amount. */
export function monthlySpendSeries(
  rows: DashboardTxRow[],
  accounts: CloseAccountRule[],
  months: string[],
  scope: DashboardAccountKey,
): { month: string; spentCents: number; fixedCents: number }[] {
  const ids = scopeIds(accounts, scope);
  const fixedCents = fixedCentsOf(accounts, scope);
  const byMonth = new Map<string, number>();
  for (const r of rows) {
    if (!r.date || !r.bank_account_id || !ids.has(r.bank_account_id) || !isBudgetSpendingRow(r)) continue;
    const key = r.date.slice(0, 7);
    byMonth.set(key, (byMonth.get(key) ?? 0) + (toCents(r.amount) ?? 0));
  }
  return months.map((month) => ({ month, spentCents: byMonth.get(month.slice(0, 7)) ?? 0, fixedCents }));
}

export type PaceStat = { label: string; cents?: number; count?: number };

/**
 * The pace figures shown beside the ring when one account is selected. Month view: average per day
 * (days elapsed in the current month) and, for the current month, what can still be spent per day
 * (today included). Year view: average per month and, for the current year, what is left per month
 * (current month included). Never negative; past periods use their whole length.
 */
export function paceStats(input: {
  period: DashboardPeriod;
  /** Month view: YYYY-MM-01; year view: YYYY. */
  key: string;
  today: string;
  spentCents: number;
  availableCents: number;
  hasFixed: boolean;
}): PaceStat[] {
  const { period, key, today, spentCents, availableCents, hasFixed } = input;
  const left = Math.max(0, availableCents);
  if (period === "month") {
    const days = Number(monthEndOf(key).slice(8, 10));
    const current = today.slice(0, 7) === key.slice(0, 7);
    const elapsed = current ? Number(today.slice(8, 10)) : days;
    const stats: PaceStat[] = [{ label: "Média por dia", cents: Math.round(spentCents / Math.max(1, elapsed)) }];
    if (current && hasFixed) {
      const daysLeft = days - elapsed + 1;
      stats.push({ label: "Pode gastar por dia", cents: Math.floor(left / daysLeft) });
      stats.push({ label: "Dias até ao fim do mês", count: daysLeft });
    }
    return stats;
  }
  const current = today.slice(0, 4) === key;
  const elapsed = current ? Number(today.slice(5, 7)) : 12;
  const stats: PaceStat[] = [{ label: "Média por mês", cents: Math.round(spentCents / Math.max(1, elapsed)) }];
  if (current && hasFixed) {
    const monthsLeft = 12 - elapsed + 1;
    stats.push({ label: "Pode gastar por mês", cents: Math.floor(left / monthsLeft) });
    stats.push({ label: "Meses até ao fim do ano", count: monthsLeft });
  }
  return stats;
}
