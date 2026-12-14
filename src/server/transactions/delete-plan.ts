/**
 * Pure helpers for delete_transaction_v1 (SQL 18). No "server-only" so they can be unit tested.
 *
 * The branch chosen here mirrors the SQL function (goal movement first, then transfer, then
 * normal) so the route can do in TypeScript the checks that need account visibility before the
 * RPC: access to both transfer accounts and the transfer id resolution (tag or legacy lookup).
 */
import { effectiveTransactionMeta, type TransactionMetaSource } from "../../lib/tx-meta";
import { mapDeleteTransactionRpcError, type RpcCaller } from "../finance/rpc-errors";

const TRANSFER_TAG_REGEX = /\[transfer:([0-9a-fA-F-]{36})(?::(source|dest))?\]/;

export type DeletableTransactionRow = TransactionMetaSource & {
  id: string;
  family_id: string;
  bank_account_id: string;
  amount: number | string | null;
  type: string | null;
  description: string | null;
  date: string | null;
};

export type DeletePlan =
  | { kind: "goal_move"; goalId: string; moveType: "allocate" | "release" }
  | { kind: "goal_spend"; goalId: string }
  | { kind: "transfer"; taggedTransferId: string | null }
  | { kind: "normal" };

/** Same as normalizeType in the route: transfer, transfer_in and transfer_out are transfers. */
export const isTransferType = (type: string | null | undefined) =>
  type === "transfer" || type === "transfer_in" || type === "transfer_out";

export const extractTransferTagId = (description: string | null | undefined) =>
  description?.match(TRANSFER_TAG_REGEX)?.[1] ?? null;

/** Which branch DELETE takes for this row (same order as before T303 and as SQL 18). */
export function planTransactionDelete(
  row: Pick<DeletableTransactionRow, "type" | "description"> & TransactionMetaSource,
): DeletePlan {
  // T403: columns first, tags as fallback.
  const meta = effectiveTransactionMeta(row);
  const goalMove = meta.goalMove;
  if (goalMove) {
    if (goalMove.moveType === "spend") return { kind: "goal_spend", goalId: goalMove.goalId };
    return { kind: "goal_move", goalId: goalMove.goalId, moveType: goalMove.moveType };
  }
  if (isTransferType(row.type)) return { kind: "transfer", taggedTransferId: meta.transferId };
  return { kind: "normal" };
}

export type TransferRef = { id: string; family_id: string; source_account_id: string; dest_account_id: string };

export type CheckResult = { ok: true } | { ok: false; status: number; error: string };

/** Family and visibility checks the old DELETE did on the transfers row (same order and messages). */
export function checkTransferForDelete(
  transfer: TransferRef,
  familyId: string,
  accessibleAccountIds: readonly string[],
): CheckResult {
  if (transfer.family_id !== familyId) {
    return { ok: false, status: 400, error: "Transfer does not belong to this family." };
  }
  if (
    !accessibleAccountIds.includes(transfer.source_account_id) ||
    !accessibleAccountIds.includes(transfer.dest_account_id)
  ) {
    return { ok: false, status: 403, error: "You do not have access to one of the transfer accounts." };
  }
  return { ok: true };
}

export type DeleteRpcOutcome = { ok: true } | { ok: false; status: number; error: string; cause?: unknown };

/**
 * Calls delete_transaction_v1 through an injected `rpc` and maps the outcome.
 * `cause` is set for unexpected errors so the caller logs them (toErrorResponse).
 */
export async function callDeleteTransactionRpc(
  rpc: RpcCaller,
  args: { userId: string; familyId: string; transactionId: string; transferId: string | null },
): Promise<DeleteRpcOutcome> {
  const { error } = await rpc("delete_transaction_v1", {
    p_user_id: args.userId,
    p_family_id: args.familyId,
    p_transaction_id: args.transactionId,
    p_transfer_id: args.transferId,
  });
  if (!error) return { ok: true };
  const mapped = mapDeleteTransactionRpcError(error);
  if (mapped.kind === "known") return { ok: false, status: mapped.status, error: mapped.message };
  return { ok: false, status: mapped.status, error: mapped.message, cause: error };
}
