/**
 * Pure helpers for record_loan_payment_v1 / delete_loan_payment_v1 (SQL 20).
 * No "server-only" so they can be unit tested; the server wrappers live in ./payments.ts.
 */
import type { CreateLoanPaymentInput } from "../../lib/validation/loan-payments";
import {
  mapDeleteLoanPaymentRpcError,
  mapRecordLoanPaymentRpcError,
  toCents,
  type RpcCaller,
} from "../finance/rpc-errors";

export type LoanAccountRef = { account_id?: string | null; bank_account_id?: string | null } | null;

/** The loan's own account (legacy account_id, else bank_account_id), trimmed; "" when none. */
export const loanAccountIdOf = (ref: LoanAccountRef) => (ref?.account_id ?? ref?.bank_account_id ?? "").trim();

/** PostgREST error when loans.bank_account_id does not exist (old schemas): retry without it. */
export const isMissingLoanBankAccountColumnError = (message: string) => {
  const lower = message.toLowerCase();
  return lower.includes("bank_account_id") && lower.includes("does not exist");
};

/** Payment as POST /api/loan-payments has always answered it (`{ payment }`). */
export type RecordedLoanPayment = { id: string; loan_id: string; amount: number; paid_at: string };

export type RecordLoanPaymentArgs = {
  p_user_id: string;
  p_family_id: string;
  p_loan_id: string;
  p_account_id: string | null;
  p_category_id: string | null;
  p_amount: number;
  p_date: string;
  p_note: string | null;
};

/** RPC arguments from the validated body (same defaults as the old route: today, no account, no category). */
export function buildRecordLoanPaymentArgs(
  input: CreateLoanPaymentInput,
  ctx: { userId: string; familyId: string; today: string },
): RecordLoanPaymentArgs {
  return {
    p_user_id: ctx.userId,
    p_family_id: ctx.familyId,
    p_loan_id: input.loanId,
    p_account_id: input.bank_account_id || null,
    p_category_id: input.category_id || null,
    p_amount: toCents(input.amount),
    p_date: input.paidAt ?? ctx.today,
    // The SQL falls back to "Loan payment", as `description || "Loan payment"` did.
    p_note: input.description || null,
  };
}

export type LoanPaymentRpcOutcome<T> =
  | { ok: true; result: T }
  | { ok: false; status: number; error: string; cause?: unknown };

export function parseRecordLoanPaymentResult(data: unknown): RecordedLoanPayment | null {
  if (!data || typeof data !== "object") return null;
  const payment = (data as { payment?: unknown }).payment;
  if (!payment || typeof payment !== "object") return null;
  const row = payment as Record<string, unknown>;
  const amount = Number(row.amount);
  if (typeof row.id !== "string" || typeof row.loan_id !== "string" || typeof row.paid_at !== "string") return null;
  if (row.amount === null || row.amount === undefined || !Number.isFinite(amount)) return null;
  return { id: row.id, loan_id: row.loan_id, amount, paid_at: row.paid_at };
}

/** Calls record_loan_payment_v1; `cause` is set for unexpected errors so the caller logs them. */
export async function callRecordLoanPaymentRpc(
  rpc: RpcCaller,
  args: RecordLoanPaymentArgs,
): Promise<LoanPaymentRpcOutcome<RecordedLoanPayment>> {
  const { data, error } = await rpc("record_loan_payment_v1", args);
  if (error) {
    const mapped = mapRecordLoanPaymentRpcError(error);
    if (mapped.kind === "known") return { ok: false, status: mapped.status, error: mapped.message };
    return { ok: false, status: mapped.status, error: mapped.message, cause: error };
  }
  const result = parseRecordLoanPaymentResult(data);
  if (!result) {
    return {
      ok: false,
      status: 500,
      error: "Failed to save payment.",
      cause: new Error("Unexpected record_loan_payment_v1 result"),
    };
  }
  return { ok: true, result };
}

/** Calls delete_loan_payment_v1; `cause` is set for unexpected errors so the caller logs them. */
export async function callDeleteLoanPaymentRpc(
  rpc: RpcCaller,
  args: { userId: string; familyId: string; paymentId: string },
): Promise<LoanPaymentRpcOutcome<null>> {
  const { error } = await rpc("delete_loan_payment_v1", {
    p_user_id: args.userId,
    p_family_id: args.familyId,
    p_payment_id: args.paymentId,
  });
  if (!error) return { ok: true, result: null };
  const mapped = mapDeleteLoanPaymentRpcError(error);
  if (mapped.kind === "known") return { ok: false, status: mapped.status, error: mapped.message };
  return { ok: false, status: mapped.status, error: mapped.message, cause: error };
}
