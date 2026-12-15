import { NextRequest, NextResponse } from "next/server";
import {
  asNumber,
  ensureAccountAccess,
  ensureAccountsActive,
  ensureFamilyMember,
  getAccessibleAccountIds,
  getAccount,
  getRequestUser,
} from "@/lib/api-auth";
import { supabaseAdmin } from "@/lib/supabase-admin";
import { toErrorResponse, toPublicError } from "@/lib/http/errors";
import { parseJsonBody } from "@/lib/validation/parse";
import { createLoanSchema, deleteLoanSchema, updateLoanSchema } from "@/lib/validation/loans";

type LoanRow = {
  id: string;
  family_id?: string | null;
  name: string | null;
  total_amount: number | string | null;
  remaining_amount?: number | string | null;
  monthly_payment: number | string | null;
  account_id?: string | null;
  created_at?: string | null;
  bank_account_id?: string | null;
};
type LoanPayment = { id: string; loan_id: string; amount: number; paid_at: string | null };
type LoanPaymentRow = { id: string; loan_id: string; amount: number | string | null; paid_at: string | null };

/**
 * The loan's bank account. loans.bank_account_id is guaranteed by SQL 23b (T407); the legacy
 * account_id is only a READ fallback for loans written by the old code and not yet back-filled
 * (re-running 23b after the deploy fills them).
 */
const loanAccountId = (loan: Pick<LoanRow, "account_id" | "bank_account_id">) =>
  (loan.bank_account_id || loan.account_id || "").trim() || null;

async function getLoanAccountRef(loanId: string) {
  const admin = supabaseAdmin();
  const res = await admin.from("loans").select("id,account_id,bank_account_id").eq("id", loanId).maybeSingle();
  return {
    data: res.data as { id: string; account_id?: string | null; bank_account_id?: string | null } | null,
    error: res.error,
  };
}

const normalizeLoan = (loan: LoanRow) => ({
  id: loan.id,
  family_id: loan.family_id ?? null,
  name: loan.name ?? "Loan",
  total_amount: asNumber(loan.total_amount),
  remaining_amount: asNumber(loan.remaining_amount, asNumber(loan.total_amount)),
  monthly_payment: asNumber(loan.monthly_payment),
  account_id: loanAccountId(loan),
});

async function loadFamilyLoanBundle(familyId: string) {
  const admin = supabaseAdmin();
  const loansRes = await admin.from("loans").select("*").eq("family_id", familyId).order("created_at", { ascending: false });
  if (loansRes.error) return { loans: null, payments: null, error: toPublicError(loansRes.error) };

  const loans = (loansRes.data ?? []) as LoanRow[];

  const loanIds = loans.map((loan) => loan.id);
  if (!loanIds.length) {
    return { loans: loans.map(normalizeLoan), payments: [], error: null };
  }

  const paymentsRes = await admin
    .from("loan_payments")
    .select("id,loan_id,amount,paid_at")
    .in("loan_id", loanIds)
    .order("paid_at", { ascending: false });
  if (paymentsRes.error) return { loans: null, payments: null, error: toPublicError(paymentsRes.error) };

  const payments: LoanPayment[] = ((paymentsRes.data ?? []) as LoanPaymentRow[]).map((payment) => ({
    id: payment.id,
    loan_id: payment.loan_id,
    amount: asNumber(payment.amount),
    paid_at: payment.paid_at,
  }));

  return {
    loans: loans.map(normalizeLoan),
    payments,
    error: null,
  };
}

