import { NextResponse } from "next/server";
import { ensureFamilyOwner, getRequestUser } from "@/lib/api-auth";
import { accountFixedChangeSchema, accountFixedDeleteSchema } from "@/lib/validation/monthly-close";
import { parseJsonBody } from "@/lib/validation/parse";
import { closeErrorResponse } from "@/server/monthly-close/errors";
import { changeAccountFixed, deleteAccountFixed } from "@/server/monthly-close/rules";

/**
 * Fixed amount of an account, versioned by month (SQL 33). Owner only.
 *
 * POST   { familyId, accountId, amount (euros), fromMonth: "YYYY-MM-01", onlyThisMonth?: boolean }
 *        → { success, history: [{ effectiveFrom, fixedAmount }] }
 *        From `fromMonth` on (later changes are kept); with onlyThisMonth, only in `fromMonth` (the
 *        value in force before comes back the month after).
 * DELETE { familyId, accountId, effectiveFrom: "YYYY-MM-01" } → { success, history }
 *        The last remaining version cannot be deleted (400).
 */
const unauthorized = (error: string | null) => NextResponse.json({ error: error ?? "Sessão não iniciada." }, { status: 401 });

export async function POST(request: Request) {
  const { user, error: userError } = await getRequestUser(request);
  if (!user) return unauthorized(userError);
  const parsed = await parseJsonBody(request, accountFixedChangeSchema);
  if (!parsed.ok) return parsed.response;
  const owner = await ensureFamilyOwner(parsed.data.familyId, user.id);
  if (!owner.ok) return NextResponse.json({ error: owner.error }, { status: owner.status });
  try {
    const { familyId, ...change } = parsed.data;
    return NextResponse.json({ success: true, history: await changeAccountFixed(familyId, change) });
  } catch (error) {
    return closeErrorResponse(error);
  }
}

export async function DELETE(request: Request) {
  const { user, error: userError } = await getRequestUser(request);
  if (!user) return unauthorized(userError);
  const parsed = await parseJsonBody(request, accountFixedDeleteSchema);
  if (!parsed.ok) return parsed.response;
  const owner = await ensureFamilyOwner(parsed.data.familyId, user.id);
  if (!owner.ok) return NextResponse.json({ error: owner.error }, { status: owner.status });
  try {
    const { familyId, ...input } = parsed.data;
    return NextResponse.json({ success: true, history: await deleteAccountFixed(familyId, input) });
  } catch (error) {
    return closeErrorResponse(error);
  }
}
