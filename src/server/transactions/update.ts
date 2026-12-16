import "server-only";
import { changedAccountIds } from "@/lib/account-filter";
import { ensureAccountsActive, ensureFamilyMember, getAccessibleAccountIds, getAccount, todayIsoDate } from "@/lib/api-auth";
import { supabaseAdmin } from "@/lib/supabase-admin";
import { TX_META_SELECT } from "@/lib/tx-meta";
import type { UpdateTransactionInput } from "@/lib/validation/transactions";
import type { RpcCaller } from "@/server/finance/rpc-errors";
import { resolveTransfer } from "./delete";
import { loadDefaultMember } from "./default-member-load";
import {
  buildGoalMovePatch,
  buildNormalPatch,
  buildTransferPatch,
  callUpdateTransactionRpc,
  checkExpenseMember,
  needsDefaultMemberOnUpdate,
  planTransactionUpdate,
  transferEditedSide,
  type ExistingTransactionRow,
  type TransferAccounts,
  type UpdatedTransaction,
  type UpdateTransactionPatch,
} from "./update-plan";

export type { UpdatedTransaction } from "./update-plan";

/** Expected failure: `message` is safe to show. `cause` (unexpected DB error) must be logged. */
export class UpdateTransactionError extends Error {
  readonly status: number;
  readonly cause: unknown;

  constructor(status: number, message: string, cause?: unknown) {
    super(message);
    this.name = "UpdateTransactionError";
    this.status = status;
    this.cause = cause;
  }
}

const rpc: RpcCaller = (fn, args) => (supabaseAdmin() as unknown as { rpc: RpcCaller }).rpc(fn, args);

// T403: + the SQL 21 metadata columns (read before the tags).
const ROW_COLUMNS = `id,family_id,bank_account_id,assigned_to,amount,type,category_id,description,date,created_at,${TX_META_SELECT}`;

type AccountProblem = "not_found" | "wrong_family" | "forbidden";

/**
 * Why an account the user cannot see is unusable. getAccessibleAccountIds only lists accounts of
 * the family, so an id outside it is missing, of another family, or hidden by account_members
 * (the old route answered 404 / 400 / 403 in that order).
 */
async function classifyAccount(accountId: string, familyId: string, accessible: readonly string[]): Promise<AccountProblem | null> {
  if (accessible.includes(accountId)) return null;
  const account = await getAccount(accountId);
  if (account.error || !account.data) return "not_found";
  if (account.data.family_id !== familyId) return "wrong_family";
  return "forbidden";
}

/**
 * Edits a transaction atomically (SQL 19, update_transaction_v1): normal (balance and loan
 * remaining_amount moved from the old effect to the new one), transfer (both sides, both balances,
 * transfers row) or goal reservation movement (balance and goal current_amount).
 * Account visibility (old AND new accounts) is checked here, before the RPC; families of the
 * accounts, category, loan, members and goal are checked again in SQL under lock.
 * The family is the transaction's own (the PATCH body has no familyId).
 * Throws UpdateTransactionError on failure.
 */