export async function GET(request: NextRequest) {
  const familyId = (request.nextUrl.searchParams.get("familyId") ?? "").trim();
  if (!familyId) {
    return NextResponse.json({ error: "O identificador da família é obrigatório." }, { status: 400 });
  }

  const { user, error: userError } = await getRequestUser(request);
  if (!user) return NextResponse.json({ error: userError ?? "Sessão não iniciada." }, { status: 401 });

  const membership = await ensureFamilyMember(familyId, user.id);
  if (!membership.ok) return NextResponse.json({ error: membership.error }, { status: membership.status });

  const access = await getAccessibleAccountIds(familyId, user.id);
  if (access.error || !access.accountIds) {
    return NextResponse.json({ error: access.error ?? "Não foi possível carregar o acesso às contas." }, { status: 400 });
  }
  const accessibleSet = new Set(access.accountIds);

  const bundle = await loadFamilyLoanBundle(familyId);
  if (bundle.error) return NextResponse.json({ error: bundle.error }, { status: 400 });
  const visibleLoans = (bundle.loans ?? []).filter((loan) => {
    const accountId = loan.account_id ?? null;
    return accountId ? accessibleSet.has(accountId) : false;
  });
  const visibleLoanIds = new Set(visibleLoans.map((loan) => loan.id));
  return NextResponse.json({
    loans: visibleLoans,
    payments: (bundle.payments ?? []).filter((payment) => visibleLoanIds.has(payment.loan_id)),
  });
}

export async function POST(request: Request) {
  const { user, error: userError } = await getRequestUser(request);
  if (!user) return NextResponse.json({ error: userError ?? "Sessão não iniciada." }, { status: 401 });

  const parsed = await parseJsonBody(request, createLoanSchema);
  if (!parsed.ok) return parsed.response;
  const { familyId, name, total_amount: totalAmount, accountId } = parsed.data;
  const monthlyPayment = parsed.data.monthly_payment ?? 0;
  const remainingAmount = parsed.data.remaining_amount ?? totalAmount;

  const membership = await ensureFamilyMember(familyId, user.id);
  if (!membership.ok) return NextResponse.json({ error: membership.error }, { status: membership.status });

  const access = await ensureAccountAccess(familyId, user.id, accountId);
  if (!access.ok) {
    return NextResponse.json({ error: access.error }, { status: access.status });
  }

  const active = await ensureAccountsActive([accountId]);
  if (!active.ok) return NextResponse.json({ error: active.error }, { status: active.status });

  const account = await getAccount(accountId);
  if (account.error || !account.data) {
    return NextResponse.json({ error: account.error ?? "Conta bancária não encontrada." }, { status: 404 });
  }
  if (account.data.family_id !== familyId) {
    return NextResponse.json({ error: "A conta bancária não pertence a esta família." }, { status: 400 });
  }
  // T407: one insert with bank_account_id (no legacy account_id, no `accounts` mirror).
  const admin = supabaseAdmin();
  const insert = await admin
    .from("loans")
    .insert({
      family_id: familyId,
      name,
      total_amount: totalAmount,
      remaining_amount: remainingAmount,
      monthly_payment: monthlyPayment,
      bank_account_id: accountId,
    })
    .select("*")
    .single();

  if (insert.error || !insert.data) {
    return toErrorResponse(insert.error, { status: 400, publicMessage: "Não foi possível criar o empréstimo." });
  }

  return NextResponse.json({ loan: normalizeLoan(insert.data as LoanRow) }, { status: 201 });
}

