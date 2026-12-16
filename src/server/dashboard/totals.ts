import "server-only";
import { supabaseAdmin } from "@/lib/supabase-admin";
import type { RpcCaller } from "@/server/finance/rpc-errors";
import { callDashboardTotalsRpc, type DashboardTotalsOutcome, type DashboardTotalsRange } from "./totals-rpc";

export type { DashboardTotalsOutcome, DashboardTotalsRange } from "./totals-rpc";

const rpc: RpcCaller = (fn, args) => (supabaseAdmin() as unknown as { rpc: RpcCaller }).rpc(fn, args);

/**
 * T604: period totals of the dashboard aggregated in SQL (dashboard_totals_v1, no 1000-row cap).
 * The caller has already checked the family membership and that `range.accountIds` are visible.
 */
export function getDashboardTotals(ctx: { familyId: string }, range: DashboardTotalsRange): Promise<DashboardTotalsOutcome> {
  return callDashboardTotalsRpc(rpc, ctx.familyId, range);
}
