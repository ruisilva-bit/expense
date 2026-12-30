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
  not_family_member: "Acesso negado.",
  source_account_not_found: "Conta de origem não encontrada.",
  source_account_wrong_family: "A conta de origem não pertence à família selecionada.",
  destination_account_not_found: "Conta de destino não encontrada.",
  destination_account_wrong_family: "A conta de destino não pertence à família selecionada.",
  assigned_member_not_in_family: "O membro atribuído não pertence a esta família.",
  assigned_member_is_system: "Os utilizadores de sistema da API não podem ser atribuídos a despesas ou receitas.",
  expense_requires_member: "A despesa exige pelo menos um membro atribuído.",
  category_not_found: "Categoria não encontrada.",
  category_wrong_family: "A categoria não pertence à família selecionada.",
  loan_required: "Esta categoria afeta o saldo de um empréstimo. Selecione o empréstimo a aplicar.",
  loan_not_found: "Empréstimo não encontrado.",
  loan_wrong_family: "O empréstimo não pertence à família selecionada.",
  transfer_destination_required: "A conta de destino é obrigatória numa transferência.",
  transfer_same_account: "As contas da transferência têm de ser diferentes.",
  invalid_payload: "Dados da transação inválidos.",
};

const GENERIC_BY_STATUS: Record<number, string> = {
  400: "Dados da transação inválidos.",
  403: "Acesso negado.",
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
 * `fallbackMessage` is the generic text for unexpected errors ("Não foi possível criar a transação.").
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
  not_family_member: "Acesso negado.",
  transaction_not_found: "Transação não encontrada.",
  account_not_found: "Conta bancária não encontrada.",
  goal_spend_not_deletable: "A atualização de despesas de poupanças ainda não está instalada.",
  goal_spend_loan_journal_required: "Esta despesa antiga não tem o registo necessário para repor o empréstimo com segurança.",
  goal_account_mismatch: "A despesa tem de permanecer na conta da própria poupança.",
  loan_not_found: "Empréstimo não encontrado.",
  loan_wrong_family: "O empréstimo não pertence a esta família.",
  transaction_changed: "Os dados da transação mudaram. Atualize a página e tente novamente.",
  account_access_denied: "Não tem acesso à conta desta poupança.",
  goal_not_found: "Poupança não encontrada.",
  goal_insufficient_funds: "A poupança não tem saldo suficiente para eliminar este movimento.",
  transfer_not_found: "Dados da transferência não encontrados.",
  transfer_wrong_family: "A transferência não pertence a esta família.",
  transfer_mismatch: "Os dados da transferência mudaram. Atualize a página e tente novamente.",
  invalid_payload: "Dados da transação inválidos.",
};

/** Maps a delete_transaction_v1 error to an HTTP status + public message. */
export function mapDeleteTransactionRpcError(error: RpcErrorLike): MappedRpcError {
  return mapHfRpcError(error, {
    fn: "delete_transaction_v1",
    messages: DELETE_TRANSACTION_MESSAGES,
    missingMessage: "A eliminação atómica de transações ainda não está instalada. Nenhum valor foi alterado.",
    fallbackMessage: "Não foi possível eliminar a transação.",
  });
}

// ---------------------------------------------------------------------------
// update_transaction_v1 (SQL 19): same SQLSTATE convention (+ HF409 for concurrent changes).

