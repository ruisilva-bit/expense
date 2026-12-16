import { NextRequest, NextResponse } from "next/server";
import { ensureFamilyMember, getRequestUser } from "@/lib/api-auth";
import { closeBodySchema, closeQuerySchema } from "@/lib/validation/monthly-close";
import { parseJsonBody, parseQuery } from "@/lib/validation/parse";
import { confirmClose, previewClose } from "@/server/monthly-close/confirm";
import { closeErrorResponse } from "@/server/monthly-close/errors";
import { loadClosedPlan } from "@/server/monthly-close/load";

/** Plan for the month with the previous close's incomes (screen and agent). */
export async function GET(request: NextRequest) {
  const { user, error: userError } = await getRequestUser(request);
  if (!user) return NextResponse.json({ error: userError ?? "Sessão não iniciada." }, { status: 401 });

  const parsed = parseQuery(request.nextUrl, closeQuerySchema);
  if (!parsed.ok) return parsed.response;
  const { familyId, month } = parsed.data;

  const membership = await ensureFamilyMember(familyId, user.id);
  if (!membership.ok) return NextResponse.json({ error: membership.error }, { status: membership.status });

  try {
    const { input, plan } = await previewClose(familyId, month);
    const { existingClose, ...rest } = input;
    const closedPlan = existingClose?.status === "confirmed" ? await loadClosedPlan(familyId, existingClose.id) : null;
    return NextResponse.json({ input: rest, plan, existingClose, closedPlan });
  } catch (error) {
    return closeErrorResponse(error);
  }
}

/** `?preview=1` returns the plan for the given incomes/overrides; otherwise confirms the close. */
export async function POST(request: NextRequest) {
  const { user, error: userError } = await getRequestUser(request);
  if (!user) return NextResponse.json({ error: userError ?? "Sessão não iniciada." }, { status: 401 });

  const parsed = await parseJsonBody(request, closeBodySchema);
  if (!parsed.ok) return parsed.response;
  const { familyId, month, incomes, overrides } = parsed.data;

  const membership = await ensureFamilyMember(familyId, user.id);
  if (!membership.ok) return NextResponse.json({ error: membership.error }, { status: membership.status });

  try {
    if (request.nextUrl.searchParams.get("preview") === "1") {
      const { input, plan } = await previewClose(familyId, month, incomes, overrides);
      const { existingClose, ...rest } = input;
      return NextResponse.json({ input: rest, plan, existingClose });
    }
    const { closeId } = await confirmClose({ userId: user.id, familyId }, month, incomes, overrides);
    return NextResponse.json({ closeId }, { status: 201 });
  } catch (error) {
    return closeErrorResponse(error);
  }
}
