/**
 * T708: the numbers of the dashboard for one month. Pure (no I/O, no "server-only"): shared by
 * /api/dashboard and the tests. Money in integer cents; months are `YYYY-MM-01`.
 *
 * - Spending: `type = expense` dated inside the calendar month. Transfers, goal allocate/release and
 *   rows without a valid amount do not count.
 * - Paid with savings: a goal "spend" (e.g. the annual car insurance paid from its goal) or an expense
 *   marked `paid_from_savings` (SQL 31: e.g. the land and car maintenance payments). It was saved in
 *   earlier months, so it does NOT count against the monthly fixed budget (spent, available, ring,
 *   per-account, "Por categoria", 6 months, analysis); it has its own total (savingsPaidCents) and
 *   breakdown by category (savingsByCategory).
 * - Income: by `reference_month`, falling back to the month of the date.
 */
import type { CloseAccountRule } from "./monthly-close";
import { effectiveTransactionMeta, type TransactionMetaSource } from "./tx-meta";

export type DashboardAccountKey = string /* accountId; the shared account is the default */ | "all";

export type DashboardTxRow = TransactionMetaSource & {
  id: string;
  amount: number | string | null;
  type: string | null;
  date: string | null;
  reference_month: string | null;
  bank_account_id: string | null;
  assigned_to: string | null;
  member_name: string | null;
  category_id: string | null;
  category_name: string | null;
  category_color: string | null;
  /** SQL 31: an ordinary expense paid with savings (not a goal movement). */
  paid_from_savings?: boolean | null;
};

export type CategorySlice = {
  categoryId: string | null;
  name: string;
  color: string | null;
  cents: number;
  /** Integer percentage 0-100 of its list (the list adds up to 100). */
  share: number;
};

export type MonthSummary = {
  /** Spending against the fixed budget (savings-paid excluded). */
  spentCents: number;
  fixedCents: number;
  availableCents: number;
  /** Expenses of the month paid with savings (goal "spend" or paid_from_savings), in the scope. */
  savingsPaidCents: number;
  /** Budget spending of the month by category (savings-paid excluded; shares add up to 100 over spentCents). */
  byCategory: CategorySlice[];
  /** Savings-paid spending of the month by category (shares add up to 100 over savingsPaidCents). */
  savingsByCategory: CategorySlice[];
  incomeByMember: { memberId: string; name: string; salaryCents: number; allowanceCents: number; otherCents: number }[];
  perAccount: { accountId: string; name: string; fixedCents: number; spentCents: number; availableCents: number }[];
};

const pad = (n: number) => String(n).padStart(2, "0");

/** `YYYY-MM-01` of an ISO date (or month). */
export const monthOf = (iso: string) => `${iso.slice(0, 7)}-01`;

/** `month` (YYYY-MM-01) plus `delta` months. */
export function addMonths(month: string, delta: number): string {
  const y = Number(month.slice(0, 4));
  const m = Number(month.slice(5, 7));
  const total = y * 12 + (m - 1) + delta;
  const ny = Math.floor(total / 12);
  return `${ny}-${pad(total - ny * 12 + 1)}-01`;
}

/** Last day (YYYY-MM-DD) of the month of `month`. */
export function monthEndOf(month: string): string {
  const y = Number(month.slice(0, 4));
  const m = Number(month.slice(5, 7));
  return `${month.slice(0, 7)}-${pad(new Date(Date.UTC(y, m, 0)).getUTCDate())}`;
}

/**
 * How far to load rows for `month`: one month past its end, so a close of `month` confirmed late
 * (incomes dated next month, reference_month = `month`) is still seen. Trim with keepUpToMonthEnd.
 */
export const incomeLoadEnd = (month: string) => monthEndOf(addMonths(month, 1));

/** Drops the rows loaded past `monthEnd`, except incomes (they are placed by incomeMonthOf). */
export function keepUpToMonthEnd(rows: DashboardTxRow[], monthEnd: string): DashboardTxRow[] {
  return rows.filter((r) => !r.date || r.date <= monthEnd || isIncomeRow(r));
}

/** Amount in cents, or null when missing / not a number / zero. */
export function toCents(amount: unknown): number | null {
  if (amount === null || amount === undefined || amount === "") return null;
  const value = Number(amount);
  if (!Number.isFinite(value)) return null;
  const cents = Math.round(value * 100);
  return cents === 0 ? null : cents;
}