/** Public messages per key: the same texts PATCH /api/transactions returned before T304. */
const UPDATE_TRANSACTION_MESSAGES: Record<string, string> = {
  not_family_member: "Acesso negado.",
  transaction_not_found: "Transação não encontrada.",
  transaction_changed: "Os dados da transação mudaram. Atualize a página e tente novamente.",
  old_account_not_found: "Conta bancária não encontrada.",
  account_not_found: "Conta bancária não encontrada.",
  account_wrong_family: "A conta bancária não pertence a esta família.",
  goal_spend_not_editable: "A atualização de despesas de poupanças ainda não está instalada.",
  goal_spend_loan_journal_required: "Esta despesa antiga não tem o registo necessário para repor o empréstimo com segurança.",
  goal_account_mismatch: "A despesa tem de permanecer na conta da própria poupança.",
  account_access_denied: "Não tem acesso à conta desta poupança.",
  goal_not_found: "Poupança não encontrada.",
  goal_amount_required: "O montante é obrigatório.",
  goal_insufficient_funds: "A poupança não tem saldo suficiente para essa alteração.",
  assigned_member_not_in_family: "O membro atribuído não pertence a esta família.",
  assigned_member_is_system: "Os utilizadores de sistema da API não podem ser atribuídos a despesas ou receitas.",
  expense_requires_member: "A despesa exige pelo menos um membro atribuído.",
  transfer_type_change: "Não é possível converter uma transferência noutro tipo. Elimine-a e crie-a de novo.",
  transfer_not_found: "Dados da transferência não encontrados.",
  transfer_wrong_family: "A transferência não pertence a esta família.",
  transfer_mismatch: "Os dados da transferência mudaram. Atualize a página e tente novamente.",
  transfer_destination_required: "A conta de destino é obrigatória numa transferência.",
  transfer_same_account: "As contas da transferência têm de ser diferentes.",
  source_account_not_found: "Conta de origem não encontrada.",
  destination_account_not_found: "Conta de destino não encontrada.",
  transfer_accounts_wrong_family: "As contas da transferência têm de pertencer à mesma família.",
  category_not_found: "Categoria não encontrada.",
  category_wrong_family: "A categoria não pertence a esta família.",
  loan_required: "Esta categoria afeta o saldo de um empréstimo. Selecione o empréstimo a aplicar.",
  loan_not_found: "Empréstimo não encontrado.",
  loan_wrong_family: "O empréstimo não pertence a esta família.",
  invalid_payload: "Dados da transação inválidos.",
};

/**
 * Maps an update_transaction_v1 error to an HTTP status + public message.
 * `fallbackMessage` is the generic text for unexpected errors ("Não foi possível atualizar a transação.").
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
  not_family_member: "Acesso negado.",
  loan_not_found: "Empréstimo não encontrado.",
  loan_wrong_family: "O empréstimo não pertence a esta família.",
  account_not_found: "Conta bancária não encontrada.",
  account_wrong_family: "A conta bancária não pertence a esta família.",
  category_not_found: "Categoria não encontrada.",
  category_wrong_family: "A categoria não pertence a esta família.",
  amount_exceeds_remaining: "O pagamento excede o valor em dívida do empréstimo.",
  invalid_payload: "Dados do pagamento inválidos.",
};

/** Maps a record_loan_payment_v1 error to an HTTP status + public message. */
export function mapRecordLoanPaymentRpcError(error: RpcErrorLike): MappedRpcError {
  return mapHfRpcError(error, {
    fn: "record_loan_payment_v1",
    messages: RECORD_LOAN_PAYMENT_MESSAGES,
    missingMessage: "O registo atómico de pagamentos ainda não está instalado. Nenhum valor foi alterado.",
    fallbackMessage: "Não foi possível guardar o pagamento.",
  });
}

/** Public messages per key: the texts DELETE /api/loan-payments returned before T305 (+ HF409). */
const DELETE_LOAN_PAYMENT_MESSAGES: Record<string, string> = {
  not_family_member: "Acesso negado.",
  payment_not_found: "Pagamento não encontrado.",
  payment_changed: "Os dados do pagamento mudaram. Atualize a página e tente novamente.",
  payment_transaction_changed:
    "A transação deste pagamento foi alterada e não pode ser revertida aqui. Elimine-a primeiro nos Movimentos.",
  account_not_found: "Conta bancária não encontrada.",
  loan_not_found: "Empréstimo não encontrado.",
  loan_wrong_family: "O empréstimo não pertence a esta família.",
  invalid_payload: "Dados do pagamento inválidos.",
};

