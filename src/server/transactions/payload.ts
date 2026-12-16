/**
 * Pure builders for create_transaction_v1 (SQL 17). No "server-only" so they can be unit tested.
 *
 * The descriptions and system tags are built here, exactly as POST /api/transactions built them
 * before T302; the SQL function only picks/joins them (single space) and adds the transfer
 * fallback text ("Transfer to <dest>" / "Transfer from <source>"), which needs the account names.
 */
import { withMemberIdsTag } from "../../lib/member-tags";
import type { CreateTransactionInput } from "../../lib/validation/transactions";
import { mapCreateTransactionRpcError, toCents, type RpcCaller } from "../finance/rpc-errors";

export type TransferSide = "source" | "dest";

export const formatLoanTag = (loanId: string) => `[loan:${loanId}]`;

export const formatTransferTag = (transferId: string, side?: TransferSide) =>
  side ? `[transfer:${transferId}:${side}]` : `[transfer:${transferId}]`;

export type CreateTransactionRpcPayload = {
  kind: "normal" | "transfer";
  type: "income" | "expense" | "transfer";
  bank_account_id: string;
  to_bank_account_id: string | null;
  amount: number;
  date: string;
  /** Plain description (reserved tags stripped); stored on the `transfers` row. */
  description: string | null;
  /** Description with the [members:…] tag; base of every `transactions.description`. */
  tagged_description: string | null;
  /** Effective assignee: assigned_to, else the first member id. */
  assigned_to: string | null;
  /** Validated (family + not system) by the SQL function, in this order after assigned_to. */
  member_ids: string[];
  category_id: string | null;
  loan_id: string | null;
  /** Appended by SQL only when the category affects_loan (expense with a loan). */
  loan_tag: string | null;
  transfer_id: string | null;
  transfer_source_tag: string | null;
  transfer_dest_tag: string | null;
};

export type BuildPayloadResult =
  | { ok: true; payload: CreateTransactionRpcPayload }
  | { ok: false; status: 400; error: string };

/**
 * Builds the RPC payload from the zod-parsed body (T202).
 * `date` is the already-resolved date (body date or today); `transferId` is required for transfers.
 */
export function buildCreateTransactionPayload(
  input: CreateTransactionInput,
  opts: { date: string; transferId?: string | null },
): BuildPayloadResult {
  const type = input.type;
  const bankAccountId = input.bank_account_id;
  const toBankAccountId = input.to_bank_account_id ?? null;
  const assignedTo = input.assigned_to ?? null;
  const memberIds = Array.from(new Set((input.member_ids ?? []).map((value) => String(value).trim()).filter(Boolean)));
  const description = input.description ?? null;
  const loanId = input.loan_id ?? null;

  const effectiveAssignedTo = assignedTo || memberIds[0] || null;
  const taggedDescription = withMemberIdsTag(
    description,
    memberIds.length ? memberIds : effectiveAssignedTo ? [effectiveAssignedTo] : [],
  );

  if (type === "expense" && !effectiveAssignedTo) {
    return { ok: false, status: 400, error: "A despesa exige pelo menos um membro atribuído." };
  }

  const isTransfer = type === "transfer";
  let transferId: string | null = null;
  if (isTransfer) {
    if (!toBankAccountId) {
      return { ok: false, status: 400, error: "A conta de destino é obrigatória numa transferência." };
    }
    if (toBankAccountId === bankAccountId) {
      return { ok: false, status: 400, error: "As contas da transferência têm de ser diferentes." };
    }
    if (!opts.transferId) throw new Error("transferId is required for transfers.");
    transferId = opts.transferId;
  }

  return {
    ok: true,
    payload: {
      kind: isTransfer ? "transfer" : "normal",
      type,
      bank_account_id: bankAccountId,
      to_bank_account_id: isTransfer ? toBankAccountId : null,
      amount: toCents(Math.abs(input.amount)),
      date: opts.date.slice(0, 10),
      description,
      tagged_description: taggedDescription,
      assigned_to: effectiveAssignedTo,
      member_ids: memberIds,
      category_id: input.category_id ?? null,
      loan_id: loanId,
      loan_tag: type === "expense" && loanId ? formatLoanTag(loanId) : null,
      transfer_id: transferId,
      transfer_source_tag: transferId ? formatTransferTag(transferId, "source") : null,
      transfer_dest_tag: transferId ? formatTransferTag(transferId, "dest") : null,
    },
  };
}


/** Row shape the POST has always returned (same columns as its old `.select(...)`). */
export type CreatedTransactionRow = {
  id: string;
  family_id: string;
  bank_account_id: string;
  assigned_to: string | null;
  amount: number | string | null;
  type: string | null;
  category_id: string | null;
  description: string | null;
  date: string | null;
  created_at: string | null;
  /** SQL 31: set by the route after the RPC (the RPCs do not know the column). */
  paid_from_savings?: boolean;
};

export type CreatedTransaction = (
  | { transaction: CreatedTransactionRow }
  | { transaction: CreatedTransactionRow; transactions: CreatedTransactionRow[]; transfer_id: string }
) & { /** SQL 31: set when the row was saved but its paid_from_savings mark could not be. */ warning?: string };

const isRow = (value: unknown): value is CreatedTransactionRow =>
  Boolean(value) && typeof value === "object" && typeof (value as { id?: unknown }).id === "string";

/** Validates the jsonb returned by create_transaction_v1; null when it is not the expected shape. */
export function parseCreateTransactionResult(data: unknown, kind: "normal" | "transfer"): CreatedTransaction | null {
  const raw = (Array.isArray(data) ? data[0] : data) as Record<string, unknown> | null | undefined;
  if (!raw || typeof raw !== "object" || !isRow(raw.transaction)) return null;
  if (kind === "normal") return { transaction: raw.transaction };
  const transactions = raw.transactions;
  if (!Array.isArray(transactions) || transactions.length < 2 || !transactions.every(isRow)) return null;
  if (typeof raw.transfer_id !== "string") return null;
  return { transaction: raw.transaction, transactions, transfer_id: raw.transfer_id };
}

export type CreateRpcOutcome =
  | { ok: true; result: CreatedTransaction }
  | { ok: false; status: number; error: string; cause?: unknown };

/**
 * Calls create_transaction_v1 through an injected `rpc` and maps the outcome.
 * `cause` is set for unexpected errors so the caller logs them (toErrorResponse).
 */
export async function callCreateTransactionRpc(
  rpc: RpcCaller,
  args: { userId: string; familyId: string; payload: CreateTransactionRpcPayload },
): Promise<CreateRpcOutcome> {
  const fallback = args.payload.kind === "transfer" ? "Não foi possível criar a transferência." : "Não foi possível criar a transação.";
  const { data, error } = await rpc("create_transaction_v1", {
    p_user_id: args.userId,
    p_family_id: args.familyId,
    p_payload: args.payload,
  });
  if (error) {
    const mapped = mapCreateTransactionRpcError(error, fallback);
    if (mapped.kind === "known") return { ok: false, status: mapped.status, error: mapped.message };
    return { ok: false, status: mapped.status, error: mapped.message, cause: error };
  }
  const result = parseCreateTransactionResult(data, args.payload.kind);
  if (!result) {
    return { ok: false, status: 500, error: fallback, cause: new Error("Unexpected create_transaction_v1 result") };
  }
  return { ok: true, result };
}
