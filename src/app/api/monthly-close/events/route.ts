import { NextRequest, NextResponse } from "next/server";
import { ensureFamilyMember, ensureFamilyOwner, getRequestUser } from "@/lib/api-auth";
import {
  eventCreateSchema,
  eventDeleteSchema,
  eventsQuerySchema,
  eventUpdateSchema,
} from "@/lib/validation/monthly-close";
import { parseJsonBody, parseQuery } from "@/lib/validation/parse";
import { closeErrorResponse } from "@/server/monthly-close/errors";
import { createEvent, deleteEvent, listEvents, updateEvent } from "@/server/monthly-close/rules";

const unauthorized = (error: string | null) =>
  NextResponse.json({ error: error ?? "Sessão não iniciada." }, { status: 401 });

export async function GET(request: NextRequest) {
  const { user, error: userError } = await getRequestUser(request);
  if (!user) return unauthorized(userError);

  const parsed = parseQuery(request.nextUrl, eventsQuerySchema);
  if (!parsed.ok) return parsed.response;
  const membership = await ensureFamilyMember(parsed.data.familyId, user.id);
  if (!membership.ok) return NextResponse.json({ error: membership.error }, { status: membership.status });

  try {
    return NextResponse.json({
      events: await listEvents(parsed.data.familyId),
      can_edit: membership.membership.role === "owner",
    });
  } catch (error) {
    return closeErrorResponse(error);
  }
}

export async function POST(request: Request) {
  const { user, error: userError } = await getRequestUser(request);
  if (!user) return unauthorized(userError);
  const parsed = await parseJsonBody(request, eventCreateSchema);
  if (!parsed.ok) return parsed.response;
  const owner = await ensureFamilyOwner(parsed.data.familyId, user.id);
  if (!owner.ok) return NextResponse.json({ error: owner.error }, { status: owner.status });
  try {
    return NextResponse.json({ event: await createEvent(parsed.data.familyId, parsed.data) }, { status: 201 });
  } catch (error) {
    return closeErrorResponse(error);
  }
}

export async function PATCH(request: Request) {
  const { user, error: userError } = await getRequestUser(request);
  if (!user) return unauthorized(userError);
  const parsed = await parseJsonBody(request, eventUpdateSchema);
  if (!parsed.ok) return parsed.response;
  const owner = await ensureFamilyOwner(parsed.data.familyId, user.id);
  if (!owner.ok) return NextResponse.json({ error: owner.error }, { status: owner.status });
  try {
    return NextResponse.json({ event: await updateEvent(parsed.data.familyId, parsed.data.id, parsed.data) });
  } catch (error) {
    return closeErrorResponse(error);
  }
}

export async function DELETE(request: Request) {
  const { user, error: userError } = await getRequestUser(request);
  if (!user) return unauthorized(userError);
  const parsed = await parseJsonBody(request, eventDeleteSchema);
  if (!parsed.ok) return parsed.response;
  const owner = await ensureFamilyOwner(parsed.data.familyId, user.id);
  if (!owner.ok) return NextResponse.json({ error: owner.error }, { status: owner.status });
  try {
    await deleteEvent(parsed.data.familyId, parsed.data.id);
    return NextResponse.json({ success: true });
  } catch (error) {
    return closeErrorResponse(error);
  }
}
