import { NextResponse } from "next/server";
import { getRequestUser } from "@/lib/api-auth";
import { toErrorResponse } from "@/lib/http/errors";
import { importRequestSchema } from "@/lib/validation/import";
import { parseJsonBody } from "@/lib/validation/parse";
import { importTransactions, ImportTransactionsError } from "@/server/transactions/import";

// Up to 500 rows, one create_transaction_v1 call each (4 at a time).
export const maxDuration = 60;

/**
 * T605: POST /api/transactions/import
 * `{ familyId, bank_account_id, dryRun?, rows: [{ row, date, description, amount, type, category_id?, skip? }] }`
 * dryRun → `{ rows: [{ row, duplicate }], failed }`; otherwise → `{ created, skipped, failed: [{ row, reason }] }`.
 * More than 500 rows → 400.
 */
export async function POST(request: Request) {
  const { user, error: userError } = await getRequestUser(request);
  if (!user) return NextResponse.json({ error: userError ?? "Sessão não iniciada." }, { status: 401 });

  const parsed = await parseJsonBody(request, importRequestSchema);
  if (!parsed.ok) return parsed.response;

  try {
    const result = await importTransactions(parsed.data, { userId: user.id });
    return NextResponse.json(result, { status: parsed.data.dryRun ? 200 : 201 });
  } catch (error) {
    if (error instanceof ImportTransactionsError) {
      if (error.cause) return toErrorResponse(error.cause, { status: error.status, publicMessage: error.message });
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    return toErrorResponse(error, { status: 500 });
  }
}
