/**
 * Pure helpers for the atomic balance RPCs (no "server-only" so they can be unit tested).
 */

export const BALANCE_NOT_FOUND_CODE = "P0002";

export class FinanceRpcError extends Error {
  readonly code: string | null;
  readonly notFound: boolean;
  readonly cause: unknown;

  constructor(message: string, code: string | null, cause?: unknown) {
    super(message);
    this.name = "FinanceRpcError";
    this.code = code;
    this.notFound = code === BALANCE_NOT_FOUND_CODE;
    this.cause = cause;
  }
}

export type RpcResult = { data: unknown; error: { code?: string | null; message?: string } | null };
export type RpcCaller = (fn: string, args: Record<string, unknown>) => PromiseLike<RpcResult>;

/** Rounds to cents so float noise (0.1 + 0.2) never reaches `numeric`. */
export const toCents = (value: number) => Math.round(value * 100) / 100;

export async function callDeltaRpc(
  rpc: RpcCaller,
  fn: "apply_account_balance_delta_v1" | "apply_loan_remaining_delta_v1",
  args: Record<string, unknown>,
): Promise<number> {
  const { data, error } = await rpc(fn, args);
  if (error) {
    const code = typeof error.code === "string" ? error.code : null;
    throw new FinanceRpcError(error.message ?? "RPC failed", code, error);
  }
  const value = Number(data);
  if (data === null || data === undefined || !Number.isFinite(value)) {
    throw new FinanceRpcError(`Unexpected RPC result from ${fn}`, null, data);
  }
  return value;
}
