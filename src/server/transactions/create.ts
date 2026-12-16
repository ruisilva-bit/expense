import "server-only";
import { ensureAccountsActive, ensureFamilyMember, getAccessibleAccountIds, todayIsoDate } from "@/lib/api-auth";
import { supabaseAdmin } from "@/lib/supabase-admin";
import type { CreateTransactionInput } from "@/lib/validation/transactions";
import type { RpcCaller } from "@/server/finance/rpc-errors";
import { needsDefaultMember } from "./default-member";
import { setPaidFromSavings } from "./savings-flag";
import { loadDefaultMember } from "./default-member-load";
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

async function defaultMemberFor(familyId: string, accountId: string, requester: { id: string; kind?: "human" | "system" | null }) {
  const loaded = await loadDefaultMember(familyId, accountId, requester);
  if (!loaded.ok) throw new CreateTransactionError(400, loaded.error, loaded.cause);
  return loaded.memberId;
}

/** Fills `assigned_to` for an income/expense without members; explicit members are kept as sent. */
function withDefaultMember(input: CreateTransactionInput, memberId: string | null): CreateTransactionInput {
  return memberId && needsDefaultMember(input) ? { ...input, assigned_to: memberId } : input;
}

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

  const active = await ensureAccountsActive(accountIds);
  if (!active.ok) throw new CreateTransactionError(active.status, active.error);

  const defaultMember = needsDefaultMember(input)
    ? await defaultMemberFor(familyId, input.bank_account_id, membership.membership)
    : null;
  const built = buildCreateTransactionPayload(withDefaultMember(input, defaultMember), {
    date: input.date ?? todayIsoDate(),
    transferId: input.type === "transfer" ? crypto.randomUUID() : null,
  });
  if (!built.ok) throw new CreateTransactionError(built.status, built.error);

  const outcome = await callCreateTransactionRpc(rpc, { userId, familyId, payload: built.payload });
  if (!outcome.ok) throw new CreateTransactionError(outcome.status, outcome.error, outcome.cause);
  return withSavingsFlag(outcome.result, input, familyId);
}

/**
 * SQL 31: create_transaction_v1 does not know paid_from_savings, so a marked expense gets it in a
 * follow-up update (same request, scoped by id and family; metadata only). The transaction already
 * exists at that point: a failure here is reported as `warning` (never as an error, so the client
 * does not retry and duplicate it).
 */
async function withSavingsFlag(result: CreatedTransaction, input: CreateTransactionInput, familyId: string): Promise<CreatedTransaction> {
  if (input.type !== "expense" || input.paid_from_savings !== true) {
    return { ...result, transaction: { ...result.transaction, paid_from_savings: false } };
  }
  const saved = await setPaidFromSavings(result.transaction.id, familyId, true);
  if (!saved.ok) {
    console.error("paid_from_savings after create_transaction_v1 failed", saved.cause);
    return {
      ...result,
      transaction: { ...result.transaction, paid_from_savings: false },
      warning: "A transação foi criada, mas não foi possível marcá-la como paga com poupanças. Edite-a para tentar de novo.",
    };
  }
  return { ...result, transaction: { ...result.transaction, paid_from_savings: true } };
}

export type BatchCreateOutcome = { ok: true; result: CreatedTransaction } | { ok: false; status: number; error: string; cause?: unknown };

/**
 * T605 (CSV import): creates many NORMAL transactions on ONE account, each through create_transaction_v1
 * (one atomic DB transaction per row, balance delta included). Membership and account visibility are
 * checked once for the whole batch (same rules as createTransaction); then every row is built and sent
 * exactly as POST /api/transactions does. A failing row does not stop the others: the outcome array
 * has one entry per input, in order. Throws CreateTransactionError only for the batch-level checks.
 */
export async function createTransactionsBatch(
  inputs: CreateTransactionInput[],
  ctx: { userId: string; familyId: string; bankAccountId: string },
  opts: { concurrency?: number } = {},
): Promise<BatchCreateOutcome[]> {
  const { userId, familyId, bankAccountId } = ctx;

  const membership = await ensureFamilyMember(familyId, userId);
  if (!membership.ok) throw new CreateTransactionError(membership.status, membership.error);
  const access = await getAccessibleAccountIds(familyId, userId, { membership: membership.membership });
  if (access.error || !access.accountIds) {
    throw new CreateTransactionError(400, access.error ?? "Não foi possível carregar o acesso às contas.");
  }
  if (!access.accountIds.includes(bankAccountId)) throw new CreateTransactionError(403, "Não tem acesso a esta conta.");
  const active = await ensureAccountsActive([bankAccountId]);
  if (!active.ok) throw new CreateTransactionError(active.status, active.error);
  const defaultMember = inputs.some(needsDefaultMember)
    ? await defaultMemberFor(familyId, bankAccountId, membership.membership)
    : null;

  const createOne = async (input: CreateTransactionInput): Promise<BatchCreateOutcome> => {
    if (input.type === "transfer" || input.bank_account_id !== bankAccountId || input.familyId !== familyId) {
      return { ok: false, status: 400, error: "Dados da transação inválidos." };
    }
    const built = buildCreateTransactionPayload(withDefaultMember(input, defaultMember), { date: input.date ?? todayIsoDate(), transferId: null });
    if (!built.ok) return { ok: false, status: built.status, error: built.error };
    try {
      const outcome = await callCreateTransactionRpc(rpc, { userId, familyId, payload: built.payload });
      return outcome.ok ? { ok: true, result: await withSavingsFlag(outcome.result, input, familyId) } : outcome;
    } catch (error) {
      return { ok: false, status: 500, error: "Não foi possível criar a transação.", cause: error };
    }
  };

  const concurrency = Math.max(1, Math.min(opts.concurrency ?? 4, 8));
  const outcomes: BatchCreateOutcome[] = new Array(inputs.length);
  let next = 0;
  const worker = async () => {
    while (next < inputs.length) {
      const index = next;
      next += 1;
      outcomes[index] = await createOne(inputs[index]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, inputs.length) }, worker));
  return outcomes;
}