/** An expense (goal spend included) that is not a transfer nor a goal allocate/release (any spending). */
export function isSpendingRow(row: DashboardTxRow): boolean {
  const meta = effectiveTransactionMeta(row);
  if (meta.goalMoveType === "allocate" || meta.goalMoveType === "release") return false;
  if (meta.goalMoveType === "spend") return toCents(row.amount) !== null;
  if ((row.type ?? "").toLowerCase() !== "expense") return false;
  if (meta.transferId) return false;
  return toCents(row.amount) !== null;
}

/**
 * Spending paid with savings (not counted against the monthly fixed budget): a goal "spend", or an
 * ordinary expense marked paid_from_savings (SQL 31).
 */
export const isSavingsPaidRow = (row: DashboardTxRow) =>
  isSpendingRow(row) && (effectiveTransactionMeta(row).goalMoveType === "spend" || row.paid_from_savings === true);

/** Spending that counts against the monthly fixed budget (savings-paid excluded). */
export const isBudgetSpendingRow = (row: DashboardTxRow) => isSpendingRow(row) && !isSavingsPaidRow(row);

export const isIncomeRow = (row: DashboardTxRow) =>
  (row.type ?? "").toLowerCase() === "income" && !effectiveTransactionMeta(row).transferId && toCents(row.amount) !== null;

/** Incomes dated on or after this day (without reference_month) belong to the next month (as SQL 27's back-fill). */
export const LATE_INCOME_DAY = 20;

/** The month an income belongs to: reference_month, else the month of its date (day >= 20 → next month). */
export function incomeMonthOf(row: Pick<DashboardTxRow, "date" | "reference_month">): string | null {
  if (row.reference_month) return monthOf(row.reference_month);
  if (!row.date) return null;
  const month = monthOf(row.date);
  return Number(row.date.slice(8, 10)) >= LATE_INCOME_DAY ? addMonths(month, 1) : month;
}

const norm = (value: string | null | undefined) => (value ?? "").trim().toLocaleLowerCase("pt-PT");
export type IncomeKind = "salary" | "allowance" | "other";
export function incomeKind(categoryName: string | null | undefined): IncomeKind {
  const name = norm(categoryName);
  if (name === "salário") return "salary";
  if (name === "subsídio de alimentação") return "allowance";
  return "other";
}

/** Integer percentages that add up to exactly 100 (largest remainder). */
export function sharesOf(values: number[]): number[] {
  const total = values.reduce((sum, v) => sum + v, 0);
  if (total <= 0) return values.map(() => 0);
  const raw = values.map((v) => (v / total) * 100);
  const floors = raw.map(Math.floor);
  let rest = 100 - floors.reduce((sum, v) => sum + v, 0);
  const order = raw.map((v, i) => ({ i, frac: v - Math.floor(v) })).sort((a, b) => b.frac - a.frac);
  for (const { i } of order) {
    if (rest <= 0) break;
    floors[i] += 1;
    rest -= 1;
  }
  return floors;
}

const inMonth = (date: string | null, month: string) => Boolean(date) && (date as string).slice(0, 7) === month.slice(0, 7);

/** Spending rows of `month` in the accounts of `scope`: budget spending, or every spending with includeSavings. */
export function spendingRowsOf(
  rows: DashboardTxRow[],
  accounts: CloseAccountRule[],
  month: string,
  scope: DashboardAccountKey,
  options: { includeSavings?: boolean } = {},
) {
  const ids = scope === "all" ? new Set(accounts.map((a) => a.accountId)) : new Set([scope]);
  const keep = options.includeSavings ? isSpendingRow : isBudgetSpendingRow;
  return rows.filter((r) => inMonth(r.date, month) && r.bank_account_id !== null && ids.has(r.bank_account_id) && keep(r));
}

export function fixedCentsOf(accounts: CloseAccountRule[], scope: DashboardAccountKey) {
  if (scope === "all") return accounts.reduce((sum, a) => sum + a.fixedCents, 0);
  return accounts.find((a) => a.accountId === scope)?.fixedCents ?? 0;
}

const sumCents = (rows: DashboardTxRow[]) => rows.reduce((sum, r) => sum + (toCents(r.amount) ?? 0), 0);

/**
 * Income per member of `month` (or of every month of a list; by reference month). Not filtered by account: the incomes are the
 * family's (they all land in the shared account); the caller passes only rows of active accounts.
 */