export async function PATCH(request: Request) {
  const { user, error: userError } = await getRequestUser(request);
  if (!user) return NextResponse.json({ error: userError ?? "Sessão não iniciada." }, { status: 401 });

  const parsed = await parseJsonBody(request, updateLoanSchema);
  if (!parsed.ok) return parsed.response;
  const payload = parsed.data;
  const loanId = payload.loanId;

  const admin = supabaseAdmin();
  const existing = await admin.from("loans").select("*").eq("id", loanId).maybeSingle();
  if (existing.error || !existing.data) {
    return toErrorResponse(existing.error, { status: 404, publicMessage: "Empréstimo não encontrado." });
  }

  const existingLoan = existing.data as LoanRow;
  const familyId = existingLoan.family_id ?? null;
  if (!familyId) {
    return NextResponse.json({ error: "O empréstimo não tem família associada." }, { status: 400 });
  }

  const membership = await ensureFamilyMember(familyId, user.id);
  if (!membership.ok) return NextResponse.json({ error: membership.error }, { status: membership.status });

  const currentLoanAccountId = loanAccountId(existingLoan) ?? "";
  if (currentLoanAccountId) {
    const accountAccess = await ensureAccountAccess(familyId, user.id, currentLoanAccountId);
    if (!accountAccess.ok) {
      return NextResponse.json({ error: accountAccess.error }, { status: accountAccess.status });
    }
  }

  const updatePayload: Record<string, unknown> = {};
  if (payload.name !== undefined) updatePayload.name = payload.name;
  if (payload.total_amount !== undefined) updatePayload.total_amount = payload.total_amount;
  if (payload.remaining_amount !== undefined) updatePayload.remaining_amount = payload.remaining_amount;
  if (payload.monthly_payment !== undefined) updatePayload.monthly_payment = payload.monthly_payment;
  const nextAccountId = payload.accountId ?? "";
  if (nextAccountId) {
    const active = await ensureAccountsActive([nextAccountId]);
    if (!active.ok) return NextResponse.json({ error: active.error }, { status: active.status });
    const account = await getAccount(nextAccountId);
    if (account.error || !account.data) {
      return NextResponse.json({ error: account.error ?? "Conta bancária não encontrada." }, { status: 404 });
    }
    if (account.data.family_id !== familyId) {
      return NextResponse.json({ error: "A conta bancária não pertence a esta família." }, { status: 400 });
    }
    const accountAccess = await ensureAccountAccess(familyId, user.id, nextAccountId);
    if (!accountAccess.ok) {
      return NextResponse.json({ error: accountAccess.error }, { status: accountAccess.status });
    }
    updatePayload.bank_account_id = nextAccountId;
    // T407: clear the stale legacy account_id. Since SQL 23 its FK cascades from bank_accounts, so
    // keeping the old id would delete this loan when the OLD account is deleted.
    updatePayload.account_id = null;
  }

  if (!Object.keys(updatePayload).length) {
    return NextResponse.json({ error: "Nada para atualizar." }, { status: 400 });
  }

  const update = await admin.from("loans").update(updatePayload).eq("id", loanId).select("*").single();
  if (update.error || !update.data) {
    return toErrorResponse(update.error, { status: 400, publicMessage: "Não foi possível atualizar o empréstimo." });
  }

  return NextResponse.json({ loan: normalizeLoan(update.data as LoanRow) });
}

export async function DELETE(request: Request) {
  const { user, error: userError } = await getRequestUser(request);
  if (!user) return NextResponse.json({ error: userError ?? "Sessão não iniciada." }, { status: 401 });

  const parsed = await parseJsonBody(request, deleteLoanSchema);
  if (!parsed.ok) return parsed.response;
  const { loanId } = parsed.data;

  const admin = supabaseAdmin();
  const existing = await admin.from("loans").select("id,family_id").eq("id", loanId).maybeSingle();
  if (existing.error || !existing.data) {
    return toErrorResponse(existing.error, { status: 404, publicMessage: "Empréstimo não encontrado." });
  }

  const existingLoan = existing.data as { id: string; family_id: string | null };
  const familyId = existingLoan.family_id ?? null;
  if (!familyId) return NextResponse.json({ error: "O empréstimo não tem família associada." }, { status: 400 });

  const membership = await ensureFamilyMember(familyId, user.id);
  if (!membership.ok) return NextResponse.json({ error: membership.error }, { status: membership.status });

  const loanDetails = await getLoanAccountRef(loanId);
  if (loanDetails.error || !loanDetails.data) {
    return toErrorResponse(loanDetails.error, { status: 404, publicMessage: "Empréstimo não encontrado." });
  }
  const currentLoanAccountId = loanAccountId(loanDetails.data) ?? "";
  if (currentLoanAccountId) {
    const accountAccess = await ensureAccountAccess(familyId, user.id, currentLoanAccountId);
    if (!accountAccess.ok) {
      return NextResponse.json({ error: accountAccess.error }, { status: accountAccess.status });
    }
  }

  const del = await admin.from("loans").delete().eq("id", loanId);
  if (del.error) return toErrorResponse(del.error, { status: 400 });

  return NextResponse.json({ success: true });
}