export async function updateTransaction(
  transactionId: string,
  rawInput: UpdateTransactionInput,
  ctx: { userId: string },
): Promise<UpdatedTransaction> {
  const { userId } = ctx;
  const admin = supabaseAdmin();

  const existingRes = await admin.from("transactions").select(ROW_COLUMNS).eq("id", transactionId).maybeSingle();
  if (existingRes.error || !existingRes.data) {
    throw new UpdateTransactionError(404, "Transação não encontrada.", existingRes.error ?? undefined);
  }
  const existing = existingRes.data as ExistingTransactionRow;
  const familyId = existing.family_id;

  const membership = await ensureFamilyMember(familyId, userId);
  if (!membership.ok) throw new UpdateTransactionError(membership.status, membership.error);

  const access = await getAccessibleAccountIds(familyId, userId, { membership: membership.membership });
  if (access.error || !access.accountIds) {
    throw new UpdateTransactionError(400, access.error ?? "Não foi possível carregar o acesso às contas.");
  }
  const accessible = access.accountIds;
  if (!accessible.includes(existing.bank_account_id)) {
    throw new UpdateTransactionError(403, "Não tem acesso a esta conta.");
  }

  const today = todayIsoDate();
  const plan = planTransactionUpdate(existing, rawInput);

  // An old expense without member (and a patch that names none): same default as on create.
  // Goal movements and transfers have no member, so they skip the lookup.
  let input = rawInput;
  if (plan.kind === "normal" && needsDefaultMemberOnUpdate(existing, rawInput)) {
    const loaded = await loadDefaultMember(familyId, input.bank_account_id ?? existing.bank_account_id, membership.membership);
    if (!loaded.ok) throw new UpdateTransactionError(400, loaded.error, loaded.cause);
    if (loaded.memberId) input = { ...rawInput, assigned_to: loaded.memberId };
  }

  let patch: UpdateTransactionPatch;

  if (plan.kind === "goal_spend") {
    throw new UpdateTransactionError(400, "Os movimentos de despesa de poupanças ainda não podem ser editados a partir dos Movimentos.");
  }

  if (plan.kind === "goal_move") {
    // The goal (existence + family through its account, N-01) is checked in SQL under lock.
    const built = buildGoalMovePatch(existing, input, { goalId: plan.goalId, moveType: plan.moveType, today });
    if (!built.ok) throw new UpdateTransactionError(built.status, built.error);
    await assertAccountUsable(built.patch.bank_account_id, familyId, accessible);
    await assertChangedAccountsActive(changedAccountIds([[existing.bank_account_id, built.patch.bank_account_id]]));
    patch = built.patch;
  } else {
    const memberCheck = checkExpenseMember(existing, input);
    if (!memberCheck.ok) throw new UpdateTransactionError(memberCheck.status, memberCheck.error);

    if (plan.kind === "transfer_type_change") {
      throw new UpdateTransactionError(
        400,
        "Não é possível converter uma transferência noutro tipo. Elimine-a e crie-a de novo.",
      );
    }

    if (plan.kind === "transfer") {
      const transferRes = await resolveTransfer(existing, plan.taggedTransfer?.id ?? null);
      if (transferRes.error || !transferRes.data) {
        throw new UpdateTransactionError(404, "Dados da transferência não encontrados.", transferRes.error ?? undefined);
      }
      const transfer = transferRes.data as TransferAccounts;
      if (transfer.family_id !== familyId) {
        throw new UpdateTransactionError(400, "A transferência não pertence a esta família.");
      }
      const editedSide = transferEditedSide(existing, transfer, plan.taggedTransfer?.side);
      const built = buildTransferPatch(existing, input, { transfer, editedSide, today });
      if (!built.ok) throw new UpdateTransactionError(built.status, built.error);

      const [sourceProblem, destProblem] = await Promise.all([
        classifyAccount(built.patch.source_account_id, familyId, accessible),
        classifyAccount(built.patch.dest_account_id, familyId, accessible),
      ]);
      if (sourceProblem === "not_found") throw new UpdateTransactionError(404, "Conta de origem não encontrada.");
      if (destProblem === "not_found") throw new UpdateTransactionError(404, "Conta de destino não encontrada.");
      if (sourceProblem === "wrong_family" || destProblem === "wrong_family") {
        throw new UpdateTransactionError(400, "As contas da transferência têm de pertencer à mesma família.");
      }
      if (sourceProblem || destProblem) {
        throw new UpdateTransactionError(403, "Não tem acesso a uma das contas da transferência.");
      }
      await assertChangedAccountsActive(
        changedAccountIds([
          [transfer.source_account_id, built.patch.source_account_id],
          [transfer.dest_account_id, built.patch.dest_account_id],
        ]),
      );
      patch = built.patch;
    } else {
      const built = buildNormalPatch(existing, input);
      if (!built.ok) throw new UpdateTransactionError(built.status, built.error);
      await assertAccountUsable(built.patch.bank_account_id, familyId, accessible);
      await assertChangedAccountsActive(changedAccountIds([[existing.bank_account_id, built.patch.bank_account_id]]));
      patch = built.patch;
    }
  }

  const outcome = await callUpdateTransactionRpc(rpc, { userId, familyId, transactionId, patch });
  if (!outcome.ok) throw new UpdateTransactionError(outcome.status, outcome.error, outcome.cause);
  return outcome.result;
}

async function assertAccountUsable(accountId: string, familyId: string, accessible: readonly string[]) {
  const problem = await classifyAccount(accountId, familyId, accessible);
  if (problem === "not_found") throw new UpdateTransactionError(404, "Conta bancária não encontrada.");
  if (problem === "wrong_family") throw new UpdateTransactionError(400, "A conta bancária não pertence a esta família.");
  if (problem === "forbidden") throw new UpdateTransactionError(403, "Não tem acesso a esta conta.");
}

async function assertChangedAccountsActive(ids: string[]) {
  const active = await ensureAccountsActive(ids);
  if (!active.ok) throw new UpdateTransactionError(active.status, active.error);
}
