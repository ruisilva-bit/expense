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

export const RPC_ERROR_STATUS: Record<string, number> = { HF400: 400, HF403: 403, HF404: 404, HF409: 409 };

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
  409: "Os dados mudaram. Atualize a página e tente novamente.",
};

export type MappedRpcError =
  /** Expected business error: show `message` as is. */
  | { kind: "known"; status: number; message: string }
  /** The function is not installed yet (its SQL file was not applied). */
  | { kind: "missing_function"; status: 503; message: string }
  /** Anything else: log it and answer with a generic message (toErrorResponse). */
  | { kind: "unexpected"; status: number; message: string };

type RpcErrorLike = { code?: string | null; message?: string | null } | null | undefined;

function mapHfRpcError(
  error: RpcErrorLike,
  opts: { fn: string; messages: Record<string, string>; missingMessage: string; fallbackMessage: string },
): MappedRpcError {
  const code = typeof error?.code === "string" ? error.code : null;
  const key = (error?.message ?? "").trim();
  const status = code ? RPC_ERROR_STATUS[code] : undefined;
  if (status) {
    const message = opts.messages[key] ?? GENERIC_BY_STATUS[status];
    return { kind: "known", status, message };
  }
  const lower = key.toLowerCase();
  if (code === "PGRST202" || (lower.includes(opts.fn) && lower.includes("schema cache"))) {
    return { kind: "missing_function", status: 503, message: opts.missingMessage };
  }
  return { kind: "unexpected", status: 400, message: opts.fallbackMessage };
}

/**
 * Maps a create_transaction_v1 error to an HTTP status + public message.
 * `fallbackMessage` is the generic text for unexpected errors ("Failed to create transaction.").
 */
export function mapCreateTransactionRpcError(error: RpcErrorLike, fallbackMessage: string): MappedRpcError {
  return mapHfRpcError(error, {
    fn: "create_transaction_v1",
    messages: CREATE_TRANSACTION_MESSAGES,
    missingMessage: "A criação atómica de transações ainda não está instalada. Nenhum valor foi alterado.",
    fallbackMessage,
  });
}

// ---------------------------------------------------------------------------
// delete_transaction_v1 (SQL 18): same SQLSTATE convention.

/** Public messages per key: the same texts DELETE /api/transactions returned before T303. */
const DELETE_TRANSACTION_MESSAGES: Record<string, string> = {
  not_family_member: "Forbidden",
  transaction_not_found: "Transaction not found.",
  account_not_found: "Conta bancária não encontrada.",
  goal_spend_not_deletable: "Goal spend movements are not deletable from Activity yet.",
  goal_not_found: "Goal not found.",
  goal_insufficient_funds: "O goal não tem saldo suficiente para apagar este movimento.",
  transfer_not_found: "Transfer metadata not found.",
  transfer_wrong_family: "Transfer does not belong to this family.",
  transfer_mismatch: "Os dados da transferência mudaram. Atualize a página e tente novamente.",
  invalid_payload: "Dados da transação inválidos.",
};

/** Maps a delete_transaction_v1 error to an HTTP status + public message. */
export function mapDeleteTransactionRpcError(error: RpcErrorLike): MappedRpcError {
  return mapHfRpcError(error, {
    fn: "delete_transaction_v1",
    messages: DELETE_TRANSACTION_MESSAGES,
    missingMessage: "A eliminação atómica de transações ainda não está instalada. Nenhum valor foi alterado.",
    fallbackMessage: "Failed to delete transaction.",
  });
}

// ---------------------------------------------------------------------------
// update_transaction_v1 (SQL 19): same SQLSTATE convention (+ HF409 for concurrent changes).

