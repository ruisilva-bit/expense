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

// ---------------------------------------------------------------------------
// create_transaction_v1 (SQL 17): SQLSTATE HF400/HF403/HF404 with a stable key as message.

export const RPC_ERROR_STATUS: Record<string, number> = { HF400: 400, HF403: 403, HF404: 404 };

/** Public messages per key: the same texts POST /api/transactions returned before T302. */
const CREATE_TRANSACTION_MESSAGES: Record<string, string> = {
  not_family_member: "Forbidden",
  source_account_not_found: "Source account not found.",
  source_account_wrong_family: "Source account is not in selected family.",
  destination_account_not_found: "Destination account not found.",
  destination_account_wrong_family: "Destination account is not in selected family.",
  assigned_member_not_in_family: "Assigned member does not belong to this family.",
  assigned_member_is_system: "System API users cannot be assigned to expenses or income entries.",
  expense_requires_member: "Expense requires at least one member assignment.",
  category_not_found: "Category not found.",
  category_wrong_family: "Category is not in selected family.",
  loan_required: "This category affects loan balance. Please select which loan to apply.",
  loan_not_found: "Loan not found.",
  loan_wrong_family: "Loan is not in selected family.",
  transfer_destination_required: "to_bank_account_id is required for transfers.",
  transfer_same_account: "Transfer accounts must be different.",
  invalid_payload: "Dados da transação inválidos.",
};

const GENERIC_BY_STATUS: Record<number, string> = {
  400: "Dados da transação inválidos.",
  403: "Forbidden",
  404: "Registo não encontrado.",
};

export type MappedRpcError =
  /** Expected business error: show `message` as is. */
  | { kind: "known"; status: number; message: string }
  /** The function is not installed yet (SQL 17 not applied). */
  | { kind: "missing_function"; status: 503; message: string }
  /** Anything else: log it and answer with a generic message (toErrorResponse). */
  | { kind: "unexpected"; status: number; message: string };

/**
 * Maps a create_transaction_v1 error to an HTTP status + public message.
 * `fallbackMessage` is the generic text for unexpected errors ("Failed to create transaction.").
 */
export function mapCreateTransactionRpcError(
  error: { code?: string | null; message?: string | null } | null | undefined,
  fallbackMessage: string,
): MappedRpcError {
  const code = typeof error?.code === "string" ? error.code : null;
  const key = (error?.message ?? "").trim();
  const status = code ? RPC_ERROR_STATUS[code] : undefined;
  if (status) {
    const message = CREATE_TRANSACTION_MESSAGES[key] ?? GENERIC_BY_STATUS[status];
    return { kind: "known", status, message };
  }
  const lower = key.toLowerCase();
  if (code === "PGRST202" || (lower.includes("create_transaction_v1") && lower.includes("schema cache"))) {
    return {
      kind: "missing_function",
      status: 503,
      message: "A criação atómica de transações ainda não está instalada. Nenhum valor foi alterado.",
    };
  }
  return { kind: "unexpected", status: 400, message: fallbackMessage };
}