/** Maps a delete_loan_payment_v1 error to an HTTP status + public message. */
export function mapDeleteLoanPaymentRpcError(error: RpcErrorLike): MappedRpcError {
  return mapHfRpcError(error, {
    fn: "delete_loan_payment_v1",
    messages: DELETE_LOAN_PAYMENT_MESSAGES,
    missingMessage: "A eliminação atómica de pagamentos ainda não está instalada. Nenhum valor foi alterado.",
    fallbackMessage: "Não foi possível eliminar o pagamento.",
  });
}

// ---------------------------------------------------------------------------
// dashboard_totals_v1 (SQL 26, T604): read-only, no business errors. Missing → the dashboard falls back
// to the row-based totals; anything else is unexpected.

export function mapDashboardTotalsRpcError(error: RpcErrorLike): MappedRpcError {
  return mapHfRpcError(error, {
    fn: "dashboard_totals_v1",
    messages: {},
    missingMessage: "Os totais do painel calculados na base de dados ainda não estão instalados.",
    fallbackMessage: "Não foi possível calcular os totais do painel.",
  });
}

// ---------------------------------------------------------------------------
// confirm_monthly_close_v1 / void_monthly_close_v1 (SQL 28, T703): same SQLSTATE convention.

const MONTHLY_CLOSE_MESSAGES: Record<string, string> = {
  not_family_member: "Acesso negado.",
  invalid_month: "O mês do fecho é inválido.",
  invalid_lines: "As linhas do fecho são inválidas. Atualize a proposta e tente novamente.",
  lines_do_not_balance: "O total distribuído não corresponde aos rendimentos. Reveja os valores e tente novamente.",
  account_not_found: "Conta bancária não encontrada ou arquivada.",
  goal_not_found: "Poupança não encontrada.",
  close_not_found: "Fecho mensal não encontrado.",
  close_already_exists: "Este mês já foi fechado.",
  close_movements_changed:
    "Não é possível anular este fecho: alguns movimentos foram editados ou eliminados, ou uma poupança já não tem saldo suficiente para devolver a afetação original.",
  close_already_voided: "Este fecho já foi anulado.",
};

/** Maps a confirm_monthly_close_v1 error to an HTTP status + public message. */
export function mapConfirmMonthlyCloseRpcError(error: RpcErrorLike): MappedRpcError {
  return mapHfRpcError(error, {
    fn: "confirm_monthly_close_v1",
    messages: MONTHLY_CLOSE_MESSAGES,
    missingMessage: "O fecho mensal ainda não está instalado. Nenhum valor foi alterado.",
    fallbackMessage: "Não foi possível confirmar o fecho mensal.",
  });
}

/** Maps a void_monthly_close_v1 error to an HTTP status + public message. */
export function mapVoidMonthlyCloseRpcError(error: RpcErrorLike): MappedRpcError {
  return mapHfRpcError(error, {
    fn: "void_monthly_close_v1",
    messages: MONTHLY_CLOSE_MESSAGES,
    missingMessage: "A anulação do fecho mensal ainda não está instalada. Nenhum valor foi alterado.",
    fallbackMessage: "Não foi possível anular o fecho mensal.",
  });
}

/**
 * The stable key of a known monthly close error (HF4xx + a key we document), to answer as `code`
 * (docs/agent-api.md). Null for anything else.
 */
export function monthlyCloseRpcErrorCode(error: RpcErrorLike): string | null {
  const code = typeof error?.code === "string" ? error.code : null;
  const key = (error?.message ?? "").trim();
  if (!code || !RPC_ERROR_STATUS[code]) return null;
  return Object.prototype.hasOwnProperty.call(MONTHLY_CLOSE_MESSAGES, key) ? key : null;
}