/** Public messages per key: the same texts PATCH /api/transactions returned before T304. */
const UPDATE_TRANSACTION_MESSAGES: Record<string, string> = {
  not_family_member: "Forbidden",
  transaction_not_found: "Transaction not found.",
  transaction_changed: "Os dados da transação mudaram. Atualize a página e tente novamente.",
  old_account_not_found: "Conta bancária não encontrada.",
  account_not_found: "Bank account not found.",
  account_wrong_family: "Bank account does not belong to this family.",
  goal_spend_not_editable: "Goal spend movements are not editable from Activity yet.",
  goal_not_found: "Goal not found.",
  goal_amount_required: "Amount is required.",
  goal_insufficient_funds: "O goal não tem saldo suficiente para essa alteração.",
  assigned_member_not_in_family: "Assigned member does not belong to this family.",
  assigned_member_is_system: "System API users cannot be assigned to expenses or income entries.",
  expense_requires_member: "Expense requires at least one member assignment.",
  transfer_type_change: "Changing a transfer into another type is not supported. Delete and recreate it.",
  transfer_not_found: "Transfer metadata not found.",
  transfer_wrong_family: "Transfer does not belong to this family.",
  transfer_mismatch: "Os dados da transferência mudaram. Atualize a página e tente novamente.",
  transfer_destination_required: "Destination account is required for transfer.",
  transfer_same_account: "Transfer accounts must be different.",
  source_account_not_found: "Source account not found.",
  destination_account_not_found: "Destination account not found.",
  transfer_accounts_wrong_family: "Transfer accounts must belong to the same family.",
  category_not_found: "Category not found.",
  category_wrong_family: "Category does not belong to this family.",
  loan_required: "This category affects loan balance. Please select which loan to apply.",
  loan_not_found: "Loan not found.",
  loan_wrong_family: "Loan does not belong to this family.",
  invalid_payload: "Dados da transação inválidos.",
};

/**
 * Maps an update_transaction_v1 error to an HTTP status + public message.
 * `fallbackMessage` is the generic text for unexpected errors ("Failed to update transaction.").
 */
export function mapUpdateTransactionRpcError(error: RpcErrorLike, fallbackMessage: string): MappedRpcError {
  return mapHfRpcError(error, {
    fn: "update_transaction_v1",
    messages: UPDATE_TRANSACTION_MESSAGES,
    missingMessage: "A edição atómica de transações ainda não está instalada. Nenhum valor foi alterado.",
    fallbackMessage,
  });
}

// ---------------------------------------------------------------------------
// record_loan_payment_v1 / delete_loan_payment_v1 (SQL 20): same SQLSTATE convention.

/** Public messages per key: the texts POST /api/loan-payments returned before T305 (+ new rule). */
const RECORD_LOAN_PAYMENT_MESSAGES: Record<string, string> = {
  not_family_member: "Forbidden",
  loan_not_found: "Loan not found.",
  loan_wrong_family: "Loan does not belong to this family.",
  account_not_found: "Bank account not found.",
  account_wrong_family: "Bank account does not belong to this family.",
  category_not_found: "Category not found.",
  category_wrong_family: "Category does not belong to this family.",
  amount_exceeds_remaining: "O pagamento excede o valor em dívida do empréstimo.",
  invalid_payload: "Dados do pagamento inválidos.",
};

/** Maps a record_loan_payment_v1 error to an HTTP status + public message. */
export function mapRecordLoanPaymentRpcError(error: RpcErrorLike): MappedRpcError {
  return mapHfRpcError(error, {
    fn: "record_loan_payment_v1",
    messages: RECORD_LOAN_PAYMENT_MESSAGES,
    missingMessage: "O registo atómico de pagamentos ainda não está instalado. Nenhum valor foi alterado.",
    fallbackMessage: "Failed to save payment.",
  });
}

/** Public messages per key: the texts DELETE /api/loan-payments returned before T305 (+ HF409). */
const DELETE_LOAN_PAYMENT_MESSAGES: Record<string, string> = {
  not_family_member: "Forbidden",
  payment_not_found: "Payment not found.",
  payment_changed: "Os dados do pagamento mudaram. Atualize a página e tente novamente.",
  payment_transaction_changed:
    "A transação deste pagamento foi alterada e não pode ser revertida aqui. Apague-a primeiro na Atividade.",
  account_not_found: "Conta bancária não encontrada.",
  loan_not_found: "Loan not found.",
  loan_wrong_family: "Loan does not belong to this family.",
  invalid_payload: "Dados do pagamento inválidos.",
};

/** Maps a delete_loan_payment_v1 error to an HTTP status + public message. */
export function mapDeleteLoanPaymentRpcError(error: RpcErrorLike): MappedRpcError {
  return mapHfRpcError(error, {
    fn: "delete_loan_payment_v1",
    messages: DELETE_LOAN_PAYMENT_MESSAGES,
    missingMessage: "A eliminação atómica de pagamentos ainda não está instalada. Nenhum valor foi alterado.",
    fallbackMessage: "Failed to delete payment.",
  });
}
