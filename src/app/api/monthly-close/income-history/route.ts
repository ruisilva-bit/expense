import { NextRequest, NextResponse } from "next/server";
import { ensureFamilyMember, getRequestUser } from "@/lib/api-auth";
import { monthOf } from "@/lib/dashboard-month";
import { todayInTimeZone } from "@/lib/recurrence";
import { incomeHistoryQuerySchema } from "@/lib/validation/monthly-close";
import { parseQuery } from "@/lib/validation/parse";
import { closeErrorResponse } from "@/server/monthly-close/errors";
import { loadIncomeHistory } from "@/server/monthly-close/income-history";

/**
 * GET /api/monthly-close/income-history?familyId=…[&month=YYYY-MM-01]
 * → { month, months[12], years[], people: [{ memberId, name, months: [...], years: [...] }] } in cents,
 * split into salaryCents / allowanceCents / otherCents / totalCents. See docs/agent-api.md.
 */
export async function GET(request: NextRequest) {
  const { user, error: userError } = await getRequestUser(request);
  if (!user) return NextResponse.json({ error: userError ?? "Sessão não iniciada." }, { status: 401 });

  const parsed = parseQuery(request.nextUrl, incomeHistoryQuerySchema);
  if (!parsed.ok) return parsed.response;
  const { familyId } = parsed.data;
  const month = parsed.data.month ?? monthOf(todayInTimeZone());

  const membership = await ensureFamilyMember(familyId, user.id);
  if (!membership.ok) return NextResponse.json({ error: membership.error }, { status: membership.status });

  try {
    return NextResponse.json(await loadIncomeHistory(familyId, user.id, membership.membership, month));
  } catch (error) {
    return closeErrorResponse(error);
  }
}
