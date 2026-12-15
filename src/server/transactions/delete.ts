import "server-only";
import { asNumber, ensureFamilyMember, getAccessibleAccountIds } from "@/lib/api-auth";
import { supabaseAdmin } from "@/lib/supabase-admin";
import { TX_META_SELECT } from "@/lib/tx-meta";
import type { RpcCaller } from "@/server/finance/rpc-errors";
import {
  callDeleteTransactionRpc,
  checkTransferForDelete,
  planTransactionDelete,
  type DeletableTransactionRow,
  type TransferRef,
} from "./delete-plan";

/** Expected failure: `message` is safe to show. `cause` (unexpected DB error) must be logged. */
export class DeleteTransactionError extends Error {
  readonly status: number;
  readonly cause: unknown;

  constructor(status: number, message: string, cause?: unknown) {
    super(message);
    this.name = "DeleteTransactionError";
    this.status = status;
    this.cause = cause;
  }
}

const rpc: RpcCaller = (fn, args) => (supabaseAdmin() as unknown as { rpc: RpcCaller }).rpc(fn, args);

const TRANSFER_COLUMNS = "id,family_id,source_account_id,dest_account_id";

/** The transfers row for this transaction: by its [transfer:<id>] tag, else the legacy match (also used by PATCH). */
export async function resolveTransfer(row: DeletableTransactionRow, taggedTransferId: string | null) {
  const admin = supabaseAdmin();
  if (taggedTransferId) {
    return admin.from("transfers").select(TRANSFER_COLUMNS).eq("id", taggedTransferId).maybeSingle();
  }
  // Same lookup as findLegacyTransfer in the route (untagged legacy transfer rows).
  if (!row.date) return { data: null, error: null };
  return admin
    .from("transfers")
    .select(TRANSFER_COLUMNS)
    .eq("family_id", row.family_id)
    .eq("source_account_id", row.bank_account_id)
    .eq("amount", asNumber(row.amount))
    .eq("date", row.date)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
}

/**
 * Deletes a transaction atomically (SQL 18, delete_transaction_v1): normal (balance and, for
 * loan expenses, remaining_amount), transfer (both sides, both balances, transfers row) or goal
 * reservation movement (balance and goal current_amount). Account visibility is checked here,
 * before the RPC; the family of the transaction (and of the goal) is checked again in SQL.
 * The family is the transaction's own (the DELETE body only carries transactionId).
 * Throws DeleteTransactionError on failure.
 */
export async function deleteTransaction(transactionId: string, ctx: { userId: string }): Promise<void> {
  const { userId } = ctx;
  const admin = supabaseAdmin();

  const existingRes = await admin
    .from("transactions")
    .select(`id,family_id,bank_account_id,amount,type,description,date,${TX_META_SELECT}`)
    .eq("id", transactionId)
    .maybeSingle();
  if (existingRes.error || !existingRes.data) {
    throw new DeleteTransactionError(404, "Transação não encontrada.", existingRes.error ?? undefined);
  }
  const row = existingRes.data as DeletableTransactionRow;
  const familyId = row.family_id;

  const membership = await ensureFamilyMember(familyId, userId);
  if (!membership.ok) throw new DeleteTransactionError(membership.status, membership.error);

  const access = await getAccessibleAccountIds(familyId, userId, { membership: membership.membership });
  if (access.error || !access.accountIds) {
    throw new DeleteTransactionError(400, access.error ?? "Não foi possível carregar o acesso às contas.");
  }
  if (!access.accountIds.includes(row.bank_account_id)) {
    throw new DeleteTransactionError(403, "Não tem acesso a esta conta.");
  }

  const plan = planTransactionDelete(row);
  if (plan.kind === "goal_spend") {
    throw new DeleteTransactionError(400, "Os movimentos de despesa de poupanças ainda não podem ser eliminados a partir dos Movimentos.");
  }

  let transferId: string | null = null;
  if (plan.kind === "transfer") {
    const transferRes = await resolveTransfer(row, plan.taggedTransferId);
    if (transferRes.error || !transferRes.data) {
      throw new DeleteTransactionError(404, "Dados da transferência não encontrados.", transferRes.error ?? undefined);
    }
    const transfer = transferRes.data as TransferRef;
    const check = checkTransferForDelete(transfer, familyId, access.accountIds);
    if (!check.ok) throw new DeleteTransactionError(check.status, check.error);
    transferId = transfer.id;
  }

  const outcome = await callDeleteTransactionRpc(rpc, { userId, familyId, transactionId, transferId });
  if (!outcome.ok) throw new DeleteTransactionError(outcome.status, outcome.error, outcome.cause);
}
