/**
 * T604: what the dashboard counts as income / expense / transfer for its period totals.
 *
 * Pure (no I/O, no "server-only"): shared by /api/dashboard (row mapping + fallback while SQL 26 is not
 * applied) and the tests. `rowBasedDashboardTotals` IS the reference the SQL function
 * `dashboard_totals_v1` (supabase/sql/26_dashboard_totals_v1.sql) reproduces; the parity is asserted on
 * the same fixture by src/lib/dashboard-totals.test.ts and supabase/tests/48_dashboard_totals_test.sql.
 */
import {
  addFinancialTransaction,
  createEmptyFinancialTotals,
  type FinancialGoalMoveType,
  type FinancialTotals,
} from "./financial-totals";
import { matchesMemberFilter } from "./member-tags";
import {
  inferTransferSideFromDescription,
  normalizeTransactionType,
  transferSideFromType,
  type TransferLookup,
} from "./transaction-balance";
import { stripSystemTags } from "./transaction-export";
import { effectiveTransactionMeta, type TransactionMetaSource } from "./tx-meta";

export type DashboardTotalsRow = TransactionMetaSource & {
  amount: number | string | null;
  type: string | null;
  description: string | null;
  bank_account_id: string | null;
  assigned_to: string | null;
  date?: string | null;
};

export type DashboardRowClassification = {
  type: "income" | "expense" | "transfer";
  transfer_side: "source" | "dest" | null;
  goal_move_type: FinancialGoalMoveType | null;
};

/**
 * Type / transfer side / goal movement of a stored row, exactly as /api/dashboard returns them:
 * a goal allocate/release is a "transfer" without side; otherwise the side comes from the legacy type
 * (transfer_in/out), the metadata (column, then tag), the transfers row, then the description.
 */
export function classifyDashboardRow(
  row: DashboardTotalsRow,
  transferById: ReadonlyMap<string, TransferLookup>
): DashboardRowClassification {
  const meta = effectiveTransactionMeta(row);
  const goalMove = meta.goalMove;
  const isGoalTransfer = Boolean(goalMove && goalMove.moveType !== "spend");
  const type = isGoalTransfer ? "transfer" : normalizeTransactionType(row.type);
  let side = transferSideFromType(row.type) ?? (meta.transferId ? meta.transferSide : null);
  if (!side && meta.transferId) {
    const transfer = transferById.get(meta.transferId);
    if (transfer) {
      if (row.bank_account_id === transfer.sourceAccountId) side = "source";
      if (row.bank_account_id === transfer.destAccountId) side = "dest";
    }
  }
  if (!side) side = inferTransferSideFromDescription(row.description);
  return {
    type,
    transfer_side: isGoalTransfer ? null : side,
    goal_move_type: goalMove?.moveType ?? null,
  };
}

/**
 * The dashboard totals computed from rows (the pre-T604 path): member filter, classification, then
 * src/lib/financial-totals.ts on the description without system tags (as the client did).
 */
export function rowBasedDashboardTotals(
  rows: readonly DashboardTotalsRow[],
  opts: { transferById: ReadonlyMap<string, TransferLookup>; memberIds?: string[] }
): FinancialTotals {
  const memberIds = opts.memberIds ?? [];
  return rows.reduce((totals, row) => {
    if (!matchesMemberFilter(row.assigned_to, row.description, memberIds)) return totals;
    const classification = classifyDashboardRow(row, opts.transferById);
    return addFinancialTransaction(totals, {
      amount: row.amount,
      ...classification,
      description: stripSystemTags(row.description),
    });
  }, createEmptyFinancialTotals());
}

export type DashboardMonthTotals = FinancialTotals & { month: string };
export type DashboardTotals = FinancialTotals & { byMonth: DashboardMonthTotals[] };

const num = (value: unknown) => {
  const parsed = Number(value ?? 0);
  return Number.isFinite(parsed) ? parsed : 0;
};

const totalsFromJson = (value: Record<string, unknown>): FinancialTotals => ({
  income: num(value.income),
  spent: num(value.spent),
  accountTransferOut: num(value.account_transfer_out),
  accountTransferIn: num(value.account_transfer_in),
  goalTransferOut: num(value.goal_transfer_out),
  goalTransferIn: num(value.goal_transfer_in),
});

/** The jsonb of dashboard_totals_v1 → DashboardTotals; null when the shape is not the expected one. */
export function parseDashboardTotals(data: unknown): DashboardTotals | null {
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const record = data as Record<string, unknown>;
  if (!("income" in record) || !("spent" in record)) return null;
  const byMonth = Array.isArray(record.by_month) ? record.by_month : [];
  return {
    ...totalsFromJson(record),
    byMonth: byMonth
      .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === "object")
      .map((item) => ({ month: String(item.month ?? ""), ...totalsFromJson(item) })),
  };
}
