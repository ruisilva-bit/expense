import { NextRequest, NextResponse } from "next/server";
import { ensureFamilyMember, ensureFamilyOwner, getRequestUser } from "@/lib/api-auth";
import { parseJsonBody, parseQuery } from "@/lib/validation/parse";
import { rulesPutSchema, rulesQuerySchema } from "@/lib/validation/monthly-close";
import { closeErrorResponse } from "@/server/monthly-close/errors";
import { getRules, putRules } from "@/server/monthly-close/rules";

export async function GET(request: NextRequest) {
  const { user, error: userError } = await getRequestUser(request);
  if (!user) return NextResponse.json({ error: userError ?? "Sessão não iniciada." }, { status: 401 });

  const parsed = parseQuery(request.nextUrl, rulesQuerySchema);
  if (!parsed.ok) return parsed.response;
  const membership = await ensureFamilyMember(parsed.data.familyId, user.id);
  if (!membership.ok) return NextResponse.json({ error: membership.error }, { status: membership.status });

  try {
    const rules = await getRules(parsed.data.familyId, parsed.data.month);
    return NextResponse.json({ ...rules, can_edit: membership.membership.role === "owner" });
  } catch (error) {
    return closeErrorResponse(error);
  }
}

export async function PUT(request: Request) {
  const { user, error: userError } = await getRequestUser(request);
  if (!user) return NextResponse.json({ error: userError ?? "Sessão não iniciada." }, { status: 401 });

  const parsed = await parseJsonBody(request, rulesPutSchema);
  if (!parsed.ok) return parsed.response;
  const owner = await ensureFamilyOwner(parsed.data.familyId, user.id);
  if (!owner.ok) return NextResponse.json({ error: owner.error }, { status: owner.status });

  try {
    await putRules(parsed.data.familyId, user.id, parsed.data);
    return NextResponse.json({ success: true });
  } catch (error) {
    return closeErrorResponse(error);
  }
}
