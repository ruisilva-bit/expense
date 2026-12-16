/**
 * T604: pure helpers for dashboard_totals_v1 (SQL 26). No "server-only" so they can be unit tested with a
 * simulated RPC; the server wrapper is ./totals.ts.
 */
import { parseDashboardTotals, type DashboardTotals } from "../../lib/dashboard-totals";
import { mapDashboardTotalsRpcError, type RpcCaller } from "../finance/rpc-errors";

export type DashboardTotalsRange = {
  /** Inclusive ISO dates; null = open bound. */
  from: string | null;
  to: string | null;
  /** The accounts in scope (already checked to be visible to the user). */
  accountIds: string[];
  /** Member filter of the dashboard; empty = everyone. */
  memberIds: string[];
};

export type DashboardTotalsOutcome =
  | { kind: "ok"; totals: DashboardTotals }
  /** SQL 26 not applied yet (PGRST202): the caller uses the row-based totals. */
  | { kind: "missing" }
  | { kind: "error"; status: number; message: string; cause: unknown };

const EMPTY: DashboardTotals = {
  income: 0,
  spent: 0,
  accountTransferOut: 0,
  accountTransferIn: 0,
  goalTransferOut: 0,
  goalTransferIn: 0,
  byMonth: [],
};

export function buildDashboardTotalsArgs(familyId: string, range: DashboardTotalsRange) {
  return {
    p_family_id: familyId,
    p_account_ids: range.accountIds,
    p_from: range.from,
    p_to: range.to,
    p_member_ids: range.memberIds.length ? range.memberIds : null,
  };
}

export async function callDashboardTotalsRpc(
  rpc: RpcCaller,
  familyId: string,
  range: DashboardTotalsRange
): Promise<DashboardTotalsOutcome> {
  if (!range.accountIds.length) return { kind: "ok", totals: { ...EMPTY, byMonth: [] } };
  const { data, error } = await rpc("dashboard_totals_v1", buildDashboardTotalsArgs(familyId, range));
  if (error) {
    const mapped = mapDashboardTotalsRpcError(error);
    if (mapped.kind === "missing_function") return { kind: "missing" };
    return { kind: "error", status: mapped.status, message: mapped.message, cause: error };
  }
  const totals = parseDashboardTotals(data);
  if (!totals) {
    return { kind: "error", status: 500, message: "Não foi possível calcular os totais do painel.", cause: data };
  }
  return { kind: "ok", totals };
}
