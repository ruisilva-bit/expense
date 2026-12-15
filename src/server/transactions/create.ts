import "server-only";
import { ensureFamilyMember, getAccessibleAccountIds, todayIsoDate } from "@/lib/api-auth";
import { supabaseAdmin } from "@/lib/supabase-admin";
import type { CreateTransactionInput } from "@/lib/validation/transactions";
import type { RpcCaller } from "@/server/finance/rpc-errors";
import {
  buildCreateTransactionPayload,
  callCreateTransactionRpc,
  type CreatedTransaction,
} from "./payload";

export type { CreatedTransaction } from "./payload";

/** Expected failure: `message` is safe to show. `cause` (unexpected DB error) must be logged. */
export class CreateTransactionError extends Error {
  readonly status: number;
  readonly cause: unknown;

  constructor(status: number, message: string, cause?: unknown) {
    super(message);
    this.name = "CreateTransactionError";
    this.status = status;
    this.cause = cause;
  }
}

const rpc: RpcCaller = (fn, args) => (supabaseAdmin() as unknown as { rpc: RpcCaller }).rpc(fn, args);

/**
 * Creates a normal transaction or a transfer atomically (SQL 17, create_transaction_v1).
 * Account visibility stays in TypeScript; family/category/loan/member checks, inserts and
 * balance / remaining_amount deltas run in one database transaction.
 * Throws CreateTransactionError on failure.
 */
export async function createTransaction(
  input: CreateTransactionInput,
  ctx: { userId: string; familyId: string },
): Promise<CreatedTransaction> {
  const { userId, familyId } = ctx;

  const membership = await ensureFamilyMember(familyId, userId);
  if (!membership.ok) throw new CreateTransactionError(membership.status, membership.error);

  const access = await getAccessibleAccountIds(familyId, userId, { membership: membership.membership });
  if (access.error || !access.accountIds) {
    throw new CreateTransactionError(400, access.error ?? "Não foi possível carregar o acesso às contas.");
  }
  const accountIds = [input.bank_account_id];
  if (input.type === "transfer" && input.to_bank_account_id) accountIds.push(input.to_bank_account_id);
  for (const accountId of accountIds) {
    if (!access.accountIds.includes(accountId)) {
      throw new CreateTransactionError(403, "Não tem acesso a esta conta.");
    }
  }

  const built = buildCreateTransactionPayload(input, {
    date: input.date ?? todayIsoDate(),
    transferId: input.type === "transfer" ? crypto.randomUUID() : null,
  });
  if (!built.ok) throw new CreateTransactionError(built.status, built.error);

  const outcome = await callCreateTransactionRpc(rpc, { userId, familyId, payload: built.payload });
  if (!outcome.ok) throw new CreateTransactionError(outcome.status, outcome.error, outcome.cause);
  return outcome.result;
}
