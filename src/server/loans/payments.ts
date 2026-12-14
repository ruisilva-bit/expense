import "server-only";
import { ensureFamilyMember, getAccessibleAccountIds, todayIsoDate } from "@/lib/api-auth";
import { supabaseAdmin } from "@/lib/supabase-admin";
import type { CreateLoanPaymentInput } from "@/lib/validation/loan-payments";
import type { RpcCaller } from "@/server/finance/rpc-errors";
import {
  buildRecordLoanPaymentArgs,
  callDeleteLoanPaymentRpc,
  callRecordLoanPaymentRpc,
  isMissingLoanBankAccountColumnError,
  loanAccountIdOf,
  type LoanAccountRef,
  type RecordedLoanPayment,
} from "./payment-rpc";

export type { RecordedLoanPayment } from "./payment-rpc";

/** Expected failure: `message` is safe to show. `cause` (unexpected DB error) must be logged. */
export class LoanPaymentError extends Error {
  readonly status: number;
  readonly cause: unknown;

  constructor(status: number, message: string, cause?: unknown) {
    super(message);
    this.name = "LoanPaymentError";
    this.status = status;
    this.cause = cause;
  }
}

const rpc: RpcCaller = (fn, args) => (supabaseAdmin() as unknown as { rpc: RpcCaller }).rpc(fn, args);

async function getLoanAccountRef(loanId: string): Promise<{ data: LoanAccountRef; error: unknown }> {
  const admin = supabaseAdmin();
  const res = await admin.from("loans").select("account_id,bank_account_id").eq("id", loanId).maybeSingle();
  if (res.error && isMissingLoanBankAccountColumnError(res.error.message)) {
    const fallback = await admin.from("loans").select("account_id").eq("id", loanId).maybeSingle();
    const row = fallback.data as { account_id?: string | null } | null;
    return { data: row ? { account_id: row.account_id ?? null, bank_account_id: null } : null, error: fallback.error };
  }
  return { data: res.data as LoanAccountRef, error: res.error };
}

/** Loan → family, membership and the account ids this user can see (same checks/messages as before T305). */
async function loadLoanContext(loanId: string, userId: string) {
  const admin = supabaseAdmin();
  const loanRes = await admin.from("loans").select("id,family_id").eq("id", loanId).maybeSingle();
  if (loanRes.error || !loanRes.data) {
    throw new LoanPaymentError(404, "Loan not found.", loanRes.error ?? undefined);
  }
  const familyId = (loanRes.data.family_id as string | null) ?? null;
  if (!familyId) throw new LoanPaymentError(400, "Loan is missing family_id.");

  const membership = await ensureFamilyMember(familyId, userId);
  if (!membership.ok) throw new LoanPaymentError(membership.status, membership.error);

  const access = await getAccessibleAccountIds(familyId, userId, { membership: membership.membership });
  if (access.error || !access.accountIds) {
    throw new LoanPaymentError(400, access.error ?? "Failed to load account access.");
  }

  const loanAccountRes = await getLoanAccountRef(loanId);
  if (loanAccountRes.error) {
    throw new LoanPaymentError(400, "Failed to load loan account.", loanAccountRes.error);
  }
  return { familyId, accountIds: access.accountIds, loanAccountId: loanAccountIdOf(loanAccountRes.data) };
}

/**
 * Records a loan payment atomically (SQL 20, record_loan_payment_v1): payment, remaining_amount
 * and — when an account is given — the expense transaction and its balance, in one DB transaction.
 * Account visibility stays here; family/loan/account/category checks and amount <= remaining run
 * in SQL. Throws LoanPaymentError on failure.
 */
export async function recordLoanPayment(
  input: CreateLoanPaymentInput,
  ctx: { userId: string },
): Promise<RecordedLoanPayment> {
  const { userId } = ctx;
  const { familyId, accountIds, loanAccountId } = await loadLoanContext(input.loanId, userId);

  if (loanAccountId && !accountIds.includes(loanAccountId)) {
    throw new LoanPaymentError(403, "You do not have access to this loan account.");
  }
  if (input.bank_account_id && !accountIds.includes(input.bank_account_id)) {
    throw new LoanPaymentError(403, "You do not have access to this account.");
  }

  const args = buildRecordLoanPaymentArgs(input, { userId, familyId, today: todayIsoDate() });
  const outcome = await callRecordLoanPaymentRpc(rpc, args);
  if (!outcome.ok) throw new LoanPaymentError(outcome.status, outcome.error, outcome.cause);
  return outcome.result;
}

/**
 * Deletes a loan payment atomically (SQL 20, delete_loan_payment_v1). A payment with a
 * transaction_id also deletes that transaction and reverts its balance; a legacy payment
 * (transaction_id NULL) only reverts remaining_amount, as before. Throws LoanPaymentError.
 */
export async function deleteLoanPayment(paymentId: string, ctx: { userId: string }): Promise<void> {
  const { userId } = ctx;
  const admin = supabaseAdmin();

  // "*": transaction_id only exists once SQL 20 is applied (without it the RPC answers 503).
  const paymentRes = await admin.from("loan_payments").select("*").eq("id", paymentId).maybeSingle();
  if (paymentRes.error || !paymentRes.data) {
    throw new LoanPaymentError(404, "Payment not found.", paymentRes.error ?? undefined);
  }
  const payment = paymentRes.data as { id: string; loan_id: string; transaction_id?: string | null };

  const { familyId, accountIds, loanAccountId } = await loadLoanContext(payment.loan_id, userId);
  if (loanAccountId && !accountIds.includes(loanAccountId)) {
    throw new LoanPaymentError(403, "You do not have access to this account.");
  }

  // New: the linked transaction is deleted too, so its account must be visible (as in Activity).
  if (payment.transaction_id) {
    const txRes = await admin
      .from("transactions")
      .select("id,bank_account_id")
      .eq("id", payment.transaction_id)
      .maybeSingle();
    if (txRes.error) throw new LoanPaymentError(400, "Failed to delete payment.", txRes.error);
    const txAccountId = (txRes.data as { bank_account_id?: string | null } | null)?.bank_account_id ?? null;
    if (txAccountId && !accountIds.includes(txAccountId)) {
      throw new LoanPaymentError(403, "You do not have access to this account.");
    }
  }

  const outcome = await callDeleteLoanPaymentRpc(rpc, { userId, familyId, paymentId });
  if (!outcome.ok) throw new LoanPaymentError(outcome.status, outcome.error, outcome.cause);
}
