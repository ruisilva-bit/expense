import "server-only";
import { supabaseAdmin } from "@/lib/supabase-admin";
import { toPublicError } from "@/lib/http/errors";
import { callDeltaRpc, FinanceRpcError, toCents, type RpcCaller } from "./rpc-errors";

const rpc: RpcCaller = (fn, args) =>
  (supabaseAdmin() as unknown as { rpc: RpcCaller }).rpc(fn, args);

/** Atomically does `balance = balance + delta`; returns the new balance. Throws FinanceRpcError (notFound => 404). */
export async function applyAccountBalanceDelta(accountId: string, delta: number): Promise<number> {
  return callDeltaRpc(rpc, "apply_account_balance_delta_v1", { p_account_id: accountId, p_delta: toCents(delta) });
}

/** Atomically does `remaining_amount = greatest(0, remaining_amount + delta)`; returns the new value. */
export async function applyLoanRemainingDelta(loanId: string, delta: number): Promise<number> {
  return callDeltaRpc(rpc, "apply_loan_remaining_delta_v1", { p_loan_id: loanId, p_delta: toCents(delta) });
}

export type DeltaResult = { ok: true } | { ok: false; error: string; notFound: boolean };

async function toResult(run: () => Promise<number>, notFoundMessage: string): Promise<DeltaResult> {
  try {
    await run();
    return { ok: true };
  } catch (error) {
    if (error instanceof FinanceRpcError && error.notFound) {
      return { ok: false, error: notFoundMessage, notFound: true };
    }
    return { ok: false, error: toPublicError(error), notFound: false };
  }
}

/** Result-style variant for routes: never throws; zero delta is a no-op. */
export async function tryApplyAccountBalanceDelta(accountId: string, delta: number): Promise<DeltaResult> {
  if (!delta) return { ok: true };
  return toResult(() => applyAccountBalanceDelta(accountId, delta), "Conta bancária não encontrada.");
}

export async function tryApplyLoanRemainingDelta(loanId: string, delta: number): Promise<DeltaResult> {
  if (!delta) return { ok: true };
  return toResult(() => applyLoanRemainingDelta(loanId, delta), "Empréstimo não encontrado.");
}

/** Status for a failed DeltaResult: 404 when the row does not exist, else 400. */
export const deltaFailureStatus = (result: { notFound: boolean }) => (result.notFound ? 404 : 400);
