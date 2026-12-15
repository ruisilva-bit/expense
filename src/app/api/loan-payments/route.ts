import { NextResponse } from "next/server";
import { getRequestUser } from "@/lib/api-auth";
import { toErrorResponse } from "@/lib/http/errors";
import { parseJsonBody } from "@/lib/validation/parse";
import { createLoanPaymentSchema, deleteLoanPaymentSchema } from "@/lib/validation/loan-payments";
import { deleteLoanPayment, LoanPaymentError, recordLoanPayment } from "@/server/loans/payments";

function errorResponse(error: unknown) {
  if (error instanceof LoanPaymentError) {
    if (error.cause) return toErrorResponse(error.cause, { status: error.status, publicMessage: error.message });
    return NextResponse.json({ error: error.message }, { status: error.status });
  }
  return toErrorResponse(error, { status: 500 });
}

export async function POST(request: Request) {
  const { user, error: userError } = await getRequestUser(request);
  if (!user) return NextResponse.json({ error: userError ?? "Sessão não iniciada." }, { status: 401 });

  const parsed = await parseJsonBody(request, createLoanPaymentSchema);
  if (!parsed.ok) return parsed.response;

  try {
    // Atomic (SQL 20): payment, remaining_amount, transaction and balance in one DB transaction.
    const payment = await recordLoanPayment(parsed.data, { userId: user.id });
    return NextResponse.json({ payment }, { status: 201 });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function DELETE(request: Request) {
  const { user, error: userError } = await getRequestUser(request);
  if (!user) return NextResponse.json({ error: userError ?? "Sessão não iniciada." }, { status: 401 });

  const parsed = await parseJsonBody(request, deleteLoanPaymentSchema);
  if (!parsed.ok) return parsed.response;

  try {
    // Atomic (SQL 20): payment (+ linked transaction and balance) and remaining_amount together.
    await deleteLoanPayment(parsed.data.paymentId, { userId: user.id });
    return NextResponse.json({ success: true });
  } catch (error) {
    return errorResponse(error);
  }
}