export function incomeByMemberOf(rows: DashboardTxRow[], month: string | string[]): MonthSummary["incomeByMember"] {
  const months = new Set((Array.isArray(month) ? month : [month]).map(monthOf));
  const byMember = new Map<string, MonthSummary["incomeByMember"][number]>();
  for (const r of rows) {
    const incomeMonth = isIncomeRow(r) ? incomeMonthOf(r) : null;
    if (!incomeMonth || !months.has(incomeMonth)) continue;
    const memberId = r.assigned_to ?? "";
    const entry = byMember.get(memberId) ?? {
      memberId,
      name: r.member_name ?? (memberId ? "Membro" : "Sem membro"),
      salaryCents: 0,
      allowanceCents: 0,
      otherCents: 0,
    };
    const cents = toCents(r.amount) ?? 0;
    const kind = incomeKind(r.category_name);
    if (kind === "salary") entry.salaryCents += cents;
    else if (kind === "allowance") entry.allowanceCents += cents;
    else entry.otherCents += cents;
    byMember.set(memberId, entry);
  }
  return Array.from(byMember.values()).sort((a, b) => a.name.localeCompare(b.name, "pt-PT"));
}

/** Rows grouped by category, largest first, with integer shares that add up to 100. */
export function categorySlices(rows: DashboardTxRow[]): CategorySlice[] {
  const byCat = new Map<string, Omit<CategorySlice, "share">>();
  for (const r of rows) {
    const key = r.category_id ?? "";
    const entry = byCat.get(key) ?? {
      categoryId: r.category_id,
      name: r.category_name ?? (effectiveTransactionMeta(r).goalMoveType === "spend" ? "Despesa da poupança" : "Sem categoria"),
      color: r.category_color ?? null,
      cents: 0,
    };
    entry.cents += toCents(r.amount) ?? 0;
    byCat.set(key, entry);
  }
  const cats = Array.from(byCat.values()).sort((a, b) => b.cents - a.cents || a.name.localeCompare(b.name, "pt-PT"));
  const shares = sharesOf(cats.map((c) => c.cents));
  return cats.map((c, i) => ({ ...c, share: shares[i] }));
}

export function summarizeMonth(
  rows: DashboardTxRow[],
  accounts: CloseAccountRule[],
  month: string,
  scope: DashboardAccountKey,
): MonthSummary {
  const allSpending = spendingRowsOf(rows, accounts, month, scope, { includeSavings: true });
  const fixedCents = fixedCentsOf(accounts, scope);

  const budgetRows = allSpending.filter((r) => !isSavingsPaidRow(r));
  const savingsRows = allSpending.filter(isSavingsPaidRow);
  const spentCents = sumCents(budgetRows);
  const savingsPaidCents = sumCents(savingsRows);

  const perAccount =
    scope === "all"
      ? accounts.map((a) => {
          const spent = sumCents(spendingRowsOf(rows, accounts, month, a.accountId));
          return { accountId: a.accountId, name: a.name, fixedCents: a.fixedCents, spentCents: spent, availableCents: a.fixedCents - spent };
        })
      : [];

  return {
    spentCents,
    fixedCents,
    availableCents: fixedCents - spentCents,
    savingsPaidCents,
    byCategory: categorySlices(budgetRows),
    savingsByCategory: categorySlices(savingsRows),
    incomeByMember: incomeByMemberOf(rows, month),
    perAccount,
  };
}

/** Budget spending per account (savings-paid excluded) and income per member for a list of periods (months or years). */
export type AnalysisPoint = { period: string; spend: Record<string, number>; income: Record<string, number> };

export function analysisSeries(
  rows: DashboardTxRow[],
  accounts: CloseAccountRule[],
  periods: string[],
  granularity: "month" | "year",
): AnalysisPoint[] {
  const keyOf = (iso: string) => (granularity === "month" ? monthOf(iso) : iso.slice(0, 4));
  const accountIds = new Set(accounts.map((a) => a.accountId));
  const points = new Map(periods.map((p) => [p, { period: p, spend: {} as Record<string, number>, income: {} as Record<string, number> }]));
  for (const r of rows) {
    if (r.bank_account_id && accountIds.has(r.bank_account_id) && r.date && isBudgetSpendingRow(r)) {
      const point = points.get(keyOf(r.date));
      if (point) point.spend[r.bank_account_id] = (point.spend[r.bank_account_id] ?? 0) + (toCents(r.amount) ?? 0);
    }
    const incomeMonth = isIncomeRow(r) ? incomeMonthOf(r) : null;
    if (incomeMonth) {
      const point = points.get(keyOf(incomeMonth));
      const member = r.assigned_to ?? "";
      if (point) point.income[member] = (point.income[member] ?? 0) + (toCents(r.amount) ?? 0);
    }
  }
  return periods.map((p) => points.get(p) as AnalysisPoint);
}
